import mongoose from 'mongoose';

const modelPricingSchema = new mongoose.Schema({
  modelId: { type: String, required: true },
  name: { type: String, required: true },
  service: { type: String, enum: ['llm', 'vision', 'audio', 'ocr', 'nlp'], required: true },
  creditCost: { type: Number, required: true },
  pricingUnit: { type: String, default: 'per call / token' },
  enabled: { type: Boolean, default: true },
  rateLimitPerMin: { type: Number, default: 60 }
});

const platformConfigSchema = new mongoose.Schema(
  {
    platformName: {
      type: String,
      default: 'NeuroAI Platform'
    },
    currencySymbol: {
      type: String,
      default: '₹'
    },
    creditsPerCurrencyUnit: {
      type: Number,
      default: 10 // e.g. ₹1 = 10 credits (₹100 = 1,000 credits)
    },
    defaultRateLimitPerMin: {
      type: Number,
      default: 30
    },
    allowPublicRegistration: {
      type: Boolean,
      default: true
    },
    maintenanceMode: {
      type: Boolean,
      default: false
    },
    announcement: {
      type: String,
      default: 'Welcome to NeuroAI Multi-Tenant Gateway - Powered by MKCL AI Ecosystem'
    },
    models: [modelPricingSchema]
  },
  {
    timestamps: true
  }
);

export const PlatformConfig = mongoose.models.PlatformConfig || mongoose.model('PlatformConfig', platformConfigSchema);

