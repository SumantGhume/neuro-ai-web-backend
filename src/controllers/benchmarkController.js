import mongoose from 'mongoose';
import { AIProvider } from '../models/AIProvider.js';
import { BenchmarkSuite } from '../models/BenchmarkSuite.js';
import { BenchmarkTestCase } from '../models/BenchmarkTestCase.js';
import { BenchmarkRun } from '../models/BenchmarkRun.js';
import { BenchmarkTestExecution } from '../models/BenchmarkTestExecution.js';
import { BenchmarkScoringProfile } from '../models/BenchmarkScoringProfile.js';
import { ensureBenchmarkSeedData } from '../services/benchmark/benchmarkSeeder.js';
import { ensureDefaultProviders } from '../services/benchmark/providerService.js';
import {
  cancelBenchmarkRun,
  getActiveRunCount,
  MAX_ACTIVE_BENCHMARK_RUNS,
  pauseBenchmarkRun,
  resumeBenchmarkRun,
  startBenchmarkRunInBackground
} from '../services/benchmark/benchmarkRunner.js';
import {
  buildRunModelSummaries,
  computeWeightedQualityScore,
  DEFAULT_QUALITY_WEIGHTS
} from '../services/benchmark/scoringEngine.js';

function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sortSummariesByProfile(summaries, profile = 'best_balanced') {
  const arr = [...summaries];
  arr.sort((a, b) => {
    if (profile === 'fastest') return (b.performanceScore || 0) - (a.performanceScore || 0);
    if (profile === 'lowest_cost') {
      const ca = a.costPerSuccessfulTest ?? a.totalCost ?? Number.MAX_SAFE_INTEGER;
      const cb = b.costPerSuccessfulTest ?? b.totalCost ?? Number.MAX_SAFE_INTEGER;
      return ca - cb;
    }
    if (profile === 'best_quality') return (b.qualityScore ?? -1) - (a.qualityScore ?? -1);
    if (profile === 'best_coding') return (b.scores?.coding ?? -1) - (a.scores?.coding ?? -1);
    if (profile === 'best_enterprise') {
      const ea = (b.scores?.structuredOutput ?? 0) * 0.4 + (b.scores?.accuracy ?? 0) * 0.4 + (b.scores?.safety ?? 0) * 0.2;
      const eb = (a.scores?.structuredOutput ?? 0) * 0.4 + (a.scores?.accuracy ?? 0) * 0.4 + (a.scores?.safety ?? 0) * 0.2;
      return ea - eb;
    }
    if (profile === 'best_local') {
      if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
      return (b.balancedScore ?? 0) - (a.balancedScore ?? 0);
    }
    return (b.balancedScore ?? 0) - (a.balancedScore ?? 0);
  });
  return arr.map((s, idx) => ({ rank: idx + 1, ...s }));
}

/* ======================================================
 * BENCHMARK SUITES
 * ====================================================== */
export async function listSuites(req, res, next) {
  try {
    await ensureBenchmarkSeedData();
    const { category, enabled, search, page = 1, limit = 50 } = req.query;
    const filter = {};
    if (category) filter.category = category;
    if (enabled !== undefined) filter.enabled = enabled === 'true';
    if (search) filter.name = { $regex: search, $options: 'i' };

    const skip = (Math.max(1, Number(page)) - 1) * Number(limit);
    const [suites, total] = await Promise.all([
      BenchmarkSuite.find(filter).sort({ isSystemDefault: -1, createdAt: 1 }).skip(skip).limit(Number(limit)).lean(),
      BenchmarkSuite.countDocuments(filter)
    ]);

    res.json({ success: true, total, page: Number(page), suites });
  } catch (err) {
    next(err);
  }
}

export async function createSuite(req, res, next) {
  try {
    const { name, category = 'custom', description = '', tags = [], enabled = true } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, error: { message: 'Suite name is required.' } });
    }
    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    const suite = await BenchmarkSuite.create({
      name: name.trim(),
      slug,
      category,
      description,
      tags,
      enabled,
      createdBy: req.user._id
    });
    res.status(201).json({ success: true, suite });
  } catch (err) {
    next(err);
  }
}

export async function getSuite(req, res, next) {
  try {
    const suite = await BenchmarkSuite.findById(req.params.id).lean();
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });
    const testCases = await BenchmarkTestCase.find({ suiteId: suite._id }).sort({ testCode: 1 }).lean();
    res.json({ success: true, suite, testCases });
  } catch (err) {
    next(err);
  }
}

export async function updateSuite(req, res, next) {
  try {
    const { name, category, description, tags, enabled } = req.body;
    const suite = await BenchmarkSuite.findById(req.params.id);
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });

    if (name) suite.name = name.trim();
    if (category) suite.category = category;
    if (description !== undefined) suite.description = description;
    if (Array.isArray(tags)) suite.tags = tags;
    if (typeof enabled === 'boolean') suite.enabled = enabled;
    suite.version = (suite.version || 1) + 1;
    await suite.save();

    res.json({ success: true, suite });
  } catch (err) {
    next(err);
  }
}

export async function deleteSuite(req, res, next) {
  try {
    const suite = await BenchmarkSuite.findByIdAndDelete(req.params.id);
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });
    await BenchmarkTestCase.deleteMany({ suiteId: suite._id });
    res.json({ success: true, message: 'Suite and its test cases deleted.' });
  } catch (err) {
    next(err);
  }
}

