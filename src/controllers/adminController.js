import { User } from '../models/User.js';
import { ApiKey } from '../models/ApiKey.js';
import { UsageLog } from '../models/UsageLog.js';
import { PlatformConfig } from '../models/PlatformConfig.js';
import { CreditTransaction } from '../models/CreditTransaction.js';
import { generateApiKey } from '../services/keyService.js';

// Default AI Model catalog seed
const DEFAULT_MODELS = [
  { modelId: 'qwen2.5:7b', name: 'Qwen 2.5 7B (LLM)', service: 'llm', creditCost: 1, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 60 },
  { modelId: 'llama3:8b', name: 'Llama 3 8B (LLM)', service: 'llm', creditCost: 1, pricingUnit: 'per token', enabled: true, rateLimitPerMin: 60 },
  { modelId: 'deepface-facenet', name: 'DeepFace Facenet512', service: 'vision', creditCost: 5, pricingUnit: 'per detection', enabled: true, rateLimitPerMin: 30 },
  { modelId: 'rembg-isnet', name: 'Background Remover (IS-Net)', service: 'vision', creditCost: 50, pricingUnit: 'per image', enabled: true, rateLimitPerMin: 20 },
  { modelId: 'faster-whisper-int8', name: 'Faster-Whisper STT', service: 'audio', creditCost: 10, pricingUnit: 'per audio sec', enabled: true, rateLimitPerMin: 20 },
  { modelId: 'paddleocr-vl', name: 'PaddleOCR Document Parser', service: 'ocr', creditCost: 20, pricingUnit: 'per page', enabled: true, rateLimitPerMin: 30 },
  { modelId: 'bge-small-en', name: 'BGE Semantic Embeddings', service: 'nlp', creditCost: 2, pricingUnit: 'per vector call', enabled: true, rateLimitPerMin: 120 }
];

export async function getOrCreatePlatformConfig() {
  let config = await PlatformConfig.findOne();
  if (!config) {
    config = await PlatformConfig.create({
      platformName: 'NeuroAI Platform - Enterprise Edition',
      currencySymbol: '₹',
      creditsPerCurrencyUnit: 10, // ₹1 = 10 Credits (₹1,000 = 10,000 Credits)
      defaultRateLimitPerMin: 30,
      models: DEFAULT_MODELS
    });
  }
  return config;
}

/**
 * Super Admin Overview & KPI Metrics
 */
export async function getAdminOverview(req, res, next) {
  try {
    const [totalClients, activeClients, totalKeys, totalLogs, transactions, config, recentUsers, planStats, logsByDay] = await Promise.all([
      User.countDocuments({ role: { $nin: ['superadmin', 'admin'] } }),
      User.countDocuments({ role: { $nin: ['superadmin', 'admin'] }, isActive: true }),
      ApiKey.countDocuments({ status: 'active' }),
      UsageLog.countDocuments(),
      CreditTransaction.aggregate([
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: '$amount' },
            totalCreditsGranted: { $sum: '$creditsAdded' },
            count: { $sum: 1 }
          }
        }
      ]),
      getOrCreatePlatformConfig(),
      User.find({ role: { $nin: ['superadmin', 'admin'] } })
        .sort({ createdAt: -1 })
        .limit(5)
        .select('name email company plan isActive totalAmountPaid createdAt role'),
      User.aggregate([
        { $match: { role: { $nin: ['superadmin', 'admin'] } } },
        { $group: { _id: '$plan', count: { $sum: 1 } } }
      ]),
      (() => {
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
        sevenDaysAgo.setHours(0, 0, 0, 0);
        return UsageLog.aggregate([
          { $match: { timestamp: { $gte: sevenDaysAgo } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
              count: { $sum: 1 }
            }
          }
        ]);
      })()
    ]);

    const txSummary = transactions[0] || { totalRevenue: 0, totalCreditsGranted: 0, count: 0 };

    // Format weekly analytics for the last 7 calendar days
    const dayMap = {};
    logsByDay.forEach((item) => {
      dayMap[item._id] = item.count;
    });

    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const dayShorts = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
    const weeklyAnalytics = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      const dayIndex = d.getDay();
      weeklyAnalytics.push({
        date: dateStr,
        day: dayLabels[dayIndex],
        label: dayShorts[dayIndex],
        count: dayMap[dateStr] || 0
      });
    }

    // Format plan distribution
    const planCounts = { free: 0, starter: 0, growth: 0, enterprise: 0 };
    planStats.forEach((p) => {
      if (p._id && planCounts[p._id] !== undefined) {
        planCounts[p._id] = p.count;
      }
    });

    const overviewData = {
      totalClients,
      activeClients,
      inactiveClients: Math.max(0, totalClients - activeClients),
      totalTenants: totalClients, // Backward-compatible alias
      activeTenants: activeClients, // Backward-compatible alias
      inactiveTenants: Math.max(0, totalClients - activeClients),
      activeApiKeys: totalKeys,
      totalApiCallsLogged: totalLogs,
      totalRevenueCollected: txSummary.totalRevenue,
      totalCreditsAllocated: txSummary.totalCreditsGranted,
      manualPaymentCount: txSummary.count,
      currencySymbol: config.currencySymbol || '₹',
      creditsPerCurrencyUnit: config.creditsPerCurrencyUnit || 10,
      weeklyAnalytics,
      recentClients: recentUsers,
      recentTenants: recentUsers, // Backward-compatible alias
      planDistribution: planCounts
    };

    res.json({
      success: true,
      data: overviewData
    });
  } catch (err) {
    next(err);
  }
}

