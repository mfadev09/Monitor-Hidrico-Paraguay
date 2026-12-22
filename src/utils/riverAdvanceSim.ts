import L from 'leaflet';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {
  COASTAL_DEFENSES,
  buildRiverSlopeTargetFn,
  getDistrictAutoRiverSeeds,
  rasterizeCoastalDefensesToGrid,
} from '../data/nationalHydroCalibration';
import {
  type DemSpatialGrid,
  type HydraulicFloodBfsResult,
  runHydraulicFloodBfs,
  sampleHydraulicBfsAtLatLon,
} from './hydraulicFloodBfs';
import {
  fetchTerrariumTilePixels,
  getCachedTerrariumTile,
  getCustomDemOverride,
  readElevFromPixels,
  sampleCustomDemElevation,
} from './terrariumElevation';

export interface SimWaterwayInput {
  id: string;
  name: string;
  category: 'rio' | 'arroyo' | 'riachuelo';
  vertices: Array<{lat: number; lon: number}>;
  dischargeM3s?: number;
}

export interface RiverAdvanceSimulationResult {
  baseBfs: HydraulicFloodBfsResult;
  simBfs: HydraulicFloodBfsResult;
  /** Local terrain-clipped tributary overflow state (0=none, 1=moderate, 2=heavy) */
  tributaryStateArr: Uint8Array;
  /** Local terrain-clipped tributary water surface elevation (m s.n.m.; NaN if none) */
  tributaryWaterArr: Float32Array;
  baseWaterLevelM: number;
  simWaterLevelM: number;
  appliedRiverRiseM: number;
  totalRiverRiseM: number;
  progressPct: number;
  includeTributaries: boolean;
  includeDefenses: boolean;
  defenseCount: number;
  realDemReady: boolean;
  realDemPct: number;
  tributarySeedCount: number;
  stats: {
    baseChannelKm2: number;
    baseRiverFloodKm2: number;
    riverAdvanceDeltaKm2: number;
    tributaryOnlyKm2: number;
    isolatedKm2: number;
    totalWaterKm2: number;
  };
}

/**
 * Matches the exact base water level computation used in "Mapa y Riesgo"
 * (AsuncionTopoCanvas) so both views share identical topographic thresholds.
 */
export function resolveBaseRiverLevelM(
  district: ParaguayDistrict,
  riverBaselineM: number,
  dmhEstimatedWaterMsnm?: number | null
): number {
  const dmhPlausibleForDistrict =
    typeof dmhEstimatedWaterMsnm === 'number' &&
    Number.isFinite(dmhEstimatedWaterMsnm) &&
    dmhEstimatedWaterMsnm >= district.minElevM - 1.0 &&
    Math.abs(dmhEstimatedWaterMsnm - district.riverBaselineM) <= 18.0;

  if (Math.abs(riverBaselineM - district.riverBaselineM) > 0.05) {
    return riverBaselineM;
  }
  if (dmhPlausibleForDistrict) {
    return dmhEstimatedWaterMsnm!;
  }
  return district.riverBaselineM + 6.0;
}

/**
 * Downsamples OSM river vertices to provide reliable channel seeds to BFS
 * without slowing down districts with very long river polylines.
 */
export function extractRiverSeedCoords(
  district: ParaguayDistrict,
  waterways: SimWaterwayInput[],
  maxExtraSeeds = 120
): Array<{lat: number; lon: number}> {
  const baseSeeds = getDistrictAutoRiverSeeds(district);
  const riverVerts: Array<{lat: number; lon: number}> = [];

  for (const ww of waterways) {
    if (ww.category !== 'rio' || ww.vertices.length === 0) continue;
    for (const v of ww.vertices) {
      if (Number.isFinite(v.lat) && Number.isFinite(v.lon)) {
        riverVerts.push({lat: v.lat, lon: v.lon});
      }
    }
  }

  if (riverVerts.length === 0) return baseSeeds;
  const step = Math.max(1, Math.ceil(riverVerts.length / maxExtraSeeds));
  const sampled: Array<{lat: number; lon: number}> = [];
  for (let i = 0; i < riverVerts.length; i += step) {
    sampled.push(riverVerts[i]);
  }
  return [...baseSeeds, ...sampled];
}