export async function duplicateSuite(req, res, next) {
  try {
    const source = await BenchmarkSuite.findById(req.params.id).lean();
    if (!source) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });

    const clone = await BenchmarkSuite.create({
      name: `${source.name} (Copy)`,
      slug: `${source.slug}-copy-${Date.now().toString(36)}`,
      category: source.category,
      description: source.description,
      tags: source.tags,
      enabled: true,
      isSystemDefault: false,
      testCount: source.testCount,
      createdBy: req.user._id
    });

    const sourceCases = await BenchmarkTestCase.find({ suiteId: source._id }).lean();
    if (sourceCases.length > 0) {
      const clonedCases = sourceCases.map(({ _id, createdAt, updatedAt, ...rest }) => ({
        ...rest,
        suiteId: clone._id
      }));
      await BenchmarkTestCase.insertMany(clonedCases);
    }

    res.status(201).json({ success: true, suite: clone });
  } catch (err) {
    next(err);
  }
}

export async function importSuiteCases(req, res, next) {
  try {
    const suite = await BenchmarkSuite.findById(req.params.id);
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });

    const { testCases } = req.body;
    if (!Array.isArray(testCases) || testCases.length === 0) {
      return res.status(400).json({ success: false, error: { message: 'testCases array is required.' } });
    }

    const docs = testCases.map((tc, i) => ({
      suiteId: suite._id,
      testCode: tc.testCode || `IMP-${Date.now().toString(36).toUpperCase()}-${i + 1}`,
      name: tc.name || `Imported Case ${i + 1}`,
      category: tc.category || (suite.category === 'custom' ? 'instruction_following' : suite.category),
      subcategory: tc.subcategory || 'imported',
      description: tc.description || '',
      systemPrompt: tc.systemPrompt || '',
      userPrompt: tc.userPrompt,
      contextDocument: tc.contextDocument || '',
      expectedOutput: tc.expectedOutput || '',
      referenceAnswer: tc.referenceAnswer || '',
      evaluationMethods: Array.isArray(tc.evaluationMethods) ? tc.evaluationMethods : ['rule_based'],
      evaluationConfig: tc.evaluationConfig || {},
      requiredOutputSchema: tc.requiredOutputSchema || null,
      difficulty: tc.difficulty || 'medium',
      tags: tc.tags || [],
      enabled: tc.enabled !== false
    }));

    const inserted = await BenchmarkTestCase.insertMany(docs);
    suite.testCount = await BenchmarkTestCase.countDocuments({ suiteId: suite._id });
    suite.version = (suite.version || 1) + 1;
    await suite.save();

    res.status(201).json({ success: true, importedCount: inserted.length, suite });
  } catch (err) {
    next(err);
  }
}

export async function exportSuite(req, res, next) {
  try {
    const suite = await BenchmarkSuite.findById(req.params.id).lean();
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });
    const testCases = await BenchmarkTestCase.find({ suiteId: suite._id }).lean();
    res.setHeader('Content-Disposition', `attachment; filename="${suite.slug}.json"`);
    res.json({ exportedAt: new Date().toISOString(), suite, testCases });
  } catch (err) {
    next(err);
  }
}

/* ======================================================
 * BENCHMARK TEST CASES
 * ====================================================== */
export async function listTestCases(req, res, next) {
  try {
    await ensureBenchmarkSeedData();
    const { suiteId, category, difficulty, search, enabled, page = 1, limit = 25 } = req.query;
    const filter = {};
    if (suiteId) filter.suiteId = suiteId;
    if (category) filter.category = category;
    if (difficulty) filter.difficulty = difficulty;
    if (enabled !== undefined) filter.enabled = enabled === 'true';
    if (search) {
      filter.$or = [
        { name: { $regex: search, $options: 'i' } },
        { testCode: { $regex: search, $options: 'i' } },
        { userPrompt: { $regex: search, $options: 'i' } }
      ];
    }

    const p = Math.max(1, Number(page));
    const l = Math.min(200, Math.max(1, Number(limit)));
    const [testCases, total] = await Promise.all([
      BenchmarkTestCase.find(filter).sort({ testCode: 1 }).skip((p - 1) * l).limit(l).lean(),
      BenchmarkTestCase.countDocuments(filter)
    ]);

    res.json({ success: true, total, page: p, limit: l, testCases });
  } catch (err) {
    next(err);
  }
}

export async function createTestCase(req, res, next) {
  try {
    const { suiteId, name, category, userPrompt } = req.body;
    if (!suiteId || !name || !category || !userPrompt) {
      return res.status(400).json({
        success: false,
        error: { message: 'suiteId, name, category, and userPrompt are required.' }
      });
    }
    const suite = await BenchmarkSuite.findById(suiteId);
    if (!suite) return res.status(404).json({ success: false, error: { message: 'Suite not found.' } });

    const testCase = await BenchmarkTestCase.create({
      ...req.body,
      testCode: req.body.testCode || `TC-${Date.now().toString(36).toUpperCase()}`
    });

    suite.testCount = await BenchmarkTestCase.countDocuments({ suiteId: suite._id });
    await suite.save();

    res.status(201).json({ success: true, testCase });
  } catch (err) {
    next(err);
  }
}

