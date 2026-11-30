import { Router } from 'express';
import { authenticateUser, requireSuperAdmin } from '../middleware/auth.js';
import {
  listProviders,
  listAvailableModels,
  createProvider,
  updateProvider,
  deleteProvider,
  probeProvider
} from '../controllers/providerController.js';

const router = Router();

router.use(authenticateUser);
router.use(requireSuperAdmin);

router.get('/', listProviders);
router.get('/models', listAvailableModels);
router.post('/', createProvider);
router.patch('/:id', updateProvider);
router.delete('/:id', deleteProvider);
router.post('/:id/discover', probeProvider);

export default router;
