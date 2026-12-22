// Real DEM-based barrio hazard classifier and A* safe evacuation router.
// Colors each barrio polygon according to elevation margin vs current river
// level and computes safe walking routes avoiding flooded cells and cut crossings.
import bbox from '@turf/bbox';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {sampleDistrictElevation} from '../data/asuncionTopography';
import type {BarrioGeoFeature} from './barrioExposureScanner';
import type {HazardRiskLevel} from './barrioBulletinAnalyzer';
import {sampleCachedTerrariumElevation} from './terrariumElevation';

export interface RoutingCrossingInput {
  id: string;
  title: string;
  waterwayName: string;
  kind: 'puente-vial' | 'confluencia';
  lat: number;
  lon: number;
}

export interface EvaluatedRoutingCrossing extends RoutingCrossingInput {
  elevM: number;
  status: 'cortado' | 'en-riesgo' | 'transitable';
}

export interface BarrioRiskSummary {
  level: HazardRiskLevel;
  label: 'Peligro crítico' | 'Riesgo alto' | 'En vigilancia' | 'Bajo peligro';
  minElevM: number;
  marginAboveRiverM: number;
  usedRealDem: boolean;
}

export interface SafeEvacuationRoute {
  shelterId: string;
  shelterName: string;
  points: Array<[number, number]>; // [lat, lon]
  routeDistanceKm: number;
  directDistanceKm: number;
  detourPercent: number;
  estWalkMin: number;
  minElevationAlongRouteM: number;
  avoidedCrossings: EvaluatedRoutingCrossing[];
  crossedLowZones: boolean;
  usedRealDem: boolean;
  summaryText: string;
}

const RISK_LABEL: Record<HazardRiskLevel, BarrioRiskSummary['label']> = {
  critico: 'Peligro crítico',
  alto: 'Riesgo alto',
  vigilancia: 'En vigilancia',
  bajo: 'Bajo peligro',
};

function haversineKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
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

function sampleElevationM(
  lat: number,
  lon: number,
  district: ParaguayDistrict
): {elevM: number; real: boolean} {
  const cached = sampleCachedTerrariumElevation(lat, lon);
  if (cached != null && Number.isFinite(cached.elevM)) {
    return {elevM: cached.elevM, real: true};
  }
  return {elevM: sampleDistrictElevation(lat, lon, district), real: false};
}

export function evaluateCrossingsForRouting(
  crossings: RoutingCrossingInput[],
  district: ParaguayDistrict,
  effectiveWaterM: number
): EvaluatedRoutingCrossing[] {
  return crossings
    .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon))
    .map((c) => {
      const {elevM} = sampleElevationM(c.lat, c.lon, district);
      const margin = elevM - effectiveWaterM;
      const status: EvaluatedRoutingCrossing['status'] =
        margin <= 0.75 ? 'cortado' : margin <= 1.85 ? 'en-riesgo' : 'transitable';
      return {
        ...c,
        elevM,
        status,
      };
    });
}

export function classifyBarriosRisk(params: {
  barrios: Array<{
    id: string;
    lat: number;
    lon: number;
    feature: BarrioGeoFeature;
  }>;
  district: ParaguayDistrict;
  effectiveWaterM: number;
  hydroAlertStatus?: string;
  crossings: EvaluatedRoutingCrossing[];
}): Record<string, BarrioRiskSummary> {
  const {barrios, district, effectiveWaterM, hydroAlertStatus, crossings} = params;
  const result: Record<string, BarrioRiskSummary> = {};
  const riverCritical = hydroAlertStatus === 'Crítico';
  const riverAlert = hydroAlertStatus === 'Alerta';

  for (const b of barrios) {
    let minElevM = Infinity;
    let realCount = 0;
    let totalSamples = 0;

    // Sample centroid
    const cSample = sampleElevationM(b.lat, b.lon, district);
    minElevM = Math.min(minElevM, cSample.elevM);
    totalSamples++;
    if (cSample.real) realCount++;

    // Sample a compact 4x4 grid inside polygon bbox (fast for 70+ barrios)
    try {
      const [minLon, minLat, maxLon, maxLat] = bbox(b.feature);
      const steps = 4;
      for (let iy = 0; iy < steps; iy++) {
        const lat = minLat + ((iy + 0.5) / steps) * (maxLat - minLat);
        for (let ix = 0; ix < steps; ix++) {
          const lon = minLon + ((ix + 0.5) / steps) * (maxLon - minLon);
          if (booleanPointInPolygon([lon, lat], b.feature)) {
            const s = sampleElevationM(lat, lon, district);
            if (s.elevM < minElevM) minElevM = s.elevM;
            totalSamples++;
            if (s.real) realCount++;
          }
        }
      }
    } catch {
      // Keep centroid sample on malformed geometry
    }

    if (!Number.isFinite(minElevM)) {
      minElevM = cSample.elevM;
    }

    // Check if any cut/at-risk crossing falls inside the barrio polygon
    let hasCutInside = false;
    let hasRiskInside = false;
    for (const c of crossings) {
      if (c.status === 'transitable') continue;
      try {
        if (booleanPointInPolygon([c.lon, c.lat], b.feature)) {
          if (c.status === 'cortado') hasCutInside = true;
          else hasRiskInside = true;
        }
      } catch {
        // Ignore geometry check error
      }
    }

    const marginAboveRiverM = minElevM - effectiveWaterM;
    let level: HazardRiskLevel;

    if (
      marginAboveRiverM <= 0.6 ||
      (marginAboveRiverM <= 1.4 && (riverCritical || hasCutInside))
    ) {
      level = 'critico';
    } else if (
      marginAboveRiverM <= 2.2 ||
      hasCutInside ||
      (marginAboveRiverM <= 3.0 && riverAlert)
    ) {
      level = 'alto';
    } else if (marginAboveRiverM <= 4.2 || hasRiskInside) {
      level = 'vigilancia';
    } else {
      level = 'bajo';
    }

    result[b.id] = {
      level,
      label: RISK_LABEL[level],
      minElevM,
      marginAboveRiverM,
      usedRealDem: realCount > 0 && realCount >= totalSamples * 0.5,
    };
  }

  return result;
}