const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1];
const DY8 = [-1, -1, -1, 0, 0, 1, 1, 1];

/**
 * Multi-source bounded topographic BFS for arroyo / riachuelo overflow.
 * Expands outward from each real OSM stream cell ONLY into connected lower-or-equal
 * DEM cells (<= local bed elevation + local hydraulic head), so water never climbs hills.
 */
function computeTributaryOverflowGrid(
  grid: DemSpatialGrid,
  waterways: SimWaterwayInput[],
  progressFactor: number,
  defenseBarrierArr: Float32Array | null,
  enabled: boolean
): {
  tributaryStateArr: Uint8Array;
  tributaryWaterArr: Float32Array;
  seedCount: number;
} {
  const {cols, rows, west, south, east, north, dLon, dLat, elevArr} = grid;
  const total = cols * rows;
  const tributaryStateArr = new Uint8Array(total);
  const tributaryWaterArr = new Float32Array(total);
  tributaryWaterArr.fill(Number.NaN);

  if (!enabled || grid.validDemZoneCells === 0 || progressFactor <= 0.01) {
    return {tributaryStateArr, tributaryWaterArr, seedCount: 0};
  }

  const midLat = (south + north) * 0.5;
  const cellMetersLat = Math.max(12, dLat * 110574);
  const cellMetersLon = Math.max(12, dLon * 111320 * Math.cos((midLat * Math.PI) / 180));
  const avgCellM = (cellMetersLat + cellMetersLon) * 0.5;

  // Compact priority-free bounded multi-source flood queue
  const queueIdx: number[] = [];
  const queueHeadM: number[] = [];
  const queueStepsLeft: number[] = [];
  const queueSeverity: number[] = [];
  let seedCount = 0;

  const trySeedCell = (
    gx: number,
    gy: number,
    localHeadM: number,
    maxSteps: number,
    severity: 1 | 2
  ) => {
    if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return;
    const idx = gy * cols + gx;
    const bedElev = elevArr[idx];
    if (Number.isNaN(bedElev)) return;

    const waterLevel = bedElev + localHeadM;
    if (defenseBarrierArr) {
      const crest = defenseBarrierArr[idx];
      if (!Number.isNaN(crest) && waterLevel < crest) return;
    }

    const prevWater = tributaryWaterArr[idx];
    if (Number.isNaN(prevWater) || waterLevel > prevWater + 0.05) {
      tributaryWaterArr[idx] = waterLevel;
      if (severity > tributaryStateArr[idx]) tributaryStateArr[idx] = severity;
      queueIdx.push(idx);
      queueHeadM.push(waterLevel);
      queueStepsLeft.push(maxSteps);
      queueSeverity.push(severity);
      seedCount++;
    }
  };

  for (const ww of waterways) {
    if (ww.category === 'rio' || ww.vertices.length < 2) continue;
    const q = Math.max(0, ww.dischargeM3s ?? 0);
    if (q < 0.4) continue;

    const catScale = ww.category === 'arroyo' ? 1.0 : 0.78;
    const rawHeadM = (0.28 + Math.pow(q, 0.42) * 0.17) * catScale;
    const localHeadM = Math.min(2.6, rawHeadM) * (0.28 + 0.72 * progressFactor);
    const maxSpreadM = Math.min(460, Math.max(85, 70 + q * 3.2)) * (0.35 + 0.65 * progressFactor);
    const maxSteps = Math.max(1, Math.min(10, Math.round(maxSpreadM / avgCellM)));
    const severity: 1 | 2 = q >= 55 || localHeadM >= 1.45 ? 2 : 1;

    for (let i = 0; i < ww.vertices.length - 1; i++) {
      const a = ww.vertices[i];
      const b = ww.vertices[i + 1];
      if (
        !Number.isFinite(a.lat) ||
        !Number.isFinite(a.lon) ||
        !Number.isFinite(b.lat) ||
        !Number.isFinite(b.lon)
      ) {
        continue;
      }
      if (
        Math.max(a.lon, b.lon) < west ||
        Math.min(a.lon, b.lon) > east ||
        Math.max(a.lat, b.lat) < south ||
        Math.min(a.lat, b.lat) > north
      ) {
        continue;
      }

      const dgx = Math.abs(b.lon - a.lon) / dLon;
      const dgy = Math.abs(b.lat - a.lat) / dLat;
      const steps = Math.min(60, Math.max(1, Math.ceil(Math.max(dgx, dgy) * 1.2)));

      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const lat = a.lat + (b.lat - a.lat) * t;
        const lon = a.lon + (b.lon - a.lon) * t;
        const gx = Math.floor((lon - west) / dLon);
        const gy = Math.floor((lat - south) / dLat);
        trySeedCell(gx, gy, localHeadM, maxSteps, severity);
      }
    }
  }

  let head = 0;
  // Guard max queue growth so ultra-dense urban arroyo networks stay < 25ms
  const maxQueueOps = Math.min(total * 2, 120000);
  while (head < queueIdx.length && head < maxQueueOps) {
    const idx = queueIdx[head];
    const waterLevel = queueHeadM[head];
    const stepsLeft = queueStepsLeft[head];
    const sev = queueSeverity[head];
    head++;

    if (stepsLeft <= 0) continue;
    const gx = idx % cols;
    const gy = (idx - gx) / cols;

    for (let k = 0; k < 8; k++) {
      const nx = gx + DX8[k];
      const ny = gy + DY8[k];
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      const nIdx = ny * cols + nx;

      const nElev = elevArr[nIdx];
      if (Number.isNaN(nElev) || nElev > waterLevel) continue;

      if (defenseBarrierArr) {
        const crest = defenseBarrierArr[nIdx];
        if (!Number.isNaN(crest) && waterLevel < crest) continue;
      }

      const prevWater = tributaryWaterArr[nIdx];
      if (Number.isNaN(prevWater) || waterLevel > prevWater + 0.08) {
        tributaryWaterArr[nIdx] = waterLevel;
        if (sev > tributaryStateArr[nIdx]) tributaryStateArr[nIdx] = sev;
        queueIdx.push(nIdx);
        queueHeadM.push(waterLevel);
        queueStepsLeft.push(stepsLeft - 1);
        queueSeverity.push(sev);
      }
    }
  }

  return {tributaryStateArr, tributaryWaterArr, seedCount};
}

