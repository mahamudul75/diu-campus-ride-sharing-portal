export interface RideSearchFilters {
  pickup: string;
  destination: string;
  date: string;
  maxFare: string;
  minSeats: string;
  vehicleType: string;
}

export const EMPTY_RIDE_SEARCH_FILTERS: RideSearchFilters = {
  pickup: '',
  destination: '',
  date: '',
  maxFare: '',
  minSeats: '',
  vehicleType: ''
};

export function parseRideSearchParams(searchParams: URLSearchParams): RideSearchFilters {
  return {
    pickup: searchParams.get('pickup') || '',
    destination: searchParams.get('destination') || '',
    date: searchParams.get('date') || '',
    maxFare: searchParams.get('max_fare') || '',
    minSeats: searchParams.get('min_seats') || '',
    vehicleType: searchParams.get('vehicle_type') || ''
  };
}

export function buildRideSearchUrlParams(filters: RideSearchFilters): URLSearchParams {
  const newParams = new URLSearchParams();
  const pickup = filters.pickup.trim();
  const destination = filters.destination.trim();

  if (pickup) newParams.set('pickup', pickup);
  if (destination) newParams.set('destination', destination);
  if (filters.date) newParams.set('date', filters.date);
  if (filters.maxFare !== '') newParams.set('max_fare', filters.maxFare);
  if (filters.minSeats !== '') newParams.set('min_seats', filters.minSeats);
  if (filters.vehicleType) newParams.set('vehicle_type', filters.vehicleType);

  return newParams;
}

export function buildRideSearchApiParams(
  filters: RideSearchFilters,
  options: { limit?: number; offset?: number } = {}
): Record<string, any> {
  const params: Record<string, any> = {
    limit: options.limit ?? 50,
    offset: options.offset ?? 0
  };

  if (filters.pickup.trim()) params.pickup = filters.pickup.trim();
  if (filters.destination.trim()) params.destination = filters.destination.trim();

  if (filters.date) {
    params.date = filters.date;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(filters.date);

    if (match) {
      const y = Number(match[1]);
      const m = Number(match[2]);
      const d = Number(match[3]);

      params.date_start = new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
      params.date_end = new Date(y, m - 1, d + 1, 0, 0, 0, 0).toISOString();
    }
  }

  if (filters.maxFare !== '') params.max_fare = filters.maxFare;
  if (filters.minSeats !== '') params.min_seats = filters.minSeats;
  if (filters.vehicleType) params.vehicle_type = filters.vehicleType;

  return params;
}
