import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CloudRain,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Map as MapIcon,
  MapPin,
  Megaphone,
  MessageSquare,
  Phone,
  Radio,
  RefreshCw,
  Route,
  RouteOff,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Waves,
} from 'lucide-react';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import type {EvaluatedShelter} from '../utils/shelterExcelParser';
import type {IsolationSummarySnapshot} from '../utils/isolationSimulator';
import type {LiveHydroSummary} from './HydrologyLivePanel';
import type {LiveMapSummary} from './AsuncionTopoCanvas';
import type {BarrioGeoFeature} from '../utils/barrioExposureScanner';
import {
  type BarrioHazardReport,
  type HazardRiskLevel,
  analyzeBarrioHazard,
  analyzeDistrictHazard,
} from '../utils/barrioBulletinAnalyzer';
import {
  type RoutingCrossingInput,
  classifyBarriosRisk,
  computeSafeEvacuationRoute,
  evaluateCrossingsForRouting,
} from '../utils/safeEvacuationRouter';
import {prefetchTerrariumBounds} from '../utils/terrariumElevation';
import {apiUrl} from '../utils/apiBase';
import {CustomSelect} from './CustomSelect';
import {BarrioSelectorMinimap} from './BarrioSelectorMinimap';

interface BarrioOption {
  id: string;
  name: string;
  rawName: string;
  lat: number;
  lon: number;
  feature: BarrioGeoFeature;
}

interface RankedShelter extends EvaluatedShelter {
  distanceKm: number;
  sameBarrio: boolean;
}

type BulletinTone = 'informativo' | 'preventivo' | 'urgente';
type OutputTab = 'tarjeta' | 'whatsapp' | 'radio';
type BulletinScope = 'barrio' | 'distrito';

interface RainSnapshot {
  updatedLocal: string;
  advisoryActive: boolean;
  advisoryTitle: string;
  advisoryDetail: string;
  advisoryCoversDistrict: boolean | null;
  isRainingNow: boolean;
  accum24hMm: number;
  accum48hMm: number;
  accum72hMm: number;
  maxProb48h: number;
  peakRateMmH: number;
  hoursUntilRainStart: number | null;
  nearestStationName: string;
  nearestStationRainMm: number | null;
}

interface BoletinComunitarioPanelProps {
  district: ParaguayDistrict;
  riverBaselineM: number;
  liveHydro: LiveHydroSummary;
  liveMap?: LiveMapSummary;
  personsPerDwelling?: number;
  shelters: EvaluatedShelter[];
  isolationSummary: IsolationSummarySnapshot | null;
  isVisible: boolean;
  simplified?: boolean;
  onOpenIsolation?: () => void;
}

const DEFAULT_EMERGENCY_LINE =
  '911 Policía · 132 Bomberos · 141 SEME · SEN (021) 440-997';

const TONE_CONFIG: Record<
  BulletinTone,
  {
    label: string;
    cardHeaderTop: string;
    cardHeaderBottom: string;
    badgeText: string;
    accentColor: string;
    softBg: string;
    borderColor: string;
    leadText: string;
    radioOpening: string;
  }
> = {
  informativo: {
    label: 'Informativo',
    cardHeaderTop: '#1D4E6E',
    cardHeaderBottom: '#2B6E94',
    badgeText: 'BOLETÍN INFORMATIVO',
    accentColor: '#33658A',
    softBg: 'bg-sky-500/10 text-sky-800 dark:text-sky-300',
    borderColor: 'border-sky-500/25',
    leadText: 'Actualización vecinal del estado del río, lluvias y refugios.',
    radioOpening: 'Atención vecinos. Este es un informe actualizado del estado del agua.',
  },
  preventivo: {
    label: 'Preventivo',
    cardHeaderTop: '#B45309',
    cardHeaderBottom: '#D97706',
    badgeText: 'AVISO PREVENTIVO',
    accentColor: '#D97706',
    softBg: 'bg-amber-500/12 text-amber-800 dark:text-amber-300',
    borderColor: 'border-amber-500/30',
    leadText: 'Recomendamos precaución en zonas bajas y cruces cercanos a cauces.',
    radioOpening: 'Atención comunidad. Emitimos un aviso preventivo por lluvias o crecida del río.',
  },
  urgente: {
    label: 'Alerta urgente',
    cardHeaderTop: '#991B1B',
    cardHeaderBottom: '#DC2626',
    badgeText: 'ALERTA URGENTE',
    accentColor: '#DC2626',
    softBg: 'bg-red-500/12 text-red-800 dark:text-red-300',
    borderColor: 'border-red-500/30',
    leadText: 'Atención inmediata: evite zonas inundadas y ubique el refugio seguro más cercano.',
    radioOpening: 'Atención urgente vecinos. Se recomienda tomar precauciones de inmediato.',
  },
};

function formatSpanishDateTime(date: Date): string {
  try {
    return new Intl.DateTimeFormat('es-PY', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return date.toLocaleString('es-PY');
  }
}

function normalizeStr(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const LOWER_WORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'en', 'al']);
const ROMAN_NUMERALS = new Set(['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x']);

