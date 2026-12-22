import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import L from 'leaflet';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {Feature, MultiPolygon, Polygon} from 'geojson';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudRain,
  Droplets,
  GitMerge,
  Info,
  Layers,
  MapPin,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Waves,
  X,
} from 'lucide-react';
import {ParaguayDistrict} from '../data/paraguayDistricts';
import {apiUrl} from '../utils/apiBase';
import {
  ASUNCION_LANDMARKS,
  getDistrictBoundaryPolygon,
  isInsidePolygon,
  sampleDistrictElevation,
  sampleDistrictSlopeDeg,
} from '../data/asuncionTopography';
import {
  prefetchTerrariumBounds,
  sampleCachedTerrariumElevation,
} from '../utils/terrariumElevation';
import {
  buildDemZoneMask,
  hydrateDemSpatialGrid,
  runHydraulicFloodBfs,
} from '../utils/hydraulicFloodBfs';
import {
  COASTAL_DEFENSES,
  buildRiverSlopeTargetFn,
  rasterizeCoastalDefensesToGrid,
} from '../data/nationalHydroCalibration';
import {
  RiverAdvanceOverlayLayer,
  type RiverAdvanceSimulationResult,
  type SimWaterwayInput,
  extractRiverSeedCoords,
  resolveBaseRiverLevelM,
  runRiverAdvanceSimulation,
  sampleRiverAdvanceAtLatLon,
} from '../utils/riverAdvanceSim';
import type {LiveHydroSummary} from './HydrologyLivePanel';

export type WaterwayCategory = 'rio' | 'arroyo' | 'riachuelo';

export interface WaterwayFeature {
  id: string;
  name: string;
  category: WaterwayCategory;
  rawType: string;
  lengthKm: number;
  midLat: number;
  midLon: number;
  vertices: Array<{lat: number; lon: number}>;
}

export interface CrossingSeed {
  id: string;
  kind: 'puente-vial' | 'confluencia';
  title: string;
  waterwayName: string;
  waterwayCategory: WaterwayCategory;
  roadName: string | null;
  highwayClass: string | null;
  lat: number;
  lon: number;
}

interface WaterwaysResponse {
  source: string;
  bbox: [number, number, number, number];
  counts: {
    rios: number;
    arroyos: number;
    riachuelos: number;
    crucesViales: number;
    confluencias: number;
    totalCauces: number;
    totalSemillas: number;
  };
  waterways: WaterwayFeature[];
  crossings: CrossingSeed[];
  cached: boolean;
}

interface DmhEmaStation {
  code: string;
  name: string;
  city: string;
  department: string;
  lat: number;
  lon: number;
  elevationM: number | null;
  network: string;
  txStatus: string;
  isRecent: boolean;
  observedLocal: string;
  precipMm: number | null;
  tempC: number | null;
  humidityPct: number | null;
  windMs: number | null;
  distanceKm: number;
  sameDepartment: boolean;
}

interface DmhAccumRainStation {
  stationId: number;
  stationName: string;
  dmhCode: string;
  department: string;
  network: string;
  valueMm: number;
  firstOccurrence: string;
  lastOccurrence: string;
  lastObserved: string;
  txStatus: string;
}

interface DmhHourlyPoint {
  timeIso: string;
  precipMmH: number;
  rainMmH: number;
  probPct: number;
  hoursFromNow: number;
}

interface DmhRainfallResponse {
  source: string;
  sourceUrl: string;
  updatedLocal: string;
  fetchedAt: string;
  advisory: {
    active: boolean;
    title: string;
    detail: string;
    sourceUrl: string;
    coversDistrict?: boolean | null;
  };
  nearestEmas: DmhEmaStation[];
  deptAccumStations: DmhAccumRainStation[];
  nationalAccumStations: DmhAccumRainStation[];
  rainSummary: {
    forecastAvailable?: boolean;
    isRainingNow: boolean;
    deptLiveRainMaxMm: number;
    nearestEmaRainMm: number;
    hoursUntilRainStart: number | null;
    nextRainWindowIso: string | null;
    hoursUntilPeak: number | null;
    peakHourIso: string | null;
    peakRateMmH: number;
    accum24hMm: number;
    accum48hMm: number;
    accum72hMm: number;
    maxProb48h: number;
  };
  nasaRain?: {
    source: string;
    available: boolean;
    accum7dMm: number;
    accum14dMm: number;
    maxDailyMm: number;
    latestValidDate: string | null;
    validDaysCount: number;
    dailySeries: Array<{date: string; precipMm: number}>;
  };
  hourlyForecast: DmhHourlyPoint[];
}

interface RealDistrictGeoResponse {
  source: string;
  shapeName: string;
  feature: Feature<Polygon | MultiPolygon>;
}

interface EnrichedImpactTarget {
  id: string;
  name: string;
  kindLabel: string;
  waterwayLabel: string;
  category: WaterwayCategory | 'sector';
  lat: number;
  lon: number;
  elevM: number;
  slopeDeg: number;
  heightAboveRiverM: number;
  rainOnsetHours: number | null;
  runoffDelayHours: number;
  totalImpactHours: number | null;
  impactLabel: string;
  severity: 'Inmediato' | 'Corto plazo' | 'Monitoreo' | 'Estable';
  methodology: {
    effectiveRateMmH: number;
    effectiveAntecedentMm: number;
    catMultiplier: number;
    rateFactor: number;
    marginFactor: number;
    slopeSpeedFactor: number;
    soilWetnessFactor: number;
    dmhAlertFactor: number;
    scenarioMode: RainScenario;
  };
}

interface TributaryContribution {
  key: string;
  name: string;
  category: WaterwayCategory;
  segmentCount: number;
  waterwayIds: string[];
  totalLengthKm: number;
  areaKm2: number;
  avgSlopeDeg: number;
  runoffCoeff: number;
  dischargeM3s: number;
  sharePct: number;
  stageImpactCm: number;
  crossingCount: number;
  anchorLat: number;
  anchorLon: number;
  bounds: [[number, number], [number, number]];
  isUnnamedGroup: boolean;
}

interface RainfallCrossingsPanelProps {
  district: ParaguayDistrict;
  riverBaselineM: number;
  liveHydro?: LiveHydroSummary;
  isVisible: boolean;
  simplified?: boolean;
}

type LayerFilter = 'todos' | 'cruces' | 'rio' | 'arroyo' | 'riachuelo';
type RainScenario = 'live' | 'sim' | 20 | 45 | 75;

