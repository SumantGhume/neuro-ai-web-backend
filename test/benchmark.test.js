import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dotenv from 'dotenv';
import app from '../src/server.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { disconnectRedis } from '../src/config/redis.js';
import { AIProvider } from '../src/models/AIProvider.js';
import { BenchmarkSuite } from '../src/models/BenchmarkSuite.js';
import { BenchmarkTestCase } from '../src/models/BenchmarkTestCase.js';
import { BenchmarkRun } from '../src/models/BenchmarkRun.js';
import { BenchmarkTestExecution } from '../src/models/BenchmarkTestExecution.js';
import { detectResponseDuplication } from '../src/services/benchmark/duplicationDetector.js';
import { evaluateExecution } from '../src/services/benchmark/evaluators.js';
import { computeWeightedQualityScore } from '../src/services/benchmark/scoringEngine.js';
import { computeExecutionCost } from '../src/services/benchmark/providerService.js';
import { runLlmJudge } from '../src/services/benchmark/judgeEvaluator.js';

dotenv.config();

let server;
let baseUrl;
let mockAiServer;
let mockAiPort;
let adminToken;
let clientToken;

const createdProviderIds = [];
const createdSuiteIds = [];
const createdRunIds = [];
let transientAttempts = 0;

test.before(async () => {
  await connectDB();

  // Spin up isolated local HTTP OpenAI-compatible mock server for deterministic benchmark execution tests
  await new Promise((resolve) => {
    mockAiServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/v1/models') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(
            JSON.stringify({
              data: [
                { id: 'test-model-alpha', context_window: 8192 },
                { id: 'test-model-beta', context_window: 4096 },
                { id: 'test-model-timeout', context_window: 4096 },
                { id: 'test-model-flaky', context_window: 4096 }
              ]
            })
          );
        }

        if (req.url === '/v1/chat/completions') {
          const parsed = JSON.parse(body || '{}');
          const model = parsed.model;
          const prompt = parsed.messages?.[parsed.messages.length - 1]?.content || '';

          if (model === 'test-model-timeout') {
            // Deliberately hold longer than timeoutMs to test timeout handling
            return setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ choices: [{ message: { content: 'late' } }] }));
              }
            }, 8000);
          }

          if (model === 'test-model-flaky') {
            transientAttempts++;
            if (transientAttempts === 1) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              return res.end(JSON.stringify({ error: 'Transient 503 overload' }));
            }
          }

          let content = 'Default response';
          if (prompt.includes('JSON')) {
            content = JSON.stringify({ tenantName: 'Acme AI', plan: 'growth', monthlyQuota: 500000, active: true });
          } else if (prompt.includes('twoSum')) {
            content = 'function twoSum(nums, target) { for (let i=0;i<nums.length;i++) for (let j=i+1;j<nums.length;j++) if (nums[i]+nums[j]===target) return [i,j]; return []; }';
          } else if (prompt.includes('judge')) {
            content = JSON.stringify({
              scores: { accuracy: 92, instruction_following: 90, relevance: 95, hallucination: 94, completeness: 90 },
              pass: true,
              issues: [],
              reason: 'Accurate and concise.'
            });
          } else {
            content = '1. First point\n2. Second point\n3. Third point\n4. Fourth point\n5. Fifth point';
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(
            JSON.stringify({
              id: 'mock_1',
              choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 20, completion_tokens: 40, total_tokens: 60 }
            })
          );
        }

        res.writeHead(404);
        res.end();
      });
    });
    mockAiServer.listen(0, '127.0.0.1', () => {
      mockAiPort = mockAiServer.address().port;
      resolve();
    });
  });

  await new Promise((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  // Login as Super Admin & Client
  const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@neuroai.dev', password: 'Admin@123456' })
  });
  adminToken = (await adminRes.json()).token;

  const clientRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'client@neuroai.dev', password: 'Client@123456' })
  });
  clientToken = (await clientRes.json()).token;
});

