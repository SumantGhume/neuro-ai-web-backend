import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '..', '.env') });

import app from '../src/server.js';
import { connectDB, disconnectDB } from '../src/config/db.js';
import { initRedis, disconnectRedis, checkSlidingWindow } from '../src/config/redis.js';

let server;
let baseUrl;
let superAdminToken;
let tenantToken;
let testTenantId;
let testTenantRawKey;
let testTenantKeyId;

test.before(async () => {
  await connectDB(process.env.MONGODB_URI);
  initRedis();

  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  // Clean up any test tenant and telemetry created during automated tests
  if (testTenantId) {
    try {
      const mongooseModule = (await import('mongoose')).default;
      const db = mongooseModule.connection.db;
      const objId = new mongooseModule.Types.ObjectId(testTenantId);
      await db.collection('users').deleteOne({ _id: objId });
      await db.collection('vendors').deleteOne({ _id: objId });
      await db.collection('apikeys').deleteMany({ $or: [{ userId: objId }, { vendorId: objId }] });
      await db.collection('usagelogs').deleteMany({ $or: [{ userId: objId }, { vendorId: objId }] });
      await db.collection('credittransactions').deleteMany({ $or: [{ userId: objId }, { vendorId: objId }] });
    } catch (e) {
      // silent cleanup
    }
  }
  await disconnectDB();
  await disconnectRedis();
});

test('1. Health Check: /health returns database and rate limiter status', async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, 'healthy');
  assert.equal(data.service, 'NeuroAI MERN Gateway');
  assert.ok(data.database);
  assert.equal(data.database.mongodb, 'connected');
});

test('2. Super Admin Login: Authenticates and returns JWT with superadmin role', async () => {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: process.env.SUPERADMIN_EMAIL || 'admin@neuroai.dev',
      password: process.env.SUPERADMIN_PASSWORD || 'Admin@123456'
    })
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.token);
  assert.equal(data.vendor.role, 'superadmin');
  superAdminToken = data.token;
});

test('3. Super Admin Overview: Fetches live telemetry, counts, and financial ledger', async () => {
  const res = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { Authorization: `Bearer ${superAdminToken}` }
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.data.totalTenants >= 1);
  assert.ok(data.data.activeTenants >= 1);
  assert.ok(data.data.activeApiKeys >= 1);
  assert.ok(typeof data.data.totalRevenueCollected === 'number');
  assert.equal(data.data.weeklyAnalytics.length, 7);
  assert.ok(Array.isArray(data.data.recentTenants));
});

test('4. Tenant Self-Registration: Registers new client with initial quota & API key', async () => {
  const uniqueId = Date.now();
  const res = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Priya Nair',
      email: `priya_${uniqueId}@quantumai.co`,
      password: 'Password@123',
      company: 'QuantumAI Labs'
    })
  });

  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.token);
  assert.ok(data.vendor);
  assert.ok(data.vendor.role === 'vendor' || data.vendor.role === 'client');
  assert.ok(data.initialApiKey.rawKey.startsWith('neuro_live_'));

  testTenantId = data.vendor.id;
  testTenantRawKey = data.initialApiKey.rawKey;
  testTenantKeyId = data.initialApiKey.id;
  tenantToken = data.token;
});

