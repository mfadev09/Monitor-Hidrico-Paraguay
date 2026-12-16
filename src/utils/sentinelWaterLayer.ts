import L from 'leaflet';
import {apiUrl} from './apiBase';

export interface S2SceneItem {
  id: string;
  mgrsTile: string;
  datetime: string;
  cloud: number;
  bbox: [number, number, number, number]; // [west, south, east, north]
}

export interface S1SceneItem {
  id: string;
  orbitKey: string;
  orbitState: string;
  platform: string;
  datetime: string;
  bbox: [number, number, number, number]; // [west, south, east, north]
}

export interface S2WaterScenesResponse {
  source: string;
  baselineWindowLabel?: string;
  baselineDate?: string | null;
  baselineCloudPct?: number | null;
  baselineItems?: S2SceneItem[];
  novemberDate: string | null;
  novemberCloudPct: number | null;
  novemberItems: S2SceneItem[];
  currentDate: string | null;
  currentCloudPct: number | null;
  currentItems: S2SceneItem[];
  s1BaselineDate?: string | null;
  s1BaselineItems?: S1SceneItem[];
  s1CurrentDate?: string | null;
  s1CurrentItems?: S1SceneItem[];
}

export type SatelliteSensorMode = 's2-mndwi' | 's1-sar' | 'fusion';
export type SatelliteWaterViewMode = 'both' | 'november' | 'current';

export interface SatelliteWaterMetrics {
  baseValidPct: number | null;
  curValidPct: number | null;
  comparablePct: number | null;
  lowCoverageWarning: boolean;
  baseWaterKm2: number | null;
  curWaterKm2: number | null;
  newExpansionKm2: number | null;
  deltaAreaKm2: number | null;
  deltaAreaPct: number | null;
  tilesSampled: number;
}

export interface SentinelWaterConfig {
  enabled: boolean;
  viewMode: SatelliteWaterViewMode;
  sensorMode: SatelliteSensorMode;
  mndwiThreshold: number;
  sarDbThreshold: number;
  novItems: S2SceneItem[];
  curItems: S2SceneItem[];
  s1BaseItems: S1SceneItem[];
  s1CurItems: S1SceneItem[];
}

function tileCenterLonLat(z: number, x: number, y: number): {lat: number; lon: number} {
  const n = Math.pow(2, z);
  const lon = ((x + 0.5) / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n)));
  const lat = (latRad * 180) / Math.PI;
  return {lat, lon};
}

function pickSceneForTile<T extends {bbox: [number, number, number, number]}>(
  items: T[],
  z: number,
  x: number,
  y: number
): T | null {
  if (!items || items.length === 0) return null;
  const {lat, lon} = tileCenterLonLat(z, x, y);
  const containing = items.filter((item) => {
    const [w, s, e, n] = item.bbox;
    return lon >= w && lon <= e && lat >= s && lat <= n;
  });
  if (containing.length > 0) {
    return containing[0];
  }
  let best = items[0];
  let bestDist = Infinity;
  for (const item of items) {
    const [w, s, e, n] = item.bbox;
    const cx = (w + e) / 2;
    const cy = (s + n) / 2;
    const d = Math.hypot(lon - cx, lat - cy);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

const satPixelsCache = new Map<string, Promise<Uint8ClampedArray | null>>();

function fetchTilePixels(
  cacheKey: string,
  url: string
): Promise<Uint8ClampedArray | null> {
  const cached = satPixelsCache.get(cacheKey);
  if (cached) return cached;

  const promise = new Promise<Uint8ClampedArray | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 256;
        const ctx = c.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, 256, 256);
        resolve(ctx.getImageData(0, 0, 256, 256).data);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });

  if (satPixelsCache.size > 480) {
    const first = satPixelsCache.keys().next().value;
    if (first) satPixelsCache.delete(first);
  }
  satPixelsCache.set(cacheKey, promise);
  return promise;
}

