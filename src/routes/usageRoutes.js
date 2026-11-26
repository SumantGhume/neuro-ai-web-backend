import { Router } from 'express';
import { getSummary, getTimeSeries, getLogs } from '../controllers/usageController.js';
import { authenticateUser } from '../middleware/auth.js';

const router = Router();

router.use(authenticateUser);

router.get('/summary', getSummary);
router.get('/time-series', getTimeSeries);
router.get('/logs', getLogs);

export default router;

