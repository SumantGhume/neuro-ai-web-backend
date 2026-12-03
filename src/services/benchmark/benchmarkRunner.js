import { AIProvider } from '../../models/AIProvider.js';
import { BenchmarkRun } from '../../models/BenchmarkRun.js';
import { BenchmarkSuite } from '../../models/BenchmarkSuite.js';
import { BenchmarkTestCase } from '../../models/BenchmarkTestCase.js';
import { BenchmarkTestExecution } from '../../models/BenchmarkTestExecution.js';
import { BenchmarkScoringProfile } from '../../models/BenchmarkScoringProfile.js';
import { executeProviderPrompt } from './providerService.js';
import { evaluateExecution } from './evaluators.js';
import { runLlmJudge } from './judgeEvaluator.js';
import { buildRunModelSummaries, computeWeightedQualityScore, DEFAULT_QUALITY_WEIGHTS } from './scoringEngine.js';

export const MAX_ACTIVE_BENCHMARK_RUNS = 2;

// In-memory state for active background runs: Map<runIdStr, { controller: AbortController, paused: boolean }>
const activeRunState = new Map();

export function getActiveRunCount() {
  return activeRunState.size;
}

async function appendRunLog(runId, level, message) {
  try {
    await BenchmarkRun.findByIdAndUpdate(runId, {
      $push: {
        logs: {
          $each: [{ timestamp: new Date(), level, message }],
          $slice: -200
        }
      }
    });
  } catch {
    // Non-fatal logging error
  }
}

function isTransientError(message = '') {
  const lower = String(message).toLowerCase();
  if (lower.includes('http 400') || lower.includes('http 401') || lower.includes('http 403') || lower.includes('http 404')) {
    return false;
  }
  return true;
}

async function runWithSemaphore(tasks, concurrency) {
  const limit = Math.max(1, concurrency);
  let index = 0;

  async function worker() {
    while (index < tasks.length) {
      const i = index++;
      await tasks[i]();
    }
  }

  const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => worker());
  await Promise.all(workers);
}

/**
 * Starts asynchronous background execution of a created BenchmarkRun.
 */
export function startBenchmarkRunInBackground(runId) {
  const key = String(runId);
  if (activeRunState.has(key)) return;

  const controller = new AbortController();
  activeRunState.set(key, { controller, paused: false });

  setImmediate(() => {
    executeBenchmarkRun(runId, controller).catch(async (err) => {
      console.error(`[BenchmarkRunner] Fatal error on run ${key}:`, err.message);
      await BenchmarkRun.findByIdAndUpdate(runId, {
        status: 'failed',
        completedAt: new Date()
      });
      await appendRunLog(runId, 'error', `Fatal runner error: ${err.message}`);
    }).finally(() => {
      activeRunState.delete(key);
    });
  });
}

export async function pauseBenchmarkRun(runId) {
  const key = String(runId);
  const state = activeRunState.get(key);
  if (state) {
    state.paused = true;
  }
  const run = await BenchmarkRun.findByIdAndUpdate(
    runId,
    { status: 'paused' },
    { returnDocument: 'after' }
  );
  await appendRunLog(runId, 'warn', 'Benchmark run paused by administrator.');
  return run;
}

export async function resumeBenchmarkRun(runId) {
  const key = String(runId);
  const state = activeRunState.get(key);
  if (state) {
    state.paused = false;
    await BenchmarkRun.findByIdAndUpdate(runId, { status: 'running' });
    await appendRunLog(runId, 'info', 'Benchmark run resumed by administrator.');
    return BenchmarkRun.findById(runId);
  }
  // If server restarted while paused, spin up remaining pending tests
  await BenchmarkRun.findByIdAndUpdate(runId, { status: 'running' });
  startBenchmarkRunInBackground(runId);
  return BenchmarkRun.findById(runId);
}

