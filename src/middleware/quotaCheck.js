import { CREDIT_COSTS } from '../config/constants.js';

export function checkQuota(serviceType = 'defaultCall') {
  return (req, res, next) => {
    try {
      const user = req.user || req.vendor;
      if (!user) {
        return next();
      }

      const requiredCredits = CREDIT_COSTS[serviceType] || CREDIT_COSTS.defaultCall;

      if (!user.hasAvailableQuota(requiredCredits)) {
        return res.status(402).json({
          error: {
            message: `Monthly credit quota exceeded. Your current plan (${user.plan}) has used ${user.creditsUsedThisMonth}/${user.monthlyQuota} credits. Please upgrade your plan.`,
            type: 'quota_exceeded_error',
            code: 'insufficient_credits',
            credits_used: user.creditsUsedThisMonth,
            monthly_quota: user.monthlyQuota,
            quota_reset_date: user.quotaResetDate
          }
        });
      }

      req.estimatedCredits = requiredCredits;
      next();
    } catch (err) {
      console.error('[QuotaCheck Error]:', err);
      next();
    }
  };
}

