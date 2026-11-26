import Redis from 'ioredis';

let redisClient = null;
let isConnected = false;

// In-memory fallback sliding window cache (used when Redis server is offline in dev)
const memoryWindows = new Map();

export function initRedis(url = process.env.REDIS_URL || 'redis://127.0.0.1:6379') {
  if (redisClient) {
    return redisClient;
  }

  try {
    redisClient = new Redis(url, {
      maxRetriesPerRequest: 1,
      retryStrategy(times) {
        if (times > 3) {
          // Stop retrying aggressively if Redis isn't running locally
          return null;
        }
        return Math.min(times * 1000, 3000);
      },
      enableOfflineQueue: false,
      lazyConnect: true
    });

    redisClient.on('connect', () => {
      isConnected = true;
      console.log('[Redis] Connected successfully to Redis server.');
    });

    redisClient.on('ready', () => {
      isConnected = true;
    });

    redisClient.on('error', (err) => {
      isConnected = false;
      // Soft log error only once to prevent console spam
      if (err.code === 'ECONNREFUSED') {
        // Expected when no local redis is running
      } else {
        console.warn(`[Redis] Connection warning: ${err.message}`);
      }
    });

    redisClient.on('close', () => {
      isConnected = false;
    });

    // Try initial connection
    redisClient.connect().catch((err) => {
      isConnected = false;
      console.warn(`[Redis] Server not detected at ${url}. Fallback in-memory sliding window rate limiter is active.`);
    });

    return redisClient;
  } catch (error) {
    console.warn(`[Redis] Failed to initialize Redis client: ${error.message}`);
    return null;
  }
}

export function isRedisAvailable() {
  return isConnected && redisClient && redisClient.status === 'ready';
}

export function getRedisClient() {
  return redisClient;
}

export async function disconnectRedis() {
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch (e) {
      redisClient.disconnect();
    }
    redisClient = null;
    isConnected = false;
  }
}

/**
 * Sliding Window Rate Limiter
 *
 * Algorithm:
 * 1. Remove all records older than (now - windowMs)
 * 2. Count requests currently in the window
 * 3. If count >= maxRequests, reject (HTTP 429)
 * 4. Otherwise add current timestamp and return allowed
 */
export async function checkSlidingWindow(key, windowMs = 60000, maxRequests = 60) {
  const now = Date.now();
  const windowStart = now - windowMs;

  if (isRedisAvailable()) {
    try {
      const member = `${now}:${Math.random().toString(36).substring(2, 9)}`;
      const pipeline = redisClient.pipeline();

      // 1. Remove timestamps outside the sliding window
      pipeline.zremrangebyscore(key, 0, windowStart);

      // 2. Count requests inside the window
      pipeline.zcard(key);

      const results = await pipeline.exec();
      const currentCount = results[1][1] || 0;

      if (currentCount >= maxRequests) {
        // Fetch oldest timestamp in the window to calculate Retry-After
        const oldestRecords = await redisClient.zrangebyscore(key, windowStart, '+inf', 'WITHSCORES', 'LIMIT', 0, 1);
        let retryAfterSeconds = Math.ceil(windowMs / 1000);
        if (oldestRecords && oldestRecords.length >= 2) {
          const oldestTime = parseInt(oldestRecords[1], 10);
          retryAfterSeconds = Math.max(1, Math.ceil((oldestTime + windowMs - now) / 1000));
        }

        return {
          allowed: false,
          currentCount,
          limit: maxRequests,
          remaining: 0,
          retryAfterSeconds,
          resetTime: new Date(now + retryAfterSeconds * 1000),
          backend: 'redis'
        };
      }

      // Add the new request within the window
      const addPipeline = redisClient.pipeline();
      addPipeline.zadd(key, now, member);
      addPipeline.pexpire(key, windowMs + 1000); // 1s buffer
      await addPipeline.exec();

      return {
        allowed: true,
        currentCount: currentCount + 1,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - (currentCount + 1)),
        retryAfterSeconds: 0,
        resetTime: new Date(now + windowMs),
        backend: 'redis'
      };
    } catch (err) {
      console.warn(`[Redis RateLimiter] Redis error: ${err.message}. Falling back to in-memory window.`);
      // Fall through to in-memory limiter below
    }
  }

  // --- Resilient In-Memory Sliding Window Fallback ---
  return checkMemorySlidingWindow(key, now, windowStart, windowMs, maxRequests);
}

function checkMemorySlidingWindow(key, now, windowStart, windowMs, maxRequests) {
  let timestamps = memoryWindows.get(key) || [];

  // 1. Filter out expired timestamps
  timestamps = timestamps.filter((t) => t > windowStart);

  if (timestamps.length >= maxRequests) {
    const oldest = timestamps[0] || windowStart;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    memoryWindows.set(key, timestamps);

    return {
      allowed: false,
      currentCount: timestamps.length,
      limit: maxRequests,
      remaining: 0,
      retryAfterSeconds,
      resetTime: new Date(now + retryAfterSeconds * 1000),
      backend: 'memory'
    };
  }

  // 2. Add current timestamp
  timestamps.push(now);
  memoryWindows.set(key, timestamps);

  // Periodically clean up old memory entries
  if (memoryWindows.size > 5000) {
    for (const [k, v] of memoryWindows.entries()) {
      if (v.length === 0 || v[v.length - 1] < windowStart) {
        memoryWindows.delete(k);
      }
    }
  }

  return {
    allowed: true,
    currentCount: timestamps.length,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - timestamps.length),
    retryAfterSeconds: 0,
    resetTime: new Date(now + windowMs),
    backend: 'memory'
  };
}