test('5. Tenant Login: Authenticates client credentials and returns JWT session', async () => {
  const res = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tenantToken}` }
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.vendor.id, testTenantId);
  assert.equal(data.vendor.role, 'vendor');
});

test('6. Role Authorization Guard: Tenant blocked from Super Admin endpoints with 403', async () => {
  const res = await fetch(`${baseUrl}/api/admin/overview`, {
    headers: { Authorization: `Bearer ${tenantToken}` }
  });

  assert.equal(res.status, 403);
  const data = await res.json();
  assert.equal(data.success, false);
  assert.equal(data.error.code, 'SUPER_ADMIN_REQUIRED');
});

test('7. Tenant API Key Management: Creates scoped API key for microservice', async () => {
  const res = await fetch(`${baseUrl}/api/keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantToken}`
    },
    body: JSON.stringify({
      name: 'Vision Microservice Key',
      environment: 'live',
      scopes: ['vision', 'llm'],
      rateLimitOverride: 30
    })
  });

  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.rawKey.startsWith('neuro_live_'));
  assert.deepEqual(data.apiKey.scopes, ['vision', 'llm']);
});

test('8. Manual Offline Billing: Super Admin records offline payment and adds credits', async () => {
  const res = await fetch(`${baseUrl}/api/admin/tenants/${testTenantId}/add-credits`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({
      amount: 2500,
      credits: 25000,
      paymentMode: 'upi',
      referenceNumber: `UPI-TEST-${Date.now()}`,
      note: 'Offline Top-up for QuantumAI Labs'
    })
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.tenant.monthlyQuota >= 35000); // 10,000 initial + 25,000 added
});

test('9. AI Gateway Inference: Executes OpenAI-compatible chat completion with API Key', async () => {
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${testTenantRawKey}`
    },
    body: JSON.stringify({
      model: 'qwen2.5:7b',
      messages: [
        { role: 'system', content: 'You are an AI assistant.' },
        { role: 'user', content: 'Hello, what is the speed of light?' }
      ],
      temperature: 0.7,
      max_tokens: 128
    })
  });

  assert.equal(res.status, 200);
  assert.ok(res.headers.get('X-RateLimit-Limit'));
  assert.ok(res.headers.get('X-RateLimit-Remaining'));

  const data = await res.json();
  assert.equal(data.object, 'chat.completion');
  assert.equal(data.model, 'qwen2.5:7b');
  assert.ok(data.choices && data.choices.length > 0);
  assert.ok(data.choices[0].message.content);
  assert.ok(data.usage.total_tokens > 0);
  assert.ok(data._meta.credits_used > 0);
});

test('10. Usage Telemetry: Verifies tenant usage summary reflects gateway inference', async () => {
  const res = await fetch(`${baseUrl}/api/usage/summary`, {
    headers: { Authorization: `Bearer ${tenantToken}` }
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.ok(data.data.creditsUsed > 0);
  assert.ok(data.data.totalRequests >= 1);
});

test('11. Key Revocation: Revoking an API key immediately blocks gateway inference', async () => {
  // Revoke the testTenantRawKey
  const revokeRes = await fetch(`${baseUrl}/api/keys/${testTenantKeyId}/revoke`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${tenantToken}` }
  });
  assert.equal(revokeRes.status, 200);

  // Attempt to call gateway with revoked key
  const gatewayRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${testTenantRawKey}`
    },
    body: JSON.stringify({
      model: 'qwen2.5:7b',
      messages: [{ role: 'user', content: 'Testing revoked key' }]
    })
  });

  assert.equal(gatewayRes.status, 403);
  const errData = await gatewayRes.json();
  assert.equal(errData.error.code, 'api_key_revoked');
});

