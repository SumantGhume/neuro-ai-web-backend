import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { Vendor } from '../src/models/Vendor.js';
import { DEFAULT_PLANS } from '../src/config/constants.js';

test('Plan configuration contains standard free, starter, growth, enterprise tiers', () => {
  const planNames = DEFAULT_PLANS.map((p) => p.name);
  assert.deepEqual(planNames, ['free', 'starter', 'growth', 'enterprise']);

  const freePlan = DEFAULT_PLANS.find((p) => p.name === 'free');
  assert.equal(freePlan.priceMonthly, 0);
  assert.equal(freePlan.monthlyCredits, 10000);
  assert.equal(freePlan.rateLimitPerMinute, 10);
});

test('Vendor Model: Credit quota logic and password hashing', async () => {
  // Test password hashing and verification with bcrypt directly
  const rawPassword = 'SecurePassword123!';
  const salt = await bcrypt.genSalt(10);
  const hash = await bcrypt.hash(rawPassword, salt);
  const isCorrect = await bcrypt.compare(rawPassword, hash);
  const isWrong = await bcrypt.compare('WrongPassword', hash);

  assert.equal(isCorrect, true);
  assert.equal(isWrong, false);

  // Test Vendor quota methods
  const mockVendor = new Vendor({
    name: 'Acme AI Lab',
    email: 'dev@acme.ai',
    password: hash,
    monthlyQuota: 10000,
    creditsUsedThisMonth: 9500
  });

  assert.equal(mockVendor.getRemainingCredits(), 500);
  assert.equal(mockVendor.hasAvailableQuota(200), true);
  assert.equal(mockVendor.hasAvailableQuota(600), false);
});

test('JWT Auth: Sign and verify vendor token', () => {
  const payload = {
    id: '672000000000000000000001',
    email: 'vendor@neuroai.dev',
    role: 'vendor'
  };
  const secret = 'test_jwt_secret_12345';
  const token = jwt.sign(payload, secret, { expiresIn: '1h' });

  assert.ok(token);
  const decoded = jwt.verify(token, secret);
  assert.equal(decoded.id, payload.id);
  assert.equal(decoded.email, payload.email);
  assert.equal(decoded.role, payload.role);
});

