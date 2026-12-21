import bbox from '@turf/bbox';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {Feature, MultiPolygon, Polygon} from 'geojson';
import {
  computeFloodRiskIndex,
  sampleDistrictElevation,
  sampleDistrictSlopeDeg,
} from '../data/asuncionTopography';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {apiUrl} from './apiBase';
import type {IneDistrictCensusStats} from './ineCensusClient';
import {
  prefetchTerrariumBounds,
  sampleCachedTerrariumElevation,
} from './terrariumElevation';

export interface BuildingFootprintItem {
  id: string;
  centerLat: number;
  centerLon: number;
  areaM2: number;
  unitsEstimated: number;
  vertices: Array<{lat: number; lon: number}>;
}

export interface BarrioGeoFeature
  extends Feature<
    Polygon | MultiPolygon,
    {
      claveBar?: string;
      claveDist?: string;
      dpto?: string;
      distrito?: string;
      barrio?: string;
      area?: string;
    }
  > {}

export interface BarrioExposureRow {
  name: string;
  claveBar: string;
  totalBuildings: number;
  totalUnits: number;
  atRiskBuildings: number;
  atRiskUnits: number;
  estimatedPopAtRisk: number;
}

export interface DistrictBarrioExposureSummary {
  totalBuildings: number;
  totalUnits: number;
  atRiskBuildings: number;
  atRiskUnits: number;
  estimatedPopAtRisk: number;
  barriosAnalyzed: number;
  barrios: BarrioExposureRow[];
}

const MAX_TILE_SPAN_DEG = 0.055;
const MAX_TILES_PER_BARRIO = 6;

export async function fetchBuildingsInPolygon(
  poly: BarrioGeoFeature,
  options?: {
    limitPerTile?: number;
    signal?: AbortSignal;
    onSource?: (source: string) => void;
  }
): Promise<{
  buildings: BuildingFootprintItem[];
  bbox: [number, number, number, number];
}> {
  const [rawWest, rawSouth, rawEast, rawNorth] = bbox(poly);
  const west = Math.max(-63.49, rawWest);
  const south = Math.max(-28.49, rawSouth);
  const east = Math.min(-53.51, rawEast);
  const north = Math.min(-18.51, rawNorth);

  if (west >= east || south >= north) {
    return {buildings: [], bbox: [west, south, east, north]};
  }

  const spanLon = east - west;
  const spanLat = north - south;
  const cols = Math.max(1, Math.ceil(spanLon / MAX_TILE_SPAN_DEG));
  const rows = Math.max(1, Math.ceil(spanLat / MAX_TILE_SPAN_DEG));
  const stepLon = spanLon / cols;
  const stepLat = spanLat / rows;

  const tiles: Array<{s: number; w: number; n: number; e: number}> = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      tiles.push({
        w: Number((west + c * stepLon).toFixed(4)),
        s: Number((south + r * stepLat).toFixed(4)),
        e: Number((west + (c + 1) * stepLon).toFixed(4)),
        n: Number((south + (r + 1) * stepLat).toFixed(4)),
      });
      if (tiles.length >= MAX_TILES_PER_BARRIO) break;
    }
    if (tiles.length >= MAX_TILES_PER_BARRIO) break;
  }

  const limit = options?.limitPerTile ?? 3000;
  const dedup = new Map<string, BuildingFootprintItem>();

  await Promise.all(
    tiles.map(async (t) => {
      const resp = await fetch(
        apiUrl(
          `/api/geo/buildings?south=${t.s}&west=${t.w}&north=${t.n}&east=${t.e}&limit=${limit}`
        ),
        {signal: options?.signal}
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        source?: string;
        buildings?: BuildingFootprintItem[];
      };
      if (data.source && options?.onSource) {
        options.onSource(data.source);
      }
      for (const b of data.buildings ?? []) {
        if (dedup.has(b.id)) continue;
        try {
          if (booleanPointInPolygon([b.centerLon, b.centerLat], poly)) {
            dedup.set(b.id, b);
          }
        } catch {
          // skip invalid geometry check
        }
      }
    })
  );

  return {
    buildings: Array.from(dedup.values()),
    bbox: [west, south, east, north],
  };
}

