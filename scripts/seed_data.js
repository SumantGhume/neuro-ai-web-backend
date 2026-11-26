import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import { connectDB } from '../src/config/db.js';
import { User } from '../src/models/User.js';
import { ApiKey } from '../src/models/ApiKey.js';
import { CreditTransaction } from '../src/models/CreditTransaction.js';
import { UsageLog } from '../src/models/UsageLog.js';
import { PlatformConfig } from '../src/models/PlatformConfig.js';
import { generateApiKey } from '../src/services/keyService.js';

export async function seedRealDatabaseData() {
  console.log('[Seed] Connecting to MongoDB Atlas...');
  await connectDB(process.env.MONGODB_URI);

  // 1. Ensure Super Admin exists
  const adminEmail = process.env.SUPERADMIN_EMAIL || 'admin@neuroai.dev';
  let admin = await User.findOne({ email: adminEmail });
  if (!admin) {
    admin = await User.create({
      name: 'Super Admin',
      email: adminEmail,
      password: process.env.SUPERADMIN_PASSWORD || 'Admin@123456',
      company: 'NeuroAI Core Platform',
      role: 'superadmin',
      plan: 'enterprise',
      monthlyQuota: 999999999,
      isActive: true
    });
    console.log(`[Seed] Created Super Admin: ${adminEmail}`);
  }

  // 2. Define Real Client Companies
  const sampleClients = [
    {
      name: 'Dr. Anand Deshmukh',
      email: 'anand@technovalabs.ai',
      company: 'TechNova Labs India',
      plan: 'enterprise',
      monthlyQuota: 250000,
      creditsUsedThisMonth: 18450,
      totalAmountPaid: 25000,
      rateLimitOverride: 120,
      isActive: true,
      payments: [
        { amount: 15000, credits: 150000, mode: 'bank_transfer', ref: 'NEFT-AXIS-992014', note: 'Q1 Enterprise License Advance' },
        { amount: 10000, credits: 100000, mode: 'upi', ref: 'UPI-HDFC-582910', note: 'Token Top-up pack' }
      ]
    },
    {
      name: 'Pooja Verma',
      email: 'pooja@apexanalytics.io',
      company: 'Apex Analytics AI',
      plan: 'growth',
      monthlyQuota: 100000,
      creditsUsedThisMonth: 9320,
      totalAmountPaid: 10000,
      rateLimitOverride: 60,
      isActive: true,
      payments: [
        { amount: 10000, credits: 100000, mode: 'bank_transfer', ref: 'RTGS-ICICI-481920', note: 'Growth Tier Monthly Package' }
      ]
    },
    {
      name: 'Sachin Patil',
      email: 'sachin@leocomputers.org',
      company: 'Leo Computers Pune',
      plan: 'starter',
      monthlyQuota: 50000,
      creditsUsedThisMonth: 4210,
      totalAmountPaid: 5000,
      rateLimitOverride: 45,
      isActive: true,
      payments: [
        { amount: 5000, credits: 50000, mode: 'upi', ref: 'UPI-SBIN-883921', note: 'MKCL AI Student Labs Package' }
      ]
    },
    {
      name: 'Karan Mehra',
      email: 'karan@cloudscale.dev',
      company: 'CloudScale Systems',
      plan: 'free',
      monthlyQuota: 10000,
      creditsUsedThisMonth: 1200,
      totalAmountPaid: 0,
      rateLimitOverride: null,
      isActive: true,
      payments: []
    }
  ];

  console.log('[Seed] Seeding realistic client companies...');
  for (const clientData of sampleClients) {
    let client = await User.findOne({ email: clientData.email });
    if (!client) {
      client = await User.create({
        name: clientData.name,
        email: clientData.email,
        password: 'Password@123',
        company: clientData.company,
        plan: clientData.plan,
        monthlyQuota: clientData.monthlyQuota,
        creditsUsedThisMonth: clientData.creditsUsedThisMonth,
        totalAmountPaid: clientData.totalAmountPaid,
        rateLimitOverride: clientData.rateLimitOverride,
        isActive: clientData.isActive,
        role: 'client'
      });
      console.log(`[Seed] Created Client: ${client.company} (${client.email})`);
    } else {
      client.password = 'Password@123';
      client.monthlyQuota = clientData.monthlyQuota;
      client.creditsUsedThisMonth = clientData.creditsUsedThisMonth;
      client.totalAmountPaid = clientData.totalAmountPaid;
      client.isActive = true;
      await client.save();
    }

    // Seed API Keys for client if none exist
    const keyCount = await ApiKey.countDocuments({ vendorId: client._id });
    if (keyCount === 0) {
      // Live Key (Full access)
      const liveKey = generateApiKey('live');
      await ApiKey.create({
        vendorId: client._id,
        name: `${client.company} Production Key`,
        keyPrefix: liveKey.keyPrefix,
        keyHash: liveKey.keyHash,
        environment: 'live',
        scopes: ['*'],
        rateLimitOverride: clientData.rateLimitOverride,
        status: 'active'
      });

      // Test Key (Scoped to LLM)
      const testKey = generateApiKey('test');
      await ApiKey.create({
        vendorId: client._id,
        name: `${client.company} Staging Key`,
        keyPrefix: testKey.keyPrefix,
        keyHash: testKey.keyHash,
        environment: 'test',
        scopes: ['llm', 'vision'],
        rateLimitOverride: 30,
        status: 'active'
      });
      console.log(`[Seed] Generated Live & Test API Keys for: ${client.company}`);
    }

    // Seed Payments / Credit Transactions
    for (const p of clientData.payments) {
      const existingTx = await CreditTransaction.findOne({ vendorId: client._id, referenceNumber: p.ref });
      if (!existingTx) {
        await CreditTransaction.create({
          vendorId: client._id,
          adminId: admin._id,
          amount: p.amount,
          creditsAdded: p.credits,
          previousQuota: client.monthlyQuota - p.credits,
          newQuota: client.monthlyQuota,
          paymentMode: p.mode,
          referenceNumber: p.ref,
          note: p.note
        });
        console.log(`[Seed] Recorded Payment: ${client.company} - ₹${p.amount} (${p.ref})`);
      }
    }

    // Seed Usage Logs spread across the last 7 calendar days
    const clientKeys = await ApiKey.find({ vendorId: client._id });
    const primaryKey = clientKeys[0];

    const logsCount = await UsageLog.countDocuments({ vendorId: client._id });
    if (logsCount === 0 && primaryKey) {
      console.log(`[Seed] Generating realistic 7-day usage telemetry for: ${client.company}`);
      const services = [
        { endpoint: '/v1/chat/completions', service: 'llm', model: 'qwen2.5:7b', credits: 15, latency: 45 },
        { endpoint: '/v1/chat/completions', service: 'llm', model: 'llama3:8b', credits: 20, latency: 62 },
        { endpoint: '/v1/chat/completions', service: 'llm', model: 'deepseek-r1', credits: 35, latency: 110 },
        { endpoint: '/v1/vision/background-remove', service: 'vision', model: 'rembg-isnet', credits: 50, latency: 140 },
        { endpoint: '/v1/audio/transcribe', service: 'audio', model: 'faster-whisper-int8', credits: 10, latency: 85 }
      ];

      for (let dayOffset = 6; dayOffset >= 0; dayOffset--) {
        const callsForDay = 3 + Math.floor(Math.random() * 8); // 3 to 10 calls per day
        for (let c = 0; c < callsForDay; c++) {
          const s = services[c % services.length];
          const logDate = new Date();
          logDate.setDate(logDate.getDate() - dayOffset);
          logDate.setHours(9 + Math.floor(Math.random() * 12), Math.floor(Math.random() * 60));

          await UsageLog.create({
            vendorId: client._id,
            apiKeyId: primaryKey._id,
            endpoint: s.endpoint,
            method: 'POST',
            service: s.service,
            model: s.model,
            statusCode: 200,
            latencyMs: s.latency + Math.floor(Math.random() * 20),
            creditsUsed: s.credits,
            tokensUsed: { promptTokens: 30, completionTokens: 120, totalTokens: 150 },
            ipAddress: '127.0.0.1',
            userAgent: 'Mozilla/5.0 NeuroAI-Client/1.0',
            timestamp: logDate
          });
        }
      }
    }
  }

  // 3. Ensure PlatformConfig has all default models and active settings
  const config = await PlatformConfig.findOne();
  if (config) {
    config.currencySymbol = '₹';
    config.creditsPerCurrencyUnit = 10;
    config.platformName = 'NeuroAI Multi-Tenant Gateway';
    config.announcement = 'Live System: Upstash Redis Rate Limiting Active • Real-time Token Metering';
    await config.save();
  }

  console.log('======================================================');
  console.log('  ✅ Database Seeding Complete!');
  console.log('  👑 Super Admin: admin@neuroai.dev / Admin@123456');
  console.log('  🏢 Sample Client: anand@technovalabs.ai / Password@123');
  console.log('  🏢 Sample Client: pooja@apexanalytics.io / Password@123');
  console.log('  🏢 Sample Client: sachin@leocomputers.org / Password@123');
  console.log('======================================================');

  await mongoose.disconnect();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seedRealDatabaseData().catch((err) => {
    console.error('[Seed Error]:', err);
    process.exit(1);
  });
}
