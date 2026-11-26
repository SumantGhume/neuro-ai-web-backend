import dotenv from 'dotenv';
import mongoose from 'mongoose';
import dns from 'dns';
import bcrypt from 'bcryptjs';
import path from 'path';
import { fileURLToPath } from 'url';
import { generateApiKey } from '../src/services/keyService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);

async function connectWithRetry(uri, retries = 3) {
  for (let i = 0; i < retries; i++) {
    try {
      return await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 15000,
        connectTimeoutMS: 15000
      });
    } catch (err) {
      if (i === retries - 1) throw err;
      console.log(`[MongoDB Connection Retry ${i + 1}/${retries}]...`);
      await new Promise(r => setTimeout(r, 2000));
    }
  }
}

async function cleanDatabase() {
  console.log('======================================================');
  console.log('  🧹 Cleaning Database & Resetting to Production State');
  console.log('======================================================');

  await connectWithRetry(process.env.MONGODB_URI);
  const db = mongoose.connection.db;

  // 1. Clear testing telemetry, logs & test credit transactions
  const logsResult = await db.collection('usagelogs').deleteMany({});
  console.log(`[Clear] Deleted ${logsResult.deletedCount} test usage logs from 'usagelogs'.`);

  const txResult = await db.collection('credittransactions').deleteMany({});
  console.log(`[Clear] Deleted ${txResult.deletedCount} test transactions from 'credittransactions'.`);

  // 2. Clear all previous test API keys
  const keysResult = await db.collection('apikeys').deleteMany({});
  console.log(`[Clear] Deleted ${keysResult.deletedCount} test API keys from 'apikeys'.`);

  // 3. Clear all users and vendors collections
  await db.collection('users').deleteMany({});
  await db.collection('vendors').deleteMany({});
  console.log("[Clear] Cleared all existing users and vendors collections.");

  // 4. Create standard password hashes
  const salt = await bcrypt.genSalt(10);
  const adminPasswordHash = await bcrypt.hash('Admin@123456', salt);
  const clientPasswordHash = await bcrypt.hash('Client@123456', salt);
  const samplePasswordHash = await bcrypt.hash('Password@123', salt);

  const resetDate = new Date();
  resetDate.setMonth(resetDate.getMonth() + 1);

  // 5. Define clean production users: ONLY Admin and Client
  const adminId = new mongoose.Types.ObjectId('6aef4c9504b17a5bdd3a7188');
  const clientId = new mongoose.Types.ObjectId('6b0180e8dd433230eff9af36');
  const sampleClientId = new mongoose.Types.ObjectId('6b0180ebdd433230eff9af75');

  const cleanUsers = [
    {
      _id: adminId,
      name: 'Super Admin',
      email: 'admin@neuroai.dev',
      password: adminPasswordHash,
      company: 'NeuroAI Core Operations',
      role: 'superadmin',
      plan: 'enterprise',
      monthlyQuota: 1000000,
      creditsUsedThisMonth: 0,
      rateLimitOverride: null,
      totalAmountPaid: 0,
      isActive: true,
      quotaResetDate: resetDate,
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      _id: clientId,
      name: 'Client User',
      email: 'client@neuroai.dev',
      password: clientPasswordHash,
      company: 'TechNova Solutions',
      role: 'client',
      plan: 'growth',
      monthlyQuota: 100000,
      creditsUsedThisMonth: 0,
      rateLimitOverride: null,
      totalAmountPaid: 0,
      isActive: true,
      quotaResetDate: resetDate,
      createdAt: new Date(),
      updatedAt: new Date()
    },
    {
      _id: sampleClientId,
      name: 'Dr. Anand Deshmukh',
      email: 'anand@technovalabs.ai',
      password: samplePasswordHash,
      company: 'TechNova Labs India',
      role: 'client',
      plan: 'starter',
      monthlyQuota: 50000,
      creditsUsedThisMonth: 0,
      rateLimitOverride: null,
      totalAmountPaid: 0,
      isActive: true,
      quotaResetDate: resetDate,
      createdAt: new Date(),
      updatedAt: new Date()
    }
  ];

  // Insert into 'users' collection
  await db.collection('users').insertMany(cleanUsers);
  console.log(`[Seed] Created ${cleanUsers.length} clean users in 'users' collection.`);

  // Synchronize into 'vendors' collection with role 'vendor' for backward-compatibility
  const cleanVendors = cleanUsers.map(u => ({
    ...u,
    role: u.role === 'client' ? 'vendor' : u.role
  }));
  await db.collection('vendors').insertMany(cleanVendors);
  console.log(`[Seed] Synchronized into 'vendors' collection.`);

  // Create indexes
  await db.collection('users').createIndex({ email: 1 }, { unique: true });
  await db.collection('users').createIndex({ role: 1 });
  await db.collection('users').createIndex({ isActive: 1 });
  await db.collection('vendors').createIndex({ email: 1 }, { unique: true });

  // 6. Provision 1 fresh, clean, working Live API key for each user
  const generatedKeys = [];
  for (const u of cleanUsers) {
    const { rawKey, keyHash, keyPrefix } = generateApiKey('live');
    const keyDoc = {
      _id: new mongoose.Types.ObjectId(),
      userId: u._id,
      vendorId: u._id,
      name: `${u.company || u.name} Primary Live Key`,
      keyPrefix,
      keyHash,
      environment: 'live',
      scopes: ['*'],
      status: 'active',
      rateLimitOverride: null,
      lastUsedAt: null,
      expiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date()
    };
    await db.collection('apikeys').insertOne(keyDoc);
    generatedKeys.push({
      user: u.email,
      name: keyDoc.name,
      prefix: keyPrefix,
      rawKey
    });
  }

  await db.collection('apikeys').createIndex({ userId: 1, status: 1 });
  await db.collection('apikeys').createIndex({ vendorId: 1, status: 1 });
  await db.collection('apikeys').createIndex({ keyHash: 1 }, { unique: true });
  console.log(`[Seed] Provisioned fresh default API keys for clean users.`);

  // 7. Verify counts
  const finalUsers = await db.collection('users').countDocuments();
  const finalVendors = await db.collection('vendors').countDocuments();
  const finalKeys = await db.collection('apikeys').countDocuments();
  const finalLogs = await db.collection('usagelogs').countDocuments();
  const finalTxs = await db.collection('credittransactions').countDocuments();

  console.log('\n======================================================');
  console.log('  ✅ DATABASE CLEANUP COMPLETE!');
  console.log('======================================================');
  console.log(`  👥 Users in database:       ${finalUsers} (Admin & Client logins only)`);
  console.log(`  🏢 Vendors in database:     ${finalVendors}`);
  console.log(`  🔑 Active API Keys:         ${finalKeys}`);
  console.log(`  📊 Usage Logs:              ${finalLogs} (all test telemetry cleared)`);
  console.log(`  💳 Credit Transactions:     ${finalTxs} (all test transactions cleared)`);
  console.log('------------------------------------------------------');
  console.log('  👑 Super Admin Login:');
  console.log('     Email:    admin@neuroai.dev');
  console.log('     Password: Admin@123456');
  console.log('     Role:     superadmin');
  console.log('------------------------------------------------------');
  console.log('  🏢 Client User Login:');
  console.log('     Email:    client@neuroai.dev');
  console.log('     Password: Client@123456');
  console.log('     Role:     client');
  console.log('------------------------------------------------------');
  console.log('  🏢 Sample Client Login:');
  console.log('     Email:    anand@technovalabs.ai');
  console.log('     Password: Password@123');
  console.log('     Role:     client');
  console.log('======================================================');

  await mongoose.disconnect();
}

cleanDatabase().catch((err) => {
  console.error('[Cleanup Error]:', err);
  process.exit(1);
});
