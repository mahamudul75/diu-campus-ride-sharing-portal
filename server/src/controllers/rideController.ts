import type { Response } from 'express';
import type { AuthRequest } from '../middleware/auth.ts';
import { db, type IDatabaseConnection } from '../config/db.ts';
import {
  parseRideDateTime,
  formatDateToMySqlUtc,
  toUtcIsoString,
  resolveRideSearchDateBounds
} from '../utils/dateTime.ts';
import { isNonEmptyString, isPositiveIntId, isValidCoordinate, parsePaginationParams } from '../utils/validators.ts';
import { calculateHaversineDistanceKm, estimateDurationMinutes } from '../utils/distance.ts';
import {
  areUsersBlocked,
  getBlockedUserIds,
  getRideRequestCountsBatch,
  getUserExtendedFields,
  getUserExtendedFieldsBatch,
  getUserRatingSummaries
} from '../utils/dbHelpers.ts';
import { createNotification, invalidateReminderCacheForUser } from '../services/notificationService.ts';
import { syncPassengerRequestOnRideCancelled } from './passengerRequestController.ts';

async function notifyRidePassengers(
  rideId: number,
  statuses: Array<'pending' | 'accepted'>,
  type: string,
  title: string,
  message: string
): Promise<void> {
  try {
    const placeholders = statuses.map(() => '?').join(', ');
    const [reqRows] = await db.query(
      `SELECT DISTINCT passenger_id FROM ride_requests WHERE ride_id = ? AND status IN (${placeholders})`,
      [rideId, ...statuses]
    );
    if (Array.isArray(reqRows)) {
      for (const row of reqRows as any[]) {
        await createNotification({
          userId: Number(row.passenger_id),
          type,
          title,
          message,
          link: `/rides/${rideId}`
        });
      }
    }
  } catch (err: any) {
    console.error('notifyRidePassengers warning:', err?.message || err);
  }
}