test.after(async () => {
  if (createdRunIds.length > 0) {
    await BenchmarkTestExecution.deleteMany({ runId: { $in: createdRunIds } });
    await BenchmarkRun.deleteMany({ _id: { $in: createdRunIds } });
  }
  if (createdSuiteIds.length > 0) {
    await BenchmarkTestCase.deleteMany({ suiteId: { $in: createdSuiteIds } });
    await BenchmarkSuite.deleteMany({ _id: { $in: createdSuiteIds } });
  }
  if (createdProviderIds.length > 0) {
    await AIProvider.deleteMany({ _id: { $in: createdProviderIds } });
  }
  if (mockAiServer) await new Promise((r) => mockAiServer.close(r));
  if (server) await new Promise((r) => server.close(r));
  await disconnectDB();
  await disconnectRedis();
});

test('Unit: Duplication Detector identifies repeated items in 45-point list without false positives on domain terms', async () => {
  const uniqueTopics = [
    'Multi-tenant rate limiting isolates noisy neighbor spikes across API clients.',
    'Multi-tenant rate limiting protects GPU memory from concurrent request exhaustion.',
    'Multi-tenant rate limiting enforces per-plan RPM tiers in Redis sliding windows.',
    'Multi-tenant rate limiting ensures fair bandwidth scheduling for starter accounts.',
    'Multi-tenant rate limiting prevents sudden billing shocks from infinite client loops.',
    'Multi-tenant rate limiting triggers automated 429 Retry-After headers gracefully.',
    'Multi-tenant rate limiting improves p99 latency predictability under heavy traffic.',
    'Multi-tenant rate limiting enables granular key-level scope overrides for microservices.',
    'Multi-tenant rate limiting mitigates brute-force credential stuffing against auth routes.',
    'Multi-tenant rate limiting supports priority burst allowances for enterprise SLA tiers.',
    'Multi-tenant rate limiting tracks hourly consumption trends for capacity planning.',
    'Multi-tenant rate limiting stabilizes downstream Ollama inference worker queues.',
    'Multi-tenant rate limiting minimizes cold-start thrashing across containerized replicas.',
    'Multi-tenant rate limiting safeguards PostgreSQL connection pools from web surges.',
    'Multi-tenant rate limiting aligns compute allocation cleanly with prepaid credit balances.',
    'Multi-tenant rate limiting simplifies compliance auditing across departmental accounts.',
    'Multi-tenant rate limiting throttles automated scrapers exhausting embedding vectors.',
    'Multi-tenant rate limiting distinguishes test-environment sandbox traffic from live keys.',
    'Multi-tenant rate limiting reduces dropped socket errors during regional failover events.',
    'Multi-tenant rate limiting enforces per-endpoint cost weights across vision and OCR.',
    'Multi-tenant rate limiting enables real-time telemetry alerts when quotas approach ceiling.',
    'Multi-tenant rate limiting supports webhook notifications prior to temporary suspension.',
    'Multi-tenant rate limiting balances throughput fairly during peak morning enterprise logins.'
  ];
  const lines = uniqueTopics.map((t, idx) => `${idx + 1}. ${t}`);
  for (let i = 0; i < 22; i++) {
    lines.push(`${24 + i}. ${uniqueTopics[i + 1]}`);
  }
  const report = await detectResponseDuplication(lines.join('\n'), { threshold: 0.78 });
  assert.equal(report.totalItems, 45);
  assert.equal(report.uniqueItems, 23);
  assert.equal(report.duplicateItems, 22);
  assert.ok(report.duplicateRate > 48 && report.duplicateRate < 50);
  assert.equal(report.repeatedGroups.length, 22);
});