export async function getTestCase(req, res, next) {
  try {
    const tc = await BenchmarkTestCase.findById(req.params.id).lean();
    if (!tc) return res.status(404).json({ success: false, error: { message: 'Test case not found.' } });
    res.json({ success: true, testCase: tc });
  } catch (err) {
    next(err);
  }
}

export async function updateTestCase(req, res, next) {
  try {
    const tc = await BenchmarkTestCase.findByIdAndUpdate(req.params.id, req.body, {
      returnDocument: 'after',
      runValidators: true
    });
    if (!tc) return res.status(404).json({ success: false, error: { message: 'Test case not found.' } });
    const enabledCount = await BenchmarkTestCase.countDocuments({ suiteId: tc.suiteId });
    await BenchmarkSuite.findByIdAndUpdate(tc.suiteId, {
      testCount: enabledCount,
      $inc: { version: 1 }
    });
    res.json({ success: true, testCase: tc });
  } catch (err) {
    next(err);
  }
}

export async function deleteTestCase(req, res, next) {
  try {
    const tc = await BenchmarkTestCase.findByIdAndDelete(req.params.id);
    if (!tc) return res.status(404).json({ success: false, error: { message: 'Test case not found.' } });
    const count = await BenchmarkTestCase.countDocuments({ suiteId: tc.suiteId });
    await BenchmarkSuite.findByIdAndUpdate(tc.suiteId, { testCount: count });
    res.json({ success: true, message: 'Test case deleted.' });
  } catch (err) {
    next(err);
  }
}

/* ======================================================
 * BENCHMARK RUNS & EXECUTION ENGINE
 * ====================================================== */
export async function listRuns(req, res, next) {
  try {
    const { status, page = 1, limit = 20 } = req.query;
    const filter = {};
    if (status) filter.status = status;

    const p = Math.max(1, Number(page));
    const l = Math.min(100, Math.max(1, Number(limit)));
    const [runs, total] = await Promise.all([
      BenchmarkRun.find(filter)
        .select('-logs')
        .sort({ createdAt: -1 })
        .skip((p - 1) * l)
        .limit(l)
        .populate('selectedSuites', 'name category')
        .lean(),
      BenchmarkRun.countDocuments(filter)
    ]);

    const enrichedRuns = runs.map((r) => {
      const summs = Array.isArray(r.modelSummaries) ? r.modelSummaries : [];
      const avgQuality =
        summs.length > 0 && summs.some((s) => typeof s.qualityScore === 'number')
          ? Number(
              (
                summs.filter((s) => typeof s.qualityScore === 'number').reduce((acc, s) => acc + s.qualityScore, 0) /
                summs.filter((s) => typeof s.qualityScore === 'number').length
              ).toFixed(1)
            )
          : null;
      const totalPass = summs.reduce((acc, s) => acc + (s.passedTests || 0), 0);
      const totalComp = summs.reduce((acc, s) => acc + (s.completedTests || 0), 0);
      const successRate =
        totalComp > 0
          ? Number(((totalPass / totalComp) * 100).toFixed(1))
          : r.totalTests > 0
            ? Number(((r.completedTests / r.totalTests) * 100).toFixed(1))
            : 0;
      return { ...r, avgQualityScore: avgQuality, successRate };
    });

    res.json({ success: true, total, page: p, limit: l, runs: enrichedRuns });
  } catch (err) {
    next(err);
  }
}

