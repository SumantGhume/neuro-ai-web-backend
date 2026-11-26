import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';

/**
 * Authenticates user from JWT Bearer token
 * Attaches both req.user and req.vendor (compatibility alias) to the request
 */
export async function authenticateUser(req, res, next) {
  try {
    let token = null;
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        error: {
          message: 'Authentication token missing. Please sign in.',
          code: 'AUTH_TOKEN_MISSING'
        }
      });
    }

    const secret = process.env.JWT_SECRET || 'neuroai_jwt_dev_secret_key_change_in_prod';
    const decoded = jwt.verify(token, secret);

    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) {
      return res.status(401).json({
        success: false,
        error: {
          message: 'User account not found or has been disabled.',
          code: 'ACCOUNT_DISABLED'
        }
      });
    }

    req.user = user;
    req.vendor = user; // Backward-compatible alias
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        error: {
          message: 'Session expired. Please sign in again.',
          code: 'TOKEN_EXPIRED'
        }
      });
    }
    return res.status(401).json({
      success: false,
      error: {
        message: 'Invalid authorization token.',
        code: 'INVALID_TOKEN'
      }
    });
  }
}

// Backward compatibility export
export const authenticateVendor = authenticateUser;

/**
 * Restricts route to Super Admins / Platform Admins
 */
export function requireSuperAdmin(req, res, next) {
  const currentUser = req.user || req.vendor;
  if (!currentUser) {
    return res.status(401).json({
      success: false,
      error: { message: 'Authentication required' }
    });
  }

  if (currentUser.role !== 'admin' && currentUser.role !== 'superadmin') {
    return res.status(403).json({
      success: false,
      error: {
        message: 'Access denied: Super Admin privileges required.',
        code: 'SUPER_ADMIN_REQUIRED'
      }
    });
  }

  next();
}