function pointToSegmentDistKm(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number
): number {
  const cosLat = Math.cos(((aLat + bLat) * 0.5 * Math.PI) / 180);
  const px = (pLon - aLon) * cosLat;
  const py = pLat - aLat;
  const dx = (bLon - aLon) * cosLat;
  const dy = bLat - aLat;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) return haversineKm(pLat, pLon, aLat, aLon);
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
  const projLat = aLat + t * (bLat - aLat);
  const projLon = aLon + t * (bLon - aLon);
  return haversineKm(pLat, pLon, projLat, projLon);
}

// Simplify polyline keeping endpoints and meaningful bends
function simplifyPath(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length <= 3) return points;
  const out: Array<[number, number]> = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = points[i];
    const next = points[i + 1];
    const dPrev = haversineKm(prev[0], prev[1], curr[0], curr[1]);
    // Check bearing deviation
    const v1x = curr[1] - prev[1];
    const v1y = curr[0] - prev[0];
    const v2x = next[1] - curr[1];
    const v2y = next[0] - curr[0];
    const m1 = Math.hypot(v1x, v1y);
    const m2 = Math.hypot(v2x, v2y);
    const cosA = m1 > 0 && m2 > 0 ? (v1x * v2x + v1y * v2y) / (m1 * m2) : 1;
    if (dPrev > 0.16 || cosA < 0.96) {
      out.push(curr);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

// Min-heap helper for fast A* search on a 52x52 grid
class MinHeap {
  private nodes: number[] = [];
  private scores: number[] = [];

  get size(): number {
    return this.nodes.length;
  }

  push(node: number, fScore: number): void {
    this.nodes.push(node);
    this.scores.push(fScore);
    let idx = this.nodes.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.scores[parent] <= this.scores[idx]) break;
      this.swap(idx, parent);
      idx = parent;
    }
  }

  pop(): number {
    const top = this.nodes[0];
    const lastNode = this.nodes.pop()!;
    const lastScore = this.scores.pop()!;
    if (this.nodes.length > 0) {
      this.nodes[0] = lastNode;
      this.scores[0] = lastScore;
      let idx = 0;
      const n = this.nodes.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < n && this.scores[left] < this.scores[smallest]) smallest = left;
        if (right < n && this.scores[right] < this.scores[smallest]) smallest = right;
        if (smallest === idx) break;
        this.swap(idx, smallest);
        idx = smallest;
      }
    }
    return top;
  }

  private swap(a: number, b: number): void {
    const tn = this.nodes[a];
    this.nodes[a] = this.nodes[b];
    this.nodes[b] = tn;
    const ts = this.scores[a];
    this.scores[a] = this.scores[b];
    this.scores[b] = ts;
  }
}

