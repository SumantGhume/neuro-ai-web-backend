import { BenchmarkSuite } from '../../models/BenchmarkSuite.js';
import { BenchmarkTestCase } from '../../models/BenchmarkTestCase.js';
import { BenchmarkScoringProfile } from '../../models/BenchmarkScoringProfile.js';
import { CORE_SUITES_DATA } from './seedDataCore.js';
import { EXTENDED_SUITES_DATA } from './seedDataExtended.js';

let seededOnce = false;

const DEFAULT_SCORING_PROFILES = [
  {
    name: 'Best Balanced Model (Default)',
    slug: 'best-balanced-default',
    description: 'Standard NeuroAI multi-factor quality weights balancing accuracy, instruction adherence, hallucination safety, and speed.',
    rankingProfile: 'best_balanced',
    isDefault: true,
    qualityWeights: {
      instructionFollowing: 20,
      accuracy: 25,
      hallucination: 15,
      repetition: 10,
      relevance: 10,
      structuredOutput: 10,
      safety: 10
    },
    performanceWeights: {
      latency: 35,
      throughput: 25,
      tokenEfficiency: 20,
      costEfficiency: 20
    }
  },
  {
    name: 'Best Quality & Accuracy',
    slug: 'best-quality-focus',
    description: 'Prioritizes factual accuracy, strict instruction following, and low hallucination over speed.',
    rankingProfile: 'best_quality',
    isDefault: false,
    qualityWeights: {
      instructionFollowing: 25,
      accuracy: 35,
      hallucination: 20,
      repetition: 10,
      relevance: 10,
      structuredOutput: 0,
      safety: 0
    },
    performanceWeights: { latency: 20, throughput: 20, tokenEfficiency: 30, costEfficiency: 30 }
  },
  {
    name: 'Best for Enterprise Workflows',
    slug: 'best-enterprise',
    description: 'Emphasizes JSON compliance, safety policy adherence, factual grounding, and zero repetition.',
    rankingProfile: 'best_enterprise',
    isDefault: false,
    qualityWeights: {
      instructionFollowing: 15,
      accuracy: 25,
      hallucination: 20,
      repetition: 10,
      relevance: 10,
      structuredOutput: 10,
      safety: 10
    },
    performanceWeights: { latency: 25, throughput: 25, tokenEfficiency: 25, costEfficiency: 25 }
  },
  {
    name: 'Fastest Low-Latency Profile',
    slug: 'fastest-model',
    description: 'Ranks models prioritizing low latency and high tokens/sec for real-time applications.',
    rankingProfile: 'fastest',
    isDefault: false,
    qualityWeights: {
      instructionFollowing: 20,
      accuracy: 25,
      hallucination: 15,
      repetition: 10,
      relevance: 10,
      structuredOutput: 10,
      safety: 10
    },
    performanceWeights: { latency: 55, throughput: 35, tokenEfficiency: 10, costEfficiency: 0 }
  },
  {
    name: 'Lowest Cost Profile',
    slug: 'lowest-cost',
    description: 'Ranks models by minimum cost per successful response and token efficiency.',
    rankingProfile: 'lowest_cost',
    isDefault: false,
    qualityWeights: {
      instructionFollowing: 20,
      accuracy: 25,
      hallucination: 15,
      repetition: 10,
      relevance: 10,
      structuredOutput: 10,
      safety: 10
    },
    performanceWeights: { latency: 15, throughput: 15, tokenEfficiency: 30, costEfficiency: 40 }
  }
];

/**
 * Idempotently seeds default benchmark scoring profiles and 100+ diverse test suites/cases.
 */
export async function ensureBenchmarkSeedData(forceReseed = false) {
  if (seededOnce && !forceReseed) return;

  const existingProfileCount = await BenchmarkScoringProfile.countDocuments();
  if (existingProfileCount === 0) {
    await BenchmarkScoringProfile.insertMany(
      DEFAULT_SCORING_PROFILES.map((p) => ({
        ...p,
        version: 1,
        versionHistory: [
          {
            version: 1,
            qualityWeights: p.qualityWeights,
            performanceWeights: p.performanceWeights,
            duplicationThreshold: 0.78
          }
        ]
      }))
    );
  }

  const allSuites = [...CORE_SUITES_DATA, ...EXTENDED_SUITES_DATA];
  for (const suiteDef of allSuites) {
    let suite = await BenchmarkSuite.findOne({ slug: suiteDef.slug });
    if (!suite) {
      suite = await BenchmarkSuite.create({
        name: suiteDef.name,
        slug: suiteDef.slug,
        category: suiteDef.category,
        description: suiteDef.description,
        tags: suiteDef.tags,
        enabled: true,
        isSystemDefault: true,
        testCount: suiteDef.cases.length
      });
    }

    const existingCases = await BenchmarkTestCase.find({ suiteId: suite._id }).select('testCode evaluationConfig').lean();
    const existingCodeMap = new Map(existingCases.map((c) => [c.testCode, c]));
    const missingDocs = [];

    for (const tc of suiteDef.cases) {
      const prev = existingCodeMap.get(tc.testCode);
      if (!prev) {
        missingDocs.push({
          suiteId: suite._id,
          category: suiteDef.category === 'safety' && tc.testCode.startsWith('TOOL-') ? 'tool_calling' : suiteDef.category,
          ...tc,
          enabled: true
        });
      } else if (
        tc.evaluationConfig?.expectedConcepts &&
        !prev.evaluationConfig?.expectedConcepts
      ) {
        await BenchmarkTestCase.findByIdAndUpdate(prev._id, {
          evaluationMethods: tc.evaluationMethods,
          evaluationConfig: tc.evaluationConfig
        });
      }
    }

    if (missingDocs.length > 0) {
      await BenchmarkTestCase.insertMany(missingDocs);
      suite.testCount = await BenchmarkTestCase.countDocuments({ suiteId: suite._id });
      await suite.save();
    }
  }

  seededOnce = true;
}
