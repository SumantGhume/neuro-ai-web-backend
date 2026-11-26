import { Router } from 'express';
import { validateApiKey } from '../middleware/apiKeyAuth.js';
import { gatewayRateLimiter } from '../middleware/rateLimiter.js';
import { checkQuota } from '../middleware/quotaCheck.js';
import { requireScope } from '../middleware/scopeCheck.js';
import {
  chatCompletions,
  backgroundRemove,
  faceDetect,
  transcribeAudio,
  ocrExtract,
  nlpEmbed
} from '../controllers/gatewayController.js';

const router = Router();

// Gateway Health check (public, no auth required)
router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    gateway: 'NeuroAI Gateway',
    version: '1.0.0',
    timestamp: new Date().toISOString()
  });
});

/**
 * Strict Security & Telemetry Pipeline for Gateway Inference:
 * 1. validateApiKey     - Validates key hash, active status, expiration date, client active status
 * 2. gatewayRateLimiter - Enforces sliding window RPM limits (Redis / in-memory fallback)
 * 3. requireScope       - Enforces principle of least privilege (only authorized services)
 * 4. checkQuota         - Verifies available credit quota before executing compute
 */
router.use(validateApiKey);
router.use(gatewayRateLimiter);

// 1. LLM Chat Completions (OpenAI compatible format)
router.post('/chat/completions', requireScope('llm'), checkQuota('llmToken'), chatCompletions);

// 2. Vision Endpoints
router.post('/vision/background-remove', requireScope('vision'), checkQuota('bgRemoval'), backgroundRemove);
router.post('/vision/face/detect', requireScope('vision'), checkQuota('faceDetection'), faceDetect);

// 3. Audio Endpoints
router.post('/audio/transcribe', requireScope('audio'), checkQuota('audioSecond'), transcribeAudio);

// 4. OCR / Document Extraction Endpoints
router.post('/ocr/extract', requireScope('ocr'), checkQuota('ocrPage'), ocrExtract);

// 5. NLP / Embeddings Endpoints
router.post('/nlp/embed', requireScope('nlp'), checkQuota('embedding'), nlpEmbed);

export default router;
