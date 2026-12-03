import express from 'express';
import {
  getRides,
  getRideById,
  createRide,
  updateRide,
  updateRideStatus,
  cancelRide,
  completeRide,
  getMyRides
} from '../controllers/rideController.ts';
import {
  createRideRequest,
  getRideRequests
} from '../controllers/requestController.ts';
import {
  authenticateToken,
  requireStudent,
  requireApprovedDriver,
  optionalAuthenticateToken
} from '../middleware/auth.ts';
import { sensitiveWriteLimiter } from '../middleware/rateLimiter.ts';

const router = express.Router();

// Publicly browseable or authenticated browse (optionalAuthenticateToken applies user block-filtering when signed in)
router.get('/', optionalAuthenticateToken, getRides);
router.get('/mine', authenticateToken, requireApprovedDriver, getMyRides);
router.get('/:id', optionalAuthenticateToken, getRideById);

// Driver ride operations
router.post('/', authenticateToken, requireApprovedDriver, sensitiveWriteLimiter, createRide);
router.put('/:id', authenticateToken, requireApprovedDriver, updateRide);
router.patch('/:id/status', authenticateToken, requireApprovedDriver, updateRideStatus);
router.patch('/:id/cancel', authenticateToken, requireApprovedDriver, cancelRide);
router.patch('/:id/complete', authenticateToken, requireApprovedDriver, completeRide);

// Ride booking requests
router.post('/:id/requests', authenticateToken, requireStudent, sensitiveWriteLimiter, createRideRequest);
router.get('/:id/requests', authenticateToken, getRideRequests);

export default router;
