export const DEFAULT_PLANS = [
  {
    name: 'free',
    displayName: 'Free Developer',
    priceMonthly: 0,
    monthlyCredits: 10000,
    rateLimitPerMinute: 10,
    features: [
      '10,000 credits / month',
      '10 requests / minute rate limit',
      'Access to core open-source models',
      'Community support',
      'Standard latency'
    ],
    isActive: true
  },
  {
    name: 'starter',
    displayName: 'Starter',
    priceMonthly: 29,
    monthlyCredits: 100000,
    rateLimitPerMinute: 60,
    features: [
      '100,000 credits / month',
      '60 requests / minute rate limit',
      'Access to all open-source models',
      'Email support (24h SLA)',
      'Multiple API keys'
    ],
    isActive: true
  },
  {
    name: 'growth',
    displayName: 'Growth',
    priceMonthly: 99,
    monthlyCredits: 500000,
    rateLimitPerMinute: 200,
    features: [
      '500,000 credits / month',
      '200 requests / minute rate limit',
      'Priority queue & higher throughput',
      'Priority support',
      'Custom rate limits'
    ],
    isActive: true
  },
  {
    name: 'enterprise',
    displayName: 'Enterprise',
    priceMonthly: 499,
    monthlyCredits: 5000000,
    rateLimitPerMinute: 1000,
    features: [
      '5,000,000+ credits / month',
      '1,000 requests / minute rate limit',
      'Dedicated GPU instances',
      '99.9% uptime SLA',
      'Dedicated account manager'
    ],
    isActive: true
  }
];

export const CREDIT_COSTS = {
  // Service credit usage rules per AI Architecture spec
  // 1 token = 1 credit, 1 image bg removal = 50 credits, 1 sec audio = 10 credits, etc.
  llmToken: 1,
  bgRemoval: 50,
  faceDetection: 5,
  ocrPage: 20,
  audioSecond: 10,
  embedding: 2,
  defaultCall: 10
};

export const API_KEY_PREFIX = {
  live: 'neuro_live_',
  test: 'neuro_test_'
};

