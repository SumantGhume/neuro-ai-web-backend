import { Plan } from '../models/Plan.js';
import { User } from '../models/User.js';
import { DEFAULT_PLANS } from '../config/constants.js';

/**
 * List all available subscription tiers
 */
export async function listPlans(req, res, next) {
  try {
    let plans = await Plan.find({ isActive: true }).sort({ priceMonthly: 1 });
    if (!plans || plans.length === 0) {
      plans = DEFAULT_PLANS;
    }

    res.json({
      success: true,
      plans
    });
  } catch (err) {
    next(err);
  }
}

/**
 * Upgrade/change client subscription tier
 * Paid tier upgrades require Super Admin approval or manual credit purchase.
 */
export async function upgradePlan(req, res, next) {
  try {
    const { planName } = req.body;
    const currentUser = req.user || req.vendor;
    const userId = currentUser._id;
    const isSuperAdmin = currentUser.role === 'superadmin' || currentUser.role === 'admin';

    if (!planName || typeof planName !== 'string') {
      return res.status(400).json({
        success: false,
        error: { message: 'Plan name is required.' }
      });
    }

    const plan = await Plan.findOne({ name: planName.toLowerCase().trim(), isActive: true });
    if (!plan) {
      return res.status(400).json({
        success: false,
        error: { message: `Plan "${planName}" does not exist or is inactive.` }
      });
    }

    // Security: Free tier is accessible to anyone; paid tiers require Super Admin allocation or verified payment
    if (plan.name !== 'free' && !isSuperAdmin) {
      return res.status(403).json({
        success: false,
        error: {
          message: `Direct self-upgrade to paid plan "${plan.displayName}" requires offline payment verification. Please contact the platform Super Admin to allocate credits.`,
          code: 'PAYMENT_REQUIRED'
        }
      });
    }

    const user = await User.findByIdAndUpdate(
      userId,
      {
        plan: plan.name,
        monthlyQuota: plan.monthlyCredits
      },
      { returnDocument: 'after' }
    );

    const userPayload = {
      id: user._id,
      plan: user.plan,
      monthlyQuota: user.monthlyQuota,
      creditsUsedThisMonth: user.creditsUsedThisMonth,
      creditsRemaining: user.getRemainingCredits ? user.getRemainingCredits() : Math.max(0, user.monthlyQuota - user.creditsUsedThisMonth)
    };

    res.json({
      success: true,
      message: `Successfully updated to ${plan.displayName} tier.`,
      user: userPayload,
      vendor: userPayload // Backward-compatible alias
    });
  } catch (err) {
    next(err);
  }
}
export default { listPlans, upgradePlan };
