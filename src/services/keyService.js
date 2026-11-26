import crypto from 'crypto';
import { customAlphabet } from 'nanoid';
import { API_KEY_PREFIX } from '../config/constants.js';

// Nanoid generator with url-safe base62 characters
const nanoid32 = customAlphabet('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', 32);

/**
 * Generate a new API key
 * Format:
 *  - Production: neuro_live_<32-chars>
 *  - Sandbox:    neuro_test_<32-chars>
 */
export function generateApiKey(environment = 'live') {
  const prefix = API_KEY_PREFIX[environment] || API_KEY_PREFIX.live;
  const randomChars = nanoid32();
  const rawKey = `${prefix}${randomChars}`;

  const keyHash = hashApiKey(rawKey);
  // Show prefix + first 6 chars of the random segment + ellipsis
  const keyPrefix = `${prefix}${randomChars.slice(0, 6)}...`;

  return {
    rawKey,
    keyHash,
    keyPrefix,
    environment
  };
}

/**
 * SHA-256 Hash of raw key
 */
export function hashApiKey(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') {
    throw new Error('Invalid key provided for hashing');
  }
  return crypto.createHash('sha256').update(rawKey.trim()).digest('hex');
}

/**
 * Validate key format
 */
export function isValidKeyFormat(rawKey) {
  if (!rawKey || typeof rawKey !== 'string') return false;
  return rawKey.startsWith(API_KEY_PREFIX.live) || rawKey.startsWith(API_KEY_PREFIX.test);
}

/**
 * Mask raw key for display: neuro_live_ab1234********************
 */
export function maskKey(rawKey) {
  if (!isValidKeyFormat(rawKey)) return 'invalid_key';
  const prefixLen = rawKey.startsWith(API_KEY_PREFIX.live) ? API_KEY_PREFIX.live.length : API_KEY_PREFIX.test.length;
  const visible = rawKey.slice(0, prefixLen + 6);
  return `${visible}${'*'.repeat(Math.max(0, rawKey.length - visible.length))}`;
}

