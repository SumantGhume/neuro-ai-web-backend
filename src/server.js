import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import dotenv from 'dotenv';

import { connectDB, isDbConnected } from './config/db.js';
import { initRedis, isRedisAvailable } from './config/redis.js';

import authRoutes from './routes/authRoutes.js';
import keyRoutes from './routes/keyRoutes.js';
import usageRoutes from './routes/usageRoutes.js';
import planRoutes from './routes/planRoutes.js';
import gatewayRoutes from './routes/gatewayRoutes.js';
import adminRoutes from './routes/adminRoutes.js';
import providerRoutes from './routes/providerRoutes.js';
import benchmarkRoutes from './routes/benchmarkRoutes.js';

import { notFoundHandler, globalErrorHandler } from './middleware/errorHandler.js';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

// Trust first proxy hop behind reverse proxy / load balancer (e.g. Nginx, Cloudflare)
app.set('trust proxy', 1);

// Security HTTP headers
app.use(helmet());

// Dynamic CORS configuration (complies with W3C credentialed requests)
const configuredOrigins = process.env.CORS_ORIGIN && process.env.CORS_ORIGIN !== '*'
  ? process.env.CORS_ORIGIN.split(',').map((o) => o.trim())
  : null;

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, server-to-server)
      if (!origin) return callback(null, true);
      // If wildcard is configured, reflect requesting origin so credentials mode works
      if (!configuredOrigins) return callback(null, origin);
      if (configuredOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('CORS policy: Origin not allowed'));
    },
    credentials: true,
    exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']
  })
);

app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

// Body parser limits (10MB handles base64 image uploads while mitigating memory DoS)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Health Check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'NeuroAI MERN Gateway',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: {
      mongodb: isDbConnected() ? 'connected' : 'disconnected',
      redis: isRedisAvailable() ? 'connected' : 'in-memory-fallback'
    }
  });
});

// Management API Routes
app.use('/api/auth', authRoutes);
app.use('/api/keys', keyRoutes);
app.use('/api/usage', usageRoutes);
app.use('/api/plans', planRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/providers', providerRoutes);
app.use('/api/benchmarks', benchmarkRoutes);

// High-Throughput AI Gateway Router
app.use('/v1', gatewayRoutes);

// Error Handling
app.use(notFoundHandler);
app.use(globalErrorHandler);

// Start server function
export async function startServer() {
  await connectDB();
  initRedis();

  const server = app.listen(PORT, () => {
    console.log(`
======================================================
  🧠 NeuroAI Gateway Server Running
  🚀 Listening on: http://localhost:${PORT}
  📡 Environment:  ${process.env.NODE_ENV || 'development'}
  🔒 Auth API:     http://localhost:${PORT}/api/auth
  🔑 Keys API:     http://localhost:${PORT}/api/keys
  📊 Usage API:    http://localhost:${PORT}/api/usage
  ⚡ AI Gateway:   http://localhost:${PORT}/v1/chat/completions
======================================================
    `);
  });

  // Prevent Node.js from resetting long-running local AI inference connections (ECONNRESET)
  server.requestTimeout = 180000;
  server.headersTimeout = 185000;

  return server;
}

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    console.error('Fatal Server Startup Error:', err);
  });
}

export default app;


/// Testing Note: The server is not started automatically when NODE_ENV is set to 'test'. This allows for controlled testing of the server without initiating the listening process, which is useful for integration tests and avoids port conflicts during automated testing.