export function runRiverAdvanceSimulation(params: {
  grid: DemSpatialGrid;
  district: ParaguayDistrict;
  baseWaterLevelM: number;
  totalRiverRiseM: number;
  progressPct: number;
  waterways: SimWaterwayInput[];
  riverSeedCoords: Array<{lat: number; lon: number}>;
  includeTributaries: boolean;
  includeDefenses: boolean;
  baseBfsCache?: HydraulicFloodBfsResult | null;
  defenseBarrierCache?: Float32Array | null;
}): RiverAdvanceSimulationResult {
  const {
    grid,
    district,
    baseWaterLevelM,
    totalRiverRiseM,
    progressPct,
    waterways,
    riverSeedCoords,
    includeTributaries,
    includeDefenses,
    baseBfsCache,
    defenseBarrierCache,
  } = params;

  const clampedPct = Math.max(0, Math.min(100, progressPct));
  const progressFactor = clampedPct / 100;
  const safeTotalRise = Number.isFinite(totalRiverRiseM)
    ? Math.max(0, Math.min(6.0, totalRiverRiseM))
    : 0;
  const appliedRiverRiseM = Number((safeTotalRise * progressFactor).toFixed(2));
  const simWaterLevelM = Number((baseWaterLevelM + appliedRiverRiseM).toFixed(2));
  const normalChannelLevelM = district.riverBaselineM + 1.0;

  const activeDefenses = COASTAL_DEFENSES.filter((d) =>
    d.districtIds.includes(district.id)
  );
  const defenseBarrierArr =
    includeDefenses && activeDefenses.length > 0
      ? defenseBarrierCache && defenseBarrierCache.length === grid.cols * grid.rows
        ? defenseBarrierCache
        : rasterizeCoastalDefensesToGrid(
            grid,
            activeDefenses,
            district.riverBaselineM
          )
      : null;

  const baseBfs =
    baseBfsCache &&
    baseBfsCache.grid === grid &&
    Math.abs(baseBfsCache.targetWaterLevelM - baseWaterLevelM) < 0.005 &&
    baseBfsCache.defenseCellsCount > 0 === Boolean(defenseBarrierArr)
      ? baseBfsCache
      : runHydraulicFloodBfs(
          grid,
          baseWaterLevelM,
          normalChannelLevelM,
          riverSeedCoords,
          {
            targetLevelAt: buildRiverSlopeTargetFn(district, baseWaterLevelM, true),
            defenseBarrierArr,
            computeHand: false,
          }
        );

  const simBfs =
    appliedRiverRiseM < 0.015
      ? baseBfs
      : runHydraulicFloodBfs(
          grid,
          simWaterLevelM,
          normalChannelLevelM,
          riverSeedCoords,
          {
            targetLevelAt: buildRiverSlopeTargetFn(district, simWaterLevelM, true),
            defenseBarrierArr,
            computeHand: false,
          }
        );

  const tribRes = computeTributaryOverflowGrid(
    grid,
    waterways,
    progressFactor,
    defenseBarrierArr,
    includeTributaries
  );

  // Tally non-overlapping exact area stats (km²)
  const {cols, rows, zoneArr, slopeArr, cellAreaKm2Arr} = grid;
  const baseState = baseBfs.stateArr;
  const simState = simBfs.stateArr;
  const tribState = tribRes.tributaryStateArr;

  let baseChannelKm2 = 0;
  let baseRiverFloodKm2 = 0;
  let riverAdvanceDeltaKm2 = 0;
  let tributaryOnlyKm2 = 0;
  let isolatedKm2 = 0;

  if (grid.validDemZoneCells > 0) {
    for (let gy = 0; gy < rows; gy++) {
      const area = cellAreaKm2Arr[gy];
      const rowOff = gy * cols;
      for (let gx = 0; gx < cols; gx++) {
        const idx = rowOff + gx;
        if (zoneArr[idx] === 0) continue;
        const bs = baseState[idx];
        const ss = simState[idx];
        const ts = tribState[idx];
        const gentle = slopeArr[idx] <= 10.0;

        if (bs === 1) {
          baseChannelKm2 += area;
        } else if (bs === 2) {
          baseRiverFloodKm2 += area;
        } else if ((ss === 1 || ss === 2) && gentle) {
          riverAdvanceDeltaKm2 += area;
        } else if (ts > 0) {
          tributaryOnlyKm2 += area;
        } else if (ss === 3 && gentle) {
          isolatedKm2 += area;
        }
      }
    }
  }

  return {
    baseBfs,
    simBfs,
    tributaryStateArr: tribRes.tributaryStateArr,
    tributaryWaterArr: tribRes.tributaryWaterArr,
    baseWaterLevelM,
    simWaterLevelM,
    appliedRiverRiseM,
    totalRiverRiseM: safeTotalRise,
    progressPct: clampedPct,
    includeTributaries,
    includeDefenses,
    defenseCount: activeDefenses.length,
    realDemReady: baseBfs.realDemReady,
    realDemPct: baseBfs.realDemPct,
    tributarySeedCount: tribRes.seedCount,
    stats: {
      baseChannelKm2: Number(baseChannelKm2.toFixed(2)),
      baseRiverFloodKm2: Number(baseRiverFloodKm2.toFixed(2)),
      riverAdvanceDeltaKm2: Number(riverAdvanceDeltaKm2.toFixed(2)),
      tributaryOnlyKm2: Number(tributaryOnlyKm2.toFixed(2)),
      isolatedKm2: Number(isolatedKm2.toFixed(2)),
      totalWaterKm2: Number(
        (
          baseChannelKm2 +
          baseRiverFloodKm2 +
          riverAdvanceDeltaKm2 +
          tributaryOnlyKm2
        ).toFixed(2)
      ),
    },
  };
}

