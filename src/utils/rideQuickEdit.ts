export interface QuickEditRideInput {
  departureIso: string;
  seatsTotal: number;
  vehicleType: 'bike' | 'car';
  fare: number;
  note?: string | null;
}

export interface QuickEditRidePayload {
  departure_time: string;
  seats_total: number;
  vehicle_type: 'bike' | 'car';
  fare: number;
  note: string | null;
}

/**
 * Builds the PUT /api/rides/:id payload for quick-editing a ride.
 * Intentionally excludes pickup/destination names and coordinates so
 * map markers, OSRM routes, and distance calculations remain synchronized.
 */
export function buildQuickEditRidePayload(input: QuickEditRideInput): QuickEditRidePayload {
  return {
    departure_time: input.departureIso,
    seats_total: input.seatsTotal,
    vehicle_type: input.vehicleType,
    fare: input.fare,
    note: typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null
  };
}
