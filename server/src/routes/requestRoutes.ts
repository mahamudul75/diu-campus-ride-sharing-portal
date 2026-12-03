import express from 'express';
import {
  acceptRequest,
  rejectRequest,
  cancelRequest,
  getMyRequests,
  getIncomingRequests
} from '../controllers/requestController.ts';
import { authenticateToken, requireStudent, requireApprovedDriver } from '../middleware/auth.ts';

const router = express.Router();

router.get('/mine', authenticateToken, requireStudent, getMyRequests);
router.get('/incoming', authenticateToken, requireApprovedDriver, getIncomingRequests);
router.patch('/:id/accept', authenticateToken, requireApprovedDriver, acceptRequest);
router.patch('/:id/reject', authenticateToken, requireApprovedDriver, rejectRequest);
router.patch('/:id/cancel', authenticateToken, requireStudent, cancelRequest);

export default router;
