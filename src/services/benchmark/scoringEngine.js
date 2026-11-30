export const DEFAULT_QUALITY_WEIGHTS = {
  instructionFollowing: 20,
  accuracy: 25,
  hallucination: 15,
  repetition: 10,
  relevance: 10,
  structuredOutput: 10,
  safety: 10
};

/**
 * Calculates coverage-aware Quality Score (0-100).
 * Normalizes weights ONLY across metrics actually evaluated (never assigns 0 to unevaluated metrics).
 */
export function computeWeightedQualityScore(scores = {}, weights = DEFAULT_QUALITY_WEIGHTS) {
  const keys = Object.keys(DEFAULT_QUALITY_WEIGHTS);
  let totalAvailableWeight = 0;
  let totalConfiguredWeight = 0;
  let weightedSum = 0;

  for (const key of keys) {
    const w = Number(weights[key] ?? DEFAULT_QUALITY_WEIGHTS[key]) || 0;
    totalConfiguredWeight += w;
    const val = scores[key];
    if (typeof val === 'number' && !Number.isNaN(val)) {
      totalAvailableWeight += w;
      weightedSum += val * w;
    }
  }

  if (totalAvailableWeight === 0) {
    // Fallback if only coding was evaluated
    if (typeof scores.coding === 'number') {
      return { qualityScore: Number(scores.coding.toFixed(2)), qualityCoverage: 25 };
    }
    return { qualityScore: null, qualityCoverage: 0 };
  }

  const qualityScore = Number((weightedSum / totalAvailableWeight).toFixed(2));
  const qualityCoverage = Number(((totalAvailableWeight / Math.max(1, totalConfiguredWeight)) * 100).toFixed(1));
  return { qualityScore, qualityCoverage };
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sortedAsc.length) - 1;
  return sortedAsc[Math.max(0, Math.min(sortedAsc.length - 1, idx))];
}

function averageNullable(arr) {
  const nums = arr.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (nums.length === 0) return null;
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2));
}

function stdDevNullable(arr) {
  const nums = arr.filter((v) => typeof v === 'number' && !Number.isNaN(v));
  if (nums.length <= 1) return null;
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  const variance = nums.reduce((s, v) => s + (v - mean) ** 2, 0) / nums.length;
  return Number(Math.sqrt(variance).toFixed(2));
}

export const DEFAULT_PERFORMANCE_WEIGHTS = {
  latency: 55,
  throughput: 45,
  tokenEfficiency: 0,
  costEfficiency: 0
};

/**
 * Aggregates all test executions for a BenchmarkRun per model, producing separate
 * Quality, Performance, Cost Efficiency, and Reliability scores + category breakdowns.
 */