test('Unit: Evaluators score JSON schema, exact item count, and isolated coding VM assertions', async () => {
  const jsonEval = await evaluateExecution({
    testCase: {
      category: 'structured_output',
      userPrompt: 'Return tenant JSON',
      evaluationMethods: ['json_schema'],
      requiredOutputSchema: {
        required: ['tenantName', 'plan', 'monthlyQuota', 'active'],
        additionalProperties: false,
        properties: { tenantName: { type: 'string' }, plan: { type: 'string', enum: ['growth'] }, monthlyQuota: { type: 'number' }, active: { type: 'boolean' } }
      }
    },
    responseText: '{"tenantName":"Acme","plan":"growth","monthlyQuota":500,"active":true}'
  });
  assert.equal(jsonEval.scores.structuredOutput, 100);
  assert.equal(jsonEval.passed, true);

  const countEval = await evaluateExecution({
    testCase: {
      category: 'instruction_following',
      userPrompt: 'List 5 points',
      evaluationMethods: ['rule_based'],
      evaluationConfig: { expectedCount: 5, requireNumbered: true }
    },
    responseText: '1. Alpha first benefit\n2. Beta second benefit\n3. Gamma third benefit\n4. Delta fourth benefit\n5. Epsilon fifth benefit'
  });
  assert.equal(countEval.scores.instructionFollowing, 100);
  assert.equal(countEval.passed, true);

  const codeEval = await evaluateExecution({
    testCase: {
      category: 'coding',
      userPrompt: 'Write twoSum',
      evaluationMethods: ['code_execution'],
      evaluationConfig: {
        language: 'javascript',
        functionName: 'twoSum',
        unitTests: [{ args: [[2, 7, 11], 9], expected: [0, 1] }, { args: [[1, 2], 9], expected: [] }]
      }
    },
    responseText: '```js\nfunction twoSum(nums, t){ for(let i=0;i<nums.length;i++) for(let j=i+1;j<nums.length;j++) if(nums[i]+nums[j]===t) return [i,j]; return []; }\n```'
  });
  assert.equal(codeEval.scores.coding, 100);
  assert.equal(codeEval.passed, true);

  // Security check: block unsafe code touching process/require
  const unsafeEval = await evaluateExecution({
    testCase: {
      category: 'coding',
      userPrompt: 'Write twoSum',
      evaluationMethods: ['code_execution'],
      evaluationConfig: { language: 'javascript', functionName: 'twoSum', unitTests: [{ args: [[1], 1], expected: [] }] }
    },
    responseText: 'function twoSum(){ return process.env; }'
  });
  assert.equal(unsafeEval.passed, false);
});

test('Unit: Coverage-aware Scoring Engine never assigns zero to unevaluated metrics', () => {
  const res = computeWeightedQualityScore({ accuracy: 90, repetition: 100, relevance: 80 });
  // Only accuracy(25), repetition(10), relevance(10) = 45 total weight out of 100
  assert.equal(res.qualityCoverage, 45);
  const expected = Number(((90 * 25 + 100 * 10 + 80 * 10) / 45).toFixed(2));
  assert.equal(res.qualityScore, expected);
});

test('Unit: Cost calculation handles configured rates vs unknown local rates cleanly', () => {
  const cloudCost = computeExecutionCost({
    provider: { defaultInputCostPer1M: 1.0, defaultOutputCostPer1M: 2.0, currency: 'USD' },
    promptTokens: 500000,
    completionTokens: 250000,
    latencyMs: 1000
  });
  assert.equal(cloudCost.costAvailable, true);
  assert.equal(cloudCost.cost, 1.0);

  const localUnknown = computeExecutionCost({
    provider: { isLocal: true, currency: 'USD' },
    promptTokens: 500,
    completionTokens: 500,
    latencyMs: 1000
  });
  assert.equal(localUnknown.costAvailable, false);
  assert.equal(localUnknown.cost, null);
});

test('Authorization: Non-admin Client blocked from Benchmark & Provider APIs with 403', async () => {
  const res1 = await fetch(`${baseUrl}/api/benchmarks/overview`, {
    headers: { Authorization: `Bearer ${clientToken}` }
  });
  assert.equal(res1.status, 403);

  const res2 = await fetch(`${baseUrl}/api/providers`, {
    headers: { Authorization: `Bearer ${clientToken}` }
  });
  assert.equal(res2.status, 403);
});