export function sampleRiverAdvanceAtLatLon(
  sim: RiverAdvanceSimulationResult | null | undefined,
  lat: number,
  lon: number
): {
  status:
    | 'cauce-normal'
    | 'rio-base'
    | 'avance-crecida'
    | 'aporte-arroyo'
    | 'depresion-aislada'
    | 'seco';
  elevM: number;
  depthM: number;
  localTargetM: number;
} | null {
  if (!sim || !sim.realDemReady) return null;
  const baseSample = sampleHydraulicBfsAtLatLon(sim.baseBfs, lat, lon);
  const simSample = sampleHydraulicBfsAtLatLon(sim.simBfs, lat, lon);
  if (!baseSample || !simSample) return null;

  const {simBfs, tributaryStateArr, tributaryWaterArr} = sim;
  const grid = simBfs.grid;
  const gx = Math.floor((lon - grid.west) / grid.dLon);
  const gy = Math.floor((lat - grid.south) / grid.dLat);
  const idx =
    gx >= 0 && gx < grid.cols && gy >= 0 && gy < grid.rows
      ? gy * grid.cols + gx
      : -1;

  if (baseSample.state === 1) {
    return {
      status: 'cauce-normal',
      elevM: baseSample.elevM,
      depthM: simSample.depthM,
      localTargetM: simSample.localTargetM,
    };
  }
  if (baseSample.state === 2) {
    return {
      status: 'rio-base',
      elevM: baseSample.elevM,
      depthM: simSample.depthM,
      localTargetM: simSample.localTargetM,
    };
  }
  if (simSample.state === 1 || simSample.state === 2) {
    return {
      status: 'avance-crecida',
      elevM: simSample.elevM,
      depthM: simSample.depthM,
      localTargetM: simSample.localTargetM,
    };
  }
  if (idx >= 0 && tributaryStateArr[idx] > 0) {
    const tw = tributaryWaterArr[idx];
    const depth = !Number.isNaN(tw) ? Math.max(0, tw - baseSample.elevM) : 0;
    return {
      status: 'aporte-arroyo',
      elevM: baseSample.elevM,
      depthM: depth,
      localTargetM: !Number.isNaN(tw) ? tw : simSample.localTargetM,
    };
  }
  if (simSample.state === 3) {
    return {
      status: 'depresion-aislada',
      elevM: simSample.elevM,
      depthM: 0,
      localTargetM: simSample.localTargetM,
    };
  }
  return {
    status: 'seco',
    elevM: simSample.elevM,
    depthM: 0,
    localTargetM: simSample.localTargetM,
  };
}

