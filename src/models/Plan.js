import mongoose from 'mongoose';

const planSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      enum: ['free', 'starter', 'growth', 'enterprise']
    },
    displayName: {
      type: String,
      required: true,
      trim: true
    },
    priceMonthly: {
      type: Number,
      required: true,
      default: 0
    },
    monthlyCredits: {
      type: Number,
      required: true,
      default: 10000
    },
    rateLimitPerMinute: {
      type: Number,
      required: true,
      default: 10
    },
    features: {
      type: [String],
      default: []
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

export const Plan = mongoose.models.Plan || mongoose.model('Plan', planSchema);