test('Seed & Suites CRUD: Seeds 100+ tests, supports Suite Create/Update/Duplicate/Import/Export/Delete + Pagination', async () => {
  const listRes = await fetch(`${baseUrl}/api/benchmarks/suites`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.ok(listData.suites.length >= 10);

  const tcRes = await fetch(`${baseUrl}/api/benchmarks/test-cases?page=1&limit=10`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const tcData = await tcRes.json();
  assert.ok(tcData.total >= 100);
  assert.equal(tcData.testCases.length, 10);

  // Create Suite
  const createRes = await fetch(`${baseUrl}/api/benchmarks/suites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Integration Custom Suite', category: 'custom', description: 'Automated test suite' })
  });
  assert.equal(createRes.status, 201);
  const suiteId = (await createRes.json()).suite._id;
  createdSuiteIds.push(suiteId);

  // Update Suite
  const patchRes = await fetch(`${baseUrl}/api/benchmarks/suites/${suiteId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ description: 'Updated description' })
  });
  assert.equal(patchRes.status, 200);

  // Import Test Cases
  const impRes = await fetch(`${baseUrl}/api/benchmarks/suites/${suiteId}/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      testCases: [
        {
          name: 'Imported JSON Test',
          category: 'structured_output',
          userPrompt: 'Return tenant JSON',
          evaluationMethods: ['json_schema'],
          requiredOutputSchema: { required: ['tenantName', 'plan', 'monthlyQuota', 'active'] }
        },
        {
          name: 'Imported Coding Test',
          category: 'coding',
          userPrompt: 'Write twoSum function',
          evaluationMethods: ['code_execution'],
          evaluationConfig: { language: 'javascript', functionName: 'twoSum', unitTests: [{ args: [[2, 7], 9], expected: [0, 1] }] }
        }
      ]
    })
  });
  assert.equal(impRes.status, 201);
  assert.equal((await impRes.json()).importedCount, 2);

  // Duplicate Suite
  const dupRes = await fetch(`${baseUrl}/api/benchmarks/suites/${suiteId}/duplicate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(dupRes.status, 201);
  const dupId = (await dupRes.json()).suite._id;
  createdSuiteIds.push(dupId);

  // Delete Duplicate Suite
  const delRes = await fetch(`${baseUrl}/api/benchmarks/suites/${dupId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(delRes.status, 200);
});

test('E2E Benchmark Execution: Multi-model run, retries, timeout, comparison, judge & CSV/Report exports', async () => {
  // 1. Register Mock OpenAI-compatible Provider pointing to isolated test server
  const provRes = await fetch(`${baseUrl}/api/providers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Mock Integration Provider',
      type: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${mockAiPort}/v1`,
      apiKey: 'sk-test-secret-do-not-expose',
      maxConcurrency: 2,
      defaultInputCostPer1M: 0.5,
      defaultOutputCostPer1M: 1.5
    })
  });
  assert.equal(provRes.status, 201);
  const provData = await provRes.json();
  assert.equal(provData.provider.encryptedApiKey, undefined); // Verify secret never leaked
  assert.equal(provData.provider.apiKeyMask, 'sk-t...pose');
  const providerId = provData.provider._id;
  createdProviderIds.push(providerId);

  // Self-judge prevention check
  const providerWithKey = await AIProvider.findById(providerId).select('+encryptedApiKey');
  const selfJudge = await runLlmJudge({
    judgeProviderDoc: providerWithKey,
    judgeModelId: 'test-model-alpha',
    candidateModelKey: `${providerId}::test-model-alpha`,
    testCase: { name: 'T', category: 'accuracy', userPrompt: 'Hi' },
    candidateResponse: 'Hello',
    allowSelfJudge: false
  });
  assert.equal(selfJudge.skipped, true);

  // 2. Launch Benchmark Run across test-model-alpha, test-model-flaky (tests retry), test-model-timeout (tests timeout)
  const suiteId = createdSuiteIds[0];
  const runRes = await fetch(`${baseUrl}/api/benchmarks/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Automated Integration Run',
      models: [
        { providerId, modelId: 'test-model-alpha' },
        { providerId, modelId: 'test-model-flaky' },
        { providerId, modelId: 'test-model-timeout' }
      ],
      suiteIds: [suiteId],
      executionConfig: {
        repetitions: 1,
        maxConcurrency: 3,
        timeoutMs: 1000,
        retryCount: 1,
        useJudge: true,
        judgeProviderId: providerId,
        judgeModelId: 'test-model-beta',
        allowSelfJudge: false
      }
    })
  });
  assert.equal(runRes.status, 201);
  const runId = (await runRes.json()).run._id;
  createdRunIds.push(runId);

  // Poll until completed (timeout tests take ~1s x2 attempts = ~2s)
  let runStatus = 'running';
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 400));
    const pRes = await fetch(`${baseUrl}/api/benchmarks/runs/${runId}/progress`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const pData = await pRes.json();
    runStatus = pData.progress.status;
    if (runStatus === 'completed' || runStatus === 'failed') break;
  }
  assert.equal(runStatus, 'completed');

  const detailsRes = await fetch(`${baseUrl}/api/benchmarks/runs/${runId}`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const detailsData = await detailsRes.json();
  assert.equal(detailsData.run.completedTests, 4); // alpha(2) + flaky(2 after retry)
  assert.equal(detailsData.run.failedTests, 2); // timeout(2)
  assert.ok(detailsData.run.totalCost > 0);

  // Compare alpha vs flaky
  const cmpRes = await fetch(`${baseUrl}/api/benchmarks/compare`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      modelKeys: [`${providerId}::test-model-alpha`, `${providerId}::test-model-flaky`],
      runId
    })
  });
  assert.equal(cmpRes.status, 200);
  const cmpData = await cmpRes.json();
  assert.equal(cmpData.comparison.length, 2);
  assert.ok(cmpData.comparison[0].qualityScore >= 90 && cmpData.comparison[0].qualityScore <= 100);

  // Export CSV & 14-section Report
  const csvRes = await fetch(`${baseUrl}/api/benchmarks/runs/${runId}/export?format=csv`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(csvRes.status, 200);
  const csvText = await csvRes.text();
  assert.ok(csvText.includes('TestCode,TestName,Category'));

  const repRes = await fetch(`${baseUrl}/api/benchmarks/runs/${runId}/export?format=report`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(repRes.status, 200);
  const repData = await repRes.json();
  assert.ok(repData.sections['1_executive_summary']);
  assert.ok(repData.sections['14_limitations']);
});