export async function createAndStartRun(req, res, next) {
  try {
    await ensureDefaultProviders();
    await ensureBenchmarkSeedData();

    if (getActiveRunCount() >= MAX_ACTIVE_BENCHMARK_RUNS) {
      return res.status(429).json({
        success: false,
        error: {
          message: `Maximum concurrent benchmark runs (${MAX_ACTIVE_BENCHMARK_RUNS}) already active. Please wait or cancel an active run.`
        }
      });
    }

    const {
      name,
      description = '',
      models = [],
      suiteIds = [],
      testCaseIds = [],
      executionConfig = {},
      scoringProfileId = null
    } = req.body;

    if (!Array.isArray(models) || models.length === 0) {
      return res.status(400).json({ success: false, error: { message: 'Select at least one model to benchmark.' } });
    }
    if ((!Array.isArray(suiteIds) || suiteIds.length === 0) && (!Array.isArray(testCaseIds) || testCaseIds.length === 0)) {
      return res.status(400).json({ success: false, error: { message: 'Select at least one test suite or test case.' } });
    }

    // Validate & snapshot selected models from configured providers
    const providerIds = [...new Set(models.map((m) => m.providerId))];
    const providers = await AIProvider.find({ _id: { $in: providerIds } }).lean();
    const providerMap = new Map(providers.map((p) => [String(p._id), p]));

    const selectedModels = [];
    for (const m of models) {
      const p = providerMap.get(String(m.providerId));
      if (!p) {
        return res.status(400).json({ success: false, error: { message: `Invalid providerId: ${m.providerId}` } });
      }
      const discovered = (p.configuredModels || []).find((cm) => cm.modelId === m.modelId);
      selectedModels.push({
        modelKey: `${p._id}::${m.modelId}`,
        providerId: p._id,
        providerName: p.name,
        providerType: p.type,
        modelId: m.modelId,
        modelName: discovered?.name || m.modelName || m.modelId,
        isLocal: discovered?.isLocal ?? p.isLocal,
        contextWindow: discovered?.contextWindow || null,
        parameterSize: discovered?.parameterSize || null
      });
    }

    // Resolve test cases
    const tcFilter = { enabled: true };
    if (testCaseIds.length > 0) {
      tcFilter._id = { $in: testCaseIds };
    } else {
      tcFilter.suiteId = { $in: suiteIds };
    }
    const testCases = await BenchmarkTestCase.find(tcFilter).lean();
    if (testCases.length === 0) {
      return res.status(400).json({ success: false, error: { message: 'No enabled test cases found in selected suites.' } });
    }

    let profile = scoringProfileId
      ? await BenchmarkScoringProfile.findById(scoringProfileId).lean()
      : await BenchmarkScoringProfile.findOne({ isDefault: true }).lean();

    const repetitions = Math.min(5, Math.max(1, Number(executionConfig.repetitions) || 1));
    const safeExecConfig = {
      repetitions,
      maxConcurrency: Math.min(8, Math.max(1, Number(executionConfig.maxConcurrency) || 2)),
      timeoutMs: Math.min(300000, Math.max(5000, Number(executionConfig.timeoutMs) || 120000)),
      retryCount: Math.min(3, Math.max(0, Number(executionConfig.retryCount ?? 1))),
      temperature: executionConfig.temperature !== undefined ? Number(executionConfig.temperature) : 0.2,
      maxTokens: Math.min(8192, Math.max(64, Number(executionConfig.maxTokens) || 1024)),
      useJudge: Boolean(executionConfig.useJudge),
      judgeProviderId: executionConfig.judgeProviderId || null,
      judgeModelId: executionConfig.judgeModelId || null,
      allowSelfJudge: Boolean(executionConfig.allowSelfJudge),
      useEmbeddings: Boolean(executionConfig.useEmbeddings),
      duplicationThreshold: Number(executionConfig.duplicationThreshold) || profile?.duplicationThreshold || 0.78
    };

    const totalTests = selectedModels.length * testCases.length * repetitions;

    const run = await BenchmarkRun.create({
      name: (name || `Benchmark Run ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`).trim(),
      description,
      selectedModels,
      selectedSuites: suiteIds,
      selectedTestCaseIds: testCases.map((t) => t._id),
      executionConfig: safeExecConfig,
      scoringProfileId: profile?._id || null,
      scoringSnapshot: profile
        ? {
            name: profile.name,
            version: profile.version,
            qualityWeights: profile.qualityWeights,
            performanceWeights: profile.performanceWeights
          }
        : { name: 'Default Balanced', version: 1, qualityWeights: DEFAULT_QUALITY_WEIGHTS },
      status: 'queued',
      totalTests,
      createdBy: req.user._id
    });

    // Pre-create pending execution documents for real-time progress tracking
    const execDocs = [];
    for (const modelSnap of selectedModels) {
      for (const tc of testCases) {
        for (let rep = 1; rep <= repetitions; rep++) {
          execDocs.push({
            runId: run._id,
            modelKey: modelSnap.modelKey,
            providerId: modelSnap.providerId,
            providerName: modelSnap.providerName,
            providerType: modelSnap.providerType,
            modelId: modelSnap.modelId,
            modelName: modelSnap.modelName,
            isLocal: modelSnap.isLocal,
            testCaseId: tc._id,
            testCode: tc.testCode,
            testCaseName: tc.name,
            category: tc.category,
            repetitionIndex: rep,
            status: 'pending',
            systemPrompt: tc.systemPrompt || '',
            prompt: tc.userPrompt,
            referenceAnswer: tc.referenceAnswer || tc.expectedOutput || ''
          });
        }
      }
    }
    await BenchmarkTestExecution.insertMany(execDocs);

    startBenchmarkRunInBackground(run._id);

    res.status(201).json({ success: true, run });
  } catch (err) {
    next(err);
  }
}

export async function getRunDetails(req, res, next) {
  try {
    const run = await BenchmarkRun.findById(req.params.id).populate('selectedSuites', 'name category').lean();
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });
    res.json({ success: true, run });
  } catch (err) {
    next(err);
  }
}

export async function getRunProgress(req, res, next) {
  try {
    const run = await BenchmarkRun.findById(req.params.id)
      .select('name status totalTests completedTests failedTests cancelledTests currentModel currentTest startedAt completedAt durationMs logs')
      .lean();
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });

    const doneCount = (run.completedTests || 0) + (run.failedTests || 0) + (run.cancelledTests || 0);
    const remainingTests = Math.max(0, (run.totalTests || 0) - doneCount);
    const progressPct = run.totalTests > 0 ? Math.round((doneCount / run.totalTests) * 100) : 0;

    let etaSeconds = null;
    if (run.status === 'running' && run.startedAt && doneCount > 0 && remainingTests > 0) {
      const elapsedMs = Date.now() - new Date(run.startedAt).getTime();
      const msPerTest = elapsedMs / doneCount;
      etaSeconds = Math.round((msPerTest * remainingTests) / 1000);
    }

    res.json({
      success: true,
      progress: {
        ...run,
        doneCount,
        remainingTests,
        progressPct,
        etaSeconds
      }
    });
  } catch (err) {
    next(err);
  }
}

export async function pauseRun(req, res, next) {
  try {
    const run = await pauseBenchmarkRun(req.params.id);
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });
    res.json({ success: true, run });
  } catch (err) {
    next(err);
  }
}