function fetchSclTilePixels(z: number, x: number, y: number, itemId: string) {
  return fetchTilePixels(
    `scl:${itemId}:${z}/${x}/${y}`,
    apiUrl(`/api/geo/s2-scl/${z}/${x}/${y}.png?item=${encodeURIComponent(itemId)}`)
  );
}

function fetchMndwiTilePixels(z: number, x: number, y: number, itemId: string) {
  return fetchTilePixels(
    `mndwi:${itemId}:${z}/${x}/${y}`,
    apiUrl(`/api/geo/s2-mndwi/${z}/${x}/${y}.png?item=${encodeURIComponent(itemId)}`)
  );
}

function fetchS1VvTilePixels(z: number, x: number, y: number, itemId: string) {
  return fetchTilePixels(
    `s1vv:${itemId}:${z}/${x}/${y}`,
    apiUrl(`/api/geo/s1-vv/${z}/${x}/${y}.png?item=${encodeURIComponent(itemId)}`)
  );
}

/**
 * ESA Sen2Cor SCL QA filter:
 * Discard classes 0 (No Data), 1 (Saturated/Defective), 3 (Cloud Shadows),
 * 8 (Cloud Medium Prob), 9 (Cloud High Prob), 10 (Thin Cirrus), 11 (Snow/Ice).
 * Keep classes 2 (Dark Area Pixels), 4 (Vegetation), 5 (Not Vegetated), 6 (Water), 7 (Unclassified).
 */
function isSclQaValid(sclClass: number): boolean {
  return sclClass === 2 || (sclClass >= 4 && sclClass <= 7);
}

interface TileStatRecord {
  generation: number;
  totalPx: number;
  baseValidPx: number;
  curValidPx: number;
  comparablePx: number;
  baseWaterKm2: number;
  curWaterKm2: number;
  newExpansionKm2: number;
}

export class SentinelWaterOverlayLayer extends L.GridLayer {
  private cfg: SentinelWaterConfig;
  private onMetricsChange?: (metrics: SatelliteWaterMetrics) => void;
  private generation = 0;
  private tileStats = new Map<string, TileStatRecord>();

  constructor(
    cfg: SentinelWaterConfig,
    options?: L.GridLayerOptions,
    onMetricsChange?: (metrics: SatelliteWaterMetrics) => void
  ) {
    super({
      tileSize: 256,
      maxNativeZoom: 13,
      maxZoom: 18,
      minZoom: 6,
      ...options,
    });
    this.cfg = cfg;
    this.onMetricsChange = onMetricsChange;

    this.on('tileunload', (ev: L.TileEvent) => {
      const key = `${ev.coords.z}/${ev.coords.x}/${ev.coords.y}`;
      if (this.tileStats.delete(key)) {
        this.emitMetrics();
      }
    });
  }

  public updateConfig(next: SentinelWaterConfig): void {
    const sameEnabled = this.cfg.enabled === next.enabled;
    const sameView = this.cfg.viewMode === next.viewMode;
    const sameSensor = this.cfg.sensorMode === next.sensorMode;
    const sameMndwi = Math.abs(this.cfg.mndwiThreshold - next.mndwiThreshold) < 1e-6;
    const sameSar = Math.abs(this.cfg.sarDbThreshold - next.sarDbThreshold) < 1e-6;
    const sameNov =
      this.cfg.novItems.map((i) => i.id).join(',') ===
      next.novItems.map((i) => i.id).join(',');
    const sameCur =
      this.cfg.curItems.map((i) => i.id).join(',') ===
      next.curItems.map((i) => i.id).join(',');
    const sameS1Base =
      this.cfg.s1BaseItems.map((i) => i.id).join(',') ===
      next.s1BaseItems.map((i) => i.id).join(',');
    const sameS1Cur =
      this.cfg.s1CurItems.map((i) => i.id).join(',') ===
      next.s1CurItems.map((i) => i.id).join(',');

    this.cfg = next;
    if (
      !sameEnabled ||
      !sameView ||
      !sameSensor ||
      !sameMndwi ||
      !sameSar ||
      !sameNov ||
      !sameCur ||
      !sameS1Base ||
      !sameS1Cur
    ) {
      this.generation += 1;
      this.tileStats.clear();
      this.emitMetrics();
      this.redraw();
    }
  }