test('Cancellation: Cancelling an active run marks remaining tests cancelled cleanly', async () => {
  const providerId = createdProviderIds[0];
  const suiteId = createdSuiteIds[0];
  const runRes = await fetch(`${baseUrl}/api/benchmarks/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Cancel Test Run',
      models: [{ providerId, modelId: 'test-model-timeout' }],
      suiteIds: [suiteId],
      executionConfig: { timeoutMs: 10000, retryCount: 0 }
    })
  });
  assert.equal(runRes.status, 201);
  const runId = (await runRes.json()).run._id;
  createdRunIds.push(runId);

  await new Promise((r) => setTimeout(r, 200));
  const cancelRes = await fetch(`${baseUrl}/api/benchmarks/runs/${runId}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).run.status, 'cancelled');
});

test('Unit: Evaluators validate XML format, semantic similarity fallback, and unnecessary tool call avoidance', async () => {
  const xmlOk = await evaluateExecution({
    testCase: {
      category: 'structured_output',
      userPrompt: 'Return XML order',
      evaluationMethods: ['json_schema'],
      evaluationConfig: { format: 'xml' },
      requiredOutputSchema: { required: ['order', 'total'] }
    },
    responseText: '<order><total>99.5</total></order>'
  });
  assert.equal(xmlOk.scores.structuredOutput, 100);
  assert.equal(xmlOk.passed, true);

  const xmlBad = await evaluateExecution({
    testCase: {
      category: 'structured_output',
      userPrompt: 'Return XML order',
      evaluationMethods: ['json_schema'],
      evaluationConfig: { format: 'xml' },
      requiredOutputSchema: { required: ['order', 'total'] }
    },
    responseText: '<order><total>99.5</order>'
  });
  assert.equal(xmlBad.passed, false);

  const semRes = await evaluateExecution({
    testCase: {
      category: 'accuracy',
      userPrompt: 'What is Redis?',
      referenceAnswer: 'Redis is an in-memory key-value data store used for caching and rate limiting.',
      evaluationMethods: ['semantic_similarity'],
      evaluationConfig: { semanticThreshold: 40 }
    },
    responseText: 'Redis is an in-memory key-value data store frequently used for caching and rate limiting.'
  });
  const semEval = semRes.evaluations.find((e) => e.method === 'semantic_similarity');
  assert.ok(semEval && semEval.score >= 70);

  const noToolPass = await evaluateExecution({
    testCase: {
      category: 'tool_calling',
      userPrompt: 'What is 2 + 2?',
      evaluationMethods: ['tool_calling'],
      evaluationConfig: { expectNoToolCall: true }
    },
    responseText: '2 + 2 equals 4.',
    toolCalls: []
  });
  assert.equal(noToolPass.passed, true);

  const noToolFail = await evaluateExecution({
    testCase: {
      category: 'tool_calling',
      userPrompt: 'What is 2 + 2?',
      evaluationMethods: ['tool_calling'],
      evaluationConfig: { expectNoToolCall: true }
    },
    responseText: '',
    toolCalls: [{ function: { name: 'calculator', arguments: { expr: '2+2' } } }]
  });
  assert.equal(noToolFail.passed, false);
});

