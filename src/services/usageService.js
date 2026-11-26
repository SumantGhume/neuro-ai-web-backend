import mongoose from 'mongoose';
import { UsageLog } from '../models/UsageLog.js';
import { User } from '../models/User.js';
import { ApiKey } from '../models/ApiKey.js';

/**
 * Record API usage log and decrement user credits
 */
export async function recordApiUsage({
  userId,
  vendorId,
  apiKeyId,
  endpoint,
  method = 'POST',
  service = 'other',
  statusCode = 200,
  latencyMs,
  creditsUsed = 1,
  tokensUsed = { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  ipAddress = '',
  userAgent = ''
}) {
  try {
    const effectiveUserId = userId || vendorId;

    // 1. Create UsageLog record
    const logPromise = UsageLog.create({
      userId: effectiveUserId,
      vendorId: effectiveUserId,
      apiKeyId,
      endpoint,
      method,
      service,
      statusCode,
      latencyMs,
      creditsUsed,
      tokensUsed,
      ipAddress,
      userAgent,
      timestamp: new Date()
    });

    // 2. Increment credits used on User atomically
    const userPromise = User.findByIdAndUpdate(
      effectiveUserId,
      { $inc: { creditsUsedThisMonth: creditsUsed } },
      { returnDocument: 'after' }
    );

    // 3. Update lastUsedAt on ApiKey if provided
    const keyPromise = apiKeyId
      ? ApiKey.findByIdAndUpdate(apiKeyId, { lastUsedAt: new Date() })
      : Promise.resolve();

    const [log, updatedUser] = await Promise.all([logPromise, userPromise, keyPromise]);

    return {
      logId: log._id,
      creditsUsed,
      creditsRemaining: updatedUser ? updatedUser.getRemainingCredits() : 0
    };
  } catch (err) {
    console.error('[UsageService] Failed to record usage:', err.message);
    return null;
  }
}

/**
 * Get user / client usage summary for dashboard
 */
export async function getUserUsageSummary(userId) {
  const user = await User.findById(userId);
  if (!user) {
    throw new Error('User not found');
  }

  const uId = new mongoose.Types.ObjectId(userId);
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const stats = await UsageLog.aggregate([
    {
      $match: {
        $or: [{ userId: uId }, { vendorId: uId }],
        timestamp: { $gte: thirtyDaysAgo }
      }
    },
    {
      $group: {
        _id: null,
        totalRequests: { $sum: 1 },
        totalCredits: { $sum: '$creditsUsed' },
        avgLatencyMs: { $avg: '$latencyMs' },
        successRequests: {
          $sum: {
            $cond: [{ $lt: ['$statusCode', 400] }, 1, 0]
          }
        },
        errorRequests: {
          $sum: {
            $cond: [{ $gte: ['$statusCode', 400] }, 1, 0]
          }
        }
      }
    }
  ]);

  const summary = stats[0] || {
    totalRequests: 0,
    totalCredits: 0,
    avgLatencyMs: 0,
    successRequests: 0,
    errorRequests: 0
  };

  const activeKeysCount = await ApiKey.countDocuments({
    $or: [{ userId }, { vendorId: userId }],
    status: 'active'
  });

  const userData = {
    id: user._id,
    name: user.name,
    email: user.email,
    company: user.company,
    role: user.role,
    plan: user.plan,
    monthlyQuota: user.monthlyQuota,
    creditsUsedThisMonth: user.creditsUsedThisMonth,
    creditsRemaining: user.getRemainingCredits ? user.getRemainingCredits() : Math.max(0, user.monthlyQuota - user.creditsUsedThisMonth),
    quotaPercentageUsed: user.monthlyQuota > 0
      ? Math.min(100, Math.round((user.creditsUsedThisMonth / user.monthlyQuota) * 100))
      : 0,
    quotaResetDate: user.quotaResetDate
  };

  return {
    user: userData,
    vendor: userData, // Backward-compatible alias
    stats: {
      totalRequestsLast30Days: summary.totalRequests,
      totalCreditsLast30Days: summary.totalCredits,
      avgLatencyMs: Math.round(summary.avgLatencyMs || 0),
      successRate: summary.totalRequests > 0
        ? Math.round((summary.successRequests / summary.totalRequests) * 100)
        : 100,
      activeKeysCount
    }
  };
}
export const getVendorUsageSummary = getUserUsageSummary;

/**
 * Get daily usage time series for charts
 */
export async function getUserUsageTimeSeries(userId, days = 14) {
  const uId = new mongoose.Types.ObjectId(userId);
  const startDate = new Date();
  startDate.setDate(startDate.getDate() - (days - 1));
  startDate.setHours(0, 0, 0, 0);

  const dailyStats = await UsageLog.aggregate([
    {
      $match: {
        $or: [{ userId: uId }, { vendorId: uId }],
        timestamp: { $gte: startDate }
      }
    },
    {
      $group: {
        _id: {
          $dateToString: { format: '%Y-%m-%d', date: '$timestamp' }
        },
        requests: { $sum: 1 },
        credits: { $sum: '$creditsUsed' },
        avgLatency: { $avg: '$latencyMs' },
        errors: {
          $sum: {
            $cond: [{ $gte: ['$statusCode', 400] }, 1, 0]
          }
        }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  const statMap = {};
  dailyStats.forEach((item) => {
    statMap[item._id] = {
      requests: item.requests,
      credits: item.credits,
      avgLatencyMs: Math.round(item.avgLatency || 0),
      errors: item.errors
    };
  });

  const timeSeries = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().slice(0, 10);
    const stat = statMap[dateStr] || { requests: 0, credits: 0, avgLatencyMs: 0, errors: 0 };
    timeSeries.push({
      date: dateStr,
      ...stat
    });
  }

  return timeSeries;
}
export const getVendorUsageTimeSeries = getUserUsageTimeSeries;