export interface RiverAdvanceOverlayConfig {
  enabled: boolean;
  simResult: RiverAdvanceSimulationResult | null;
  showIsolatedDepressions: boolean;
  opacity: number; // 0.25 .. 1.0
}

/**
 * Custom Leaflet GridLayer rendering pixel-accurate topographic river footprint,
 * advancing flood delta, and terrain-clipped arroyo contributions directly over
 * satellite imagery with synchronous in-place repaints (zero flicker).
 */
export class RiverAdvanceOverlayLayer extends L.GridLayer {
  private cfg: RiverAdvanceOverlayConfig;
  private disposed = false;
  private renderVersion = 0;

  constructor(cfg: RiverAdvanceOverlayConfig, options?: L.GridLayerOptions) {
    super(options);
    this.cfg = cfg;
  }

  onRemove(map: L.Map): this {
    this.disposed = true;
    return super.onRemove(map);
  }

  onAdd(map: L.Map): this {
    this.disposed = false;
    return super.onAdd(map);
  }

  updateConfig(nextCfg: RiverAdvanceOverlayConfig): void {
    const prev = this.cfg;
    if (
      prev.enabled === nextCfg.enabled &&
      prev.simResult === nextCfg.simResult &&
      prev.showIsolatedDepressions === nextCfg.showIsolatedDepressions &&
      Math.abs(prev.opacity - nextCfg.opacity) < 0.01
    ) {
      return;
    }
    this.cfg = nextCfg;
    this.renderVersion += 1;

    // Fast in-place repaint for already mounted tiles whose DEM pixels are cached
    const tiles = (
      this as unknown as {
        _tiles?: Record<string, {el: HTMLElement; coords: L.Coords}>;
      }
    )._tiles;
    if (!tiles) {
      this.redraw();
      return;
    }

    let missingAny = false;
    for (const tileEntry of Object.values(tiles)) {
      const canvas = tileEntry.el;
      if (!(canvas instanceof HTMLCanvasElement)) continue;
      const coords = tileEntry.coords;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      if (!nextCfg.enabled || !nextCfg.simResult?.realDemReady) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        continue;
      }

      const cachedPixels = getCachedTerrariumTile(coords.z, coords.x, coords.y);
      if (cachedPixels) {
        this.paintTileFromPixels(canvas, ctx, coords, cachedPixels, nextCfg);
      } else {
        missingAny = true;
      }
    }