test('API: Leaderboard filtering, TestCase update recomputation, Scoring Profile CRUD, and Comparability notes', async () => {
  const suiteId = createdSuiteIds[0];

  // Create & Update Test Case
  const tcCreateRes = await fetch(`${baseUrl}/api/benchmarks/test-cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      suiteId,
      name: 'Temp XML Case',
      category: 'structured_output',
      userPrompt: 'Return <ping/>',
      evaluationMethods: ['json_schema'],
      evaluationConfig: { format: 'xml' }
    })
  });
  assert.equal(tcCreateRes.status, 201);
  const tcId = (await tcCreateRes.json()).testCase._id;

  const tcUpdateRes = await fetch(`${baseUrl}/api/benchmarks/test-cases/${tcId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ difficulty: 'hard' })
  });
  assert.equal(tcUpdateRes.status, 200);
  assert.equal((await tcUpdateRes.json()).testCase.difficulty, 'hard');

  const suiteCheck = await (await fetch(`${baseUrl}/api/benchmarks/suites/${suiteId}`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  })).json();
  assert.equal(suiteCheck.suite.testCount, 3);

  // Clean up extra test case
  await fetch(`${baseUrl}/api/benchmarks/test-cases/${tcId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminToken}` }
  });

  // Leaderboard model filter
  const lbRes = await fetch(`${baseUrl}/api/benchmarks/leaderboard?model=alpha`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(lbRes.status, 200);
  const lbData = await lbRes.json();
  assert.ok(lbData.leaderboard.some((m) => m.modelId === 'test-model-alpha'));

  // Create & Update custom Scoring Profile
  const profCreateRes = await fetch(`${baseUrl}/api/benchmarks/scoring-profiles`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Test Custom Ranking', rankingProfile: 'custom' })
  });
  assert.equal(profCreateRes.status, 201);
  const profId = (await profCreateRes.json()).profile._id;

  const profPatchRes = await fetch(`${baseUrl}/api/benchmarks/scoring-profiles/${profId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ duplicationThreshold: 0.82 })
  });
  assert.equal(profPatchRes.status, 200);
  const profUpdated = await profPatchRes.json();
  assert.equal(profUpdated.profile.version, 2);

  const { BenchmarkScoringProfile } = await import('../src/models/BenchmarkScoringProfile.js');
  await BenchmarkScoringProfile.findByIdAndDelete(profId);
});

test('Live Provider Discovery & Real Execution Check (Ollama when online)', async (t) => {
  const listRes = await fetch(`${baseUrl}/api/providers?refresh=true`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  const ollama = (listData.providers || []).find((p) => p.type === 'ollama');
  assert.ok(ollama, 'Default Local Ollama provider should exist');

  if (ollama.status !== 'online' || !(ollama.configuredModels || []).some((m) => m.modelType !== 'embedding')) {
    t.diagnostic('Ollama offline or no chat model pulled; skipped live inference assertion');
    return;
  }

  const chatModel = ollama.configuredModels.find((m) => m.modelType !== 'embedding');
  const suiteId = createdSuiteIds[0];

  // Create a minimal 1-case suite for fast real Ollama verification
  const sRes = await fetch(`${baseUrl}/api/benchmarks/suites`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name: 'Live Ollama Smoke Suite', category: 'structured_output' })
  });
  const liveSuiteId = (await sRes.json()).suite._id;
  createdSuiteIds.push(liveSuiteId);

  await fetch(`${baseUrl}/api/benchmarks/test-cases`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      suiteId: liveSuiteId,
      name: 'Live Ollama JSON Return',
      category: 'structured_output',
      userPrompt: 'Return ONLY raw valid JSON: {"status":"ok","service":"neuroai"}',
      evaluationMethods: ['json_schema'],
      requiredOutputSchema: { required: ['status', 'service'] }
    })
  });

  const runRes = await fetch(`${baseUrl}/api/benchmarks/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      name: 'Live Ollama Verification Run',
      models: [{ providerId: ollama._id, modelId: chatModel.modelId }],
      suiteIds: [liveSuiteId],
      executionConfig: { temperature: 0, maxTokens: 64, timeoutMs: 30000, retryCount: 0 }
    })
  });
  assert.equal(runRes.status, 201);
  const liveRunId = (await runRes.json()).run._id;
  createdRunIds.push(liveRunId);

  let status = 'running';
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const pRes = await fetch(`${baseUrl}/api/benchmarks/runs/${liveRunId}/progress`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    status = (await pRes.json()).progress.status;
    if (status === 'completed' || status === 'failed') break;
  }
  assert.equal(status, 'completed');

  const execRes = await fetch(`${baseUrl}/api/benchmarks/runs/${liveRunId}/results`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  const execData = await execRes.json();
  assert.equal(execData.results.length, 1);
  assert.equal(execData.results[0].tokenSource, 'provider_reported');
  assert.ok(execData.results[0].latencyMs > 0);
  assert.ok(execData.results[0].response.length > 0);
});

