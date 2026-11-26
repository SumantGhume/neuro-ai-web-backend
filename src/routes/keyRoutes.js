import { Router } from 'express';
import { createKey, listKeys, revokeKey, rotateKey, deleteKey } from '../controllers/keyController.js';
import { authenticateUser } from '../middleware/auth.js';

const router = Router();

// All key management routes require JWT authentication
router.use(authenticateUser);

router.get('/', listKeys);
router.post('/', createKey);
router.patch('/:id/revoke', revokeKey);
router.post('/:id/rotate', rotateKey);
router.delete('/:id', deleteKey);

export default router;