export async function getRides(req: AuthRequest, res: Response): Promise<void> {
  try {
    const {
      pickup,
      destination,
      date,
      date_start,
      date_end,
      tz_offset,
      time_zone,
      max_fare,
      vehicle_type,
      min_seats
    } = req.query;

    let dateBounds = null;
    try {
      dateBounds = resolveRideSearchDateBounds({ date, date_start, date_end, tz_offset, time_zone });
    } catch {
      res.status(400).json({ success: false, message: 'Invalid date filter format.' });
      return;
    }

    let parsedMaxFare: number | null = null;
    if (max_fare !== undefined && String(max_fare).trim() !== '') {
      const nFare = Number(max_fare);
      if (!Number.isFinite(nFare) || nFare < 0) {
        res.status(400).json({ success: false, message: 'Invalid max_fare filter.' });
        return;
      }
      parsedMaxFare = nFare;
    }

    let parsedMinSeats: number | null = null;
    if (min_seats !== undefined && String(min_seats).trim() !== '') {
      const nSeats = Number(min_seats);
      if (!Number.isInteger(nSeats) || nSeats < 1 || nSeats > 8) {
        res.status(400).json({ success: false, message: 'Invalid min_seats filter (must be 1 to 8).' });
        return;
      }
      parsedMinSeats = nSeats;
    }

    if (vehicle_type !== undefined && String(vehicle_type).trim() !== '' && vehicle_type !== 'bike' && vehicle_type !== 'car') {
      res.status(400).json({ success: false, message: 'Invalid vehicle_type filter.' });
      return;
    }

    const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>, {
      defaultLimit: 50,
      maxLimit: 100
    });

    const blockedSet = req.user ? await getBlockedUserIds(req.user.id) : new Set<number>();

    let query = `
      SELECT r.id, r.driver_id, r.pickup_name, r.pickup_lat, r.pickup_lng,
             r.dest_name, r.dest_lat, r.dest_lng, r.departure_time, r.fare,
             r.seats_total, r.seats_available, r.vehicle_type, r.note, r.status, r.created_at,
             u.name AS driver_name, u.vehicle_model AS driver_vehicle_model,
             u.vehicle_plate AS driver_vehicle_plate
      FROM rides r
      JOIN users u ON r.driver_id = u.id
      WHERE r.status IN ('open', 'scheduled') AND r.seats_available > 0 AND r.departure_time > UTC_TIMESTAMP()
    `;
    const params: any[] = [];

    if (blockedSet.size > 0) {
      const blockedIds = Array.from(blockedSet);
      const blockedPlaceholders = blockedIds.map(() => '?').join(', ');
      query += ` AND r.driver_id NOT IN (${blockedPlaceholders})`;
      params.push(...blockedIds);
    }

    if (pickup && typeof pickup === 'string' && pickup.trim()) {
      query += ` AND r.pickup_name LIKE ?`;
      params.push(`%${pickup.trim().slice(0, 100)}%`);
    }

    if (destination && typeof destination === 'string' && destination.trim()) {
      query += ` AND r.dest_name LIKE ?`;
      params.push(`%${destination.trim().slice(0, 100)}%`);
    }

    if (dateBounds) {
      query += ` AND r.departure_time >= ? AND r.departure_time < ?`;
      params.push(dateBounds.startUtcSql, dateBounds.endUtcSql);
    }

    if (parsedMaxFare !== null) {
      query += ` AND r.fare <= ?`;
      params.push(parsedMaxFare);
    }

    if (parsedMinSeats !== null) {
      query += ` AND r.seats_available >= ?`;
      params.push(parsedMinSeats);
    }

    if (vehicle_type === 'bike' || vehicle_type === 'car') {
      query += ` AND r.vehicle_type = ?`;
      params.push(vehicle_type);
    }

    query += ` ORDER BY r.departure_time ASC LIMIT ? OFFSET ?`;
    params.push(limit + 1, offset);

    const [rows] = await db.query(query, params);
    const rawList = (rows as any[]) || [];
    const hasMore = rawList.length > limit;
    const ridesList = hasMore ? rawList.slice(0, limit) : rawList;

    const driverIds = ridesList.map((r) => Number(r.driver_id));
    const [ratingMap, extCache] = await Promise.all([
      getUserRatingSummaries(driverIds),
      getUserExtendedFieldsBatch(driverIds, { includeAvatar: true })
    ]);

    const normalizedRides = ridesList.map((r) => {
      const distKm = calculateHaversineDistanceKm(
        Number(r.pickup_lat),
        Number(r.pickup_lng),
        Number(r.dest_lat),
        Number(r.dest_lng)
      );
      const estMins = estimateDurationMinutes(distKm, r.vehicle_type === 'car' ? 'car' : 'bike');
      const rating = ratingMap.get(Number(r.driver_id)) || { avg_rating: null, review_count: 0 };
      const ext = extCache.get(Number(r.driver_id));
      return {
        ...r,
        driver_email: null, // Never expose email in public ride search results
        driver_vehicle_plate: null, // Mask plate in public search list
        departure_time: toUtcIsoString(r.departure_time),
        distance_km: distKm,
        estimated_minutes: estMins,
        driver_avg_rating: rating.avg_rating,
        driver_review_count: rating.review_count,
        driver_student_verified: ext?.student_verified ?? 0,
        driver_email_verified: ext?.email_verified ?? 0,
        driver_avatar_url: ext?.avatar_url ?? null
      };
    });

    res.status(200).json({
      success: true,
      count: normalizedRides.length,
      rides: normalizedRides,
      pagination: {
        limit,
        offset,
        has_more: hasMore
      }
    });
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('getRides error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch campus rides.' });
  }
}

