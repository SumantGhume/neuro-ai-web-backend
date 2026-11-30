import mongoose from 'mongoose';

const qualityWeightsSchema = new mongoose.Schema(
  {
    instructionFollowing: { type: Number, default: 20 },
    accuracy: { type: Number, default: 25 },
    hallucination: { type: Number, default: 15 },
    repetition: { type: Number, default: 10 },
    relevance: { type: Number, default: 10 },
    structuredOutput: { type: Number, default: 10 },
    safety: { type: Number, default: 10 }
  },
  { _id: false }
);

const performanceWeightsSchema = new mongoose.Schema(
  {
    latency: { type: Number, default: 35 },
    throughput: { type: Number, default: 25 },
    tokenEfficiency: { type: Number, default: 20 },
    costEfficiency: { type: Number, default: 20 }
  },
  { _id: false }
);

const scoringVersionSnapshotSchema = new mongoose.Schema(
  {
    version: { type: Number, required: true },
    qualityWeights: qualityWeightsSchema,
    performanceWeights: performanceWeightsSchema,
    duplicationThreshold: { type: Number, default: 0.78 },
    updatedAt: { type: Date, default: Date.now },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { _id: false }
);

const benchmarkScoringProfileSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, default: '' },
    rankingProfile: {
      type: String,
      enum: [
        'best_quality',
        'fastest',
        'lowest_cost',
        'best_coding',
        'best_enterprise',
        'best_local',
        'best_balanced',
        'custom'
      ],
      default: 'best_balanced'
    },
    qualityWeights: { type: qualityWeightsSchema, default: () => ({}) },
    performanceWeights: { type: performanceWeightsSchema, default: () => ({}) },
    duplicationThreshold: { type: Number, default: 0.78, min: 0.5, max: 0.99 },
    isDefault: { type: Boolean, default: false },
    version: { type: Number, default: 1 },
    versionHistory: [scoringVersionSnapshotSchema],
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

export const BenchmarkScoringProfile =
  mongoose.models.BenchmarkScoringProfile ||
  mongoose.model('BenchmarkScoringProfile', benchmarkScoringProfileSchema);