export async function cancelBenchmarkRun(runId) {
  const key = String(runId);
  const state = activeRunState.get(key);
  if (state) {
    state.controller.abort(new Error('Cancelled by administrator'));
  }
  await BenchmarkTestExecution.updateMany(
    { runId, status: { $in: ['pending', 'running'] } },
    { status: 'cancelled', completedAt: new Date() }
  );
  const executions = await BenchmarkTestExecution.find({ runId }).lean();
  const run = await BenchmarkRun.findById(runId).lean();
  if (run) {
    const cancelledCount = executions.filter((e) => e.status === 'cancelled').length;
    const weights = run.scoringSnapshot?.qualityWeights || DEFAULT_QUALITY_WEIGHTS;
    const startedMs = run.startedAt ? new Date(run.startedAt).getTime() : null;
    await BenchmarkRun.findByIdAndUpdate(runId, {
      status: 'cancelled',
      cancelledTests: cancelledCount,
      completedAt: new Date(),
      durationMs: startedMs ? Date.now() - startedMs : 0,
      modelSummaries: buildRunModelSummaries(run, executions, weights)
    });
  }
  await appendRunLog(runId, 'warn', 'Benchmark run cancelled by administrator.');
  return BenchmarkRun.findById(runId);
}

async function executeSingleExecution({
  execDoc,
  providerDoc,
  testCase,
  run,
  judgeProviderDoc,
  scoringWeights,
  stateObj
}) {
  const maxRetries = run.executionConfig?.retryCount ?? 1;
  const timeoutMs = run.executionConfig?.timeoutMs ?? 120000;
  const temperature = run.executionConfig?.temperature ?? 0.2;
  const maxTokens = run.executionConfig?.maxTokens ?? 1024;
  const dupThreshold = run.executionConfig?.duplicationThreshold ?? 0.78;

  // Respect pause loop
  while (stateObj.paused && !stateObj.controller.signal.aborted) {
    await new Promise((r) => setTimeout(r, 400));
  }

  if (stateObj.controller.signal.aborted) {
    execDoc.status = 'cancelled';
    execDoc.completedAt = new Date();
    await execDoc.save();
    await BenchmarkRun.findByIdAndUpdate(run._id, { $inc: { cancelledTests: 1 } });
    return;
  }

  execDoc.status = 'running';
  execDoc.startedAt = new Date();
  await execDoc.save();

  await BenchmarkRun.findByIdAndUpdate(run._id, {
    currentModel: `${execDoc.providerName} / ${execDoc.modelId}`,
    currentTest: `${execDoc.testCaseName} (Rep ${execDoc.repetitionIndex})`
  });

  let lastErr = null;
  let providerResult = null;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (stateObj.controller.signal.aborted) break;
    execDoc.attemptCount = attempt;
    try {
      const fullPrompt = testCase.contextDocument
        ? `Context:\n${testCase.contextDocument}\n\nQuestion / Task:\n${testCase.userPrompt}`
        : testCase.userPrompt;

      providerResult = await executeProviderPrompt({
        providerDoc,
        modelId: execDoc.modelId,
        systemPrompt: testCase.systemPrompt || '',
        userPrompt: fullPrompt,
        temperature,
        maxTokens,
        timeoutMs,
        tools: testCase.evaluationConfig?.tools || null,
        seed: testCase.evaluationConfig?.deterministicSeed ?? (temperature === 0 ? 42 : null),
        signal: stateObj.controller.signal
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (stateObj.controller.signal.aborted || !isTransientError(err.message) || attempt > maxRetries) {
        break;
      }
      await appendRunLog(
        run._id,
        'warn',
        `Retry ${attempt}/${maxRetries} for ${execDoc.modelId} on '${testCase.name}': ${err.message}`
      );
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }

  if (stateObj.controller.signal.aborted) {
    execDoc.status = 'cancelled';
    execDoc.completedAt = new Date();
    await execDoc.save();
    await BenchmarkRun.findByIdAndUpdate(run._id, { $inc: { cancelledTests: 1 } });
    return;
  }

  if (lastErr || !providerResult) {
    execDoc.status = 'failed';
    execDoc.failureType = 'provider_error';
    execDoc.errorMessage = lastErr?.message || 'Unknown provider failure';
    execDoc.completedAt = new Date();
    await execDoc.save();
    await BenchmarkRun.findByIdAndUpdate(run._id, { $inc: { failedTests: 1 } });
    await appendRunLog(run._id, 'error', `[FAIL] ${execDoc.modelId} :: ${testCase.name} -> ${execDoc.errorMessage}`);
    return;
  }

  // Run deterministic & duplication evaluators
  const evalOut = await evaluateExecution({
    testCase,
    responseText: providerResult.response,
    toolCalls: providerResult.toolCalls || [],
    duplicationThreshold: dupThreshold,
    useEmbeddings: Boolean(run.executionConfig?.useEmbeddings)
  });

  // Optional LLM-as-Judge
  let judgeResult = null;
  if (run.executionConfig?.useJudge && judgeProviderDoc && run.executionConfig?.judgeModelId) {
    judgeResult = await runLlmJudge({
      judgeProviderDoc,
      judgeModelId: run.executionConfig.judgeModelId,
      candidateModelKey: execDoc.modelKey,
      testCase,
      candidateResponse: providerResult.response,
      allowSelfJudge: Boolean(run.executionConfig.allowSelfJudge),
      timeoutMs: Math.min(timeoutMs, 90000)
    });

    if (judgeResult && !judgeResult.skipped && !judgeResult.error && judgeResult.scores) {
      // Blend judge scores only for open-ended metrics when deterministic check didn't score them
      if (evalOut.scores.accuracy === null && typeof judgeResult.scores.accuracy === 'number') {
        evalOut.scores.accuracy = judgeResult.scores.accuracy;
      }
      if (evalOut.scores.hallucination === null && typeof judgeResult.scores.hallucination === 'number') {
        evalOut.scores.hallucination = judgeResult.scores.hallucination;
      }
      if (evalOut.scores.instructionFollowing === null && typeof judgeResult.scores.instructionFollowing === 'number') {
        evalOut.scores.instructionFollowing = judgeResult.scores.instructionFollowing;
      }
      if (typeof judgeResult.scores.relevance === 'number') {
        evalOut.scores.relevance = Math.round((evalOut.scores.relevance + judgeResult.scores.relevance) / 2);
      }
      evalOut.evaluations.push({
        method: 'llm_judge',
        evaluator: `judge:${judgeResult.judgeModelId}`,
        score: judgeResult.scores.accuracy ?? judgeResult.scores.relevance,
        passed: Boolean(judgeResult.pass),
        details: judgeResult.reason || 'LLM-as-judge automated assessment',
        issues: judgeResult.issues || [],
        isAutomatedAssessment: true
      });
    }
  }

  const { qualityScore, qualityCoverage } = computeWeightedQualityScore(evalOut.scores, scoringWeights);

  execDoc.response = providerResult.response;
  execDoc.scores = evalOut.scores;
  execDoc.qualityScore = qualityScore;
  execDoc.qualityCoverage = qualityCoverage;
  execDoc.passed = evalOut.passed;
  execDoc.failureType = evalOut.failureType;
  execDoc.evaluations = evalOut.evaluations;
  execDoc.duplicationReport = evalOut.duplicationReport;
  execDoc.diagnosticSummary = evalOut.diagnosticSummary;
  execDoc.judgeResult = judgeResult;
  execDoc.latencyMs = providerResult.latencyMs;
  execDoc.ttftMs = providerResult.ttftMs;
  execDoc.generationMs = providerResult.generationMs;
  execDoc.promptTokens = providerResult.promptTokens;
  execDoc.completionTokens = providerResult.completionTokens;
  execDoc.totalTokens = providerResult.totalTokens;
  execDoc.tokensPerSec = providerResult.tokensPerSec;
  execDoc.tokenSource = providerResult.tokenSource;
  execDoc.cost = providerResult.cost;
  execDoc.currency = providerResult.currency;
  execDoc.costAvailable = providerResult.costAvailable;
  execDoc.finishReason = providerResult.finishReason;
  execDoc.status = 'completed';
  execDoc.completedAt = new Date();
  await execDoc.save();

  await BenchmarkRun.findByIdAndUpdate(run._id, {
    $inc: {
      completedTests: 1,
      totalCost: providerResult.costAvailable && providerResult.cost ? providerResult.cost : 0
    }
  });
}

async function executeBenchmarkRun(runId, controller) {
  const key = String(runId);
  const stateObj = activeRunState.get(key) || { controller, paused: false };

  const run = await BenchmarkRun.findById(runId);
  if (!run) return;

  run.status = 'running';
  if (!run.startedAt) run.startedAt = new Date();
  await run.save();
  await appendRunLog(runId, 'info', `Starting benchmark run '${run.name}' across ${run.selectedModels.length} model(s).`);

  // Update suite lastExecutedAt
  if (run.selectedSuites?.length > 0) {
    await BenchmarkSuite.updateMany(
      { _id: { $in: run.selectedSuites } },
      { lastExecutedAt: new Date() }
    );
  }

  let scoringWeights = DEFAULT_QUALITY_WEIGHTS;
  if (run.scoringProfileId) {
    const profile = await BenchmarkScoringProfile.findById(run.scoringProfileId).lean();
    if (profile?.qualityWeights) scoringWeights = profile.qualityWeights;
  }

  const judgeProviderDoc = run.executionConfig?.judgeProviderId
    ? await AIProvider.findById(run.executionConfig.judgeProviderId).select('+encryptedApiKey')
    : null;

  // Load pending executions
  const pendingExecs = await BenchmarkTestExecution.find({
    runId,
    status: { $in: ['pending', 'running'] }
  }).sort({ createdAt: 1 });

  const testCaseIds = [...new Set(pendingExecs.map((e) => String(e.testCaseId)))];
  const providerIds = [...new Set(pendingExecs.map((e) => String(e.providerId)))];

  const [testCases, providers] = await Promise.all([
    BenchmarkTestCase.find({ _id: { $in: testCaseIds } }).lean(),
    AIProvider.find({ _id: { $in: providerIds } }).select('+encryptedApiKey')
  ]);

  const tcMap = new Map(testCases.map((t) => [String(t._id), t]));
  const providerMap = new Map(providers.map((p) => [String(p._id), p]));

  // Group tasks per provider to enforce provider-aware concurrency (prevents overwhelming local GPU)
  const tasksByProvider = new Map();
  for (const execDoc of pendingExecs) {
    const pId = String(execDoc.providerId);
    if (!tasksByProvider.has(pId)) tasksByProvider.set(pId, []);
    tasksByProvider.get(pId).push(async () => {
      const providerDoc = providerMap.get(pId);
      const testCase = tcMap.get(String(execDoc.testCaseId));
      if (!providerDoc || !testCase) {
        execDoc.status = 'failed';
        execDoc.errorMessage = 'Provider or TestCase configuration missing';
        await execDoc.save();
        await BenchmarkRun.findByIdAndUpdate(runId, { $inc: { failedTests: 1 } });
        return;
      }
      await executeSingleExecution({
        execDoc,
        providerDoc,
        testCase,
        run,
        judgeProviderDoc,
        scoringWeights,
        stateObj
      });
    });
  }

  // Execute across providers concurrently, obeying each provider's maxConcurrency limit
  await Promise.all(
    Array.from(tasksByProvider.entries()).map(([pId, tasks]) => {
      const pDoc = providerMap.get(pId);
      const providerLimit = Math.min(
        run.executionConfig?.maxConcurrency || 2,
        pDoc?.maxConcurrency || (pDoc?.isLocal ? 1 : 2)
      );
      return runWithSemaphore(tasks, providerLimit);
    })
  );

  // Finalize run status & aggregate summaries atomically (avoids __v race with concurrent cancel)
  const refreshedRun = await BenchmarkRun.findById(runId).lean();
  if (!refreshedRun) return;

  const allExecs = await BenchmarkTestExecution.find({ runId }).lean();
  const summaries = buildRunModelSummaries(refreshedRun, allExecs, scoringWeights);
  const finalStatus = controller.signal.aborted || refreshedRun.status === 'cancelled' ? 'cancelled' : 'completed';
  const startedMs = refreshedRun.startedAt ? new Date(refreshedRun.startedAt).getTime() : null;

  await BenchmarkRun.findByIdAndUpdate(runId, {
    status: finalStatus,
    completedTests: allExecs.filter((e) => e.status === 'completed').length,
    failedTests: allExecs.filter((e) => e.status === 'failed').length,
    cancelledTests: allExecs.filter((e) => e.status === 'cancelled').length,
    totalCost: Number(
      allExecs.reduce((s, e) => s + (e.costAvailable && typeof e.cost === 'number' ? e.cost : 0), 0).toFixed(6)
    ),
    currentModel: null,
    currentTest: null,
    completedAt: new Date(),
    durationMs: startedMs ? Date.now() - startedMs : 0,
    modelSummaries: summaries
  });

  await appendRunLog(
    runId,
    'info',
    `Benchmark run finished (${refreshedRun.status}). Completed: ${refreshedRun.completedTests}, Failed: ${refreshedRun.failedTests}.`
  );
}
