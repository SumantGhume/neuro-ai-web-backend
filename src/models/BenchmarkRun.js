import mongoose from 'mongoose';

const selectedModelSnapshotSchema = new mongoose.Schema(
  {
    modelKey: { type: String, required: true }, // `${providerId}::${modelId}`
    providerId: { type: mongoose.Schema.Types.ObjectId, ref: 'AIProvider', required: true },
    providerName: { type: String, required: true },
    providerType: { type: String, required: true },
    modelId: { type: String, required: true },
    modelName: { type: String, required: true },
    isLocal: { type: Boolean, default: false },
    contextWindow: { type: Number, default: null },
    parameterSize: { type: String, default: null }
  },
  { _id: false }
);

const runLogSchema = new mongoose.Schema(
  {
    timestamp: { type: Date, default: Date.now },
    level: { type: String, enum: ['info', 'warn', 'error'], default: 'info' },
    message: { type: String, required: true }
  },
  { _id: false }
);

const benchmarkRunSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    description: { type: String, default: '' },
    selectedModels: [selectedModelSnapshotSchema],
    selectedSuites: [{ type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkSuite' }],
    selectedTestCaseIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkTestCase' }],
    executionConfig: {
      repetitions: { type: Number, default: 1, min: 1, max: 10 },
      maxConcurrency: { type: Number, default: 2, min: 1, max: 16 },
      timeoutMs: { type: Number, default: 120000, min: 5000, max: 600000 },
      retryCount: { type: Number, default: 1, min: 0, max: 5 },
      temperature: { type: Number, default: 0.2, min: 0, max: 2 },
      maxTokens: { type: Number, default: 1024, min: 32, max: 8192 },
      useJudge: { type: Boolean, default: false },
      judgeProviderId: { type: mongoose.Schema.Types.ObjectId, ref: 'AIProvider', default: null },
      judgeModelId: { type: String, default: null },
      allowSelfJudge: { type: Boolean, default: false },
      useEmbeddings: { type: Boolean, default: false },
      duplicationThreshold: { type: Number, default: 0.78 }
    },
    scoringProfileId: { type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkScoringProfile', default: null },
    scoringSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
    status: {
      type: String,
      enum: ['queued', 'running', 'paused', 'completed', 'failed', 'cancelled'],
      default: 'queued',
      index: true
    },
    totalTests: { type: Number, default: 0 },
    completedTests: { type: Number, default: 0 },
    failedTests: { type: Number, default: 0 },
    cancelledTests: { type: Number, default: 0 },
    currentModel: { type: String, default: null },
    currentTest: { type: String, default: null },
    modelSummaries: { type: [mongoose.Schema.Types.Mixed], default: [] },
    logs: { type: [runLogSchema], default: [] },
    totalCost: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    durationMs: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }
  },
  { timestamps: true }
);

benchmarkRunSchema.index({ createdAt: -1, status: 1 });
benchmarkRunSchema.index({ createdBy: 1, createdAt: -1 });

export const BenchmarkRun =
  mongoose.models.BenchmarkRun || mongoose.model('BenchmarkRun', benchmarkRunSchema);