export async function resumeRun(req, res, next) {
  try {
    const run = await resumeBenchmarkRun(req.params.id);
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });
    res.json({ success: true, run });
  } catch (err) {
    next(err);
  }
}

export async function cancelRun(req, res, next) {
  try {
    const run = await cancelBenchmarkRun(req.params.id);
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });
    res.json({ success: true, run });
  } catch (err) {
    next(err);
  }
}

export async function retryFailedInRun(req, res, next) {
  try {
    const run = await BenchmarkRun.findById(req.params.id);
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });

    const reset = await BenchmarkTestExecution.updateMany(
      { runId: run._id, status: { $in: ['failed', 'cancelled'] } },
      { status: 'pending', errorMessage: null, failureType: null }
    );
    if (reset.modifiedCount === 0) {
      return res.json({ success: true, message: 'No failed or cancelled tests to retry.', run });
    }

    run.failedTests = 0;
    run.cancelledTests = 0;
    run.status = 'running';
    run.completedAt = null;
    await run.save();

    startBenchmarkRunInBackground(run._id);
    res.json({ success: true, retriedCount: reset.modifiedCount, run });
  } catch (err) {
    next(err);
  }
}

export async function repeatRun(req, res, next) {
  try {
    const prev = await BenchmarkRun.findById(req.params.id).lean();
    if (!prev) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });

    req.body = {
      name: `${prev.name} (Repeat)`,
      description: prev.description,
      models: prev.selectedModels.map((m) => ({
        providerId: m.providerId,
        modelId: m.modelId,
        modelName: m.modelName
      })),
      suiteIds: prev.selectedSuites,
      testCaseIds: prev.selectedTestCaseIds,
      executionConfig: prev.executionConfig,
      scoringProfileId: prev.scoringProfileId
    };
    return createAndStartRun(req, res, next);
  } catch (err) {
    next(err);
  }
}

export async function deleteRun(req, res, next) {
  try {
    const run = await BenchmarkRun.findById(req.params.id);
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });
    if (run.status === 'running') {
      await cancelBenchmarkRun(run._id);
    }
    await BenchmarkTestExecution.deleteMany({ runId: run._id });
    await BenchmarkRun.findByIdAndDelete(run._id);
    res.json({ success: true, message: 'Benchmark run deleted.' });
  } catch (err) {
    next(err);
  }
}

export async function getRunResults(req, res, next) {
  try {
    const { modelKey, category, passed, status, failureType, page = 1, limit = 25 } = req.query;
    const filter = { runId: req.params.id };
    if (modelKey) filter.modelKey = modelKey;
    if (category) filter.category = category;
    if (status) filter.status = status;
    if (failureType) filter.failureType = failureType;
    if (passed !== undefined) filter.passed = passed === 'true';

    const p = Math.max(1, Number(page));
    const l = Math.min(200, Math.max(1, Number(limit)));
    const [executions, total] = await Promise.all([
      BenchmarkTestExecution.find(filter).sort({ createdAt: 1 }).skip((p - 1) * l).limit(l).lean(),
      BenchmarkTestExecution.countDocuments(filter)
    ]);

    res.json({ success: true, total, page: p, limit: l, results: executions });
  } catch (err) {
    next(err);
  }
}