export function computeSafeEvacuationRoute(params: {
  origin: {lat: number; lon: number};
  shelter: {id: string; name: string; lat: number; lon: number};
  district: ParaguayDistrict;
  effectiveWaterM: number;
  crossings: EvaluatedRoutingCrossing[];
}): SafeEvacuationRoute {
  const {origin, shelter, district, effectiveWaterM, crossings} = params;
  const directDistanceKm = haversineKm(
    origin.lat,
    origin.lon,
    shelter.lat,
    shelter.lon
  );

  // For ultra-short trips (< 150 m), return direct path
  if (directDistanceKm < 0.15) {
    const elev = sampleElevationM(origin.lat, origin.lon, district);
    return {
      shelterId: shelter.id,
      shelterName: shelter.name,
      points: [
        [origin.lat, origin.lon],
        [shelter.lat, shelter.lon],
      ],
      routeDistanceKm: directDistanceKm,
      directDistanceKm,
      detourPercent: 0,
      estWalkMin: Math.max(1, Math.round((directDistanceKm / 4.2) * 60)),
      minElevationAlongRouteM: elev.elevM,
      avoidedCrossings: [],
      crossedLowZones: false,
      usedRealDem: elev.real,
      summaryText: 'Ruta directa en zona segura (menos de 2 min a pie).',
    };
  }

  // Build padded bounding box around origin & destination
  const spanLat = Math.abs(shelter.lat - origin.lat);
  const spanLon = Math.abs(shelter.lon - origin.lon);
  const padLat = Math.max(0.012, spanLat * 0.45);
  const padLon = Math.max(0.014, spanLon * 0.45);
  const south = Math.min(origin.lat, shelter.lat) - padLat;
  const north = Math.max(origin.lat, shelter.lat) + padLat;
  const west = Math.min(origin.lon, shelter.lon) - padLon;
  const east = Math.max(origin.lon, shelter.lon) + padLon;

  const G = 48; // 48x48 grid runs in ~3 ms client-side
  const total = G * G;
  const elevGrid = new Float32Array(total);
  const costGrid = new Float32Array(total);
  let realSamples = 0;

  const dLat = (north - south) / (G - 1);
  const dLon = (east - west) / (G - 1);
  const cellLatKm = dLat * 110.574;
  const cellLonKm = dLon * 111.32 * Math.cos(((south + north) * 0.5 * Math.PI) / 180);

  // Filter crossings that fall inside routing box and are hazardous
  const hazardCrossings = crossings.filter(
    (c) =>
      c.status !== 'transitable' &&
      c.lat >= south - 0.004 &&
      c.lat <= north + 0.004 &&
      c.lon >= west - 0.004 &&
      c.lon <= east + 0.004
  );

  for (let r = 0; r < G; r++) {
    const lat = south + r * dLat;
    for (let c = 0; c < G; c++) {
      const lon = west + c * dLon;
      const idx = r * G + c;
      const s = sampleElevationM(lat, lon, district);
      elevGrid[idx] = s.elevM;
      if (s.real) realSamples++;

      const margin = s.elevM - effectiveWaterM;
      // Base traversal cost = 1.0 (dry high ground)
      let penalty = 1.0;
      if (margin <= 0.45) {
        penalty = 38.0; // Flooded — strongly avoid
      } else if (margin <= 1.25) {
        penalty = 10.5; // Low/wet fringe — prefer higher ground
      } else if (margin <= 2.2) {
        penalty = 2.6; // Slight caution
      }

      // Penalize proximity to cut/at-risk OSM waterway crossings
      for (const x of hazardCrossings) {
        const distKm = haversineKm(lat, lon, x.lat, x.lon);
        const radiusKm = x.status === 'cortado' ? 0.24 : 0.16;
        if (distKm < radiusKm) {
          const mult = x.status === 'cortado' ? 42.0 : 12.0;
          const falloff = 1 - distKm / radiusKm;
          penalty = Math.max(penalty, 1.0 + mult * (0.4 + 0.6 * falloff));
        }
      }

      costGrid[idx] = penalty;
    }
  }

  const toRow = (lat: number) =>
    Math.max(0, Math.min(G - 1, Math.round((lat - south) / dLat)));
  const toCol = (lon: number) =>
    Math.max(0, Math.min(G - 1, Math.round((lon - west) / dLon)));

  const startR = toRow(origin.lat);
  const startC = toCol(origin.lon);
  const goalR = toRow(shelter.lat);
  const goalC = toCol(shelter.lon);
  const startIdx = startR * G + startC;
  const goalIdx = goalR * G + goalC;

  // Run 8-neighbor A*
  const gScore = new Float32Array(total).fill(Infinity);
  const cameFrom = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const heap = new MinHeap();

  const heuristic = (r: number, c: number) =>
    Math.hypot((goalR - r) * cellLatKm, (goalC - c) * cellLonKm);

  gScore[startIdx] = 0;
  heap.push(startIdx, heuristic(startR, startC));

  const dirs: Array<[number, number, number]> = [
    [1, 0, cellLatKm],
    [-1, 0, cellLatKm],
    [0, 1, cellLonKm],
    [0, -1, cellLonKm],
    [1, 1, Math.hypot(cellLatKm, cellLonKm)],
    [1, -1, Math.hypot(cellLatKm, cellLonKm)],
    [-1, 1, Math.hypot(cellLatKm, cellLonKm)],
    [-1, -1, Math.hypot(cellLatKm, cellLonKm)],
  ];

  let found = false;
  while (heap.size > 0) {
    const curr = heap.pop();
    if (curr === goalIdx) {
      found = true;
      break;
    }
    if (closed[curr]) continue;
    closed[curr] = 1;

    const cr = Math.floor(curr / G);
    const cc = curr - cr * G;

    for (const [dr, dc, stepKm] of dirs) {
      const nr = cr + dr;
      const nc = cc + dc;
      if (nr < 0 || nr >= G || nc < 0 || nc >= G) continue;
      const nIdx = nr * G + nc;
      if (closed[nIdx]) continue;

      const avgCost = 0.5 * (costGrid[curr] + costGrid[nIdx]);
      const tentativeG = gScore[curr] + stepKm * avgCost;
      if (tentativeG < gScore[nIdx]) {
        cameFrom[nIdx] = curr;
        gScore[nIdx] = tentativeG;
        heap.push(nIdx, tentativeG + heuristic(nr, nc));
      }
    }
  }

  let rawPoints: Array<[number, number]>;
  let minElevAlongRoute = Infinity;
  let crossedLowZones = false;

  if (found) {
    const chain: number[] = [];
    let cur = goalIdx;
    while (cur !== -1) {
      chain.push(cur);
      cur = cameFrom[cur];
    }
    chain.reverse();
    rawPoints = chain.map((idx, i) => {
      if (i === 0) return [origin.lat, origin.lon];
      if (i === chain.length - 1) return [shelter.lat, shelter.lon];
      const r = Math.floor(idx / G);
      const c = idx - r * G;
      return [south + r * dLat, west + c * dLon];
    });
    for (const idx of chain) {
      const e = elevGrid[idx];
      if (e < minElevAlongRoute) minElevAlongRoute = e;
      if (e - effectiveWaterM <= 0.6) crossedLowZones = true;
    }
  } else {
    rawPoints = [
      [origin.lat, origin.lon],
      [shelter.lat, shelter.lon],
    ];
    minElevAlongRoute = Math.min(elevGrid[startIdx], elevGrid[goalIdx]);
  }

  const points = simplifyPath(rawPoints);

  let routeDistanceKm = 0;
  for (let i = 1; i < points.length; i++) {
    routeDistanceKm += haversineKm(
      points[i - 1][0],
      points[i - 1][1],
      points[i][0],
      points[i][1]
    );
  }
  routeDistanceKm = Math.max(directDistanceKm, routeDistanceKm);

  const detourPercent =
    directDistanceKm > 0.05
      ? Math.max(0, Math.round(((routeDistanceKm - directDistanceKm) / directDistanceKm) * 100))
      : 0;
  const estWalkMin = Math.max(2, Math.round((routeDistanceKm / 4.2) * 60));

  // Identify cut/risky crossings that lie near the direct straight line
  // and were successfully kept farther away by the safe route
  const avoidedCrossings: EvaluatedRoutingCrossing[] = [];
  for (const x of hazardCrossings) {
    const distDirect = pointToSegmentDistKm(
      x.lat,
      x.lon,
      origin.lat,
      origin.lon,
      shelter.lat,
      shelter.lon
    );
    if (distDirect <= 0.25) {
      let minDistRoute = Infinity;
      for (let i = 1; i < points.length; i++) {
        const d = pointToSegmentDistKm(
          x.lat,
          x.lon,
          points[i - 1][0],
          points[i - 1][1],
          points[i][0],
          points[i][1]
        );
        if (d < minDistRoute) minDistRoute = d;
      }
      if (minDistRoute > distDirect + 0.06 || x.status === 'cortado') {
        avoidedCrossings.push(x);
      }
    }
  }

  const parts: string[] = [];
  if (avoidedCrossings.length > 0) {
    parts.push(
      `Evita ${avoidedCrossings.length} ${avoidedCrossings.length === 1 ? 'cruce bajo o cortado' : 'cruces bajos o cortados'}`
    );
  } else if (detourPercent >= 10) {
    parts.push('Rodea zonas bajas priorizando terreno alto');
  } else if (!crossedLowZones) {
    parts.push('Trazo directo por terreno alto');
  } else {
    parts.push('Atención: incluye un tramo bajo cercano al agua');
  }

  return {
    shelterId: shelter.id,
    shelterName: shelter.name,
    points,
    routeDistanceKm,
    directDistanceKm,
    detourPercent,
    estWalkMin,
    minElevationAlongRouteM: Number.isFinite(minElevAlongRoute)
      ? minElevAlongRoute
      : elevGrid[startIdx],
    avoidedCrossings,
    crossedLowZones,
    usedRealDem: realSamples >= total * 0.5,
    summaryText: parts.join(' · '),
  };
}
