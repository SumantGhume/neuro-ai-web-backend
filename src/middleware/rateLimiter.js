import { checkSlidingWindow } from '../config/redis.js';

/**
 * Rate Limiter for Gateway (/v1/*) endpoints
 * Implements sliding-window algorithm backed by Redis (with resilient in-memory fallback)
 */
export async function gatewayRateLimiter(req, res, next) {
  try {
    const apiKey = req.apiKey;
    const vendorPlan = req.vendorPlan;

    // Determine allowed requests per minute
    let limit = 10; // Default fallback for free tier
    if (apiKey?.rateLimitOverride) {
      limit = apiKey.rateLimitOverride;
    } else if (vendorPlan?.rateLimitPerMinute) {
      limit = vendorPlan.rateLimitPerMinute;
    }

    const key = apiKey ? `rl:key:${apiKey._id}` : `rl:ip:${req.ip}`;
    const windowMs = 60 * 1000; // 1-minute sliding window

    const result = await checkSlidingWindow(key, windowMs, limit);

    // Standard RFC RateLimit headers
    res.setHeader('X-RateLimit-Limit', result.limit);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    res.setHeader('X-RateLimit-Reset', Math.ceil(result.resetTime.getTime() / 1000));
    res.setHeader('X-RateLimit-Backend', result.backend);

    if (!result.allowed) {
      res.setHeader('Retry-After', result.retryAfterSeconds);
      return res.status(429).json({
        error: {
          message: `Rate limit exceeded. You have reached your plan limit of ${limit} requests/minute. Try again in ${result.retryAfterSeconds}s.`,
          type: 'rate_limit_error',
          code: 'rate_limit_exceeded',
          retry_after_seconds: result.retryAfterSeconds
        }
      });
    }

    next();
  } catch (err) {
    console.error('[RateLimiter Error]:', err);
    // Don't block requests if rate limiter throws an unexpected error
    next();
  }
}

/**
 * Rate limiter for Auth and Public endpoints (per IP)
 */
export function publicRateLimiter(limit = 60, windowMs = 60000) {
  return async (req, res, next) => {
    try {
      const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
      const key = `rl:public:${ip}`;
      const result = await checkSlidingWindow(key, windowMs, limit);

      res.setHeader('X-RateLimit-Limit', result.limit);
      res.setHeader('X-RateLimit-Remaining', result.remaining);

      if (!result.allowed) {
        res.setHeader('Retry-After', result.retryAfterSeconds);
        return res.status(429).json({
          error: {
            message: `Too many requests from this IP. Please wait ${result.retryAfterSeconds} seconds.`,
            type: 'rate_limit_error',
            code: 'ip_rate_limit_exceeded'
          }
        });
      }

      next();
    } catch (err) {
      next();
    }
  };
}

