import mongoose from 'mongoose';

const benchmarkTestCaseSchema = new mongoose.Schema(
  {
    suiteId: { type: mongoose.Schema.Types.ObjectId, ref: 'BenchmarkSuite', required: true, index: true },
    testCode: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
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
        'multilingual'
      ],
      index: true
    },
    subcategory: { type: String, default: 'general', trim: true },
    description: { type: String, default: '' },
    systemPrompt: { type: String, default: '' },
    userPrompt: { type: String, required: true },
    contextDocument: { type: String, default: '' },
    expectedOutput: { type: String, default: '' },
    referenceAnswer: { type: String, default: '' },
    evaluationMethods: {
      type: [String],
      enum: [
        'exact_match',
        'regex',
        'json_schema',
        'rule_based',
        'keyword',
        'answer_key',
        'semantic_similarity',
        'llm_judge',
        'code_execution',
        'manual'
      ],
      default: ['rule_based']
    },
    evaluationConfig: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    requiredOutputSchema: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    requiresManualReview: { type: Boolean, default: false },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    tags: [{ type: String, trim: true }],
    enabled: { type: Boolean, default: true }
  },
  { timestamps: true }
);

benchmarkTestCaseSchema.index({ suiteId: 1, enabled: 1 });
benchmarkTestCaseSchema.index({ category: 1, difficulty: 1 });

export const BenchmarkTestCase =
  mongoose.models.BenchmarkTestCase || mongoose.model('BenchmarkTestCase', benchmarkTestCaseSchema);
