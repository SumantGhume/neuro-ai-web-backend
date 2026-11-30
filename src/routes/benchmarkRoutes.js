import { Router } from 'express';
import { authenticateUser, requireSuperAdmin } from '../middleware/auth.js';
import { publicRateLimiter } from '../middleware/rateLimiter.js';
import {
  listSuites,
  createSuite,
  getSuite,
  updateSuite,
  deleteSuite,
  duplicateSuite,
  importSuiteCases,
  exportSuite,
  listTestCases,
  createTestCase,
  getTestCase,
  updateTestCase,
  deleteTestCase,
  listRuns,
  createAndStartRun,
  getRunDetails,
  getRunProgress,
  pauseRun,
  resumeRun,
  cancelRun,
  retryFailedInRun,
  repeatRun,
  deleteRun,
  getRunResults,
  exportRun,
  getBenchmarkOverview,
  getLeaderboard,
  compareModels,
  getModelEvaluationDetails,
  overrideExecutionReview,
  listScoringProfiles,
  createScoringProfile,
  updateScoringProfile
} from '../controllers/benchmarkController.js';

const router = Router();

// Strictly protect all benchmark APIs: Super Admin / Platform Admin only
router.use(authenticateUser);
router.use(requireSuperAdmin);

// Overview, Leaderboard & Comparison
router.get('/overview', getBenchmarkOverview);
router.get('/leaderboard', getLeaderboard);
router.post('/compare', compareModels);

// Suites Management
router.get('/suites', listSuites);
router.post('/suites', createSuite);
router.get('/suites/:id', getSuite);
router.patch('/suites/:id', updateSuite);
router.delete('/suites/:id', deleteSuite);
router.post('/suites/:id/duplicate', duplicateSuite);
router.post('/suites/:id/import', importSuiteCases);
router.get('/suites/:id/export', exportSuite);

// Test Cases Management
router.get('/test-cases', listTestCases);
router.post('/test-cases', createTestCase);
router.get('/test-cases/:id', getTestCase);
router.patch('/test-cases/:id', updateTestCase);
router.delete('/test-cases/:id', deleteTestCase);

// Benchmark Runs & Execution Control (rate-limit run creation to prevent abuse)
router.get('/runs', listRuns);
router.post('/runs', publicRateLimiter(20, 60000), createAndStartRun);
router.get('/runs/:id', getRunDetails);
router.delete('/runs/:id', deleteRun);
router.get('/runs/:id/progress', getRunProgress);
router.post('/runs/:id/pause', pauseRun);
router.post('/runs/:id/resume', resumeRun);
router.post('/runs/:id/cancel', cancelRun);
router.post('/runs/:id/retry', retryFailedInRun);
router.post('/runs/:id/repeat', publicRateLimiter(20, 60000), repeatRun);
router.get('/runs/:id/results', getRunResults);
router.get('/runs/:id/export', exportRun);

// Model Evaluation Drill-Down & Manual Review Override
router.get('/models/:modelId', getModelEvaluationDetails);
router.get('/models/:modelId/history', getModelEvaluationDetails);
router.get('/models/:modelId/results', getModelEvaluationDetails);
router.patch('/executions/:executionId/review', overrideExecutionReview);

// Scoring Profiles
router.get('/scoring-profiles', listScoringProfiles);
router.post('/scoring-profiles', createScoringProfile);
router.patch('/scoring-profiles/:id', updateScoringProfile);

export default router;
