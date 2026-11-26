import { Router } from 'express';
import { register, login, getMe, updateProfile } from '../controllers/authController.js';
import { authenticateUser } from '../middleware/auth.js';
import { publicRateLimiter } from '../middleware/rateLimiter.js';

const router = Router();

// Apply IP rate limiting to prevent brute-force attacks on auth
router.post('/register', publicRateLimiter(20, 60000), register);
router.post('/login', publicRateLimiter(30, 60000), login);

// Authenticated user routes
router.get('/me', authenticateUser, getMe);
router.put('/profile', authenticateUser, updateProfile);

export default router;