  private emitMetrics(): void {
    if (!this.onMetricsChange) return;

    if (!this.cfg.enabled || this.tileStats.size === 0) {
      this.onMetricsChange({
        baseValidPct: null,
        curValidPct: null,
        comparablePct: null,
        lowCoverageWarning: false,
        baseWaterKm2: null,
        curWaterKm2: null,
        newExpansionKm2: null,
        deltaAreaKm2: null,
        deltaAreaPct: null,
        tilesSampled: 0,
      });
      return;
    }

    let totalPx = 0;
    let baseValidPx = 0;
    let curValidPx = 0;
    let comparablePx = 0;
    let baseWaterKm2 = 0;
    let curWaterKm2 = 0;
    let newExpansionKm2 = 0;

    for (const rec of this.tileStats.values()) {
      if (rec.generation !== this.generation) continue;
      totalPx += rec.totalPx;
      baseValidPx += rec.baseValidPx;
      curValidPx += rec.curValidPx;
      comparablePx += rec.comparablePx;
      baseWaterKm2 += rec.baseWaterKm2;
      curWaterKm2 += rec.curWaterKm2;
      newExpansionKm2 += rec.newExpansionKm2;
    }

    if (totalPx === 0) {
      this.onMetricsChange({
        baseValidPct: null,
        curValidPct: null,
        comparablePct: null,
        lowCoverageWarning: false,
        baseWaterKm2: null,
        curWaterKm2: null,
        newExpansionKm2: null,
        deltaAreaKm2: null,
        deltaAreaPct: null,
        tilesSampled: 0,
      });
      return;
    }

    const baseValidPct = Number(((baseValidPx / totalPx) * 100).toFixed(1));
    const curValidPct = Number(((curValidPx / totalPx) * 100).toFixed(1));
    const comparablePct = Number(((comparablePx / totalPx) * 100).toFixed(1));
    const lowCoverageWarning =
      baseValidPct < 85 || curValidPct < 85 || comparablePct < 85;

    const baseKm2 = Number(baseWaterKm2.toFixed(2));
    const curKm2 = Number(curWaterKm2.toFixed(2));
    const expKm2 = Number(newExpansionKm2.toFixed(2));
    const deltaKm2 = Number((curKm2 - baseKm2).toFixed(2));
    const deltaPct =
      baseKm2 > 0.01 ? Number(((deltaKm2 / baseKm2) * 100).toFixed(1)) : null;

    this.onMetricsChange({
      baseValidPct,
      curValidPct,
      comparablePct,
      lowCoverageWarning,
      baseWaterKm2: baseKm2,
      curWaterKm2: curKm2,
      newExpansionKm2: expKm2,
      deltaAreaKm2: deltaKm2,
      deltaAreaPct: deltaPct,
      tilesSampled: this.tileStats.size,
    });
  }

  public createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;

    const cfgSnap = this.cfg;
    const genSnap = this.generation;
    const tileKey = `${coords.z}/${coords.x}/${coords.y}`;

    if (!cfgSnap.enabled) {
      setTimeout(() => done(undefined, tile), 0);
      return tile;
    }

    const s2BaseScene = pickSceneForTile(
      cfgSnap.novItems,
      coords.z,
      coords.x,
      coords.y
    );
    const s2CurScene = pickSceneForTile(
      cfgSnap.curItems,
      coords.z,
      coords.x,
      coords.y
    );
    const s1BaseScene = pickSceneForTile(
      cfgSnap.s1BaseItems,
      coords.z,
      coords.x,
      coords.y
    );
    const s1CurScene = pickSceneForTile(
      cfgSnap.s1CurItems,
      coords.z,
      coords.x,
      coords.y
    );