export async function scanDistrictBarrioExposure(params: {
  district: ParaguayDistrict;
  riverBaselineM: number;
  ineStats?: IneDistrictCensusStats | null;
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}): Promise<DistrictBarrioExposureSummary> {
  const {district, riverBaselineM, ineStats, onProgress, signal} = params;
  const calibratedFactor = ineStats?.personsPerTotalDwelling ?? 3.8;

  const barriosResp = await fetch(
    apiUrl(
      `/api/geo/barrios?district=${encodeURIComponent(district.name)}&dpto=${encodeURIComponent(district.department)}`
    ),
    {signal}
  );
  if (!barriosResp.ok) {
    throw new Error(`No se pudieron cargar los barrios (${barriosResp.status})`);
  }
  const barriosPayload = (await barriosResp.json()) as {
    features?: BarrioGeoFeature[];
  };
  const features = Array.isArray(barriosPayload.features)
    ? barriosPayload.features
    : [];

  if (features.length === 0) {
    return {
      totalBuildings: 0,
      totalUnits: 0,
      atRiskBuildings: 0,
      atRiskUnits: 0,
      estimatedPopAtRisk: 0,
      barriosAnalyzed: 0,
      barrios: [],
    };
  }

  const rows: BarrioExposureRow[] = [];
  let cursor = 0;
  let completed = 0;
  const workers = Math.min(4, features.length);

  onProgress?.(0, features.length);

  await Promise.all(
    Array.from({length: workers}, async () => {
      while (cursor < features.length) {
        if (signal?.aborted) return;
        const idx = cursor++;
        const feat = features[idx];
        const props = feat.properties ?? {};
        const name = (props.barrio ?? '').trim() || `Barrio ${idx + 1}`;
        const claveBar = (props.claveBar ?? '').trim();

        try {
          const {buildings, bbox: bBox} = await fetchBuildingsInPolygon(feat, {
            limitPerTile: 2500,
            signal,
          });

          if (buildings.length > 0) {
            await prefetchTerrariumBounds(
              bBox[1],
              bBox[3],
              bBox[0],
              bBox[2],
              12
            );
          }

          let totalUnits = 0;
          let atRiskBuildings = 0;
          let atRiskUnits = 0;

          for (const b of buildings) {
            totalUnits += b.unitsEstimated;
            const real = sampleCachedTerrariumElevation(
              b.centerLat,
              b.centerLon
            );
            const elev = real
              ? real.elevM
              : sampleDistrictElevation(b.centerLat, b.centerLon, district);
            const slope = real
              ? real.slopeDeg
              : sampleDistrictSlopeDeg(b.centerLat, b.centerLon, district);
            const risk = computeFloodRiskIndex(elev, slope, riverBaselineM, {
              districtDatumM: district.riverBaselineM,
            });
            if (risk.level === 'Crítico' || risk.level === 'Alto') {
              atRiskBuildings++;
              atRiskUnits += b.unitsEstimated;
            }
          }

          rows.push({
            name,
            claveBar,
            totalBuildings: buildings.length,
            totalUnits,
            atRiskBuildings,
            atRiskUnits,
            estimatedPopAtRisk: Math.round(atRiskUnits * calibratedFactor),
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          rows.push({
            name,
            claveBar,
            totalBuildings: 0,
            totalUnits: 0,
            atRiskBuildings: 0,
            atRiskUnits: 0,
            estimatedPopAtRisk: 0,
          });
        } finally {
          completed++;
          onProgress?.(completed, features.length);
        }
      }
    })
  );

  rows.sort(
    (a, b) =>
      b.atRiskBuildings - a.atRiskBuildings ||
      b.totalBuildings - a.totalBuildings ||
      a.name.localeCompare(b.name, 'es')
  );

  let totalBuildings = 0;
  let totalUnits = 0;
  let atRiskBuildings = 0;
  let atRiskUnits = 0;
  for (const r of rows) {
    totalBuildings += r.totalBuildings;
    totalUnits += r.totalUnits;
    atRiskBuildings += r.atRiskBuildings;
    atRiskUnits += r.atRiskUnits;
  }

  return {
    totalBuildings,
    totalUnits,
    atRiskBuildings,
    atRiskUnits,
    estimatedPopAtRisk: Math.round(atRiskUnits * calibratedFactor),
    barriosAnalyzed: rows.length,
    barrios: rows,
  };
}
