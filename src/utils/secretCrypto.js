import crypto from 'crypto';

const ALGO = 'aes-256-gcm';

function getEncryptionKey() {
  const secret = process.env.PROVIDER_ENCRYPTION_KEY || process.env.JWT_SECRET || 'neuroai_jwt_dev_secret_key_change_in_prod';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

/**
 * Encrypts a provider API secret for database storage.
 */
export function encryptSecret(plainText) {
  if (!plainText || typeof plainText !== 'string') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainText.trim(), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a stored provider API secret for server-side outbound calls only.
 */
export function decryptSecret(cipherText) {
  if (!cipherText || typeof cipherText !== 'string' || !cipherText.includes(':')) return '';
  try {
    const [ivHex, tagHex, dataHex] = cipherText.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const tag = Buffer.from(tagHex, 'hex');
    const data = Buffer.from(dataHex, 'hex');
    const decipher = crypto.createDecipheriv(ALGO, getEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Masks an API key safely for UI display.
 */
export function maskSecret(plainText) {
  if (!plainText || typeof plainText !== 'string') return '';
  const trimmed = plainText.trim();
  if (trimmed.length <= 8) return '****';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

/**
 * Redacts common bearer tokens or sk- keys from error strings before logging.
 */
export function redactSecrets(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9]{10,}|neuro_(?:live|test)_[A-Za-z0-9_-]{8,})\b/g, '[REDACTED_KEY]');
}