    if (missingAny) {
      this.redraw();
    }
  }

  private paintTileFromPixels(
    tile: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    coords: L.Coords,
    pixels: Uint8ClampedArray,
    cfg: RiverAdvanceOverlayConfig
  ): void {
    const w = tile.width;
    const h = tile.height;
    const sim = cfg.simResult;
    if (!cfg.enabled || !sim || !sim.realDemReady || w <= 0 || h <= 0) {
      ctx.clearRect(0, 0, w, h);
      return;
    }

    const {baseBfs, simBfs, tributaryStateArr, tributaryWaterArr} = sim;
    const grid = simBfs.grid;
    const cols = grid.cols;
    const rows = grid.rows;
    const west = grid.west;
    const south = grid.south;
    const dLon = grid.dLon;
    const dLat = grid.dLat;
    const gridElevArr = grid.elevArr;
    const baseStateArr = baseBfs.stateArr;
    const simStateArr = simBfs.stateArr;

    const n = Math.pow(2, coords.z);
    const hasCustomDem = Boolean(getCustomDemOverride());
    const alphaScale = Math.max(0.25, Math.min(1, cfg.opacity));

    // Quick bbox rejection so tiles completely outside the district clear instantly
    const tileWest = (coords.x / n) * 360 - 180;
    const tileEast = ((coords.x + 1) / n) * 360 - 180;
    const tileNorth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * coords.y) / n))) * 180) / Math.PI;
    const tileSouth =
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (coords.y + 1)) / n))) * 180) /
      Math.PI;
    if (
      tileEast < west ||
      tileWest > grid.east ||
      tileNorth < south ||
      tileSouth > grid.north
    ) {
      ctx.clearRect(0, 0, w, h);
      return;
    }

    // Precompute x-column grid mapping once per tile
    const gxRow = new Int16Array(w);
    for (let px = 0; px < w; px++) {
      const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
      const gx = Math.floor((pLon - west) / dLon);
      gxRow[px] = gx >= 0 && gx < cols ? gx : -1;
    }

    // Class code per pixel:
    // 0 = dry, 1 = normal channel, 2 = base river flood,
    // 3 = advancing river rise delta, 4 = moderate arroyo overflow,
    // 5 = heavy arroyo overflow, 6 = isolated depression
    const clsMask = new Uint8Array(w * h);

    const hasNeighborConnected = (
      stateArr: Uint8Array,
      gx: number,
      gy: number
    ): boolean => {
      const s0 = stateArr[gy * cols + gx];
      if (s0 === 1 || s0 === 2) return true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= rows) continue;
        const rOff = ny * cols;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= cols) continue;
          const ns = stateArr[rOff + nx];
          if (ns === 1 || ns === 2) return true;
        }
      }
      return false;
    };

    for (let py = 0; py < h; py++) {
      const yNorm = (coords.y + (py + 0.5) / h) / n;
      const pLat =
        (Math.atan(Math.sinh(Math.PI * (1 - 2 * yNorm))) * 180) / Math.PI;
      const gy = Math.floor((pLat - south) / dLat);
      if (gy < 0 || gy >= rows) continue;
      const rowOff = gy * cols;
      const pyOff = py * w;

      for (let px = 0; px < w; px++) {
        const gx = gxRow[px];
        if (gx < 0) continue;
        const gIdx = rowOff + gx;
        if (Number.isNaN(gridElevArr[gIdx])) continue;

        let elev: number;
        if (hasCustomDem) {
          const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
          const custom = sampleCustomDemElevation(pLat, pLon);
          elev = custom ? custom.elevM : readElevFromPixels(pixels, px, py);
        } else {
          elev = readElevFromPixels(pixels, px, py);
        }
        if (Number.isNaN(elev)) continue;

        const baseTarget = baseBfs.targetLevelArr
          ? baseBfs.targetLevelArr[gIdx]
          : baseBfs.targetWaterLevelM;
        const simTarget = simBfs.targetLevelArr
          ? simBfs.targetLevelArr[gIdx]
          : simBfs.targetWaterLevelM;
        const baseChannel =
          baseBfs.normalChannelLevelM + (baseTarget - baseBfs.targetWaterLevelM);

        // 1. Base river footprint (matches Mapa y Riesgo)
        if (elev <= baseTarget && hasNeighborConnected(baseStateArr, gx, gy)) {
          clsMask[pyOff + px] = elev <= baseChannel ? 1 : 2;
          continue;
        }

        // 2. Advancing river surge footprint (base -> sim with arroyo Q_trib)
        if (
          sim.appliedRiverRiseM >= 0.015 &&
          elev <= simTarget &&
          hasNeighborConnected(simStateArr, gx, gy)
        ) {
          clsMask[pyOff + px] = 3;
          continue;
        }

        // 3. Terrain-clipped arroyo / riachuelo overflow
        if (sim.includeTributaries) {
          const ts = tributaryStateArr[gIdx];
          if (ts > 0) {
            const tw = tributaryWaterArr[gIdx];
            if (!Number.isNaN(tw) && elev <= tw) {
              clsMask[pyOff + px] = ts === 2 ? 5 : 4;
              continue;
            }
          }
        }

        // 4. Optional isolated low depression behind dikes/ridges
        if (
          cfg.showIsolatedDepressions &&
          elev <= simTarget &&
          simStateArr[gIdx] === 3
        ) {
          clsMask[pyOff + px] = 6;
        }
      }
    }

    const out = ctx.createImageData(w, h);
    const outData = out.data;

    for (let py = 0; py < h; py++) {
      const pyOff = py * w;
      for (let px = 0; px < w; px++) {
        const idx = pyOff + px;
        const c = clsMask[idx];
        if (c === 0) continue;

        const isEdge =
          px === 0 ||
          px === w - 1 ||
          py === 0 ||
          py === h - 1 ||
          clsMask[idx - 1] !== c ||
          clsMask[idx + 1] !== c ||
          clsMask[idx - w] !== c ||
          clsMask[idx + w] !== c;

        const pOut = idx * 4;
        if (c === 1) {
          // Permanent / normal river channel (#2F4858)
          outData[pOut] = 47;
          outData[pOut + 1] = 72;
          outData[pOut + 2] = 88;
          outData[pOut + 3] = Math.round(196 * alphaScale);
        } else if (c === 2) {
          // Current connected river footprint (#33658A with #55DDE0 rim)
          if (isEdge) {
            outData[pOut] = 85;
            outData[pOut + 1] = 221;
            outData[pOut + 2] = 224;
            outData[pOut + 3] = Math.round(235 * alphaScale);
          } else {
            outData[pOut] = 51;
            outData[pOut + 1] = 101;
            outData[pOut + 2] = 138;
            outData[pOut + 3] = Math.round(202 * alphaScale);
          }
        } else if (c === 3) {
          // River rise + arroyo surge delta (#F26419 with deep burnt-orange rim)
          if (isEdge) {
            outData[pOut] = 186;
            outData[pOut + 1] = 68;
            outData[pOut + 2] = 14;
            outData[pOut + 3] = Math.round(246 * alphaScale);
          } else {
            outData[pOut] = 242;
            outData[pOut + 1] = 100;
            outData[pOut + 2] = 25;
            outData[pOut + 3] = Math.round(208 * alphaScale);
          }
        } else if (c === 4) {
          // Moderate terrain-clipped arroyo overflow (#55DDE0)
          if (isEdge) {
            outData[pOut] = 175;
            outData[pOut + 1] = 244;
            outData[pOut + 2] = 245;
            outData[pOut + 3] = Math.round(232 * alphaScale);
          } else {
            outData[pOut] = 85;
            outData[pOut + 1] = 221;
            outData[pOut + 2] = 224;
            outData[pOut + 3] = Math.round(188 * alphaScale);
          }
        } else if (c === 5) {
          // Heavy arroyo overflow (#F6AE2D with #F26419 rim)
          if (isEdge) {
            outData[pOut] = 242;
            outData[pOut + 1] = 100;
            outData[pOut + 2] = 25;
            outData[pOut + 3] = Math.round(242 * alphaScale);
          } else {
            outData[pOut] = 246;
            outData[pOut + 1] = 174;
            outData[pOut + 2] = 45;
            outData[pOut + 3] = Math.round(202 * alphaScale);
          }
        } else if (c === 6) {
          // Isolated low-lying depression behind terrain/dikes (#F6AE2D translucent)
          outData[pOut] = 246;
          outData[pOut + 1] = 174;
          outData[pOut + 2] = 45;
          outData[pOut + 3] = Math.round(120 * alphaScale);
        }
      }
    }

    ctx.putImageData(out, 0, 0);
  }

  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;

    const cfgSnapshot = this.cfg;
    const sim = cfgSnapshot.simResult;
    if (
      !cfgSnapshot.enabled ||
      !sim?.realDemReady ||
      coords.z < 5 ||
      coords.z > 15
    ) {
      queueMicrotask(() => done(undefined, tile));
      return tile;
    }

    const ctx = tile.getContext('2d');
    if (!ctx) {
      queueMicrotask(() => done(undefined, tile));
      return tile;
    }

    // Synchronous path when DEM tile is already cached — eliminates flashing completely
    const cached = getCachedTerrariumTile(coords.z, coords.x, coords.y);
    if (cached) {
      this.paintTileFromPixels(tile, ctx, coords, cached, cfgSnapshot);
      queueMicrotask(() => done(undefined, tile));
      return tile;
    }

    const versionAtStart = this.renderVersion;
    fetchTerrariumTilePixels(coords.z, coords.x, coords.y)
      .then((pixels) => {
        if (this.disposed || !pixels) {
          done(undefined, tile);
          return;
        }
        // Always paint using latest config if it changed while fetching
        const latestCfg =
          this.renderVersion !== versionAtStart ? this.cfg : cfgSnapshot;
        if (latestCfg.enabled && latestCfg.simResult?.realDemReady) {
          this.paintTileFromPixels(tile, ctx, coords, pixels, latestCfg);
        }
        done(undefined, tile);
      })
      .catch(() => {
        done(undefined, tile);
      });

    return tile;
  }
}
