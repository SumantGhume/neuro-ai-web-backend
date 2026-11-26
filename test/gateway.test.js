import test from 'node:test';
import assert from 'node:assert/strict';
import { generateApiKey, hashApiKey, isValidKeyFormat, maskKey } from '../src/services/keyService.js';
import { checkSlidingWindow } from '../src/config/redis.js';

test('API Key Generation: generates valid live and test keys with SHA-256 hash', () => {
  // Live key
  const liveKeyObj = generateApiKey('live');
  assert.ok(liveKeyObj.rawKey.startsWith('neuro_live_'));
  assert.equal(liveKeyObj.rawKey.length, 'neuro_live_'.length + 32);
  assert.ok(isValidKeyFormat(liveKeyObj.rawKey));
  assert.equal(liveKeyObj.environment, 'live');
  assert.equal(liveKeyObj.keyHash.length, 64); // SHA-256 hex is 64 chars

  // Hash verification
  const computedHash = hashApiKey(liveKeyObj.rawKey);
  assert.equal(liveKeyObj.keyHash, computedHash);

  // Test key
  const testKeyObj = generateApiKey('test');
  assert.ok(testKeyObj.rawKey.startsWith('neuro_test_'));
  assert.equal(testKeyObj.rawKey.length, 'neuro_test_'.length + 32);
  assert.ok(isValidKeyFormat(testKeyObj.rawKey));
  assert.equal(testKeyObj.environment, 'test');
});

test('API Key Masking: masks key securely for vendor dashboard', () => {
  const { rawKey } = generateApiKey('live');
  const masked = maskKey(rawKey);
  assert.ok(masked.startsWith('neuro_live_'));
  assert.ok(masked.endsWith('*'));
  assert.equal(masked.length, rawKey.length);
});

test('Rate Limiter: Sliding window enforces request limits and 429 calculation', async () => {
  const testKey = `test_rate_key_${Date.now()}`;
  const windowMs = 5000;
  const maxRequests = 3;

  // Request 1: Allowed
  const r1 = await checkSlidingWindow(testKey, windowMs, maxRequests);
  assert.equal(r1.allowed, true);
  assert.equal(r1.currentCount, 1);
  assert.equal(r1.remaining, 2);

  // Request 2: Allowed
  const r2 = await checkSlidingWindow(testKey, windowMs, maxRequests);
  assert.equal(r2.allowed, true);
  assert.equal(r2.currentCount, 2);
  assert.equal(r2.remaining, 1);

  // Request 3: Allowed
  const r3 = await checkSlidingWindow(testKey, windowMs, maxRequests);
  assert.equal(r3.allowed, true);
  assert.equal(r3.currentCount, 3);
  assert.equal(r3.remaining, 0);

  // Request 4: Blocked (Limit exceeded!)
  const r4 = await checkSlidingWindow(testKey, windowMs, maxRequests);
  assert.equal(r4.allowed, false);
  assert.equal(r4.remaining, 0);
  assert.ok(r4.retryAfterSeconds > 0);
  assert.ok(r4.retryAfterSeconds <= 5);
});
