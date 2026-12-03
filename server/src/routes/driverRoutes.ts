import express from 'express';
import { applyForDriver, getDriverApplicationHistory } from '../controllers/driverController.ts';
import { authenticateToken, requireStudent } from '../middleware/auth.ts';
import { sensitiveWriteLimiter } from '../middleware/rateLimiter.ts';

const router = express.Router();

router.post('/apply', authenticateToken, requireStudent, sensitiveWriteLimiter, applyForDriver);
router.get('/history', authenticateToken, requireStudent, getDriverApplicationHistory);

export default router;
