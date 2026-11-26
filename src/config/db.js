import mongoose from 'mongoose';
import dns from 'dns';
import { Plan } from '../models/Plan.js';
import { Vendor } from '../models/Vendor.js';
import { PlatformConfig } from '../models/PlatformConfig.js';
import { DEFAULT_PLANS } from './constants.js';

// Resolve MongoDB Atlas SRV query issues on Windows networks
try {
  dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);
} catch (e) {
  // Ignore if custom DNS cannot be set
}

let isConnected = false;

export async function connectDB(uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/neuroai_gateway') {
  if (isConnected) {
    return mongoose.connection;
  }

  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
      autoIndex: true
    });
    isConnected = true;
    console.log(`[MongoDB] Connected successfully to: ${conn.connection.host}/${conn.connection.name}`);

    // Auto-seed default plans and super admin
    await seedDefaultPlans();
    await seedSuperAdmin();
    await seedPlatformConfig();

    return conn;
  } catch (error) {
    console.error(`[MongoDB] Connection error: ${error.message}`);
    // Do not crash process immediately in development mode so health endpoints remain responsive
    if (process.env.NODE_ENV === 'production') {
      process.exit(1);
    }
    return null;
  }
}

export function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

export async function disconnectDB() {
  if (isConnected) {
    await mongoose.disconnect();
    isConnected = false;
  }
}

async function seedDefaultPlans() {
  try {
    const count = await Plan.countDocuments();
    if (count === 0) {
      console.log('[MongoDB] Seeding default subscription plans...');
      await Plan.insertMany(DEFAULT_PLANS);
      console.log('[MongoDB] Default plans seeded successfully.');
    }
  } catch (err) {
    console.warn('[MongoDB] Note on seeding plans:', err.message);
  }
}

async function seedSuperAdmin() {
  try {
    const adminEmail = process.env.SUPERADMIN_EMAIL || 'admin@neuroai.dev';
    const existing = await Vendor.findOne({ email: adminEmail });
    if (!existing) {
      console.log('[MongoDB] Seeding Super Admin account...');
      await Vendor.create({
        name: 'Super Admin',
        email: adminEmail,
        password: process.env.SUPERADMIN_PASSWORD || 'Admin@123456',
        company: 'NeuroAI Core Operations',
        role: 'superadmin',
        plan: 'enterprise',
        monthlyQuota: 999999999
      });
      console.log(`[MongoDB] Super Admin seeded: ${adminEmail} (Pass: Admin@123456)`);
    } else if (existing.role !== 'superadmin') {
      existing.role = 'superadmin';
      await existing.save();
    }
  } catch (err) {
    console.warn('[MongoDB] Note on seeding super admin:', err.message);
  }
}

async function seedPlatformConfig() {
  try {
    const count = await PlatformConfig.countDocuments();
    if (count === 0) {
      console.log('[MongoDB] Seeding default Platform Configuration...');
      await PlatformConfig.create({
        platformName: 'NeuroAI Multi-Tenant Gateway',
        currencySymbol: '₹',
        creditsPerCurrencyUnit: 10,
        defaultRateLimitPerMin: 60,
        models: [
          { modelId: 'qwen2.5:7b', name: 'Qwen 2.5 7B LLM', service: 'llm', creditCost: 1, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 60 },
          { modelId: 'llama3:8b', name: 'Llama 3 8B LLM', service: 'llm', creditCost: 1, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 60 },
          { modelId: 'deepface-facenet', name: 'DeepFace Facenet512', service: 'vision', creditCost: 5, pricingUnit: 'per detection', enabled: true, rateLimitPerMin: 30 },
          { modelId: 'rembg-isnet', name: 'Background Remover (IS-Net)', service: 'vision', creditCost: 50, pricingUnit: 'per image', enabled: true, rateLimitPerMin: 20 },
          { modelId: 'faster-whisper-int8', name: 'Faster-Whisper STT', service: 'audio', creditCost: 10, pricingUnit: 'per audio sec', enabled: true, rateLimitPerMin: 20 },
          { modelId: 'paddleocr-vl', name: 'PaddleOCR Document Parser', service: 'ocr', creditCost: 20, pricingUnit: 'per page', enabled: true, rateLimitPerMin: 30 },
          { modelId: 'bge-small-en', name: 'BGE Semantic Embeddings', service: 'nlp', creditCost: 2, pricingUnit: 'per vector call', enabled: true, rateLimitPerMin: 120 }
        ]
      });
      console.log('[MongoDB] Platform configuration initialized.');
    }
  } catch (err) {
    console.warn('[MongoDB] Note on seeding platform config:', err.message);
  }
}


