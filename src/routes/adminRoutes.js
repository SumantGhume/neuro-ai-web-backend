import { Router } from 'express';
import { authenticateUser, requireSuperAdmin } from '../middleware/auth.js';
import {
  getAdminOverview,
  listClients,
  createClient,
  updateClient,
  addClientCredits,
  addClientApiKey,
  getModelPricing,
  updateModelPricing,
  getPlatformSettings,
  updatePlatformSettings,
  getCreditTransactions
} from '../controllers/adminController.js';

const router = Router();

// Protect all admin routes: must be authenticated AND have superadmin/admin role
router.use(authenticateUser);
router.use(requireSuperAdmin);

// Dashboard overview
router.get('/overview', getAdminOverview);

// Standard Client / User endpoints
router.get('/clients', listClients);
router.post('/clients', createClient);
router.patch('/clients/:id', updateClient);
router.post('/clients/:id/add-credits', addClientCredits);
router.post('/clients/:id/keys', addClientApiKey);

// Backward-compatible Tenant endpoints
router.get('/tenants', listClients);
router.post('/tenants', createClient);
router.patch('/tenants/:id', updateClient);
router.post('/tenants/:id/add-credits', addClientCredits);
router.post('/tenants/:id/keys', addClientApiKey);

// AI Model token pricing & availability
router.get('/models', getModelPricing);
router.put('/models', updateModelPricing);

// Platform customizable configuration
router.get('/settings', getPlatformSettings);
router.put('/settings', updatePlatformSettings);

// Ledger of manual payments & credit additions
router.get('/transactions', getCreditTransactions);

export default router;
