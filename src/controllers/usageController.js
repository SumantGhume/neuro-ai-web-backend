import { UsageLog } from '../models/UsageLog.js';
import { getUserUsageSummary, getUserUsageTimeSeries } from '../services/usageService.js';

/**
 * Get usage overview for dashboard metrics cards
 */
export async function getSummary(req, res, next) {
  try {
    const userId = (req.user || req.vendor)._id;
    const summary = await getUserUsageSummary(userId);
    const currentUser = summary.user || summary.vendor;

    res.json({
      success: true,
      data: {
        ...summary,
        quota: currentUser?.monthlyQuota || 0,
        creditsUsed: currentUser?.creditsUsedThisMonth || 0,
        creditsRemaining: currentUser?.creditsRemaining || 0,
        quotaPercentageUsed: currentUser?.quotaPercentageUsed || 0,
        totalRequests: summary.stats?.totalRequestsLast30Days || 0,
        creditsConsumed: summary.stats?.totalCreditsLast30Days || 0,
        averageLatency: summary.stats?.avgLatencyMs || 0,
        successRate: summary.stats?.successRate ?? 100,
        activeKeysCount: summary.stats?.activeKeysCount || 0
      }
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Get usage time-series data for dashboard graphs
 */
export async function getTimeSeries(req, res, next) {
  try {
    const userId = (req.user || req.vendor)._id;
    const days = parseInt(req.query.days || '14', 10);
    const series = await getUserUsageTimeSeries(userId, days);
    res.json({
      success: true,
      days,
      data: series
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Get paginated list of API call logs for user inspection
 */
export async function getLogs(req, res, next) {
  try {
    const userId = (req.user || req.vendor)._id;
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)));
    const service = req.query.service;

    const filter = {
      $or: [{ userId }, { vendorId: userId }]
    };
    if (service && service !== 'all') {
      filter.service = service;
    }

    const total = await UsageLog.countDocuments(filter);
    const logs = await UsageLog.find(filter)
      .sort({ timestamp: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('apiKeyId', 'name keyPrefix environment');

    res.json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      logs
    });
  } catch (err) {
    next(err);
  }
}
