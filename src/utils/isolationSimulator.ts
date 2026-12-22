// Real DEM-based "Corte Invisible" (isolated dry-land pocket) simulator
// Detects elevated neighborhoods/zones that stay dry while surrounding
// low-lying access corridors and road crossings become flooded.
import type {Feature, MultiPolygon, Polygon} from 'geojson';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {sampleDistrictElevation} from '../data/asuncionTopography';
import {
  prefetchTerrariumBounds,
  sampleCachedTerrariumElevation,
} from './terrariumElevation';
import type {EvaluatedShelter} from './shelterExcelParser';

export interface SimCrossingInput {
  id: string;
  title: string;
  waterwayName: string;
  waterwayCategory: 'rio' | 'arroyo' | 'riachuelo';
  kind: 'puente-vial' | 'confluencia';
  lat: number;
  lon: number;
}

export interface SimWaterwayPath {
  category: 'rio' | 'arroyo' | 'riachuelo';
  vertices: Array<{lat: number; lon: number}>;
}

export interface EvaluatedCrossing {
  id: string;
  title: string;
  waterwayName: string;
  kind: 'puente-vial' | 'confluencia';
  lat: number;
  lon: number;
  elevM: number;
  status: 'cortado' | 'en-riesgo' | 'transitable';
}

export interface IsolatedPocket {
  id: string;
  index: number;
  label: string;
  centroidLat: number;
  centroidLon: number;
  areaKm2: number;
  areaHa: number;
  meanElevM: number;
  maxElevM: number;
  minDryMarginM: number;
  estimatedPopulation: number;
  nearbyCutCrossings: EvaluatedCrossing[];
  nearestSafeShelter: {
    name: string;
    neighborhood: string;
    distanceKm: number;
    googleMapsUrl: string;
  } | null;
  priority: 'Crítica' | 'Alta' | 'Media';
  accessRecommendation: string;
  bounds: {south: number; north: number; west: number; east: number};
}

export interface IsolationSimulationResult {
  districtId: string;
  baseRiverM: number;
  deltaM: number;
  targetWaterM: number;
  usedRealDem: boolean;
  bounds: {south: number; north: number; west: number; east: number};
  gridSize: number;
  floodedAreaKm2: number;
  isolatedTotalKm2: number;
  isolatedTotalHa: number;
  estimatedPopulationIsolated: number;
  cutCrossingsCount: number;
  riskCrossingsCount: number;
  totalCrossingsEvaluated: number;
  pockets: IsolatedPocket[];
  crossings: EvaluatedCrossing[];
  overlayDataUrl: string;
}

export interface IsolationSummarySnapshot {
  deltaM: number;
  targetWaterM: number;
  pocketsCount: number;
  isolatedHa: number;
  estimatedPop: number;
  cutCrossingsCount: number;
  topPocketLabel?: string;
  topCutCrossing?: string;
}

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

function cardinalLabel(
  lat: number,
  lon: number,
  centerLat: number,
  centerLon: number
): string {
  const dy = lat - centerLat;
  const dx = lon - centerLon;
  const ns = Math.abs(dy) > 0.008 ? (dy > 0 ? 'Norte' : 'Sur') : '';
  const ew = Math.abs(dx) > 0.008 ? (dx > 0 ? 'Este' : 'Oeste') : '';
  if (ns && ew) return `Sector ${ns}-${ew}`;
  if (ns) return `Sector ${ns}`;
  if (ew) return `Sector ${ew}`;
  return 'Sector Centro';
}

export function computeStudyBounds(
  district: ParaguayDistrict,
  districtFeature: Feature<Polygon | MultiPolygon> | null
): {south: number; north: number; west: number; east: number} {
  let south = district.lat - 0.075;
  let north = district.lat + 0.075;
  let west = district.lon - 0.085;
  let east = district.lon + 0.085;

  if (districtFeature) {
    let fS = 90;
    let fN = -90;
    let fW = 180;
    let fE = -180;
    const coords =
      districtFeature.geometry.type === 'Polygon'
        ? districtFeature.geometry.coordinates.flat()
        : districtFeature.geometry.coordinates.flat(2);
    for (const [lon, lat] of coords) {
      if (lat < fS) fS = lat;
      if (lat > fN) fN = lat;
      if (lon < fW) fW = lon;
      if (lon > fE) fE = lon;
    }
    const spanLat = fN - fS;
    const spanLon = fE - fW;
    // Focus on urban core if district spans a huge rural/Chaco area
    if (spanLat > 0.24 || spanLon > 0.28) {
      const halfLat = 0.085;
      const halfLon = 0.095;
      south = district.lat - halfLat;
      north = district.lat + halfLat;
      west = district.lon - halfLon;
      east = district.lon + halfLon;
    } else if (spanLat > 0.02 && spanLon > 0.02) {
      const padLat = Math.max(0.01, spanLat * 0.08);
      const padLon = Math.max(0.01, spanLon * 0.08);
      south = fS - padLat;
      north = fN + padLat;
      west = fW - padLon;
      east = fE + padLon;
    }
  }

  return {south, north, west, east};
}

