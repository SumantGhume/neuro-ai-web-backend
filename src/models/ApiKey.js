import mongoose from 'mongoose';

const apiKeySchema = new mongoose.Schema(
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
    name: {
      type: String,
      required: [true, 'API Key name is required'],
      trim: true,
      default: 'Default API Key'
    },
    keyPrefix: {
      type: String,
      required: true,
      trim: true
      // Display format: "neuro_live_ab12cd34..."
    },
    keyHash: {
      type: String,
      required: true,
      unique: true,
      index: true
      // SHA-256 of the raw key string
    },
    environment: {
      type: String,
      enum: ['live', 'test'],
      default: 'live'
    },
    scopes: {
      type: [String],
      default: ['*'] // ['*', 'chat', 'vision', 'audio', 'ocr', 'nlp']
    },
    status: {
      type: String,
      enum: ['active', 'revoked'],
      default: 'active',
      index: true
    },
    rateLimitOverride: {
      type: Number,
      default: null // null means use user plan default rate limit
    },
    lastUsedAt: {
      type: Date,
      default: null
    },
    expiresAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

// Keep userId and vendorId synchronized for seamless backward compatibility
apiKeySchema.pre('validate', function () {
  if (!this.userId && this.vendorId) this.userId = this.vendorId;
  if (!this.vendorId && this.userId) this.vendorId = this.userId;
});

// Compound indexes for user queries
apiKeySchema.index({ userId: 1, status: 1 });
apiKeySchema.index({ vendorId: 1, status: 1 });

export const ApiKey = mongoose.models.ApiKey || mongoose.model('ApiKey', apiKeySchema);
export default ApiKey;