export async function getRideById(req: AuthRequest, res: Response): Promise<void> {
  try {
    const rideId = isPositiveIntId(req.params.id);
    if (!rideId) {
      res.status(400).json({ success: false, message: 'Invalid ride ID.' });
      return;
    }

    const [rows] = await db.query(
      `SELECT r.id, r.driver_id, r.pickup_name, r.pickup_lat, r.pickup_lng,
              r.dest_name, r.dest_lat, r.dest_lng, r.departure_time, r.fare,
              r.seats_total, r.seats_available, r.vehicle_type, r.note, r.status, r.created_at,
              u.name AS driver_name, u.email AS driver_email, u.phone AS driver_phone,
              u.vehicle_model AS driver_vehicle_model, u.vehicle_plate AS driver_vehicle_plate
       FROM rides r
       JOIN users u ON r.driver_id = u.id
       WHERE r.id = ?`,
      [rideId]
    );

    const ride = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;
    if (!ride) {
      res.status(404).json({ success: false, message: 'Ride not found.' });
      return;
    }

    let userRequest: any = null;
    const isDriver = Boolean(req.user && req.user.id === ride.driver_id);
    const isAdmin = Boolean(req.user && req.user.role === 'admin');
    let isAccepted = false;
    let isBlockedPair = false;

    const driverId = Number(ride.driver_id);
    const [driverExt, ratingMap, blockAndReq] = await Promise.all([
      getUserExtendedFields(driverId, { includeAvatar: true }),
      getUserRatingSummaries([driverId]),
      req.user
        ? Promise.all([
            areUsersBlocked(req.user.id, driverId),
            db.query(
              'SELECT id, status, created_at, updated_at FROM ride_requests WHERE ride_id = ? AND passenger_id = ?',
              [rideId, req.user.id]
            )
          ])
        : Promise.resolve([false, [[]]] as const)
    ]);

    if (req.user) {
      isBlockedPair = Boolean(blockAndReq[0]);
      const reqRows = (blockAndReq[1] as any)[0];
      if (Array.isArray(reqRows) && reqRows.length > 0) {
        userRequest = reqRows[0];
        isAccepted = userRequest.status === 'accepted';
      }
    }

    const driverRating = ratingMap.get(driverId) || { avg_rating: null, review_count: 0 };

    const distKm = calculateHaversineDistanceKm(
      Number(ride.pickup_lat),
      Number(ride.pickup_lng),
      Number(ride.dest_lat),
      Number(ride.dest_lng)
    );
    const estMins = estimateDurationMinutes(distKm, ride.vehicle_type === 'car' ? 'car' : 'bike');

    const allowPhoneReveal = isDriver || (isAccepted && driverExt.show_phone_to_accepted !== 0);
    const allowEmailReveal = isDriver || isAdmin || (isAccepted && !isBlockedPair);

    const safeRide = {
      ...ride,
      departure_time: toUtcIsoString(ride.departure_time),
      driver_email: allowEmailReveal ? ride.driver_email : null,
      driver_phone: allowPhoneReveal ? ride.driver_phone : null,
      driver_vehicle_plate: isDriver || isAccepted ? ride.driver_vehicle_plate : null,
      distance_km: distKm,
      estimated_minutes: estMins,
      driver_avg_rating: driverRating.avg_rating,
      driver_review_count: driverRating.review_count,
      driver_student_verified: driverExt.student_verified,
      driver_email_verified: driverExt.email_verified,
      driver_avatar_url: driverExt.avatar_url,
      driver_show_phone_to_accepted: driverExt.show_phone_to_accepted
    };

    res.status(200).json({
      success: true,
      ride: safeRide,
      userRequest,
      isDriver,
      isBlockedPair
    });
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('getRideById error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch ride details.' });
  }
}