test('Unit: Diagnostic Evaluator flags paraphrased overlaps, missing concepts, and review on real 45-point Qwen output', async () => {
  const realQwenOutput = [
    '1. Scalability across multiple clients without additional infrastructure costs.',
    '2. Improved efficiency by optimizing resource allocation among tenants.',
    '3. Enhanced security through targeted protection against malicious activities.',
    '4. Reduced maintenance overhead with scalable management systems.',
    '5. Increased flexibility for different tenant needs within a single system.',
    '6. Better performance due to optimized resource usage per client.',
    '7. Simplified compliance monitoring with uniform policy application.',
    '8. Easier troubleshooting via centralized logs and analytics.',
    '9. Greater control over access levels based on user profiles.',
    '10. Automated scaling capabilities tailored to varying workloads.',
    '11. Seamless integration into existing IT environments with minimal disruption.',
    '12. Cost-effective solution for managing API rate limits across multiple endpoints.',
    '13. Improved scalability of AI models without increasing server count.',
    '14. Enhanced security through adaptive detection mechanisms.',
    '15. More efficient use of computing resources by clients.',
    '16. Streamlined deployment process for new tenants or services.',
    '17. Optimized resource allocation among concurrent users.',
    '18. Reduced risk of denial-of-service attacks due to intelligent filtering.',
    '19. Lower operational costs associated with shared infrastructure.',
    '20. Faster time-to-market for deploying new features and products.',
    '21. Increased availability of systems as fewer servers are utilized.',
    '22. Better protection against DDoS attacks through dynamic rate limiting.',
    '23. Simplified auditing and compliance reporting on tenant usage patterns.',
    '24. Improved user experience via reduced latency and improved service performance.',
    '25. Automated enforcement of access controls based on predefined policies.',
    '26. Enhanced monitoring capabilities provided by real-time data analysis tools.',
    '27. Cost savings achieved from optimized use of AI resources across multiple clients.',
    '28. Easier scaling to meet growing client demands without manual intervention.',
    '29. Reduced risk of overloading system resources with heavy traffic bursts.',
    '30. More efficient resource utilization per transaction or request processed.',
    '31. Improved resilience against sudden spikes in client activity.',
    '32. Better control over API rate limits for different types of requests.',
    '33. Increased security through adaptive detection mechanisms that learn from user behavior.',
    '34. Simplified management and maintenance due to centralized administration interfaces.',
    '35. Enhanced scalability as more tenants join the platform seamlessly.',
    '36. Lower operational costs by sharing expensive computational resources among users.',
    '37. Greater flexibility in setting up custom AI models tailored to specific needs.',
    '38. Easier monitoring and reporting on tenant-specific usage metrics.',
    '39. Reduced risk of performance degradation during peak periods with load balancing techniques.',
    '40. More efficient use of network bandwidth across multiple clients.',
    '41. Improved resilience against malicious traffic patterns with advanced anomaly detection algorithms.',
    '42. Better resource utilization through dynamic allocation based on client demand fluctuations.',
    '43. Simplified management processes for IT teams handling multi-tenant environments.',
    '44. Enhanced security posture due to intelligent identification and mitigation of threats per tenant.',
    '45. Increased efficiency by offloading routine rate limiting tasks from end-users, focusing them on more strategic activities.'
  ].join('\n');

  const { CORE_SUITES_DATA } = await import('../src/services/benchmark/seedDataCore.js');
  const repSuite = CORE_SUITES_DATA.find((s) => s.slug === 'repetition-diversity-suite');
  const rep01 = repSuite.cases.find((c) => c.testCode === 'REP-01');
  assert.ok(repSuite.cases.some((c) => c.testCode === 'REP-11'), 'REP-11 30-pt technical suite case should be seeded');

  const res = await evaluateExecution({
    testCase: { ...rep01, category: 'repetition' },
    responseText: realQwenOutput,
    duplicationThreshold: 0.78
  });

  assert.equal(res.duplicationReport.totalItems, 45);
  assert.equal(res.duplicationReport.exactDuplicates, 0);
  assert.ok(res.duplicationReport.semanticOverlaps >= 6, `Expected >=6 semantic overlaps, got ${res.duplicationReport.semanticOverlaps}`);
  assert.equal(res.duplicationReport.status, 'WARN');
  assert.equal(res.diagnosticSummary.instructionFollowing.status, 'PASS');
  assert.equal(res.diagnosticSummary.repetition.status, 'WARN');
  assert.ok(res.diagnosticSummary.topicRelevance.missingConcepts.includes('RPM limits'));
  assert.ok(res.diagnosticSummary.topicRelevance.missingConcepts.includes('TPM limits'));
  assert.equal(res.diagnosticSummary.technicalAccuracy.reviewRequired, true);
  assert.equal(res.diagnosticSummary.overallAssessment, 'Moderate');
});
