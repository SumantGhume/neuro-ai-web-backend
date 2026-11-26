import { ApiKey } from '../models/ApiKey.js';
import { User } from '../models/User.js';
import { hashApiKey, isValidKeyFormat } from '../services/keyService.js';
import { Plan } from '../models/Plan.js';

export async function validateApiKey(req, res, next) {
  try {
    let rawKey = null;

    // Check Authorization: Bearer <key>
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      rawKey = authHeader.split(' ')[1];
    }

    // Also allow x-api-key header
    if (!rawKey && req.headers['x-api-key']) {
      rawKey = req.headers['x-api-key'];
    }

    if (!rawKey) {
      return res.status(401).json({
        error: {
          message: 'Missing API Key. Provide key via "Authorization: Bearer <key>" or "x-api-key" header.',
          type: 'authentication_error',
          code: 'api_key_missing'
        }
      });
    }

    rawKey = rawKey.trim();

    if (!isValidKeyFormat(rawKey)) {
      return res.status(401).json({
        error: {
          message: 'Invalid API Key format. Keys must start with "neuro_live_" or "neuro_test_".',
          type: 'authentication_error',
          code: 'invalid_api_key_format'
        }
      });
    }

    // Hash the key using SHA-256 to look up in DB
    const keyHash = hashApiKey(rawKey);

    const apiKey = await ApiKey.findOne({ keyHash });

    if (!apiKey) {
      return res.status(401).json({
        error: {
          message: 'Invalid API Key. Key not recognized.',
          type: 'authentication_error',
          code: 'invalid_api_key'
        }
      });
    }

    if (apiKey.status !== 'active') {
      return res.status(403).json({
        error: {
          message: 'This API Key has been revoked and can no longer be used.',
          type: 'permission_error',
          code: 'api_key_revoked'
        }
      });
    }

    if (apiKey.expiresAt && new Date(apiKey.expiresAt) < new Date()) {
      return res.status(403).json({
        error: {
          message: 'This API Key has expired.',
          type: 'permission_error',
          code: 'api_key_expired'
        }
      });
    }

    const userId = apiKey.userId || apiKey.vendorId;
    const user = await User.findById(userId);
    if (!user || !user.isActive) {
      return res.status(403).json({
        error: {
          message: 'The user/client account associated with this key is inactive.',
          type: 'permission_error',
          code: 'vendor_inactive'
        }
      });
    }

    // Attach to request for downstream handlers
    req.apiKey = apiKey;
    req.user = user;
    req.vendor = user; // Backward-compatible alias

    // Load plan details
    const plan = await Plan.findOne({ name: user.plan });
    req.userPlan = plan;
    req.vendorPlan = plan; // Backward-compatible alias

    next();
  } catch (err) {
    console.error('[API Key Auth Error]:', err);
    return res.status(500).json({
      error: {
        message: 'Internal server error during authentication.',
        type: 'api_error',
        code: 'auth_internal_error'
      }
    });
  }
}
export default validateApiKey;