/**
 * List all Clients / Users
 */
export async function listClients(req, res, next) {
  try {
    const users = await User.find().sort({ createdAt: -1 });

    const clientList = await Promise.all(
      users.map(async (u) => {
        const keyCount = await ApiKey.countDocuments({
          $or: [{ userId: u._id }, { vendorId: u._id }],
          status: 'active'
        });
        return {
          id: u._id,
          name: u.name,
          email: u.email,
          company: u.company,
          plan: u.plan,
          role: u.role,
          monthlyQuota: u.monthlyQuota,
          creditsUsedThisMonth: u.creditsUsedThisMonth,
          creditsRemaining: u.getRemainingCredits ? u.getRemainingCredits() : Math.max(0, u.monthlyQuota - u.creditsUsedThisMonth),
          rateLimitOverride: u.rateLimitOverride,
          totalAmountPaid: u.totalAmountPaid || 0,
          isActive: u.isActive,
          activeKeys: keyCount,
          createdAt: u.createdAt
        };
      })
    );

    res.json({
      success: true,
      count: clientList.length,
      clients: clientList,
      tenants: clientList // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}
export const listTenants = listClients;

/**
 * Create a Client / Company manually
 */
export async function createClient(req, res, next) {
  try {
    const { name, email, password, company, plan = 'free', initialQuota, rateLimitOverride, role = 'client' } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({ success: false, error: { message: 'Name, email, and password are required.' } });
    }

    const existing = await User.findOne({ email: email.toLowerCase().trim() });
    if (existing) {
      return res.status(409).json({ success: false, error: { message: 'An account with this email already exists.' } });
    }

    const quota = initialQuota ? Number(initialQuota) : 10000;

    const user = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password,
      company: company ? company.trim() : '',
      plan,
      role: role || 'client',
      monthlyQuota: quota,
      creditsUsedThisMonth: 0,
      rateLimitOverride: rateLimitOverride ? Number(rateLimitOverride) : null
    });

    // Generate initial API key for the client
    const { rawKey, keyHash, keyPrefix, environment } = generateApiKey('live');
    const apiKeyDoc = await ApiKey.create({
      userId: user._id,
      vendorId: user._id,
      name: 'Default Production Key',
      keyPrefix,
      keyHash,
      environment,
      scopes: ['*']
    });

    const clientPayload = {
      id: user._id,
      name: user.name,
      email: user.email,
      company: user.company,
      role: user.role,
      plan: user.plan,
      monthlyQuota: user.monthlyQuota,
      rateLimitOverride: user.rateLimitOverride
    };

    res.status(201).json({
      success: true,
      message: 'Client created successfully with initial API key.',
      client: clientPayload,
      tenant: clientPayload, // Backward-compatible alias
      apiKey: {
        id: apiKeyDoc._id,
        name: apiKeyDoc.name,
        rawKey,
        keyPrefix: apiKeyDoc.keyPrefix
      }
    });
  } catch (err) {
    next(err);
  }
}
export const createTenant = createClient;

/**
 * Update Client Settings (status, rate limit override, plan, role)
 */
export async function updateClient(req, res, next) {
  try {
    const { id } = req.params;
    const { isActive, plan, monthlyQuota, rateLimitOverride, role } = req.body;

    const targetUser = await User.findById(id);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: { message: 'Client not found.' } });
    }

    // Security: Protect primary Super Admin from accidental lockout or demotion
    const primaryAdminEmail = process.env.SUPERADMIN_EMAIL || 'admin@neuroai.dev';
    if (targetUser.email === primaryAdminEmail) {
      if (isActive === false) {
        return res.status(403).json({
          success: false,
          error: { message: 'Action forbidden: The primary Super Admin account cannot be deactivated.' }
        });
      }
      if (role && role !== 'superadmin') {
        return res.status(403).json({
          success: false,
          error: { message: 'Action forbidden: The primary Super Admin role cannot be demoted.' }
        });
      }
    }

    const updates = {};
    if (typeof isActive === 'boolean') updates.isActive = isActive;
    if (plan) updates.plan = plan;
    if (monthlyQuota !== undefined) updates.monthlyQuota = Number(monthlyQuota);
    if (rateLimitOverride !== undefined) updates.rateLimitOverride = rateLimitOverride ? Number(rateLimitOverride) : null;
    if (role && ['client', 'vendor', 'admin', 'superadmin', 'user'].includes(role)) updates.role = role;

    const updated = await User.findByIdAndUpdate(id, updates, { returnDocument: 'after' });
    if (!updated) {
      return res.status(404).json({ success: false, error: { message: 'Client not found.' } });
    }

    res.json({
      success: true,
      message: 'Client updated successfully.',
      client: updated,
      tenant: updated // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}
export const updateTenant = updateClient;

/**
 * Add Manual Payment / Allocate Tokens to Client
 * Super Admin enters amount received (e.g. ₹5,000) or direct credits.
 * Instantly updates client quota & unblocks API inference!
 */
export async function addClientCredits(req, res, next) {
  try {
    const { id } = req.params;
    const { amount, credits, paymentMode = 'cash', note = 'Manual Payment Record', referenceNumber = '' } = req.body;

    const client = await User.findById(id);
    if (!client) {
      return res.status(404).json({ success: false, error: { message: 'Client not found.' } });
    }

    const config = await getOrCreatePlatformConfig();
    const monetaryAmount = Number(amount) || 0;

    const creditsToAdd = credits !== undefined && credits !== null && credits !== ''
      ? Number(credits)
      : monetaryAmount * (config.creditsPerCurrencyUnit || 10);

    if (creditsToAdd <= 0 && monetaryAmount <= 0) {
      return res.status(400).json({ success: false, error: { message: 'Amount or Credits must be greater than zero.' } });
    }

    const previousQuota = client.monthlyQuota;
    const newQuota = previousQuota + creditsToAdd;
    const adminUser = req.user || req.vendor;

    // Save transaction ledger
    const tx = await CreditTransaction.create({
      userId: client._id,
      vendorId: client._id,
      adminId: adminUser._id,
      amount: monetaryAmount,
      creditsAdded: creditsToAdd,
      previousQuota,
      newQuota,
      paymentMode,
      note,
      referenceNumber
    });

    // Update client quota and total payment
    client.monthlyQuota = newQuota;
    client.totalAmountPaid = (client.totalAmountPaid || 0) + monetaryAmount;
    client.isActive = true; // Auto-activate upon payment
    await client.save();

    const clientPayload = {
      id: client._id,
      name: client.name,
      company: client.company,
      monthlyQuota: client.monthlyQuota,
      creditsUsedThisMonth: client.creditsUsedThisMonth,
      creditsRemaining: client.getRemainingCredits ? client.getRemainingCredits() : Math.max(0, client.monthlyQuota - client.creditsUsedThisMonth),
      totalAmountPaid: client.totalAmountPaid
    };

    res.json({
      success: true,
      message: `Successfully added ${config.currencySymbol}${monetaryAmount} (${creditsToAdd.toLocaleString()} credits) to ${client.name} (${client.company || client.email}).`,
      transaction: tx,
      client: clientPayload,
      tenant: clientPayload // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}
export const addTenantCredits = addClientCredits;

/**
 * Generate API key on behalf of a client
 */
export async function addClientApiKey(req, res, next) {
  try {
    const { id } = req.params;
    const { name, environment = 'live', scopes = ['*'], rateLimitOverride } = req.body;

    const client = await User.findById(id);
    if (!client) {
      return res.status(404).json({ success: false, error: { message: 'Client not found.' } });
    }

    const { rawKey, keyHash, keyPrefix } = generateApiKey(environment);

    const apiKey = await ApiKey.create({
      userId: client._id,
      vendorId: client._id,
      name: name || `${client.company || client.name} Key`,
      keyPrefix,
      keyHash,
      environment,
      scopes,
      rateLimitOverride: rateLimitOverride ? Number(rateLimitOverride) : null
    });

    res.status(201).json({
      success: true,
      message: 'API Key generated for client.',
      apiKey: {
        id: apiKey._id,
        name: apiKey.name,
        keyPrefix: apiKey.keyPrefix,
        environment: apiKey.environment,
        status: apiKey.status
      },
      rawKey
    });
  } catch (err) {
    next(err);
  }
}
export const addTenantApiKey = addClientApiKey;

/**
 * Get AI Model catalog and token pricing
 */
export async function getModelPricing(req, res, next) {
  try {
    const config = await getOrCreatePlatformConfig();
    res.json({
      success: true,
      models: config.models || DEFAULT_MODELS
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Update AI Model Token Cost & Status
 */
export async function updateModelPricing(req, res, next) {
  try {
    const { models } = req.body;
    if (!Array.isArray(models)) {
      return res.status(400).json({ success: false, error: { message: 'Models array is required.' } });
    }

    const config = await getOrCreatePlatformConfig();
    config.models = models;
    await config.save();

    res.json({
      success: true,
      message: 'Model pricing and limits updated successfully.',
      models: config.models
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Get Platform Configuration
 */
export async function getPlatformSettings(req, res, next) {
  try {
    const config = await getOrCreatePlatformConfig();
    res.json({ success: true, settings: config });
  } catch (err) {
    next(err);
  }
}

/**
 * Update Platform Configuration
 */
export async function updatePlatformSettings(req, res, next) {
  try {
    const { platformName, currencySymbol, creditsPerCurrencyUnit, defaultRateLimitPerMin, allowPublicRegistration, maintenanceMode, announcement } = req.body;

    const config = await getOrCreatePlatformConfig();
    if (platformName) config.platformName = platformName.trim();
    if (currencySymbol) config.currencySymbol = currencySymbol.trim();
    if (creditsPerCurrencyUnit !== undefined) config.creditsPerCurrencyUnit = Number(creditsPerCurrencyUnit);
    if (defaultRateLimitPerMin !== undefined) config.defaultRateLimitPerMin = Number(defaultRateLimitPerMin);
    if (typeof allowPublicRegistration === 'boolean') config.allowPublicRegistration = allowPublicRegistration;
    if (typeof maintenanceMode === 'boolean') config.maintenanceMode = maintenanceMode;
    if (announcement !== undefined) config.announcement = announcement;

    await config.save();

    res.json({
      success: true,
      message: 'Platform configuration updated.',
      settings: config
    });
  } catch (err) {
    next(err);
  }
}

/**
 * List Manual Payment Transactions Ledger
 */
export async function getCreditTransactions(req, res, next) {
  try {
    const txs = await CreditTransaction.find()
      .sort({ createdAt: -1 })
      .populate('userId', 'name email company')
      .populate('vendorId', 'name email company')
      .populate('adminId', 'name email');

    res.json({ success: true, count: txs.length, transactions: txs });
  } catch (err) {
    next(err);
  }
}
