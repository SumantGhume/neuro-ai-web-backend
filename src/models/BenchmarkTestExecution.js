import mongoose from 'mongoose';

const evaluationEntrySchema = new mongoose.Schema(
  {
    method: { type: String, required: true },
    evaluator: { type: String, required: true },
    score: { type: Number, default: null },
    passed: { type: Boolean, default: false },
    details: { type: String, default: '' },
    issues: [{ type: String }],
    isAutomatedAssessment: { type: Boolean, default: true },
    evaluatedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const benchmarkTestExecutionSchema = new mongoose.Schema(
  {
    runId: { type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkRun', required: true, index: true },
    modelKey: { type: String, required: true, index: true },
    providerId: { type: mongoose.Schema.Types.ObjectId, ref: 'AIProvider', required: true },
    providerName: { type: String, required: true },
    providerType: { type: String, required: true },
    modelId: { type: String, required: true, index: true },
    modelName: { type: String, default: '' },
    isLocal: { type: Boolean, default: false },
    testCaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkTestCase', required: true, index: true },
    testCode: { type: String, default: '' },
    testCaseName: { type: String, required: true },
    category: { type: String, required: true, index: true },
    repetitionIndex: { type: Number, default: 1 },
    status: {
      type: String,
      enum: ['pending', 'running', 'completed', 'failed', 'cancelled'],
      default: 'pending',
      index: true
    },
    attemptCount: { type: Number, default: 0 },
    systemPrompt: { type: String, default: '' },
    prompt: { type: String, required: true },
    response: { type: String, default: '' },
    referenceAnswer: { type: String, default: '' },
    scores: {
      instructionFollowing: { type: Number, default: null },
      accuracy: { type: Number, default: null },
      hallucination: { type: Number, default: null },
      repetition: { type: Number, default: null },
      relevance: { type: Number, default: null },
      structuredOutput: { type: Number, default: null },
      coding: { type: Number, default: null },
      safety: { type: Number, default: null }
    },
    qualityScore: { type: Number, default: null },
    qualityCoverage: { type: Number, default: 0 },
    passed: { type: Boolean, default: false },
    failureType: { type: String, default: null },
    evaluations: { type: [evaluationEntrySchema], default: [] },
    duplicationReport: { type: mongoose.Schema.Types.Mixed, default: null },
    diagnosticSummary: { type: mongoose.Schema.Types.Mixed, default: null },
    judgeResult: { type: mongoose.Schema.Types.Mixed, default: null },
    manualReview: {
      overridden: { type: Boolean, default: false },
      overrideScore: { type: Number, default: null },
      passed: { type: Boolean, default: null },
      reviewerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      notes: { type: String, default: '' },
      reviewedAt: { type: Date, default: null }
    },
    latencyMs: { type: Number, default: 0 },
    ttftMs: { type: Number, default: null },
    generationMs: { type: Number, default: null },
    promptTokens: { type: Number, default: 0 },
    completionTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    tokensPerSec: { type: Number, default: 0 },
    tokenSource: { type: String, enum: ['provider_reported', 'estimated'], default: 'estimated' },
    cost: { type: Number, default: null },
    currency: { type: String, default: 'USD' },
    costAvailable: { type: Boolean, default: false },
    finishReason: { type: String, default: null },
    errorMessage: { type: String, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

benchmarkTestExecutionSchema.index({ runId: 1, modelKey: 1, status: 1 });
benchmarkTestExecutionSchema.index({ modelKey: 1, createdAt: -1 });
benchmarkTestExecutionSchema.index({ runId: 1, passed: 1 });

export const BenchmarkTestExecution =
  mongoose.models.BenchmarkTestExecution ||
  mongoose.model('BenchmarkTestExecution', benchmarkTestExecutionSchema);
