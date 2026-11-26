import mongoose from 'mongoose';
import { ApiKey } from '../models/ApiKey.js';
import { generateApiKey } from '../services/keyService.js';

const MAX_ACTIVE_KEYS_PER_USER = 25;

/**
 * Create a new API Key for the authenticated user/client
 */
export async function createKey(req, res, next) {
  try {
    const { name, environment = 'live', scopes = ['*'], rateLimitOverride } = req.body;
    const currentUser = req.user || req.vendor;
    const userId = currentUser._id;
    const isSuperAdmin = currentUser.role === 'superadmin' || currentUser.role === 'admin';

    if (!['live', 'test'].includes(environment)) {
      return res.status(400).json({
        success: false,
        error: { message: 'Environment must be either "live" or "test".' }
      });
    }

    // Security: Anti-Abuse active key quota per account
    const activeKeyCount = await ApiKey.countDocuments({
      $or: [{ userId }, { vendorId: userId }],
      status: 'active'
    });

    if (activeKeyCount >= MAX_ACTIVE_KEYS_PER_USER && !isSuperAdmin) {
      return res.status(400).json({
        success: false,
        error: {
          message: `Active API key limit reached (maximum ${MAX_ACTIVE_KEYS_PER_USER} active keys). Please revoke unused keys before generating new ones.`
        }
      });
    }

    // Security: Only Super Admins can set rateLimitOverride
    // Non-admin clients are constrained by their plan tier limits
    let effectiveRateLimitOverride = null;
    if (isSuperAdmin && rateLimitOverride) {
      effectiveRateLimitOverride = Math.max(1, Number(rateLimitOverride));
    }

    // Generate nanoid 32 + SHA-256 hash
    const { rawKey, keyHash, keyPrefix } = generateApiKey(environment);

    const apiKey = await ApiKey.create({
      userId,
      vendorId: userId,
      name: (name && typeof name === 'string' && name.trim()) || `${environment === 'live' ? 'Live' : 'Test'} API Key`,
      keyPrefix,
      keyHash,
      environment,
      scopes: Array.isArray(scopes) ? scopes : ['*'],
      rateLimitOverride: effectiveRateLimitOverride
    });

    res.status(201).json({
      success: true,
      message: 'API key created successfully. Save your secret key now.',
      apiKey: {
        id: apiKey._id,
        name: apiKey.name,
        keyPrefix: apiKey.keyPrefix,
        environment: apiKey.environment,
        scopes: apiKey.scopes,
        status: apiKey.status,
        rateLimitOverride: apiKey.rateLimitOverride,
        createdAt: apiKey.createdAt
      },
      rawKey, // Returned ONLY ONCE
      warning: 'Store this key in a secure location. You will not be able to view it again.'
    });
  } catch (err) {
    next(err);
  }
}

/**
 * List all API Keys for the authenticated user/client
 */
export async function listKeys(req, res, next) {
  try {
    const userId = (req.user || req.vendor)._id;
    const keys = await ApiKey.find({
      $or: [{ userId }, { vendorId: userId }]
    }).sort({ createdAt: -1 });

    const sanitizedKeys = keys.map((k) => ({
      id: k._id,
      name: k.name,
      keyPrefix: k.keyPrefix,
      environment: k.environment,
      scopes: k.scopes,
      status: k.status,
      rateLimitOverride: k.rateLimitOverride,
      lastUsedAt: k.lastUsedAt,
      createdAt: k.createdAt
    }));

    res.json({
      success: true,
      count: sanitizedKeys.length,
      keys: sanitizedKeys
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Revoke an API Key
 */
export async function revokeKey(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: { message: 'Invalid API key ID format.', code: 'invalid_id_format' } });
    }

    const userId = (req.user || req.vendor)._id;

    const apiKey = await ApiKey.findOne({
      _id: id,
      $or: [{ userId }, { vendorId: userId }]
    });

    if (!apiKey) {
      return res.status(404).json({
        success: false,
        error: { message: 'API key not found or not owned by your account.' }
      });
    }

    apiKey.status = 'revoked';
    await apiKey.save();

    res.json({
      success: true,
      message: `API key "${apiKey.name}" has been revoked successfully.`,
      apiKey: {
        id: apiKey._id,
        name: apiKey.name,
        status: apiKey.status
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Rotate an API Key (Revoke old key and issue new one)
 */
export async function rotateKey(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: { message: 'Invalid API key ID format.', code: 'invalid_id_format' } });
    }

    const userId = (req.user || req.vendor)._id;

    const oldKey = await ApiKey.findOne({
      _id: id,
      $or: [{ userId }, { vendorId: userId }]
    });

    if (!oldKey) {
      return res.status(404).json({
        success: false,
        error: { message: 'API key not found or not owned by your account.' }
      });
    }

    // Revoke old key
    oldKey.status = 'revoked';
    await oldKey.save();

    // Generate replacement key
    const { rawKey, keyHash, keyPrefix } = generateApiKey(oldKey.environment);

    const newKey = await ApiKey.create({
      userId,
      vendorId: userId,
      name: `${oldKey.name} (Rotated)`,
      keyPrefix,
      keyHash,
      environment: oldKey.environment,
      scopes: oldKey.scopes,
      rateLimitOverride: oldKey.rateLimitOverride
    });

    res.json({
      success: true,
      message: 'API key rotated successfully. Previous key revoked.',
      previousKeyId: oldKey._id,
      apiKey: {
        id: newKey._id,
        name: newKey.name,
        keyPrefix: newKey.keyPrefix,
        environment: newKey.environment,
        scopes: newKey.scopes,
        status: newKey.status,
        createdAt: newKey.createdAt
      },
      rawKey,
      warning: 'Store this new key in a secure location. You will not be able to view it again.'
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Delete an API Key permanently
 */
export async function deleteKey(req, res, next) {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: { message: 'Invalid API key ID format.', code: 'invalid_id_format' } });
    }

    const userId = (req.user || req.vendor)._id;

    const apiKey = await ApiKey.findOneAndDelete({
      _id: id,
      $or: [{ userId }, { vendorId: userId }]
    });

    if (!apiKey) {
      return res.status(404).json({
        success: false,
        error: { message: 'API key not found or not owned by your account.' }
      });
    }

    res.json({
      success: true,
      message: `API key "${apiKey.name}" permanently deleted.`
    });
  } catch (err) {
    next(err);
  }
}
export default { createKey, listKeys, revokeKey, rotateKey, deleteKey };
