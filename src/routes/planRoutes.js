import { Router } from 'express';
import { listPlans, upgradePlan } from '../controllers/planController.js';
import { authenticateUser } from '../middleware/auth.js';

const router = Router();

router.get('/', listPlans);
router.post('/upgrade', authenticateUser, upgradePlan);

export default router;
