import dotenv from 'dotenv';
import mongoose from 'mongoose';
import dns from 'dns';
import bcrypt from 'bcryptjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1', '8.8.4.4']);

async function fixPasswords() {
  console.log('[Reset] Connecting to MongoDB Atlas...');
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;

  const salt = await bcrypt.genSalt(10);
  const correctHash = await bcrypt.hash('Password@123', salt);
  const adminHash = await bcrypt.hash('Admin@123456', salt);

  // Update super admin in both collections
  await db.collection('users').updateOne({ email: 'admin@neuroai.dev' }, { $set: { password: adminHash } });
  await db.collection('vendors').updateOne({ email: 'admin@neuroai.dev' }, { $set: { password: adminHash } });
  console.log('✅ Admin password set to Admin@123456');

  // Update sample clients in both collections
  const clientEmails = ['anand@technovalabs.ai', 'pooja@apexanalytics.io', 'sachin@leocomputers.org', 'karan@cloudscale.dev'];
  for (const email of clientEmails) {
    await db.collection('users').updateOne({ email }, { $set: { password: correctHash } });
    await db.collection('vendors').updateOne({ email }, { $set: { password: correctHash } });
    console.log(`✅ Client password set to Password@123 for: ${email}`);
  }

  // Also verify bcrypt comparison
  const testAdmin = await db.collection('users').findOne({ email: 'admin@neuroai.dev' });
  const testClient = await db.collection('users').findOne({ email: 'anand@technovalabs.ai' });
  console.log('Verify admin password:', await bcrypt.compare('Admin@123456', testAdmin.password));
  console.log('Verify client password:', await bcrypt.compare('Password@123', testClient.password));

  await mongoose.disconnect();
  console.log('✅ Reset passwords complete!');
}

fixPasswords().catch(console.error);
