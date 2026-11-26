import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
import { ApiKey } from '../models/ApiKey.js';
import { Plan } from '../models/Plan.js';
import { generateApiKey } from '../services/keyService.js';

function createToken(user) {
  const secret = process.env.JWT_SECRET || 'neuroai_jwt_dev_secret_key_change_in_prod';
  const expiresIn = process.env.JWT_EXPIRES_IN || '7d';
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      role: user.role
    },
    secret,
    { expiresIn }
  );
}

function formatUserResponse(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    company: user.company,
    role: user.role,
    plan: user.plan,
    monthlyQuota: user.monthlyQuota,
    creditsUsedThisMonth: user.creditsUsedThisMonth,
    creditsRemaining: user.getRemainingCredits ? user.getRemainingCredits() : Math.max(0, user.monthlyQuota - user.creditsUsedThisMonth),
    quotaResetDate: user.quotaResetDate,
    createdAt: user.createdAt
  };
}

/**
 * User / Client Registration
 * Creates account, assigns Free plan, and automatically provisions their first API key!
 */
export async function register(req, res, next) {
  try {
    const { name, email, password, company } = req.body;

    if (!name || !email || !password || typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({
        success: false,
        error: { message: 'Name, email, and password must be valid strings.' }
      });
    }

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(email.trim())) {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide a valid corporate or personal email address.' }
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        error: { message: 'Password must be at least 6 characters long.' }
      });
    }

    // Check if user already exists
    const existing = await User.findOne({ email: email.toLowerCase().trim() });
    if (existing) {
      return res.status(409).json({
        success: false,
        error: { message: 'An account with this email already exists.' }
      });
    }

    // Fetch free plan details for initial quota
    const freePlan = await Plan.findOne({ name: 'free' });
    const monthlyQuota = freePlan ? freePlan.monthlyCredits : 10000;

    // Create User (default role: client)
    const user = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password,
      company: company ? company.trim() : '',
      plan: 'free',
      monthlyQuota,
      creditsUsedThisMonth: 0,
      role: 'client'
    });

    // Auto-generate initial Live API Key
    const { rawKey, keyHash, keyPrefix, environment } = generateApiKey('live');
    const apiKeyDoc = await ApiKey.create({
      userId: user._id,
      vendorId: user._id,
      name: 'Default Live Key',
      keyPrefix,
      keyHash,
      environment,
      scopes: ['*']
    });

    const token = createToken(user);
    const userPayload = formatUserResponse(user);
    const vendorPayload = {
      ...userPayload,
      role: user.role === 'client' ? 'vendor' : user.role
    };

    res.status(201).json({
      success: true,
      message: 'Account registered successfully. Initial API key generated.',
      token,
      user: userPayload,
      vendor: vendorPayload, // Backward-compatible alias
      initialApiKey: {
        id: apiKeyDoc._id,
        name: apiKeyDoc.name,
        rawKey, // IMPORTANT: Displayed only once!
        keyPrefix: apiKeyDoc.keyPrefix,
        environment: apiKeyDoc.environment,
        warning: 'Copy and store your secret key now. You will not be able to see it again!'
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * User / Client Login
 */
export async function login(req, res, next) {
  try {
    const { email, password } = req.body;

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({
        success: false,
        error: { message: 'Please provide both email and password.' }
      });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+password');
    if (!user) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid email or password.' }
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        error: { message: 'Your account has been deactivated. Please contact support.' }
      });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: { message: 'Invalid email or password.' }
      });
    }

    const token = createToken(user);
    const userPayload = formatUserResponse(user);
    const vendorPayload = {
      ...userPayload,
      role: user.role === 'client' ? 'vendor' : user.role
    };

    res.json({
      success: true,
      message: 'Signed in successfully.',
      token,
      user: userPayload,
      vendor: vendorPayload // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Get current authenticated user profile
 */
export async function getMe(req, res, next) {
  try {
    const currentUser = req.user || req.vendor;
    const user = await User.findById(currentUser._id);
    const plan = await Plan.findOne({ name: user.plan });

    const userPayload = {
      ...formatUserResponse(user),
      planDetails: plan
    };
    const vendorPayload = {
      ...userPayload,
      role: user.role === 'client' ? 'vendor' : user.role
    };

    res.json({
      success: true,
      user: userPayload,
      vendor: vendorPayload // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Update authenticated user profile
 */
export async function updateProfile(req, res, next) {
  try {
    const currentUser = req.user || req.vendor;
    const { name, company } = req.body;
    const updates = {};
    if (name) updates.name = name.trim();
    if (company !== undefined) updates.company = company.trim();

    const user = await User.findByIdAndUpdate(currentUser._id, updates, { returnDocument: 'after' });
    const userPayload = formatUserResponse(user);
    const vendorPayload = {
      ...userPayload,
      role: user.role === 'client' ? 'vendor' : user.role
    };

    res.json({
      success: true,
      message: 'Profile updated successfully.',
      user: userPayload,
      vendor: vendorPayload // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}