export async function ensureIsolationDemLoaded(
  bounds: {south: number; north: number; west: number; east: number}
): Promise<boolean> {
  try {
    await prefetchTerrariumBounds(
      bounds.south,
      bounds.north,
      bounds.west,
      bounds.east,
      12
    );
    return true;
  } catch {
    return false;
  }
}

export function runIsolationSimulation(params: {
  district: ParaguayDistrict;
  districtFeature: Feature<Polygon | MultiPolygon> | null;
  baseRiverM: number;
  deltaM: number;
  waterways: SimWaterwayPath[];
  crossings: SimCrossingInput[];
  shelters: EvaluatedShelter[];
  populationTotal?: number | null;
  gridSize?: number;
}): IsolationSimulationResult {
  const {
    district,
    districtFeature,
    baseRiverM,
    deltaM,
    waterways,
    crossings,
    shelters,
    populationTotal,
    gridSize = 112,
  } = params;

  const targetWaterM = baseRiverM + deltaM;
  const bounds = computeStudyBounds(district, districtFeature);
  const {south, north, west, east} = bounds;
  const dLat = (north - south) / gridSize;
  const dLon = (east - west) / gridSize;

  const cellHeightKm = dLat * 110.574;
  const cellWidthKm = dLon * 111.32 * Math.cos((district.lat * Math.PI) / 180);
  const cellAreaKm2 = Math.max(0.0001, cellHeightKm * cellWidthKm);

  const totalCells = gridSize * gridSize;
  const elev = new Float32Array(totalCells);
  const insideMask = new Uint8Array(totalCells);
  let realDemHits = 0;

  // Coarse polygon mask optimization: only check every cell if feature exists and is reasonably sized
  const checkPoly = Boolean(districtFeature);
  for (let r = 0; r < gridSize; r++) {
    const lat = north - (r + 0.5) * dLat;
    for (let c = 0; c < gridSize; c++) {
      const lon = west + (c + 0.5) * dLon;
      const idx = r * gridSize + c;
      const real = sampleCachedTerrariumElevation(lat, lon, 12);
      if (real !== null) {
        elev[idx] = real.elevM;
        realDemHits++;
      } else {
        elev[idx] = sampleDistrictElevation(lat, lon, district);
      }

      if (checkPoly && districtFeature) {
        // Sub-sample every 2x2 block if needed? 112x112 is fast with turf in practice only on simple polys.
        // Fall back to true if polygon check fails.
        try {
          insideMask[idx] = booleanPointInPolygon([lon, lat], districtFeature)
            ? 1
            : 0;
        } catch {
          insideMask[idx] = 1;
        }
      } else {
        insideMask[idx] = 1;
      }
    }
  }

  const usedRealDem = realDemHits > totalCells * 0.25;

  // 1) Mark flooded cells using connected BFS seeded from waterways + low-lying edges
  // Water spreads through connected cells <= targetWaterM
  const water = new Uint8Array(totalCells);
  const queue = new Int32Array(totalCells);
  let qHead = 0;
  let qTail = 0;

  const enqueueFlood = (r: number, c: number) => {
    if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) return;
    const idx = r * gridSize + c;
    if (water[idx] === 1) return;
    // Slight levee resistance doesn't apply past targetWaterM; allow waterway cells slightly above base for stream overflow
    if (elev[idx] <= targetWaterM) {
      water[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  // Seed from real waterway vertices
  for (const ww of waterways) {
    const streamBoost = ww.category === 'rio' ? 0.5 : deltaM >= 1.2 ? 0.35 : 0.0;
    for (const v of ww.vertices) {
      const r = Math.floor((north - v.lat) / dLat);
      const c = Math.floor((v.lon - west) / dLon);
      if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) continue;
      const idx = r * gridSize + c;
      if (water[idx] === 0 && (ww.category === 'rio' || elev[idx] <= targetWaterM + streamBoost)) {
        water[idx] = 1;
        queue[qTail++] = idx;
      }
    }
  }

  // Also seed from grid boundary low-lying cells (e.g. main river entering/exiting frame)
  for (let i = 0; i < gridSize; i++) {
    enqueueFlood(0, i);
    enqueueFlood(gridSize - 1, i);
    enqueueFlood(i, 0);
    enqueueFlood(i, gridSize - 1);
  }

  // Also include very low riverine cells (below baseRiverM + 0.3) as seeds
  for (let idx = 0; idx < totalCells; idx++) {
    if (water[idx] === 0 && elev[idx] <= baseRiverM + 0.25) {
      water[idx] = 1;
      queue[qTail++] = idx;
    }
  }

  // BFS flood spread (4-connected so narrow ridges hold)
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const r = Math.floor(idx / gridSize);
    const c = idx - r * gridSize;
    if (r > 0) enqueueFlood(r - 1, c);
    if (r < gridSize - 1) enqueueFlood(r + 1, c);
    if (c > 0) enqueueFlood(r, c - 1);
    if (c < gridSize - 1) enqueueFlood(r, c + 1);
  }

  // Secondary slight pluvial / stream-corridor saturation at high deltas
  // Marks narrow depressed corridors near already-flooded water so arterial cuts appear realistically
  if (deltaM >= 0.8) {
    const corridorPad = 0.25;
    for (const ww of waterways) {
      if (ww.category === 'rio') continue;
      for (const v of ww.vertices) {
        const r = Math.floor((north - v.lat) / dLat);
        const c = Math.floor((v.lon - west) / dLon);
        if (r < 0 || r >= gridSize || c < 0 || c >= gridSize) continue;
        const idx = r * gridSize + c;
        if (elev[idx] <= targetWaterM + corridorPad) {
          water[idx] = 1;
        }
      }
    }
  }

  // 2) Connected components of DRY cells (4-connectivity)
  const compId = new Int32Array(totalCells);
  compId.fill(-1);
  const comps: Array<{
    id: number;
    cells: number[];
    touchesEdge: boolean;
    maxElev: number;
    sumElev: number;
    insideCount: number;
  }> = [];

  for (let start = 0; start < totalCells; start++) {
    if (water[start] === 1 || compId[start] !== -1) continue;
    const id = comps.length;
    const cells: number[] = [];
    let touchesEdge = false;
    let maxElev = -9999;
    let sumElev = 0;
    let insideCount = 0;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    compId[start] = id;

    while (head < tail) {
      const idx = queue[head++];
      cells.push(idx);
      const r = Math.floor(idx / gridSize);
      const c = idx - r * gridSize;
      if (r === 0 || r === gridSize - 1 || c === 0 || c === gridSize - 1) {
        touchesEdge = true;
      }
      const e = elev[idx];
      if (e > maxElev) maxElev = e;
      sumElev += e;
      if (insideMask[idx] === 1) insideCount++;

      const neighbors = [
        r > 0 ? idx - gridSize : -1,
        r < gridSize - 1 ? idx + gridSize : -1,
        c > 0 ? idx - 1 : -1,
        c < gridSize - 1 ? idx + 1 : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && water[n] === 0 && compId[n] === -1) {
          compId[n] = id;
          queue[tail++] = n;
        }
      }
    }

    comps.push({id, cells, touchesEdge, maxElev, sumElev, insideCount});
  }

  // Identify mainland component(s): largest edge-touching high-ground component
  // (plus any dry component containing >= 25% of the study area or a safe shelter on high inland ridge if edge-touching)
  let mainlandId = -1;
  let mainlandScore = -1;
  for (const comp of comps) {
    const score = comp.cells.length * (comp.touchesEdge ? 1.3 : 1.0);
    if (score > mainlandScore) {
      mainlandScore = score;
      mainlandId = comp.id;
    }
  }

  const isMainland = new Uint8Array(comps.length);
  for (const comp of comps) {
    // Huge edge-connected dry landmasses are considered mainland, not isolated islands
    if (comp.id === mainlandId) {
      isMainland[comp.id] = 1;
    } else if (comp.touchesEdge && comp.cells.length > totalCells * 0.14) {
      isMainland[comp.id] = 1;
    }
  }

  // 3) Evaluate all road crossings / bridges
  const evaluatedCrossings: EvaluatedCrossing[] = crossings.map((cr) => {
    const real = sampleCachedTerrariumElevation(cr.lat, cr.lon, 12);
    const e = real !== null ? real.elevM : sampleDistrictElevation(cr.lat, cr.lon, district);
    const r = Math.floor((north - cr.lat) / dLat);
    const c = Math.floor((cr.lon - west) / dLon);
    const inWater =
      r >= 0 && r < gridSize && c >= 0 && c < gridSize && water[r * gridSize + c] === 1;
    const status: EvaluatedCrossing['status'] =
      inWater || e <= targetWaterM + 0.5
        ? 'cortado'
        : e <= targetWaterM + 1.8
          ? 'en-riesgo'
          : 'transitable';
    return {
      id: cr.id,
      title: cr.title,
      waterwayName: cr.waterwayName,
      kind: cr.kind,
      lat: cr.lat,
      lon: cr.lon,
      elevM: e,
      status,
    };
  });

  const cutCrossings = evaluatedCrossings.filter((c) => c.status === 'cortado');
  const riskCrossings = evaluatedCrossings.filter((c) => c.status === 'en-riesgo');

  // 4) Build isolated pocket summaries
  const safeShelters = shelters.filter(
    (s) => s.zoneStatus === 'segura' && s.lat !== null && s.lon !== null
  );

  let totalInsideDryCells = 0;
  for (let idx = 0; idx < totalCells; idx++) {
    if (insideMask[idx] === 1 && water[idx] === 0) totalInsideDryCells++;
  }
  const insideAreaKm2 = Math.max(0.5, totalInsideDryCells * cellAreaKm2);
  const densityPerKm2 =
    populationTotal && populationTotal > 0
      ? Math.min(9500, Math.max(300, populationTotal / Math.max(4, insideAreaKm2)))
      : 0;

  const isIsolatedCell = new Uint8Array(totalCells);
  const rawPockets: IsolatedPocket[] = [];
  const minCells = Math.max(4, Math.round(0.015 / cellAreaKm2));

  for (const comp of comps) {
    if (isMainland[comp.id] === 1) continue;
    // Skip tiny single-pixel DEM noise specks or pockets entirely outside the district
    if (comp.cells.length < minCells) continue;
    if (checkPoly && comp.insideCount < Math.max(2, Math.round(comp.cells.length * 0.2))) {
      continue;
    }

    let sumLat = 0;
    let sumLon = 0;
    let pS = 90;
    let pN = -90;
    let pW = 180;
    let pE = -180;
    let minElev = 9999;

    for (const idx of comp.cells) {
      isIsolatedCell[idx] = 1;
      const r = Math.floor(idx / gridSize);
      const c = idx - r * gridSize;
      const lat = north - (r + 0.5) * dLat;
      const lon = west + (c + 0.5) * dLon;
      sumLat += lat;
      sumLon += lon;
      if (lat < pS) pS = lat;
      if (lat > pN) pN = lat;
      if (lon < pW) pW = lon;
      if (lon > pE) pE = lon;
      if (elev[idx] < minElev) minElev = elev[idx];
    }

    const centroidLat = sumLat / comp.cells.length;
    const centroidLon = sumLon / comp.cells.length;
    const areaKm2 = comp.cells.length * cellAreaKm2;
    const areaHa = Math.round(areaKm2 * 100);
    const meanElevM = comp.sumElev / comp.cells.length;
    const minDryMarginM = Math.max(0.1, meanElevM - targetWaterM);
    const estimatedPopulation =
      densityPerKm2 > 0 ? Math.round((areaKm2 * densityPerKm2) / 10) * 10 : 0;

    // Nearest cut crossings around this isolated zone (within 1.8 km)
    const nearbyCut = cutCrossings
      .filter((cr) => haversineKm(centroidLat, centroidLon, cr.lat, cr.lon) <= 1.8)
      .slice(0, 4);

    // Nearest safe shelter
    let nearestSafeShelter: IsolatedPocket['nearestSafeShelter'] = null;
    let bestDist = Infinity;
    for (const sh of safeShelters) {
      if (sh.lat === null || sh.lon === null) continue;
      const d = haversineKm(centroidLat, centroidLon, sh.lat, sh.lon);
      if (d < bestDist) {
        bestDist = d;
        nearestSafeShelter = {
          name: sh.name,
          neighborhood: sh.neighborhood || sh.nearestDistrictName,
          distanceKm: d,
          googleMapsUrl: sh.googleMapsUrl,
        };
      }
    }

    const priority: IsolatedPocket['priority'] =
      minDryMarginM < 1.2 || estimatedPopulation >= 1200 || nearbyCut.length >= 2
        ? 'Crítica'
        : areaHa >= 15 || estimatedPopulation >= 400 || nearbyCut.length >= 1
          ? 'Alta'
          : 'Media';

    const accessRecommendation =
      priority === 'Crítica'
        ? 'Lancha o bote prioritario (accesos bajos cubiertos)'
        : priority === 'Alta'
          ? 'Vehículo alto o embarcado según estado de cruces'
          : 'Monitoreo preventivo de caminos de salida';

    rawPockets.push({
      id: `island-${comp.id}`,
      index: 0,
      label: cardinalLabel(centroidLat, centroidLon, district.lat, district.lon),
      centroidLat,
      centroidLon,
      areaKm2,
      areaHa,
      meanElevM,
      maxElevM: comp.maxElev,
      minDryMarginM,
      estimatedPopulation,
      nearbyCutCrossings: nearbyCut,
      nearestSafeShelter,
      priority,
      accessRecommendation,
      bounds: {south: pS, north: pN, west: pW, east: pE},
    });
  }

  // Sort by priority then area descending, keep top 12 meaningful pockets
  const pRank = {Crítica: 0, Alta: 1, Media: 2};
  const pockets = rawPockets
    .sort((a, b) => {
      if (pRank[a.priority] !== pRank[b.priority]) {
        return pRank[a.priority] - pRank[b.priority];
      }
      return b.areaKm2 - a.areaKm2;
    })
    .slice(0, 12)
    .map((p, i) => ({
      ...p,
      index: i + 1,
      label: `${p.label} #${i + 1}`,
    }));

  // 5) Render crisp raster overlay (water in translucent blue, isolated dry pockets in glowing amber/coral)
  let overlayDataUrl = '';
  let floodedCount = 0;
  for (let i = 0; i < totalCells; i++) {
    if (water[i] === 1 && insideMask[i] === 1) floodedCount++;
  }

  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = gridSize;
    canvas.height = gridSize;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const img = ctx.createImageData(gridSize, gridSize);
      const px = img.data;
      for (let idx = 0; idx < totalCells; idx++) {
        const off = idx * 4;
        const r = Math.floor(idx / gridSize);
        const c = idx - r * gridSize;

        if (isIsolatedCell[idx] === 1) {
          // Detect border pixel for crisp island contour
          const isBorder =
            r === 0 ||
            r === gridSize - 1 ||
            c === 0 ||
            c === gridSize - 1 ||
            isIsolatedCell[idx - gridSize] === 0 ||
            isIsolatedCell[idx + gridSize] === 0 ||
            isIsolatedCell[idx - 1] === 0 ||
            isIsolatedCell[idx + 1] === 0;

          if (isBorder) {
            px[off] = 225;
            px[off + 1] = 29;
            px[off + 2] = 72; // crisp rose-red border
            px[off + 3] = 235;
          } else {
            // Subtle diagonal stripe effect to distinguish "dry but trapped"
            const stripe = (r + c) % 4 < 2;
            px[off] = stripe ? 249 : 251;
            px[off + 1] = stripe ? 115 : 146;
            px[off + 2] = stripe ? 22 : 60;
            px[off + 3] = stripe ? 185 : 120;
          }
        } else if (water[idx] === 1) {
          const depth = Math.max(0, targetWaterM - elev[idx]);
          const alpha = Math.min(185, 85 + Math.round(depth * 22));
          px[off] = depth > 2.5 ? 29 : 14;
          px[off + 1] = depth > 2.5 ? 78 : 165;
          px[off + 2] = depth > 2.5 ? 216 : 233;
          px[off + 3] = insideMask[idx] === 1 ? alpha : Math.round(alpha * 0.45);
        } else {
          px[off + 3] = 0;
        }
      }
      ctx.putImageData(img, 0, 0);
      overlayDataUrl = canvas.toDataURL('image/png');
    }
  }

  const isolatedTotalKm2 = pockets.reduce((acc, p) => acc + p.areaKm2, 0);
  const isolatedTotalHa = pockets.reduce((acc, p) => acc + p.areaHa, 0);
  const estimatedPopulationIsolated = pockets.reduce(
    (acc, p) => acc + p.estimatedPopulation,
    0
  );

  return {
    districtId: district.id,
    baseRiverM,
    deltaM,
    targetWaterM,
    usedRealDem,
    bounds,
    gridSize,
    floodedAreaKm2: floodedCount * cellAreaKm2,
    isolatedTotalKm2,
    isolatedTotalHa,
    estimatedPopulationIsolated,
    cutCrossingsCount: cutCrossings.length,
    riskCrossingsCount: riskCrossings.length,
    totalCrossingsEvaluated: evaluatedCrossings.length,
    pockets,
    crossings: evaluatedCrossings,
    overlayDataUrl,
  };
}