export async function createRide(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Not authenticated.' });
      return;
    }

    if (req.user.role !== 'student' || req.user.driver_status !== 'approved') {
      res.status(403).json({
        success: false,
        message: 'Access denied: Only approved DIU student drivers can view their posted rides.'
      });
      return;
    }

    if (req.user.role !== 'student' || req.user.driver_status !== 'approved') {
      res.status(403).json({
        success: false,
        message: 'Access denied: Only approved DIU student drivers can post rides.'
      });
      return;
    }

    const {
      pickup_name,
      pickup_lat,
      pickup_lng,
      dest_name,
      dest_lat,
      dest_lng,
      departure_time,
      fare,
      seats_total,
      vehicle_type,
      note,
      status
    } = req.body ?? {};

    if (
      !isNonEmptyString(pickup_name, 2, 255) ||
      !isNonEmptyString(dest_name, 2, 255) ||
      !departure_time ||
      fare === undefined ||
      seats_total === undefined ||
      !vehicle_type
    ) {
      res.status(400).json({
        success: false,
        message: 'All ride details (pickup, destination, departure time, fare, seats, vehicle) are required.'
      });
      return;
    }

    if (vehicle_type !== 'bike' && vehicle_type !== 'car') {
      res.status(400).json({ success: false, message: 'Vehicle type must be either "bike" or "car".' });
      return;
    }

    const initialStatus = status === 'scheduled' ? 'scheduled' : 'open';

    const seats = Number(seats_total);
    if (!Number.isInteger(seats) || seats < 1 || seats > 8) {
      res.status(400).json({ success: false, message: 'Available seats must be an integer between 1 and 8.' });
      return;
    }

    const numFare = Number(fare);
    if (!Number.isFinite(numFare) || numFare < 0 || numFare > 50000) {
      res.status(400).json({ success: false, message: 'Fare must be between 0 and 50,000 BDT.' });
      return;
    }

    const pickupCoords =
      pickup_lat === undefined && pickup_lng === undefined
        ? { lat: 23.8768, lng: 90.3202 }
        : isValidCoordinate(pickup_lat, pickup_lng);
    if (!pickupCoords) {
      res.status(400).json({ success: false, message: 'Invalid pickup coordinates.' });
      return;
    }

    const destCoords =
      dest_lat === undefined && dest_lng === undefined
        ? { lat: 23.7538, lng: 90.377 }
        : isValidCoordinate(dest_lat, dest_lng);
    if (!destCoords) {
      res.status(400).json({ success: false, message: 'Invalid destination coordinates.' });
      return;
    }

    if (note !== undefined && note !== null && (typeof note !== 'string' || note.trim().length > 1000)) {
      res.status(400).json({ success: false, message: 'Ride note must be text of at most 1000 characters.' });
      return;
    }

    const depDate = parseRideDateTime(departure_time);
    if (!depDate) {
      res.status(400).json({ success: false, message: 'Invalid departure time format.' });
      return;
    }

    if (depDate.getTime() < Date.now() - 5 * 60 * 1000) {
      res.status(400).json({ success: false, message: 'Departure time must be in the future.' });
      return;
    }

    const formattedDepartureTime = formatDateToMySqlUtc(depDate);

    const [result] = await db.query(
      `INSERT INTO rides 
        (driver_id, pickup_name, pickup_lat, pickup_lng, dest_name, dest_lat, dest_lng, departure_time, fare, seats_total, seats_available, vehicle_type, note, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id,
        pickup_name.trim(),
        pickupCoords.lat,
        pickupCoords.lng,
        dest_name.trim(),
        destCoords.lat,
        destCoords.lng,
        formattedDepartureTime,
        numFare,
        seats,
        seats,
        vehicle_type,
        typeof note === 'string' && note.trim() ? note.trim() : null,
        initialStatus
      ]
    );

    const newRideId = (result as any).insertId;
    invalidateReminderCacheForUser(req.user.id);

    res.status(201).json({
      success: true,
      message: 'Campus ride published successfully!',
      rideId: newRideId
    });
  } catch (error: any) {
    if (
      error?.code === 'WARN_DATA_TRUNCATED' ||
      error?.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD' ||
      error?.code === 'ER_DATA_TRUNCATED' ||
      error?.errno === 1265
    ) {
      res.status(503).json({
        success: false,
        message: 'Scheduled and in-progress ride statuses require Migration 002.'
      });
      return;
    }
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('createRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to create ride.' });
  }
}

export async function updateRide(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Not authenticated.' });
    return;
  }

  const rideId = isPositiveIntId(req.params.id);
  if (!rideId) {
    res.status(400).json({ success: false, message: 'Invalid ride ID.' });
    return;
  }

  let conn: IDatabaseConnection;
  try {
    conn = await db.getConnection();
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('updateRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to update ride.' });
    return;
  }

  let txActive = false;
  try {
    await conn.beginTransaction();
    txActive = true;

    const [rows] = await conn.query('SELECT * FROM rides WHERE id = ? FOR UPDATE', [rideId]);
    const ride = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;

    if (!ride) {
      await conn.rollback();
      txActive = false;
      res.status(404).json({ success: false, message: 'Ride not found.' });
      return;
    }

    if (req.user.role !== 'student' || ride.driver_id !== req.user.id) {
      await conn.rollback();
      txActive = false;
      res.status(403).json({ success: false, message: 'You can only edit rides you created.' });
      return;
    }

    if (ride.status === 'cancelled' || ride.status === 'completed' || ride.status === 'in_progress') {
      await conn.rollback();
      txActive = false;
      res.status(409).json({ success: false, message: `Cannot edit a ride that is ${ride.status}.` });
      return;
    }

    const {
      pickup_name,
      pickup_lat,
      pickup_lng,
      dest_name,
      dest_lat,
      dest_lng,
      departure_time,
      fare,
      seats_total,
      vehicle_type,
      note
    } = req.body ?? {};

    let nextPickupName = ride.pickup_name;
    if (pickup_name !== undefined) {
      if (!isNonEmptyString(pickup_name, 2, 255)) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Invalid pickup location name.' });
        return;
      }
      nextPickupName = pickup_name.trim();
    }

    let nextDestName = ride.dest_name;
    if (dest_name !== undefined) {
      if (!isNonEmptyString(dest_name, 2, 255)) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Invalid destination location name.' });
        return;
      }
      nextDestName = dest_name.trim();
    }

    let nextPickupLat = Number(ride.pickup_lat);
    let nextPickupLng = Number(ride.pickup_lng);
    if (pickup_lat !== undefined || pickup_lng !== undefined) {
      const coords = isValidCoordinate(
        pickup_lat !== undefined ? pickup_lat : nextPickupLat,
        pickup_lng !== undefined ? pickup_lng : nextPickupLng
      );
      if (!coords) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Invalid pickup coordinates.' });
        return;
      }
      nextPickupLat = coords.lat;
      nextPickupLng = coords.lng;
    }

    let nextDestLat = Number(ride.dest_lat);
    let nextDestLng = Number(ride.dest_lng);
    if (dest_lat !== undefined || dest_lng !== undefined) {
      const coords = isValidCoordinate(
        dest_lat !== undefined ? dest_lat : nextDestLat,
        dest_lng !== undefined ? dest_lng : nextDestLng
      );
      if (!coords) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Invalid destination coordinates.' });
        return;
      }
      nextDestLat = coords.lat;
      nextDestLng = coords.lng;
    }

    let nextFare = Number(ride.fare);
    if (fare !== undefined) {
      const parsedFare = Number(fare);
      if (!Number.isFinite(parsedFare) || parsedFare < 0 || parsedFare > 50000) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Fare must be between 0 and 50,000 BDT.' });
        return;
      }
      nextFare = parsedFare;
    }

    let nextVehicleType = ride.vehicle_type;
    if (vehicle_type !== undefined) {
      if (vehicle_type !== 'bike' && vehicle_type !== 'car') {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Vehicle type must be either "bike" or "car".' });
        return;
      }
      nextVehicleType = vehicle_type;
    }

    const bookedSeats = Math.max(0, Number(ride.seats_total) - Number(ride.seats_available));
    let nextSeatsTotal = Number(ride.seats_total);
    if (seats_total !== undefined) {
      const parsedSeats = Number(seats_total);
      if (!Number.isInteger(parsedSeats) || parsedSeats < 1 || parsedSeats > 8) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Total seats must be an integer between 1 and 8.' });
        return;
      }
      if (parsedSeats < bookedSeats) {
        await conn.rollback();
        txActive = false;
        res.status(409).json({
          success: false,
          message: `Cannot reduce total seats below ${bookedSeats} already booked seat(s).`
        });
        return;
      }
      nextSeatsTotal = parsedSeats;
    }
    const nextSeatsAvailable = nextSeatsTotal - bookedSeats;
    const nextStatus = nextSeatsAvailable === 0 ? 'full' : ride.status === 'scheduled' ? 'scheduled' : 'open';

    let nextNote = ride.note;
    if (note !== undefined) {
      if (note !== null && (typeof note !== 'string' || note.trim().length > 1000)) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Ride note must be text of at most 1000 characters.' });
        return;
      }
      nextNote = typeof note === 'string' && note.trim() ? note.trim() : null;
    }

    let formattedDepartureTime: string;
    if (departure_time !== undefined && departure_time !== null && String(departure_time).trim() !== '') {
      const parsedDep = parseRideDateTime(departure_time);
      if (!parsedDep) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Invalid departure time format.' });
        return;
      }
      if (parsedDep.getTime() < Date.now() - 5 * 60 * 1000) {
        await conn.rollback();
        txActive = false;
        res.status(400).json({ success: false, message: 'Departure time must be in the future.' });
        return;
      }
      formattedDepartureTime = formatDateToMySqlUtc(parsedDep);
    } else {
      const existingDep = parseRideDateTime(ride.departure_time);
      formattedDepartureTime = existingDep ? formatDateToMySqlUtc(existingDep) : ride.departure_time;
    }

    await conn.query(
      `UPDATE rides 
       SET pickup_name = ?, pickup_lat = ?, pickup_lng = ?, dest_name = ?, dest_lat = ?, dest_lng = ?,
           departure_time = ?, fare = ?, seats_total = ?, seats_available = ?, status = ?, vehicle_type = ?, note = ?
       WHERE id = ?`,
      [
        nextPickupName,
        nextPickupLat,
        nextPickupLng,
        nextDestName,
        nextDestLat,
        nextDestLng,
        formattedDepartureTime,
        nextFare,
        nextSeatsTotal,
        nextSeatsAvailable,
        nextStatus,
        nextVehicleType,
        nextNote,
        rideId
      ]
    );

    await conn.commit();
    txActive = false;
    invalidateReminderCacheForUser();

    res.status(200).json({
      success: true,
      message: 'Ride details updated successfully.'
    });
  } catch (error: any) {
    if (txActive) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        console.error('updateRide rollback error:', rollbackErr);
      }
    }
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('updateRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to update ride.' });
  } finally {
    conn.release();
  }
}

export async function updateRideStatus(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Not authenticated.' });
    return;
  }

  const rideId = isPositiveIntId(req.params.id);
  if (!rideId) {
    res.status(400).json({ success: false, message: 'Invalid ride ID.' });
    return;
  }

  const targetStatus = req.body?.status;
  const allowedTargets = ['scheduled', 'open', 'in_progress', 'completed', 'cancelled'];
  if (!allowedTargets.includes(targetStatus)) {
    res.status(400).json({ success: false, message: 'Invalid target ride status.' });
    return;
  }

  let conn: IDatabaseConnection;
  try {
    conn = await db.getConnection();
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('updateRideStatus error:', error);
    res.status(500).json({ success: false, message: 'Failed to update ride status.' });
    return;
  }

  let txActive = false;
  try {
    await conn.beginTransaction();
    txActive = true;

    const [rows] = await conn.query('SELECT * FROM rides WHERE id = ? FOR UPDATE', [rideId]);
    const ride = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;

    if (!ride) {
      await conn.rollback();
      txActive = false;
      res.status(404).json({ success: false, message: 'Ride not found.' });
      return;
    }

    if (req.user.role !== 'student' || ride.driver_id !== req.user.id) {
      await conn.rollback();
      txActive = false;
      res.status(403).json({ success: false, message: 'Only the driver can change ride status.' });
      return;
    }

    const currentStatus = ride.status as string;
    if (currentStatus === 'completed' || currentStatus === 'cancelled') {
      await conn.rollback();
      txActive = false;
      res.status(409).json({ success: false, message: `Ride is already ${currentStatus}.` });
      return;
    }

    const validTransitions: Record<string, string[]> = {
      scheduled: ['open', 'in_progress', 'cancelled'],
      open: ['scheduled', 'in_progress', 'completed', 'cancelled'],
      full: ['in_progress', 'completed', 'cancelled'],
      in_progress: ['completed', 'cancelled']
    };

    if (!validTransitions[currentStatus]?.includes(targetStatus)) {
      await conn.rollback();
      txActive = false;
      res.status(409).json({
        success: false,
        message: `Cannot transition ride from ${currentStatus} to ${targetStatus}.`
      });
      return;
    }

    const effectiveTarget =
      targetStatus === 'open' && Number(ride.seats_available) === 0 ? 'full' : targetStatus;

    await conn.query('UPDATE rides SET status = ? WHERE id = ?', [effectiveTarget, rideId]);

    let cancelledPassengerIds: number[] = [];
    if (effectiveTarget === 'cancelled') {
      const [affectedRows] = await conn.query(
        'SELECT DISTINCT passenger_id FROM ride_requests WHERE ride_id = ? AND status IN (?, ?)',
        [rideId, 'pending', 'accepted']
      );
      if (Array.isArray(affectedRows)) {
        cancelledPassengerIds = (affectedRows as any[]).map((row) => Number(row.passenger_id)).filter(Boolean);
      }
      await conn.query(
        "UPDATE ride_requests SET status = 'cancelled', updated_at = NOW() WHERE ride_id = ? AND status IN ('pending', 'accepted')",
        [rideId]
      );
      await syncPassengerRequestOnRideCancelled(conn, rideId);
    }

    await conn.commit();
    txActive = false;
    invalidateReminderCacheForUser();

    if (effectiveTarget === 'in_progress') {
      await notifyRidePassengers(
        rideId,
        ['accepted'],
        'ride_started',
        'Ride Trip Started',
        `Your ride from ${ride.pickup_name} to ${ride.dest_name} is now in progress.`
      );
    } else if (effectiveTarget === 'completed') {
      await notifyRidePassengers(
        rideId,
        ['accepted'],
        'ride_completed',
        'Ride Completed — Rate Your Trip',
        `Your ride from ${ride.pickup_name} to ${ride.dest_name} is complete. Share a rating for your driver.`
      );
    } else if (effectiveTarget === 'cancelled') {
      for (const passengerId of cancelledPassengerIds) {
        await createNotification({
          userId: passengerId,
          type: 'ride_cancelled',
          title: 'Ride Cancelled by Driver',
          message: `The ride from ${ride.pickup_name} to ${ride.dest_name} has been cancelled.`,
          link: `/rides/${rideId}`
        });
      }
    }

    res.status(200).json({
      success: true,
      status: effectiveTarget,
      message: `Ride status updated to ${effectiveTarget.replace('_', ' ')}.`
    });
  } catch (error: any) {
    if (txActive) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        console.error('updateRideStatus rollback error:', rollbackErr);
      }
    }
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    if (
      error?.code === 'WARN_DATA_TRUNCATED' ||
      error?.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD' ||
      error?.code === 'ER_DATA_TRUNCATED' ||
      error?.errno === 1265
    ) {
      res.status(503).json({
        success: false,
        message: 'Scheduled and in-progress ride statuses require Migration 002.'
      });
      return;
    }
    console.error('updateRideStatus error:', error);
    res.status(500).json({ success: false, message: 'Failed to update ride status.' });
  } finally {
    conn.release();
  }
}

export async function cancelRide(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Not authenticated.' });
    return;
  }

  const rideId = isPositiveIntId(req.params.id);
  if (!rideId) {
    res.status(400).json({ success: false, message: 'Invalid ride ID.' });
    return;
  }

  let conn: IDatabaseConnection;
  try {
    conn = await db.getConnection();
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('cancelRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel ride.' });
    return;
  }

  let txActive = false;
  try {
    await conn.beginTransaction();
    txActive = true;

    const [rows] = await conn.query('SELECT * FROM rides WHERE id = ? FOR UPDATE', [rideId]);
    const ride = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;

    if (!ride) {
      await conn.rollback();
      txActive = false;
      res.status(404).json({ success: false, message: 'Ride not found.' });
      return;
    }

    if (req.user.role !== 'student' || ride.driver_id !== req.user.id) {
      await conn.rollback();
      txActive = false;
      res.status(403).json({ success: false, message: 'You can only cancel your own rides.' });
      return;
    }

    if (ride.status === 'cancelled') {
      await conn.rollback();
      txActive = false;
      res.status(409).json({ success: false, message: 'Ride is already cancelled.' });
      return;
    }

    if (ride.status === 'completed') {
      await conn.rollback();
      txActive = false;
      res.status(409).json({ success: false, message: 'Cannot cancel a completed ride.' });
      return;
    }

    const [affectedReqs] = await conn.query(
      "SELECT DISTINCT passenger_id FROM ride_requests WHERE ride_id = ? AND status IN ('pending', 'accepted')",
      [rideId]
    );

    await conn.query("UPDATE rides SET status = 'cancelled' WHERE id = ?", [rideId]);

    await conn.query(
      "UPDATE ride_requests SET status = 'cancelled', updated_at = NOW() WHERE ride_id = ? AND status IN ('pending', 'accepted')",
      [rideId]
    );
    await syncPassengerRequestOnRideCancelled(conn, rideId);

    await conn.commit();
    txActive = false;
    invalidateReminderCacheForUser();

    if (Array.isArray(affectedReqs)) {
      for (const row of affectedReqs as any[]) {
        await createNotification({
          userId: Number(row.passenger_id),
          type: 'ride_cancelled',
          title: 'Ride Cancelled',
          message: `The ride from ${ride.pickup_name} to ${ride.dest_name} was cancelled.`,
          link: `/rides/${rideId}`
        });
      }
    }

    res.status(200).json({
      success: true,
      message: 'Ride cancelled successfully. Associated booking requests have been cancelled.'
    });
  } catch (error: any) {
    if (txActive) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        console.error('cancelRide rollback error:', rollbackErr);
      }
    }
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('cancelRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel ride.' });
  } finally {
    conn.release();
  }
}

export async function completeRide(req: AuthRequest, res: Response): Promise<void> {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Not authenticated.' });
    return;
  }

  const rideId = isPositiveIntId(req.params.id);
  if (!rideId) {
    res.status(400).json({ success: false, message: 'Invalid ride ID.' });
    return;
  }

  let conn: IDatabaseConnection;
  try {
    conn = await db.getConnection();
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('completeRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete ride.' });
    return;
  }

  let txActive = false;
  try {
    await conn.beginTransaction();
    txActive = true;

    const [rows] = await conn.query('SELECT * FROM rides WHERE id = ? FOR UPDATE', [rideId]);
    const ride = Array.isArray(rows) && rows.length > 0 ? (rows[0] as any) : null;

    if (!ride) {
      await conn.rollback();
      txActive = false;
      res.status(404).json({ success: false, message: 'Ride not found.' });
      return;
    }

    if (req.user.role !== 'student' || ride.driver_id !== req.user.id) {
      await conn.rollback();
      txActive = false;
      res.status(403).json({ success: false, message: 'You can only mark your own rides as completed.' });
      return;
    }

    if (ride.status === 'cancelled' || ride.status === 'completed') {
      await conn.rollback();
      txActive = false;
      res.status(409).json({ success: false, message: `Ride is already ${ride.status}.` });
      return;
    }

    await conn.query("UPDATE rides SET status = 'completed' WHERE id = ?", [rideId]);
    await conn.commit();
    txActive = false;
    invalidateReminderCacheForUser();

    await notifyRidePassengers(
      rideId,
      ['accepted'],
      'ride_completed',
      'Ride Completed — Rate Your Trip',
      `Your ride from ${ride.pickup_name} to ${ride.dest_name} is complete. You can now rate your driver.`
    );

    res.status(200).json({
      success: true,
      message: 'Ride marked as completed. Thank you for driving fellow DIU students!'
    });
  } catch (error: any) {
    if (txActive) {
      try {
        await conn.rollback();
      } catch (rollbackErr) {
        console.error('completeRide rollback error:', rollbackErr);
      }
    }
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('completeRide error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete ride.' });
  } finally {
    conn.release();
  }
}

export async function getMyRides(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (!req.user) {
      res.status(401).json({ success: false, message: 'Not authenticated.' });
      return;
    }

    const { limit, offset } = parsePaginationParams(req.query as Record<string, unknown>, {
      defaultLimit: 50,
      maxLimit: 100
    });

    const [rows] = await db.query(
      `SELECT r.*
       FROM rides r
       WHERE r.driver_id = ?
       ORDER BY r.departure_time DESC
       LIMIT ? OFFSET ?`,
      [req.user.id, limit + 1, offset]
    );

    const rawList = (rows as any[]) || [];
    const hasMore = rawList.length > limit;
    const pagedRides = hasMore ? rawList.slice(0, limit) : rawList;
    const rideIds = pagedRides.map((r) => Number(r.id));
    const countsMap = await getRideRequestCountsBatch(rideIds);

    const normalizedRides = pagedRides.map((r) => {
      const counts = countsMap.get(Number(r.id)) || {
        pending_requests_count: 0,
        accepted_requests_count: 0
      };
      return {
        ...r,
        pending_requests_count: counts.pending_requests_count,
        accepted_requests_count: counts.accepted_requests_count,
        departure_time: toUtcIsoString(r.departure_time),
        distance_km: calculateHaversineDistanceKm(
          Number(r.pickup_lat),
          Number(r.pickup_lng),
          Number(r.dest_lat),
          Number(r.dest_lng)
        )
      };
    });

    res.status(200).json({
      success: true,
      rides: normalizedRides,
      pagination: {
        limit,
        offset,
        has_more: hasMore
      }
    });
  } catch (error: any) {
    if (error?.isDatabaseUnavailable || error?.status === 503) {
      res.status(503).json({
        success: false,
        message: error.message || 'Database service is temporarily unavailable. Please try again shortly.'
      });
      return;
    }
    console.error('getMyRides error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch your rides.' });
  }
}
