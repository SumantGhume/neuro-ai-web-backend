import dotenv from 'dotenv';
import mongoose from 'mongoose';
import dns from 'dns';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);

async function migrateToUserModel() {
  console.log('[Migration] Connecting to MongoDB Atlas...');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;

  const usersColl = db.collection('users');
  const vendorsColl = db.collection('vendors');

  const vendors = await vendorsColl.find().toArray();
  console.log(`[Migration] Found ${vendors.length} documents in 'vendors' collection.`);

  // Clear users collection to ensure clean 1:1 synchronization with exact _ids
  await usersColl.deleteMany({});
  console.log('[Migration] Cleared existing stale documents from users collection.');

  for (const v of vendors) {
    const role = (v.role === 'vendor' || !v.role) ? 'client' : v.role;
    await usersColl.insertOne({
      ...v,
      role
    });
  }
  console.log(`[Migration] Inserted ${vendors.length} documents into 'users' collection with proper roles.`);

  // Create unique index on email for users collection
  await usersColl.createIndex({ email: 1 }, { unique: true });
  await usersColl.createIndex({ role: 1 });
  await usersColl.createIndex({ isActive: 1 });

  // Ensure apikeys have userId
  const apikeysColl = db.collection('apikeys');
  const keys = await apikeysColl.find().toArray();
  for (const k of keys) {
    const uid = k.userId || k.vendorId;
    await apikeysColl.updateOne({ _id: k._id }, { $set: { userId: uid, vendorId: uid } });
  }
  await apikeysColl.createIndex({ userId: 1, status: 1 });
  console.log(`[Migration] Synchronized ${keys.length} API keys with userId & vendorId.`);

  // Ensure credittransactions have userId
  const txColl = db.collection('credittransactions');
  const txs = await txColl.find().toArray();
  for (const t of txs) {
    const uid = t.userId || t.vendorId;
    await txColl.updateOne({ _id: t._id }, { $set: { userId: uid, vendorId: uid } });
  }
  await txColl.createIndex({ userId: 1, createdAt: -1 });
  console.log(`[Migration] Synchronized ${txs.length} credit transactions with userId.`);

  // Ensure usagelogs have userId
  const logsColl = db.collection('usagelogs');
  const logs = await logsColl.find().toArray();
  for (const l of logs) {
    const uid = l.userId || l.vendorId;
    await logsColl.updateOne({ _id: l._id }, { $set: { userId: uid, vendorId: uid } });
  }
  await logsColl.createIndex({ userId: 1, timestamp: -1 });
  console.log(`[Migration] Synchronized ${logs.length} usage logs with userId.`);

  // Verify
  const adminDoc = await usersColl.findOne({ email: 'admin@neuroai.dev' });
  console.log('[Migration] Super Admin in users collection:', adminDoc ? {
    id: adminDoc._id,
    email: adminDoc.email,
    role: adminDoc.role,
    company: adminDoc.company
  } : 'MISSING');

  const totalUsers = await usersColl.countDocuments();
  console.log(`[Migration] Total users in database: ${totalUsers}`);

  await mongoose.disconnect();
  console.log('✅ [Migration] User Model Database Migration Successfully Completed!');
}

migrateToUserModel().catch((err) => {
  console.error('[Migration Error]:', err);
  process.exit(1);
});
