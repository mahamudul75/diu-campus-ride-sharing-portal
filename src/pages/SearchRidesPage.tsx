import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import {
  Search,
  Filter,
  MapPin,
  Calendar,
  RotateCcw,
  Map as MapIcon,
  AlertCircle,
  LocateFixed,
  Loader2,
  X
} from 'lucide-react';
import axios from 'axios';
import api from '../services/api.ts';
import { Ride } from '../types/index.ts';
import RideCard from '../components/RideCard.tsx';
import Skeleton from '../components/Skeleton.tsx';
import EmptyState from '../components/EmptyState.tsx';
import { createResilientTileLayer, ResilientTileLayerHandle } from '../utils/mapConfig.ts';
import { useTheme } from '../context/ThemeContext.tsx';
import {
  EMPTY_RIDE_SEARCH_FILTERS,
  RideSearchFilters,
  parseRideSearchParams,
  buildRideSearchUrlParams,
  buildRideSearchApiParams
} from '../utils/rideSearchParams.ts';

export const SearchRidesPage: React.FC = () => {
  const { isDark } = useTheme();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialFilters = parseRideSearchParams(searchParams);

  // Filter states (kept synchronized with URL searchParams)
  const [pickup, setPickup] = useState(initialFilters.pickup);
  const [destination, setDestination] = useState(initialFilters.destination);
  const [date, setDate] = useState(initialFilters.date);
  const [maxFare, setMaxFare] = useState(initialFilters.maxFare);
  const [minSeats, setMinSeats] = useState(initialFilters.minSeats);
  const [vehicleType, setVehicleType] = useState(initialFilters.vehicleType);

  const [rides, setRides] = useState<Ride[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedRide, setSelectedRide] = useState<Ride | null>(null);
  const [viewMode, setViewMode] = useState<'split' | 'list' | 'map'>('split');
  const [tileError, setTileError] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const locateSeqRef = useRef(0);

  // Leaflet map refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const tileLayerRef = useRef<ResilientTileLayerHandle | null>(null);
  const userLocationMarkerRef = useRef<L.Marker | null>(null);
  const osrmRouteCacheRef = useRef<Map<string, [number, number][]>>(new Map());

  const fetchRides = async (append = false, explicitFilters?: RideSearchFilters) => {
    const seq = ++fetchSeqRef.current;
    if (!append) {
      fetchAbortRef.current?.abort();
    }
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    if (append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const activeFilters = explicitFilters ?? parseRideSearchParams(searchParams);
      const params = buildRideSearchApiParams(activeFilters, {
        limit: 50,
        offset: append ? rides.length : 0
      });

      const res = await api.get('/rides', { params, signal: controller.signal });
      if (seq !== fetchSeqRef.current) return;
      if (res.data?.success) {
        const incoming: Ride[] = res.data.rides || [];
        if (append) {
          setRides((prev) => {
            const seen = new Set(prev.map((r) => r.id));
            return [...prev, ...incoming.filter((r) => !seen.has(r.id))];
          });
        } else {
          setRides(incoming);
        }
        setHasMore(Boolean(res.data.pagination?.has_more) && incoming.length > 0);
      }
    } catch (err: any) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'AbortError' || err?.name === 'CanceledError') {
        return;
      }
      if (seq === fetchSeqRef.current) {
        setError(err?.response?.data?.message || 'Unable to load campus rides. Please try again.');
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  };

  useEffect(() => {
    const synced = parseRideSearchParams(searchParams);
    setPickup(synced.pickup);
    setDestination(synced.destination);
    setDate(synced.date);
    setMaxFare(synced.maxFare);
    setMinSeats(synced.minSeats);
    setVehicleType(synced.vehicleType);
    fetchRides(false, synced);
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [searchParams]);

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nextFilters: RideSearchFilters = {
      pickup,
      destination,
      date,
      maxFare,
      minSeats,
      vehicleType
    };
    const newParams = buildRideSearchUrlParams(nextFilters);
    if (newParams.toString() === searchParams.toString()) {
      fetchRides(false, nextFilters);
    } else {
      setSearchParams(newParams);
    }
  };

  const handleReset = () => {
    setPickup('');
    setDestination('');
    setDate('');
    setMaxFare('');
    setMinSeats('');
    setVehicleType('');
    if (searchParams.toString() === '') {
      fetchRides(false, EMPTY_RIDE_SEARCH_FILTERS);
    } else {
      setSearchParams({});
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      locateSeqRef.current += 1;
    };
  }, []);

  const createUserLocationIcon = () => {
    return L.divIcon({
      className: 'custom-map-marker',
      html: `
        <div style="position: relative; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center;">
          <span style="position: absolute; inset: 0; border-radius: 9999px; background-color: rgba(37, 99, 235, 0.25);"></span>
          <span style="position: relative; width: 14px; height: 14px; border-radius: 9999px; background-color: #2563EB; border: 2.5px solid #FFFFFF; box-shadow: 0 2px 8px rgba(37, 99, 235, 0.55);"></span>
        </div>
      `,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -14]
    });
  };

  const getGeolocationErrorMessage = (err: GeolocationPositionError) => {
    switch (err.code) {
      case 1:
        return 'Location permission denied. Please allow location access in your browser settings.';
      case 2:
        return 'Your current location is unavailable. Please check your device GPS or network connection.';
      case 3:
        return 'Location request timed out. Please try again.';
      default:
        return 'Unable to detect your current location. Please try again.';
    }
  };

  const handleMyLocation = () => {
    if (isLocating) return;

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError('Geolocation is not supported by your browser.');
      return;
    }

    const seq = ++locateSeqRef.current;
    setIsLocating(true);
    setLocationError(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (!isMountedRef.current || seq !== locateSeqRef.current) return;
        setIsLocating(false);

        const map = mapInstanceRef.current;
        if (!map) return;

        const { latitude, longitude } = position.coords;

        if (userLocationMarkerRef.current) {
          userLocationMarkerRef.current.setLatLng([latitude, longitude]);
        } else {
          userLocationMarkerRef.current = L.marker([latitude, longitude], {
            icon: createUserLocationIcon(),
            zIndexOffset: 900
          })
            .addTo(map)
            .bindPopup('Your Location');
        }

        map.flyTo([latitude, longitude], 15, { animate: true });
      },
      (err) => {
        if (!isMountedRef.current || seq !== locateSeqRef.current) return;
        setIsLocating(false);
        setLocationError(getGeolocationErrorMessage(err));
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    );
  };

  // Initialize Leaflet Map
  useEffect(() => {
    if (viewMode === 'list') {
      locateSeqRef.current += 1;
      setIsLocating(false);
      if (userLocationMarkerRef.current) {
        userLocationMarkerRef.current.remove();
        userLocationMarkerRef.current = null;
      }
      if (markersLayerRef.current) {
        markersLayerRef.current.clearLayers();
        markersLayerRef.current = null;
      }
      if (tileLayerRef.current) {
        tileLayerRef.current.remove();
        tileLayerRef.current = null;
      }
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
      return;
    }

    if (!mapContainerRef.current) return;

    let invalidateTimer: ReturnType<typeof setTimeout> | null = null;
    if (mapInstanceRef.current) {
      invalidateTimer = setTimeout(() => mapInstanceRef.current?.invalidateSize(), 100);
      return () => {
        if (invalidateTimer) clearTimeout(invalidateTimer);
      };
    }

    const map = L.map(mapContainerRef.current, {
      center: [23.8768, 90.3202],
      zoom: 12
    });

    tileLayerRef.current = createResilientTileLayer(map, isDark, (hasError) => {
      setTileError(hasError);
    });

    markersLayerRef.current = L.layerGroup().addTo(map);
    mapInstanceRef.current = map;

    invalidateTimer = setTimeout(() => {
      map.invalidateSize();
    }, 150);

    let resizeObserver: ResizeObserver | null = null;
    let resizeRafId: number | null = null;
    if (typeof ResizeObserver !== 'undefined' && mapContainerRef.current) {
      resizeObserver = new ResizeObserver(() => {
        if (resizeRafId !== null) return;
        resizeRafId = window.requestAnimationFrame(() => {
          resizeRafId = null;
          mapInstanceRef.current?.invalidateSize();
        });
      });
      resizeObserver.observe(mapContainerRef.current);
    }

    return () => {
      locateSeqRef.current += 1;
      if (invalidateTimer) clearTimeout(invalidateTimer);
      if (resizeRafId !== null) window.cancelAnimationFrame(resizeRafId);
      resizeObserver?.disconnect();
      if (userLocationMarkerRef.current) {
        userLocationMarkerRef.current.remove();
        userLocationMarkerRef.current = null;
      }
      if (markersLayerRef.current) {
        markersLayerRef.current.clearLayers();
        markersLayerRef.current = null;
      }
      if (tileLayerRef.current) {
        tileLayerRef.current.remove();
        tileLayerRef.current = null;
      }
      if (mapInstanceRef.current) {
        mapInstanceRef.current.remove();
        mapInstanceRef.current = null;
      }
    };
  }, [viewMode]);

  useEffect(() => {
    if (tileLayerRef.current) {
      tileLayerRef.current.setDark(isDark);
    }
  }, [isDark]);

  useEffect(() => {
    setSelectedRide((prev) => {
      if (!prev) return null;
      return rides.find((r) => r.id === prev.id) || null;
    });
  }, [rides]);

  // Update markers and OSRM routes
  useEffect(() => {
    const map = mapInstanceRef.current;
    const markersLayer = markersLayerRef.current;

    if (!map || !markersLayer) return;

    const controller = new AbortController();
    let cancelled = false;

    markersLayer.clearLayers();

    const diuColor = isDark ? '#818CF8' : '#515FC5';

    // Default state when no rides exist
    if (rides.length === 0) {
      const diuIcon = L.divIcon({
        className: 'custom-map-marker',
        html: `
          <div style="background-color: ${diuColor}; width: 34px; height: 34px; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); display: flex; align-items: center; justify-content: center; border: 2.5px solid white; box-shadow: 0 4px 10px rgba(0,0,0,0.35);">
            <span style="transform: rotate(45deg); color: white; font-weight: 800; font-size: 11px;">DIU</span>
          </div>
        `,
        iconSize: [34, 34],
        iconAnchor: [17, 34],
        popupAnchor: [0, -30]
      });

      const createCampusPopupEl = () => {
        const div = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = 'DIU Campus Hub';
        div.appendChild(strong);
        div.appendChild(document.createElement('br'));
        const span1 = document.createElement('span');
        span1.style.fontSize = '11px';
        span1.style.color = '#626E86';
        span1.textContent = 'Main Departure Area';
        div.appendChild(span1);
        return div;
      };

      L.marker([23.8768, 90.3202], { icon: diuIcon })
        .bindPopup(createCampusPopupEl())
        .addTo(markersLayer);

      map.setView([23.8768, 90.3202], 12);
      return;
    }

    const bounds = L.latLngBounds([]);

    const createRidePopupEl = (title: string, value: string, extra?: string) => {
      const div = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = title + ':';
      div.appendChild(strong);
      div.appendChild(document.createElement('br'));
      div.appendChild(document.createTextNode(value));
      if (extra) {
        div.appendChild(document.createElement('br'));
        div.appendChild(document.createTextNode(extra));
      }
      return div;
    };

    rides.forEach((r) => {
      const pLat = Number(r.pickup_lat);
      const pLng = Number(r.pickup_lng);
      const dLat = Number(r.dest_lat);
      const dLng = Number(r.dest_lng);

      if (isNaN(pLat) || isNaN(pLng) || isNaN(dLat) || isNaN(dLng)) return;

      const isSelected = selectedRide?.id === r.id;

      const pickupIcon = L.divIcon({
        className: 'custom-map-marker',
        html: `
          <div style="background-color: ${isSelected ? (isDark ? '#818CF8' : '#515FC5') : '#515FC5'}; width: ${isSelected ? '32px' : '26px'}; height: ${isSelected ? '32px' : '26px'}; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); display: flex; align-items: center; justify-content: center; border: 2.5px solid white; box-shadow: 0 4px 8px rgba(0,0,0,0.35); z-index: ${isSelected ? 1000 : 100};">
            <span style="transform: rotate(45deg); color: white; font-weight: bold; font-size: ${isSelected ? '12px' : '10px'};">P</span>
          </div>
        `,
        iconSize: isSelected ? [32, 32] : [26, 26],
        iconAnchor: isSelected ? [16, 32] : [13, 26],
        popupAnchor: [0, -26]
      });

      const destIcon = L.divIcon({
        className: 'custom-map-marker',
        html: `
          <div style="background-color: ${isSelected ? '#8175D5' : '#344269'}; width: ${isSelected ? '32px' : '26px'}; height: ${isSelected ? '32px' : '26px'}; border-radius: 50% 50% 50% 0; transform: rotate(-45deg); display: flex; align-items: center; justify-content: center; border: 2.5px solid white; box-shadow: 0 4px 8px rgba(0,0,0,0.35); z-index: ${isSelected ? 1000 : 100};">
            <span style="transform: rotate(45deg); color: white; font-weight: bold; font-size: ${isSelected ? '12px' : '10px'};">D</span>
          </div>
        `,
        iconSize: isSelected ? [32, 32] : [26, 26],
        iconAnchor: isSelected ? [16, 32] : [13, 26],
        popupAnchor: [0, -26]
      });

      const pMarker = L.marker([pLat, pLng], { icon: pickupIcon })
        .bindPopup(createRidePopupEl('Pickup', r.pickup_name, `৳${r.fare} | Driver: ${r.driver_name}`));

      const dMarker = L.marker([dLat, dLng], { icon: destIcon })
        .bindPopup(createRidePopupEl('Destination', r.dest_name));

      pMarker.on('click', () => setSelectedRide(r));
      dMarker.on('click', () => setSelectedRide(r));

      markersLayer.addLayer(pMarker);
      markersLayer.addLayer(dMarker);

      bounds.extend([pLat, pLng]);
      bounds.extend([dLat, dLng]);

      // Draw OSRM route for selected ride (use bounded route cache first)
      if (isSelected) {
        const routeKey = `${pLat.toFixed(5)},${pLng.toFixed(5)};${dLat.toFixed(5)},${dLng.toFixed(5)}`;
        const cachedCoords = osrmRouteCacheRef.current.get(routeKey);
        if (cachedCoords) {
          const line = L.polyline(cachedCoords, {
            color: isDark ? '#818CF8' : '#4F5FC9',
            weight: 5,
            opacity: 0.95
          });
          line.on('click', () => setSelectedRide(r));
          markersLayer.addLayer(line);
        } else {
          axios
            .get(
              `https://router.project-osrm.org/route/v1/driving/${pLng},${pLat};${dLng},${dLat}?overview=full&geometries=geojson&alternatives=true`,
              { timeout: 5000, signal: controller.signal }
            )
            .then((res: { data: { routes: any[] } }) => {
              if (cancelled || !mapInstanceRef.current) return;
              const routes = Array.isArray(res.data?.routes) ? res.data.routes : [];
              if (routes.length > 0) {
                const route = routes.reduce(
                  (shortest: any, candidate: any) =>
                    Number(candidate.distance) < Number(shortest.distance) ? candidate : shortest,
                  routes[0]
                );
                const coords: [number, number][] = route.geometry.coordinates.map((c: [number, number]) => [c[1], c[0]]);
                if (osrmRouteCacheRef.current.size >= 50) {
                  const oldest = osrmRouteCacheRef.current.keys().next().value;
                  if (oldest !== undefined) osrmRouteCacheRef.current.delete(oldest);
                }
                osrmRouteCacheRef.current.set(routeKey, coords);
                const line = L.polyline(coords, {
                  color: isDark ? '#818CF8' : '#4F5FC9',
                  weight: 5,
                  opacity: 0.95
                });
                line.on('click', () => setSelectedRide(r));
                markersLayer.addLayer(line);
              }
            })
            .catch((err: any) => {
              if (cancelled || axios.isCancel(err) || controller.signal.aborted || !mapInstanceRef.current) return;
              const line = L.polyline([[pLat, pLng], [dLat, dLng]], {
                color: isDark ? '#818CF8' : '#4F5FC9',
                weight: 4,
                opacity: 0.85,
                dashArray: '8, 12'
              });
              markersLayer.addLayer(line);
            });
        }
      } else {
        const line = L.polyline([[pLat, pLng], [dLat, dLng]], {
          color: isDark ? '#34445D' : '#DCE2EC',
          weight: 3,
          opacity: 0.6,
          dashArray: '6, 6'
        });
        line.on('click', () => setSelectedRide(r));
        markersLayer.addLayer(line);
      }
    });

    if (!selectedRide && rides.length > 0 && bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
    }

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [rides, selectedRide, isDark, viewMode]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !selectedRide) return;
    
    const pLat = Number(selectedRide.pickup_lat);
    const pLng = Number(selectedRide.pickup_lng);
    const dLat = Number(selectedRide.dest_lat);
    const dLng = Number(selectedRide.dest_lng);

    if (!isNaN(pLat) && !isNaN(pLng) && !isNaN(dLat) && !isNaN(dLng)) {
      const bounds = L.latLngBounds([[pLat, pLng], [dLat, dLng]]);
      map.fitBounds(bounds, { 
        padding: [60, 60], 
        maxZoom: 15,
        animate: true,
        duration: 1.0
      });
    }
  }, [selectedRide]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Search Header & View Mode Switcher */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-[#253149] dark:text-[#F1F5FC] tracking-tight">Find Rides</h1>
          <p className="text-xs text-[#66738A] dark:text-[#B4C0D3] font-medium">Verified campus carpool & bike rides.</p>
        </div>
        
        <div className="flex bg-[#E9EDF5] dark:bg-[#172338] p-1 rounded-xl shadow-xs border border-[#DCE2EC] dark:border-[#34445D]">
          {(['split', 'list', 'map'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => setViewMode(mode)}
              className={`px-5 py-1.5 text-xs font-bold rounded-lg capitalize transition-all cursor-pointer ${
                viewMode === mode
                  ? 'bg-[#FFFFFF] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] shadow-sm ring-1 ring-[#DCE2EC] dark:ring-[#34445D]'
                  : 'text-[#66738A] hover:text-[#253149] dark:text-[#B4C0D3] dark:hover:text-[#F1F5FC]'
              }`}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-[#FFFFFF] dark:bg-[#1B2940] p-5 rounded-2xl border border-[#DCE2EC] dark:border-[#34445D] shadow-sm">
        <form onSubmit={handleFilterSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3.5 items-end">
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Pickup</label>
            <div className="relative">
              <MapPin className="absolute left-3 top-2.5 w-4 h-4 text-[#4F5FC9] dark:text-[#818CF8]" />
              <input
                type="text"
                placeholder="Where from?"
                value={pickup}
                onChange={(e) => setPickup(e.target.value)}
                className="w-full text-sm pl-9 pr-3 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all"
              />
            </div>
          </div>
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Destination</label>
            <div className="relative">
              <Search className="absolute left-3 top-2.5 w-4 h-4 text-[#4F5FC9] dark:text-[#818CF8]" />
              <input
                type="text"
                placeholder="Where to?"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                className="w-full text-sm pl-9 pr-3 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all"
              />
            </div>
          </div>
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Date</label>
            <div className="relative">
              <Calendar className="absolute left-3 top-2.5 w-4 h-4 text-[#4F5FC9] dark:text-[#818CF8]" />
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full text-sm pl-9 pr-3 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all font-mono"
              />
            </div>
          </div>
          <div className="lg:col-span-2">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Max Fare</label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-xs text-[#4F5FC9] dark:text-[#818CF8] font-bold">৳</span>
              <input
                type="number"
                min="0"
                placeholder="Any"
                value={maxFare}
                onChange={(e) => setMaxFare(e.target.value)}
                className="w-full text-sm pl-7 pr-3 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all font-mono tabular-nums"
              />
            </div>
          </div>
          <div className="lg:col-span-1">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Seats</label>
            <input
              type="number"
              min="1"
              max="8"
              placeholder="1+"
              value={minSeats}
              onChange={(e) => setMinSeats(e.target.value)}
              className="w-full text-sm px-3 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all font-mono tabular-nums"
            />
          </div>
          <div className="lg:col-span-1">
            <label className="block text-[10px] font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-widest mb-1.5 ml-1">Vehicle</label>
            <select
              value={vehicleType}
              onChange={(e) => setVehicleType(e.target.value)}
              className="w-full text-sm px-2.5 py-2.5 bg-[#F8F9FD] dark:bg-[#243750] text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl focus:ring-2 focus:ring-[#4F5FC9]/20 focus:border-[#4F5FC9] outline-hidden transition-all appearance-none"
            >
              <option value="">Any</option>
              <option value="car">Car</option>
              <option value="bike">Bike</option>
            </select>
          </div>
          <div className="lg:col-span-2 flex gap-2">
            <button
              type="submit"
              className="flex-1 px-4 py-2.5 bg-[#4F5FC9] hover:bg-[#404EB2] dark:bg-[#818CF8] dark:hover:bg-[#6B79F2] text-white dark:text-[#111827] rounded-xl text-xs font-bold shadow-md shadow-[#4F5FC9]/20 transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Filter className="w-3.5 h-3.5" />
              Filter
            </button>
            {(pickup || destination || date || maxFare || minSeats || vehicleType) && (
              <button
                type="button"
                onClick={handleReset}
                title="Reset filters"
                className="px-3 py-2.5 border border-[#DCE2EC] dark:border-[#34445D] text-[#66738A] dark:text-[#B4C0D3] hover:bg-[#EEF0FA] dark:hover:bg-[#243750] rounded-xl transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </form>
      </div>

      {/* Main Content Layout - Map Dominant */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Ride Cards, Skeletons, or Empty State (4 cols in split mode) */}
        {viewMode !== 'map' && (
          <div className={`${viewMode === 'split' ? 'lg:col-span-4 max-h-[760px] overflow-y-auto pr-1' : 'lg:col-span-12'} space-y-4`}>
            {error && rides.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {error}
                </span>
                <button
                  type="button"
                  onClick={() => fetchRides(false)}
                  className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <RotateCcw className="w-3 h-3" /> Retry
                </button>
              </div>
            )}

            {loading && rides.length === 0 ? (
              <div className="space-y-4">
                <Skeleton type="card" count={3} />
              </div>
            ) : error && rides.length === 0 ? (
              <div className="p-8 text-center bg-[#FFFFFF] dark:bg-[#1B2940] rounded-2xl border border-rose-200 dark:border-rose-800 space-y-3">
                <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-[#253149] dark:text-[#F1F5FC]">Could not load rides</h3>
                  <p className="text-xs text-[#66738A] dark:text-[#B4C0D3]">{error}</p>
                </div>
                <button
                  type="button"
                  onClick={() => fetchRides(false)}
                  className="px-5 py-2 bg-[#4F5FC9] hover:bg-[#404EB2] dark:bg-[#818CF8] dark:hover:bg-[#6B79F2] text-white dark:text-[#111827] text-xs font-bold rounded-xl shadow-sm transition-all cursor-pointer inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Retry
                </button>
              </div>
            ) : rides.length === 0 ? (
              <EmptyState
                icon={Search}
                title="No rides found"
                description="Try broadening your search or clearing date and fare filters."
                action={
                  <button
                    onClick={handleReset}
                    className="px-6 py-2 bg-[#4F5FC9] hover:bg-[#404EB2] dark:bg-[#818CF8] dark:hover:bg-[#6B79F2] text-white dark:text-[#111827] text-sm font-bold rounded-xl shadow-sm transition-all cursor-pointer"
                  >
                    Clear Filters
                  </button>
                }
              />
            ) : (
              <>
                <div className="flex items-center justify-between px-1 sticky top-0 bg-[#F1F3F8] dark:bg-[#111827] py-2 z-10">
                  <span className="text-xs font-bold text-[#66738A] dark:text-[#B4C0D3] uppercase tracking-wider">
                    {rides.length}{hasMore ? '+' : ''} rides available
                  </span>
                  <span className="text-[10px] text-[#66738A] dark:text-[#B4C0D3]">Click card to focus map</span>
                </div>
                {rides.map((ride) => (
                  <div
                    key={ride.id}
                    onClick={() => setSelectedRide(ride)}
                    className={`transition-all rounded-2xl cursor-pointer ${
                      selectedRide?.id === ride.id ? 'ring-2 ring-[#4F5FC9] dark:ring-[#818CF8] ring-offset-2 dark:ring-offset-[#111827] shadow-md' : ''
                    }`}
                  >
                    <RideCard ride={ride} />
                  </div>
                ))}
                {hasMore && (
                  <div className="flex justify-center pt-1 pb-2">
                    <button
                      onClick={() => fetchRides(true)}
                      disabled={loadingMore}
                      className="px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#34445D] bg-[#FFFFFF] dark:bg-[#1B2940] hover:bg-[#F8F9FD] dark:hover:bg-[#243750] text-xs font-bold text-[#4F5FC9] dark:text-[#818CF8] cursor-pointer disabled:opacity-50"
                    >
                      {loadingMore ? 'Loading...' : 'Load More Rides'}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Right Column: Dominant Full-Canvas Interactive Leaflet Map (8 cols in split mode) */}
        {viewMode !== 'list' && (
          <div
            className={`${
              viewMode === 'split' ? 'lg:col-span-8 sticky top-24' : 'lg:col-span-12'
            } rounded-2xl border border-[#DCE2EC] dark:border-[#34445D] shadow-sm overflow-hidden bg-[#FFFFFF] dark:bg-[#1B2940] p-2.5 space-y-2`}
          >
            <div className="flex items-center justify-between px-2 pt-1">
              <span className="text-xs font-bold text-[#253149] dark:text-[#F1F5FC] flex items-center gap-2">
                <MapIcon className="w-4 h-4 text-[#4F5FC9] dark:text-[#818CF8]" />
                Live Campus Corridor Map
              </span>
              <span className="text-[10px] font-medium text-[#66738A] dark:text-[#B4C0D3]">
                {rides.length === 0 ? 'Campus Hub' : 'Interactive Route View'}
              </span>
            </div>
            <div className="relative z-0 isolate rounded-xl overflow-hidden border border-[#DCE2EC] dark:border-[#34445D] shadow-inner">
              <div
                ref={mapContainerRef}
                style={{ height: viewMode === 'split' ? '720px' : '800px', width: '100%' }}
              />
              {/* My Location Button & Error Notice */}
              <div className="absolute top-3 right-3 z-[400] flex flex-col items-end gap-2 max-w-[calc(100%-4rem)]">
                <button
                  type="button"
                  onClick={handleMyLocation}
                  disabled={isLocating}
                  aria-busy={isLocating}
                  aria-label="Center map on my location"
                  className="px-3 py-2 bg-[#FFFFFF]/95 dark:bg-[#1B2940]/95 hover:bg-[#EEF0FA] dark:hover:bg-[#243750] disabled:opacity-60 disabled:cursor-not-allowed backdrop-blur-md text-[#253149] dark:text-[#F1F5FC] border border-[#DCE2EC] dark:border-[#34445D] rounded-xl shadow-md text-[11px] font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  {isLocating ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#4F5FC9] dark:text-[#818CF8] animate-spin" />
                  ) : (
                    <LocateFixed className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA]" />
                  )}
                  <span>{isLocating ? 'Locating...' : 'My Location'}</span>
                </button>

                {locationError && (
                  <div
                    role="alert"
                    className="max-w-xs bg-rose-50/95 dark:bg-rose-950/95 backdrop-blur-sm border border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200 text-[11px] px-3 py-2 rounded-xl shadow-lg flex items-start gap-2"
                  >
                    <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <span className="leading-snug flex-1">{locationError}</span>
                    <button
                      type="button"
                      onClick={() => setLocationError(null)}
                      aria-label="Dismiss location error"
                      className="text-rose-500 hover:text-rose-700 dark:text-rose-300 dark:hover:text-white shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
              {tileError && (
                <div className="absolute bottom-3 left-3 right-3 z-[400] bg-amber-50/95 dark:bg-amber-950/95 backdrop-blur-sm border border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-200 text-[10px] px-3 py-2 rounded-lg shadow-lg flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="truncate">Map tiles unavailable. Ride markers remain active.</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => tileLayerRef.current?.retry()}
                    className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded-md text-[10px] font-bold flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Retry
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SearchRidesPage;