test('12. Client Suspension: Admin suspending a tenant blocks all gateway requests', async () => {
  // Create a fresh key for testing
  const keyRes = await fetch(`${baseUrl}/api/keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantToken}`
    },
    body: JSON.stringify({ name: 'Active Test Key', environment: 'live' })
  });
  const { rawKey } = await keyRes.json();

  // Admin suspends tenant
  const suspendRes = await fetch(`${baseUrl}/api/admin/tenants/${testTenantId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({ isActive: false })
  });
  assert.equal(suspendRes.status, 200);

  // Calling gateway now fails with 403 (Vendor account disabled)
  const gwRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${rawKey}`
    },
    body: JSON.stringify({
      model: 'qwen2.5:7b',
      messages: [{ role: 'user', content: 'Testing suspended vendor' }]
    })
  });

  assert.equal(gwRes.status, 403);
  const gwData = await gwRes.json();
  assert.ok(gwData.error.code === 'vendor_inactive' || gwData.error.code === 'user_inactive');

  // Re-activate tenant for subsequent verification tests
  const reactivateRes = await fetch(`${baseUrl}/api/admin/tenants/${testTenantId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({ isActive: true })
  });
  assert.equal(reactivateRes.status, 200);
});

test('13. Super Admin Platform Configuration: Updates model matrix and settings', async () => {
  // Update model catalog
  const modelsRes = await fetch(`${baseUrl}/api/admin/models`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({
      models: [
        { modelId: 'gpt-4o', name: 'OpenAI GPT-4o', service: 'llm', creditCost: 2, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 60 },
        { modelId: 'deepseek-r1', name: 'DeepSeek R1', service: 'llm', creditCost: 1, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 90 }
      ]
    })
  });
  assert.equal(modelsRes.status, 200);

  // Update platform settings
  const settingsRes = await fetch(`${baseUrl}/api/admin/settings`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({
      currencySymbol: '₹',
      creditsPerCurrencyUnit: 10,
      defaultRateLimitPerMin: 30,
      announcement: 'NeuroAI Multi-Tenant Gateway - Fully Verified'
    })
  });
  assert.equal(settingsRes.status, 200);
});

test('14. Security: API Key Scope Enforcement rejects unauthorized service call with 403', async () => {
  // Create a key scoped strictly to 'vision'
  const createKeyRes = await fetch(`${baseUrl}/api/keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantToken}`
    },
    body: JSON.stringify({
      name: 'Vision-Only Key',
      environment: 'test',
      scopes: ['vision']
    })
  });
  assert.equal(createKeyRes.status, 201);
  const keyData = await createKeyRes.json();
  const visionRawKey = keyData.rawKey;

  // Attempting to call LLM Chat Completions with Vision-Only key must fail with 403 insufficient_scope
  const llmRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${visionRawKey}`
    },
    body: JSON.stringify({
      model: 'qwen2.5:7b',
      messages: [{ role: 'user', content: 'Testing scope bypass' }]
    })
  });
  assert.equal(llmRes.status, 403);
  const errData = await llmRes.json();
  assert.equal(errData.error.code, 'insufficient_scope');
});

test('15. Security: Client Plan Upgrade Protection blocks unauthorized tier elevation', async () => {
  // Non-admin client attempts to assign themselves Enterprise tier without payment
  const upgradeRes = await fetch(`${baseUrl}/api/plans/upgrade`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantToken}`
    },
    body: JSON.stringify({
      planName: 'enterprise'
    })
  });
  assert.equal(upgradeRes.status, 403);
  const data = await upgradeRes.json();
  assert.equal(data.error.code, 'PAYMENT_REQUIRED');
});

test('16. Security: Anti-Abuse prevents client from bypassing rate limits on key creation', async () => {
  const createKeyRes = await fetch(`${baseUrl}/api/keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tenantToken}`
    },
    body: JSON.stringify({
      name: 'Tampered Rate Limit Key',
      environment: 'test',
      rateLimitOverride: 999999
    })
  });
  assert.equal(createKeyRes.status, 201);
  const keyData = await createKeyRes.json();
  // Regular client rateLimitOverride must be ignored (null)
  assert.equal(keyData.apiKey.rateLimitOverride, null);
});

test('17. Security: Primary Super Admin cannot be deactivated or demoted', async () => {
  // Find super admin id
  const clientsRes = await fetch(`${baseUrl}/api/admin/clients`, {
    headers: { Authorization: `Bearer ${superAdminToken}` }
  });
  const clientsData = await clientsRes.json();
  const adminClient = clientsData.clients.find(c => c.email === 'admin@neuroai.dev');
  assert.ok(adminClient);

  // Attempt to deactivate primary super admin
  const deactRes = await fetch(`${baseUrl}/api/admin/clients/${adminClient.id}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${superAdminToken}`
    },
    body: JSON.stringify({ isActive: false })
  });
  assert.equal(deactRes.status, 403);
});

test('18. Error Handling: Malformed ObjectId returns 400 Bad Request instead of 500 error', async () => {
  const badIdRes = await fetch(`${baseUrl}/api/keys/invalid-mongo-id-12345/revoke`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${tenantToken}`
    }
  });
  assert.equal(badIdRes.status, 400);
  const data = await badIdRes.json();
  assert.equal(data.error.code, 'invalid_id_format');
});
