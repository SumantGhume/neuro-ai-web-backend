import mongoose from 'mongoose';

const discoveredModelSchema = new mongoose.Schema(
  {
    modelId: { type: String, required: true },
    name: { type: String, required: true },
    modelType: { type: String, default: 'chat' },
    contextWindow: { type: Number, default: null },
    parameterSize: { type: String, default: null },
    quantization: { type: String, default: null },
    isLocal: { type: Boolean, default: true },
    available: { type: Boolean, default: true },
    inputCostPer1M: { type: Number, default: null },
    outputCostPer1M: { type: Number, default: null },
    supportsStreaming: { type: Boolean, default: true },
    supportsStructuredOutput: { type: Boolean, default: true },
    supportsToolCalling: { type: Boolean, default: false }
  },
  { _id: false }
);

const aiProviderSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    type: {
      type: String,
      enum: ['ollama', 'openai-compatible', 'fastapi'],
      required: true
    },
    baseUrl: { type: String, required: true, trim: true },
    encryptedApiKey: { type: String, default: '', select: false },
    apiKeyMask: { type: String, default: '' },
    isLocal: { type: Boolean, default: false },
    enabled: { type: Boolean, default: true },
    maxConcurrency: { type: Number, default: 1, min: 1, max: 32 },
    timeoutMs: { type: Number, default: 120000, min: 2000, max: 600000 },
    currency: { type: String, default: 'USD' },
    defaultInputCostPer1M: { type: Number, default: null },
    defaultOutputCostPer1M: { type: Number, default: null },
    hardwareHourlyCost: { type: Number, default: null },
    capabilities: {
      streaming: { type: Boolean, default: true },
      embeddings: { type: Boolean, default: false },
      structuredOutput: { type: Boolean, default: true },
      toolCalling: { type: Boolean, default: false }
    },
    configuredModels: [discoveredModelSchema],
    status: { type: String, enum: ['online', 'offline', 'degraded', 'unknown'], default: 'unknown' },
    lastError: { type: String, default: null },
    lastCheckedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

aiProviderSchema.index({ type: 1, enabled: 1 });

export const AIProvider = mongoose.models.AIProvider || mongoose.model('AIProvider', aiProviderSchema);