export async function exportRun(req, res, next) {
  try {
    const format = (req.query.format || 'json').toLowerCase();
    const run = await BenchmarkRun.findById(req.params.id).populate('selectedSuites', 'name category').lean();
    if (!run) return res.status(404).json({ success: false, error: { message: 'Benchmark run not found.' } });

    const executions = await BenchmarkTestExecution.find({ runId: run._id }).lean();
    const failedTests = executions.filter((e) => !e.passed || e.status === 'failed');

    if (format === 'csv') {
      const headers = [
        'TestCode', 'TestName', 'Category', 'Model', 'Provider', 'Status', 'Passed',
        'QualityScore', 'InstructionScore', 'AccuracyScore', 'HallucinationScore',
        'RepetitionScore', 'StructuredScore', 'CodingScore', 'DuplicateRatePct',
        'LatencyMs', 'TTFTMs', 'TokensPerSec', 'PromptTokens', 'CompletionTokens',
        'TotalTokens', 'TokenSource', 'Cost', 'FailureType', 'ErrorMessage'
      ];
      const rows = executions.map((e) => [
        e.testCode, e.testCaseName, e.category, e.modelId, e.providerName, e.status, e.passed,
        e.qualityScore, e.scores?.instructionFollowing, e.scores?.accuracy, e.scores?.hallucination,
        e.scores?.repetition, e.scores?.structuredOutput, e.scores?.coding, e.duplicationReport?.duplicateRate,
        e.latencyMs, e.ttftMs, e.tokensPerSec, e.promptTokens, e.completionTokens,
        e.totalTokens, e.tokenSource, e.cost, e.failureType, e.errorMessage
      ].map(escapeCsvCell).join(','));

      const csv = [headers.join(','), ...rows].join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="benchmark-${run._id}.csv"`);
      return res.send(csv);
    }

    if (format === 'report') {
      const leaderboard = sortSummariesByProfile(run.modelSummaries || [], 'best_balanced');
      const report = {
        reportTitle: `NeuroAI Model Benchmark Report — ${run.name}`,
        generatedAt: new Date().toISOString(),
        sections: {
          '1_executive_summary': {
            runName: run.name,
            status: run.status,
            modelsEvaluated: run.selectedModels.length,
            totalExecutions: run.totalTests,
            completedExecutions: run.completedTests,
            failedExecutions: run.failedTests,
            topBalancedModel: leaderboard[0]?.modelId || null,
            topQualityModel: sortSummariesByProfile(run.modelSummaries || [], 'best_quality')[0]?.modelId || null,
            fastestModel: sortSummariesByProfile(run.modelSummaries || [], 'fastest')[0]?.modelId || null
          },
          '2_benchmark_configuration': run.executionConfig,
          '3_models_tested': run.selectedModels,
          '4_test_suites': run.selectedSuites,
          '5_overall_leaderboard': leaderboard,
          '6_quality_comparison': sortSummariesByProfile(run.modelSummaries || [], 'best_quality'),
          '7_performance_comparison': sortSummariesByProfile(run.modelSummaries || [], 'fastest'),
          '8_cost_comparison': (run.modelSummaries || []).map((m) => ({
            modelId: m.modelId,
            totalCost: m.totalCost,
            costPer1kRequests: m.costPer1kRequests,
            costPerSuccessfulTest: m.costPerSuccessfulTest,
            currency: m.currency
          })),
          '9_reliability_comparison': (run.modelSummaries || []).map((m) => ({
            modelId: m.modelId,
            reliabilityScore: m.reliabilityScore,
            passRate: m.passRate,
            failedTests: m.failedTests
          })),
          '10_category_level_results': (run.modelSummaries || []).map((m) => ({
            modelId: m.modelId,
            categoryBreakdown: m.categoryBreakdown
          })),
          '11_failed_tests': failedTests.slice(0, 100).map((f) => ({
            testCode: f.testCode,
            testCaseName: f.testCaseName,
            modelId: f.modelId,
            failureType: f.failureType,
            errorMessage: f.errorMessage,
            evaluations: f.evaluations
          })),
          '12_repetition_analysis': (run.modelSummaries || []).map((m) => ({
            modelId: m.modelId,
            avgDuplicateRatePct: m.avgDuplicateRate,
            repetitionScore: m.scores?.repetition
          })),
          '13_recommendations': leaderboard.length > 0
            ? [
                `Best overall balanced model: ${leaderboard[0].modelId} (Quality: ${leaderboard[0].qualityScore ?? 'N/A'}, Latency: ${leaderboard[0].avgLatencyMs}ms).`,
                `Fastest model: ${sortSummariesByProfile(run.modelSummaries || [], 'fastest')[0]?.modelId}.`
              ]
            : ['Execute benchmark tests to generate recommendations.'],
          '14_limitations': [
            'Automated hallucination and relevance checks are heuristic or judge-assisted; critical enterprise facts require manual verification.',
            'Local hardware cost estimates depend on configured hourly operational rates; unconfigured local models report cost as unavailable.'
          ]
        }
      };
      res.setHeader('Content-Disposition', `attachment; filename="benchmark-report-${run._id}.json"`);
      return res.json(report);
    }

    res.setHeader('Content-Disposition', `attachment; filename="benchmark-${run._id}.json"`);
    res.json({ run, executions });
  } catch (err) {
    next(err);
  }
}

/* ======================================================
 * OVERVIEW, LEADERBOARD, COMPARISON & MODEL DETAILS
 * ====================================================== */
export async function getBenchmarkOverview(req, res, next) {
  try {
    await ensureDefaultProviders();
    await ensureBenchmarkSeedData();

    const [totalRuns, totalSuites, totalTestCases, execAgg, latestRun, recentRuns] = await Promise.all([
      BenchmarkRun.countDocuments(),
      BenchmarkSuite.countDocuments(),
      BenchmarkTestCase.countDocuments(),
      BenchmarkTestExecution.aggregate([
        {
          $group: {
            _id: null,
            totalExecutions: { $sum: 1 },
            completed: { $sum: { $cond: [{ $eq: ['$status', 'completed'] }, 1, 0] } },
            failed: { $sum: { $cond: [{ $eq: ['$status', 'failed'] }, 1, 0] } },
            avgQuality: { $avg: '$qualityScore' },
            avgLatency: { $avg: { $cond: [{ $gt: ['$latencyMs', 0] }, '$latencyMs', null] } },
            avgTps: { $avg: { $cond: [{ $gt: ['$tokensPerSec', 0] }, '$tokensPerSec', null] } },
            totalCost: { $sum: { $ifNull: ['$cost', 0] } }
          }
        }
      ]),
      BenchmarkRun.findOne({ status: 'completed' }).sort({ completedAt: -1 }).lean(),
      BenchmarkRun.find().select('-logs').sort({ createdAt: -1 }).limit(5).lean()
    ]);

    const distinctModels = await BenchmarkTestExecution.distinct('modelKey');
    const stats = execAgg[0] || {
      totalExecutions: 0,
      completed: 0,
      failed: 0,
      avgQuality: null,
      avgLatency: 0,
      avgTps: 0,
      totalCost: 0
    };

    const failedPct =
      stats.totalExecutions > 0 ? Number(((stats.failed / stats.totalExecutions) * 100).toFixed(1)) : 0;

    let bestPerformingModel = null;
    if (latestRun?.modelSummaries?.length > 0) {
      bestPerformingModel = sortSummariesByProfile(latestRun.modelSummaries, 'best_quality')[0];
    }

    res.json({
      success: true,
      overview: {
        totalRuns,
        totalSuites,
        totalTestCases,
        totalModelsEvaluated: distinctModels.length,
        totalExecutions: stats.totalExecutions,
        avgQualityScore: stats.avgQuality !== null ? Number(stats.avgQuality.toFixed(1)) : null,
        avgLatencyMs: stats.avgLatency ? Math.round(stats.avgLatency) : 0,
        avgTokensPerSec: stats.avgTps ? Number(stats.avgTps.toFixed(1)) : 0,
        totalBenchmarkCost: Number((stats.totalCost || 0).toFixed(4)),
        failedTestPercentage: failedPct,
        lastExecutionAt: latestRun?.completedAt || null,
        bestPerformingModel,
        recentRuns
      }
    });
  } catch (err) {
    next(err);
  }
}

function parseModelParamB(modelId = '') {
  const m = String(modelId).toLowerCase().match(/(\d+(?:\.\d+)?)\s*b\b/);
  return m ? Number(m[1]) : null;
}

export async function getLeaderboard(req, res, next) {
  try {
    const { profile = 'best_balanced', provider, category, isLocal, runId, model, modelSize, dateFrom, dateTo } = req.query;

    const filter = { status: { $in: ['completed', 'failed'] } };
    if (runId) filter.runId = new mongoose.Types.ObjectId(runId);
    if (category) filter.category = category;
    if (isLocal !== undefined && isLocal !== '') filter.isLocal = isLocal === 'true';
    if (provider) filter.providerType = provider;
    if (model) {
      filter.$or = [
        { modelId: { $regex: model, $options: 'i' } },
        { modelName: { $regex: model, $options: 'i' } },
        { providerName: { $regex: model, $options: 'i' } }
      ];
    }
    if (dateFrom || dateTo) {
      filter.createdAt = {};
      if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
      if (dateTo) filter.createdAt.$lte = new Date(dateTo);
    }

    const executions = await BenchmarkTestExecution.find(filter).lean();
    const activeProfile = await BenchmarkScoringProfile.findOne({ rankingProfile: profile }).lean();
    const weights = activeProfile?.qualityWeights || DEFAULT_QUALITY_WEIGHTS;

    let summaries = buildRunModelSummaries({ selectedModels: [] }, executions, weights, activeProfile?.performanceWeights);
    if (modelSize) {
      summaries = summaries.filter((s) => {
        const b = parseModelParamB(s.modelId);
        if (b === null) return modelSize === 'unknown';
        if (modelSize === 'small') return b <= 4;
        if (modelSize === 'medium') return b > 4 && b <= 14;
        if (modelSize === 'large') return b > 14;
        return true;
      });
    }
    const ranked = sortSummariesByProfile(summaries, profile);

    res.json({ success: true, profile, count: ranked.length, leaderboard: ranked });
  } catch (err) {
    next(err);
  }
}

export async function compareModels(req, res, next) {
  try {
    const { modelKeys = [], runId = null, category = null, profile = 'best_balanced' } = req.body;
    if (!Array.isArray(modelKeys) || modelKeys.length < 2 || modelKeys.length > 10) {
      return res.status(400).json({
        success: false,
        error: { message: 'Select between 2 and 10 models to compare.' }
      });
    }

    const filter = { modelKey: { $in: modelKeys } };
    if (runId) filter.runId = new mongoose.Types.ObjectId(runId);
    if (category) filter.category = category;

    const executions = await BenchmarkTestExecution.find(filter).lean();
    const summaries = buildRunModelSummaries({ selectedModels: [] }, executions);
    const ranked = sortSummariesByProfile(summaries, profile);

    const comparabilityNotes = [];
    const hasLocal = ranked.some((m) => m.isLocal);
    const hasRemote = ranked.some((m) => !m.isLocal);
    if (hasLocal && hasRemote) {
      comparabilityNotes.push('Comparing local and remote models: latency/cost reflect different hosting environments.');
    }
    const tokenStatuses = [...new Set(ranked.map((m) => m.tokenAccuracyStatus))];
    if (tokenStatuses.includes('estimated') || tokenStatuses.includes('mixed')) {
      comparabilityNotes.push('One or more models used estimated token counts because provider-reported usage was unavailable.');
    }
    const coverages = ranked.map((m) => m.qualityCoverage || 0);
    if (coverages.length > 1 && Math.max(...coverages) - Math.min(...coverages) > 15) {
      comparabilityNotes.push('Test coverage differs across models; weighted Quality Scores are normalized to evaluated metrics only.');
    }

    res.json({ success: true, comparison: ranked, comparabilityNotes });
  } catch (err) {
    next(err);
  }
}

export async function getModelEvaluationDetails(req, res, next) {
  try {
    const modelKey = decodeURIComponent(req.params.modelId);
    const matchFilter = modelKey.includes('::') ? { modelKey } : { modelId: modelKey };

    const executions = await BenchmarkTestExecution.find(matchFilter).sort({ createdAt: -1 }).limit(300).lean();
    if (executions.length === 0) {
      return res.status(404).json({ success: false, error: { message: 'No benchmark data found for this model.' } });
    }

    const [summary] = buildRunModelSummaries({ selectedModels: [] }, executions);
    const runs = await BenchmarkRun.find({ 'selectedModels.modelKey': executions[0].modelKey })
      .select('name status createdAt completedAt durationMs totalTests completedTests failedTests')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    const repetitionFindings = executions
      .filter(
        (e) =>
          e.duplicationReport &&
          (e.duplicationReport.duplicateItems > 0 || (e.duplicationReport.semanticOverlaps || 0) > 0)
      )
      .slice(0, 15)
      .map((e) => ({
        executionId: e._id,
        testCaseName: e.testCaseName,
        duplicateRate: e.duplicationReport.duplicateRate,
        uniqueItems: e.duplicationReport.uniqueItems,
        totalItems: e.duplicationReport.totalItems,
        exactDuplicates: e.duplicationReport.exactDuplicates ?? e.duplicationReport.duplicateItems ?? 0,
        semanticOverlaps: e.duplicationReport.semanticOverlaps ?? 0,
        distinctConceptEstimate: e.duplicationReport.distinctConceptEstimate ?? e.duplicationReport.uniqueItems,
        status: e.duplicationReport.status || 'WARN',
        repeatedGroups: e.duplicationReport.repeatedGroups || [],
        semanticOverlapGroups: e.duplicationReport.semanticOverlapGroups || [],
        conceptClusters: e.duplicationReport.conceptClusters || []
      }));

    res.json({
      success: true,
      model: summary,
      history: runs,
      passedTests: executions.filter((e) => e.passed).slice(0, 50),
      failedTests: executions.filter((e) => !e.passed || e.status === 'failed').slice(0, 50),
      repetitionFindings,
      samples: executions.filter((e) => e.status === 'completed').slice(0, 20)
    });
  } catch (err) {
    next(err);
  }
}

export async function overrideExecutionReview(req, res, next) {
  try {
    const { overrideScore, passed, notes = '' } = req.body;
    const execDoc = await BenchmarkTestExecution.findById(req.params.executionId);
    if (!execDoc) {
      return res.status(404).json({ success: false, error: { message: 'Execution record not found.' } });
    }

    execDoc.manualReview = {
      overridden: true,
      overrideScore: overrideScore !== undefined ? Number(overrideScore) : execDoc.qualityScore,
      passed: typeof passed === 'boolean' ? passed : execDoc.passed,
      reviewerId: req.user._id,
      notes,
      reviewedAt: new Date()
    };
    if (typeof passed === 'boolean') execDoc.passed = passed;
    if (overrideScore !== undefined) execDoc.qualityScore = Number(overrideScore);
    await execDoc.save();

    // Refresh parent run summaries
    const run = await BenchmarkRun.findById(execDoc.runId);
    if (run) {
      const allExecs = await BenchmarkTestExecution.find({ runId: run._id }).lean();
      run.modelSummaries = buildRunModelSummaries(
        run,
        allExecs,
        run.scoringSnapshot?.qualityWeights || DEFAULT_QUALITY_WEIGHTS
      );
      await run.save();
    }

    res.json({ success: true, execution: execDoc });
  } catch (err) {
    next(err);
  }
}

/* ======================================================
 * SCORING PROFILES
 * ====================================================== */
export async function listScoringProfiles(req, res, next) {
  try {
    await ensureBenchmarkSeedData();
    const profiles = await BenchmarkScoringProfile.find().sort({ isDefault: -1, name: 1 }).lean();
    res.json({ success: true, profiles });
  } catch (err) {
    next(err);
  }
}

export async function createScoringProfile(req, res, next) {
  try {
    const { name, description = '', rankingProfile = 'custom', qualityWeights, performanceWeights, duplicationThreshold = 0.78 } = req.body;
    if (!name) return res.status(400).json({ success: false, error: { message: 'Profile name is required.' } });

    const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
    const profile = await BenchmarkScoringProfile.create({
      name: name.trim(),
      slug,
      description,
      rankingProfile,
      qualityWeights: qualityWeights || DEFAULT_QUALITY_WEIGHTS,
      performanceWeights: performanceWeights || { latency: 35, throughput: 25, tokenEfficiency: 20, costEfficiency: 20 },
      duplicationThreshold: Number(duplicationThreshold) || 0.78,
      version: 1,
      versionHistory: [{ version: 1, qualityWeights, performanceWeights, duplicationThreshold, updatedBy: req.user._id }],
      createdBy: req.user._id
    });
    res.status(201).json({ success: true, profile });
  } catch (err) {
    next(err);
  }
}

export async function updateScoringProfile(req, res, next) {
  try {
    const profile = await BenchmarkScoringProfile.findById(req.params.id);
    if (!profile) return res.status(404).json({ success: false, error: { message: 'Scoring profile not found.' } });

    const { name, description, qualityWeights, performanceWeights, duplicationThreshold } = req.body;
    if (name) profile.name = name.trim();
    if (description !== undefined) profile.description = description;
    if (qualityWeights) profile.qualityWeights = qualityWeights;
    if (performanceWeights) profile.performanceWeights = performanceWeights;
    if (duplicationThreshold !== undefined) profile.duplicationThreshold = Number(duplicationThreshold);

    profile.version = (profile.version || 1) + 1;
    profile.versionHistory.push({
      version: profile.version,
      qualityWeights: profile.qualityWeights,
      performanceWeights: profile.performanceWeights,
      duplicationThreshold: profile.duplicationThreshold,
      updatedBy: req.user._id,
      updatedAt: new Date()
    });
    await profile.save();

    res.json({ success: true, profile });
  } catch (err) {
    next(err);
  }
}
