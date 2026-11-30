import mongoose from 'mongoose';

const benchmarkSuiteSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    category: {
      type: String,
      required: true,
      enum: [
        'instruction_following',
        'accuracy',
        'hallucination',
        'repetition',
        'coding',
        'structured_output',
        'reasoning',
        'long_context',
        'enterprise_workflow',
        'tool_calling',
        'safety',
        'multilingual',
        'custom'
      ]
    },
    description: { type: String, default: '' },
    version: { type: Number, default: 1 },
    tags: [{ type: String, trim: true }],
    enabled: { type: Boolean, default: true },
    isSystemDefault: { type: Boolean, default: false },
    testCount: { type: Number, default: 0 },
    lastExecutedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

benchmarkSuiteSchema.index({ category: 1, enabled: 1 });

export const BenchmarkSuite = mongoose.models.BenchmarkSuite || mongoose.model('BenchmarkSuite', benchmarkSuiteSchema);