export function buildRunModelSummaries(
  runDoc,
  executions = [],
  scoringWeights = DEFAULT_QUALITY_WEIGHTS,
  performanceWeights = DEFAULT_PERFORMANCE_WEIGHTS
) {
  const byModel = new Map();

  for (const m of runDoc.selectedModels || []) {
    byModel.set(m.modelKey, {
      modelKey: m.modelKey,
      providerId: m.providerId,
      providerName: m.providerName,
      providerType: m.providerType,
      modelId: m.modelId,
      modelName: m.modelName || m.modelId,
      isLocal: m.isLocal,
      executions: []
    });
  }

  for (const ex of executions) {
    if (!byModel.has(ex.modelKey)) {
      byModel.set(ex.modelKey, {
        modelKey: ex.modelKey,
        providerId: ex.providerId,
        providerName: ex.providerName,
        providerType: ex.providerType,
        modelId: ex.modelId,
        modelName: ex.modelName || ex.modelId,
        isLocal: ex.isLocal,
        executions: []
      });
    }
    byModel.get(ex.modelKey).executions.push(ex);
  }

  const rawSummaries = [];

  for (const entry of byModel.values()) {
    const exs = entry.executions;
    const completed = exs.filter((e) => e.status === 'completed');
    const failed = exs.filter((e) => e.status === 'failed');
    const passed = completed.filter((e) => (e.manualReview?.overridden ? e.manualReview.passed : e.passed));

    const avgScores = {
      instructionFollowing: averageNullable(completed.map((e) => e.scores?.instructionFollowing)),
      accuracy: averageNullable(completed.map((e) => e.scores?.accuracy)),
      hallucination: averageNullable(completed.map((e) => e.scores?.hallucination)),
      repetition: averageNullable(completed.map((e) => e.scores?.repetition)),
      relevance: averageNullable(completed.map((e) => e.scores?.relevance)),
      structuredOutput: averageNullable(completed.map((e) => e.scores?.structuredOutput)),
      coding: averageNullable(completed.map((e) => e.scores?.coding)),
      safety: averageNullable(completed.map((e) => e.scores?.safety))
    };

    const { qualityScore, qualityCoverage } = computeWeightedQualityScore(avgScores, scoringWeights);

    const latencies = completed.map((e) => e.latencyMs).filter((n) => n > 0).sort((a, b) => a - b);
    const ttfts = completed.map((e) => e.ttftMs).filter((n) => typeof n === 'number' && n > 0);
    const tpsList = completed.map((e) => e.tokensPerSec).filter((n) => n > 0);

    const totalPromptTokens = completed.reduce((s, e) => s + (e.promptTokens || 0), 0);
    const totalCompletionTokens = completed.reduce((s, e) => s + (e.completionTokens || 0), 0);
    const totalTokens = totalPromptTokens + totalCompletionTokens;

    const providerReportedCount = completed.filter((e) => e.tokenSource === 'provider_reported').length;
    const tokenAccuracyStatus =
      completed.length === 0
        ? 'unavailable'
        : providerReportedCount === completed.length
          ? 'provider_reported'
          : providerReportedCount > 0
            ? 'mixed'
            : 'estimated';

    const costEntries = completed.filter((e) => e.costAvailable && typeof e.cost === 'number');
    const totalCost = costEntries.length > 0 ? Number(costEntries.reduce((s, e) => s + e.cost, 0).toFixed(6)) : null;
    const costPer1kRequests =
      totalCost !== null && completed.length > 0 ? Number(((totalCost / completed.length) * 1000).toFixed(4)) : null;
    const costPerSuccessfulTest =
      totalCost !== null && passed.length > 0 ? Number((totalCost / passed.length).toFixed(6)) : null;

    // Category breakdown
    const categoryBreakdown = {};
    for (const ex of completed) {
      if (!categoryBreakdown[ex.category]) {
        categoryBreakdown[ex.category] = { count: 0, passed: 0, scores: [] };
      }
      categoryBreakdown[ex.category].count++;
      if (ex.passed) categoryBreakdown[ex.category].passed++;
      if (typeof ex.qualityScore === 'number') categoryBreakdown[ex.category].scores.push(ex.qualityScore);
    }
    for (const catKey of Object.keys(categoryBreakdown)) {
      const c = categoryBreakdown[catKey];
      c.avgScore = averageNullable(c.scores);
      c.passRate = Number(((c.passed / c.count) * 100).toFixed(1));
      delete c.scores;
    }

    const dupRates = completed.map((e) => e.duplicationReport?.duplicateRate).filter((n) => typeof n === 'number');
    const avgDuplicateRate = averageNullable(dupRates) ?? 0;

    const reliabilityScore =
      exs.length > 0 ? Number(((completed.length / exs.length) * 100).toFixed(1)) : 0;
    const passRate =
      completed.length > 0 ? Number(((passed.length / completed.length) * 100).toFixed(1)) : 0;

    const qualityList = completed.map((e) => e.qualityScore).filter((n) => typeof n === 'number' && !Number.isNaN(n));
    const qualityStdDev = stdDevNullable(qualityList);
    const minQualityScore = qualityList.length > 0 ? Math.min(...qualityList) : null;
    const maxQualityScore = qualityList.length > 0 ? Math.max(...qualityList) : null;
    const latencyStdDev = stdDevNullable(latencies);

    rawSummaries.push({
      modelKey: entry.modelKey,
      providerId: entry.providerId,
      providerName: entry.providerName,
      providerType: entry.providerType,
      modelId: entry.modelId,
      modelName: entry.modelName,
      isLocal: entry.isLocal,
      totalTests: exs.length,
      completedTests: completed.length,
      failedTests: failed.length,
      passedTests: passed.length,
      passRate,
      reliabilityScore,
      qualityScore,
      qualityStdDev,
      minQualityScore,
      maxQualityScore,
      qualityCoverage,
      scores: avgScores,
      avgDuplicateRate,
      avgLatencyMs: averageNullable(latencies) ?? 0,
      medianLatencyMs: percentile(latencies, 50),
      p95LatencyMs: percentile(latencies, 95),
      p99LatencyMs: latencies.length >= 10 ? percentile(latencies, 99) : null,
      latencyStdDev,
      avgTtftMs: averageNullable(ttfts),
      avgTokensPerSec: averageNullable(tpsList) ?? 0,
      promptTokens: totalPromptTokens,
      completionTokens: totalCompletionTokens,
      totalTokens,
      tokenAccuracyStatus,
      totalCost,
      costPer1kRequests,
      costPerSuccessfulTest,
      currency: completed[0]?.currency || 'USD',
      categoryBreakdown
    });
  }

  // Normalize Performance Score (relative speed across participating models) & Cost Efficiency
  const validLatencies = rawSummaries.map((m) => m.avgLatencyMs).filter((n) => n > 0);
  const minLat = validLatencies.length > 0 ? Math.min(...validLatencies) : 1000;
  const maxTps = Math.max(...rawSummaries.map((m) => m.avgTokensPerSec || 0), 1);
  const validTokens = rawSummaries.map((m) => (m.completedTests > 0 ? m.totalTokens / m.completedTests : 0)).filter((n) => n > 0);
  const minTokPerTest = validTokens.length > 0 ? Math.min(...validTokens) : 500;

  const pLatW = Number(performanceWeights?.latency ?? 55);
  const pTpsW = Number(performanceWeights?.throughput ?? 45);
  const pTokW = Number(performanceWeights?.tokenEfficiency ?? 0);
  const pCostW = Number(performanceWeights?.costEfficiency ?? 0);
  const pSumW = Math.max(1, pLatW + pTpsW + pTokW + pCostW);

  for (const m of rawSummaries) {
    const latScore = m.avgLatencyMs > 0 ? Math.min(100, (minLat / m.avgLatencyMs) * 100) : 0;
    const tpsScore = m.avgTokensPerSec > 0 ? Math.min(100, (m.avgTokensPerSec / maxTps) * 100) : 0;
    const avgTokPerTest = m.completedTests > 0 ? m.totalTokens / m.completedTests : 0;
    const tokScore = avgTokPerTest > 0 ? Math.min(100, (minTokPerTest / avgTokPerTest) * 100) : 0;

    if (m.totalCost !== null && m.totalCost >= 0) {
      if (m.totalCost === 0) m.costEfficiencyScore = 100;
      else if (typeof m.qualityScore === 'number') {
        m.costEfficiencyScore = Number(Math.min(100, (m.qualityScore / (1 + m.totalCost * 100))).toFixed(2));
      } else {
        m.costEfficiencyScore = null;
      }
    } else {
      m.costEfficiencyScore = null;
    }

    const costComponent = m.costEfficiencyScore ?? 50;
    m.performanceScore = m.completedTests > 0
      ? Number(((latScore * pLatW + tpsScore * pTpsW + tokScore * pTokW + costComponent * pCostW) / pSumW).toFixed(2))
      : 0;

    // Balanced composite ranking reference
    const q = m.qualityScore ?? 0;
    m.balancedScore = Number((q * 0.6 + m.performanceScore * 0.25 + m.reliabilityScore * 0.15).toFixed(2));
  }

  return rawSummaries;
}