function formatBarrioName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';
  return cleaned
    .toLowerCase()
    .split(' ')
    .map((word, idx) => {
      if (ROMAN_NUMERALS.has(word)) return word.toUpperCase();
      if (idx > 0 && LOWER_WORDS.has(word)) return word;
      return word.replace(/(^|[-'/])([a-záéíóúñü])/gi, (_, sep: string, ch: string) => {
        return sep + ch.toUpperCase();
      });
    })
    .join(' ');
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function formatDistanceEs(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '';
  if (km < 1) {
    const meters = Math.max(50, Math.round((km * 1000) / 50) * 50);
    return `${meters} m`;
  }
  return `${km.toFixed(1).replace('.', ',')} km`;
}

function formatDistanceSpoken(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '';
  if (km < 1) {
    const meters = Math.max(50, Math.round((km * 1000) / 50) * 50);
    return `a unos ${meters} metros`;
  }
  return `a ${km.toFixed(1).replace('.', ' coma ')} kilómetros`;
}

function extractGeometryCenter(geometry: unknown): {lat: number; lon: number} | null {
  if (!geometry || typeof geometry !== 'object') return null;
  const g = geometry as {type?: string; coordinates?: unknown};
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  const visit = (node: unknown) => {
    if (!Array.isArray(node)) return;
    if (
      node.length >= 2 &&
      typeof node[0] === 'number' &&
      typeof node[1] === 'number'
    ) {
      const lon = node[0];
      const lat = node[1];
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      return;
    }
    for (const child of node) visit(child);
  };

  visit(g.coordinates);
  if (!Number.isFinite(minLat) || !Number.isFinite(minLon)) return null;
  return {lat: (minLat + maxLat) / 2, lon: (minLon + maxLon) / 2};
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function suggestedToneFromLive(
  liveHydro: LiveHydroSummary,
  rain: RainSnapshot | null,
  iso: IsolationSummarySnapshot | null,
  hazard: BarrioHazardReport | null
): BulletinTone {
  if (hazard) {
    if (hazard.riskLevel === 'critico') return 'urgente';
    if (hazard.riskLevel === 'alto' || hazard.riskLevel === 'vigilancia') {
      return 'preventivo';
    }
    return 'informativo';
  }
  if (
    liveHydro.dmhAlertStatus === 'Crítico' ||
    (iso && iso.pocketsCount >= 2 && iso.cutCrossingsCount >= 2)
  ) {
    return 'urgente';
  }
  if (
    liveHydro.dmhAlertStatus === 'Alerta' ||
    (liveHydro.dmhVariationCm ?? 0) >= 15 ||
    (rain && (rain.advisoryActive || rain.accum24hMm >= 25)) ||
    (iso && iso.pocketsCount > 0)
  ) {
    return 'preventivo';
  }
  return 'informativo';
}

const HAZARD_STYLES: Record<
  HazardRiskLevel,
  {
    card: string;
    badge: string;
    text: string;
    canvasFill: string;
    canvasStroke: string;
    canvasLabelColor: string;
  }
> = {
  critico: {
    card: 'bg-red-50/90 dark:bg-red-950/35 border-red-300/80 dark:border-red-900/60',
    badge: 'bg-red-600 text-white',
    text: 'text-red-800 dark:text-red-300',
    canvasFill: '#FEF2F2',
    canvasStroke: 'rgba(220,38,38,0.35)',
    canvasLabelColor: '#991B1B',
  },
  alto: {
    card: 'bg-orange-50/90 dark:bg-orange-950/30 border-orange-300/80 dark:border-orange-900/55',
    badge: 'bg-orange-600 text-white',
    text: 'text-orange-800 dark:text-orange-300',
    canvasFill: '#FFF7ED',
    canvasStroke: 'rgba(234,88,12,0.35)',
    canvasLabelColor: '#9A3412',
  },
  vigilancia: {
    card: 'bg-amber-50/85 dark:bg-amber-950/25 border-amber-300/75 dark:border-amber-900/50',
    badge: 'bg-amber-600 text-white',
    text: 'text-amber-800 dark:text-amber-300',
    canvasFill: '#FFFBEB',
    canvasStroke: 'rgba(217,119,6,0.32)',
    canvasLabelColor: '#92400E',
  },
  bajo: {
    card: 'bg-emerald-50/80 dark:bg-emerald-950/25 border-emerald-300/70 dark:border-emerald-900/45',
    badge: 'bg-emerald-600 text-white',
    text: 'text-emerald-800 dark:text-emerald-300',
    canvasFill: '#ECFDF5',
    canvasStroke: 'rgba(5,150,105,0.28)',
    canvasLabelColor: '#065F46',
  },
};

export const BoletinComunitarioPanel: React.FC<BoletinComunitarioPanelProps> = ({
  district,
  riverBaselineM,
  liveHydro,
  liveMap,
  personsPerDwelling,
  shelters,
  isolationSummary,
  isVisible,
  simplified = false,
  onOpenIsolation,
}) => {
  const [tone, setTone] = useState<BulletinTone>('informativo');
  const [toneManuallySet, setToneManuallySet] = useState(false);
  const [outputTab, setOutputTab] = useState<OutputTab>('tarjeta');

  const [includeDiagnosis, setIncludeDiagnosis] = useState(true);
  const [includeRiver, setIncludeRiver] = useState(true);
  const [includeRain, setIncludeRain] = useState(true);
  const [includeIsolation, setIncludeIsolation] = useState(true);
  const [includeShelters, setIncludeShelters] = useState(true);
  const [includeEmergency, setIncludeEmergency] = useState(true);

  const [localNote, setLocalNote] = useState('');
  const [emergencyLine, setEmergencyLine] = useState(DEFAULT_EMERGENCY_LINE);

  const [hazardReport, setHazardReport] = useState<BarrioHazardReport | null>(null);
  const [loadingHazard, setLoadingHazard] = useState(false);

  const [barrios, setBarrios] = useState<BarrioOption[]>([]);
  const [scopeMode, setScopeMode] = useState<BulletinScope>('barrio');
  const [selectedBarrioId, setSelectedBarrioId] = useState<string>('');
  const [selectedRouteShelterId, setSelectedRouteShelterId] = useState<string>('');
  const [loadingBarrios, setLoadingBarrios] = useState(false);
  const [showMinimap, setShowMinimap] = useState(false);
  const [routingCrossings, setRoutingCrossings] = useState<RoutingCrossingInput[]>([]);
  const [demRevision, setDemRevision] = useState(0);

  const [rain, setRain] = useState<RainSnapshot | null>(null);
  const [loadingRain, setLoadingRain] = useState(false);
  const [rainError, setRainError] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [cardPreviewUrl, setCardPreviewUrl] = useState<string>('');
  const [generatedAt, setGeneratedAt] = useState<Date>(() => new Date());

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Load real INE barrios for the selected district
  useEffect(() => {
    let cancelled = false;
    setLoadingBarrios(true);
    setBarrios([]);
    setSelectedBarrioId('');

    const load = async () => {
      try {
        const qs = new URLSearchParams({
          district: district.name,
          dpto: district.department,
        });
        const res = await fetch(apiUrl(`/api/geo/barrios?${qs.toString()}`));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const payload = await res.json();
        const features: BarrioGeoFeature[] = Array.isArray(payload?.features)
          ? payload.features
          : [];

        const seen = new Set<string>();
        const parsed: BarrioOption[] = [];
        features.forEach((f, idx) => {
          const rawName = String(f?.properties?.barrio || '').trim();
          if (!rawName) return;
          const center = extractGeometryCenter(f?.geometry);
          if (!center) return;
          const norm = normalizeStr(rawName);
          if (seen.has(norm)) return;
          seen.add(norm);
          const id = String(f?.properties?.claveBar || `${district.id}-b-${idx}`);
          parsed.push({
            id,
            name: formatBarrioName(rawName),
            rawName,
            lat: center.lat,
            lon: center.lon,
            feature: f,
          });
        });

        parsed.sort((a, b) => a.name.localeCompare(b.name, 'es'));
        if (cancelled) return;
        setBarrios(parsed);

        if (parsed.length > 0) {
          // Pick a central barrio by default (avoids extreme edge outliers like Chaco'i)
          let closest = parsed[0];
          let minD = haversineKm(district.lat, district.lon, closest.lat, closest.lon);
          for (const b of parsed) {
            const d = haversineKm(district.lat, district.lon, b.lat, b.lon);
            if (d < minD) {
              minD = d;
              closest = b;
            }
          }
          setSelectedBarrioId(closest.id);
        }
      } catch {
        if (!cancelled) {
          setBarrios([]);
          setSelectedBarrioId('');
        }
      } finally {
        if (!cancelled) setLoadingBarrios(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [district.id, district.name, district.department, district.lat, district.lon]);

  const selectedBarrio = useMemo(
    () =>
      scopeMode === 'barrio' && selectedBarrioId
        ? barrios.find((b) => b.id === selectedBarrioId) || null
        : null,
    [scopeMode, barrios, selectedBarrioId]
  );

  const targetLat = selectedBarrio?.lat ?? district.lat;
  const targetLon = selectedBarrio?.lon ?? district.lon;
  const locationHeadline = selectedBarrio
    ? `Barrio ${selectedBarrio.name}`
    : district.name;
  const locationSubline = selectedBarrio
    ? `${district.name} · ${district.department}`
    : district.department;

  // Prefetch district DEM tiles & OSM waterway crossings for barrio coloring and safe routing
  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;

    const south = district.lat - 0.085;
    const north = district.lat + 0.085;
    const west = district.lon - 0.095;
    const east = district.lon + 0.095;

    prefetchTerrariumBounds(south, north, west, east, 12)
      .then(() => {
        if (!cancelled) setDemRevision((r) => r + 1);
      })
      .catch(() => {
        // Fallback to synthetic district elevation gracefully (e.g. offline first visit)
      });

    const qs = new URLSearchParams({
      south: south.toFixed(4),
      west: west.toFixed(4),
      north: north.toFixed(4),
      east: east.toFixed(4),
      centerLat: district.lat.toFixed(4),
      centerLon: district.lon.toFixed(4),
    });

    fetch(apiUrl(`/api/geo/waterways?${qs.toString()}`))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        const list = Array.isArray(data?.crossings) ? data.crossings : [];
        const parsed: RoutingCrossingInput[] = list
          .filter(
            (c: Record<string, unknown>) =>
              typeof c?.lat === 'number' &&
              Number.isFinite(c.lat) &&
              typeof c?.lon === 'number' &&
              Number.isFinite(c.lon)
          )
          .map((c: Record<string, unknown>, idx: number) => ({
            id: String(c.id || `x-${idx}`),
            title: String(c.title || c.waterwayName || 'Cruce de cauce'),
            waterwayName: String(c.waterwayName || 'Cauce'),
            kind: c.kind === 'confluencia' ? 'confluencia' : 'puente-vial',
            lat: c.lat as number,
            lon: c.lon as number,
          }));
        setRoutingCrossings(parsed);
      })
      .catch(() => {
        if (!cancelled) setRoutingCrossings([]);
      });

    return () => {
      cancelled = true;
    };
  }, [isVisible, district.id, district.lat, district.lon]);

  // Reset chosen route target when switching barrio or district so it defaults to nearest
  useEffect(() => {
    setSelectedRouteShelterId('');
  }, [selectedBarrioId, district.id, scopeMode]);

  const fetchRain = useCallback(async () => {
    setLoadingRain(true);
    setRainError(null);
    try {
      const qs = new URLSearchParams({
        lat: String(targetLat),
        lon: String(targetLon),
        department: district.department,
      });
      const res = await fetch(apiUrl(`/api/hydrology/dmh-rainfall?${qs.toString()}`));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const nearest = Array.isArray(data?.nearestEmas) ? data.nearestEmas[0] : null;
      const summary = data?.rainSummary ?? {};
      const advisory = data?.advisory ?? {};
      setRain({
        updatedLocal: String(data?.updatedLocal || ''),
        advisoryActive: Boolean(advisory.active),
        advisoryTitle: String(advisory.title || ''),
        advisoryDetail: String(advisory.detail || ''),
        advisoryCoversDistrict:
          typeof advisory.coversDistrict === 'boolean'
            ? advisory.coversDistrict
            : null,
        isRainingNow: Boolean(summary.isRainingNow),
        accum24hMm: Number(summary.accum24hMm ?? 0),
        accum48hMm: Number(summary.accum48hMm ?? 0),
        accum72hMm: Number(summary.accum72hMm ?? 0),
        maxProb48h: Number(summary.maxProb48h ?? 0),
        peakRateMmH: Number(summary.peakRateMmH ?? 0),
        hoursUntilRainStart:
          typeof summary.hoursUntilRainStart === 'number'
            ? summary.hoursUntilRainStart
            : null,
        nearestStationName: nearest?.name || nearest?.city || '',
        nearestStationRainMm:
          typeof nearest?.precipMm === 'number' ? nearest.precipMm : null,
      });
      setGeneratedAt(new Date());
    } catch {
      setRainError('No se pudo actualizar el pronóstico de lluvia en este momento.');
    } finally {
      setLoadingRain(false);
    }
  }, [targetLat, targetLon, district.department]);

  useEffect(() => {
    if (!isVisible) return;
    fetchRain();
  }, [isVisible, fetchRain]);

  // Compute real hazard diagnosis for the selected barrio (or district)
  useEffect(() => {
    if (!isVisible) return;
    if (scopeMode === 'barrio' && loadingBarrios) return;

    const controller = new AbortController();
    setHazardReport(null);
    setLoadingHazard(true);

    const run = async () => {
      try {
        const rainAccum24hMm = rain?.accum24hMm ?? 0;
        const rainAdvisoryActive = Boolean(rain?.advisoryActive);

        const report = selectedBarrio
          ? await analyzeBarrioHazard({
              barrioFeature: selectedBarrio.feature,
              barrioDisplayName: selectedBarrio.name,
              barrioCenter: {lat: selectedBarrio.lat, lon: selectedBarrio.lon},
              district,
              riverBaselineM,
              liveHydro,
              shelters,
              rainAccum24hMm,
              rainAdvisoryActive,
              isolationSummary,
              personsPerDwelling,
              signal: controller.signal,
            })
          : await analyzeDistrictHazard({
              district,
              riverBaselineM,
              liveHydro,
              liveMap,
              shelters,
              rainAccum24hMm,
              rainAdvisoryActive,
              isolationSummary,
              signal: controller.signal,
            });

        if (!controller.signal.aborted) {
          setHazardReport(report);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (!controller.signal.aborted) {
          setHazardReport(null);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingHazard(false);
        }
      }
    };

    run();
    return () => controller.abort();
  }, [
    isVisible,
    scopeMode,
    loadingBarrios,
    selectedBarrio,
    district,
    riverBaselineM,
    liveHydro,
    liveMap,
    shelters,
    rain?.accum24hMm,
    rain?.advisoryActive,
    isolationSummary,
    personsPerDwelling,
  ]);

  useEffect(() => {
    if (!toneManuallySet) {
      setTone(suggestedToneFromLive(liveHydro, rain, isolationSummary, hazardReport));
    }
  }, [liveHydro, rain, isolationSummary, hazardReport, toneManuallySet]);

  const topSafeShelters = useMemo<RankedShelter[]>(() => {
    return shelters
      .filter((s) => s.zoneStatus === 'segura')
      .map((s) => {
        const hasCoords =
          typeof s.lat === 'number' &&
          Number.isFinite(s.lat) &&
          typeof s.lon === 'number' &&
          Number.isFinite(s.lon);
        const distanceKm = hasCoords
          ? haversineKm(targetLat, targetLon, s.lat as number, s.lon as number)
          : 9999;
        let sameBarrio = false;
        if (selectedBarrio && hasCoords) {
          try {
            sameBarrio = booleanPointInPolygon(
              [s.lon as number, s.lat as number],
              selectedBarrio.feature
            );
          } catch {
            sameBarrio = false;
          }
        }
        return {
          ...s,
          distanceKm,
          sameBarrio,
        };
      })
      .sort((a, b) => {
        if (selectedBarrio && a.sameBarrio !== b.sameBarrio) {
          return a.sameBarrio ? -1 : 1;
        }
        return a.distanceKm - b.distanceKm;
      })
      .slice(0, 3);
  }, [shelters, selectedBarrio, targetLat, targetLon]);

  const effectiveWaterM = useMemo(() => {
    if (
      typeof liveHydro.dmhEstimatedWaterMsnm === 'number' &&
      Number.isFinite(liveHydro.dmhEstimatedWaterMsnm)
    ) {
      return liveHydro.dmhEstimatedWaterMsnm;
    }
    if (Number.isFinite(riverBaselineM) && riverBaselineM > 0) {
      return riverBaselineM;
    }
    return district.riverBaselineM;
  }, [liveHydro.dmhEstimatedWaterMsnm, riverBaselineM, district.riverBaselineM]);

  const evaluatedCrossings = useMemo(
    () =>
      evaluateCrossingsForRouting(routingCrossings, district, effectiveWaterM),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [routingCrossings, district, effectiveWaterM, demRevision]
  );

  const barrioRiskMap = useMemo(() => {
    if (barrios.length === 0) return {};
    return classifyBarriosRisk({
      barrios,
      district,
      effectiveWaterM,
      hydroAlertStatus: liveHydro.dmhAlertStatus,
      crossings: evaluatedCrossings,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    barrios,
    district,
    effectiveWaterM,
    liveHydro.dmhAlertStatus,
    evaluatedCrossings,
    demRevision,
  ]);

  const activeRouteShelter = useMemo(() => {
    const withCoords = topSafeShelters.filter(
      (s) =>
        typeof s.lat === 'number' &&
        Number.isFinite(s.lat) &&
        typeof s.lon === 'number' &&
        Number.isFinite(s.lon)
    );
    if (withCoords.length === 0) return null;
    if (selectedRouteShelterId) {
      const found = withCoords.find((s) => s.id === selectedRouteShelterId);
      if (found) return found;
    }
    return withCoords[0];
  }, [topSafeShelters, selectedRouteShelterId]);

  const activeRoute = useMemo(() => {
    if (!activeRouteShelter) return null;
    return computeSafeEvacuationRoute({
      origin: {lat: targetLat, lon: targetLon},
      shelter: {
        id: activeRouteShelter.id,
        name: activeRouteShelter.name,
        lat: activeRouteShelter.lat as number,
        lon: activeRouteShelter.lon as number,
      },
      district,
      effectiveWaterM,
      crossings: evaluatedCrossings,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeRouteShelter,
    targetLat,
    targetLon,
    district,
    effectiveWaterM,
    evaluatedCrossings,
    demRevision,
  ]);

  const riverVariationText = useMemo(() => {
    const v = liveHydro.dmhVariationCm;
    if (v == null) return 'Sin variación informada hoy';
    if (v > 0) return `Subió ${v} cm en las últimas 24 h`;
    if (v < 0) return `Bajó ${Math.abs(v)} cm en las últimas 24 h`;
    return 'Se mantuvo estable hoy';
  }, [liveHydro.dmhVariationCm]);

  const dateStamp = useMemo(
    () => formatSpanishDateTime(generatedAt),
    [generatedAt]
  );

  const rainSummarySentence = useMemo(() => {
    if (!rain) return 'Sin datos de lluvia disponibles ahora mismo.';
    const parts: string[] = [];
    if (rain.advisoryActive && rain.advisoryTitle) {
      parts.push(`Aviso vigente: ${rain.advisoryTitle}`);
    }
    if (rain.isRainingNow) {
      parts.push('Se registran lluvias en este momento.');
    } else if (rain.hoursUntilRainStart != null && rain.hoursUntilRainStart <= 24) {
      parts.push(`Lluvia prevista en aprox. ${Math.round(rain.hoursUntilRainStart)} h.`);
    }
    if (rain.accum24hMm > 0) {
      parts.push(`Acumulado previsto 24 h: ${rain.accum24hMm.toFixed(1)} mm (prob. máx. ${Math.round(rain.maxProb48h)}%).`);
    } else {
      parts.push(`Sin acumulados importantes en las próximas 24 h (prob. máx. ${Math.round(rain.maxProb48h)}%).`);
    }
    return parts.join(' ');
  }, [rain]);

  const isolationSentence = useMemo(() => {
    if (!isolationSummary) {
      return 'Ejecutá el simulador de Corte Invisible para sumar barrios con riesgo de quedar aislados.';
    }
    if (isolationSummary.pocketsCount === 0) {
      return `En el escenario +${isolationSummary.deltaM.toFixed(1)} m (${isolationSummary.targetWaterM.toFixed(1)} m s.n.m.) no se detectan zonas aisladas ni cortes mayores.`;
    }
    const extra = isolationSummary.topCutCrossing
      ? ` Cruce crítico: ${isolationSummary.topCutCrossing}.`
      : '';
    return `En escenario +${isolationSummary.deltaM.toFixed(1)} m: ${isolationSummary.pocketsCount} ${isolationSummary.pocketsCount === 1 ? 'zona seca podría quedar aislada' : 'zonas secas podrían quedar aisladas'} (~${isolationSummary.estimatedPop.toLocaleString('es-PY')} hab. · ${isolationSummary.cutCrossingsCount} ${isolationSummary.cutCrossingsCount === 1 ? 'cruce cortado' : 'cruces cortados'}).${extra}`;
  }, [isolationSummary]);

  const whatsappText = useMemo(() => {
    const cfg = TONE_CONFIG[tone];
    const lines: string[] = [];

    lines.push(
      `*${cfg.badgeText} — ${selectedBarrio ? `BARRIO ${selectedBarrio.name.toUpperCase()} (${district.name})` : district.name.toUpperCase()}*`
    );
    lines.push(`_${locationSubline} · ${dateStamp}_`);
    lines.push('');
    lines.push(cfg.leadText);

    if (includeDiagnosis && hazardReport) {
      lines.push('');
      const icon =
        hazardReport.riskLevel === 'critico'
          ? '🚨'
          : hazardReport.riskLevel === 'alto'
            ? '⚠️'
            : hazardReport.riskLevel === 'vigilancia'
              ? '🟡'
              : '✅';
      lines.push(`${icon} *Situación de ${hazardReport.label}: ${hazardReport.riskLabel.toUpperCase()}*`);
      for (const reason of hazardReport.verdictReasons) {
        lines.push(`• ${reason}`);
      }
      lines.push(`• Recomendación: ${hazardReport.recommendedAction}`);
    }

    if (includeRiver) {
      lines.push('');
      lines.push('🌊 *Estado del río*');
      if (liveHydro.dmhLevelM != null) {
        lines.push(
          `• Altura en ${liveHydro.dmhStation || 'estación de referencia'}: *${liveHydro.dmhLevelM.toFixed(2)} m* (${liveHydro.dmhAlertStatus || 'Normal'})`
        );
        lines.push(`• Variación diaria: ${riverVariationText}`);
      } else {
        lines.push(`• Cota de referencia del mapa: *${riverBaselineM.toFixed(1)} m s.n.m.*`);
      }
      if (liveHydro.glofasForecastPeakM3s != null) {
        const peakDate = liveHydro.glofasForecastPeakDate
          ? ` (${liveHydro.glofasForecastPeakDate})`
          : '';
        lines.push(
          `• Pico de caudal previsto (14 días): ${Math.round(liveHydro.glofasForecastPeakM3s).toLocaleString('es-PY')} m³/s${peakDate}`
        );
      }
    }

    if (includeRain) {
      lines.push('');
      lines.push('🌧️ *Lluvias y pronóstico*');
      lines.push(`• ${rainSummarySentence}`);
      if (rain?.nearestStationName && rain.nearestStationRainMm != null) {
        lines.push(
          `• Estación ${rain.nearestStationName}: ${rain.nearestStationRainMm.toFixed(1)} mm`
        );
      }
    }

    if (includeIsolation && isolationSummary) {
      lines.push('');
      lines.push('🚧 *Riesgo de Corte Invisible*');
      lines.push(`• ${isolationSentence}`);
    }

    if (includeShelters && topSafeShelters.length > 0) {
      lines.push('');
      lines.push(
        selectedBarrio
          ? `🏠 *Refugios seguros más cercanos a ${selectedBarrio.name}*`
          : '🏠 *Refugios seguros más cercanos*'
      );
      for (const s of topSafeShelters) {
        const distLabel =
          s.distanceKm < 9000 ? ` (a ${formatDistanceEs(s.distanceKm)})` : '';
        const place = s.sameBarrio
          ? 'en este mismo barrio'
          : s.neighborhood || s.nearestDistrictName;
        lines.push(`• *${s.name}* — ${place}${distLabel}`);
        if (s.googleMapsUrl) {
          lines.push(`  Ubicación: ${s.googleMapsUrl}`);
        }
      }
      if (activeRoute) {
        const walkLabel = `${formatDistanceEs(activeRoute.routeDistanceKm)} (~${activeRoute.estWalkMin} min a pie)`;
        lines.push(`• *Ruta segura a ${activeRoute.shelterName}:* ${walkLabel} — ${activeRoute.summaryText}`);
        if (activeRoute.avoidedCrossings.length > 0) {
          const names = activeRoute.avoidedCrossings
            .slice(0, 2)
            .map((x) => x.title)
            .join(', ');
          lines.push(`  Evitá cruzar: ${names}.`);
        }
      }
    }

    const trimmedNote = localNote.trim();
    if (trimmedNote) {
      lines.push('');
      lines.push(`📌 *Aviso local:* ${trimmedNote}`);
    }

    if (includeEmergency && emergencyLine.trim()) {
      lines.push('');
      lines.push(`📞 *Emergencias:* ${emergencyLine.trim()}`);
    }

    lines.push('');
    lines.push(
      '_Fuentes: DMH Paraguay, GloFAS, INE Barrios y datos comunitarios de referencia. Verificá siempre indicaciones oficiales de tu municipio o la SEN._'
    );

    return lines.join('\n');
  }, [
    tone,
    selectedBarrio,
    locationSubline,
    district.name,
    dateStamp,
    includeDiagnosis,
    hazardReport,
    includeRiver,
    includeRain,
    includeIsolation,
    includeShelters,
    includeEmergency,
    liveHydro,
    riverBaselineM,
    riverVariationText,
    rainSummarySentence,
    rain,
    isolationSummary,
    isolationSentence,
    topSafeShelters,
    activeRoute,
    localNote,
    emergencyLine,
  ]);

  const radioScript = useMemo(() => {
    const cfg = TONE_CONFIG[tone];
    const parts: string[] = [];

    parts.push(
      selectedBarrio
        ? `${cfg.radioOpening} Este boletín está dirigido especialmente al barrio ${selectedBarrio.name}, en el distrito de ${district.name}, departamento de ${district.department}.`
        : `${cfg.radioOpening} Este boletín corresponde al distrito de ${district.name}, departamento de ${district.department}.`
    );

    if (includeDiagnosis && hazardReport) {
      const verdictSpoken =
        hazardReport.riskLevel === 'critico'
          ? `Según el análisis actual, ${hazardReport.label} se encuentra en peligro crítico.`
          : hazardReport.riskLevel === 'alto'
            ? `Según el análisis actual, ${hazardReport.label} presenta riesgo alto en sus zonas bajas y cerca de cauces.`
            : hazardReport.riskLevel === 'vigilancia'
              ? `Según el análisis actual, ${hazardReport.label} se encuentra en vigilancia preventiva.`
              : `Según el análisis actual, ${hazardReport.label} presenta bajo peligro frente al río.`;
      parts.push(verdictSpoken);

      if (hazardReport.verdictReasons.length > 0) {
        parts.push(hazardReport.verdictReasons.slice(0, 2).join(' '));
      }
    }

    if (includeRiver) {
      if (liveHydro.dmhLevelM != null) {
        const levelSpoken = liveHydro.dmhLevelM.toFixed(2).replace('.', ' coma ');
        parts.push(
          `En la estación ${liveHydro.dmhStation || 'de referencia'}, el río registra una altura de ${levelSpoken} metros, en condición ${String(liveHydro.dmhAlertStatus || 'normal').toLowerCase()}. ${riverVariationText}.`
        );
      } else {
        const refSpoken = riverBaselineM.toFixed(1).replace('.', ' coma ');
        parts.push(
          `La referencia hídrica de la zona se encuentra en ${refSpoken} metros sobre el nivel del mar.`
        );
      }
    }

    if (includeRain && rain) {
      if (rain.advisoryActive && rain.advisoryTitle) {
        parts.push(`Hay un aviso meteorológico activo: ${rain.advisoryTitle}.`);
      }
      if (rain.isRainingNow) {
        parts.push(
          `En este momento se registran lluvias en la zona. Para las próximas veinticuatro horas se esperan alrededor de ${Math.round(rain.accum24hMm)} milímetros.`
        );
      } else if (rain.accum24hMm >= 5) {
        parts.push(
          `Para las próximas veinticuatro horas se prevén alrededor de ${Math.round(rain.accum24hMm)} milímetros de lluvia, con una probabilidad máxima del ${Math.round(rain.maxProb48h)} por ciento.`
        );
      } else {
        parts.push(
          'Por ahora no se prevén lluvias fuertes en las próximas veinticuatro horas, pero se recomienda seguir atento a las actualizaciones.'
        );
      }
    }

    if (includeIsolation && isolationSummary && isolationSummary.pocketsCount > 0) {
      parts.push(
        `Atención en los caminos bajos: en el escenario simulado de más ${isolationSummary.deltaM.toFixed(1).replace('.', ' coma ')} metros, ${isolationSummary.pocketsCount} ${isolationSummary.pocketsCount === 1 ? 'sector alto podría quedar aislado' : 'sectores altos podrían quedar aislados'} por corte de accesos.`
      );
      if (isolationSummary.topCutCrossing) {
        parts.push(
          `Se pide especial cuidado en el cruce ${isolationSummary.topCutCrossing}.`
        );
      }
    }

    if (includeShelters && topSafeShelters.length > 0) {
      const spokenList = topSafeShelters
        .slice(0, 2)
        .map((s) =>
          s.distanceKm < 9000
            ? `${s.name}, ${formatDistanceSpoken(s.distanceKm)}`
            : s.name
        )
        .join('; y ');
      parts.push(
        selectedBarrio
          ? `Los refugios seguros más cercanos al barrio ${selectedBarrio.name} son: ${spokenList}.`
          : `Como lugares seguros en zona alta se encuentran disponibles: ${spokenList}.`
      );
    }

    if (localNote.trim()) {
      parts.push(localNote.trim());
    }

    parts.push(
      'Por favor, evite cruzar calles o puentes tapados por el agua y comparta esta información con familiares y vecinos.'
    );

    if (includeEmergency && emergencyLine.trim()) {
      parts.push(
        'Ante cualquier emergencia, comuníquese al 911 Policía, al 132 Bomberos, al 141 SEME o a la Secretaría de Emergencia Nacional.'
      );
    }

    return parts.join(' ');
  }, [
    tone,
    selectedBarrio,
    district.name,
    district.department,
    includeDiagnosis,
    hazardReport,
    includeRiver,
    includeRain,
    includeIsolation,
    includeShelters,
    includeEmergency,
    liveHydro,
    riverBaselineM,
    riverVariationText,
    rain,
    isolationSummary,
    topSafeShelters,
    localNote,
    emergencyLine,
  ]);

  const radioWordCount = useMemo(
    () => radioScript.trim().split(/\s+/).filter(Boolean).length,
    [radioScript]
  );
  const radioSeconds = Math.max(15, Math.round((radioWordCount / 135) * 60));

  // Render crisp 1080×1350 WhatsApp PNG card on hidden canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const W = 1080;
    const H = 1350;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const cfg = TONE_CONFIG[tone];
    const fontFamily = '"Plus Jakarta Sans", "Inter", system-ui, sans-serif';

    // Background
    ctx.fillStyle = '#F4F6FA';
    ctx.fillRect(0, 0, W, H);

    // Header gradient block
    const grad = ctx.createLinearGradient(0, 0, W, 310);
    grad.addColorStop(0, cfg.cardHeaderTop);
    grad.addColorStop(1, cfg.cardHeaderBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 310);

    // Subtle decorative circle
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath();
    ctx.arc(W - 90, 70, 180, 0, Math.PI * 2);
    ctx.fill();

    // Badge pill
    ctx.font = `700 22px ${fontFamily}`;
    const badgeLabel = cfg.badgeText;
    const badgeW = ctx.measureText(badgeLabel).width + 44;
    drawRoundedRect(ctx, 64, 54, badgeW, 44, 22);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(badgeLabel, 86, 84);

    // Title: Barrio / District name (auto-scale slightly for long names)
    const headlineSize = locationHeadline.length > 26 ? 48 : locationHeadline.length > 20 ? 54 : 62;
    ctx.font = `800 ${headlineSize}px ${fontFamily}`;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(locationHeadline.slice(0, 34), 64, 176);

    // Subtitle
    ctx.font = `500 26px ${fontFamily}`;
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.fillText(
      `${locationSubline}  ·  ${dateStamp}`,
      64,
      224
    );

    // Lead line
    ctx.font = `400 23px ${fontFamily}`;
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fillText(cfg.leadText, 64, 270);

    let y = 338;

    // Row of 3 KPI Cards (River / Peak / Rain)
    const cardGap = 24;
    const cardW = (W - 128 - cardGap * 2) / 3;
    const cardH = 190;

    const kpis = [
      {
        show: includeRiver,
        label: 'ALTURA DEL RÍO',
        value:
          liveHydro.dmhLevelM != null
            ? `${liveHydro.dmhLevelM.toFixed(2)} m`
            : `${riverBaselineM.toFixed(1)} m`,
        sub: liveHydro.dmhAlertStatus || 'Referencia',
        color: cfg.accentColor,
      },
      {
        show: includeRiver,
        label: 'TENDENCIA HOY',
        value:
          liveHydro.dmhVariationCm == null
            ? 'Estable'
            : liveHydro.dmhVariationCm > 0
              ? `+${liveHydro.dmhVariationCm} cm`
              : `${liveHydro.dmhVariationCm} cm`,
        sub: liveHydro.dmhStation || 'Estación local',
        color:
          (liveHydro.dmhVariationCm ?? 0) > 10
            ? '#DC2626'
            : (liveHydro.dmhVariationCm ?? 0) < 0
              ? '#059669'
              : '#334155',
      },
      {
        show: includeRain,
        label: 'LLUVIA 24 HORAS',
        value: rain ? `${rain.accum24hMm.toFixed(1)} mm` : '—',
        sub: rain
          ? `Prob. máx. ${Math.round(rain.maxProb48h)}%`
          : 'Sin dato actual',
        color: '#0284C7',
      },
    ].filter((k) => k.show);

    if (kpis.length > 0) {
      const cols = kpis.length;
      const w = (W - 128 - cardGap * (cols - 1)) / cols;
      kpis.forEach((k, idx) => {
        const cx = 64 + idx * (w + cardGap);
        drawRoundedRect(ctx, cx, y, w, cardH, 24);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.strokeStyle = 'rgba(15,23,42,0.08)';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = `700 20px ${fontFamily}`;
        ctx.fillStyle = '#64748B';
        ctx.fillText(k.label, cx + 28, y + 48);

        ctx.font = `800 48px ${fontFamily}`;
        ctx.fillStyle = k.color;
        ctx.fillText(k.value, cx + 28, y + 118);

        ctx.font = `500 22px ${fontFamily}`;
        ctx.fillStyle = '#475569';
        const subLines = wrapCanvasText(ctx, k.sub, w - 56);
        ctx.fillText(subLines[0] || '', cx + 28, y + 158);
      });
      y += cardH + 30;
    }

    // Specific Barrio / District Hazard Verdict card
    if (includeDiagnosis && hazardReport) {
      const hs = HAZARD_STYLES[hazardReport.riskLevel];
      const boxH = 186;
      drawRoundedRect(ctx, 64, y, W - 128, boxH, 22);
      ctx.fillStyle = hs.canvasFill;
      ctx.fill();
      ctx.strokeStyle = hs.canvasStroke;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.font = `800 20px ${fontFamily}`;
      ctx.fillStyle = hs.canvasLabelColor;
      const scopeTag = hazardReport.scope === 'barrio' ? 'DIAGNÓSTICO DEL BARRIO' : 'DIAGNÓSTICO DEL DISTRITO';
      ctx.fillText(`${scopeTag} · ${hazardReport.riskLabel.toUpperCase()}`, 96, y + 40);

      ctx.font = `700 25px ${fontFamily}`;
      ctx.fillStyle = '#0F172A';
      ctx.fillText(hazardReport.verdictTitle.slice(0, 56), 96, y + 80);

      ctx.font = `500 21px ${fontFamily}`;
      ctx.fillStyle = '#334155';
      const detailSummary = hazardReport.verdictReasons.slice(0, 2).join(' ');
      const dLines = wrapCanvasText(ctx, detailSummary, W - 196).slice(0, 2);
      dLines.forEach((line, i) => {
        ctx.fillText(line, 96, y + 118 + i * 28);
      });
      y += boxH + 22;
    }

    // Rain Advisory strip (condensed when diagnosis is shown to keep generous room)
    if (includeRain && rain && y + 116 < H - 390) {
      drawRoundedRect(ctx, 64, y, W - 128, 114, 22);
      ctx.fillStyle = rain.advisoryActive ? '#FEF3C7' : '#E0F2FE';
      ctx.fill();
      ctx.strokeStyle = rain.advisoryActive
        ? 'rgba(217,119,6,0.35)'
        : 'rgba(2,132,199,0.22)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `700 20px ${fontFamily}`;
      ctx.fillStyle = rain.advisoryActive ? '#92400E' : '#075985';
      ctx.fillText(
        rain.advisoryActive ? 'AVISO DE LLUVIAS VIGENTE' : 'PRONÓSTICO DE LLUVIAS',
        96,
        y + 38
      );

      ctx.font = `500 21px ${fontFamily}`;
      ctx.fillStyle = '#1E293B';
      const rainLines = wrapCanvasText(ctx, rainSummarySentence, W - 196).slice(0, 2);
      rainLines.forEach((line, i) => {
        ctx.fillText(line, 96, y + 68 + i * 26);
      });
      y += 136;
    }

    // Corte Invisible block (only when enough room remains above shelters + emergency bar)
    if (includeIsolation && isolationSummary && y + 132 < H - 380) {
      drawRoundedRect(ctx, 64, y, W - 128, 126, 22);
      ctx.fillStyle =
        isolationSummary.pocketsCount > 0 ? '#FFF1F2' : '#ECFDF5';
      ctx.fill();
      ctx.strokeStyle =
        isolationSummary.pocketsCount > 0
          ? 'rgba(225,29,72,0.3)'
          : 'rgba(5,150,105,0.25)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `700 20px ${fontFamily}`;
      ctx.fillStyle =
        isolationSummary.pocketsCount > 0 ? '#9F1239' : '#065F46';
      ctx.fillText('SIMULACIÓN DE CORTE INVISIBLE', 96, y + 38);

      ctx.font = `600 24px ${fontFamily}`;
      ctx.fillStyle = '#0F172A';
      const isoHeadline =
        isolationSummary.pocketsCount > 0
          ? `${isolationSummary.pocketsCount} ${isolationSummary.pocketsCount === 1 ? 'zona seca' : 'zonas secas'} con riesgo de aislamiento (+${isolationSummary.deltaM.toFixed(1)} m)`
          : `Sin sectores aislados en escenario +${isolationSummary.deltaM.toFixed(1)} m`;
      ctx.fillText(isoHeadline, 96, y + 74);

      ctx.font = `500 20px ${fontFamily}`;
      ctx.fillStyle = '#475569';
      const isoSub =
        isolationSummary.pocketsCount > 0
          ? `~${isolationSummary.estimatedPop.toLocaleString('es-PY')} habitantes · ${isolationSummary.cutCrossingsCount} ${isolationSummary.cutCrossingsCount === 1 ? 'cruce cortado' : 'cruces cortados'}${isolationSummary.topCutCrossing ? ` · ${isolationSummary.topCutCrossing}` : ''}`
          : 'Accesos principales transitables según el relieve actual.';
      const isoLines = wrapCanvasText(ctx, isoSub, W - 196).slice(0, 1);
      ctx.fillText(isoLines[0] || '', 96, y + 106);
      y += 148;
    }

    // Safe Shelters block (nearest to selected barrio)
    if (includeShelters && topSafeShelters.length > 0 && y < 1030) {
      const availH = H - 196 - y;
      const maxShelters = availH >= 285 ? Math.min(3, topSafeShelters.length) : Math.min(2, topSafeShelters.length);
      const list = topSafeShelters.slice(0, maxShelters);
      const rowH = 66;
      const boxH = 72 + list.length * rowH;
      drawRoundedRect(ctx, 64, y, W - 128, boxH, 22);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(15,23,42,0.08)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `700 20px ${fontFamily}`;
      ctx.fillStyle = '#065F46';
      const shelterHeader = selectedBarrio
        ? `REFUGIOS SEGUROS MÁS CERCANOS A ${selectedBarrio.name.toUpperCase()}`.slice(0, 56)
        : 'REFUGIOS SEGUROS MÁS CERCANOS';
      ctx.fillText(shelterHeader, 96, y + 40);

      list.forEach((s, i) => {
        const sy = y + 72 + i * rowH;
        ctx.fillStyle = '#10B981';
        ctx.beginPath();
        ctx.arc(108, sy + 14, 9, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = `700 24px ${fontFamily}`;
        ctx.fillStyle = '#0F172A';
        ctx.fillText(s.name.slice(0, 42), 132, sy + 20);

        const distTag = s.distanceKm < 9000 ? formatDistanceEs(s.distanceKm) : '';
        if (distTag) {
          ctx.font = `700 21px ${fontFamily}`;
          const tagW = ctx.measureText(distTag).width + 26;
          drawRoundedRect(ctx, W - 96 - tagW, sy - 4, tagW, 34, 17);
          ctx.fillStyle = '#ECFDF5';
          ctx.fill();
          ctx.fillStyle = '#047857';
          ctx.fillText(distTag, W - 96 - tagW + 13, sy + 20);
        }

        ctx.font = `400 20px ${fontFamily}`;
        ctx.fillStyle = '#64748B';
        const loc = s.sameBarrio
          ? 'En este mismo barrio · Zona segura'
          : `${s.neighborhood || s.nearestDistrictName} · Zona segura`;
        ctx.fillText(loc.slice(0, 54), 132, sy + 48);
      });
      y += boxH + 22;
    }

    // Optional local note (only if vertical space remains above emergency bar)
    if (localNote.trim() && y + 104 < H - 196) {
      drawRoundedRect(ctx, 64, y, W - 128, 98, 20);
      ctx.fillStyle = '#EEF2FF';
      ctx.fill();
      ctx.strokeStyle = 'rgba(79,70,229,0.22)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `700 19px ${fontFamily}`;
      ctx.fillStyle = '#3730A3';
      ctx.fillText('AVISO LOCAL', 96, y + 34);

      ctx.font = `500 22px ${fontFamily}`;
      ctx.fillStyle = '#1E293B';
      const nLines = wrapCanvasText(ctx, localNote.trim(), W - 196).slice(0, 2);
      nLines.forEach((line, i) => {
        ctx.fillText(line, 96, y + 64 + i * 26);
      });
    }

    // Emergency bar anchored near bottom
    if (includeEmergency && emergencyLine.trim()) {
      drawRoundedRect(ctx, 64, H - 178, W - 128, 86, 20);
      ctx.fillStyle = '#0F172A';
      ctx.fill();

      ctx.font = `700 20px ${fontFamily}`;
      ctx.fillStyle = '#94A3B8';
      ctx.fillText('TELÉFONOS DE EMERGENCIA', 96, H - 142);

      ctx.font = `700 25px ${fontFamily}`;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(emergencyLine.trim().slice(0, 62), 96, H - 108);
    }

    // Footer disclaimer
    ctx.font = `500 19px ${fontFamily}`;
    ctx.fillStyle = '#64748B';
    ctx.fillText(
      'Monitor Hídrico Paraguay · Fuentes: DMH Paraguay, GloFAS y datos de referencia.',
      64,
      H - 52
    );

    // Unused variable silencer for cardW
    void cardW;

    try {
      setCardPreviewUrl(canvas.toDataURL('image/png'));
    } catch {
      // Ignore preview export issues
    }
  }, [
    tone,
    selectedBarrio,
    locationHeadline,
    locationSubline,
    dateStamp,
    includeDiagnosis,
    hazardReport,
    includeRiver,
    includeRain,
    includeIsolation,
    includeShelters,
    includeEmergency,
    liveHydro,
    riverBaselineM,
    rain,
    rainSummarySentence,
    isolationSummary,
    topSafeShelters,
    localNote,
    emergencyLine,
  ]);

  const handleCopy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2200);
    } catch {
      setShareFeedback('No se pudo copiar automáticamente. Seleccioná el texto manualmente.');
    }
  };

  const getFileSlug = () => {
    const distSlug = district.id.replace(/[^a-z0-9-]+/gi, '-');
    if (!selectedBarrio) return `boletin-${distSlug}.png`;
    const barrioSlug = normalizeStr(selectedBarrio.name)
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32);
    return `boletin-${distSlug}-${barrioSlug}.png`;
  };

  const handleDownloadCard = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = getFileSlug();
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    }, 'image/png');
  };

  const handleShareCard = async () => {
    setShareFeedback(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png')
      );
      if (blob && typeof navigator.share === 'function') {
        const file = new File([blob], getFileSlug(), {
          type: 'image/png',
        });
        if (!navigator.canShare || navigator.canShare({files: [file]})) {
          await navigator.share({
            title: `Boletín vecinal — ${locationHeadline}`,
            text: `Estado actualizado del agua para ${locationHeadline} (${district.name}).`,
            files: [file],
          });
          return;
        }
      }
      await navigator.clipboard.writeText(whatsappText);
      setShareFeedback(
        'Tu navegador no permite compartir imagen directa: copiamos el texto para WhatsApp.'
      );
    } catch {
      setShareFeedback('Podés descargar la imagen PNG o copiar el texto para enviarla.');
    }
  };

  const whatsappHref = useMemo(
    () => `https://wa.me/?text=${encodeURIComponent(whatsappText)}`,
    [whatsappText]
  );

  const toneCfg = TONE_CONFIG[tone];

  return (
    <div className="space-y-4 ui-fade-in">
      {/* Offscreen canvas for high-res PNG generation */}
      <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

      {/* Header card */}
      <section className="apple-surface rounded-[20px] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#33658A]/12 text-[#33658A] dark:bg-[#55DDE0]/15 dark:text-[#55DDE0]">
                <Megaphone className="w-3.5 h-3.5" aria-hidden="true" />
                Difusión comunitaria
              </span>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${toneCfg.softBg}`}
              >
                {toneCfg.label}
              </span>
            </div>
            <h2 className="text-[19px] sm:text-[22px] font-bold tracking-[-0.025em] text-[#1d1d1f] dark:text-[#f5f5f7]">
              Boletín Comunitario — {locationHeadline}
            </h2>
            <p className="text-[12.5px] sm:text-[13px] text-[#515154] dark:text-[#a1a1aa] leading-relaxed">
              {selectedBarrio
                ? `Redactado en base a la situación actual del barrio ${selectedBarrio.name} (${district.name}) y sus refugios seguros más cercanos.`
                : `Redactado en base a la situación actual del distrito de ${district.name} y sus refugios seguros más cercanos.`}
            </p>
          </div>

          <button
            type="button"
            onClick={fetchRain}
            disabled={loadingRain}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] text-[12px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] transition-colors shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingRain ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Actualizar lluvias
          </button>
        </div>

        {/* Scope switcher (Barrio vs Distrito / ciudad) + nearest safe shelters preview */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 rounded-2xl border border-black/[0.07] dark:border-white/[0.09] bg-black/[0.02] dark:bg-white/[0.03] p-3.5">
          <div className="lg:col-span-5 space-y-2.5">
            <div className="space-y-1.5">
              <div className="text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
                Alcance del boletín
              </div>
              <div
                role="radiogroup"
                aria-label="Alcance del boletín"
                className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/[0.05] dark:bg-white/[0.07]"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={scopeMode === 'barrio'}
                  onClick={() => setScopeMode('barrio')}
                  className={`h-8.5 px-2.5 rounded-lg text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    scopeMode === 'barrio'
                      ? 'bg-white dark:bg-[#1e222d] text-[#1d1d1f] dark:text-white shadow-xs'
                      : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                  }`}
                >
                  Por barrio
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={scopeMode === 'distrito'}
                  onClick={() => setScopeMode('distrito')}
                  className={`h-8.5 px-2.5 rounded-lg text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                    scopeMode === 'distrito'
                      ? 'bg-white dark:bg-[#1e222d] text-[#1d1d1f] dark:text-white shadow-xs'
                      : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                  }`}
                >
                  Distrito / ciudad
                </button>
              </div>
            </div>

            {scopeMode === 'barrio' ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="boletin-barrio-select"
                    className="block text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]"
                  >
                    Barrio seleccionado ({district.name})
                  </label>
                  {barrios.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowMinimap((v) => !v)}
                      aria-expanded={showMinimap}
                      className={`inline-flex items-center gap-1 h-6 px-2 rounded-full text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        showMinimap
                          ? 'bg-[#33658A] text-white'
                          : 'bg-[#33658A]/12 text-[#33658A] dark:bg-[#55DDE0]/15 dark:text-[#55DDE0] hover:bg-[#33658A]/20'
                      }`}
                    >
                      <MapIcon className="w-3 h-3" aria-hidden="true" />
                      {showMinimap ? 'Ocultar minimapa' : 'Mostrar minimapa'}
                    </button>
                  )}
                </div>
                <CustomSelect
                  id="boletin-barrio-select"
                  ariaLabel="Barrio seleccionado"
                  value={selectedBarrioId}
                  disabled={loadingBarrios || barrios.length === 0}
                  onChange={(val) => setSelectedBarrioId(val)}
                  leadingIcon={
                    <MapPin
                      className="w-4 h-4 text-[#33658A] dark:text-[#55DDE0]"
                      aria-hidden="true"
                    />
                  }
                  options={barrios.map((b) => ({
                    value: b.id,
                    label: b.name,
                    sublabel: district.name,
                  }))}
                  placeholder={loadingBarrios ? 'Cargando barrios...' : 'Elegí un barrio...'}
                  searchPlaceholder="Buscar barrio..."
                  className="w-full h-10 px-3 rounded-xl bg-white dark:bg-[#171922] border border-black/[0.1] dark:border-white/[0.14] text-[13px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] shadow-xs"
                />
                <p className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                  {loadingBarrios
                    ? 'Cargando barrios oficiales (INE)...'
                    : barrios.length > 0
                      ? `${barrios.length} barrios oficiales disponibles para ${district.name}.`
                      : `Sin polígonos de barrios cargados para ${district.name}; se usa todo el distrito.`}
                </p>
              </div>
            ) : (
              <div className="rounded-xl border border-[#33658A]/20 bg-[#33658A]/[0.06] dark:bg-[#55DDE0]/[0.08] px-3 py-2.5 space-y-0.5">
                <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] flex items-center gap-1.5">
                  <MapPin
                    className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0] shrink-0"
                    aria-hidden="true"
                  />
                  Todo el distrito de {district.name}
                </div>
                <p className="text-[11px] text-[#515154] dark:text-[#b4b4bc] leading-snug">
                  El comunicado resume la situación general de la ciudad y los refugios seguros más cercanos al casco urbano ({district.department}).
                </p>
              </div>
            )}
          </div>

          <div className="lg:col-span-7 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck
                  className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400"
                  aria-hidden="true"
                />
                Refugios seguros más cercanos{selectedBarrio ? ` a ${selectedBarrio.name}` : ''}
              </span>
            </div>
            {topSafeShelters.length > 0 ? (
              <div className="space-y-2">
                <div
                  key={`${scopeMode}-${selectedBarrioId}`}
                  className="grid grid-cols-1 sm:grid-cols-3 gap-2"
                >
                  {topSafeShelters.map((s) => {
                    const isRouteActive = activeRoute?.shelterId === s.id;
                    const hasCoords =
                      typeof s.lat === 'number' &&
                      Number.isFinite(s.lat) &&
                      typeof s.lon === 'number' &&
                      Number.isFinite(s.lon);
                    return (
                      <div
                        key={s.id}
                        role={hasCoords ? 'button' : undefined}
                        tabIndex={hasCoords ? 0 : undefined}
                        onClick={() => {
                          if (hasCoords) {
                            setSelectedRouteShelterId(s.id);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (hasCoords && (e.key === 'Enter' || e.key === ' ')) {
                            e.preventDefault();
                            setSelectedRouteShelterId(s.id);
                          }
                        }}
                        className={`rounded-xl border px-2.5 py-2 min-w-0 flex flex-col justify-between gap-1 transition-all ${
                          hasCoords ? 'cursor-pointer active:scale-[0.98]' : ''
                        } ${
                          isRouteActive
                            ? 'border-emerald-600/60 bg-emerald-500/[0.11] dark:bg-emerald-500/[0.14] ring-1 ring-emerald-500/35'
                            : 'border-emerald-500/20 bg-emerald-500/[0.05] dark:bg-emerald-500/[0.07] hover:bg-emerald-500/[0.09]'
                        }`}
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-[12px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug line-clamp-2">
                            {s.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px] font-semibold">
                            {s.sameBarrio && selectedBarrio ? (
                              <span className="text-emerald-700 dark:text-emerald-400">
                                En el barrio
                              </span>
                            ) : null}
                            {isRouteActive ? (
                              <span className="inline-flex items-center gap-0.5 text-emerald-800 dark:text-emerald-300">
                                <Route className="w-3 h-3" aria-hidden="true" />
                                Ruta activa
                              </span>
                            ) : hasCoords ? (
                              <span className="text-[#6e6e73] dark:text-[#a1a1aa]">
                                Tocar p/ ruta
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-1.5 text-[11px]">
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums whitespace-nowrap">
                            {s.distanceKm < 9000 ? formatDistanceEs(s.distanceKm) : 'Cerca'}
                          </span>
                          {s.googleMapsUrl ? (
                            <a
                              href={s.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="text-[#33658A] dark:text-[#55DDE0] hover:underline whitespace-nowrap"
                            >
                              Mapa
                            </a>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {activeRoute && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-600/20 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.08] px-3 py-2 text-[11.5px] text-[#1d1d1f] dark:text-[#f5f5f7]">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-800 dark:text-emerald-300">
                        <Route className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        Ruta segura:
                      </span>
                      <span className="font-semibold tabular-nums">
                        {formatDistanceEs(activeRoute.routeDistanceKm)}
                      </span>
                      <span className="text-[#515154] dark:text-[#b4b4bc]">
                        (~{activeRoute.estWalkMin} min a pie)
                      </span>
                      <span className="text-[#515154] dark:text-[#b4b4bc]">
                        · {activeRoute.summaryText}
                      </span>
                    </div>
                    {scopeMode === 'barrio' && barrios.length > 0 && !showMinimap && (
                      <button
                        type="button"
                        onClick={() => setShowMinimap(true)}
                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-semibold transition-colors cursor-pointer shrink-0"
                      >
                        <MapIcon className="w-3 h-3" aria-hidden="true" />
                        Ver ruta en mapa
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-black/[0.12] dark:border-white/[0.14] px-3 py-2.5 text-[12px] text-[#6e6e73] dark:text-[#a1a1aa]">
                No hay refugios en zona segura sincronizados todavía para calcular distancias.
              </div>
            )}
          </div>

          {showMinimap && scopeMode === 'barrio' && barrios.length > 0 && isVisible && (
            <div className="lg:col-span-12 pt-1">
              <BarrioSelectorMinimap
                districtName={district.name}
                districtCenter={{lat: district.lat, lon: district.lon}}
                barrios={barrios}
                barrioRiskMap={barrioRiskMap}
                selectedBarrioId={selectedBarrioId}
                selectedBarrioCenter={
                  selectedBarrio
                    ? {lat: selectedBarrio.lat, lon: selectedBarrio.lon}
                    : null
                }
                nearestShelters={topSafeShelters
                  .filter(
                    (s) =>
                      typeof s.lat === 'number' &&
                      Number.isFinite(s.lat) &&
                      typeof s.lon === 'number' &&
                      Number.isFinite(s.lon)
                  )
                  .map((s) => ({
                    id: s.id,
                    name: s.name,
                    lat: s.lat as number,
                    lon: s.lon as number,
                    distanceLabel:
                      s.distanceKm < 9000 ? formatDistanceEs(s.distanceKm) : 'Cerca',
                  }))}
                selectedShelterId={activeRouteShelter?.id}
                activeRoute={activeRoute}
                hazardCrossings={evaluatedCrossings}
                onSelectBarrio={(id) => setSelectedBarrioId(id)}
                onSelectShelter={(id) => setSelectedRouteShelterId(id)}
              />
            </div>
          )}
        </div>

        {/* Specific Barrio / District Hazard Diagnosis Card */}
        <div
          className={`rounded-2xl border p-4 space-y-3 transition-colors ${
            hazardReport
              ? HAZARD_STYLES[hazardReport.riskLevel].card
              : 'bg-black/[0.02] dark:bg-white/[0.03] border-black/[0.07] dark:border-white/[0.09]'
          }`}
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {loadingHazard ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-black/[0.08] dark:bg-white/[0.12] text-[#1d1d1f] dark:text-[#f5f5f7]">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  Analizando {locationHeadline}...
                </span>
              ) : hazardReport ? (
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${HAZARD_STYLES[hazardReport.riskLevel].badge}`}
                >
                  {hazardReport.riskLevel === 'bajo' ? (
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  {hazardReport.riskLabel}
                </span>
              ) : null}

              <h3 className="text-[14px] sm:text-[15px] font-bold text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug">
                {hazardReport
                  ? hazardReport.verdictTitle
                  : `Diagnóstico de ${locationHeadline}`}
              </h3>
            </div>

            {hazardReport?.usedRealDem ? (
              <span className="text-[11px] font-medium text-[#515154] dark:text-[#b4b4bc] shrink-0">
                Relieve SRTM real · polígono INE
              </span>
            ) : null}
          </div>

          {hazardReport && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-xl bg-white/75 dark:bg-black/25 px-3 py-2 border border-black/[0.05] dark:border-white/[0.06]">
                  <div className="text-[10.5px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                    Altura del terreno
                  </div>
                  <div className="text-[14px] font-bold tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7]">
                    {hazardReport.minElevM.toFixed(1).replace('.', ',')}–{hazardReport.maxElevM.toFixed(0)} m
                  </div>
                </div>
                <div className="rounded-xl bg-white/75 dark:bg-black/25 px-3 py-2 border border-black/[0.05] dark:border-white/[0.06]">
                  <div className="text-[10.5px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                    Margen sobre el río
                  </div>
                  <div
                    className={`text-[14px] font-bold tabular-nums ${
                      hazardReport.marginAboveRiverM <= 1.5
                        ? 'text-red-700 dark:text-red-400'
                        : 'text-[#1d1d1f] dark:text-[#f5f5f7]'
                    }`}
                  >
                    {hazardReport.marginAboveRiverM >= 0 ? '+' : ''}
                    {hazardReport.marginAboveRiverM.toFixed(1).replace('.', ',')} m
                  </div>
                </div>
                <div className="rounded-xl bg-white/75 dark:bg-black/25 px-3 py-2 border border-black/[0.05] dark:border-white/[0.06]">
                  <div className="text-[10.5px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                    {hazardReport.totalBuildings > 0
                      ? 'Edificaciones en riesgo'
                      : 'Área baja estimada'}
                  </div>
                  <div className="text-[14px] font-bold tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7]">
                    {hazardReport.totalBuildings > 0
                      ? `${hazardReport.atRiskBuildings.toLocaleString('es-PY')} / ${hazardReport.totalBuildings.toLocaleString('es-PY')}`
                      : hazardReport.floodedAreaKm2 != null
                        ? `${hazardReport.floodedAreaKm2.toFixed(1).replace('.', ',')} km²`
                        : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-white/75 dark:bg-black/25 px-3 py-2 border border-black/[0.05] dark:border-white/[0.06]">
                  <div className="text-[10.5px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                    Cauces / cruces
                  </div>
                  <div className="text-[14px] font-bold tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7]">
                    {hazardReport.namedWaterways.length > 0
                      ? `${hazardReport.namedWaterways.length} cauce${hazardReport.namedWaterways.length === 1 ? '' : 's'} · ${hazardReport.crossingsCount}`
                      : `${hazardReport.crossingsCount} cruce${hazardReport.crossingsCount === 1 ? '' : 's'}`}
                  </div>
                </div>
              </div>

              <ul className="space-y-1 text-[12px] sm:text-[12.5px] text-[#3a3a3c] dark:text-[#d4d4d8] leading-relaxed list-disc pl-4">
                {hazardReport.verdictReasons.map((reason, i) => (
                  <li key={i}>{reason}</li>
                ))}
              </ul>

              <div className="text-[12px] font-medium text-[#1d1d1f] dark:text-[#f5f5f7] pt-1 border-t border-black/[0.06] dark:border-white/[0.08]">
                <span className="font-bold">Qué conviene hacer:</span>{' '}
                {hazardReport.recommendedAction}
              </div>
            </>
          )}
        </div>

        {rainError && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-800 dark:text-amber-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{rainError}</span>
          </div>
        )}

        {/* Controls grid */}
        <div className={`grid grid-cols-1 ${simplified ? 'lg:grid-cols-2' : 'xl:grid-cols-12'} gap-4`}>
          {/* Tone selector */}
          <div className={simplified ? 'space-y-2' : 'xl:col-span-5 space-y-2'}>
            <div className="text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Tono del comunicado
            </div>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.07]">
              {(['informativo', 'preventivo', 'urgente'] as BulletinTone[]).map(
                (t) => {
                  const active = tone === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setTone(t);
                        setToneManuallySet(true);
                      }}
                      className={`h-9 rounded-xl text-[11.5px] sm:text-[12px] font-semibold transition-all cursor-pointer ${
                        active
                          ? t === 'urgente'
                            ? 'bg-red-600 text-white shadow-xs'
                            : t === 'preventivo'
                              ? 'bg-amber-600 text-white shadow-xs'
                              : 'bg-[#33658A] text-white shadow-xs'
                          : 'text-[#515154] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      {TONE_CONFIG[t].label}
                    </button>
                  );
                }
              )}
            </div>
          </div>

          {/* Section toggles */}
          <div className={simplified ? 'space-y-2' : 'xl:col-span-7 space-y-2'}>
            <div className="text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Bloques a incluir
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                {
                  checked: includeDiagnosis,
                  toggle: () => setIncludeDiagnosis((v) => !v),
                  label: 'Diagnóstico',
                  Icon: ShieldAlert,
                },
                {
                  checked: includeRiver,
                  toggle: () => setIncludeRiver((v) => !v),
                  label: 'Río',
                  Icon: Waves,
                },
                {
                  checked: includeRain,
                  toggle: () => setIncludeRain((v) => !v),
                  label: 'Lluvias',
                  Icon: CloudRain,
                },
                {
                  checked: includeIsolation,
                  toggle: () => setIncludeIsolation((v) => !v),
                  label: 'Corte Invisible',
                  Icon: RouteOff,
                },
                {
                  checked: includeShelters,
                  toggle: () => setIncludeShelters((v) => !v),
                  label: 'Refugios',
                  Icon: ShieldCheck,
                },
                {
                  checked: includeEmergency,
                  toggle: () => setIncludeEmergency((v) => !v),
                  label: 'Emergencias',
                  Icon: Phone,
                },
              ].map(({checked, toggle, label, Icon}) => (
                <button
                  key={label}
                  type="button"
                  onClick={toggle}
                  className={`inline-flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-semibold border transition-colors cursor-pointer ${
                    checked
                      ? 'bg-[#33658A]/12 border-[#33658A]/35 text-[#33658A] dark:bg-[#55DDE0]/15 dark:border-[#55DDE0]/35 dark:text-[#55DDE0]'
                      : 'bg-transparent border-black/[0.1] dark:border-white/[0.12] text-[#6e6e73] dark:text-[#a1a1aa]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Editable local note & emergency line */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
          <label className="block space-y-1">
            <span className="text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Nota local opcional (barrio, corte de calle o punto de encuentro)
            </span>
            <input
              type="text"
              value={localNote}
              onChange={(e) => setLocalNote(e.target.value)}
              maxLength={180}
              placeholder="Ej.: Evitar el paso por el arroyo cerca de la cancha hasta las 18:00."
              className="w-full h-10 px-3 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.1] dark:border-white/[0.12] text-[12.5px] text-[#1d1d1f] dark:text-[#f5f5f7] placeholder:text-[#86868b] focus:outline-none focus:ring-2 focus:ring-[#33658A]/40"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Teléfonos de emergencia
            </span>
            <input
              type="text"
              value={emergencyLine}
              onChange={(e) => setEmergencyLine(e.target.value)}
              maxLength={120}
              className="w-full h-10 px-3 rounded-xl bg-black/[0.03] dark:bg-white/[0.05] border border-black/[0.1] dark:border-white/[0.12] text-[12.5px] text-[#1d1d1f] dark:text-[#f5f5f7] focus:outline-none focus:ring-2 focus:ring-[#33658A]/40"
            />
          </label>
        </div>

        {!isolationSummary && onOpenIsolation && (
          <div className="rounded-xl border border-dashed border-[#33658A]/30 bg-[#33658A]/[0.05] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="text-[#3a3a3c] dark:text-[#d4d4d8]">
              Podés sumar el dato de barrios con riesgo de quedar aislados corriendo el simulador de Corte Invisible.
            </span>
            <button
              type="button"
              onClick={onOpenIsolation}
              className="inline-flex items-center gap-1.5 font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline cursor-pointer"
            >
              <RouteOff className="w-3.5 h-3.5" aria-hidden="true" />
              Abrir Corte Invisible
            </button>
          </div>
        )}
      </section>

      {/* Output format tabs */}
      <section className="apple-surface rounded-[20px] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="grid grid-cols-3 sm:inline-flex items-center gap-1 p-1 rounded-2xl bg-black/[0.05] dark:bg-white/[0.07] w-full sm:w-auto">
            {[
              {id: 'tarjeta' as OutputTab, label: 'Tarjeta WhatsApp', shortLabel: 'Tarjeta', Icon: ImageIcon},
              {id: 'whatsapp' as OutputTab, label: 'Texto WhatsApp', shortLabel: 'WhatsApp', Icon: MessageSquare},
              {id: 'radio' as OutputTab, label: 'Guion de Radio', shortLabel: 'Radio', Icon: Radio},
            ].map(({id, label, shortLabel, Icon}) => (
              <button
                key={id}
                type="button"
                onClick={() => setOutputTab(id)}
                className={`inline-flex items-center justify-center gap-1.5 h-9 px-2 sm:px-3.5 rounded-xl text-[11.5px] sm:text-[12px] font-semibold transition-all cursor-pointer whitespace-nowrap min-w-0 ${
                  outputTab === id
                    ? 'bg-white dark:bg-[#1e222d] text-[#1d1d1f] dark:text-white shadow-xs'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="sm:hidden">{shortLabel}</span>
                <span className="hidden sm:inline">{label}</span>
              </button>
            ))}
          </div>

          <div className="text-[11.5px] text-[#6e6e73] dark:text-[#a1a1aa]">
            100% en castellano · {dateStamp}
          </div>
        </div>

        {shareFeedback && (
          <div className="rounded-xl bg-sky-500/10 border border-sky-500/25 px-3 py-2 text-[12px] text-sky-900 dark:text-sky-200">
            {shareFeedback}
          </div>
        )}

        {/* Tab 1: PNG Card */}
        {outputTab === 'tarjeta' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-7 flex justify-center">
              <div className="w-full max-w-[440px] rounded-[20px] overflow-hidden border border-black/[0.08] dark:border-white/[0.1] shadow-md bg-[#F4F6FA]">
                {cardPreviewUrl ? (
                  <img
                    src={cardPreviewUrl}
                    alt={`Tarjeta comunitaria para WhatsApp de ${district.name}`}
                    className="w-full h-auto block"
                  />
                ) : (
                  <div className="aspect-[4/5] flex items-center justify-center text-[13px] text-[#6e6e73]">
                    Generando tarjeta...
                  </div>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 space-y-3">
              <div className="rounded-2xl bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.06] dark:border-white/[0.08] p-4 space-y-2.5">
                <h3 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Lista para estados y grupos de WhatsApp
                </h3>
                <p className="text-[12.5px] text-[#515154] dark:text-[#b4b4bc] leading-relaxed">
                  Formato vertical (1080×1350 px) legible incluso en pantallas pequeñas o con brillo bajo.
                </p>
                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleDownloadCard}
                    className="w-full inline-flex items-center justify-center gap-2 h-10 rounded-xl bg-[#33658A] hover:bg-[#2F4858] text-white text-[13px] font-semibold transition-colors cursor-pointer"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    Descargar tarjeta PNG
                  </button>
                  <button
                    type="button"
                    onClick={handleShareCard}
                    className="w-full inline-flex items-center justify-center gap-2 h-10 rounded-xl bg-black/[0.06] dark:bg-white/[0.09] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] text-[#1d1d1f] dark:text-[#f5f5f7] text-[13px] font-semibold transition-colors cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" aria-hidden="true" />
                    Compartir desde este equipo
                  </button>
                  <a
                    href={whatsappHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-2 h-10 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" aria-hidden="true" />
                    Abrir texto en WhatsApp
                  </a>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: WhatsApp Text */}
        {outputTab === 'whatsapp' && (
          <div className="space-y-3">
            <div className="rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-black/[0.02] dark:bg-white/[0.03] p-4">
              <pre className="whitespace-pre-wrap break-words text-[12.5px] sm:text-[13px] leading-relaxed text-[#1d1d1f] dark:text-[#e4e4e7] font-sans">
                {whatsappText}
              </pre>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => handleCopy(whatsappText, 'whatsapp')}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#33658A] hover:bg-[#2F4858] text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                {copiedKey === 'whatsapp' ? (
                  <>
                    <Check className="w-4 h-4" aria-hidden="true" />
                    Mensaje copiado
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    Copiar mensaje
                  </>
                )}
              </button>
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold transition-colors"
              >
                <ExternalLink className="w-4 h-4" aria-hidden="true" />
                Abrir en WhatsApp
              </a>
            </div>
          </div>
        )}

        {/* Tab 3: Radio Script */}
        {outputTab === 'radio' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#515154] dark:text-[#a1a1aa]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/[0.05] dark:bg-white/[0.08] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                <Radio className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
                {radioWordCount} palabras · ~{radioSeconds} segundos de lectura
              </span>
              <span>Ritmo recomendado: pausado y claro para radio local o perifoneo.</span>
            </div>

            <div className="rounded-2xl border border-black/[0.08] dark:border-white/[0.1] bg-black/[0.02] dark:bg-white/[0.03] p-4 sm:p-5">
              <p className="text-[14px] sm:text-[15px] leading-[1.75] text-[#1d1d1f] dark:text-[#f5f5f7]">
                {radioScript}
              </p>
            </div>

            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => handleCopy(radioScript, 'radio')}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#33658A] hover:bg-[#2F4858] text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                {copiedKey === 'radio' ? (
                  <>
                    <Check className="w-4 h-4" aria-hidden="true" />
                    Guion copiado
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4" aria-hidden="true" />
                    Copiar guion de radio
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