    const usesS2 =
      cfgSnap.sensorMode === 's2-mndwi' || cfgSnap.sensorMode === 'fusion';
    const usesS1 =
      cfgSnap.sensorMode === 's1-sar' || cfgSnap.sensorMode === 'fusion';

    const hasAnySource =
      (usesS2 && (s2BaseScene || s2CurScene)) ||
      (usesS1 && (s1BaseScene || s1CurScene));

    if (!hasAnySource) {
      setTimeout(() => done(undefined, tile), 0);
      return tile;
    }

    Promise.all([
      usesS2 && s2BaseScene
        ? fetchSclTilePixels(coords.z, coords.x, coords.y, s2BaseScene.id)
        : Promise.resolve(null),
      usesS2 && s2BaseScene
        ? fetchMndwiTilePixels(coords.z, coords.x, coords.y, s2BaseScene.id)
        : Promise.resolve(null),
      usesS2 && s2CurScene
        ? fetchSclTilePixels(coords.z, coords.x, coords.y, s2CurScene.id)
        : Promise.resolve(null),
      usesS2 && s2CurScene
        ? fetchMndwiTilePixels(coords.z, coords.x, coords.y, s2CurScene.id)
        : Promise.resolve(null),
      usesS1 && s1BaseScene
        ? fetchS1VvTilePixels(coords.z, coords.x, coords.y, s1BaseScene.id)
        : Promise.resolve(null),
      usesS1 && s1CurScene
        ? fetchS1VvTilePixels(coords.z, coords.x, coords.y, s1CurScene.id)
        : Promise.resolve(null),
    ])
      .then(
        ([
          s2BaseScl,
          s2BaseMndwi,
          s2CurScl,
          s2CurMndwi,
          s1BaseVv,
          s1CurVv,
        ]) => {
          const ctx = tile.getContext('2d');
          if (!ctx) {
            done(undefined, tile);
            return;
          }

          const w = tile.width;
          const h = tile.height;
          const totalPx = w * h;
          const out = ctx.createImageData(w, h);
          const outData = out.data;

          // Mercator pixel area integration (km² per pixel at tile latitude)
          const n = Math.pow(2, coords.z);
          const latRad = Math.atan(
            Math.sinh(Math.PI * (1 - (2 * (coords.y + 0.5)) / n))
          );
          const metersPerPixel =
            (156543.03392 * Math.cos(latRad)) / Math.pow(2, coords.z);
          const pixelAreaKm2 = (metersPerPixel * metersPerPixel) / 1e6;

          const mndwiThresh = cfgSnap.mndwiThreshold;
          const sarThresh = cfgSnap.sarDbThreshold;

          let baseValidPx = 0;
          let curValidPx = 0;
          let comparablePx = 0;
          let baseWaterPx = 0;
          let curWaterPx = 0;
          let newExpansionPx = 0;

          for (let i = 0; i < totalPx; i++) {
            const p = i * 4;

            // 1. Evaluate Optical S2 (SCL QA mask + MNDWI threshold)
            let s2BaseValid = false;
            let s2BaseWater = false;
            if (usesS2 && s2BaseScl !== null && s2BaseScl[p + 3] > 128) {
              const scl = s2BaseScl[p];
              if (isSclQaValid(scl)) {
                s2BaseValid = true;
                if (s2BaseMndwi !== null && s2BaseMndwi[p + 3] > 128) {
                  const mndwi = (s2BaseMndwi[p] / 255) * 2 - 1;
                  s2BaseWater = mndwi >= mndwiThresh;
                } else {
                  s2BaseWater = scl === 6;
                }
              }
            }

            let s2CurValid = false;
            let s2CurWater = false;
            if (usesS2 && s2CurScl !== null && s2CurScl[p + 3] > 128) {
              const scl = s2CurScl[p];
              if (isSclQaValid(scl)) {
                s2CurValid = true;
                if (s2CurMndwi !== null && s2CurMndwi[p + 3] > 128) {
                  const mndwi = (s2CurMndwi[p] / 255) * 2 - 1;
                  s2CurWater = mndwi >= mndwiThresh;
                } else {
                  s2CurWater = scl === 6;
                }
              }
            }

            // 2. Evaluate Sentinel-1 RTC SAR VV (0..0.08 linear -> dB)
            let s1BaseValid = false;
            let s1BaseWater = false;
            if (usesS1 && s1BaseVv !== null && s1BaseVv[p + 3] > 128) {
              s1BaseValid = true;
              const vvLin = Math.max(0.0001, (s1BaseVv[p] / 255) * 0.08);
              const vvDb = 10 * Math.log10(vvLin);
              s1BaseWater = vvDb <= sarThresh;
            }

            let s1CurValid = false;
            let s1CurWater = false;
            if (usesS1 && s1CurVv !== null && s1CurVv[p + 3] > 128) {
              s1CurValid = true;
              const vvLin = Math.max(0.0001, (s1CurVv[p] / 255) * 0.08);
              const vvDb = 10 * Math.log10(vvLin);
              s1CurWater = vvDb <= sarThresh;
            }

            // 3. Combine per selected sensorMode
            let baseValid = false;
            let baseWater = false;
            let curValid = false;
            let curWater = false;

            if (cfgSnap.sensorMode === 's2-mndwi') {
              baseValid = s2BaseValid;
              baseWater = s2BaseWater;
              curValid = s2CurValid;
              curWater = s2CurWater;
            } else if (cfgSnap.sensorMode === 's1-sar') {
              baseValid = s1BaseValid;
              baseWater = s1BaseWater;
              curValid = s1CurValid;
              curWater = s1CurWater;
            } else {
              // Fusión S1+S2: optical QA-valid MNDWI prioritized, S1 radar gap-fills clouds/shadow
              baseValid = s2BaseValid || s1BaseValid;
              baseWater = s2BaseValid
                ? s2BaseWater
                : s1BaseValid
                  ? s1BaseWater
                  : false;
              curValid = s2CurValid || s1CurValid;
              curWater = s2CurValid
                ? s2CurWater
                : s1CurValid
                  ? s1CurWater
                  : false;
            }

            if (baseValid) baseValidPx++;
            if (curValid) curValidPx++;
            if (baseValid && curValid) comparablePx++;
            if (baseValid && baseWater) baseWaterPx++;
            if (curValid && curWater) curWaterPx++;
            if (baseValid && curValid && !baseWater && curWater) {
              newExpansionPx++;
            }

            if (!baseWater && !curWater) continue;

            if (cfgSnap.viewMode === 'november') {
              if (baseWater) {
                outData[p] = 29;
                outData[p + 1] = 78;
                outData[p + 2] = 216;
                outData[p + 3] = 195;
              }
            } else if (cfgSnap.viewMode === 'current') {
              if (curWater) {
                outData[p] = 103;
                outData[p + 1] = 232;
                outData[p + 2] = 249;
                outData[p + 3] = 220;
              }
            } else {
              if (!baseWater && curWater) {
                outData[p] = 103;
                outData[p + 1] = 232;
                outData[p + 2] = 249;
                outData[p + 3] = 235;
              } else if (baseWater && curWater) {
                outData[p] = 29;
                outData[p + 1] = 78;
                outData[p + 2] = 216;
                outData[p + 3] = 195;
              } else if (baseWater) {
                outData[p] = 30;
                outData[p + 1] = 64;
                outData[p + 2] = 175;
                outData[p + 3] = 135;
              }
            }
          }

          if (this.generation === genSnap) {
            this.tileStats.set(tileKey, {
              generation: genSnap,
              totalPx,
              baseValidPx,
              curValidPx,
              comparablePx,
              baseWaterKm2: baseWaterPx * pixelAreaKm2,
              curWaterKm2: curWaterPx * pixelAreaKm2,
              newExpansionKm2: newExpansionPx * pixelAreaKm2,
            });
            this.emitMetrics();
          }

          ctx.putImageData(out, 0, 0);
          done(undefined, tile);
        }
      )
      .catch(() => {
        done(undefined, tile);
      });

    return tile;
  }
}
