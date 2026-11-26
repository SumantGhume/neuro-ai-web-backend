import mongoose from 'mongoose';

const usageLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true
    },
    apiKeyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ApiKey',
      index: true
    },
    endpoint: {
      type: String,
      required: true,
      trim: true
    },
    method: {
      type: String,
      default: 'POST'
    },
    service: {
      type: String,
      enum: ['llm', 'vision', 'ocr', 'audio', 'nlp', 'other'],
      default: 'other',
      index: true
    },
    statusCode: {
      type: Number,
      required: true,
      default: 200
    },
    latencyMs: {
      type: Number,
      required: true
    },
    creditsUsed: {
      type: Number,
      required: true,
      default: 1
    },
    tokensUsed: {
      promptTokens: { type: Number, default: 0 },
      completionTokens: { type: Number, default: 0 },
      totalTokens: { type: Number, default: 0 }
    },
    ipAddress: {
      type: String,
      default: ''
    },
    userAgent: {
      type: String,
      default: ''
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: false
  }
);

// Keep userId and vendorId synchronized
usageLogSchema.pre('validate', function () {
  if (!this.userId && this.vendorId) this.userId = this.vendorId;
  if (!this.vendorId && this.userId) this.vendorId = this.userId;
});

// Compound indexes for time-series analytics and user filtering
usageLogSchema.index({ userId: 1, timestamp: -1 });
usageLogSchema.index({ userId: 1, service: 1, timestamp: -1 });
usageLogSchema.index({ vendorId: 1, timestamp: -1 });
usageLogSchema.index({ vendorId: 1, service: 1, timestamp: -1 });

export const UsageLog = mongoose.models.UsageLog || mongoose.model('UsageLog', usageLogSchema);
export default UsageLog;