function formatHoursMinutes(hours: number): string {
  if (hours <= 0.25) return '15 min';
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

function formatHourShort(iso: string): string {
  // Expected "2026-12-16T14:00"
  const parts = iso.split('T');
  if (parts.length < 2) return iso;
  return `${parts[0].slice(5)} ${parts[1].slice(0, 5)}`;
}

const CATEGORY_META: Record<
  WaterwayCategory,
  {label: string; color: string; weight: number; dash?: string}
> = {
  rio: {label: 'Río', color: '#1d4ed8', weight: 4},
  arroyo: {label: 'Arroyo', color: '#0284c7', weight: 2.5},
  riachuelo: {label: 'Riachuelo / Canal', color: '#38bdf8', weight: 2, dash: '5 4'},
};

function normalizeWaterwayText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUnnamedWaterway(name: string): boolean {
  const n = normalizeWaterwayText(name);
  return (
    !n ||
    n === 'sin nombre' ||
    n === 'arroyo sin nombre' ||
    n === 'riachuelo sin nombre' ||
    n === 'canal sin nombre' ||
    n === 'rio sin nombre' ||
    n === 'cauce sin nombre' ||
    n === 'unnamed' ||
    n === 'n/a'
  );
}

function getWaterwayGroupKey(category: WaterwayCategory, name: string): string {
  if (isUnnamedWaterway(name)) return `${category}::unnamed`;
  return `${category}::${normalizeWaterwayText(name)}`;
}

function getWaterwayDisplayName(category: WaterwayCategory, name: string): string {
  if (!isUnnamedWaterway(name)) return name.trim();
  if (category === 'arroyo') return 'Arroyos sin nombre (tramos OSM)';
  if (category === 'riachuelo') return 'Riachuelos / canales sin nombre';
  return 'Río principal (sin etiqueta)';
}

export const RainfallCrossingsPanel: React.FC<RainfallCrossingsPanelProps> = ({
  district,
  riverBaselineM,
  liveHydro,
  isVisible,
  simplified = false,
}) => {
  const [waterwaysData, setWaterwaysData] = useState<WaterwaysResponse | null>(null);
  const [wwLoading, setWwLoading] = useState<boolean>(true);
  const [wwError, setWwError] = useState<string | null>(null);

  const [rainData, setRainData] = useState<DmhRainfallResponse | null>(null);
  const [rainLoading, setRainLoading] = useState<boolean>(true);
  const [rainError, setRainError] = useState<string | null>(null);

  const [districtFeature, setDistrictFeature] =
    useState<Feature<Polygon | MultiPolygon> | null>(null);
  const [terrariumVersion, setTerrariumVersion] = useState<number>(0);

  const [filterMode, setFilterMode] = useState<LayerFilter>('todos');
  const [basemap, setBasemap] = useState<'osm' | 'esri'>('osm');
  const [rainScenario, setRainScenario] = useState<RainScenario>('live');
  const [simIntensityMmH, setSimIntensityMmH] = useState<number>(35);
  const [simDurationHours, setSimDurationHours] = useState<number>(3);
  const [simPanelExpanded, setSimPanelExpanded] = useState<boolean>(true);
  const [showFloodFlowLayer, setShowFloodFlowLayer] = useState<boolean>(false);
  const [showInundationLayer, setShowInundationLayer] = useState<boolean>(true);
  const [showTopoFloodMask, setShowTopoFloodMask] = useState<boolean>(true);
  const [includeTributaryOverflow, setIncludeTributaryOverflow] =
    useState<boolean>(true);
  const [respectCoastalDefenses, setRespectCoastalDefenses] =
    useState<boolean>(true);
  const [showIsolatedDepressions, setShowIsolatedDepressions] =
    useState<boolean>(false);
  const [simProgressPct, setSimProgressPct] = useState<number>(100);
  const [isPlayingAdvance, setIsPlayingAdvance] = useState<boolean>(false);
  const [demPrefetching, setDemPrefetching] = useState<boolean>(false);
  const [showFlowAnimation, setShowFlowAnimation] = useState<boolean>(true);
  const [showLayerPopover, setShowLayerPopover] = useState<boolean>(false);
  const [selectedCrossingId, setSelectedCrossingId] = useState<string | null>(null);
  const [selectedWaterwayKey, setSelectedWaterwayKey] = useState<string | null>(null);
  const [activePopup, setActivePopup] = useState<'crossing' | 'waterway' | null>(null);
  const [waterwayPopupLatLng, setWaterwayPopupLatLng] = useState<{
    lat: number;
    lon: number;
  } | null>(null);
  const [crossingPopupPixel, setCrossingPopupPixel] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [showMethodModal, setShowMethodModal] = useState<boolean>(false);
  const [showContributionMethodModal, setShowContributionMethodModal] =
    useState<boolean>(false);
  const [contributionExpanded, setContributionExpanded] = useState<boolean>(true);
  const [analysisTab, setAnalysisTab] = useState<'aportes' | 'minutos'>('aportes');
  const [showAllContributions, setShowAllContributions] = useState<boolean>(false);
  const [showAllImpactRows, setShowAllImpactRows] = useState<boolean>(false);
  const [focusScope, setFocusScope] = useState<'city' | 'district'>('city');
  const [isLargeDistrict, setIsLargeDistrict] = useState<boolean>(false);
  const [isMapFullscreen, setIsMapFullscreen] = useState<boolean>(false);
  const contributionSectionRef = useRef<HTMLElement | null>(null);

  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    const refreshSize = () => {
      try {
        const el = mapContainerRef.current;
        if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
        mapRef.current?.invalidateSize({animate: false, pan: false});
      } catch {
        /* ignore */
      }
    };
    const rafId = window.requestAnimationFrame(refreshSize);
    const timerId = window.setTimeout(refreshSize, 200);
    if (!isMapFullscreen) {
      return () => {
        window.cancelAnimationFrame(rafId);
        window.clearTimeout(timerId);
      };
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setIsMapFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(timerId);
    };
  }, [isMapFullscreen]);
  const baseTileRef = useRef<L.TileLayer | null>(null);
  const boundaryLayerRef = useRef<L.LayerGroup | null>(null);
  const riverAdvanceLayerRef = useRef<RiverAdvanceOverlayLayer | null>(null);
  const floodLayerRef = useRef<L.LayerGroup | null>(null);
  const flowLayerRef = useRef<L.LayerGroup | null>(null);
  const waterwayLayerRef = useRef<L.LayerGroup | null>(null);
  const crossingLayerRef = useRef<L.LayerGroup | null>(null);
  const districtBoundsRef = useRef<L.LatLngBounds | null>(null);
  const lastDistrictIdRef = useRef<string>('');
  const pendingFitRef = useRef<boolean>(true);
  const [mapVersion, setMapVersion] = useState<number>(0);
  const savedViewRef = useRef<{
    districtId: string;
    center: [number, number];
    zoom: number;
  } | null>(null);
  const loadedDataDistrictIdRef = useRef<string>('');
  const wwGenRef = useRef<number>(0);
  const wwAbortRef = useRef<AbortController | null>(null);
  const rainGenRef = useRef<number>(0);
  const rainAbortRef = useRef<AbortController | null>(null);

  const fallbackBoundary = useMemo(
    () => getDistrictBoundaryPolygon(district),
    [district]
  );

  const isInsideActiveDistrict = useCallback(
    (lat: number, lon: number): boolean => {
      if (districtFeature) {
        try {
          return booleanPointInPolygon([lon, lat], districtFeature);
        } catch {
          return isInsidePolygon(lat, lon, fallbackBoundary);
        }
      }
      return isInsidePolygon(lat, lon, fallbackBoundary);
    },
    [districtFeature, fallbackBoundary]
  );

  const loadDistrictAndWaterways = useCallback(async () => {
    wwAbortRef.current?.abort();
    const controller = new AbortController();
    wwAbortRef.current = controller;
    const gen = ++wwGenRef.current;

    setWwLoading(true);
    setWwError(null);
    let feature: Feature<Polygon | MultiPolygon> | null = null;
    try {
      const geoResp = await fetch(
        apiUrl(
          `/api/geo/district?name=${encodeURIComponent(district.name)}&alt=${encodeURIComponent(
            district.gaulAdm2
          )}&lat=${district.lat}&lon=${district.lon}`
        ),
        {signal: controller.signal}
      );
      if (gen !== wwGenRef.current || controller.signal.aborted) return;
      if (geoResp.ok) {
        const geoJson = (await geoResp.json()) as RealDistrictGeoResponse;
        if (gen !== wwGenRef.current || controller.signal.aborted) return;
        feature = geoJson.feature;
        setDistrictFeature(feature);
      } else {
        setDistrictFeature(null);
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== wwGenRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setDistrictFeature(null);
    }

    // Compute district bounding box
    let south = 90;
    let north = -90;
    let west = 180;
    let east = -180;

    if (feature) {
      const coords =
        feature.geometry.type === 'Polygon'
          ? feature.geometry.coordinates.flat()
          : feature.geometry.coordinates.flat(2);
      for (const pt of coords) {
        const [lon, lat] = pt;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        if (lon < west) west = lon;
        if (lon > east) east = lon;
      }
    } else {
      for (const pt of fallbackBoundary) {
        if (pt.lat < south) south = pt.lat;
        if (pt.lat > north) north = pt.lat;
        if (pt.lon < west) west = pt.lon;
        if (pt.lon > east) east = pt.lon;
      }
    }

    // Small padding (0.008 deg) so border waterways/bridges are included
    const pad = 0.008;
    const qSouth = south - pad;
    const qNorth = north + pad;
    const qWest = west - pad;
    const qEast = east + pad;

    // Prefetch real Terrarium zoom-12 DEM tiles covering the district + river reach (clamped for speed)
    const maxDemHalfSpan = 0.16;
    const demSouth = Math.max(district.lat - maxDemHalfSpan, qSouth - 0.015);
    const demNorth = Math.min(district.lat + maxDemHalfSpan, qNorth + 0.015);
    const demWest = Math.max(district.lon - maxDemHalfSpan, qWest - 0.015);
    const demEast = Math.min(district.lon + maxDemHalfSpan, qEast + 0.015);
    setDemPrefetching(true);
    prefetchTerrariumBounds(
      Math.min(demSouth, district.lat - 0.08),
      Math.max(demNorth, district.lat + 0.08),
      Math.min(demWest, district.lon - 0.08),
      Math.max(demEast, district.lon + 0.08),
      12
    )
      .then(() => {
        if (gen === wwGenRef.current && !controller.signal.aborted) {
          setTerrariumVersion((v) => v + 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (gen === wwGenRef.current && !controller.signal.aborted) {
          setDemPrefetching(false);
        }
      });

    try {
      const wwResp = await fetch(
        apiUrl(
          `/api/geo/waterways?south=${qSouth.toFixed(4)}&west=${qWest.toFixed(
            4
          )}&north=${qNorth.toFixed(4)}&east=${qEast.toFixed(4)}&centerLat=${district.lat.toFixed(
            5
          )}&centerLon=${district.lon.toFixed(5)}`
        ),
        {signal: controller.signal}
      );
      const wwJson = (await wwResp.json()) as WaterwaysResponse & {error?: string};
      if (gen !== wwGenRef.current || controller.signal.aborted) return;
      if (!wwResp.ok || wwJson.error) {
        throw new Error(wwJson.error ?? `HTTP ${wwResp.status}`);
      }
      setWaterwaysData(wwJson);
      setSelectedCrossingId(wwJson.crossings[0]?.id ?? null);
    } catch (err) {
      if (controller.signal.aborted || gen !== wwGenRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setWwError(
        err instanceof Error
          ? err.message
          : 'No se pudo cargar la red de ríos y arroyos'
      );
      setWaterwaysData(null);
    } finally {
      if (gen === wwGenRef.current) {
        setWwLoading(false);
      }
    }
  }, [district, fallbackBoundary]);

  const loadDmhRainfall = useCallback(async () => {
    rainAbortRef.current?.abort();
    const controller = new AbortController();
    rainAbortRef.current = controller;
    const gen = ++rainGenRef.current;

    setRainLoading(true);
    setRainError(null);
    try {
      const resp = await fetch(
        apiUrl(
          `/api/hydrology/dmh-rainfall?lat=${encodeURIComponent(
            district.lat
          )}&lon=${encodeURIComponent(district.lon)}&department=${encodeURIComponent(
            district.department
          )}`
        ),
        {cache: 'no-store', signal: controller.signal}
      );
      const json = (await resp.json()) as DmhRainfallResponse & {error?: string};
      if (gen !== rainGenRef.current || controller.signal.aborted) return;
      if (!resp.ok || json.error) {
        throw new Error(json.error ?? `HTTP ${resp.status}`);
      }

      let nextData: DmhRainfallResponse = json;
      // Fallback directly to Open-Meteo (CORS *) if server returned empty hourly forecast
      if (
        nextData.rainSummary?.forecastAvailable === false ||
        !Array.isArray(nextData.hourlyForecast) ||
        nextData.hourlyForecast.length === 0
      ) {
        try {
          const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${district.lat.toFixed(
            4
          )}&longitude=${district.lon.toFixed(
            4
          )}&hourly=precipitation,precipitation_probability,rain&forecast_days=3&timezone=America%2FAsuncion`;
          const omResp = await fetch(omUrl, {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (gen !== rainGenRef.current || controller.signal.aborted) return;
          if (omResp.ok) {
            const omJson = (await omResp.json()) as {
              hourly?: {
                time?: string[];
                precipitation?: Array<number | null>;
                rain?: Array<number | null>;
                precipitation_probability?: Array<number | null>;
              };
            };
            const times = omJson.hourly?.time ?? [];
            const precips = omJson.hourly?.precipitation ?? [];
            const rains = omJson.hourly?.rain ?? [];
            const probs = omJson.hourly?.precipitation_probability ?? [];
            const allHourly = times.map((t, idx) => ({
              timeIso: t,
              precipMmH: Number((precips[idx] ?? 0).toFixed(2)),
              rainMmH: Number((rains[idx] ?? precips[idx] ?? 0).toFixed(2)),
              probPct: Math.round(probs[idx] ?? 0),
            }));
            if (allHourly.length > 0) {
              const nowAsuncionHourIso = new Date(Date.now() - 3 * 3600 * 1000)
                .toISOString()
                .slice(0, 13);
              let startIdx = allHourly.findIndex(
                (h) => h.timeIso.slice(0, 13) >= nowAsuncionHourIso
              );
              if (startIdx < 0) startIdx = 0;
              const upcoming48h: DmhHourlyPoint[] = allHourly
                .slice(startIdx, startIdx + 48)
                .map((h, i) => ({...h, hoursFromNow: i}));
              const upcoming72h = allHourly
                .slice(startIdx, startIdx + 72)
                .map((h, i) => ({...h, hoursFromNow: i}));
              const currentForecastRate = upcoming72h[0]?.precipMmH ?? 0;
              const isRainingNow =
                currentForecastRate >= 0.2 ||
                (nextData.rainSummary?.nearestEmaRainMm ?? 0) >= 0.2 ||
                (nextData.rainSummary?.deptLiveRainMaxMm ?? 0) >= 0.5;
              const firstRainPt = upcoming72h.find(
                (h) => h.precipMmH >= 0.3 || (h.probPct >= 55 && h.precipMmH >= 0.1)
              );
              let peakPt = upcoming72h[0] ?? null;
              for (const pt of upcoming72h) {
                if (!peakPt || pt.precipMmH > peakPt.precipMmH) peakPt = pt;
              }
              nextData = {
                ...nextData,
                hourlyForecast: upcoming48h,
                rainSummary: {
                  ...nextData.rainSummary,
                  forecastAvailable: upcoming48h.length > 0,
                  isRainingNow,
                  hoursUntilRainStart: isRainingNow
                    ? 0
                    : firstRainPt
                      ? firstRainPt.hoursFromNow
                      : null,
                  nextRainWindowIso: firstRainPt?.timeIso ?? null,
                  hoursUntilPeak: peakPt ? peakPt.hoursFromNow : null,
                  peakHourIso: peakPt?.timeIso ?? null,
                  peakRateMmH: peakPt?.precipMmH ?? 0,
                  accum24hMm: Number(
                    upcoming72h
                      .slice(0, 24)
                      .reduce((a, h) => a + h.precipMmH, 0)
                      .toFixed(1)
                  ),
                  accum48hMm: Number(
                    upcoming48h.reduce((a, h) => a + h.precipMmH, 0).toFixed(1)
                  ),
                  accum72hMm: Number(
                    upcoming72h.reduce((a, h) => a + h.precipMmH, 0).toFixed(1)
                  ),
                  maxProb48h: upcoming48h.reduce(
                    (m, h) => Math.max(m, h.probPct),
                    0
                  ),
                },
              };
            }
          }
        } catch (err) {
          if (controller.signal.aborted || gen !== rainGenRef.current) return;
          if (err instanceof DOMException && err.name === 'AbortError') return;
          // Keep server payload; UI will show Pronóstico s/d when hourlyForecast is empty
        }
      }

      if (gen !== rainGenRef.current || controller.signal.aborted) return;
      setRainData(nextData);
    } catch (err) {
      if (controller.signal.aborted || gen !== rainGenRef.current) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setRainError(
        err instanceof Error
          ? err.message
          : 'No se pudo consultar lluvias DMH Paraguay'
      );
    } finally {
      if (gen === rainGenRef.current) {
        setRainLoading(false);
      }
    }
  }, [district.lat, district.lon, district.department]);

  useEffect(() => {
    if (loadedDataDistrictIdRef.current !== district.id) {
      loadedDataDistrictIdRef.current = district.id;
      setWaterwaysData(null);
      setDistrictFeature(null);
      setSelectedCrossingId(null);
      setSelectedWaterwayKey(null);
      setActivePopup(null);
      setWaterwayPopupLatLng(null);
      setShowContributionMethodModal(false);
      setShowAllContributions(false);
      setWwError(null);
      setRainData(null);
      setRainError(null);
      setWwLoading(true);
      setRainLoading(true);
    }
    loadDistrictAndWaterways();
    loadDmhRainfall();
    return () => {
      wwGenRef.current += 1;
      rainGenRef.current += 1;
      wwAbortRef.current?.abort();
      rainAbortRef.current?.abort();
    };
  }, [district.id, loadDistrictAndWaterways, loadDmhRainfall]);

  // Filter waterways & crossings strictly to those inside or touching the selected district
  const districtWaterways = useMemo(() => {
    if (!waterwaysData) return [];
    return waterwaysData.waterways.filter(
      (ww) =>
        isInsideActiveDistrict(ww.midLat, ww.midLon) ||
        ww.vertices.some((v) => isInsideActiveDistrict(v.lat, v.lon))
    );
  }, [waterwaysData, isInsideActiveDistrict]);

  const districtCrossings = useMemo(() => {
    if (!waterwaysData) return [];
    return waterwaysData.crossings.filter((c) =>
      isInsideActiveDistrict(c.lat, c.lon)
    );
  }, [waterwaysData, isInsideActiveDistrict]);

  const filteredCounts = useMemo(() => {
    const rios = districtWaterways.filter((w) => w.category === 'rio').length;
    const arroyos = districtWaterways.filter((w) => w.category === 'arroyo').length;
    const riachuelos = districtWaterways.filter(
      (w) => w.category === 'riachuelo'
    ).length;
    const puentes = districtCrossings.filter((c) => c.kind === 'puente-vial').length;
    const confluencias = districtCrossings.filter(
      (c) => c.kind === 'confluencia'
    ).length;
    return {
      rios,
      arroyos,
      riachuelos,
      puentes,
      confluencias,
      totalCruces: districtCrossings.length,
      totalCauces: districtWaterways.length,
    };
  }, [districtWaterways, districtCrossings]);

  // Unified live / simulated rainfall inputs (river discharge & crest derive from tributaryStats)
  const rainSimInputs = useMemo(() => {
    const summary = rainData?.rainSummary;
    const livePeakRate = summary?.peakRateMmH ?? 0;
    const antecedentRainMm =
      (summary?.deptLiveRainMaxMm ?? 0) + (summary?.nearestEmaRainMm ?? 0);
    const liveRateMmH = Math.max(livePeakRate, antecedentRainMm > 2 ? 6 : 0);
    const nasa7dMm = rainData?.nasaRain?.available ? rainData.nasaRain.accum7dMm : 0;

    const activeRateMmH =
      rainScenario === 'live'
        ? liveRateMmH
        : rainScenario === 'sim'
          ? simIntensityMmH
          : rainScenario;

    const isSimMode = rainScenario !== 'live';
    const simulatedAccumMm =
      rainScenario === 'live' ? 0 : activeRateMmH * simDurationHours;
    const effectiveAntecedentMm =
      antecedentRainMm + nasa7dMm * 0.35 + simulatedAccumMm * 0.55;

    return {
      activeRateMmH: Number(activeRateMmH.toFixed(1)),
      liveRateMmH: Number(liveRateMmH.toFixed(1)),
      antecedentRainMm,
      simulatedAccumMm: Number(simulatedAccumMm.toFixed(1)),
      effectiveAntecedentMm: Number(effectiveAntecedentMm.toFixed(1)),
      isSimMode,
      isDryLive: rainScenario === 'live' && liveRateMmH < 0.25,
    };
  }, [rainData, rainScenario, simIntensityMmH, simDurationHours]);

  // Estimate flood-crest contribution for each aggregated tributary (Rational Method + Hack's law)
  // and derive the updated receiving-river discharge & simulated crest rise automatically.
  const tributaryStats = useMemo(() => {
    const isDryReference =
      rainScenario === 'live' && rainSimInputs.activeRateMmH < 0.25;
    const effectiveRateMmH = isDryReference
      ? 20
      : rainSimInputs.activeRateMmH;

    const effectiveAntecedentMm = rainSimInputs.effectiveAntecedentMm;
    const isSimulatedStorm = rainScenario !== 'live';
    // Smooth logarithmic saturation across 1–12 h so the slider never clamps early
    const durationNorm = isSimulatedStorm
      ? Math.log1p(simDurationHours) / Math.log1p(12)
      : 0;
    const antecedentNorm = Math.min(1, effectiveAntecedentMm / 280);
    const wetnessBoost = isSimulatedStorm
      ? 0.06 + antecedentNorm * 0.16 + durationNorm * 0.24
      : Math.min(0.28, effectiveAntecedentMm * 0.003);
    const durationPeakFactor = isSimulatedStorm
      ? 1 + (simDurationHours - 1) * 0.032
      : 1;

    // Group waterways by normalized (category + name) so split OSM ways merge cleanly
    const grouped = new Map<
      string,
      {
        key: string;
        name: string;
        category: WaterwayCategory;
        waterwayIds: string[];
        segmentCount: number;
        totalLengthKm: number;
        slopeSum: number;
        minLat: number;
        maxLat: number;
        minLon: number;
        maxLon: number;
        longestLen: number;
        anchorLat: number;
        anchorLon: number;
        isUnnamedGroup: boolean;
      }
    >();

    for (const ww of districtWaterways) {
      const unnamed = isUnnamedWaterway(ww.name);
      const key = getWaterwayGroupKey(ww.category, ww.name);
      const displayName = getWaterwayDisplayName(ww.category, ww.name);
      const terr = sampleCachedTerrariumElevation(ww.midLat, ww.midLon, 12);
      const slopeDeg = terr
        ? terr.slopeDeg
        : sampleDistrictSlopeDeg(ww.midLat, ww.midLon, district);

      let minLat = ww.midLat;
      let maxLat = ww.midLat;
      let minLon = ww.midLon;
      let maxLon = ww.midLon;
      for (const v of ww.vertices) {
        if (v.lat < minLat) minLat = v.lat;
        if (v.lat > maxLat) maxLat = v.lat;
        if (v.lon < minLon) minLon = v.lon;
        if (v.lon > maxLon) maxLon = v.lon;
      }

      const existing = grouped.get(key);
      if (!existing) {
        grouped.set(key, {
          key,
          name: displayName,
          category: ww.category,
          waterwayIds: [ww.id],
          segmentCount: 1,
          totalLengthKm: Math.max(0.05, ww.lengthKm),
          slopeSum: slopeDeg,
          minLat,
          maxLat,
          minLon,
          maxLon,
          longestLen: ww.lengthKm,
          anchorLat: ww.midLat,
          anchorLon: ww.midLon,
          isUnnamedGroup: unnamed,
        });
      } else {
        existing.waterwayIds.push(ww.id);
        existing.segmentCount += 1;
        existing.totalLengthKm += Math.max(0.05, ww.lengthKm);
        existing.slopeSum += slopeDeg;
        if (minLat < existing.minLat) existing.minLat = minLat;
        if (maxLat > existing.maxLat) existing.maxLat = maxLat;
        if (minLon < existing.minLon) existing.minLon = minLon;
        if (maxLon > existing.maxLon) existing.maxLon = maxLon;
        if (ww.lengthKm > existing.longestLen) {
          existing.longestLen = ww.lengthKm;
          existing.anchorLat = ww.midLat;
          existing.anchorLon = ww.midLon;
        }
      }
    }

    // Count crossings associated with each grouped waterway key
    const crossingCountByKey = new Map<string, number>();
    for (const c of districtCrossings) {
      const k = getWaterwayGroupKey(c.waterwayCategory, c.waterwayName);
      crossingCountByKey.set(k, (crossingCountByKey.get(k) ?? 0) + 1);
    }

    const rawTributaries: TributaryContribution[] = [];
    const receivingRivers: Array<{
      key: string;
      name: string;
      totalLengthKm: number;
      segmentCount: number;
      crossingCount: number;
      anchorLat: number;
      anchorLon: number;
      bounds: [[number, number], [number, number]];
    }> = [];

    for (const g of grouped.values()) {
      const bounds: [[number, number], [number, number]] = [
        [g.minLat, g.minLon],
        [g.maxLat, g.maxLon],
      ];
      if (g.category === 'rio') {
        receivingRivers.push({
          key: g.key,
          name: g.name,
          totalLengthKm: Number(g.totalLengthKm.toFixed(2)),
          segmentCount: g.segmentCount,
          crossingCount: crossingCountByKey.get(g.key) ?? 0,
          anchorLat: g.anchorLat,
          anchorLon: g.anchorLon,
          bounds,
        });
        continue;
      }

      const avgSlopeDeg = g.slopeSum / Math.max(1, g.segmentCount);
      const lengthForHack = Math.max(0.15, g.totalLengthKm);
      const kCat = g.category === 'arroyo' ? 0.85 : 0.38;
      // Hack's law proxy: A ≈ k * L^1.35 (clamped to local sub-catchment range)
      const areaKm2 = Math.min(280, Math.max(0.15, kCat * Math.pow(lengthForHack, 1.35)));
      const baseC = g.category === 'arroyo' ? 0.36 : 0.42;
      const slopeBoost = Math.min(0.08, avgSlopeDeg * 0.012);
      const runoffCoeff = Math.min(0.92, Math.max(0.32, baseC + wetnessBoost + slopeBoost));
      // Standard Rational Method adjusted by sustained storm duration
      const dischargeM3s =
        ((runoffCoeff * effectiveRateMmH * areaKm2) / 3.6) * durationPeakFactor;

      rawTributaries.push({
        key: g.key,
        name: g.name,
        category: g.category,
        segmentCount: g.segmentCount,
        waterwayIds: g.waterwayIds,
        totalLengthKm: Number(g.totalLengthKm.toFixed(2)),
        areaKm2: Number(areaKm2.toFixed(2)),
        avgSlopeDeg: Number(avgSlopeDeg.toFixed(1)),
        runoffCoeff: Number(runoffCoeff.toFixed(2)),
        dischargeM3s: Number(dischargeM3s.toFixed(2)),
        sharePct: 0,
        stageImpactCm: 0,
        crossingCount: crossingCountByKey.get(g.key) ?? 0,
        anchorLat: g.anchorLat,
        anchorLon: g.anchorLon,
        bounds,
        isUnnamedGroup: g.isUnnamedGroup,
      });
    }

    const totalDischargeM3s = rawTributaries.reduce((sum, t) => sum + t.dischargeM3s, 0);
    const glofasQ = liveHydro?.glofasDischargeM3s ?? null;
    const hasGlofas = typeof glofasQ === 'number' && Number.isFinite(glofasQ) && glofasQ > 10;
    const riverBaseDischargeM3s = hasGlofas ? glofasQ : 2200;
    const riverFlowSource = hasGlofas ? 'GloFAS v4' : 'Referencia cauce';

    // Only add runoff to active river discharge when simulating or live rain is actually falling
    const activeRiverDeltaQ = isDryReference ? 0 : totalDischargeM3s;
    const effectiveRiverDischargeM3s = riverBaseDischargeM3s + activeRiverDeltaQ;
    const dischargeDeltaPct =
      riverBaseDischargeM3s > 0
        ? (activeRiverDeltaQ / riverBaseDischargeM3s) * 100
        : 0;

    // Power-law rating curve: Δh (cm) = 380 * ((1 + ΣQ_trib / Q_base)^0.6 - 1)
    const runoffStageCm =
      totalDischargeM3s > 0
        ? 380 *
          (Math.pow(1 + totalDischargeM3s / Math.max(50, riverBaseDischargeM3s), 0.6) - 1)
        : 0;
    const totalStageImpactCm =
      runoffStageCm > 0 ? Math.min(450, Number(runoffStageCm.toFixed(1))) : 0;
    const simulatedRiverRiseM = isDryReference
      ? 0
      : Math.min(4.5, Number((totalStageImpactCm / 100).toFixed(2)));

    const avgRunoffCoeff =
      rawTributaries.length > 0
        ? rawTributaries.reduce((sum, t) => sum + t.runoffCoeff, 0) / rawTributaries.length
        : 0.45;

    const tributaries = rawTributaries
      .map((t) => {
        const sharePct =
          totalDischargeM3s > 0 ? (t.dischargeM3s / totalDischargeM3s) * 100 : 0;
        const stageImpactCm =
          totalDischargeM3s > 0 ? totalStageImpactCm * (sharePct / 100) : 0;
        return {
          ...t,
          sharePct: Number(sharePct.toFixed(1)),
          stageImpactCm: Number(stageImpactCm.toFixed(1)),
        };
      })
      .sort((a, b) => b.dischargeM3s - a.dischargeM3s);

    const byKey = new Map<string, TributaryContribution>();
    for (const t of tributaries) byKey.set(t.key, t);

    receivingRivers.sort((a, b) => b.totalLengthKm - a.totalLengthKm);

    return {
      tributaries,
      receivingRivers,
      byKey,
      totalDischargeM3s: Number(totalDischargeM3s.toFixed(1)),
      activeRiverDeltaQ: Number(activeRiverDeltaQ.toFixed(1)),
      dischargeDeltaPct: Number(dischargeDeltaPct.toFixed(1)),
      totalStageImpactCm,
      runoffStageCm: Number(runoffStageCm.toFixed(1)),
      effectiveRateMmH: Number(effectiveRateMmH.toFixed(1)),
      effectiveAntecedentMm: Number(effectiveAntecedentMm.toFixed(1)),
      wetnessBoost: Number(wetnessBoost.toFixed(2)),
      avgRunoffCoeff: Number(avgRunoffCoeff.toFixed(2)),
      riverBaseDischargeM3s: Math.round(riverBaseDischargeM3s),
      effectiveRiverDischargeM3s: Math.round(effectiveRiverDischargeM3s),
      riverRiseM: simulatedRiverRiseM,
      riverFlowSource,
      isDryReference,
    };
  }, [
    districtWaterways,
    districtCrossings,
    district,
    rainScenario,
    simDurationHours,
    rainSimInputs,
    liveHydro?.glofasDischargeM3s,
    terrariumVersion,
  ]);

  const effectiveSimParams = useMemo(() => {
    const riverRiseM = tributaryStats.riverRiseM;
    const effectiveRiverLevelM = riverBaselineM + riverRiseM;
    return {
      ...rainSimInputs,
      riverRiseM,
      effectiveRiverLevelM: Number(effectiveRiverLevelM.toFixed(2)),
    };
  }, [rainSimInputs, tributaryStats.riverRiseM, riverBaselineM]);

  // Compute Time-to-Impact for crossings + key district sectors
  const impactTargets: EnrichedImpactTarget[] = useMemo(() => {
    const summary = rainData?.rainSummary;
    const liveAccum24 = summary?.accum24hMm ?? 0;
    const effectiveRateMmH = effectiveSimParams.activeRateMmH;
    const effectiveAntecedentMm = effectiveSimParams.effectiveAntecedentMm;
    const effectiveRiverLevelM = effectiveSimParams.effectiveRiverLevelM;
    const riverRiseM = effectiveSimParams.riverRiseM;

    const effectiveOnsetHours =
      rainScenario === 'live' && riverRiseM <= 0.05
        ? summary?.hoursUntilRainStart ?? null
        : 0; // simulation starts immediately

    // River surge modifier if DMH gauge is already in Alerta / Crítico or simulation drives a crest
    const dmhAlertFactor =
      liveHydro?.dmhAlertStatus === 'Crítico' || riverRiseM >= 2.2
        ? 0.55
        : liveHydro?.dmhAlertStatus === 'Alerta' || riverRiseM >= 1.0
          ? 0.75
          : 1.0;

    // Antecedent moisture saturation reduces runoff delay
    const soilWetnessFactor = Math.max(
      0.5,
      1 - Math.min(0.5, effectiveAntecedentMm * 0.008)
    );

    const computeTiming = (
      elevM: number,
      slopeDeg: number,
      category: WaterwayCategory | 'sector'
    ) => {
      const heightAboveRiverM = elevM - effectiveRiverLevelM;

      // Hydrological concentration & drainage threshold (hours from rain start to local impact)
      const catMultiplier =
        category === 'riachuelo'
          ? 0.65
          : category === 'arroyo'
            ? 0.95
            : category === 'sector'
              ? 1.25
              : 2.8; // main river takes longer unless backwater/flash rain occurs

      const slopeSpeedFactor = Math.max(0.7, 1.15 - slopeDeg * 0.04);
      const rateFactor = Math.max(0.35, 18 / Math.max(4, effectiveRateMmH));
      const marginFactor = Math.max(0.35, (heightAboveRiverM + 2.5) / 8);

      const methodology = {
        effectiveRateMmH: Number(effectiveRateMmH.toFixed(1)),
        effectiveAntecedentMm: Number(effectiveAntecedentMm.toFixed(1)),
        catMultiplier,
        rateFactor: Number(rateFactor.toFixed(2)),
        marginFactor: Number(marginFactor.toFixed(2)),
        slopeSpeedFactor: Number(slopeSpeedFactor.toFixed(2)),
        soilWetnessFactor: Number(soilWetnessFactor.toFixed(2)),
        dmhAlertFactor,
        scenarioMode: rainScenario,
      };

      if (effectiveOnsetHours === null || effectiveRateMmH < 0.25) {
        return {
          heightAboveRiverM,
          rainOnsetHours: null,
          runoffDelayHours: 0,
          totalImpactHours: null,
          impactLabel:
            liveAccum24 > 0
              ? `Lluvia leve (${liveAccum24.toFixed(1)} mm/24h)`
              : 'Sin lluvia significativa (48h)',
          severity: 'Estable' as const,
          methodology,
        };
      }

      const runoffDelayHours = Number(
        Math.max(
          0.25,
          catMultiplier *
            rateFactor *
            marginFactor *
            slopeSpeedFactor *
            soilWetnessFactor *
            dmhAlertFactor
        ).toFixed(2)
      );

      const totalImpactHours = Number(
        (effectiveOnsetHours + runoffDelayHours).toFixed(2)
      );

      // High-elevation ridges (> +18 m above river) only suffer flash street runoff if intensity >= 25 mm/h
      if (heightAboveRiverM > 22 && effectiveRateMmH < 25) {
        return {
          heightAboveRiverM,
          rainOnsetHours: effectiveOnsetHours,
          runoffDelayHours,
          totalImpactHours: null,
          impactLabel: 'Cota alta (solo escorrentía pluvial)',
          severity: 'Estable' as const,
          methodology,
        };
      }

      let severity: EnrichedImpactTarget['severity'] = 'Monitoreo';
      if (totalImpactHours <= 2.5) severity = 'Inmediato';
      else if (totalImpactHours <= 8) severity = 'Corto plazo';

      return {
        heightAboveRiverM,
        rainOnsetHours: effectiveOnsetHours,
        runoffDelayHours,
        totalImpactHours,
        impactLabel: `En ${formatHoursMinutes(totalImpactHours)}`,
        severity,
        methodology,
      };
    };

    const items: EnrichedImpactTarget[] = [];

    for (const c of districtCrossings) {
      const terr = sampleCachedTerrariumElevation(c.lat, c.lon, 12);
      const elevM = terr ? terr.elevM : sampleDistrictElevation(c.lat, c.lon, district);
      const slopeDeg = terr
        ? terr.slopeDeg
        : sampleDistrictSlopeDeg(c.lat, c.lon, district);
      const timing = computeTiming(elevM, slopeDeg, c.waterwayCategory);

      items.push({
        id: c.id,
        name: c.title,
        kindLabel:
          c.kind === 'puente-vial' ? 'Cruce Vial / Puente' : 'Confluencia',
        waterwayLabel: `${CATEGORY_META[c.waterwayCategory].label}: ${c.waterwayName}`,
        category: c.waterwayCategory,
        lat: c.lat,
        lon: c.lon,
        elevM,
        slopeDeg,
        ...timing,
      });
    }

    // Add Asunción named sectors or synthetic cardinal district zones when Asunción or when crossings are sparse
    if (district.id === 'asuncion') {
      for (const lm of ASUNCION_LANDMARKS.filter((l) => l.id !== 'lambare-buffer')) {
        const terr = sampleCachedTerrariumElevation(lm.lat, lm.lon, 12);
        const elevM = terr ? terr.elevM : lm.elevationM;
        const slopeDeg = terr ? terr.slopeDeg : 1.5;
        const timing = computeTiming(elevM, slopeDeg, 'sector');
        items.push({
          id: `sector-${lm.id}`,
          name: lm.name,
          kindLabel: 'Región / Barrio',
          waterwayLabel: lm.zone,
          category: 'sector',
          lat: lm.lat,
          lon: lm.lon,
          elevM,
          slopeDeg,
          ...timing,
        });
      }
    } else if (items.length < 4) {
      // Sample 4 cardinal zones inside district
      const offsets = [
        {id: 'norte', label: `Sector Norte · ${district.name}`, dLat: 0.025, dLon: 0},
        {id: 'sur', label: `Sector Sur · ${district.name}`, dLat: -0.025, dLon: 0},
        {id: 'este', label: `Sector Este · ${district.name}`, dLat: 0, dLon: 0.025},
        {id: 'oeste', label: `Sector Oeste · ${district.name}`, dLat: 0, dLon: -0.025},
      ];
      for (const z of offsets) {
        const lat = district.lat + z.dLat;
        const lon = district.lon + z.dLon;
        const terr = sampleCachedTerrariumElevation(lat, lon, 12);
        const elevM = terr ? terr.elevM : sampleDistrictElevation(lat, lon, district);
        const slopeDeg = terr
          ? terr.slopeDeg
          : sampleDistrictSlopeDeg(lat, lon, district);
        const timing = computeTiming(elevM, slopeDeg, 'sector');
        items.push({
          id: `sector-${z.id}`,
          name: z.label,
          kindLabel: 'Sector Distrital',
          waterwayLabel: district.riverSystem,
          category: 'sector',
          lat,
          lon,
          elevM,
          slopeDeg,
          ...timing,
        });
      }
    }

    items.sort((a, b) => {
      if (a.totalImpactHours !== null && b.totalImpactHours !== null) {
        return a.totalImpactHours - b.totalImpactHours;
      }
      if (a.totalImpactHours !== null) return -1;
      if (b.totalImpactHours !== null) return 1;
      return a.heightAboveRiverM - b.heightAboveRiverM;
    });

    return items;
  }, [
    districtCrossings,
    district,
    rainData,
    rainScenario,
    effectiveSimParams,
    liveHydro?.dmhAlertStatus,
    terrariumVersion,
  ]);

  // Orient waterway polylines downhill using cached DEM so animated water flows toward the river
  const orientedWaterways = useMemo(() => {
    return districtWaterways.map((ww) => {
      const verts = ww.vertices;
      if (verts.length < 2) {
        return {
          ...ww,
          flowLatLngs: verts.map((v) => [v.lat, v.lon] as [number, number]),
        };
      }
      const first = verts[0];
      const last = verts[verts.length - 1];
      const firstElev =
        sampleCachedTerrariumElevation(first.lat, first.lon, 12)?.elevM ??
        sampleDistrictElevation(first.lat, first.lon, district);
      const lastElev =
        sampleCachedTerrariumElevation(last.lat, last.lon, 12)?.elevM ??
        sampleDistrictElevation(last.lat, last.lon, district);
      const ordered = lastElev > firstElev + 0.4 ? [...verts].reverse() : verts;
      return {
        ...ww,
        flowLatLngs: ordered.map((v) => [v.lat, v.lon] as [number, number]),
      };
    });
  }, [districtWaterways, district, terrariumVersion]);

  const crossingById = useMemo(
    () => new Map(districtCrossings.map((c) => [c.id, c])),
    [districtCrossings]
  );

  // Stop playback when tab hides, flood layer closes, or district switches
  useEffect(() => {
    if (!isVisible || !showFloodFlowLayer || !showTopoFloodMask) {
      setIsPlayingAdvance(false);
    }
  }, [isVisible, showFloodFlowLayer, showTopoFloodMask]);

  useEffect(() => {
    setIsPlayingAdvance(false);
    setSimProgressPct(100);
  }, [district.id]);

  // Smooth river advance timeline playback (steps synchronously via cached DEM tiles)
  useEffect(() => {
    if (!isPlayingAdvance) return;
    const timer = window.setInterval(() => {
      setSimProgressPct((prev) => {
        if (prev >= 100) {
          setIsPlayingAdvance(false);
          return 100;
        }
        return Math.min(100, prev + 10);
      });
    }, 520);
    return () => window.clearInterval(timer);
  }, [isPlayingAdvance]);

  // District coastal defenses matching Mapa y Riesgo (real OSM axes)
  const districtDefenses = useMemo(
    () => COASTAL_DEFENSES.filter((d) => d.districtIds.includes(district.id)),
    [district.id]
  );

  // Compute padded bbox + fast zone mask matching Mapa y Riesgo topographic BFS engine
  const simBbox = useMemo<[number, number, number, number]>(() => {
    let south = 90;
    let north = -90;
    let west = 180;
    let east = -180;

    if (districtFeature) {
      const coords =
        districtFeature.geometry.type === 'Polygon'
          ? districtFeature.geometry.coordinates.flat()
          : districtFeature.geometry.coordinates.flat(2);
      for (const pt of coords) {
        const [lon, lat] = pt;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
        if (lon < west) west = lon;
        if (lon > east) east = lon;
      }
    } else {
      for (const pt of fallbackBoundary) {
        if (pt.lat < south) south = pt.lat;
        if (pt.lat > north) north = pt.lat;
        if (pt.lon < west) west = pt.lon;
        if (pt.lon > east) east = pt.lon;
      }
    }

    if (!Number.isFinite(south) || south >= north || west >= east) {
      return [
        district.lon - 0.08,
        district.lat - 0.08,
        district.lon + 0.08,
        district.lat + 0.08,
      ];
    }

    // Add ~2.5 km buffer so main rivers touching district edges propagate cleanly
    const padLat = 0.022;
    const padLon = 0.024;
    // Clamp span for ultra-large Chaco districts so DEM resolution stays crisp on the urban area
    const maxHalfLat = 0.24;
    const maxHalfLon = 0.26;
    return [
      Math.max(district.lon - maxHalfLon, west - padLon),
      Math.max(district.lat - maxHalfLat, south - padLat),
      Math.min(district.lon + maxHalfLon, east + padLon),
      Math.min(district.lat + maxHalfLat, north + padLat),
    ];
  }, [districtFeature, fallbackBoundary, district.lat, district.lon]);

  const classifySimZone = useCallback(
    (lat: number, lon: number): 0 | 1 | 2 => {
      if (isInsideActiveDistrict(lat, lon)) return 1;
      const [bw, bs, be, bn] = simBbox;
      if (lon >= bw && lon <= be && lat >= bs && lat <= bn) return 2;
      return 0;
    },
    [isInsideActiveDistrict, simBbox]
  );

  // Lazy DEM zone mask & hydrated grid (only built when flood/topo layer is actually used)
  const shouldComputeTopoSim = isVisible && showFloodFlowLayer && showTopoFloodMask;

  const simDemZoneMask = useMemo(() => {
    if (!shouldComputeTopoSim) return null;
    return buildDemZoneMask(simBbox, classifySimZone, 176);
  }, [shouldComputeTopoSim, simBbox, classifySimZone]);

  const simDemGrid = useMemo(() => {
    if (!simDemZoneMask) return null;
    void terrariumVersion;
    return hydrateDemSpatialGrid(simDemZoneMask, 12);
  }, [simDemZoneMask, terrariumVersion]);

  const simDefenseBarrierArr = useMemo(() => {
    if (!simDemGrid || !respectCoastalDefenses || districtDefenses.length === 0) {
      return null;
    }
    return rasterizeCoastalDefensesToGrid(
      simDemGrid,
      districtDefenses,
      district.riverBaselineM
    );
  }, [simDemGrid, respectCoastalDefenses, districtDefenses, district.riverBaselineM]);

  const simBaseWaterLevelM = useMemo(
    () =>
      resolveBaseRiverLevelM(
        district,
        riverBaselineM,
        liveHydro?.dmhEstimatedWaterMsnm
      ),
    [district, riverBaselineM, liveHydro?.dmhEstimatedWaterMsnm]
  );

  const simWaterwayInputs = useMemo<SimWaterwayInput[]>(() => {
    if (!shouldComputeTopoSim) return [];
    const isDry = tributaryStats.isDryReference;
    return districtWaterways.map((ww) => {
      const k = getWaterwayGroupKey(ww.category, ww.name);
      const trib = tributaryStats.byKey.get(k);
      // Scale segment discharge proportionally to length share inside grouped tributary
      const q =
        ww.category === 'rio'
          ? 0
          : isDry && rainScenario === 'live'
            ? 0
            : trib
              ? trib.dischargeM3s * Math.min(1, ww.lengthKm / Math.max(0.2, trib.totalLengthKm))
              : 0;
      return {
        id: ww.id,
        name: ww.name,
        category: ww.category,
        vertices: ww.vertices,
        dischargeM3s: q,
      };
    });
  }, [shouldComputeTopoSim, districtWaterways, tributaryStats, rainScenario]);

  const simRiverSeeds = useMemo(
    () => extractRiverSeedCoords(district, simWaterwayInputs, 120),
    [district, simWaterwayInputs]
  );

  // Cached base river BFS (does NOT re-run when scrubbing simProgressPct)
  const simBaseBfsCache = useMemo(() => {
    if (!simDemGrid || simDemGrid.validDemZoneCells === 0) return null;
    return runHydraulicFloodBfs(
      simDemGrid,
      simBaseWaterLevelM,
      district.riverBaselineM + 1.0,
      simRiverSeeds,
      {
        targetLevelAt: buildRiverSlopeTargetFn(district, simBaseWaterLevelM, true),
        defenseBarrierArr: simDefenseBarrierArr,
        computeHand: false,
      }
    );
  }, [simDemGrid, simBaseWaterLevelM, district, simRiverSeeds, simDefenseBarrierArr]);

  // Combined river rise + terrain-clipped arroyo contributions simulation
  const riverAdvanceSim = useMemo<RiverAdvanceSimulationResult | null>(() => {
    if (!shouldComputeTopoSim || !simDemGrid) return null;
    return runRiverAdvanceSimulation({
      grid: simDemGrid,
      district,
      baseWaterLevelM: simBaseWaterLevelM,
      totalRiverRiseM: tributaryStats.riverRiseM,
      progressPct: simProgressPct,
      waterways: simWaterwayInputs,
      riverSeedCoords: simRiverSeeds,
      includeTributaries: includeTributaryOverflow,
      includeDefenses: respectCoastalDefenses,
      baseBfsCache: simBaseBfsCache,
      defenseBarrierCache: simDefenseBarrierArr,
    });
  }, [
    shouldComputeTopoSim,
    simDemGrid,
    district,
    simBaseWaterLevelM,
    tributaryStats.riverRiseM,
    simProgressPct,
    simWaterwayInputs,
    simRiverSeeds,
    includeTributaryOverflow,
    respectCoastalDefenses,
    simBaseBfsCache,
    simDefenseBarrierArr,
  ]);

  // Recreate Leaflet map cleanly whenever tab becomes visible or layout mode toggles
  useEffect(() => {
    if (!isVisible) {
      setIsMapFullscreen(false);
      return;
    }
    const container = mapContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let initRafId = 0;
    let resizeRafId = 0;
    let ro: ResizeObserver | null = null;
    let map: L.Map | null = null;

    const mountFreshMap = () => {
      if (cancelled || map) return;
      if (container.clientWidth === 0 || container.clientHeight === 0) {
        initRafId = requestAnimationFrame(mountFreshMap);
        return;
      }

      const saved =
        savedViewRef.current && savedViewRef.current.districtId === district.id
          ? savedViewRef.current
          : null;

      map = L.map(container, {
        center: saved ? saved.center : [district.lat, district.lon],
        zoom: saved ? saved.zoom : 12,
        zoomControl: true,
        fadeAnimation: false,
      });

      const topoFloodPane = map.createPane('topoFloodPane');
      topoFloodPane.style.zIndex = '340';
      topoFloodPane.style.pointerEvents = 'none';

      const floodPane = map.createPane('floodPane');
      floodPane.style.zIndex = '355';
      floodPane.style.pointerEvents = 'none';

      const flowPane = map.createPane('flowPane');
      flowPane.style.zIndex = '430';
      flowPane.style.pointerEvents = 'none';

      const boundaryGroup = L.layerGroup().addTo(map);
      const riverAdvanceLayer = new RiverAdvanceOverlayLayer(
        {
          enabled: false,
          simResult: null,
          showIsolatedDepressions: false,
          opacity: 0.88,
        },
        {
          pane: 'topoFloodPane',
          maxNativeZoom: 12,
          maxZoom: 19,
          updateWhenIdle: false,
          keepBuffer: 2,
        }
      ).addTo(map);
      const floodGroup = L.layerGroup().addTo(map);
      const waterwayGroup = L.layerGroup().addTo(map);
      const flowGroup = L.layerGroup().addTo(map);
      const crossingGroup = L.layerGroup().addTo(map);

      mapRef.current = map;
      boundaryLayerRef.current = boundaryGroup;
      riverAdvanceLayerRef.current = riverAdvanceLayer;
      floodLayerRef.current = floodGroup;
      waterwayLayerRef.current = waterwayGroup;
      flowLayerRef.current = flowGroup;
      crossingLayerRef.current = crossingGroup;
      lastDistrictIdRef.current = saved ? district.id : '';
      pendingFitRef.current = !saved;

      ro = new ResizeObserver(() => {
        if (resizeRafId) cancelAnimationFrame(resizeRafId);
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = 0;
          if (
            !mapRef.current ||
            container.clientWidth === 0 ||
            container.clientHeight === 0
          ) {
            return;
          }
          try {
            mapRef.current.invalidateSize({animate: false, pan: false});
          } catch {
            /* ignore detached map */
          }
        });
      });
      ro.observe(container);

      setMapVersion((v) => v + 1);
    };

    mountFreshMap();

    return () => {
      cancelled = true;
      if (initRafId) cancelAnimationFrame(initRafId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      ro?.disconnect();
      if (map) {
        try {
          const size = map.getSize();
          if (size.x > 0 && size.y > 0) {
            const c = map.getCenter();
            savedViewRef.current = {
              districtId: district.id,
              center: [c.lat, c.lng],
              zoom: map.getZoom(),
            };
          }
        } catch {
          /* ignore */
        }
        map.remove();
      }
      mapRef.current = null;
      baseTileRef.current = null;
      boundaryLayerRef.current = null;
      riverAdvanceLayerRef.current = null;
      floodLayerRef.current = null;
      flowLayerRef.current = null;
      waterwayLayerRef.current = null;
      crossingLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, simplified, isMapFullscreen]);

  // Switch basemap reliably (Esri World Street Map for Vial, Esri World Imagery for Satélite)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseTileRef.current) {
      map.removeLayer(baseTileRef.current);
      baseTileRef.current = null;
    }
    const url =
      basemap === 'osm'
        ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}'
        : 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    const attr =
      basemap === 'osm'
        ? '© Esri · OpenStreetMap contributors'
        : 'Imágenes: Esri World Imagery';
    const layer = L.tileLayer(url, {
      maxNativeZoom: 18,
      maxZoom: 19,
      attribution: attr,
      detectRetina: false,
      opacity: 1,
      zIndex: 1,
    }).addTo(map);
    layer.bringToBack();
    baseTileRef.current = layer;
  }, [basemap, mapVersion]);

  // Draw district boundary & recenter when district changes
  useEffect(() => {
    const map = mapRef.current;
    const group = boundaryLayerRef.current;
    if (!map || !group) return;
    group.clearLayers();

    let bounds: L.LatLngBounds | null = null;
    if (districtFeature) {
      const geoLayer = L.geoJSON(districtFeature, {
        style: {
          color: '#0f172a',
          weight: 2,
          dashArray: '6 4',
          fillColor: '#0284c7',
          fillOpacity: 0.04,
        },
      }).addTo(group);
      bounds = geoLayer.getBounds();
    } else {
      const poly = L.polygon(
        fallbackBoundary.map((p) => [p.lat, p.lon] as [number, number]),
        {
          color: '#0f172a',
          weight: 2,
          dashArray: '6 4',
          fillColor: '#0284c7',
          fillOpacity: 0.04,
        }
      ).addTo(group);
      bounds = poly.getBounds();
    }

    districtBoundsRef.current = bounds;
    const large =
      bounds !== null &&
      bounds.isValid() &&
      (bounds.getNorth() - bounds.getSouth() > 0.35 ||
        bounds.getEast() - bounds.getWest() > 0.35);
    setIsLargeDistrict(large);

    if (lastDistrictIdRef.current !== district.id) {
      lastDistrictIdRef.current = district.id;
      setFocusScope('city');
      pendingFitRef.current = true;
      if (
        isVisible &&
        mapContainerRef.current &&
        mapContainerRef.current.clientWidth > 0 &&
        mapContainerRef.current.clientHeight > 0
      ) {
        if (large) {
          map.fitBounds(
            [
              [district.lat - 0.085, district.lon - 0.095],
              [district.lat + 0.085, district.lon + 0.095],
            ],
            {padding: [18, 18], maxZoom: 13, animate: false}
          );
          pendingFitRef.current = false;
        } else if (bounds && bounds.isValid()) {
          map.fitBounds(bounds, {padding: [18, 18], maxZoom: 13, animate: false});
          pendingFitRef.current = false;
        } else {
          map.setView([district.lat, district.lon], 12, {animate: false});
        }
      }
    }
  }, [district, districtFeature, fallbackBoundary, isVisible, mapVersion]);

  // Render Waterways & Crossing Seeds on Map
  useEffect(() => {
    const wwGroup = waterwayLayerRef.current;
    const crGroup = crossingLayerRef.current;
    if (!wwGroup || !crGroup) return;

    wwGroup.clearLayers();
    crGroup.clearLayers();

    const showWaterways = filterMode !== 'cruces';
    if (showWaterways) {
      for (const ww of districtWaterways) {
        if (filterMode !== 'todos' && ww.category !== filterMode) continue;
        const meta = CATEGORY_META[ww.category];
        const groupKey = getWaterwayGroupKey(ww.category, ww.name);
        const trib = tributaryStats.byKey.get(groupKey);
        const isSelectedWw = selectedWaterwayKey === groupKey;
        const latlngs = ww.vertices.map((v) => [v.lat, v.lon] as [number, number]);

        if (isSelectedWw) {
          L.polyline(latlngs, {
            color: '#f59e0b',
            weight: meta.weight + 6,
            opacity: 0.45,
            interactive: false,
          }).addTo(wwGroup);
        }

        const poly = L.polyline(latlngs, {
          color: isSelectedWw ? '#06b6d4' : meta.color,
          weight: isSelectedWw ? meta.weight + 2.2 : meta.weight,
          opacity: isSelectedWw ? 1 : 0.88,
          dashArray: isSelectedWw ? undefined : meta.dash,
          interactive: true,
        });

        const tooltipText =
          ww.category === 'rio'
            ? `${meta.label}: ${ww.name} (${ww.lengthKm} km) · Cauce receptor`
            : trib
              ? `${meta.label}: ${ww.name} (${ww.lengthKm} km) · Aporte: ${trib.sharePct.toFixed(1)}% (+${trib.stageImpactCm.toFixed(1)} cm)`
              : `${meta.label}: ${ww.name} (${ww.lengthKm} km)`;

        poly.bindTooltip(tooltipText, {sticky: true});
        poly.on('click', (ev: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(ev);
          setSelectedWaterwayKey(groupKey);
          setWaterwayPopupLatLng({lat: ev.latlng.lat, lon: ev.latlng.lng});
          setActivePopup('waterway');
          setShowMethodModal(false);
          setShowContributionMethodModal(false);
          const map = mapRef.current;
          if (map) {
            const pt = map.latLngToContainerPoint(ev.latlng);
            setCrossingPopupPixel({x: pt.x, y: pt.y});
          }
        });
        poly.addTo(wwGroup);
      }
    }

    const showCrossings = filterMode === 'todos' || filterMode === 'cruces';
    if (showCrossings) {
      const impactById = new Map(impactTargets.map((t) => [t.id, t]));
      for (const cr of districtCrossings) {
        const target = impactById.get(cr.id);
        const crKey = getWaterwayGroupKey(cr.waterwayCategory, cr.waterwayName);
        const crTrib = tributaryStats.byKey.get(crKey);
        const isSelected = cr.id === selectedCrossingId;
        const color =
          cr.kind === 'confluencia'
            ? '#7c3aed'
            : target?.severity === 'Inmediato'
              ? '#dc2626'
              : target?.severity === 'Corto plazo'
                ? '#ea580c'
                : '#d97706';

        const marker = L.circleMarker([cr.lat, cr.lon], {
          radius: isSelected ? 8 : cr.kind === 'confluencia' ? 6 : 5.5,
          color: '#ffffff',
          weight: isSelected ? 2.5 : 1.5,
          fillColor: color,
          fillOpacity: 0.95,
        });

        const timingNote = target ? ` · ${target.impactLabel}` : '';
        const tribNote = crTrib ? ` · Aporte arroyo: ${crTrib.sharePct.toFixed(1)}%` : '';
        marker.bindTooltip(
          `${cr.kind === 'puente-vial' ? 'Cruce vial' : 'Confluencia'}: ${cr.title}${timingNote}${tribNote}`,
          {direction: 'top'}
        );
        marker.on('click', () => {
          setSelectedCrossingId(cr.id);
          setSelectedWaterwayKey(cr.waterwayCategory === 'rio' ? null : crKey);
          setActivePopup('crossing');
          setShowMethodModal(false);
          setShowContributionMethodModal(false);
          const map = mapRef.current;
          if (map) {
            const pt = map.latLngToContainerPoint([cr.lat, cr.lon]);
            setCrossingPopupPixel({x: pt.x, y: pt.y});
          }
        });
        marker.addTo(crGroup);
      }
    }
  }, [
    districtWaterways,
    districtCrossings,
    filterMode,
    impactTargets,
    selectedCrossingId,
    selectedWaterwayKey,
    tributaryStats,
    mapVersion,
  ]);

  // Sync pixel-accurate topographic river advance & arroyo overflow GridLayer (zero flicker)
  useEffect(() => {
    const layer = riverAdvanceLayerRef.current;
    if (!layer) return;
    layer.updateConfig({
      enabled:
        showFloodFlowLayer &&
        showInundationLayer &&
        showTopoFloodMask &&
        Boolean(riverAdvanceSim?.realDemReady),
      simResult: riverAdvanceSim,
      showIsolatedDepressions,
      opacity: basemap === 'esri' ? 0.9 : 0.78,
    });
  }, [
    showFloodFlowLayer,
    showInundationLayer,
    showTopoFloodMask,
    riverAdvanceSim,
    showIsolatedDepressions,
    basemap,
    mapVersion,
  ]);

  // Render Flood Crest, Stream Inundation Corridors & Animated Water-Flow Direction Layer
  // Uses lightweight corridor fallback ONLY when real DEM tiles are not ready yet.
  useEffect(() => {
    const floodGroup = floodLayerRef.current;
    const flowGroup = flowLayerRef.current;
    if (!floodGroup || !flowGroup) return;

    floodGroup.clearLayers();
    flowGroup.clearLayers();

    if (!showFloodFlowLayer) return;

    const usingRealTopoMask = Boolean(
      showTopoFloodMask && showInundationLayer && riverAdvanceSim?.realDemReady
    );

    const rate = effectiveSimParams.activeRateMmH;
    const rise = effectiveSimParams.riverRiseM * (simProgressPct / 100);
    const flowSpeedClass =
      rate >= 75 || rise >= 3.2
        ? 'water-flow-extreme'
        : rate >= 40 || rise >= 1.8
          ? 'water-flow-fast'
          : rate >= 15 || rise >= 0.7
            ? 'water-flow-med'
            : 'water-flow-slow';
    const intensityNorm = Math.min(1, Math.max(0.2, rate / 90 + rise / 6));
    const showWaterways = filterMode !== 'cruces';

    if (showWaterways) {
      for (const ww of orientedWaterways) {
        if (filterMode !== 'todos' && ww.category !== filterMode) continue;
        if (ww.flowLatLngs.length < 2) continue;
        const groupKey = getWaterwayGroupKey(ww.category, ww.name);
        const trib = tributaryStats.byKey.get(groupKey);

        if (showInundationLayer && !usingRealTopoMask) {
          if (ww.category === 'rio') {
            const outerW = Math.round(18 + rise * 12 + intensityNorm * 16);
            const innerW = Math.round(9 + rise * 6 + intensityNorm * 8);
            L.polyline(ww.flowLatLngs, {
              pane: 'floodPane',
              color: '#0ea5e9',
              weight: outerW,
              opacity: Math.min(0.36, 0.16 + rise * 0.04 + intensityNorm * 0.1),
              lineCap: 'round',
              lineJoin: 'round',
              interactive: false,
            }).addTo(floodGroup);
            L.polyline(ww.flowLatLngs, {
              pane: 'floodPane',
              color: '#0284c7',
              weight: innerW,
              opacity: Math.min(0.62, 0.34 + rise * 0.05 + intensityNorm * 0.14),
              lineCap: 'round',
              lineJoin: 'round',
              interactive: false,
            }).addTo(floodGroup);
          } else {
            const q = trib?.dischargeM3s ?? 8;
            const qScale = Math.sqrt(Math.max(1, q));
            const baseW = ww.category === 'arroyo' ? 7 : 5;
            const outerW = Math.min(34, Math.round(baseW + qScale * 1.15 + rise * 2.4));
            const isHeavyOverflow = q >= 95 || rate >= 65;
            const isModerateOverflow = q >= 45 || rate >= 35;
            const corridorColor = isHeavyOverflow
              ? '#f97316'
              : isModerateOverflow
                ? '#06b6d4'
                : '#38bdf8';

            L.polyline(ww.flowLatLngs, {
              pane: 'floodPane',
              color: corridorColor,
              weight: outerW,
              opacity: Math.min(0.42, 0.18 + intensityNorm * 0.2),
              lineCap: 'round',
              lineJoin: 'round',
              interactive: false,
            }).addTo(floodGroup);

            L.polyline(ww.flowLatLngs, {
              pane: 'floodPane',
              color: isHeavyOverflow ? '#fb923c' : '#22d3ee',
              weight: Math.max(4, Math.round(outerW * 0.48)),
              opacity: Math.min(0.66, 0.32 + intensityNorm * 0.24),
              lineCap: 'round',
              lineJoin: 'round',
              interactive: false,
            }).addTo(floodGroup);
          }
        }

        if (showFlowAnimation) {
          const flowWeight = ww.category === 'rio' ? 3 : ww.category === 'arroyo' ? 2.2 : 1.8;
          L.polyline(ww.flowLatLngs, {
            pane: 'flowPane',
            color: ww.category === 'rio' ? '#e0f2fe' : '#a5f3fc',
            weight: flowWeight,
            opacity: rate >= 1 || rise >= 0.2 ? 0.92 : 0.6,
            dashArray: ww.category === 'rio' ? '10 16' : '7 13',
            className: `water-flow-line ${flowSpeedClass}`,
            interactive: false,
          }).addTo(flowGroup);
        }
      }
    }

    // Highlight low-lying crossings & confluences as backwater / inundation pools (compact ring when topo DEM is active)
    if (showInundationLayer && !usingRealTopoMask) {
      const poolThresholdM = 3.2 + rise * 0.75 + Math.min(2.5, rate * 0.025);
      const lowTargets = impactTargets
        .filter((t) => t.heightAboveRiverM <= poolThresholdM && t.category !== 'sector')
        .slice(0, 55);

      for (const t of lowTargets) {
        const isCritical = t.heightAboveRiverM <= 1.2 || t.severity === 'Inmediato';
        const poolRadiusM = Math.min(
          260,
          Math.max(45, 55 + (poolThresholdM - t.heightAboveRiverM) * 26 + rise * 22)
        );
        L.circle([t.lat, t.lon], {
          pane: 'floodPane',
          radius: poolRadiusM,
          color: isCritical ? '#ef4444' : '#38bdf8',
          weight: isCritical ? 1 : 0.75,
          opacity: isCritical ? 0.55 : 0.35,
          fillColor: isCritical ? '#ef4444' : '#0ea5e9',
          fillOpacity: isCritical ? 0.22 : 0.16,
          interactive: false,
        }).addTo(floodGroup);
      }
    }
  }, [
    showFloodFlowLayer,
    showInundationLayer,
    showTopoFloodMask,
    showFlowAnimation,
    riverAdvanceSim,
    simProgressPct,
    orientedWaterways,
    impactTargets,
    filterMode,
    tributaryStats,
    effectiveSimParams,
    mapVersion,
  ]);

  const selectedImpact = useMemo(
    () =>
      impactTargets.find((t) => t.id === selectedCrossingId) ??
      impactTargets[0] ??
      null,
    [impactTargets, selectedCrossingId]
  );

  const selectedImpactTopo = useMemo(() => {
    if (!selectedImpact || !riverAdvanceSim?.realDemReady) return null;
    return sampleRiverAdvanceAtLatLon(
      riverAdvanceSim,
      selectedImpact.lat,
      selectedImpact.lon
    );
  }, [selectedImpact, riverAdvanceSim]);

  const selectedImpactContribution = useMemo(() => {
    if (!selectedImpact) return null;
    const crossing = crossingById.get(selectedImpact.id);
    if (!crossing || crossing.waterwayCategory === 'rio') return null;
    const key = getWaterwayGroupKey(crossing.waterwayCategory, crossing.waterwayName);
    return tributaryStats.byKey.get(key) ?? null;
  }, [selectedImpact, crossingById, tributaryStats]);

  const selectedWaterwayContribution = useMemo(() => {
    if (!selectedWaterwayKey) return null;
    return tributaryStats.byKey.get(selectedWaterwayKey) ?? null;
  }, [selectedWaterwayKey, tributaryStats]);

  const selectedReceivingRiver = useMemo(() => {
    if (!selectedWaterwayKey) return null;
    return tributaryStats.receivingRivers.find((r) => r.key === selectedWaterwayKey) ?? null;
  }, [selectedWaterwayKey, tributaryStats]);

  // Close popup/modal cleanly on district switch
  useEffect(() => {
    setActivePopup(null);
    setSelectedWaterwayKey(null);
    setWaterwayPopupLatLng(null);
    setShowMethodModal(false);
    setShowContributionMethodModal(false);
  }, [district.id]);

  // Keep pinned crossing / waterway popup anchored over map coordinates during pan/zoom
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activePopup) return;
    const anchor =
      activePopup === 'crossing'
        ? selectedImpact
          ? {lat: selectedImpact.lat, lon: selectedImpact.lon}
          : null
        : waterwayPopupLatLng ??
          (selectedWaterwayContribution
            ? {
                lat: selectedWaterwayContribution.anchorLat,
                lon: selectedWaterwayContribution.anchorLon,
              }
            : selectedReceivingRiver
              ? {
                  lat: selectedReceivingRiver.anchorLat,
                  lon: selectedReceivingRiver.anchorLon,
                }
              : null);
    if (!anchor) return;

    const syncPos = () => {
      const pt = map.latLngToContainerPoint([anchor.lat, anchor.lon]);
      setCrossingPopupPixel({x: pt.x, y: pt.y});
    };
    syncPos();

    map.on('move', syncPos);
    map.on('zoom', syncPos);
    return () => {
      map.off('move', syncPos);
      map.off('zoom', syncPos);
    };
  }, [
    activePopup,
    selectedImpact,
    waterwayPopupLatLng,
    selectedWaterwayContribution,
    selectedReceivingRiver,
    mapVersion,
  ]);

  const summary = rainData?.rainSummary;
  const nasaRain = rainData?.nasaRain;

  const floodThresholds = useMemo(() => {
    const val1h = Math.max(
      summary?.peakRateMmH ?? 0,
      rainScenario === 'live' ? 0 : effectiveSimParams.activeRateMmH
    );
    const val24h = Math.max(
      summary?.accum24hMm ?? 0,
      summary?.deptLiveRainMaxMm ?? 0,
      summary?.nearestEmaRainMm ?? 0
    );
    const val72h = summary?.accum72hMm ?? 0;
    const valGpm7d = nasaRain?.available ? nasaRain.accum7dMm : 0;

    const makeItem = (
      id: string,
      label: string,
      sub: string,
      value: number,
      limit: number,
      unit: string,
      available = true
    ) => {
      const ratio = available ? value / limit : 0;
      const status = !available
        ? 'Sin dato'
        : value >= limit
          ? 'Superado'
          : ratio >= 0.7
            ? 'En vigilancia'
            : 'Normal';
      return {id, label, sub, value, limit, unit, available, status};
    };

    return [
      makeItem(
        '1h',
        'Tormenta 1 hora',
        'Umbral raudal urbano (>= 25 mm/h)',
        val1h,
        25,
        'mm/h'
      ),
      makeItem(
        '24h',
        'Acumulado 24 horas',
        'Crecida rápida arroyos (>= 60 mm)',
        val24h,
        60,
        'mm'
      ),
      makeItem(
        '72h',
        'Acumulado 72 horas',
        'Saturación subcuenca (>= 100 mm)',
        val72h,
        100,
        'mm'
      ),
      makeItem(
        'gpm7d',
        'NASA GPM 7 días',
        nasaRain?.latestValidDate
          ? `Base suelo hasta ${nasaRain.latestValidDate} (>= 120 mm)`
          : 'Lluvia antecedente satelital (>= 120 mm)',
        valGpm7d,
        120,
        'mm',
        Boolean(nasaRain?.available)
      ),
    ];
  }, [summary, nasaRain, rainScenario, effectiveSimParams.activeRateMmH]);

  return (
    <div className="space-y-4 sm:space-y-6 w-full min-w-0 max-w-full overflow-x-clip">
      {/* Header & DMH Official Advisory Banner */}
      <section className={`apple-surface rounded-[22px] min-w-0 ${simplified ? 'p-3.5 sm:p-4 space-y-3' : 'p-4 sm:p-5 space-y-4'}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className={`${simplified ? 'text-[15px] sm:text-base' : 'text-sm'} font-semibold text-slate-900 dark:text-slate-100`}>
              {simplified
                ? `Lluvias y arroyos · ${district.name}`
                : `Semillas de Cruces, Cauces Hídricos y Análisis de Lluvia DMH · ${district.name} (${district.department})`}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              {simplified
                ? 'Revisá avisos de lluvia, ríos, arroyos y puentes o cruces donde puede acumularse agua.'
                : 'Ríos, arroyos, riachuelos y puntos de cruce en el distrito vinculados con estaciones meteorológicas automáticas (EMAs) y avisos de la DMH Paraguay.'}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              loadDistrictAndWaterways();
              loadDmhRainfall();
            }}
            disabled={wwLoading || rainLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 rounded-full cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${wwLoading || rainLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {simplified ? 'Actualizar' : 'Actualizar DMH y Cauces'}
          </button>
        </div>

        {/* DMH Advisory Strip */}
        {rainData?.advisory && (
          <div
            className={`rounded-md border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs ${
              !rainData.advisory.active
                ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900/70 text-emerald-900 dark:text-emerald-200'
                : rainData.advisory.coversDistrict === false
                  ? 'bg-amber-50 dark:bg-amber-950/35 border-amber-200 dark:border-amber-900/70 text-amber-950 dark:text-amber-200'
                  : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900/70 text-red-900 dark:text-red-200'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {rainData.advisory.active ? (
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    rainData.advisory.coversDistrict === false
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div>
                <div className="font-semibold flex flex-wrap items-center gap-2">
                  <span>{rainData.advisory.title}</span>
                  {rainData.advisory.active && rainData.advisory.coversDistrict === false && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-amber-200/80 dark:bg-amber-900/70 text-amber-950 dark:text-amber-100">
                      Aviso nacional · {district.name} fuera de lista afectada
                    </span>
                  )}
                  {rainData.advisory.active && rainData.advisory.coversDistrict === true && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-red-200/90 dark:bg-red-900/80 text-red-950 dark:text-red-100">
                      Afecta a {district.department}
                    </span>
                  )}
                </div>
                <div className="text-[11px] opacity-90 mt-0.5">
                  {rainData.advisory.detail}
                </div>
              </div>
            </div>
            <a
              href={rainData.advisory.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-semibold underline underline-offset-4 whitespace-nowrap"
            >
              Portal Avisos DMH ↗
            </a>
          </div>
        )}

        {/* 4 Summary Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3 text-xs">
          <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-2xl p-2.5 sm:p-3 bg-black/[0.025] dark:bg-white/[0.04]">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <CloudRain className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Lluvia DMH</span>
            </div>
            <div className="text-[15px] sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-1">
              {rainLoading
                ? '...'
                : summary
                  ? `${Math.max(summary.deptLiveRainMaxMm, summary.nearestEmaRainMm).toFixed(1)} mm`
                  : 'S/D'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              {rainLoading
                ? 'Consultando estaciones...'
                : rainData?.nearestEmas[0]
                  ? `EMA ${rainData.nearestEmas[0].name} (${rainData.nearestEmas[0].distanceKm} km)`
                  : 'Sin estaciones cercanas'}
            </div>
          </div>

          <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-2xl p-2.5 sm:p-3 bg-black/[0.025] dark:bg-white/[0.04] min-w-0">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Próxima lluvia</span>
            </div>
            {(() => {
              const forecastMissing = Boolean(
                !rainLoading &&
                  summary &&
                  (summary.forecastAvailable === false ||
                    (rainData?.hourlyForecast?.length ?? 0) === 0)
              );
              return (
                <>
                  <div className="text-[15px] sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-1">
                    {rainLoading
                      ? '...'
                      : forecastMissing
                        ? 'Pronóstico s/d'
                        : summary?.isRainingNow
                          ? 'En curso (0 h)'
                          : summary?.hoursUntilRainStart != null
                            ? `En ${summary.hoursUntilRainStart} h`
                            : 'Sin lluvia 48h'}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                    {rainLoading
                      ? 'Consultando horizonte 48–72 h...'
                      : forecastMissing
                        ? 'Open-Meteo no respondió; reintenta con Actualizar'
                        : summary
                          ? `Acum. 24h: ${summary.accum24hMm} mm · Prob máx ${summary.maxProb48h}%${
                              summary.hoursUntilPeak != null && summary.peakRateMmH >= 0.5
                                ? ` · Pico +${summary.hoursUntilPeak}h (${summary.peakRateMmH} mm/h)`
                                : ''
                            }`
                          : 'Horizonte 48–72 h'}
                  </div>
                </>
              );
            })()}
          </div>

          <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-2xl p-2.5 sm:p-3 bg-black/[0.025] dark:bg-white/[0.04] min-w-0">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <GitMerge className="w-3.5 h-3.5 text-purple-700 dark:text-purple-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Cruces</span>
            </div>
            <div className="text-[15px] sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-1">
              {wwLoading ? '...' : wwError ? 'S/D' : filteredCounts.totalCruces}
            </div>
            <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
              {wwLoading
                ? 'Buscando cruces...'
                : wwError
                  ? 'Overpass no respondió; reintenta con Actualizar'
                  : `${filteredCounts.puentes} puentes · ${filteredCounts.confluencias} confluencias`}
            </div>
          </div>

          <div className="border border-black/[0.06] dark:border-white/[0.08] rounded-2xl p-2.5 sm:p-3 bg-black/[0.025] dark:bg-white/[0.04] min-w-0">
            <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Waves className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Cauces · {district.name}</span>
            </div>
            <div className="text-[15px] sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-1">
              {wwLoading ? '...' : wwError ? 'S/D' : filteredCounts.totalCauces}
            </div>
            <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
              {wwLoading
                ? 'Buscando cauces...'
                : wwError
                  ? 'Overpass no respondió; reintenta con Actualizar'
                  : `${filteredCounts.rios} ríos · ${filteredCounts.arroyos} arroyos · ${filteredCounts.riachuelos} riachuelos`}
            </div>
          </div>
        </div>

        {/* NASA GPM Satellite Rainfall (7d / 14d) + 4 Flood Threshold Crossings */}
        {!simplified && (
        <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-slate-50/60 dark:bg-slate-800/40 p-3 sm:p-3.5 space-y-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
            <div className="min-w-0">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Cruce de Umbrales de Crecida (DMH + NASA POWER GPM Satelital)
              </span>
              <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                El acumulado satelital de 7 días calibra la saturación previa del suelo en el tiempo hasta afectación.
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-700 dark:text-slate-300 max-w-full min-w-0">
              <span>
                NASA GPM 7d:{' '}
                <strong className="text-sky-800 dark:text-sky-400">
                  {nasaRain?.available ? `${nasaRain.accum7dMm.toFixed(1)} mm` : 'S/D'}
                </strong>
              </span>
              <span className="text-slate-300 dark:text-slate-700">|</span>
              <span>
                14d:{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {nasaRain?.available ? `${nasaRain.accum14dMm.toFixed(1)} mm` : 'S/D'}
                </strong>
              </span>
              {nasaRain?.latestValidDate && (
                <>
                  <span className="text-slate-300 dark:text-slate-700">|</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    Dato válido: {nasaRain.latestValidDate}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-2.5 text-xs">
            {floodThresholds.map((th) => {
              const badgeCls =
                th.status === 'Superado'
                  ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300 border-red-300 dark:border-red-800'
                  : th.status === 'En vigilancia'
                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                    : th.status === 'Sin dato'
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                      : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800';
              return (
                <div
                  key={th.id}
                  className="bg-white dark:bg-[#13151c] border border-black/[0.06] dark:border-white/[0.08] rounded-xl p-2.5 space-y-1 min-w-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{th.label}</span>
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border whitespace-nowrap ${badgeCls}`}
                    >
                      {th.status}
                    </span>
                  </div>
                  <div className="text-base font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100">
                    {th.available ? `${th.value.toFixed(1)} ${th.unit}` : 'S/D'}
                    <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-1">
                      / {th.limit} {th.unit}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{th.sub}</div>
                </div>
              );
            })}
          </div>
        </div>
        )}
      </section>

      {/* Section 0B: Apple-style Interactive Rainfall & River Flood Simulator */}
      <section className="apple-surface rounded-[22px] overflow-hidden min-w-0">
        <div className="px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/70 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#33658A]/12 dark:bg-[#33658A]/20 text-[#33658A] dark:text-[#55DDE0] shrink-0">
              <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-[13.5px] sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Simulador de lluvia y crecida
                </h3>
                {effectiveSimParams.isSimMode && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#F6AE2D]/20 dark:bg-[#F6AE2D]/22 text-[#8a5b00] dark:text-[#F6AE2D] border border-[#F6AE2D]/40">
                    Simulación activa
                  </span>
                )}
              </div>
              <p className="text-[11px] sm:text-[11.5px] text-slate-500 dark:text-slate-400 truncate">
                {effectiveSimParams.isSimMode
                  ? `${effectiveSimParams.activeRateMmH} mm/h · ${simDurationHours} h (${effectiveSimParams.simulatedAccumMm} mm) · Crecida est. +${effectiveSimParams.riverRiseM.toFixed(2)} m`
                  : `Ajustá la lluvia para simular caudal, crecida estimada del río y ver dónde corre el agua en ${district.name}.`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            {effectiveSimParams.isSimMode && (
              <button
                type="button"
                onClick={() => {
                  setRainScenario('live');
                  setSimDurationHours(3);
                }}
                title="Volver a datos reales DMH"
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-[11.5px] font-medium text-slate-700 dark:text-slate-200 hover:bg-black/[0.04] dark:hover:bg-white/[0.1] active:scale-95 transition-all cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                En vivo
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setBasemap('esri');
                setShowFloodFlowLayer(true);
                setShowTopoFloodMask(true);
                setShowInundationLayer(true);
                setIncludeTributaryOverflow(true);
                setShowFlowAnimation(true);
                if (rainScenario === 'live' && effectiveSimParams.activeRateMmH < 10) {
                  setRainScenario('sim');
                  setSimIntensityMmH(45);
                  setSimDurationHours(6);
                }
                setSimProgressPct(0);
                setIsPlayingAdvance(true);
              }}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-[#55dde0] hover:bg-[#55dde0] text-[#1a1a1a] text-[11.5px] font-semibold shadow-[0_2px_10px_rgba(85,221,224,0.34)] active:scale-95 transition-all cursor-pointer whitespace-nowrap"
            >
              <Waves className="w-3.5 h-3.5" aria-hidden="true" />
              Satélite + Crecida
            </button>
            <button
              type="button"
              onClick={() => setSimPanelExpanded((v) => !v)}
              aria-expanded={simPanelExpanded}
              aria-label={simPanelExpanded ? 'Contraer simulador' : 'Expandir simulador'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              {simPanelExpanded ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {simPanelExpanded && (
          <div className="p-3.5 sm:p-4 space-y-3.5">
            {/* Quick scenario pills */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-black/[0.055] dark:bg-white/[0.08] text-[11.5px] overflow-x-auto max-w-full">
                {(
                  [
                    {id: 'live', label: 'Real DMH', rate: null},
                    {id: 20, label: '20 mm/h', rate: 20},
                    {id: 45, label: '45 mm/h', rate: 45},
                    {id: 75, label: '75 mm/h', rate: 75},
                    {id: 'sim', label: 'Personalizado', rate: null},
                  ] as const
                ).map((preset) => (
                  <button
                    key={String(preset.id)}
                    type="button"
                    onClick={() => {
                      if (preset.id === 'live') {
                        setRainScenario('live');
                      } else if (preset.id === 'sim') {
                        setRainScenario('sim');
                      } else {
                        setRainScenario(preset.id);
                        setSimIntensityMmH(preset.rate);
                      }
                    }}
                    className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer whitespace-nowrap ${
                      rainScenario === preset.id
                        ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                        : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-300">
                <span>
                  Caudal trib.:{' '}
                  <strong className="text-[#33658A] dark:text-[#55DDE0]">
                    {tributaryStats.totalDischargeM3s.toFixed(1)} m³/s
                  </strong>
                </span>
                <span className="text-black/15 dark:text-white/15">|</span>
                <span>
                  Caudal río:{' '}
                  <strong className="text-sky-700 dark:text-sky-300">
                    {tributaryStats.effectiveRiverDischargeM3s.toLocaleString('es-PY')} m³/s
                  </strong>
                  {tributaryStats.dischargeDeltaPct > 0.1 && (
                    <span className="ml-1 text-[10px] text-emerald-700 dark:text-emerald-400">
                      (+{tributaryStats.dischargeDeltaPct.toFixed(0)}%)
                    </span>
                  )}
                </span>
                <span className="text-black/15 dark:text-white/15">|</span>
                <span>
                  Nivel ref.:{' '}
                  <strong className="text-cyan-700 dark:text-cyan-300">
                    {effectiveSimParams.effectiveRiverLevelM.toFixed(2)} m
                  </strong>
                </span>
              </div>
            </div>

            {/* 3 Precision Apple Sliders */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* Intensity */}
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.035] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <CloudRain className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
                    Intensidad lluvia
                  </span>
                  <strong className="font-mono tabular-nums text-[#33658A] dark:text-[#55DDE0]">
                    {rainScenario === 'live'
                      ? `${effectiveSimParams.liveRateMmH} mm/h`
                      : `${rainScenario === 'sim' ? simIntensityMmH : rainScenario} mm/h`}
                  </strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={120}
                  step={5}
                  value={
                    rainScenario === 'live'
                      ? Math.round(effectiveSimParams.liveRateMmH)
                      : rainScenario === 'sim'
                        ? simIntensityMmH
                        : rainScenario
                  }
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setSimIntensityMmH(val);
                    setRainScenario('sim');
                  }}
                  aria-label="Intensidad de lluvia simulada en milímetros por hora"
                  className="apple-range w-full"
                />
                <div className="flex justify-between text-[10px] font-mono text-slate-400 dark:text-slate-500">
                  <span>0</span>
                  <span>Moderada (30)</span>
                  <span>Extrema (120)</span>
                </div>
              </div>

              {/* Duration / Soil saturation */}
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.035] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" aria-hidden="true" />
                    Duración tormenta
                  </span>
                  <strong className="font-mono tabular-nums text-sky-700 dark:text-sky-300">
                    {simDurationHours} h
                    {rainScenario !== 'live' && (
                      <span className="text-[10.5px] font-normal text-slate-500 dark:text-slate-400 ml-1">
                        ({effectiveSimParams.simulatedAccumMm.toFixed(0)} mm)
                      </span>
                    )}
                  </strong>
                </div>
                <input
                  type="range"
                  min={1}
                  max={12}
                  step={1}
                  value={simDurationHours}
                  onChange={(e) => {
                    setSimDurationHours(Number(e.target.value));
                    if (rainScenario === 'live') {
                      setSimIntensityMmH(Math.max(20, Math.round(effectiveSimParams.liveRateMmH)));
                      setRainScenario('sim');
                    }
                  }}
                  aria-label="Duración de la tormenta simulada en horas"
                  className="apple-range apple-range-cyan w-full"
                />
                <div className="flex justify-between items-center gap-2 text-[10px] font-mono text-slate-400 dark:text-slate-500">
                  <span>1 h</span>
                  <span className="text-sky-700/80 dark:text-sky-300/80">
                    Coef. C ≈ {tributaryStats.avgRunoffCoeff.toFixed(2)}
                  </span>
                  <span>12 h</span>
                </div>
              </div>

              {/* Calculated river flood crest indicator (read-only) */}
              {(() => {
                const riseM = effectiveSimParams.riverRiseM;
                const pct = Math.min(100, Math.max(0, (riseM / 4.5) * 100));
                const dmhLevel =
                  typeof liveHydro?.dmhLevelM === 'number' && Number.isFinite(liveHydro.dmhLevelM)
                    ? liveHydro.dmhLevelM
                    : null;
                const dmhVarCm =
                  typeof liveHydro?.dmhVariationCm === 'number' && Number.isFinite(liveHydro.dmhVariationCm)
                    ? liveHydro.dmhVariationCm
                    : null;
                const isCritical = riseM >= 2.0;
                const isAlert = riseM >= 1.0 && !isCritical;
                const valueColor = isCritical
                  ? 'text-red-600 dark:text-red-400'
                  : isAlert
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-cyan-700 dark:text-cyan-300';
                const barGradient = isCritical
                  ? 'from-sky-500 via-amber-500 to-red-500'
                  : isAlert
                    ? 'from-cyan-500 via-sky-500 to-amber-500'
                    : 'from-cyan-500 to-[#33658A] dark:to-[#55DDE0]';

                return (
                  <div
                    role="status"
                    aria-live="polite"
                    aria-label="Crecida estimada del río según la simulación"
                    className={`rounded-2xl border p-3 space-y-2 transition-colors ${
                      isCritical
                        ? 'border-red-500/25 bg-red-50/45 dark:bg-red-950/20'
                        : isAlert
                          ? 'border-amber-500/25 bg-amber-50/45 dark:bg-amber-950/20'
                          : 'border-cyan-500/20 bg-cyan-50/40 dark:bg-cyan-950/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-200 flex items-center gap-1.5 min-w-0">
                        <Waves className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400 shrink-0" aria-hidden="true" />
                        <span className="truncate">Crecida del río</span>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.08] text-slate-500 dark:text-slate-400 shrink-0">
                          Est.
                        </span>
                      </span>
                      <strong className={`font-mono tabular-nums text-[13px] shrink-0 ${valueColor}`}>
                        +{riseM.toFixed(2)} m
                      </strong>
                    </div>

                    <div className="relative h-2 w-full rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
                      <div
                        className={`h-full rounded-full bg-gradient-to-r transition-all duration-300 ${barGradient}`}
                        style={{ width: `${Math.max(riseM > 0 ? 4 : 0, pct)}%` }}
                      />
                      <span
                        aria-hidden="true"
                        className="absolute top-0 bottom-0 w-px bg-slate-500/45 dark:bg-white/35"
                        style={{ left: `${(2.0 / 4.5) * 100}%` }}
                      />
                    </div>

                    <div className="flex justify-between items-center gap-2 text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      <span className="truncate">
                        {dmhLevel !== null
                          ? `Actual: ${dmhLevel.toFixed(2)} m${dmhVarCm !== null ? ` (${dmhVarCm > 0 ? '+' : ''}${dmhVarCm} cm)` : ''}`
                          : `Base: ${riverBaselineM.toFixed(1)} m`}
                      </span>
                      <span className={`font-semibold shrink-0 ${valueColor}`}>
                        {dmhLevel !== null
                          ? `Proy.: ${(dmhLevel + riseM).toFixed(2)} m`
                          : `Proy.: ${effectiveSimParams.effectiveRiverLevelM.toFixed(2)} m`}
                      </span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Topographic River Advance + Tributaries Timeline Strip (matches Mapa y Riesgo BFS) */}
            <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-gradient-to-r from-sky-50/60 via-white/80 to-orange-50/50 dark:from-sky-950/25 dark:via-[#141720] dark:to-orange-950/20 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (!showFloodFlowLayer) {
                        setBasemap('esri');
                        setShowFloodFlowLayer(true);
                        setShowTopoFloodMask(true);
                        setShowInundationLayer(true);
                        setIncludeTributaryOverflow(true);
                        setShowFlowAnimation(true);
                      }
                      if (rainScenario === 'live' && effectiveSimParams.activeRateMmH < 5) {
                        setRainScenario('sim');
                        setSimIntensityMmH(45);
                        setSimDurationHours(6);
                      }
                      if (isPlayingAdvance) {
                        setIsPlayingAdvance(false);
                      } else {
                        if (simProgressPct >= 100) setSimProgressPct(0);
                        setIsPlayingAdvance(true);
                      }
                    }}
                    aria-label={
                      isPlayingAdvance
                        ? 'Pausar simulación de avance del río'
                        : 'Reproducir avance topográfico del río y arroyos'
                    }
                    className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-[#33658A] hover:bg-[#2F4858] dark:bg-[#33658A] text-white shadow-[0_2px_6px_rgba(51,101,138,0.28)] active:scale-95 transition-all cursor-pointer shrink-0"
                  >
                    {isPlayingAdvance ? (
                      <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                    ) : (
                      <Play className="w-3.5 h-3.5 ml-0.5" aria-hidden="true" />
                    )}
                  </button>
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5 flex-wrap">
                      <span>Mancha topográfica del río y arroyos</span>
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-sky-500/12 text-sky-800 dark:text-sky-300">
                        BFS · DEM
                      </span>
                    </div>
                    <div className="text-[10.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Cota base {simBaseWaterLevelM.toFixed(2)} m →{' '}
                      <strong className="text-[#ffd230]">
                        {(
                          simBaseWaterLevelM +
                          effectiveSimParams.riverRiseM * (simProgressPct / 100)
                        ).toFixed(2)}{' '}
                        m
                      </strong>{' '}
                      (+
                      {(
                        effectiveSimParams.riverRiseM *
                        (simProgressPct / 100)
                      ).toFixed(2)}{' '}
                      m · {simProgressPct}%)
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIncludeTributaryOverflow((v) => !v)}
                    aria-pressed={includeTributaryOverflow}
                    className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer whitespace-nowrap ${
                      includeTributaryOverflow
                        ? 'bg-[#55dde0] text-[#2F4858] border-[#55dde0] shadow-[0_1px_6px_rgba(85,221,224,0.35)]'
                        : 'bg-[#55dde0] text-[#2F4858] border-black/[0.1] dark:border-white/[0.12] opacity-75'
                    }`}
                  >
                    <Droplets className="w-3 h-3" aria-hidden="true" />
                    Aportes arroyos
                  </button>
                  {districtDefenses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRespectCoastalDefenses((v) => !v)}
                      aria-pressed={respectCoastalDefenses}
                      title="Respetar costaneras y muros de defensa OSM igual que en Mapa y Riesgo"
                      className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer whitespace-nowrap ${
                        respectCoastalDefenses
                          ? 'bg-[#2F4858] text-white border-[#2F4858]'
                          : 'bg-white dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 border-black/[0.1] dark:border-white/[0.12]'
                      }`}
                    >
                      <Shield className="w-3 h-3" aria-hidden="true" />
                      Defensas ({districtDefenses.length})
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-[10.5px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                  Base 0%
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={simProgressPct}
                  onChange={(e) => {
                    setIsPlayingAdvance(false);
                    setSimProgressPct(Number(e.target.value));
                    if (!showFloodFlowLayer) {
                      setShowFloodFlowLayer(true);
                      setShowTopoFloodMask(true);
                      setShowInundationLayer(true);
                    }
                  }}
                  aria-label="Porcentaje de avance de la crecida del río y aportes de arroyos"
                  className="apple-range w-full"
                />
                <span className="text-[10.5px] font-mono tabular-nums border-[#fee685] text-[#fee685] font-semibold shrink-0">
                  Pico 100%
                </span>
              </div>

              {riverAdvanceSim?.realDemReady && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-0.5 text-[11px] font-mono tabular-nums">
                  <div className="rounded-xl bg-white/80 dark:bg-white/[0.05] border border-sky-200/70 dark:border-sky-800/50 px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Río base</span>
                    <strong className="text-sky-700 dark:text-sky-300">
                      {(
                        riverAdvanceSim.stats.baseChannelKm2 +
                        riverAdvanceSim.stats.baseRiverFloodKm2
                      ).toFixed(2)}{' '}
                      km²
                    </strong>
                  </div>
                  <div className="rounded-xl bg-white/80 dark:bg-white/[0.05] border border-[#ffb900] px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Avance río</span>
                    <strong className="text-[#fee685]">
                      +{riverAdvanceSim.stats.riverAdvanceDeltaKm2.toFixed(2)} km²
                    </strong>
                  </div>
                  <div className="rounded-xl bg-white/80 dark:bg-white/[0.05] border border-cyan-200/70 dark:border-cyan-800/50 px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Arroyos</span>
                    <strong className="text-cyan-700 dark:text-cyan-300">
                      +{riverAdvanceSim.stats.tributaryOnlyKm2.toFixed(2)} km²
                    </strong>
                  </div>
                  <div className="rounded-xl bg-white/80 dark:bg-white/[0.05] border border-black/[0.08] dark:border-white/[0.1] px-2.5 py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400 font-sans">Total agua</span>
                    <strong className="text-slate-900 dark:text-slate-100">
                      {riverAdvanceSim.stats.totalWaterKm2.toFixed(2)} km²
                    </strong>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Section 1: Interactive Map of Crossing Seeds, Rivers, Streams & Creeks */}
      <section className={isMapFullscreen ? 'apple-surface rounded-[22px] min-w-0' : 'apple-surface rounded-[22px] overflow-hidden min-w-0'}>
        <div className="px-3 sm:px-4 py-2.5 sm:py-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/70 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 min-w-0">
          {/* Layer Filter Chips */}
          <div className="flex items-center gap-1.5 text-xs overflow-x-auto no-scrollbar min-w-0 pb-0.5 lg:pb-0">
            {(
              [
                {id: 'todos', label: 'Todos'},
                {id: 'cruces', label: `Cruces (${filteredCounts.totalCruces})`},
                {id: 'rio', label: `Ríos (${filteredCounts.rios})`},
                {id: 'arroyo', label: `Arroyos (${filteredCounts.arroyos})`},
                {id: 'riachuelo', label: `Riachuelos (${filteredCounts.riachuelos})`},
              ] as const
            ).map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setFilterMode(btn.id)}
                className={`px-3 py-1.5 lg:py-1 rounded-full font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  filterMode === btn.id
                    ? 'bg-[#33658A] dark:bg-[#33658A] text-white border-[#33658A] dark:border-[#55DDE0]'
                    : 'bg-white dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 border-black/[0.09] dark:border-white/[0.11] hover:bg-black/[0.04] dark:hover:bg-white/[0.11]'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          {/* Basemap & View Controls */}
          <div className="flex items-center justify-between sm:justify-end gap-2 text-xs shrink-0 min-w-0">
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-black/[0.055] dark:bg-white/[0.08] shrink-0">
              <button
                type="button"
                onClick={() => setBasemap('osm')}
                className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer whitespace-nowrap ${
                  basemap === 'osm'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                Vial
              </button>
              <button
                type="button"
                onClick={() => setBasemap('esri')}
                className={`px-3 py-1 rounded-full font-medium transition-all cursor-pointer whitespace-nowrap ${
                  basemap === 'esri'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                Satélite
              </button>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isLargeDistrict && (
                <button
                  type="button"
                  onClick={() => {
                    const map = mapRef.current;
                    if (!map) return;
                    if (focusScope === 'city' && districtBoundsRef.current?.isValid()) {
                      setFocusScope('district');
                      map.fitBounds(districtBoundsRef.current, {padding: [18, 18], maxZoom: 13});
                    } else {
                      setFocusScope('city');
                      map.fitBounds(
                        [
                          [district.lat - 0.085, district.lon - 0.095],
                          [district.lat + 0.085, district.lon + 0.095],
                        ],
                        {padding: [18, 18], maxZoom: 13}
                      );
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-full border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/60 font-medium cursor-pointer whitespace-nowrap"
                >
                  {focusScope === 'city' ? 'Distrito' : 'Ciudad'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const next = !showFloodFlowLayer;
                  setShowFloodFlowLayer(next);
                  if (next) {
                    setShowInundationLayer(true);
                    setShowFlowAnimation(true);
                  } else {
                    setShowLayerPopover(false);
                  }
                }}
                title="Resaltar crecida del río, anegamiento de corrientes y hacia dónde corre el agua"
                aria-pressed={showFloodFlowLayer}
                className={`inline-flex items-center justify-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-full border font-medium transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                  showFloodFlowLayer
                    ? 'bg-cyan-600 dark:bg-cyan-500 text-white border-cyan-600 dark:border-cyan-500 shadow-[0_2px_8px_rgba(8,145,178,0.3)]'
                    : 'border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.11]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Crecida y flujo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setAnalysisTab('aportes');
                  setContributionExpanded(true);
                  contributionSectionRef.current?.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start',
                  });
                }}
                title="Ver panel de aportes a la crecida"
                className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-full border border-sky-300 dark:border-sky-800 bg-sky-50/90 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/70 font-medium cursor-pointer whitespace-nowrap shrink-0"
              >
                <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Aporte</span>
              </button>
              <button
                type="button"
                onClick={() => setIsMapFullscreen((v) => !v)}
                aria-label={isMapFullscreen ? 'Salir de pantalla completa' : 'Ver mapa de cruces en pantalla completa'}
                title="Pantalla completa"
                className="inline-flex items-center justify-center gap-1.5 h-8 w-8 sm:w-auto sm:px-3 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.11] font-medium cursor-pointer whitespace-nowrap shrink-0"
              >
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Expandir</span>
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 min-w-0">
          <div
            ref={mapWrapperRef}
            className={
              isMapFullscreen
                ? 'apple-map-fullscreen bg-[#e8ecf2] dark:bg-[#181c26] overflow-hidden'
                : `${simplified ? 'lg:col-span-3' : 'lg:col-span-2 lg:border-r'} relative isolate z-0 min-w-0 border-b lg:border-b-0 border-black/[0.06] dark:border-white/[0.08] overflow-hidden`
            }
          >
            <div
              ref={mapContainerRef}
              className={
                isMapFullscreen
                  ? 'w-full h-full bg-[#e8ecf2] dark:bg-[#181c26]'
                  : simplified
                    ? 'w-full h-[380px] sm:h-[470px] bg-[#e8ecf2] dark:bg-[#181c26]'
                    : 'w-full h-[340px] sm:h-[430px] bg-[#e8ecf2] dark:bg-[#181c26]'
              }
            />
            {isMapFullscreen ? (
              <div
                style={{top: 'max(env(safe-area-inset-top, 0px), 12px)'}}
                className="absolute inset-x-3 z-[980] flex items-center justify-between gap-2 pointer-events-none"
              >
                <div className="apple-map-control pointer-events-auto rounded-full px-3.5 h-10 inline-flex items-center gap-2 text-xs font-semibold min-w-0 max-w-[52vw]">
                  <span className="truncate">Cruces y cauces · {district.name}</span>
                </div>
                <div className="flex items-center gap-2 pointer-events-auto shrink-0">
                  <div className="apple-map-control rounded-full p-0.5 h-10 inline-flex items-center gap-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setBasemap('osm')}
                      className={`px-3 h-9 rounded-full font-medium transition-all cursor-pointer whitespace-nowrap ${
                        basemap === 'osm'
                          ? 'bg-[#33658A] dark:bg-[#33658A] text-white shadow-xs'
                          : 'text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      Vial
                    </button>
                    <button
                      type="button"
                      onClick={() => setBasemap('esri')}
                      className={`px-3 h-9 rounded-full font-medium transition-all cursor-pointer whitespace-nowrap ${
                        basemap === 'esri'
                          ? 'bg-[#33658A] dark:bg-[#33658A] text-white shadow-xs'
                          : 'text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      Satélite
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowFloodFlowLayer((v) => !v)}
                    aria-pressed={showFloodFlowLayer}
                    className={`apple-map-control h-10 px-3 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold active:scale-95 cursor-pointer whitespace-nowrap ${
                      showFloodFlowLayer
                        ? '!bg-cyan-600/95 !text-white !border-cyan-500'
                        : ''
                    }`}
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Crecida y flujo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsMapFullscreen(false)}
                    aria-label="Salir de pantalla completa"
                    className="apple-map-control h-10 px-3.5 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold active:scale-95 cursor-pointer"
                  >
                    <Minimize2 className="w-4 h-4" aria-hidden="true" />
                    <span>Salir</span>
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setIsMapFullscreen(true)}
                aria-label="Expandir mapa a pantalla completa"
                title="Pantalla completa"
                className="apple-map-control absolute top-3 right-3 z-[900] w-9 h-9 rounded-full inline-flex items-center justify-center active:scale-95 cursor-pointer"
              >
                <Maximize2 className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
            {wwLoading && (
              <div className="absolute top-3 left-14 z-20 bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded-md px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 shadow-xs">
                Extrayendo ríos, arroyos y cruces de OpenStreetMap...
              </div>
            )}
            {wwError && (
              <div className="absolute bottom-3 left-3 right-3 z-20 bg-red-50 dark:bg-red-950/90 border border-red-200 dark:border-red-800 rounded-md px-3 py-2 text-xs text-red-800 dark:text-red-200">
                {wwError}
              </div>
            )}

            {/* Floating Satellite Flood & Flow Layer Control Pill + Mini-Legend */}
            <div className={`absolute ${isMapFullscreen ? 'bottom-5 left-3' : 'bottom-3 left-3'} z-[880] flex flex-col items-start gap-2 max-w-[min(270px,calc(100%-24px))]`}>
              {showLayerPopover && (
                <div className="ui-popover-in w-64 apple-popover rounded-[18px] p-3 text-xs space-y-2.5">
                  <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-black/[0.06] dark:border-white/[0.08]">
                    <span className="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Capa de crecida y flujo
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowLayerPopover(false)}
                      aria-label="Cerrar panel de capas"
                      className="w-6 h-6 inline-flex items-center justify-center rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowTopoFloodMask((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                  >
                    <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Mancha topográfica DEM
                    </span>
                    <span
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                        showTopoFloodMask ? 'bg-orange-500 justify-end' : 'bg-black/15 dark:bg-white/20 justify-start'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setIncludeTributaryOverflow((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                  >
                    <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Aportes de arroyos
                    </span>
                    <span
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                        includeTributaryOverflow ? 'bg-cyan-600 justify-end' : 'bg-black/15 dark:bg-white/20 justify-start'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>

                  {districtDefenses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRespectCoastalDefenses((v) => !v)}
                      className="w-full flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                    >
                      <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                        Defensas costeras (OSM)
                      </span>
                      <span
                        className={`w-9 h-5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                          respectCoastalDefenses ? 'bg-emerald-600 justify-end' : 'bg-black/15 dark:bg-white/20 justify-start'
                        }`}
                      >
                        <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowIsolatedDepressions((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                  >
                    <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Depresiones aisladas
                    </span>
                    <span
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                        showIsolatedDepressions ? 'bg-amber-500 justify-end' : 'bg-black/15 dark:bg-white/20 justify-start'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowFlowAnimation((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 py-0.5 cursor-pointer"
                  >
                    <span className="text-[11.5px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Dirección de corriente
                    </span>
                    <span
                      className={`w-9 h-5 rounded-full p-0.5 transition-colors inline-flex items-center ${
                        showFlowAnimation ? 'bg-[#33658A] justify-end' : 'bg-black/15 dark:bg-white/20 justify-start'
                      }`}
                    >
                      <span className="w-4 h-4 rounded-full bg-white shadow-xs" />
                    </span>
                  </button>

                  <div className="pt-1.5 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setBasemap('esri');
                        setShowFloodFlowLayer(true);
                      }}
                      className={`flex-1 h-7 rounded-full text-[11px] font-semibold cursor-pointer transition-all ${
                        basemap === 'esri'
                          ? 'bg-[#33658A] text-white'
                          : 'bg-black/[0.05] dark:bg-white/[0.08] text-[#1d1d1f] dark:text-[#f5f5f7]'
                      }`}
                    >
                      Satélite
                    </button>
                    <button
                      type="button"
                      onClick={() => setBasemap('osm')}
                      className={`flex-1 h-7 rounded-full text-[11px] font-semibold cursor-pointer transition-all ${
                        basemap === 'osm'
                          ? 'bg-[#33658A] text-white'
                          : 'bg-black/[0.05] dark:bg-white/[0.08] text-[#1d1d1f] dark:text-[#f5f5f7]'
                      }`}
                    >
                      Vial
                    </button>
                  </div>
                </div>
              )}

              {showFloodFlowLayer && (
                <div className="apple-map-control rounded-2xl px-3 py-2 text-[10.5px] space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] font-mono tabular-nums">
                      {riverAdvanceSim?.realDemReady
                        ? `${simBaseWaterLevelM.toFixed(1)}→${riverAdvanceSim.simWaterLevelM.toFixed(1)} m (+${riverAdvanceSim.appliedRiverRiseM.toFixed(2)} m)`
                        : demPrefetching
                          ? 'Cargando DEM...'
                          : effectiveSimParams.isSimMode
                            ? `${effectiveSimParams.activeRateMmH} mm/h · +${effectiveSimParams.riverRiseM.toFixed(2)} m`
                            : 'Crecida y escurrimiento'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowLayerPopover((v) => !v)}
                      className="text-[10.5px] font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline cursor-pointer shrink-0"
                    >
                      Capas
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[#515154] dark:text-[#d4d4d8]">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-full bg-[#2F4858]" />
                      Cauce
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-full bg-[#33658A]" />
                      Río base
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-full bg-[#F26419]" />
                      Avance
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2 rounded-full bg-[#55DDE0]" />
                      Arroyos
                    </span>
                    {showIsolatedDepressions && (
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2 rounded-full bg-[#F6AE2D]" />
                        Aislada
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <span className="w-3 border-t-2 border-dashed border-[#55DDE0]" />
                      Flujo
                    </span>
                  </div>
                  {riverAdvanceSim?.realDemReady && (
                    <div className="text-[10px] font-mono tabular-nums text-[#6e6e73] dark:text-[#a1a1aa] flex items-center justify-between gap-2 pt-0.5 border-t border-black/[0.05] dark:border-white/[0.08]">
                      <span>Total: {riverAdvanceSim.stats.totalWaterKm2.toFixed(2)} km²</span>
                      <span>
                        +{riverAdvanceSim.stats.riverAdvanceDeltaKm2.toFixed(2)} río · +
                        {riverAdvanceSim.stats.tributaryOnlyKm2.toFixed(2)} arroyos
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Floating Pop-up on Clicked Crossing Point with Waterway Contribution & Clickable Info Icons */}
            {activePopup === 'crossing' && selectedImpact && crossingPopupPixel && (() => {
              const wrapW = mapWrapperRef.current?.clientWidth ?? 640;
              const wrapH = mapWrapperRef.current?.clientHeight ?? 430;
              const xPct = Math.max(
                14,
                Math.min(86, (crossingPopupPixel.x / Math.max(1, wrapW)) * 100)
              );
              const yPct = Math.max(
                10,
                Math.min(90, (crossingPopupPixel.y / Math.max(1, wrapH)) * 100)
              );
              const showBelow = yPct < 48;

              return (
                <div
                  role="dialog"
                  aria-label="Detalle del punto de cruce"
                  style={
                    wrapW < 520
                      ? {left: '10px', right: '10px', bottom: '10px'}
                      : {left: `${xPct}%`, top: `${yPct}%`}
                  }
                  className={`ui-popover-in absolute z-[950] sm:w-80 apple-popover rounded-[18px] p-3.5 text-xs ${
                    wrapW < 520
                      ? ''
                      : `-translate-x-1/2 ${
                          showBelow
                            ? 'translate-y-3'
                            : '-translate-y-[calc(100%+12px)]'
                        }`
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-black/[0.06] dark:border-white/[0.08]">
                    <div className="min-w-0">
                      <div className="text-[10.5px] font-semibold text-[#33658A] dark:text-[#55DDE0]">
                        {selectedImpact.kindLabel}
                      </div>
                      <div className="font-semibold text-[13px] tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                        {selectedImpact.name}
                      </div>
                      <div className="text-[10.5px] text-[#6e6e73] dark:text-[#a1a1aa] truncate mt-0.5">
                        {selectedImpact.waterwayLabel}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setActivePopup(null);
                        setShowMethodModal(false);
                      }}
                      aria-label="Cerrar pop-up de cruce"
                      className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white active:scale-95 transition-all cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="space-y-1.5 text-[11.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#6e6e73] dark:text-[#a1a1aa]">Cota SRTM</span>
                      <strong className="font-mono tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7]">
                        {selectedImpact.elevM.toFixed(1)} m (
                        {selectedImpact.heightAboveRiverM >= 0 ? '+' : ''}
                        {selectedImpact.heightAboveRiverM.toFixed(1)} m)
                      </strong>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#6e6e73] dark:text-[#a1a1aa]">Afectación</span>
                      <strong className="font-mono tabular-nums text-[#33658A] dark:text-[#55DDE0]">
                        {selectedImpact.impactLabel}
                      </strong>
                    </div>
                    {selectedImpactTopo && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#6e6e73] dark:text-[#a1a1aa]">Estado DEM</span>
                        <strong
                          className={`font-mono tabular-nums text-[11px] ${
                            selectedImpactTopo.status === 'avance-crecida'
                              ? 'text-orange-600 dark:text-orange-400'
                              : selectedImpactTopo.status === 'aporte-arroyo'
                                ? 'text-cyan-700 dark:text-cyan-300'
                                : selectedImpactTopo.status === 'cauce-normal' ||
                                    selectedImpactTopo.status === 'rio-base'
                                  ? 'text-sky-700 dark:text-sky-300'
                                  : selectedImpactTopo.status === 'depresion-aislada'
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                          }`}
                        >
                          {selectedImpactTopo.status === 'avance-crecida'
                            ? `Avance crecida (~${selectedImpactTopo.depthM.toFixed(1)} m)`
                            : selectedImpactTopo.status === 'aporte-arroyo'
                              ? `Aporte arroyo (~${selectedImpactTopo.depthM.toFixed(1)} m)`
                              : selectedImpactTopo.status === 'cauce-normal'
                                ? 'Cauce normal'
                                : selectedImpactTopo.status === 'rio-base'
                                  ? `Río base (~${selectedImpactTopo.depthM.toFixed(1)} m)`
                                  : selectedImpactTopo.status === 'depresion-aislada'
                                    ? 'Depresión aislada'
                                    : 'Seco (sobre cota)'}
                        </strong>
                      </div>
                    )}

                    {selectedImpactContribution ? (
                      <div className="mt-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] space-y-1">
                        <div className="text-[11px] font-semibold text-sky-900 dark:text-sky-300 truncate">
                          Aporte de este arroyo a la crecida
                        </div>
                        <div className="flex items-center justify-between gap-2 font-mono tabular-nums">
                          <span className="font-bold text-sky-700 dark:text-sky-300">
                            {selectedImpactContribution.sharePct.toFixed(1)}% del aporte
                          </span>
                          <span className="text-[11px] text-[#1d1d1f] dark:text-[#f5f5f7]">
                            {selectedImpactContribution.dischargeM3s.toFixed(1)} m³/s · +
                            {selectedImpactContribution.stageImpactCm.toFixed(1)} cm
                          </span>
                        </div>
                        {tributaryStats.isDryReference && (
                          <div className="text-[10px] text-amber-700 dark:text-amber-300">
                            Ref. potencial (esc. 20 mm/h)
                          </div>
                        )}
                      </div>
                    ) : selectedImpact.category === 'rio' ? (
                      <div className="mt-2 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] text-[10.5px] text-[#6e6e73] dark:text-[#a1a1aa]">
                        Cauce principal receptor de los arroyos tributarios.
                      </div>
                    ) : null}
                  </div>

                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowMethodModal(true)}
                      className="inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-full bg-[#33658A]/10 hover:bg-[#33658A]/18 dark:bg-[#33658A]/18 dark:hover:bg-[#33658A]/28 text-[11px] font-semibold text-[#33658A] dark:text-[#55DDE0] active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Info className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Minutos
                    </button>
                    {selectedImpactContribution && (
                      <button
                        type="button"
                        onClick={() => setShowContributionMethodModal(true)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-full bg-cyan-500/12 hover:bg-cyan-500/20 dark:bg-cyan-400/16 dark:hover:bg-cyan-400/24 text-[11px] font-semibold text-cyan-800 dark:text-cyan-300 active:scale-[0.98] transition-all cursor-pointer whitespace-nowrap"
                      >
                        <BarChart3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Aporte a la crecida
                      </button>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Floating Pop-up on Clicked Waterway Polyline (Arroyo / Riachuelo / Río) */}
            {activePopup === 'waterway' &&
              (selectedWaterwayContribution || selectedReceivingRiver) &&
              crossingPopupPixel && (() => {
                const wrapW = mapWrapperRef.current?.clientWidth ?? 640;
                const wrapH = mapWrapperRef.current?.clientHeight ?? 430;
                const xPct = Math.max(
                  14,
                  Math.min(86, (crossingPopupPixel.x / Math.max(1, wrapW)) * 100)
                );
                const yPct = Math.max(
                  10,
                  Math.min(90, (crossingPopupPixel.y / Math.max(1, wrapH)) * 100)
                );
                const showBelow = yPct < 48;
                const trib = selectedWaterwayContribution;
                const river = selectedReceivingRiver;

                return (
                  <div
                    role="dialog"
                    aria-label="Aporte del arroyo o cauce a la crecida"
                    style={
                      wrapW < 520
                        ? {left: '10px', right: '10px', bottom: '10px'}
                        : {left: `${xPct}%`, top: `${yPct}%`}
                    }
                    className={`ui-popover-in absolute z-[950] sm:w-80 apple-popover rounded-[18px] p-3.5 text-xs ${
                      wrapW < 520
                        ? ''
                        : `-translate-x-1/2 ${
                            showBelow
                              ? 'translate-y-3'
                              : '-translate-y-[calc(100%+12px)]'
                          }`
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-black/[0.06] dark:border-white/[0.08]">
                      <div className="min-w-0">
                        <div className="text-[10.5px] font-semibold text-cyan-700 dark:text-cyan-400">
                          {trib
                            ? CATEGORY_META[trib.category].label
                            : 'Río principal · Cauce receptor'}
                        </div>
                        <div className="font-semibold text-[13px] tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                          {trib ? trib.name : river?.name}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setActivePopup(null);
                          setSelectedWaterwayKey(null);
                        }}
                        aria-label="Cerrar pop-up de cauce"
                        className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white active:scale-95 transition-all cursor-pointer shrink-0"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    {trib ? (
                      <div className="space-y-2 text-[11.5px]">
                        <div className="rounded-xl bg-sky-50/90 dark:bg-sky-950/45 border border-sky-200/80 dark:border-sky-800/70 p-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] text-sky-900 dark:text-sky-200">
                              Suma a la crecida del río
                            </span>
                            <strong className="font-mono tabular-nums text-[13px] text-sky-700 dark:text-sky-300">
                              {trib.sharePct.toFixed(1)}%
                            </strong>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-sky-200/70 dark:bg-sky-900/60 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#0284c7] to-[#06b6d4]"
                              style={{width: `${Math.max(4, Math.min(100, trib.sharePct))}%`}}
                            />
                          </div>
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7] pt-0.5">
                            <span>Caudal: {trib.dischargeM3s.toFixed(1)} m³/s</span>
                            <span className="font-semibold text-cyan-700 dark:text-cyan-300">
                              +{trib.stageImpactCm.toFixed(1)} cm
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                          <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.05]">
                            <span className="text-[#6e6e73] dark:text-[#a1a1aa]">Largo</span>
                            <strong className="font-mono tabular-nums">{trib.totalLengthKm.toFixed(1)} km</strong>
                          </div>
                          <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-lg bg-black/[0.03] dark:bg-white/[0.05]">
                            <span className="text-[#6e6e73] dark:text-[#a1a1aa]">Cruces</span>
                            <strong className="font-mono tabular-nums">{trib.crossingCount}</strong>
                          </div>
                        </div>

                        {tributaryStats.isDryReference && (
                          <div className="text-[10.5px] text-amber-700 dark:text-amber-300">
                            Aporte potencial estimado con escenario base de 20 mm/h.
                          </div>
                        )}
                      </div>
                    ) : river ? (
                      <div className="space-y-1.5 text-[11.5px] text-[#6e6e73] dark:text-[#a1a1aa]">
                        <p>
                          Este río actúa como <strong className="text-[#1d1d1f] dark:text-[#f5f5f7]">cauce receptor</strong> del caudal aportado por los arroyos y canales locales ({tributaryStats.totalDischargeM3s.toFixed(1)} m³/s estimados en total).
                        </p>
                        <div className="flex items-center justify-between font-mono text-[11px] pt-1">
                          <span>Largo en distrito: {river.totalLengthKm.toFixed(1)} km</span>
                          <span>Cruces: {river.crossingCount}</span>
                        </div>
                      </div>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => setShowContributionMethodModal(true)}
                      className="mt-3 w-full inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-full bg-cyan-500/12 hover:bg-cyan-500/20 dark:bg-cyan-400/18 dark:hover:bg-cyan-400/26 text-[11.5px] font-semibold text-cyan-800 dark:text-cyan-300 active:scale-[0.98] transition-all cursor-pointer"
                    >
                      <BarChart3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      Aporte a la crecida
                    </button>
                  </div>
                );
              })()}

            {/* Methodology, Sources & Short Explanation Modal */}
            {showMethodModal &&
              selectedImpact &&
              createPortal(
                <div
                  role="dialog"
                  aria-modal="true"
                  aria-label="Metodología del cálculo de minutos de afectación"
                  className="fixed inset-0 z-[1400] flex items-end sm:items-center justify-center sm:p-5 bg-black/45 backdrop-blur-sm"
                  onClick={() => setShowMethodModal(false)}
                >
                  <div
                    className="ui-sheet-in w-full max-w-lg max-h-[min(90dvh,calc(100dvh-2.5rem))] flex flex-col apple-popover rounded-t-[26px] sm:rounded-[22px] overflow-hidden text-xs"
                    onClick={(e) => e.stopPropagation()}
                  >
                  <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
                    <span className="w-9 h-1 rounded-full bg-black/20 dark:bg-white/25" />
                  </div>
                  <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#33658A]/12 dark:bg-[#33658A]/20 text-[#33658A] dark:text-[#55DDE0] shrink-0">
                        <Info className="w-4 h-4" aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <h4 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                          Cálculo de minutos de afectación
                        </h4>
                        <p className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                          {selectedImpact.name} · {selectedImpact.waterwayLabel}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowMethodModal(false)}
                      aria-label="Cerrar metodología"
                      className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white active:scale-95 transition-all cursor-pointer shrink-0"
                    >
                      <X className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto">
                    <div className="rounded-lg border border-sky-200 dark:border-sky-800/70 bg-sky-50/70 dark:bg-sky-950/30 p-3 text-slate-700 dark:text-slate-300 leading-relaxed">
                      <div className="font-semibold text-sky-900 dark:text-sky-200 mb-1">
                        ¿Qué significa este tiempo?
                      </div>
                      Estima cuántos minutos u horas faltan para que la lluvia sature ese cruce o arroyo. Se calcula sumando el tiempo que tarda en empezar la lluvia más el tiempo que demora el agua en acumularse según el tamaño del cauce, la fuerza del aguacero, la altura sobre el río y si el suelo ya está mojado de días anteriores.
                    </div>

                    <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 space-y-2">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        Cálculo aplicado en este punto ({selectedImpact.impactLabel})
                      </div>
                      <div className="font-mono text-[11px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-2.5 py-1.5 text-slate-800 dark:text-slate-200">
                        Tiempo total = Inicio de lluvia + (Tipo cauce × Lluvia × Margen × Pendiente × Suelo × Nivel DMH)
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-slate-700 dark:text-slate-300">
                        <div>
                          Inicio lluvia:{' '}
                          <strong>
                            {selectedImpact.rainOnsetHours !== null
                              ? `${Math.round(selectedImpact.rainOnsetHours * 60)} min`
                              : 'Sin lluvia'}
                          </strong>
                        </div>
                        <div>
                          Demora escurrimiento:{' '}
                          <strong>
                            {selectedImpact.rainOnsetHours !== null
                              ? `${Math.round(selectedImpact.runoffDelayHours * 60)} min`
                              : '0 min'}
                          </strong>
                        </div>
                        <div>
                          Intensidad usada:{' '}
                          <strong>{selectedImpact.methodology.effectiveRateMmH} mm/h</strong>
                        </div>
                        <div>
                          Altura / Pendiente:{' '}
                          <strong>
                            +{selectedImpact.heightAboveRiverM.toFixed(1)} m ·{' '}
                            {selectedImpact.slopeDeg.toFixed(1)}°
                          </strong>
                        </div>
                        <div>
                          Lluvia previa (7d):{' '}
                          <strong>{selectedImpact.methodology.effectiveAntecedentMm} mm</strong>
                        </div>
                        <div>
                          Factor cauce / DMH:{' '}
                          <strong>
                            ×{selectedImpact.methodology.catMultiplier} / ×
                            {selectedImpact.methodology.dmhAlertFactor}
                          </strong>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        Fuentes de datos utilizadas
                      </div>
                      <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 list-disc pl-4">
                        <li>
                          <strong>DMH / DINAC Paraguay</strong> (EMAs y pluviómetros en vivo + nivel del río).
                        </li>
                        <li>
                          <strong>Pronóstico Horario de Precipitación</strong> (ventana de 48 h para inicio e intensidad en mm/h).
                        </li>
                        <li>
                          <strong>NASA POWER GPM</strong> (precipitación satelital de los últimos 7 días para saturación previa del suelo).
                        </li>
                        <li>
                          <strong>NASA / USGS SRTM 30 m (AWS Terrarium)</strong> (elevación del cruce y pendiente local).
                        </li>
                        <li>
                          <strong>OpenStreetMap (Overpass API)</strong> (ubicación de puentes, confluencias, arroyos y ríos).
                        </li>
                      </ul>
                    </div>
                  </div>
                  </div>
                </div>,
                document.body
              )}

            {/* Tributary Flood-Contribution Methodology Modal */}
            {showContributionMethodModal &&
              (() => {
                const focusTrib =
                  selectedWaterwayContribution ??
                  selectedImpactContribution ??
                  tributaryStats.tributaries[0] ??
                  null;

                return createPortal(
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label="Metodología del cálculo de aporte a la crecida"
                    className="fixed inset-0 z-[1410] flex items-end sm:items-center justify-center sm:p-5 bg-black/45 backdrop-blur-sm"
                    onClick={() => setShowContributionMethodModal(false)}
                  >
                    <div
                      className="ui-sheet-in w-full max-w-lg max-h-[min(90dvh,calc(100dvh-2.5rem))] flex flex-col apple-popover rounded-t-[26px] sm:rounded-[22px] overflow-hidden text-xs"
                      onClick={(e) => e.stopPropagation()}
                    >
                    <div className="sm:hidden flex justify-center pt-2.5 pb-0.5 shrink-0" aria-hidden="true">
                      <span className="w-9 h-1 rounded-full bg-black/20 dark:bg-white/25" />
                    </div>
                    <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-cyan-500/15 dark:bg-cyan-400/20 text-cyan-700 dark:text-cyan-300 shrink-0">
                          <BarChart3 className="w-4 h-4" aria-hidden="true" />
                        </span>
                        <div className="min-w-0">
                          <h4 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                            Aporte a la crecida del río
                          </h4>
                          <p className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                            {district.name} · Escenario {tributaryStats.effectiveRateMmH} mm/h
                            {tributaryStats.isDryReference ? ' (referencia potencial)' : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowContributionMethodModal(false)}
                        aria-label="Cerrar metodología de aporte"
                        className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white active:scale-95 transition-all cursor-pointer shrink-0"
                      >
                        <X className="w-4 h-4" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto">
                      <div className="rounded-lg border border-cyan-200 dark:border-cyan-800/70 bg-cyan-50/70 dark:bg-cyan-950/30 p-3 text-slate-700 dark:text-slate-300 leading-relaxed">
                        <div className="font-semibold text-cyan-900 dark:text-cyan-200 mb-1">
                          ¿Cómo se estima cuánto suma cada arroyo?
                        </div>
                        Se agrupan todos los tramos de cada arroyo o canal en el distrito y se estima su descarga pico usando el <strong>Método Racional</strong>. La proporción (%) indica qué fracción del aporte tributario local genera ese cauce, y el impacto en altura (+cm) traduce ese caudal total respecto al caudal base del río principal.
                      </div>

                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 space-y-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          Fórmulas aplicadas
                        </div>
                        <div className="space-y-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-200">
                          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-2.5 py-1.5">
                            1. Área proxy (Ley de Hack): A ≈ k × L^1.35 (km²)
                            <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                              k = 0.85 (arroyo) · k = 0.38 (riachuelo/canal)
                            </span>
                          </div>
                          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-2.5 py-1.5">
                            2. Caudal (Método Racional): Q = (C × i × A) / 3.6 (m³/s)
                            <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                              C: escorrentía (0.32–0.92 según tipo, pendiente, humedad y duración)
                            </span>
                          </div>
                          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-2.5 py-1.5">
                            3. Porcentaje de aporte: % = (Q_arroyo / ΣQ_tributarios) × 100
                          </div>
                          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded px-2.5 py-1.5">
                            4. Impacto referencial: Δh = 380 × ((1 + ΣQ_trib / Q_río)^0.6 − 1) (cm)
                            <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                              Repartido proporcionalmente según el % de cada cauce (máx. 450 cm).
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3 space-y-2">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          Valores activos en {district.name}
                          {focusTrib ? ` · foco: ${focusTrib.name}` : ''}
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[11px] font-mono text-slate-700 dark:text-slate-300">
                          <div>
                            Lluvia (i): <strong>{tributaryStats.effectiveRateMmH} mm/h</strong>
                          </div>
                          <div>
                            Suelo previo: <strong>{tributaryStats.effectiveAntecedentMm} mm</strong>
                          </div>
                          <div>
                            Caudal río activo:{' '}
                            <strong>
                              {tributaryStats.effectiveRiverDischargeM3s.toLocaleString('es-PY')} m³/s
                            </strong>
                            <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                              {tributaryStats.activeRiverDeltaQ > 0
                                ? `Base ${tributaryStats.riverBaseDischargeM3s.toLocaleString('es-PY')} + ${Math.round(tributaryStats.activeRiverDeltaQ).toLocaleString('es-PY')} trib. (+${tributaryStats.riverRiseM.toFixed(2)} m)`
                                : `Fuente: ${tributaryStats.riverFlowSource}`}
                            </span>
                          </div>
                          <div>
                            Suma tributaria:{' '}
                            <strong>
                              {tributaryStats.totalDischargeM3s.toFixed(1)} m³/s (+
                              {tributaryStats.totalStageImpactCm.toFixed(1)} cm)
                            </strong>
                          </div>
                          {focusTrib && (
                            <>
                              <div>
                                Largo / Área proxy:{' '}
                                <strong>
                                  {focusTrib.totalLengthKm.toFixed(2)} km / {focusTrib.areaKm2.toFixed(2)} km²
                                </strong>
                              </div>
                              <div>
                                Coef. C / Aporte:{' '}
                                <strong>
                                  {focusTrib.runoffCoeff.toFixed(2)} → {focusTrib.sharePct.toFixed(1)}%
                                </strong>
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          Fuentes y alcance
                        </div>
                        <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300 list-disc pl-4">
                          <li>
                            <strong>OpenStreetMap (Overpass API)</strong>: geometría y longitud mapeada de arroyos, canales y ríos (los ríos principales se muestran aparte como cauce receptor).
                          </li>
                          <li>
                            <strong>DMH / DINAC + Pronóstico horario</strong>: lluvia observada y proyectada en mm/h.
                          </li>
                          <li>
                            <strong>NASA POWER GPM (7 días)</strong>: saturación previa del suelo que ajusta el coeficiente de escorrentía C.
                          </li>
                          <li>
                            <strong>SRTM 30 m (AWS Terrarium)</strong>: pendiente media local por tramo.
                          </li>
                          <li>
                            <strong>Copernicus GloFAS v4</strong>: caudal base de referencia del río cuando está disponible.
                          </li>
                        </ul>
                        <div className="mt-2 rounded-md border border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/35 px-2.5 py-2 text-[10.5px] text-amber-900 dark:text-amber-200">
                          <strong>Importante:</strong> es una estimación hidrológica referencial basada en longitud mapeada y lluvia actual/simulada; <strong>no constituye aforo ni alerta oficial (DMH / SEN).</strong>
                        </div>
                      </div>
                    </div>
                  </div>
                  </div>,
                  document.body
                );
              })()}
          </div>

          {/* Right Legend & Selected Crossing Seed Card */}
          <div className={`${simplified ? 'hidden' : 'p-4 flex flex-col justify-between gap-4 bg-white dark:bg-slate-900 text-xs min-w-0'}`}>
            <div className="space-y-3">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Simbología de Red Hídrica y Semillas
              </div>
              <div className="space-y-2 text-[11px] text-slate-700 dark:text-slate-300">
                <div className="flex items-center gap-2">
                  <span className="w-5 h-1 bg-[#1d4ed8] inline-block rounded-full" />
                  <span>Ríos principales (cauce permanente)</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-5 h-0.5 bg-[#0284c7] inline-block rounded-full" />
                  <span>Arroyos tributarios urbanos y rurales</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-5 border-t-2 border-dashed border-[#38bdf8] inline-block" />
                  <span>Riachuelos, brazos y canales de drenaje</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-red-600 border border-white shadow-xs inline-block shrink-0" />
                  <span>Semilla de cruce vial / puente sobre cauce</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full bg-violet-600 border border-white shadow-xs inline-block shrink-0" />
                  <span>Semilla de confluencia (unión de cauces)</span>
                </div>
              </div>
            </div>

            {selectedImpact ? (
              <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50 dark:bg-slate-800/50 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-sky-800 dark:text-sky-400">
                    {selectedImpact.kindLabel}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                      selectedImpact.severity === 'Inmediato'
                        ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300'
                        : selectedImpact.severity === 'Corto plazo'
                          ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300'
                          : selectedImpact.severity === 'Monitoreo'
                            ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                            : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                    }`}
                  >
                    {selectedImpact.severity}
                  </span>
                </div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {selectedImpact.name}
                </div>
                <div className="text-[11px] text-slate-600 dark:text-slate-400">
                  {selectedImpact.waterwayLabel}
                </div>
                <div className="grid grid-cols-2 gap-2 pt-1 font-mono tabular-nums text-[11px]">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded p-2">
                    <div className="text-slate-500 dark:text-slate-400">Cota SRTM</div>
                    <div className="font-bold text-slate-900 dark:text-slate-100">
                      {selectedImpact.elevM.toFixed(1)} m (+
                      {selectedImpact.heightAboveRiverM.toFixed(1)} m)
                    </div>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded p-2">
                    <div className="flex items-center justify-between gap-1 text-slate-500 dark:text-slate-400">
                      <span>Afectación est.</span>
                      <button
                        type="button"
                        onClick={() => setShowMethodModal(true)}
                        title="Ver metodología del cálculo de minutos y fuente"
                        aria-label="Ver metodología del cálculo de minutos"
                        className="text-sky-700 hover:text-sky-900 dark:text-sky-400 dark:hover:text-sky-200 cursor-pointer"
                      >
                        <Info className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="font-bold text-sky-800 dark:text-sky-400">
                      {selectedImpact.impactLabel}
                    </div>
                  </div>
                </div>
                {selectedImpactContribution && (
                  <div className="bg-sky-50/80 dark:bg-sky-950/35 border border-sky-200/80 dark:border-sky-800/70 rounded p-2 space-y-1">
                    <div className="flex items-center justify-between gap-1 text-[10.5px] text-sky-900 dark:text-sky-200 font-semibold">
                      <span className="truncate">Aporte del cauce a la crecida</span>
                      <button
                        type="button"
                        onClick={() => setShowContributionMethodModal(true)}
                        title="Ver metodología del cálculo de aporte"
                        aria-label="Ver metodología del cálculo de aporte"
                        className="text-sky-700 hover:text-sky-900 dark:text-sky-300 cursor-pointer shrink-0"
                      >
                        <Info className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between font-mono tabular-nums text-[11px]">
                      <span className="font-bold text-sky-800 dark:text-sky-300">
                        {selectedImpactContribution.sharePct.toFixed(1)}%
                      </span>
                      <span className="text-slate-700 dark:text-slate-200">
                        {selectedImpactContribution.dischargeM3s.toFixed(1)} m³/s · +
                        {selectedImpactContribution.stageImpactCm.toFixed(1)} cm
                      </span>
                    </div>
                  </div>
                )}
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  {selectedImpact.lat.toFixed(5)}, {selectedImpact.lon.toFixed(5)}
                </div>
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400">
                Haz clic en una semilla de cruce del mapa para inspeccionar su cota y tiempo estimado de afectación.
              </div>
            )}
          </div>
        </div>

        {simplified && (
          <div className="px-3.5 sm:px-4 py-3 border-t border-black/[0.06] dark:border-white/[0.08] bg-white/85 dark:bg-[#13151c] space-y-2">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-5 gap-y-2 text-xs sm:text-[13px] font-medium text-slate-700 dark:text-slate-200">
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-1.5 bg-[#1d4ed8] inline-block rounded-full shrink-0" />
                Ríos
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 h-1 bg-[#0284c7] inline-block rounded-full shrink-0" />
                Arroyos
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-4 border-t-2 border-dashed border-[#38bdf8] inline-block shrink-0" />
                Canales
              </span>
              <span className="inline-flex items-center gap-2">
                <span className="w-3 h-3 rounded-full bg-red-600 border border-white inline-block shrink-0" />
                Puentes / cruces
              </span>
              <span className="inline-flex items-center gap-2 col-span-2 sm:col-span-1">
                <span className="w-3 h-3 rounded-full bg-violet-600 border border-white inline-block shrink-0" />
                Unión de arroyos
              </span>
            </div>
            <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
              Tocá un cruce o un arroyo en el mapa para ver su estado y cuánto suma a la crecida.
            </p>
          </div>
        )}
      </section>

      {/* Section 1B: Unified Tabbed Panel — Aportes a la crecida & Tiempo de afectación (Minutos) */}
      <section
        id="tributary-contribution-menu"
        ref={contributionSectionRef}
        className="apple-surface rounded-[22px] overflow-hidden min-w-0 scroll-mt-20"
      >
        <div className="px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/70 flex flex-wrap items-center justify-between gap-3">
          {/* Left: short aesthetic title + single methodology info icon */}
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`inline-flex items-center justify-center w-8 h-8 rounded-xl shrink-0 transition-colors ${
                analysisTab === 'aportes'
                  ? 'bg-cyan-500/12 dark:bg-cyan-400/18 text-cyan-700 dark:text-cyan-300'
                  : 'bg-[#33658A]/12 dark:bg-[#33658A]/20 text-[#33658A] dark:text-[#55DDE0]'
              }`}
            >
              {analysisTab === 'aportes' ? (
                <BarChart3 className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Clock className="w-4 h-4" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="text-[13.5px] sm:text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                  {analysisTab === 'aportes' ? 'Aportes a la crecida' : 'Tiempo de afectación'}
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    analysisTab === 'aportes'
                      ? setShowContributionMethodModal(true)
                      : setShowMethodModal(true)
                  }
                  title={
                    analysisTab === 'aportes'
                      ? 'Metodología de aporte a la crecida'
                      : 'Metodología de minutos de afectación'
                  }
                  aria-label={
                    analysisTab === 'aportes'
                      ? 'Metodología de aporte a la crecida'
                      : 'Metodología de minutos de afectación'
                  }
                  className={`inline-flex items-center justify-center w-5 h-5 rounded-full active:scale-95 transition-all cursor-pointer shrink-0 ${
                    analysisTab === 'aportes'
                      ? 'bg-cyan-500/12 hover:bg-cyan-500/22 dark:bg-cyan-400/18 dark:hover:bg-cyan-400/28 text-cyan-700 dark:text-cyan-300'
                      : 'bg-[#33658A]/12 hover:bg-[#33658A]/22 dark:bg-[#33658A]/20 dark:hover:bg-[#33658A]/30 text-[#33658A] dark:text-[#55DDE0]'
                  }`}
                >
                  <Info className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[260px] sm:max-w-[300px]">
                {analysisTab === 'aportes'
                  ? tributaryStats.isDryReference
                    ? `Ref. 20 mm/h · ${district.name}`
                    : effectiveSimParams.isSimMode
                      ? `${tributaryStats.effectiveRateMmH} mm/h · ${simDurationHours} h · +${effectiveSimParams.riverRiseM.toFixed(2)} m`
                      : `${district.name} · ${tributaryStats.effectiveRateMmH} mm/h en vivo`
                  : effectiveSimParams.isSimMode
                    ? `${effectiveSimParams.activeRateMmH} mm/h · Cota ref. ${effectiveSimParams.effectiveRiverLevelM.toFixed(1)} m`
                    : `DMH en vivo · Cota ref. ${riverBaselineM.toFixed(1)} m`}
              </p>
            </div>
          </div>

          {/* Center: Apple-style segmented panel switcher (Aportes / Minutos) */}
          <div
            role="tablist"
            aria-label="Paneles de análisis hídrico"
            className="inline-flex items-center gap-0.5 p-1 rounded-full bg-black/[0.06] dark:bg-white/[0.09] text-[12px] shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={analysisTab === 'aportes'}
              onClick={() => {
                setAnalysisTab('aportes');
                setContributionExpanded(true);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full font-semibold transition-all cursor-pointer whitespace-nowrap ${
                analysisTab === 'aportes'
                  ? 'bg-white dark:bg-[#2c2f3a] text-cyan-800 dark:text-cyan-300 shadow-[0_1px_3px_rgba(0,0,0,0.14)]'
                  : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" aria-hidden="true" />
              Aportes
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analysisTab === 'minutos'}
              onClick={() => {
                setAnalysisTab('minutos');
                setContributionExpanded(true);
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full font-semibold transition-all cursor-pointer whitespace-nowrap ${
                analysisTab === 'minutos'
                  ? 'bg-white dark:bg-[#2c2f3a] text-[#33658A] dark:text-[#55DDE0] shadow-[0_1px_3px_rgba(0,0,0,0.14)]'
                  : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
              }`}
            >
              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
              Minutos
            </button>
          </div>

          {/* Right: collapse chevron */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setContributionExpanded((v) => !v)}
              aria-expanded={contributionExpanded}
              aria-label={contributionExpanded ? 'Contraer panel' : 'Expandir panel'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 hover:bg-black/[0.04] dark:hover:bg-white/[0.1] cursor-pointer"
            >
              {contributionExpanded ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {contributionExpanded && analysisTab === 'aportes' && (
          <div role="tabpanel" aria-label="Aportes a la crecida" className="p-3.5 sm:p-4 space-y-3.5">
            {/* Summary Strip */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3 text-xs">
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.04] p-2.5 sm:p-3 min-w-0">
                <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Caudal tributario
                </div>
                <div className="text-sm sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                  {wwLoading ? '...' : `${tributaryStats.totalDischargeM3s.toFixed(1)} m³/s`}
                </div>
              </div>
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-cyan-50/60 dark:bg-cyan-950/30 p-2.5 sm:p-3 min-w-0">
                <div className="flex items-center justify-between gap-1 text-[10.5px] sm:text-[11px] text-cyan-900 dark:text-cyan-300">
                  <span className="truncate">Impacto en crecida</span>
                  <button
                    type="button"
                    onClick={() => setShowContributionMethodModal(true)}
                    title="Cómo se estima este aumento en cm"
                    aria-label="Cómo se estima este aumento en cm"
                    className="text-cyan-700 dark:text-cyan-300 hover:opacity-80 cursor-pointer shrink-0"
                  >
                    <Info className="w-3 h-3" aria-hidden="true" />
                  </button>
                </div>
                <div className="text-sm sm:text-lg font-mono tabular-nums font-bold text-cyan-800 dark:text-cyan-300 mt-0.5 truncate">
                  {wwLoading ? '...' : `+${tributaryStats.totalStageImpactCm.toFixed(1)} cm`}
                </div>
              </div>
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.04] p-2.5 sm:p-3 min-w-0">
                <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Cauces activos
                </div>
                <div className="text-sm sm:text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-0.5 truncate">
                  {wwLoading ? '...' : tributaryStats.tributaries.length}
                </div>
              </div>
            </div>

            {wwLoading ? (
              <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Agrupando arroyos y estimando aportes para {district.name}...
              </div>
            ) : tributaryStats.tributaries.length === 0 ? (
              <div className="py-5 px-3 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] text-center text-xs text-slate-500 dark:text-slate-400">
                No se detectaron arroyos o canales tributarios mapeados dentro de {district.name}.
              </div>
            ) : (
              <div className="space-y-2">
                {(showAllContributions
                  ? tributaryStats.tributaries
                  : tributaryStats.tributaries.slice(0, 8)
                ).map((trib) => {
                  const isSelected = selectedWaterwayKey === trib.key;
                  const dotColor =
                    trib.category === 'arroyo' ? 'bg-[#0284c7]' : 'bg-[#38bdf8]';
                  const barCls =
                    trib.category === 'arroyo'
                      ? 'from-[#0284c7] to-[#06b6d4]'
                      : 'from-[#38bdf8] to-[#22d3ee]';
                  return (
                    <button
                      key={trib.key}
                      type="button"
                      onClick={() => {
                        setSelectedWaterwayKey(trib.key);
                        setWaterwayPopupLatLng({
                          lat: trib.anchorLat,
                          lon: trib.anchorLon,
                        });
                        setActivePopup('waterway');
                        setShowMethodModal(false);
                        setShowContributionMethodModal(false);
                        if (filterMode === 'cruces' || filterMode === 'rio') {
                          setFilterMode('todos');
                        }
                        const map = mapRef.current;
                        if (map) {
                          map.fitBounds(trib.bounds, {
                            padding: [36, 36],
                            maxZoom: 14,
                            animate: true,
                          });
                        }
                        mapWrapperRef.current?.scrollIntoView({
                          behavior: 'smooth',
                          block: 'center',
                        });
                      }}
                      className={`w-full text-left rounded-xl border px-3 py-2.5 transition-all cursor-pointer ${
                        isSelected
                          ? 'border-cyan-500/80 dark:border-cyan-400/70 bg-cyan-50/70 dark:bg-cyan-950/35 ring-1 ring-cyan-500/30'
                          : 'border-black/[0.06] dark:border-white/[0.08] bg-white dark:bg-[#13151c] hover:bg-black/[0.025] dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`} />
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {trib.name}
                          </span>
                          <span className="hidden sm:inline text-[10.5px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {CATEGORY_META[trib.category].label} · {trib.totalLengthKm.toFixed(1)} km
                            {trib.crossingCount > 0 ? ` · ${trib.crossingCount} cruces` : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2.5 font-mono tabular-nums shrink-0 text-[11.5px]">
                          <span className="font-bold text-sky-700 dark:text-sky-300">
                            {trib.sharePct.toFixed(1)}%
                          </span>
                          <span className="hidden sm:inline text-slate-600 dark:text-slate-300">
                            {trib.dischargeM3s.toFixed(1)} m³/s
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-cyan-500/12 dark:bg-cyan-400/18 text-cyan-800 dark:text-cyan-300 font-semibold text-[10.5px]">
                            +{trib.stageImpactCm.toFixed(1)} cm
                          </span>
                        </div>
                      </div>

                      <div className="mt-1.5 h-2 w-full rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
                        <div
                          className={`h-full rounded-full bg-gradient-to-r ${barCls} transition-all duration-300`}
                          style={{width: `${Math.max(2.5, Math.min(100, trib.sharePct))}%`}}
                        />
                      </div>

                      <div className="sm:hidden mt-1 flex items-center justify-between text-[10.5px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        <span>
                          {trib.totalLengthKm.toFixed(1)} km · {trib.crossingCount} cruces
                        </span>
                        <span>{trib.dischargeM3s.toFixed(1)} m³/s</span>
                      </div>
                    </button>
                  );
                })}

                {tributaryStats.tributaries.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllContributions((v) => !v)}
                    className="w-full py-2 text-xs font-semibold text-[#33658A] dark:text-[#55DDE0] hover:bg-black/[0.03] dark:hover:bg-white/[0.05] rounded-xl cursor-pointer transition-colors"
                  >
                    {showAllContributions
                      ? 'Mostrar solo los 8 mayores'
                      : `Ver todos los cauces (${tributaryStats.tributaries.length})`}
                  </button>
                )}
              </div>
            )}

            {/* Receiving river footer note */}
            <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                <Waves className="w-3.5 h-3.5 text-[#1d4ed8] dark:text-blue-400 shrink-0" aria-hidden="true" />
                <span>
                  Cauce receptor:{' '}
                  <strong className="text-slate-800 dark:text-slate-200">
                    {tributaryStats.receivingRivers.length > 0
                      ? tributaryStats.receivingRivers.map((r) => r.name).join(', ')
                      : district.riverSystem}
                  </strong>{' '}
                  (
                  {tributaryStats.riverRiseM > 0
                    ? `crecida ${tributaryStats.effectiveRiverDischargeM3s.toLocaleString('es-PY')} m³/s · base ${tributaryStats.riverBaseDischargeM3s.toLocaleString('es-PY')} m³/s`
                    : `base ${tributaryStats.riverBaseDischargeM3s.toLocaleString('es-PY')} m³/s`}{' '}
                  · {tributaryStats.riverFlowSource})
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowContributionMethodModal(true)}
                className="inline-flex items-center gap-1 font-semibold text-cyan-700 dark:text-cyan-300 hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
              >
                <Info className="w-3 h-3" aria-hidden="true" />
                Ver metodología
              </button>
            </div>
          </div>
        )}

        {contributionExpanded && analysisTab === 'minutos' && (
          <div role="tabpanel" aria-label="Tiempo de afectación" className="p-3.5 sm:p-4 space-y-3.5">
            {/* Summary Strip */}
            {(() => {
              const immediateCount = impactTargets.filter((t) => t.severity === 'Inmediato').length;
              const shortTermCount = impactTargets.filter((t) => t.severity === 'Corto plazo').length;
              const fastest = impactTargets.find((t) => t.totalImpactHours !== null) ?? null;
              return (
                <div className="grid grid-cols-3 gap-2 sm:gap-3 text-xs">
                  <div
                    className={`rounded-2xl border p-2.5 sm:p-3 min-w-0 ${
                      immediateCount > 0
                        ? 'border-red-500/20 bg-red-50/60 dark:bg-red-950/25'
                        : 'border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.04]'
                    }`}
                  >
                    <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Inmediatos (≤ 2.5 h)
                    </div>
                    <div
                      className={`text-sm sm:text-lg font-mono tabular-nums font-bold mt-0.5 truncate ${
                        immediateCount > 0
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {wwLoading ? '...' : immediateCount}
                    </div>
                  </div>
                  <div
                    className={`rounded-2xl border p-2.5 sm:p-3 min-w-0 ${
                      shortTermCount > 0
                        ? 'border-amber-500/20 bg-amber-50/60 dark:bg-amber-950/25'
                        : 'border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.04]'
                    }`}
                  >
                    <div className="text-[10.5px] sm:text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      Corto plazo (≤ 8 h)
                    </div>
                    <div
                      className={`text-sm sm:text-lg font-mono tabular-nums font-bold mt-0.5 truncate ${
                        shortTermCount > 0
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {wwLoading ? '...' : shortTermCount}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-[#33658A]/20 dark:border-[#55DDE0]/25 bg-[#33658A]/[0.06] dark:bg-[#33658A]/[0.12] p-2.5 sm:p-3 min-w-0">
                    <div className="flex items-center justify-between gap-1 text-[10.5px] sm:text-[11px] text-[#33658A] dark:text-[#55DDE0]">
                      <span className="truncate">Próximo impacto</span>
                      <button
                        type="button"
                        onClick={() => setShowMethodModal(true)}
                        title="Cómo se calculan los minutos"
                        aria-label="Cómo se calculan los minutos"
                        className="hover:opacity-80 cursor-pointer shrink-0"
                      >
                        <Info className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="text-sm sm:text-lg font-mono tabular-nums font-bold text-[#33658A] dark:text-[#55DDE0] mt-0.5 truncate">
                      {wwLoading
                        ? '...'
                        : fastest
                          ? formatHoursMinutes(fastest.totalImpactHours!)
                          : 'Estable'}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Compact 36-hour rainfall bar timeline */}
            {rainData && rainData.hourlyForecast.length > 0 && (
              <div className="rounded-2xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] p-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Precipitación horaria (36 h)
                  </span>
                  <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    {summary?.peakHourIso
                      ? `Pico: ${formatHourShort(summary.peakHourIso)} (${summary.peakRateMmH} mm/h)`
                      : 'Sin picos significativos'}
                  </span>
                </div>
                <div className="flex items-end gap-1 h-14 pt-1 overflow-x-auto">
                  {rainData.hourlyForecast.slice(0, 36).map((pt) => {
                    const maxBar = Math.max(
                      5,
                      ...rainData.hourlyForecast.slice(0, 36).map((p) => p.precipMmH)
                    );
                    const pct =
                      pt.precipMmH > 0
                        ? Math.max(12, Math.round((pt.precipMmH / maxBar) * 100))
                        : Math.max(5, Math.round(pt.probPct * 0.25));
                    return (
                      <div
                        key={pt.timeIso}
                        title={`${formatHourShort(pt.timeIso)}: ${pt.precipMmH} mm/h · Prob ${pt.probPct}%`}
                        className="flex-1 min-w-[8px] h-full flex flex-col justify-end"
                      >
                        <div
                          className={`w-full rounded-t transition-all ${
                            pt.precipMmH >= 10
                              ? 'bg-red-500'
                              : pt.precipMmH >= 2
                                ? 'bg-[#33658A] dark:bg-[#33658A]'
                                : pt.precipMmH > 0
                                  ? 'bg-sky-400'
                                  : 'bg-black/[0.08] dark:bg-white/[0.12]'
                          }`}
                          style={{height: `${pct}%`}}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 dark:text-slate-500">
                  <span>Ahora</span>
                  <span>+12 h</span>
                  <span>+24 h</span>
                  <span>+36 h</span>
                </div>
              </div>
            )}

            {/* Impact Timeline List */}
            {wwLoading ? (
              <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Calculando tiempos de afectación para {district.name}...
              </div>
            ) : impactTargets.length === 0 ? (
              <div className="py-5 px-3 rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03] text-center text-xs text-slate-500 dark:text-slate-400">
                Sin cruces mapeados dentro de este polígono.
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="overflow-x-auto rounded-2xl border border-black/[0.06] dark:border-white/[0.08]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-slate-500 dark:text-slate-400 bg-black/[0.025] dark:bg-white/[0.04]">
                        <th className="py-2 px-3 font-medium">Cruce / Sector</th>
                        <th className="hidden md:table-cell py-2 px-3 font-medium">Cauce</th>
                        <th className="hidden sm:table-cell py-2 px-3 font-medium text-right">Cota</th>
                        <th className="py-2 px-3 font-medium text-right">Tiempo</th>
                        <th className="py-2 px-3 font-medium">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                      {(showAllImpactRows ? impactTargets : impactTargets.slice(0, 10)).map((row) => (
                        <tr
                          key={row.id}
                          onClick={() => {
                            const cr = crossingById.get(row.id);
                            setSelectedCrossingId(row.id);
                            setSelectedWaterwayKey(
                              cr && cr.waterwayCategory !== 'rio'
                                ? getWaterwayGroupKey(cr.waterwayCategory, cr.waterwayName)
                                : null
                            );
                            setActivePopup('crossing');
                            setShowMethodModal(false);
                            setShowContributionMethodModal(false);
                            if (mapRef.current) {
                              mapRef.current.setView([row.lat, row.lon], 14, {animate: true});
                            }
                            mapWrapperRef.current?.scrollIntoView({
                              behavior: 'smooth',
                              block: 'center',
                            });
                          }}
                          className={`cursor-pointer transition-colors ${
                            selectedCrossingId === row.id
                              ? 'bg-[#33658A]/[0.08] dark:bg-[#33658A]/[0.16]'
                              : 'bg-white dark:bg-[#13151c] hover:bg-black/[0.025] dark:hover:bg-white/[0.05]'
                          }`}
                        >
                          <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-slate-100">
                            <span className="inline-flex items-center gap-1.5 min-w-0">
                              <MapPin className="w-3 h-3 text-slate-400 dark:text-slate-500 shrink-0" aria-hidden="true" />
                              <span className="truncate max-w-[180px] sm:max-w-[260px]">{row.name}</span>
                            </span>
                            <span className="block md:hidden text-[10.5px] font-normal text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                              {row.waterwayLabel}
                            </span>
                          </td>
                          <td className="hidden md:table-cell py-2.5 px-3 text-slate-600 dark:text-slate-300 truncate max-w-[220px]">
                            {row.waterwayLabel}
                          </td>
                          <td className="hidden sm:table-cell py-2.5 px-3 font-mono tabular-nums text-right whitespace-nowrap text-slate-600 dark:text-slate-300">
                            {row.elevM.toFixed(1)} m ({row.heightAboveRiverM >= 0 ? '+' : ''}
                            {row.heightAboveRiverM.toFixed(1)} m)
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums font-semibold text-right whitespace-nowrap text-slate-900 dark:text-slate-100">
                            {row.impactLabel}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-block px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                                row.severity === 'Inmediato'
                                  ? 'bg-red-100 dark:bg-red-950/60 text-red-800 dark:text-red-300'
                                  : row.severity === 'Corto plazo'
                                    ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-800 dark:text-orange-300'
                                    : row.severity === 'Monitoreo'
                                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                      : 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {row.severity}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {impactTargets.length > 10 && (
                  <button
                    type="button"
                    onClick={() => setShowAllImpactRows((v) => !v)}
                    className="w-full py-2 text-xs font-semibold text-[#33658A] dark:text-[#55DDE0] hover:bg-black/[0.03] dark:hover:bg-white/[0.05] rounded-xl cursor-pointer transition-colors"
                  >
                    {showAllImpactRows
                      ? 'Mostrar solo los 10 más urgentes'
                      : `Ver todos los cruces y sectores (${impactTargets.length})`}
                  </button>
                )}
              </div>
            )}

            <div className="pt-2 border-t border-black/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span>
                Toca cualquier cruce o sector para ubicarlo en el mapa.
              </span>
              <button
                type="button"
                onClick={() => setShowMethodModal(true)}
                className="inline-flex items-center gap-1 font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
              >
                <Info className="w-3 h-3" aria-hidden="true" />
                Ver metodología
              </button>
            </div>
          </div>
        )}
      </section>


      {/* Section 3: DMH Paraguay EMAs & Automatic Rainfall Gauges */}
      <section className={simplified ? 'hidden' : 'grid grid-cols-1 lg:grid-cols-2 gap-5 min-w-0'}>
        <div className="apple-surface rounded-[22px] overflow-hidden min-w-0">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                EMAs Cercanas (DMH Paraguay)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Estaciones meteorológicas automáticas más próximas a {district.name}
              </p>
            </div>
            <Droplets className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
          </div>

          {rainError ? (
            <div className="p-4 text-xs text-red-700 dark:text-red-400">{rainError}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-950/40">
                    <th className="py-2 px-3 font-medium">Estación / Depto.</th>
                    <th className="py-2 px-3 font-medium text-right">Dist.</th>
                    <th className="py-2 px-3 font-medium text-right">Temp / HR</th>
                    <th className="py-2 px-3 font-medium text-right">Lluvia</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {(rainData?.nearestEmas ?? []).map((st) => (
                    <tr key={`${st.code}-${st.name}`} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                      <td className="py-2 px-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{st.name}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {st.department} · {st.txStatus}
                        </div>
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {st.distanceKm} km
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {st.tempC != null ? `${st.tempC.toFixed(1)} °C` : 'S/D'} ·{' '}
                        {st.humidityPct != null ? `${st.humidityPct}%` : 'S/D'}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums font-semibold text-right text-sky-800 dark:text-sky-400 whitespace-nowrap">
                        {st.precipMm != null ? `${st.precipMm.toFixed(1)} mm` : '0.0 mm'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="apple-surface rounded-[22px] overflow-hidden min-w-0">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Precipitación Automática DMH (Acumulado Hoy)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {rainData && rainData.deptAccumStations.length > 0
                  ? `Registros activos en ${district.department}`
                  : `Sin lluvias registradas en ${district.department} — Top nacional DMH`}
              </p>
            </div>
            <CloudRain className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0" aria-hidden="true" />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-950/40">
                  <th className="py-2 px-3 font-medium">Estación</th>
                  <th className="py-2 px-3 font-medium">Departamento</th>
                  <th className="py-2 px-3 font-medium text-right">Acumulado</th>
                  <th className="py-2 px-3 font-medium text-right">Último dato</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {(rainData && rainData.deptAccumStations.length > 0
                  ? rainData.deptAccumStations
                  : rainData?.nationalAccumStations ?? []
                ).map((st) => (
                  <tr key={st.stationId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                      {st.stationName}
                    </td>
                    <td className="py-2 px-3 text-slate-600 dark:text-slate-400">{st.department}</td>
                    <td className="py-2 px-3 font-mono tabular-nums font-semibold text-right text-sky-800 dark:text-sky-400 whitespace-nowrap">
                      {st.valueMm.toFixed(1)} mm
                    </td>
                    <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {st.lastObserved.slice(11, 16) || st.txStatus}
                    </td>
                  </tr>
                ))}
                {rainData &&
                  rainData.deptAccumStations.length === 0 &&
                  rainData.nationalAccumStations.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500 dark:text-slate-400">
                        Sin acumulados significativos reportados en las últimas horas por la red DMH.
                      </td>
                    </tr>
                  )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <div className={simplified ? 'hidden' : 'px-4 py-2.5 border border-amber-200 dark:border-amber-900/60 bg-amber-50/80 dark:bg-amber-950/40 rounded-lg text-[11px] text-amber-900 dark:text-amber-200 flex items-center gap-2'}>
        <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" aria-hidden="true" />
        <span>
          <strong>Nota técnica:</strong> Los tiempos de concentración y umbrales combinados (DMH + NASA POWER GPM) son cálculos técnicos de monitoreo y referencia. <strong>No constituyen alerta oficial (DMH / SEN).</strong>
        </span>
      </div>
    </div>
  );
};
