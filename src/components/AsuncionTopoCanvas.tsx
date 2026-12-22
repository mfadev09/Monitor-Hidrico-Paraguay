import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import L from 'leaflet';
import {apiUrl} from '../utils/apiBase';
import {
  fetchBuildingsInPolygon,
  type BarrioGeoFeature,
} from '../utils/barrioExposureScanner';
import buffer from '@turf/buffer';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import bbox from '@turf/bbox';
import distance from '@turf/distance';
import type {Feature, MultiPolygon, Polygon} from 'geojson';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Compass,
  Download,
  Droplets,
  Info,
  Layers,
  LocateFixed,
  Maximize2,
  Minimize2,
  Shield,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import {ToggleSwitch} from './ToggleSwitch';
import {
  ASUNCION_LANDMARKS,
  AsuncionLandmark,
  computeFloodRiskIndex,
  distanceToPolygonKm,
  getDistrictBoundaryPolygon,
  getDistrictHousingPolygons2026,
  getFloodRiskRgb,
  getHypsometricColor,
  getInterestingLocationFact,
  getZoneForElevation,
  hexToRgb,
  isInsidePolygon,
  latLonToOffsetKm,
  offsetKmToLatLon,
  sampleDistrictElevation,
  sampleDistrictSlopeDeg,
} from '../data/asuncionTopography';
import {ParaguayDistrict} from '../data/paraguayDistricts';
import {AoiMode} from '../utils/geeScriptGenerator';
import {
  clearCustomDemOverride,
  fetchTerrariumTilePixels,
  getCachedTerrariumTile,
  getCustomDemOverride,
  prefetchTerrariumBounds,
  readElevFromPixels,
  sampleCachedTerrariumElevation,
  sampleCustomDemElevation,
  sampleRealTerrariumElevation,
  setCustomDemOverride,
} from '../utils/terrariumElevation';
import {
  parseCustomGeoTiffDem,
  type CustomDemRaster,
} from '../utils/customDemLoader';
import {
  parseOpenBuildingsFile,
  parseShapefileBuildings,
} from '../utils/openBuildingsParser';
import type {LiveHydroSummary} from './HydrologyLivePanel';
import {
  computeCombinedDemographicExposure,
  type IneDistrictCensusStats,
} from '../utils/ineCensusClient';
import {
  SentinelWaterOverlayLayer,
  type S1SarMethod,
  type S2OpticalIndex,
  type S2WaterScenesResponse,
  type SatelliteSensorMode,
  type SatelliteWaterMetrics,
  type SatelliteWaterViewMode,
  type SentinelSpatialMask,
} from '../utils/sentinelWaterLayer';
import {
  buildDemZoneMask,
  hydrateDemSpatialGrid,
  runHydraulicFloodBfs,
  sampleHydraulicBfsAtLatLon,
  type HydraulicFloodBfsResult,
} from '../utils/hydraulicFloodBfs';
import type {SatelliteTelemetrySnapshot} from '../utils/executiveReportExporter';
import type {EvaluatedShelter} from '../utils/shelterExcelParser';
import {
  COASTAL_DEFENSES,
  buildRiverSlopeTargetFn,
  computeFieldValidationStats,
  getDistrictAutoRiverSeeds,
  getDistrictHydroProfile,
  loadFieldValidationPoints,
  rasterizeCoastalDefensesToGrid,
  saveFieldValidationPoints,
  type FieldValidationPoint,
  type SatelliteBaselineMode,
} from '../data/nationalHydroCalibration';

const BARRIO_LOWER_CONNECTORS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);

function formatBarrioLabel(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed
    .toLowerCase()
    .split(/(\s+)/)
    .map((part, idx) => {
      if (!part.trim()) return part;
      if (idx > 0 && BARRIO_LOWER_CONNECTORS.has(part)) return part;
      return part.replace(/(^|[\-/])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
    })
    .join('');
}

function escapeTooltipHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface LiveMapSummary {
  activePointLabel: string;
  activeLat: number;
  activeLon: number;
  activeElevM: number;
  activeSlopeDeg: number;
  activeHeightAboveRiverM: number;
  activeIriScore: number;
  activeRiskLevel: string;
  activeZoneLabel: string;
  inDistrict: boolean;
  floodedDistrictKm2: number;
  floodedBuffer5kmKm2: number;
  floodedTotalKm2: number;
  satFloodedDistrictKm2: number | null;
  satFloodedBuffer5kmKm2: number | null;
  satFloodedTotalKm2: number | null;
  buildingsTotalCount: number;
  buildingsTotalUnits: number;
  buildingsAtRiskCount: number;
  buildingsAtRiskUnits: number;
  estimatedPopAtRiskTotal: number;
  estimatedPopCoveredTotal: number;
  calibratedPopFactor: number;
  dwellingStockCoveragePct: number | null;
  pctDistrictPopAtRisk: number | null;
  buildingsSourceLabel: string;
}

interface AsuncionTopoCanvasProps {
  aoiMode: AoiMode;
  district: ParaguayDistrict;
  centerLat: number;
  centerLon: number;
  radiusKm: number;
  riverBaselineM: number;
  contourIntervalM: number;
  showHillshade: boolean;
  showContours: boolean;
  showHousingPolygons: boolean;
  liveHydro?: LiveHydroSummary;
  ineStats?: IneDistrictCensusStats | null;
  onLiveMapSummaryChange?: (summary: LiveMapSummary) => void;
  sensorMode?: SatelliteSensorMode;
  onSensorModeChange?: (mode: SatelliteSensorMode) => void;
  s2Index?: S2OpticalIndex;
  onS2IndexChange?: (val: S2OpticalIndex) => void;
  s1Method?: S1SarMethod;
  onS1MethodChange?: (val: S1SarMethod) => void;
  mndwiThreshold?: number;
  onMndwiThresholdChange?: (val: number) => void;
  sarDbThreshold?: number;
  onSarDbThresholdChange?: (val: number) => void;
  sdwiThreshold?: number;
  onSdwiThresholdChange?: (val: number) => void;
  otsuBiasDb?: number;
  onOtsuBiasDbChange?: (val: number) => void;
  onSatelliteTelemetryChange?: (telemetry: SatelliteTelemetrySnapshot) => void;
  onExportSatelliteCsv?: () => void;
  shelters?: EvaluatedShelter[];
  isVisible?: boolean;
  simplified?: boolean;
}

type MapRenderMode = 'hypsometric' | 'flood-risk' | 'classes';
type BasemapId = 'esri' | 'sentinel' | 'osm';

interface InspectedPoint {
  lat: number;
  lon: number;
  label: string;
}

interface RealDistrictGeoResponse {
  source: string;
  shapeName: string;
  feature: Feature<Polygon | MultiPolygon>;
}

interface RealBuildingFootprint {
  id: string;
  centerLat: number;
  centerLon: number;
  areaM2: number;
  unitsEstimated: number;
  vertices: Array<{lat: number; lon: number}>;
}

interface BuildingsApiResponse {
  source: string;
  count: number;
  buildings: RealBuildingFootprint[];
}

interface TerrariumRenderConfig {
  renderMode: MapRenderMode;
  riverBaselineM: number;
  districtDatumM: number;
  contourIntervalM: number;
  showHillshade: boolean;
  showContours: boolean;
  highlightSafeZones: boolean;
  useConnectedBfs: boolean;
  showHandOverlay: boolean;
  customDemKey: string;
  bfsResult: HydraulicFloodBfsResult | null;
  minElevM: number;
  maxElevM: number;
  baseOpacity: number;
}

const BASEMAP_SOURCES: Record<
  BasemapId,
  {label: string; url: string; attribution: string; maxZoom: number}
> = {
  esri: {
    label: 'Satélite HD (Esri)',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Imágenes: Esri World Imagery',
    maxZoom: 18,
  },
  sentinel: {
    label: 'Sentinel-2 Cloudless',
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg',
    attribution: 'Sentinel-2 Cloudless 2024 (EOX)',
    maxZoom: 15,
  },
  osm: {
    label: 'Mapa Vial (Esri)',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: '© Esri · OpenStreetMap contributors',
    maxZoom: 18,
  },
};

class TerrariumOverlayLayer extends L.GridLayer {
  private cfg: TerrariumRenderConfig;
  private onTileDecoded?: () => void;

  constructor(
    cfg: TerrariumRenderConfig,
    options?: L.GridLayerOptions,
    onTileDecoded?: () => void
  ) {
    super(options);
    this.cfg = cfg;
    this.onTileDecoded = onTileDecoded;
  }

  updateConfig(nextCfg: TerrariumRenderConfig) {
    const prev = this.cfg;
    if (
      prev.renderMode === nextCfg.renderMode &&
      prev.riverBaselineM === nextCfg.riverBaselineM &&
      prev.districtDatumM === nextCfg.districtDatumM &&
      prev.contourIntervalM === nextCfg.contourIntervalM &&
      prev.showHillshade === nextCfg.showHillshade &&
      prev.showContours === nextCfg.showContours &&
      prev.highlightSafeZones === nextCfg.highlightSafeZones &&
      prev.useConnectedBfs === nextCfg.useConnectedBfs &&
      prev.showHandOverlay === nextCfg.showHandOverlay &&
      prev.customDemKey === nextCfg.customDemKey &&
      prev.bfsResult === nextCfg.bfsResult &&
      prev.minElevM === nextCfg.minElevM &&
      prev.maxElevM === nextCfg.maxElevM &&
      prev.baseOpacity === nextCfg.baseOpacity
    ) {
      return;
    }
    this.cfg = nextCfg;
    this.redraw();
  }

  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;

    const cfgSnapshot = {...this.cfg};
    const wasCached = Boolean(getCachedTerrariumTile(coords.z, coords.x, coords.y));

    fetchTerrariumTilePixels(coords.z, coords.x, coords.y)
      .then((pixels) => {
        if (!pixels) {
          done(undefined, tile);
          return;
        }
        const ctx = tile.getContext('2d');
        if (!ctx) {
          done(undefined, tile);
          return;
        }

        const w = tile.width;
        const h = tile.height;
        const out = ctx.createImageData(w, h);
        const outData = out.data;

        // Approximate latitude of tile center for slope scale
        const n = Math.pow(2, coords.z);
        const latRad = Math.atan(
          Math.sinh(Math.PI * (1 - (2 * (coords.y + 0.5)) / n))
        );
        const metersPerPixel =
          (156543.03392 * Math.cos(latRad)) / Math.pow(2, coords.z);

        const elevArr = new Float32Array(w * h);
        const baseAlpha = Math.round(
          Math.max(0, Math.min(1, cfgSnapshot.baseOpacity)) * 255
        );
        const hasCustomDem = Boolean(getCustomDemOverride());
        for (let py = 0; py < h; py++) {
          let pLat = 0;
          if (hasCustomDem) {
            const yNorm = (coords.y + (py + 0.5) / h) / n;
            pLat =
              (Math.atan(Math.sinh(Math.PI * (1 - 2 * yNorm))) * 180) / Math.PI;
          }
          for (let px = 0; px < w; px++) {
            if (hasCustomDem) {
              const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
              const custom = sampleCustomDemElevation(pLat, pLon);
              if (custom) {
                elevArr[py * w + px] = custom.elevM;
                continue;
              }
            }
            elevArr[py * w + px] = readElevFromPixels(pixels, px, py);
          }
        }

        const bfsRes = cfgSnapshot.bfsResult;
        const useBfsOverlay =
          cfgSnapshot.useConnectedBfs && Boolean(bfsRes?.realDemReady);
        const useHandOverlay =
          cfgSnapshot.showHandOverlay && Boolean(bfsRes?.handArr);
        const bfsGrid =
          (useBfsOverlay || useHandOverlay) && bfsRes ? bfsRes.grid : null;
        const bfsStateArr = useBfsOverlay && bfsRes ? bfsRes.stateArr : null;
        const bfsHandArr = useHandOverlay && bfsRes ? bfsRes.handArr : null;
        const bfsElevArr = bfsGrid ? bfsGrid.elevArr : null;
        const bfsCols = bfsGrid ? bfsGrid.cols : 0;
        const bfsRows = bfsGrid ? bfsGrid.rows : 0;
        const bfsSouth = bfsGrid ? bfsGrid.south : 0;
        const bfsDLat = bfsGrid ? bfsGrid.dLat : 1;

        let bfsGxRow: Int16Array | null = null;
        if (bfsGrid) {
          bfsGxRow = new Int16Array(w);
          const bfsWest = bfsGrid.west;
          const bfsDLon = bfsGrid.dLon;
          for (let px = 0; px < w; px++) {
            const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
            const gx = Math.floor((pLon - bfsWest) / bfsDLon);
            bfsGxRow[px] = gx >= 0 && gx < bfsCols ? gx : -1;
          }
        }

        for (let py = 0; py < h; py++) {
          let bfsGy = -1;
          if (bfsGrid) {
            const yNorm = (coords.y + (py + 0.5) / h) / n;
            const pLat =
              (Math.atan(Math.sinh(Math.PI * (1 - 2 * yNorm))) * 180) / Math.PI;
            const gy = Math.floor((pLat - bfsSouth) / bfsDLat);
            if (gy >= 0 && gy < bfsRows) {
              bfsGy = gy;
            }
          }
          const bfsRowOffset = bfsGy >= 0 ? bfsGy * bfsCols : -1;

          for (let px = 0; px < w; px++) {
            const idx = py * w + px;
            const elev = elevArr[idx];

            let slopeDeg = 0;
            if (px > 0 && px < w - 1 && py > 0 && py < h - 1) {
              const dzDx =
                (elevArr[idx + 1] - elevArr[idx - 1]) / (2 * metersPerPixel);
              const dzDy =
                (elevArr[(py - 1) * w + px] - elevArr[(py + 1) * w + px]) /
                (2 * metersPerPixel);
              slopeDeg =
                (Math.atan(Math.sqrt(dzDx * dzDx + dzDy * dzDy)) * 180) / Math.PI;
            }

            let bfsState = -1;
            if (
              bfsRowOffset >= 0 &&
              bfsGxRow &&
              bfsStateArr &&
              bfsElevArr &&
              bfsRes
            ) {
              const gx = bfsGxRow[px];
              if (gx >= 0) {
                const bfsIdx = bfsRowOffset + gx;
                if (!Number.isNaN(bfsElevArr[bfsIdx])) {
                  const cellState = bfsStateArr[bfsIdx];
                  if (useBfsOverlay) {
                    // Exact per-pixel Copernicus DEM GLO-30 clipping against hydraulic BFS connectivity
                    // and interpolated river slope so edges snap cleanly to 30 m terrain contours.
                    const localTargetM = bfsRes.targetLevelArr
                      ? bfsRes.targetLevelArr[bfsIdx]
                      : bfsRes.targetWaterLevelM;
                    const localChannelM =
                      bfsRes.normalChannelLevelM +
                      (localTargetM - bfsRes.targetWaterLevelM);
                    if (elev <= localTargetM) {
                      let isConnected = cellState === 1 || cellState === 2;
                      if (!isConnected && bfsGy >= 0) {
                        for (let dy = -1; dy <= 1 && !isConnected; dy++) {
                          const ny = bfsGy + dy;
                          if (ny < 0 || ny >= bfsRows) continue;
                          const nRowOff = ny * bfsCols;
                          for (let dx = -1; dx <= 1; dx++) {
                            const nx = gx + dx;
                            if (nx < 0 || nx >= bfsCols) continue;
                            const ns = bfsStateArr[nRowOff + nx];
                            if (ns === 1 || ns === 2) {
                              isConnected = true;
                              break;
                            }
                          }
                        }
                      }
                      if (isConnected) {
                        bfsState = elev <= localChannelM ? 1 : 2;
                      } else {
                        bfsState = 3;
                      }
                    } else {
                      bfsState = 0;
                    }
                  } else {
                    bfsState = cellState;
                  }
                }
              }
            }

            const risk = computeFloodRiskIndex(
              elev,
              slopeDeg,
              cfgSnapshot.riverBaselineM,
              {
                districtDatumM: cfgSnapshot.districtDatumM,
                hydraulicallyConnected: bfsState === -1 ? null : bfsState !== 3,
              }
            );
            const isSafe = risk.level === 'Bajo';

            let rgb: [number, number, number];
            if (cfgSnapshot.renderMode === 'hypsometric') {
              rgb = getHypsometricColor(
                elev,
                cfgSnapshot.minElevM,
                cfgSnapshot.maxElevM
              );
            } else if (cfgSnapshot.renderMode === 'flood-risk') {
              rgb = getFloodRiskRgb(risk.iriScore);
            } else {
              rgb = hexToRgb(
                getZoneForElevation(elev, cfgSnapshot.riverBaselineM).color
              );
            }

            let pixelAlpha = baseAlpha;
            let isOverlayTint = false;

            if (useBfsOverlay && bfsState !== -1) {
              if (bfsState === 2) {
                // Connected floodwater under selected cota hídrica — keep crisp & vivid independent of SRTM opacity
                rgb = [14, 165, 233];
                pixelAlpha = Math.max(baseAlpha, 205);
                isOverlayTint = true;
              } else if (
                bfsState === 1 &&
                cfgSnapshot.renderMode === 'flood-risk'
              ) {
                rgb = [23, 100, 173];
                pixelAlpha = Math.max(baseAlpha, 196);
                isOverlayTint = true;
              } else if (
                bfsState === 3 &&
                cfgSnapshot.renderMode === 'flood-risk'
              ) {
                rgb =
                  baseAlpha < 40
                    ? [202, 138, 4]
                    : [
                        Math.round(rgb[0] * 0.5 + 202 * 0.5),
                        Math.round(rgb[1] * 0.5 + 138 * 0.5),
                        Math.round(rgb[2] * 0.5 + 4 * 0.5),
                      ];
                pixelAlpha = Math.max(baseAlpha, 140);
                isOverlayTint = true;
              }
            }

            if (
              useHandOverlay &&
              bfsHandArr &&
              bfsRowOffset >= 0 &&
              bfsGxRow &&
              bfsState !== 1
            ) {
              const hGx = bfsGxRow[px];
              if (hGx >= 0) {
                const handVal = bfsHandArr[bfsRowOffset + hGx];
                if (!Number.isNaN(handVal) && handVal <= 2.5 && slopeDeg <= 8.5) {
                  if (handVal <= 1.2) {
                    // Critical pluvial/arroyo corridor (magenta-violet) — independent of SRTM opacity
                    rgb =
                      baseAlpha < 40
                        ? [192, 38, 211]
                        : [
                            Math.round(rgb[0] * 0.22 + 192 * 0.78),
                            Math.round(rgb[1] * 0.22 + 38 * 0.78),
                            Math.round(rgb[2] * 0.22 + 211 * 0.78),
                          ];
                    pixelAlpha = Math.max(baseAlpha, 200);
                    isOverlayTint = true;
                  } else {
                    // Secondary low-HAND pluvial basin (soft purple) — independent of SRTM opacity
                    rgb =
                      baseAlpha < 40
                        ? [168, 85, 247]
                        : [
                            Math.round(rgb[0] * 0.35 + 168 * 0.65),
                            Math.round(rgb[1] * 0.35 + 85 * 0.65),
                            Math.round(rgb[2] * 0.35 + 247 * 0.65),
                          ];
                    pixelAlpha = Math.max(baseAlpha, 165);
                    isOverlayTint = true;
                  }
                }
              }
            }

            if (pixelAlpha === 0) {
              continue;
            }

            if (
              cfgSnapshot.highlightSafeZones &&
              isSafe &&
              cfgSnapshot.renderMode !== 'flood-risk' &&
              !isOverlayTint
            ) {
              rgb = [
                Math.round(rgb[0] * 0.52 + 0 * 0.48),
                Math.round(rgb[1] * 0.52 + 200 * 0.48),
                Math.round(rgb[2] * 0.52 + 150 * 0.48),
              ];
            }

            let shade = 1.0;
            if (
              cfgSnapshot.showHillshade &&
              px > 0 &&
              px < w - 1 &&
              py > 0 &&
              py < h - 1
            ) {
              const dzDx =
                (elevArr[idx + 1] - elevArr[idx - 1]) / (2 * metersPerPixel);
              const dzDy =
                (elevArr[(py - 1) * w + px] - elevArr[(py + 1) * w + px]) /
                (2 * metersPerPixel);
              const slopeRad = Math.atan(Math.sqrt(dzDx * dzDx + dzDy * dzDy));
              const aspectRad = Math.atan2(dzDy, -dzDx);
              const zenith = (45 * Math.PI) / 180;
              const azimuth = (315 * Math.PI) / 180;
              const hill =
                Math.cos(zenith) * Math.cos(slopeRad) +
                Math.sin(zenith) *
                  Math.sin(slopeRad) *
                  Math.cos(azimuth - aspectRad);
              shade = 0.72 + Math.max(0, Math.min(1, hill)) * 0.44;
            }

            let r = Math.min(255, Math.round(rgb[0] * shade));
            let g = Math.min(255, Math.round(rgb[1] * shade));
            let b = Math.min(255, Math.round(rgb[2] * shade));

            if (
              cfgSnapshot.showContours &&
              baseAlpha > 0 &&
              px < w - 1 &&
              py < h - 1
            ) {
              const bin = Math.floor(elev / cfgSnapshot.contourIntervalM);
              const binR = Math.floor(
                elevArr[idx + 1] / cfgSnapshot.contourIntervalM
              );
              const binD = Math.floor(
                elevArr[(py + 1) * w + px] / cfgSnapshot.contourIntervalM
              );
              if (bin !== binR || bin !== binD) {
                r = Math.round(r * 0.3 + 15 * 0.7);
                g = Math.round(g * 0.3 + 23 * 0.7);
                b = Math.round(b * 0.3 + 42 * 0.7);
              }
            }

            const pOut = idx * 4;
            outData[pOut] = r;
            outData[pOut + 1] = g;
            outData[pOut + 2] = b;
            outData[pOut + 3] = pixelAlpha;
          }
        }

        ctx.putImageData(out, 0, 0);
        if (!wasCached) {
          this.onTileDecoded?.();
        }
        done(undefined, tile);
      })
      .catch(() => {
        done(undefined, tile);
      });

    return tile;
  }
}

interface ForecastRenderConfig {
  enabled: boolean;
  baseBfsResult: HydraulicFloodBfsResult | null;
  projectedBfsResult: HydraulicFloodBfsResult | null;
}

class ForecastFloodOverlayLayer extends L.GridLayer {
  private cfg: ForecastRenderConfig;

  constructor(cfg: ForecastRenderConfig, options?: L.GridLayerOptions) {
    super(options);
    this.cfg = cfg;
  }

  updateConfig(nextCfg: ForecastRenderConfig) {
    const prev = this.cfg;
    if (
      prev.enabled === nextCfg.enabled &&
      prev.baseBfsResult === nextCfg.baseBfsResult &&
      prev.projectedBfsResult === nextCfg.projectedBfsResult
    ) {
      return;
    }
    this.cfg = nextCfg;
    this.redraw();
  }

  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('canvas');
    const size = this.getTileSize();
    tile.width = size.x;
    tile.height = size.y;

    const cfgSnapshot = {...this.cfg};
    const baseRes = cfgSnapshot.baseBfsResult;
    const projRes = cfgSnapshot.projectedBfsResult;
    if (
      !cfgSnapshot.enabled ||
      !baseRes?.realDemReady ||
      !projRes?.realDemReady
    ) {
      queueMicrotask(() => done(undefined, tile));
      return tile;
    }

    fetchTerrariumTilePixels(coords.z, coords.x, coords.y)
      .then((pixels) => {
        if (!pixels) {
          done(undefined, tile);
          return;
        }
        const ctx = tile.getContext('2d');
        if (!ctx) {
          done(undefined, tile);
          return;
        }

        const w = tile.width;
        const h = tile.height;
        const n = Math.pow(2, coords.z);
        const hasCustomDem = Boolean(getCustomDemOverride());
        const elevArr = new Float32Array(w * h);

        for (let py = 0; py < h; py++) {
          const yNorm = (coords.y + (py + 0.5) / h) / n;
          const pLat =
            (Math.atan(Math.sinh(Math.PI * (1 - 2 * yNorm))) * 180) / Math.PI;
          for (let px = 0; px < w; px++) {
            if (hasCustomDem) {
              const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
              const custom = sampleCustomDemElevation(pLat, pLon);
              if (custom) {
                elevArr[py * w + px] = custom.elevM;
                continue;
              }
            }
            elevArr[py * w + px] = readElevFromPixels(pixels, px, py);
          }
        }

        const grid = projRes.grid;
        const cols = grid.cols;
        const rows = grid.rows;
        const south = grid.south;
        const dLat = grid.dLat;
        const west = grid.west;
        const dLon = grid.dLon;
        const baseStateArr = baseRes.stateArr;
        const projStateArr = projRes.stateArr;
        const baseElevArr = baseRes.grid.elevArr;

        const gxRow = new Int16Array(w);
        for (let px = 0; px < w; px++) {
          const pLon = ((coords.x + (px + 0.5) / w) / n) * 360 - 180;
          const gx = Math.floor((pLon - west) / dLon);
          gxRow[px] = gx >= 0 && gx < cols ? gx : -1;
        }

        const isDeltaMask = new Uint8Array(w * h);
        const hasConnectedNeighbor = (
          stateArr: Uint8Array,
          gx: number,
          gy: number
        ): boolean => {
          const s0 = stateArr[gy * cols + gx];
          if (s0 === 1 || s0 === 2) return true;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = gy + dy;
            if (ny < 0 || ny >= rows) continue;
            const nRowOff = ny * cols;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = gx + dx;
              if (nx < 0 || nx >= cols) continue;
              const ns = stateArr[nRowOff + nx];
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

          for (let px = 0; px < w; px++) {
            const gx = gxRow[px];
            if (gx < 0) continue;
            const bIdx = rowOff + gx;
            if (Number.isNaN(baseElevArr[bIdx])) continue;

            const elev = elevArr[py * w + px];
            const baseLocalTarget = baseRes.targetLevelArr
              ? baseRes.targetLevelArr[bIdx]
              : baseRes.targetWaterLevelM;
            const projLocalTarget = projRes.targetLevelArr
              ? projRes.targetLevelArr[bIdx]
              : projRes.targetWaterLevelM;

            if (elev > projLocalTarget) continue;

            const baseConnected =
              elev <= baseLocalTarget &&
              hasConnectedNeighbor(baseStateArr, gx, gy);
            if (baseConnected) continue;

            const projConnected = hasConnectedNeighbor(projStateArr, gx, gy);
            if (projConnected) {
              isDeltaMask[py * w + px] = 1;
            }
          }
        }

        const out = ctx.createImageData(w, h);
        const outData = out.data;

        for (let py = 0; py < h; py++) {
          for (let px = 0; px < w; px++) {
            const idx = py * w + px;
            if (isDeltaMask[idx] !== 1) continue;

            // Detect outer rim so the projected flood shoreline reads crisply
            const isEdge =
              px === 0 ||
              px === w - 1 ||
              py === 0 ||
              py === h - 1 ||
              isDeltaMask[idx - 1] === 0 ||
              isDeltaMask[idx + 1] === 0 ||
              isDeltaMask[idx - w] === 0 ||
              isDeltaMask[idx + w] === 0;

            const pOut = idx * 4;
            if (isEdge) {
              // Deep burnt orange shoreline (#C2410C)
              outData[pOut] = 194;
              outData[pOut + 1] = 65;
              outData[pOut + 2] = 12;
              outData[pOut + 3] = 242;
            } else {
              // Vivid coral-orange projected flood expansion (#F97316)
              outData[pOut] = 249;
              outData[pOut + 1] = 115;
              outData[pOut + 2] = 22;
              outData[pOut + 3] = 195;
            }
          }
        }

        ctx.putImageData(out, 0, 0);
        done(undefined, tile);
      })
      .catch(() => {
        done(undefined, tile);
      });

    return tile;
  }
}

export const AsuncionTopoCanvas: React.FC<AsuncionTopoCanvasProps> = ({
  aoiMode,
  district,
  centerLat,
  centerLon,
  radiusKm,
  riverBaselineM,
  contourIntervalM,
  showHillshade,
  showContours,
  showHousingPolygons,
  liveHydro,
  ineStats,
  onLiveMapSummaryChange,
  sensorMode,
  onSensorModeChange,
  s2Index,
  onS2IndexChange,
  s1Method,
  onS1MethodChange,
  mndwiThreshold,
  onMndwiThresholdChange,
  sarDbThreshold,
  onSarDbThresholdChange,
  sdwiThreshold,
  onSdwiThresholdChange,
  otsuBiasDb,
  onOtsuBiasDbChange,
  onSatelliteTelemetryChange,
  onExportSatelliteCsv,
  shelters = [],
  isVisible = true,
  simplified = false,
}) => {
  const mapWrapperRef = useRef<HTMLDivElement | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const leafletMapRef = useRef<L.Map | null>(null);
  const basemapLayerRef = useRef<L.TileLayer | null>(null);
  const terrariumLayerRef = useRef<TerrariumOverlayLayer | null>(null);
  const forecastLayerRef = useRef<ForecastFloodOverlayLayer | null>(null);
  const sentinelWaterLayerRef = useRef<SentinelWaterOverlayLayer | null>(null);
  const vectorGroupRef = useRef<L.LayerGroup | null>(null);
  const buildingsGroupRef = useRef<L.LayerGroup | null>(null);
  const buildingsRendererRef = useRef<L.Canvas | null>(null);
  const markerLayerRef = useRef<L.LayerGroup | null>(null);
  const sheltersLayerRef = useRef<L.LayerGroup | null>(null);
  const defensesLayerRef = useRef<L.LayerGroup | null>(null);
  const fieldValLayerRef = useRef<L.LayerGroup | null>(null);
  const selectionLayerRef = useRef<L.LayerGroup | null>(null);
  const buildingsMapRef = useRef<Map<string, RealBuildingFootprint>>(new Map());
  const queriedBuildingBoxesRef = useRef<Set<string>>(new Set());
  const buildingsBoxCacheRef = useRef<Map<string, RealBuildingFootprint[]>>(new Map());
  const buildingsAbortRef = useRef<AbortController | null>(null);
  const pendingFitRef = useRef<boolean>(false);
  const isVisibleRef = useRef<boolean>(isVisible);
  isVisibleRef.current = isVisible;
  const [mapVersion, setMapVersion] = useState<number>(0);
  const savedViewRef = useRef<{
    districtId: string;
    center: [number, number];
    zoom: number;
  } | null>(null);

  const hydroProfile = useMemo(() => getDistrictHydroProfile(district), [district]);

  const [renderMode, setRenderMode] = useState<MapRenderMode>('flood-risk');
  const [basemap, setBasemap] = useState<BasemapId>('esri');
  const [overlayOpacity, setOverlayOpacity] = useState<number>(0.54);
  const [isMapFullscreen, setIsMapFullscreen] = useState<boolean>(false);
  const [showPolysOverlay, setShowPolysOverlay] = useState<boolean>(
    showHousingPolygons
  );

  useEffect(() => {
    const map = leafletMapRef.current;
    const refreshSize = () => {
      try {
        const el = mapContainerRef.current;
        if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
        map?.invalidateSize({animate: false, pan: false});
      } catch {
        /* ignore detached map */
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
  const [highlightSafeZones, setHighlightSafeZones] = useState<boolean>(true);
  const [useConnectedBfs, setUseConnectedBfs] = useState<boolean>(true);
  const [useRiverSlope, setUseRiverSlope] = useState<boolean>(true);
  const [showHandOverlay, setShowHandOverlay] = useState<boolean>(() =>
    getDistrictHydroProfile(district).isPluvialFocus
  );
  const [useForecastScenario, setUseForecastScenario] = useState<boolean>(false);
  const [customDemMeta, setCustomDemMeta] = useState<CustomDemRaster | null>(() =>
    getCustomDemOverride()
  );
  const [customDemBusy, setCustomDemBusy] = useState<boolean>(false);
  const [customDemError, setCustomDemError] = useState<string | null>(null);
  const demFileInputRef = useRef<HTMLInputElement | null>(null);
  const [showCoastalDefenses, setShowCoastalDefenses] = useState<boolean>(false);
  const [datumOffsetM, setDatumOffsetM] = useState<number>(0);
  const [satBaselineMode, setSatBaselineMode] = useState<SatelliteBaselineMode>(
    () => getDistrictHydroProfile(district).recommendedBaselineMode
  );
  const [fieldPoints, setFieldPoints] = useState<FieldValidationPoint[]>(() =>
    loadFieldValidationPoints(district.id)
  );
  const [showSatelliteWater, setShowSatelliteWater] = useState<boolean>(true);
  const [showSheltersOverlay, setShowSheltersOverlay] = useState<boolean>(true);
  const [satWaterMode, setSatWaterMode] =
    useState<SatelliteWaterViewMode>('both');
  const [localSensorMode, setLocalSensorMode] =
    useState<SatelliteSensorMode>('fusion');
  const [localS2Index, setLocalS2Index] = useState<S2OpticalIndex>('mndwi');
  const [localS1Method, setLocalS1Method] = useState<S1SarMethod>('vv-vh');
  const [localMndwiThreshold, setLocalMndwiThreshold] = useState<number>(0.0);
  const [localSarDbThreshold, setLocalSarDbThreshold] = useState<number>(-16.0);
  const [localSdwiThreshold, setLocalSdwiThreshold] = useState<number>(0.0);
  const [localOtsuBiasDb, setLocalOtsuBiasDb] = useState<number>(0.0);
  const satSensorMode = sensorMode ?? localSensorMode;
  const setSatSensorMode = onSensorModeChange ?? setLocalSensorMode;
  const activeS2Index = s2Index ?? localS2Index;
  const setActiveS2Index = onS2IndexChange ?? setLocalS2Index;
  const activeS1Method = s1Method ?? localS1Method;
  const setActiveS1Method = onS1MethodChange ?? setLocalS1Method;
  const activeMndwiThreshold = mndwiThreshold ?? localMndwiThreshold;
  const setActiveMndwiThreshold =
    onMndwiThresholdChange ?? setLocalMndwiThreshold;
  const activeSarDbThreshold = sarDbThreshold ?? localSarDbThreshold;
  const setActiveSarDbThreshold =
    onSarDbThresholdChange ?? setLocalSarDbThreshold;
  const activeSdwiThreshold = sdwiThreshold ?? localSdwiThreshold;
  const setActiveSdwiThreshold =
    onSdwiThresholdChange ?? setLocalSdwiThreshold;
  const activeOtsuBiasDb = otsuBiasDb ?? localOtsuBiasDb;
  const setActiveOtsuBiasDb = onOtsuBiasDbChange ?? setLocalOtsuBiasDb;

  const [s2Scenes, setS2Scenes] = useState<S2WaterScenesResponse | null>(null);
  const [s2ScenesLoading, setS2ScenesLoading] = useState<boolean>(false);
  const [satMetrics, setSatMetrics] = useState<SatelliteWaterMetrics | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<InspectedPoint>({
    lat: district.lat,
    lon: district.lon,
    label: `Centro de ${district.name}`,
  });
  const [hoverPoint, setHoverPoint] = useState<InspectedPoint | null>(null);
  const [clickPopupOpen, setClickPopupOpen] = useState<boolean>(false);
  const [popupPixel, setPopupPixel] = useState<{x: number; y: number} | null>(
    null
  );
  const [profilePopupAnchor, setProfilePopupAnchor] = useState<{
    leftPct: number;
    topPct: number;
  } | null>(null);
  const [profileLatOffsetKm, setProfileLatOffsetKm] = useState<number>(0);

  const [showBarriosLayer, setShowBarriosLayer] = useState<boolean>(true);
  const [barrioSelectionActive, setBarrioSelectionActive] = useState<boolean>(false);
  const [barriosGeoFeatures, setBarriosGeoFeatures] = useState<
    BarrioGeoFeature[]
  >([]);
  const [realDistrictFeature, setRealDistrictFeature] = useState<Feature<
    Polygon | MultiPolygon
  > | null>(null);
  const [boundarySourceLabel, setBoundarySourceLabel] = useState<string>(
    'Cargando límite oficial...'
  );
  const [realTerrariumTick, setRealTerrariumTick] = useState<number>(0);
  const terrariumTickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleTerrariumTick = useCallback(() => {
    if (terrariumTickTimerRef.current) {
      clearTimeout(terrariumTickTimerRef.current);
    }
    terrariumTickTimerRef.current = setTimeout(() => {
      terrariumTickTimerRef.current = null;
      setRealTerrariumTick((t) => t + 1);
    }, 180);
  }, []);

  useEffect(() => {
    return () => {
      if (terrariumTickTimerRef.current) {
        clearTimeout(terrariumTickTimerRef.current);
      }
    };
  }, []);

  const [aoiDemReadyKey, setAoiDemReadyKey] = useState<string>('');
  const [realBuildings, setRealBuildings] = useState<RealBuildingFootprint[]>(
    []
  );
  const [buildingsSource, setBuildingsSource] = useState<string>(
    'Humanitarian Data Exchange (HOT OSM · PRY 2026-12-02)'
  );
  const [importedBuildings, setImportedBuildings] = useState<
    RealBuildingFootprint[]
  >([]);
  const [importedFileLabel, setImportedFileLabel] = useState<string | null>(
    null
  );
  const [importProgressLabel, setImportProgressLabel] = useState<string | null>(
    null
  );
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [buildingsStatus, setBuildingsStatus] = useState<
    'idle' | 'zoom-required' | 'loading' | 'ready' | 'error'
  >('zoom-required');
  const [mapZoom, setMapZoom] = useState<number>(12);
  const [clickedRealSrtm, setClickedRealSrtm] = useState<{
    lat: number;
    lon: number;
    elevM: number;
    slopeDeg: number;
  } | null>(null);
  const [openMapMenu, setOpenMapMenu] = useState<
    'basemap' | 'layers' | 'satellite' | null
  >(null);
  const [rightPanelTab, setRightPanelTab] = useState<
    'inspector' | 'profile' | 'field'
  >('inspector');
  const [showStripTechDetails, setShowStripTechDetails] =
    useState<boolean>(false);
  const toolbarRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMapMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (
        toolbarRef.current &&
        !toolbarRef.current.contains(e.target as Node)
      ) {
        setOpenMapMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMapMenu(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMapMenu]);

  useEffect(() => {
    setShowPolysOverlay(showHousingPolygons);
  }, [showHousingPolygons]);

  useEffect(() => {
    if (!clickPopupOpen && !profilePopupAnchor) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setClickPopupOpen(false);
        setBarrioSelectionActive(false);
        setProfilePopupAnchor(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clickPopupOpen, profilePopupAnchor]);

  // Fetch real official Paraguay ADM2 boundary from backend (INE / DGEEC geoBoundaries)
  useEffect(() => {
    let active = true;
    const ctrl = new AbortController();
    setRealDistrictFeature(null);
    setBoundarySourceLabel('Sincronizando límite oficial INE/DGEEC...');
    fetch(
      apiUrl(
        `/api/geo/district?name=${encodeURIComponent(district.name)}&alt=${encodeURIComponent(district.gaulAdm2)}&lat=${district.lat}&lon=${district.lon}`
      ),
      {signal: ctrl.signal}
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP error'))))
      .then((data: RealDistrictGeoResponse) => {
        if (!active) return;
        setRealDistrictFeature(data.feature);
        setBoundarySourceLabel(data.source);
      })
      .catch(() => {
        if (!active) return;
        setRealDistrictFeature(null);
        setBoundarySourceLabel('Contorno referencial local');
      });

    return () => {
      active = false;
      ctrl.abort();
    };
  }, [district.id, district.name, district.gaulAdm2, district.lat, district.lon]);

  // Fetch official INE 2024 barrios/localidades for the active district
  useEffect(() => {
    if (!showBarriosLayer) {
      setBarriosGeoFeatures([]);
      return;
    }
    let active = true;
    const ctrl = new AbortController();
    fetch(
      apiUrl(
        `/api/geo/barrios?district=${encodeURIComponent(district.name)}&dpto=${encodeURIComponent(district.department)}`
      ),
      {signal: ctrl.signal}
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP error'))))
      .then((data: {features?: Array<Feature<Polygon | MultiPolygon, {barrio?: string; distrito?: string; dpto?: string; claveBar?: string}>>}) => {
        if (!active) return;
        setBarriosGeoFeatures(Array.isArray(data.features) ? data.features : []);
      })
      .catch(() => {
        if (!active) return;
        setBarriosGeoFeatures([]);
      });

    return () => {
      active = false;
      ctrl.abort();
    };
  }, [showBarriosLayer, district.id, district.name, district.department]);

  const selectedBarrio = useMemo(() => {
    if (!showBarriosLayer || !barrioSelectionActive || barriosGeoFeatures.length === 0) {
      return null;
    }
    const pt: [number, number] = [selectedPoint.lon, selectedPoint.lat];
    for (const f of barriosGeoFeatures) {
      try {
        if (booleanPointInPolygon(pt, f)) {
          return f;
        }
      } catch {
        // ignore invalid polygon geometry
      }
    }
    return null;
  }, [showBarriosLayer, barrioSelectionActive, barriosGeoFeatures, selectedPoint.lat, selectedPoint.lon]);

  // Reset inspected point on district switch
  useEffect(() => {
    if (district.id === 'asuncion') {
      setSelectedPoint({
        lat: ASUNCION_LANDMARKS[0].lat,
        lon: ASUNCION_LANDMARKS[0].lon,
        label: ASUNCION_LANDMARKS[0].name,
      });
    } else {
      setSelectedPoint({
        lat: district.lat,
        lon: district.lon,
        label: `Centro de ${district.name}`,
      });
    }
    setProfileLatOffsetKm(0);
    setHoverPoint(null);
    setClickPopupOpen(false);
    setProfilePopupAnchor(null);
    setClickedRealSrtm(null);
    setBarrioSelectionActive(false);
    buildingsAbortRef.current?.abort();
    buildingsAbortRef.current = null;
    buildingsMapRef.current.clear();
    queriedBuildingBoxesRef.current.clear();
    buildingsBoxCacheRef.current.clear();
    setRealBuildings([]);
    setImportedBuildings([]);
    setImportedFileLabel(null);
    setImportError(null);
    setBuildingsStatus('idle');
  }, [district.id, district.lat, district.lon, district.name]);

  const isGaul = aoiMode === 'fao-gaul-buffer';
  const mapCenterLat = isGaul ? district.lat : centerLat;
  const mapCenterLon = isGaul ? district.lon : centerLon;

  const fallbackPolygon = useMemo(
    () => getDistrictBoundaryPolygon(district),
    [district]
  );

  const housingPolys2026 = useMemo(
    () => getDistrictHousingPolygons2026(district),
    [district]
  );

  // Compute buffer polygon (using real Turf geodesic buffer when official GeoJSON is loaded)
  const bufferGeoFeature = useMemo<Feature<Polygon | MultiPolygon> | null>(() => {
    try {
      if (isGaul) {
        if (radiusKm <= 0.05 || !realDistrictFeature) return null;
        return buffer(realDistrictFeature, radiusKm, {
          units: 'kilometers',
          steps: 12,
        }) as Feature<Polygon | MultiPolygon>;
      }
      const pt: Feature = {
        type: 'Feature',
        properties: {},
        geometry: {type: 'Point', coordinates: [centerLon, centerLat]},
      };
      return buffer(pt, Math.max(1, radiusKm), {
        units: 'kilometers',
        steps: 12,
      }) as Feature<Polygon | MultiPolygon>;
    } catch {
      return null;
    }
  }, [isGaul, radiusKm, realDistrictFeature, centerLat, centerLon]);

  // Active bounding box in [west, south, east, north]
  const activeBbox = useMemo<[number, number, number, number]>(() => {
    try {
      if (isGaul && realDistrictFeature) {
        return bbox(bufferGeoFeature ?? realDistrictFeature) as [
          number,
          number,
          number,
          number,
        ];
      }
      if (!isGaul && bufferGeoFeature) {
        return bbox(bufferGeoFeature) as [
          number,
          number,
          number,
          number,
        ];
      }
    } catch {
      // Fallback below
    }
    const baseR = Math.max(5, Math.sqrt(district.approxAreaKm2 / Math.PI) * 1.25);
    const halfKm = isGaul ? baseR + radiusKm + 1.5 : Math.max(3, radiusKm * 1.15);
    const sw = offsetKmToLatLon(-halfKm, -halfKm, mapCenterLat, mapCenterLon);
    const ne = offsetKmToLatLon(halfKm, halfKm, mapCenterLat, mapCenterLon);
    return [sw.lon, sw.lat, ne.lon, ne.lat];
  }, [
    isGaul,
    realDistrictFeature,
    bufferGeoFeature,
    district.approxAreaKm2,
    radiusKm,
    mapCenterLat,
    mapCenterLon,
  ]);

  const isPointInActiveAoi = useCallback(
    (lat: number, lon: number): boolean => {
      const [bW, bS, bE, bN] = activeBbox;
      if (lon < bW || lon > bE || lat < bS || lat > bN) {
        return false;
      }
      if (isGaul) {
        const targetGeo =
          radiusKm > 0.05 && bufferGeoFeature
            ? bufferGeoFeature
            : realDistrictFeature;
        if (targetGeo) {
          return booleanPointInPolygon([lon, lat], targetGeo);
        }
        if (radiusKm > 0.05) {
          return (
            isInsidePolygon(lat, lon, fallbackPolygon) ||
            distanceToPolygonKm(lat, lon, fallbackPolygon) <= radiusKm
          );
        }
        return isInsidePolygon(lat, lon, fallbackPolygon);
      }
      const dKm = distance([lon, lat], [centerLon, centerLat], {
        units: 'kilometers',
      });
      return dKm <= Math.max(1, radiusKm);
    },
    [
      activeBbox,
      isGaul,
      radiusKm,
      bufferGeoFeature,
      realDistrictFeature,
      fallbackPolygon,
      centerLat,
      centerLon,
    ]
  );

  // Canonical 5 km buffer around selected district for stable zonal area metrics
  const buffer5kmGeoFeature = useMemo<Feature<Polygon | MultiPolygon> | null>(() => {
    try {
      if (realDistrictFeature) {
        return buffer(realDistrictFeature, 5.0, {
          units: 'kilometers',
          steps: 12,
        }) as Feature<Polygon | MultiPolygon>;
      }
      return null;
    } catch {
      return null;
    }
  }, [realDistrictFeature]);

  const districtBbox = useMemo<[number, number, number, number]>(() => {
    try {
      if (realDistrictFeature) {
        return bbox(realDistrictFeature) as [number, number, number, number];
      }
    } catch {
      // Fallback below
    }
    const baseR = Math.max(5, Math.sqrt(district.approxAreaKm2 / Math.PI) * 1.25);
    const sw = offsetKmToLatLon(-baseR, -baseR, district.lat, district.lon);
    const ne = offsetKmToLatLon(baseR, baseR, district.lat, district.lon);
    return [sw.lon, sw.lat, ne.lon, ne.lat];
  }, [realDistrictFeature, district.approxAreaKm2, district.lat, district.lon]);

  const buffer5kmBbox = useMemo<[number, number, number, number]>(() => {
    try {
      if (buffer5kmGeoFeature) {
        return bbox(buffer5kmGeoFeature) as [number, number, number, number];
      }
    } catch {
      // Fallback below
    }
    const [dw, ds, de, dn] = districtBbox;
    const dLat5 = 5.5 / 110.574;
    const dLon5 = 5.5 / (111.32 * Math.cos((district.lat * Math.PI) / 180));
    return [dw - dLon5, ds - dLat5, de + dLon5, dn + dLat5];
  }, [buffer5kmGeoFeature, districtBbox, district.lat]);

  const classifySpatialZone = useCallback(
    (lat: number, lon: number): 0 | 1 | 2 => {
      const [bw, bs, be, bn] = buffer5kmBbox;
      if (lon < bw || lon > be || lat < bs || lat > bn) return 0;

      if (realDistrictFeature) {
        const [dw, ds, de, dn] = districtBbox;
        if (
          lon >= dw &&
          lon <= de &&
          lat >= ds &&
          lat <= dn &&
          booleanPointInPolygon([lon, lat], realDistrictFeature)
        ) {
          return 1;
        }
        if (
          buffer5kmGeoFeature &&
          booleanPointInPolygon([lon, lat], buffer5kmGeoFeature)
        ) {
          return 2;
        }
        return 0;
      }

      if (isInsidePolygon(lat, lon, fallbackPolygon)) return 1;
      if (distanceToPolygonKm(lat, lon, fallbackPolygon) <= 5.0) return 2;
      return 0;
    },
    [
      buffer5kmBbox,
      districtBbox,
      realDistrictFeature,
      buffer5kmGeoFeature,
      fallbackPolygon,
    ]
  );

  // Unified DEM spatial grid & 8-connected hydraulic BFS flood connectivity engine
  const demZoneMask = useMemo(
    () => buildDemZoneMask(buffer5kmBbox, classifySpatialZone, 256),
    [buffer5kmBbox, classifySpatialZone]
  );

  const demSpatialGrid = useMemo(() => {
    void realTerrariumTick;
    return hydrateDemSpatialGrid(demZoneMask, 12);
  }, [demZoneMask, realTerrariumTick]);

  const normalChannelLevelM = district.riverBaselineM + 1.0;

  // Sync district-specific national calibration defaults & local field validation points
  useEffect(() => {
    setDatumOffsetM(0);
    setUseForecastScenario(false);
    setShowHandOverlay(hydroProfile.isPluvialFocus);
    setSatBaselineMode(hydroProfile.recommendedBaselineMode);
    setFieldPoints(loadFieldValidationPoints(district.id));
  }, [district.id, hydroProfile.recommendedBaselineMode, hydroProfile.isPluvialFocus]);

  const handleCustomDemUpload = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      setCustomDemError(null);
      setCustomDemBusy(true);
      try {
        const parsed = await parseCustomGeoTiffDem(file);
        setCustomDemOverride(parsed);
        setCustomDemMeta(parsed);
        scheduleTerrariumTick();
      } catch (err) {
        setCustomDemError(
          err instanceof Error
            ? err.message
            : 'No se pudo leer el archivo GeoTIFF.'
        );
      } finally {
        setCustomDemBusy(false);
      }
    },
    [scheduleTerrariumTick]
  );

  const handleClearCustomDem = useCallback(() => {
    clearCustomDemOverride();
    setCustomDemMeta(null);
    setCustomDemError(null);
    scheduleTerrariumTick();
  }, [scheduleTerrariumTick]);

  // Estimate 14-day projected water stage rise from GloFAS / GEOGLOWS discharge ratio
  // Uses floodplain-attenuated Manning power law: Δh = h_eff * ((Qpeak / Qnow)^beta - 1)
  // calibrated by regional biome & active river column depth (not a flat constant).
  const forecastProjection = useMemo(() => {
    const glCurr = liveHydro?.glofasDischargeM3s;
    const glPeak = liveHydro?.glofasForecastPeakM3s;
    const glPeakMax = liveHydro?.glofasForecastPeakMaxM3s;
    const geoCurr = liveHydro?.geoglowsCurrentAvgM3s;
    const geoPeak = liveHydro?.geoglowsForecastPeakAvgM3s;
    const dmhLevel = liveHydro?.dmhLevelM;

    let sourceName = '';
    let sourceLabel = '';
    let peakDate: string | null = null;
    let ratio = 1;
    let maxRatio: number | null = null;

    if (glCurr && glCurr > 5 && glPeak && glPeak > 5) {
      ratio = glPeak / glCurr;
      maxRatio =
        glPeakMax && glPeakMax > glCurr ? glPeakMax / glCurr : null;
      peakDate = liveHydro?.glofasForecastPeakDate ?? null;
      sourceName = 'GloFAS v4';
      sourceLabel = `GloFAS (${Math.round(glCurr).toLocaleString('es-PY')} → ${Math.round(glPeak).toLocaleString('es-PY')} m³/s${
        peakDate ? ` · pico ${peakDate}` : ''
      })`;
    } else if (
      geoCurr &&
      geoCurr >= 5 &&
      geoPeak &&
      geoPeak >= 5 &&
      geoPeak / geoCurr <= 6
    ) {
      // Guard against tiny urban drainage snaps (e.g. Asunción GEOGLOWS 0.1 → 29.9 m³/s)
      ratio = geoPeak / geoCurr;
      peakDate = liveHydro?.geoglowsForecastPeakDate ?? null;
      sourceName = 'GEOGLOWS v2';
      sourceLabel = `GEOGLOWS (${geoCurr.toFixed(1)} → ${geoPeak.toFixed(1)} m³/s${
        peakDate ? ` · pico ${peakDate}` : ''
      })`;
    }

    if (!sourceName) {
      return {
        available: false,
        deltaM: 0,
        deltaMaxM: null as number | null,
        ratio: 1,
        pctChange: 0,
        trend: 'flat' as 'rising' | 'flat' | 'falling',
        peakDate: null as string | null,
        sourceName: '',
        sourceLabel: '',
        formulaNote: '',
      };
    }

    // Region-calibrated Manning exponent (wide-channel theoretical max is 3/5 = 0.60)
    // and active hydraulic depth h_eff (m) above effective bed/low-water datum.
    let exponent = 0.55;
    let effectiveDepthM = 6.0;
    const validGauge =
      typeof dmhLevel === 'number' && Number.isFinite(dmhLevel) && dmhLevel > 0;
    if (hydroProfile.region === 'river-plains') {
      exponent = 0.55;
      effectiveDepthM = validGauge
        ? Math.max(4.5, Math.min(11.0, dmhLevel + 1.6))
        : 6.5;
    } else if (hydroProfile.region === 'wetland-chaco') {
      exponent = 0.5;
      effectiveDepthM = validGauge
        ? Math.max(4.5, Math.min(9.5, dmhLevel + 1.4))
        : 5.5;
    } else if (hydroProfile.region === 'parana-ravine') {
      exponent = 0.58;
      effectiveDepthM = validGauge
        ? Math.max(5.0, Math.min(12.0, dmhLevel + 1.8))
        : 6.5;
    } else {
      exponent = 0.5;
      effectiveDepthM = 2.8;
    }

    const pctChange = (ratio - 1) * 100;
    const trend: 'rising' | 'flat' | 'falling' =
      ratio > 1.01 ? 'rising' : ratio < 0.99 ? 'falling' : 'flat';

    const rawDelta =
      ratio > 1.01
        ? effectiveDepthM * (Math.pow(ratio, exponent) - 1)
        : 0;
    const deltaM = Number(Math.max(0, Math.min(4.5, rawDelta)).toFixed(2));

    const deltaMaxM =
      maxRatio && maxRatio > 1.01
        ? Number(
            Math.max(
              deltaM,
              Math.min(5.0, effectiveDepthM * (Math.pow(maxRatio, exponent) - 1))
            ).toFixed(2)
          )
        : null;

    const formulaNote = `Manning ajustado: h_eff=${effectiveDepthM.toFixed(1)} m, β=${exponent.toFixed(2)} (${hydroProfile.regionLabel})`;

    return {
      available: true,
      deltaM,
      deltaMaxM,
      ratio,
      pctChange,
      trend,
      peakDate,
      sourceName,
      sourceLabel,
      formulaNote,
    };
  }, [
    liveHydro?.glofasDischargeM3s,
    liveHydro?.glofasForecastPeakM3s,
    liveHydro?.glofasForecastPeakDate,
    liveHydro?.glofasForecastPeakMaxM3s,
    liveHydro?.geoglowsCurrentAvgM3s,
    liveHydro?.geoglowsForecastPeakAvgM3s,
    liveHydro?.geoglowsForecastPeakDate,
    liveHydro?.dmhLevelM,
    hydroProfile.region,
    hydroProfile.regionLabel,
  ]);

  const applyRegionalPreset = useCallback(() => {
    setSatSensorMode(hydroProfile.recommendedSensorMode);
    setActiveS2Index(hydroProfile.recommendedS2Index);
    setActiveS1Method(hydroProfile.recommendedS1Method);
    setActiveMndwiThreshold(hydroProfile.recommendedMndwiThreshold);
    setSatBaselineMode(hydroProfile.recommendedBaselineMode);
    setUseRiverSlope(hydroProfile.slopeDirection !== 'flat');
  }, [
    hydroProfile,
    setSatSensorMode,
    setActiveS2Index,
    setActiveS1Method,
    setActiveMndwiThreshold,
  ]);

  const activeDistrictDefenses = useMemo(
    () => COASTAL_DEFENSES.filter((d) => d.districtIds.includes(district.id)),
    [district.id]
  );

  const defenseBarrierArr = useMemo(
    () =>
      showCoastalDefenses && activeDistrictDefenses.length > 0
        ? rasterizeCoastalDefensesToGrid(
            demSpatialGrid,
            activeDistrictDefenses,
            district.riverBaselineM
          )
        : null,
    [
      showCoastalDefenses,
      activeDistrictDefenses,
      demSpatialGrid,
      district.riverBaselineM,
    ]
  );

  // Current water level — NEVER mutated by the 14-day forecast toggle so current floodwater stays blue
  const bfsTargetWaterM = useMemo(() => {
    const dmhLevel = liveHydro?.dmhEstimatedWaterMsnm;
    const dmhPlausibleForDistrict =
      typeof dmhLevel === 'number' &&
      Number.isFinite(dmhLevel) &&
      dmhLevel >= district.minElevM - 1.0 &&
      Math.abs(dmhLevel - district.riverBaselineM) <= 18.0;

    // Follow manual cota hídrica slider 1:1 whenever moved away from the district default
    const baseLevel =
      Math.abs(riverBaselineM - district.riverBaselineM) > 0.05
        ? riverBaselineM
        : dmhPlausibleForDistrict
          ? dmhLevel!
          : district.riverBaselineM + 6.0;
    return baseLevel + datumOffsetM;
  }, [
    liveHydro?.dmhEstimatedWaterMsnm,
    district.minElevM,
    district.riverBaselineM,
    riverBaselineM,
    datumOffsetM,
  ]);

  const projectedBfsTargetWaterM = useMemo(
    () =>
      forecastProjection.available && forecastProjection.deltaM > 0
        ? bfsTargetWaterM + forecastProjection.deltaM
        : bfsTargetWaterM,
    [bfsTargetWaterM, forecastProjection.available, forecastProjection.deltaM]
  );

  const bfsExtraSeeds = useMemo(
    () => getDistrictAutoRiverSeeds(district),
    [district]
  );

  const bfsFloodResult = useMemo<HydraulicFloodBfsResult>(
    () =>
      runHydraulicFloodBfs(
        demSpatialGrid,
        bfsTargetWaterM,
        normalChannelLevelM,
        bfsExtraSeeds,
        {
          targetLevelAt: buildRiverSlopeTargetFn(
            district,
            bfsTargetWaterM,
            useRiverSlope
          ),
          defenseBarrierArr,
          computeHand: true,
        }
      ),
    [
      demSpatialGrid,
      bfsTargetWaterM,
      normalChannelLevelM,
      bfsExtraSeeds,
      district,
      useRiverSlope,
      defenseBarrierArr,
    ]
  );

  const isForecastLayerActive =
    useForecastScenario &&
    forecastProjection.available &&
    forecastProjection.deltaM > 0.01;

  // Separate BFS run for the 14-day projected stage so delta cells render in a distinct orange layer
  const projectedBfsResult = useMemo<HydraulicFloodBfsResult | null>(() => {
    if (!isForecastLayerActive || !bfsFloodResult.realDemReady) return null;
    return runHydraulicFloodBfs(
      demSpatialGrid,
      projectedBfsTargetWaterM,
      normalChannelLevelM,
      bfsExtraSeeds,
      {
        targetLevelAt: buildRiverSlopeTargetFn(
          district,
          projectedBfsTargetWaterM,
          useRiverSlope
        ),
        defenseBarrierArr,
        computeHand: false,
      }
    );
  }, [
    isForecastLayerActive,
    bfsFloodResult.realDemReady,
    demSpatialGrid,
    projectedBfsTargetWaterM,
    normalChannelLevelM,
    bfsExtraSeeds,
    district,
    useRiverSlope,
    defenseBarrierArr,
  ]);

  // Exact cell-by-cell additional projected flood area (district + 5 km buffer, pan/zoom invariant)
  const projectedDeltaStats = useMemo(() => {
    if (!projectedBfsResult || !projectedBfsResult.realDemReady) {
      return {deltaDistrictKm2: 0, deltaBuffer5kmKm2: 0, deltaTotalKm2: 0};
    }
    const {cols, rows, zoneArr, slopeArr, cellAreaKm2Arr} =
      projectedBfsResult.grid;
    const baseState = bfsFloodResult.stateArr;
    const projState = projectedBfsResult.stateArr;
    let deltaDistrictKm2 = 0;
    let deltaBuffer5kmKm2 = 0;
    for (let gy = 0; gy < rows; gy++) {
      const cellArea = cellAreaKm2Arr[gy];
      const rowOff = gy * cols;
      for (let gx = 0; gx < cols; gx++) {
        const idx = rowOff + gx;
        const zone = zoneArr[idx];
        if (zone === 0) continue;
        const ps = projState[idx];
        const bs = baseState[idx];
        if ((ps === 1 || ps === 2) && bs !== 1 && bs !== 2 && slopeArr[idx] <= 10.0) {
          if (zone === 1) deltaDistrictKm2 += cellArea;
          else deltaBuffer5kmKm2 += cellArea;
        }
      }
    }
    return {
      deltaDistrictKm2,
      deltaBuffer5kmKm2,
      deltaTotalKm2: deltaDistrictKm2 + deltaBuffer5kmKm2,
    };
  }, [bfsFloodResult, projectedBfsResult]);

  const fieldValidationStats = useMemo(
    () =>
      computeFieldValidationStats(fieldPoints, (lat, lon) => {
        const bfsHit =
          useConnectedBfs && bfsFloodResult.realDemReady
            ? sampleHydraulicBfsAtLatLon(bfsFloodResult, lat, lon)?.connected === true
            : false;
        const satHit =
          showSatelliteWater && sentinelWaterLayerRef.current
            ? sentinelWaterLayerRef.current.sampleWaterAtLatLon(lat, lon)?.detected === true
            : false;
        return bfsHit || satHit;
      }),
    [fieldPoints, useConnectedBfs, bfsFloodResult, showSatelliteWater, satMetrics]
  );

  const addFieldValidationPoint = useCallback(
    (lat: number, lon: number, status: 'inundado' | 'seco', label: string) => {
      const next: FieldValidationPoint = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        lat,
        lon,
        status,
        label,
        createdAt: new Date().toISOString(),
      };
      setFieldPoints((prev) => {
        const updated = [next, ...prev].slice(0, 200);
        saveFieldValidationPoints(district.id, updated);
        return updated;
      });
    },
    [district.id]
  );

  const removeFieldValidationPoint = useCallback(
    (pointId: string) => {
      setFieldPoints((prev) => {
        const updated = prev.filter((p) => p.id !== pointId);
        saveFieldValidationPoints(district.id, updated);
        return updated;
      });
    },
    [district.id]
  );

  const clearFieldValidationPoints = useCallback(() => {
    setFieldPoints([]);
    saveFieldValidationPoints(district.id, []);
  }, [district.id]);

  const sentinelSpatialMask = useMemo<SentinelSpatialMask>(
    () => ({
      key: `${district.id}:${realDistrictFeature ? 'geo' : 'fb'}:${
        aoiDemReadyKey === district.id ? 'dem' : 'nodem'
      }:${bfsFloodResult.realDemReady ? 'bfs' : 'nobfs'}:${bfsTargetWaterM.toFixed(2)}:${
        bfsFloodResult.slopeActive ? 'slp' : 'flt'
      }:${bfsFloodResult.defenseCellsCount}`,
      boundaryKey: `${district.id}:${realDistrictFeature ? 'geo' : 'fb'}`,
      buffer5kmBbox,
      classifyPoint: classifySpatialZone,
      isGentleSlope: (lat: number, lon: number) => {
        const s = sampleCachedTerrariumElevation(lat, lon, 12);
        return !s || s.slopeDeg <= 8.0;
      },
      sampleSrtm: (lat: number, lon: number) =>
        sampleCachedTerrariumElevation(lat, lon, 12),
      isBfsFlooded: bfsFloodResult.realDemReady
        ? (lat: number, lon: number) =>
            sampleHydraulicBfsAtLatLon(bfsFloodResult, lat, lon)?.state === 2
        : undefined,
      maxRiverSurgeElevM: Math.max(
        district.riverBaselineM + 10.0,
        bfsTargetWaterM + 8.0
      ),
    }),
    [
      district.id,
      district.riverBaselineM,
      realDistrictFeature,
      aoiDemReadyKey,
      bfsTargetWaterM,
      bfsFloodResult,
      buffer5kmBbox,
      classifySpatialZone,
    ]
  );

  // Preload zoom-12 Terrarium SRTM tiles for district + 5 km buffer & active AOI
  useEffect(() => {
    let alive = true;
    const [west, south, east, north] = activeBbox;
    const [bw, bs, be, bn] = buffer5kmBbox;
    const unionSouth = Math.min(south, bs);
    const unionNorth = Math.max(north, bn);
    const unionWest = Math.min(west, bw);
    const unionEast = Math.max(east, be);
    const citySouth = Math.max(unionSouth, district.lat - 0.14);
    const cityNorth = Math.min(unionNorth, district.lat + 0.14);
    const cityWest = Math.max(unionWest, district.lon - 0.14);
    const cityEast = Math.min(unionEast, district.lon + 0.14);
    Promise.all([
      prefetchTerrariumBounds(citySouth, cityNorth, cityWest, cityEast, 12),
      prefetchTerrariumBounds(unionSouth, unionNorth, unionWest, unionEast, 12),
    ]).then(([c1, c2]) => {
      if (!alive) return;
      if (c1 + c2 > 0) {
        scheduleTerrariumTick();
      }
      setAoiDemReadyKey(district.id);
    });
    return () => {
      alive = false;
    };
  }, [activeBbox, buffer5kmBbox, district.id, district.lat, district.lon, scheduleTerrariumTick]);

  // Recreate Leaflet map cleanly whenever tab becomes visible or layout mode toggles
  useEffect(() => {
    if (!isVisible) {
      setOpenMapMenu(null);
      setIsMapFullscreen(false);
      return;
    }
    const container = mapContainerRef.current;
    if (!container) return;

    let cancelled = false;
    let initRafId = 0;
    let resizeRafId = 0;
    let resizeObs: ResizeObserver | null = null;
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
        center: saved ? saved.center : [mapCenterLat, mapCenterLon],
        zoom: saved ? saved.zoom : 12,
        zoomControl: true,
        attributionControl: true,
        fadeAnimation: false,
      });

      const baseLayer: L.TileLayer | null = null;

      const terrariumLayer = new TerrariumOverlayLayer(
        {
          renderMode,
          riverBaselineM,
          districtDatumM: district.riverBaselineM,
          contourIntervalM,
          showHillshade,
          showContours,
          highlightSafeZones,
          useConnectedBfs,
          showHandOverlay,
          customDemKey: customDemMeta ? customDemMeta.fileName : '',
          bfsResult: bfsFloodResult,
          minElevM: district.minElevM,
          maxElevM: district.maxElevM,
          baseOpacity: overlayOpacity,
        },
        {
          opacity: 1,
          maxNativeZoom: 13,
          maxZoom: 18,
          minZoom: 5,
          zIndex: 250,
        },
        () => scheduleTerrariumTick()
      ).addTo(map);

      const forecastLayer = new ForecastFloodOverlayLayer(
        {
          enabled: isForecastLayerActive,
          baseBfsResult: bfsFloodResult,
          projectedBfsResult,
        },
        {
          opacity: 0.85,
          maxNativeZoom: 13,
          maxZoom: 18,
          minZoom: 5,
          zIndex: 275,
        }
      ).addTo(map);

      const sentinelWaterLayer = new SentinelWaterOverlayLayer(
        {
          enabled: showSatelliteWater,
          viewMode: satWaterMode,
          sensorMode: satSensorMode,
          s2Index: activeS2Index,
          s1Method: activeS1Method,
          mndwiThreshold: activeMndwiThreshold,
          sarDbThreshold: activeSarDbThreshold,
          sdwiThreshold: activeSdwiThreshold,
          otsuBiasDb: activeOtsuBiasDb,
          novItems: s2Scenes?.baselineItems ?? s2Scenes?.novemberItems ?? [],
          curItems: s2Scenes?.currentItems ?? [],
          fallbackCurItems: s2Scenes?.fallbackClearCurItems ?? [],
          s1BaseItems: s2Scenes?.s1BaselineItems ?? [],
          s1CurItems: s2Scenes?.s1CurrentItems ?? [],
          jrcItems: s2Scenes?.jrcItems ?? [],
          spatialMask: sentinelSpatialMask,
        },
        {
          opacity: 0.88,
          zIndex: 310,
          keepBuffer: 4,
        },
        (metrics) => setSatMetrics(metrics)
      ).addTo(map);

      const vectorGroup = L.layerGroup().addTo(map);
      const buildingsRenderer = L.canvas({padding: 0.35});
      const buildingsGroup = L.layerGroup().addTo(map);
      const markerGroup = L.layerGroup().addTo(map);
      const sheltersGroup = L.layerGroup().addTo(map);
      const defensesGroup = L.layerGroup().addTo(map);
      const fieldValGroup = L.layerGroup().addTo(map);
      const selectionGroup = L.layerGroup().addTo(map);

      leafletMapRef.current = map;
      basemapLayerRef.current = baseLayer;
      terrariumLayerRef.current = terrariumLayer;
      forecastLayerRef.current = forecastLayer;
      sentinelWaterLayerRef.current = sentinelWaterLayer;
      vectorGroupRef.current = vectorGroup;
      buildingsRendererRef.current = buildingsRenderer;
      buildingsGroupRef.current = buildingsGroup;
      markerLayerRef.current = markerGroup;
      sheltersLayerRef.current = sheltersGroup;
      defensesLayerRef.current = defensesGroup;
      fieldValLayerRef.current = fieldValGroup;
      selectionLayerRef.current = selectionGroup;

      if (!saved || pendingFitRef.current) {
        const [west, south, east, north] = activeBboxRef.current;
        pendingFitRef.current = false;
        map.fitBounds(
          [
            [south, west],
            [north, east],
          ],
          {padding: [20, 20], maxZoom: 14, animate: false}
        );
      }

      resizeObs = new ResizeObserver(() => {
        if (resizeRafId) cancelAnimationFrame(resizeRafId);
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = 0;
          const el = mapContainerRef.current;
          if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
          try {
            map?.invalidateSize({animate: false, pan: false});
          } catch {
            /* ignore detached map */
          }
        });
      });
      resizeObs.observe(container);

      setMapVersion((v) => v + 1);
    };

    mountFreshMap();

    return () => {
      cancelled = true;
      if (initRafId) cancelAnimationFrame(initRafId);
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      resizeObs?.disconnect();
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
      leafletMapRef.current = null;
      basemapLayerRef.current = null;
      terrariumLayerRef.current = null;
      forecastLayerRef.current = null;
      sentinelWaterLayerRef.current = null;
      vectorGroupRef.current = null;
      buildingsRendererRef.current = null;
      buildingsGroupRef.current = null;
      markerLayerRef.current = null;
      sheltersLayerRef.current = null;
      defensesLayerRef.current = null;
      fieldValLayerRef.current = null;
      selectionLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVisible, simplified]);

  // Switch basemap tiles cleanly
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;
    if (basemapLayerRef.current) {
      map.removeLayer(basemapLayerRef.current);
    }
    const cfg = BASEMAP_SOURCES[basemap];
    const nextLayer = L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      opacity: 1,
      zIndex: 100,
    }).addTo(map);
    nextLayer.bringToBack();
    basemapLayerRef.current = nextLayer;
  }, [basemap, mapVersion]);

  // Render imported shelters overlay on main map
  useEffect(() => {
    const group = sheltersLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showSheltersOverlay || shelters.length === 0) return;

    for (const s of shelters) {
      if (s.lat === null || s.lon === null) continue;
      const color =
        s.zoneStatus === 'segura'
          ? '#059669'
          : s.zoneStatus === 'riesgosa'
            ? '#d97706'
            : '#dc2626';

      const marker = L.circleMarker([s.lat, s.lon], {
        radius: 7,
        color: '#ffffff',
        weight: 2,
        fillColor: color,
        fillOpacity: 0.95,
      });

      marker.bindPopup(`
        <div class="map-popup-root" style="min-width: 196px;">
          <div class="map-popup-title">${s.name.replace(/</g, '&lt;')}</div>
          <div class="map-popup-badge" style="background: ${color};">
            ${s.zoneLabel}
          </div>
          <div class="map-popup-meta">
            <strong>Cota:</strong> ${s.elevM !== null ? `${s.elevM.toFixed(1)} m` : 'S/D'} (${s.heightAboveRiverM !== null ? `${s.heightAboveRiverM >= 0 ? '+' : ''}${s.heightAboveRiverM.toFixed(1)} m s/río` : 'S/D'})
          </div>
          ${s.capacityPeople !== null ? `<div class="map-popup-meta"><strong>Capacidad:</strong> ${s.capacityPeople.toLocaleString('es-PY')} pers.</div>` : ''}
        </div>
      `);
      marker.addTo(group);
    }
  }, [shelters, showSheltersOverlay, mapVersion]);

  // Render approximate coastal defense reference axes (with explicit disclaimer)
  useEffect(() => {
    const group = defensesLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (!showCoastalDefenses || activeDistrictDefenses.length === 0) return;

    for (const def of activeDistrictDefenses) {
      if (def.segments.length === 0) continue;
      const crestMsnm = district.riverBaselineM + def.approxCrestAboveDatumM;
      const line = L.polyline(def.segments, {
        color: '#f59e0b',
        weight: 4,
        opacity: 0.92,
        dashArray: def.approximate ? '8 5' : undefined,
      });
      line.bindPopup(`
        <div class="map-popup-root" style="min-width: 224px;">
          <div class="map-popup-title">${def.name.replace(/</g, '&lt;')}</div>
          <div class="map-popup-badge" style="background: ${def.approximate ? '#d97706' : '#b45309'};">
            ${def.statusLabel}
          </div>
          <div class="map-popup-meta">
            <strong>Cresta aprox.:</strong> ${crestMsnm.toFixed(1)} m s.n.m. (+${def.approxCrestAboveDatumM.toFixed(1)} m s/base) · ${def.segments.length} tramo${def.segments.length === 1 ? '' : 's'}
          </div>
          <div class="map-popup-meta" style="margin-top: 4px; color:#b45309;">
            ${def.sourceNote.replace(/</g, '&lt;')}
          </div>
        </div>
      `);
      line.addTo(group);
    }
  }, [showCoastalDefenses, activeDistrictDefenses, district.riverBaselineM, mapVersion]);

  // Render local field validation points
  useEffect(() => {
    const group = fieldValLayerRef.current;
    if (!group) return;
    group.clearLayers();
    for (const pt of fieldPoints) {
      const isFlood = pt.status === 'inundado';
      const marker = L.circleMarker([pt.lat, pt.lon], {
        radius: 6.5,
        color: '#ffffff',
        weight: 2,
        fillColor: isFlood ? '#2563eb' : '#64748b',
        fillOpacity: 0.96,
      });
      marker.bindPopup(`
        <div class="map-popup-root" style="min-width: 176px;">
          <div class="map-popup-title">${pt.label.replace(/</g, '&lt;')}</div>
          <div class="map-popup-badge" style="background: ${isFlood ? '#F26419' : '#6e6e73'};">
            Campo · ${isFlood ? 'Inundado' : 'Seco'}
          </div>
          <div class="map-popup-meta" style="font-family: var(--font-mono); font-size: 11px;">
            ${pt.lat.toFixed(4)}, ${pt.lon.toFixed(4)}
          </div>
        </div>
      `);
      marker.addTo(group);
    }
  }, [fieldPoints, mapVersion]);

  // Update Terrarium SRTM / Flood-Risk raster overlay styling & opacity
  useEffect(() => {
    const layer = terrariumLayerRef.current;
    if (!layer) return;
    layer.setOpacity(1);
    layer.updateConfig({
      renderMode,
      riverBaselineM,
      districtDatumM: district.riverBaselineM,
      contourIntervalM,
      showHillshade,
      showContours,
      highlightSafeZones,
      useConnectedBfs,
      showHandOverlay,
      customDemKey: customDemMeta ? customDemMeta.fileName : '',
      bfsResult: bfsFloodResult,
      minElevM: district.minElevM,
      maxElevM: district.maxElevM,
      baseOpacity: overlayOpacity,
    });
  }, [
    overlayOpacity,
    renderMode,
    riverBaselineM,
    district.riverBaselineM,
    contourIntervalM,
    showHillshade,
    showContours,
    highlightSafeZones,
    useConnectedBfs,
    showHandOverlay,
    customDemMeta,
    bfsFloodResult,
    district.minElevM,
    district.maxElevM,
    mapVersion,
  ]);

  // Update dedicated coral-orange 14-day projected flood expansion layer
  useEffect(() => {
    const fLayer = forecastLayerRef.current;
    if (!fLayer) return;
    fLayer.updateConfig({
      enabled: isForecastLayerActive,
      baseBfsResult: bfsFloodResult,
      projectedBfsResult,
    });
  }, [isForecastLayerActive, bfsFloodResult, projectedBfsResult, mapVersion]);

  // Fetch Copernicus Sentinel-2 L2A & Sentinel-1 RTC scenes for active district
  useEffect(() => {
    if (!showSatelliteWater) return;
    let active = true;
    const ctrl = new AbortController();
    setS2Scenes(null);
    setS2ScenesLoading(true);
    fetch(
      apiUrl(
        `/api/geo/s2-scenes?lat=${mapCenterLat.toFixed(3)}&lon=${mapCenterLon.toFixed(3)}&baseline=${satBaselineMode}`
      ),
      {signal: ctrl.signal}
    )
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP error'))))
      .then((data: S2WaterScenesResponse) => {
        if (!active) return;
        setS2Scenes(data);
      })
      .catch((err) => {
        if (!active || (err instanceof DOMException && err.name === 'AbortError')) return;
        setS2Scenes(null);
      })
      .finally(() => {
        if (active) setS2ScenesLoading(false);
      });
    return () => {
      active = false;
      ctrl.abort();
    };
  }, [showSatelliteWater, mapCenterLat, mapCenterLon, satBaselineMode]);

  // Update Sentinel-1 / Sentinel-2 + JRC GSW water comparison layer
  useEffect(() => {
    const layer = sentinelWaterLayerRef.current;
    if (!layer) return;
    layer.updateConfig({
      enabled: showSatelliteWater,
      viewMode: satWaterMode,
      sensorMode: satSensorMode,
      s2Index: activeS2Index,
      s1Method: activeS1Method,
      mndwiThreshold: activeMndwiThreshold,
      sarDbThreshold: activeSarDbThreshold,
      sdwiThreshold: activeSdwiThreshold,
      otsuBiasDb: activeOtsuBiasDb,
      novItems: s2Scenes?.baselineItems ?? s2Scenes?.novemberItems ?? [],
      curItems: s2Scenes?.currentItems ?? [],
      fallbackCurItems: s2Scenes?.fallbackClearCurItems ?? [],
      s1BaseItems: s2Scenes?.s1BaselineItems ?? [],
      s1CurItems: s2Scenes?.s1CurrentItems ?? [],
      jrcItems: s2Scenes?.jrcItems ?? [],
      spatialMask: sentinelSpatialMask,
    });
  }, [
    showSatelliteWater,
    satWaterMode,
    satSensorMode,
    activeS2Index,
    activeS1Method,
    activeMndwiThreshold,
    activeSarDbThreshold,
    activeSdwiThreshold,
    activeOtsuBiasDb,
    s2Scenes,
    sentinelSpatialMask,
    mapVersion,
  ]);

  // Emit satellite telemetry snapshot up for header CSV export
  useEffect(() => {
    if (!onSatelliteTelemetryChange) return;
    const s2IdxTag = activeS2Index.toUpperCase();
    const s1Tag =
      activeS1Method === 'sdwi-log'
        ? 'SDWI log'
        : activeS1Method === 'vv-otsu'
          ? 'VV Otsu'
          : 'VV/VH';
    const sensorLabel =
      satSensorMode === 's2-mndwi'
        ? `Sentinel-2 L2A (${s2IdxTag} + QA SCL) + JRC GSW`
        : satSensorMode === 's1-sar'
          ? `Sentinel-1 RTC (SAR ${s1Tag}) + JRC GSW + NASA SRTM`
          : `Fusión Sentinel-1 (${s1Tag}) + Sentinel-2 (${s2IdxTag}) + JRC GSW`;
    const baseItems = s2Scenes?.baselineItems ?? s2Scenes?.novemberItems ?? [];
    const curItems = s2Scenes?.currentItems ?? [];
    const s1Base = s2Scenes?.s1BaselineItems ?? [];
    const s1Cur = s2Scenes?.s1CurrentItems ?? [];
    onSatelliteTelemetryChange({
      sensorMode: satSensorMode,
      s2Index: activeS2Index,
      s1Method: activeS1Method,
      otsuThresholdDb: satMetrics?.otsuThresholdDb ?? null,
      sensorLabel,
      sourceLabel:
        s2Scenes?.source ??
        'Copernicus Sentinel-1 RTC (VV/VH/SDWI), Sentinel-2 L2A & JRC GSW',
      baselineWindowLabel:
        s2Scenes?.baselineWindowLabel ?? 'Últimos 12 meses (-12m)',
      baselineSceneIds: baseItems.map((i) => i.id),
      baselineDate: s2Scenes?.baselineDate ?? s2Scenes?.novemberDate ?? null,
      baselineCloudPct:
        s2Scenes?.baselineCloudPct ?? s2Scenes?.novemberCloudPct ?? null,
      currentSceneIds: curItems.map((i) => i.id),
      currentDate: s2Scenes?.currentDate ?? null,
      currentCloudPct: s2Scenes?.currentCloudPct ?? null,
      s1BaselineSceneIds: s1Base.map((i) => i.id),
      s1BaselineDate: s2Scenes?.s1BaselineDate ?? null,
      s1CurrentSceneIds: s1Cur.map((i) => i.id),
      s1CurrentDate: s2Scenes?.s1CurrentDate ?? null,
      mndwiThreshold: activeMndwiThreshold,
      sarDbThreshold: activeSarDbThreshold,
      baseValidPct: satMetrics?.baseValidPct ?? null,
      curValidPct: satMetrics?.curValidPct ?? null,
      comparablePct: satMetrics?.comparablePct ?? null,
      lowCoverageWarning: satMetrics?.lowCoverageWarning ?? false,
      baseWaterKm2: satMetrics?.baseWaterKm2 ?? null,
      curWaterKm2: satMetrics?.curWaterKm2 ?? null,
      newExpansionKm2: satMetrics?.newExpansionKm2 ?? null,
      deltaAreaKm2: satMetrics?.deltaAreaKm2 ?? null,
      deltaAreaPct: satMetrics?.deltaAreaPct ?? null,
    });
  }, [
    onSatelliteTelemetryChange,
    satSensorMode,
    activeS2Index,
    activeS1Method,
    s2Scenes,
    activeMndwiThreshold,
    activeSarDbThreshold,
    satMetrics,
  ]);

  // Update vector boundaries, buffer, transect line, and housing polygons
  useEffect(() => {
    const map = leafletMapRef.current;
    const vectorGroup = vectorGroupRef.current;
    if (!map || !vectorGroup) return;

    vectorGroup.clearLayers();

    if (isGaul) {
      if (realDistrictFeature) {
        L.geoJSON(realDistrictFeature, {
          style: {
            color: '#0284c7',
            weight: 2.5,
            opacity: 0.95,
            fillColor: '#0ea5e9',
            fillOpacity: 0.04,
          },
        }).addTo(vectorGroup);
      } else {
        const latLngs = fallbackPolygon.map(
          (p) => [p.lat, p.lon] as [number, number]
        );
        L.polygon(latLngs, {
          color: '#0284c7',
          weight: 2,
          dashArray: '4 4',
          fillOpacity: 0.04,
        }).addTo(vectorGroup);
      }
    }

    if (bufferGeoFeature) {
      L.geoJSON(bufferGeoFeature, {
        style: {
          color: '#0f172a',
          weight: 2,
          dashArray: '6 4',
          fill: false,
        },
      }).addTo(vectorGroup);
    }

    if (showBarriosLayer && barriosGeoFeatures.length > 0) {
      let selectedLayer: L.Path | null = null;
      L.geoJSON(
        {
          type: 'FeatureCollection',
          features: barriosGeoFeatures,
        } as unknown as GeoJSON.GeoJsonObject,
        {
          style: (feature) => {
            const props = feature?.properties as {claveBar?: string; barrio?: string} | undefined;
            const selProps = selectedBarrio?.properties;
            const isSelected = Boolean(
              selProps &&
                ((props?.claveBar && props.claveBar === selProps.claveBar) ||
                  (!props?.claveBar && props?.barrio === selProps.barrio))
            );
            return isSelected
              ? {
                  color: '#f59e0b',
                  weight: 3,
                  opacity: 0.95,
                  fillColor: '#fbbf24',
                  fillOpacity: 0.16,
                }
              : {
                  color: '#7c3aed',
                  weight: 1.15,
                  opacity: 0.55,
                  dashArray: '3 3',
                  fillColor: '#8b5cf6',
                  fillOpacity: 0.02,
                };
          },
          onEachFeature: (feature, layer) => {
            const props = feature.properties as {barrio?: string; claveBar?: string} | undefined;
            const selProps = selectedBarrio?.properties;
            const isSelected = Boolean(
              selProps &&
                ((props?.claveBar && props.claveBar === selProps.claveBar) ||
                  (!props?.claveBar && props?.barrio === selProps.barrio))
            );
            if (isSelected && 'bringToFront' in layer) {
              selectedLayer = layer as L.Path;
            }
            const nombre = props?.barrio?.trim();
            if (nombre) {
              const safeName = escapeTooltipHtml(formatBarrioLabel(nombre));
              const distText = district.name ? escapeTooltipHtml(district.name) : '';
              const distHtml = distText
                ? `<span class="apple-barrio-tooltip-sub">· ${distText}</span>`
                : '';
              layer.bindTooltip(
                `<span class="apple-barrio-tooltip-dot" aria-hidden="true"></span><span>${safeName}</span>${distHtml}`,
                {
                  sticky: true,
                  direction: 'top',
                  offset: [0, -10],
                  opacity: 1,
                  className: 'apple-barrio-tooltip',
                }
              );
            }
          },
        }
      ).addTo(vectorGroup);
      if (selectedLayer) {
        (selectedLayer as L.Path).bringToFront();
      }
    }

    // West-to-East cross-section reference line across active bounds
    const [west, south, east, north] = activeBbox;
    const midLat = (south + north) / 2;
    const transectLat = midLat + profileLatOffsetKm / 110.78;
    L.polyline(
      [
        [transectLat, west],
        [transectLat, east],
      ],
      {
        color: '#0f172a',
        weight: 1.5,
        dashArray: '5 4',
        opacity: 0.7,
      }
    ).addTo(vectorGroup);
  }, [
    isGaul,
    realDistrictFeature,
    fallbackPolygon,
    bufferGeoFeature,
    showBarriosLayer,
    barriosGeoFeatures,
    selectedBarrio,
    activeBbox,
    profileLatOffsetKm,
    mapVersion,
  ]);

  // Load HDX building footprints ONLY when a barrio is explicitly selected; pause when deselected
  useEffect(() => {
    if (!showPolysOverlay || importedBuildings.length > 0 || !selectedBarrio) {
      buildingsAbortRef.current?.abort();
      buildingsAbortRef.current = null;
      setRealBuildings((prev) => (prev.length === 0 ? prev : []));
      setBuildingsStatus('idle');
      return;
    }

    const barrioKey = `${district.id}:${selectedBarrio.properties?.claveBar || selectedBarrio.properties?.barrio || ''}`;
    const cached = buildingsBoxCacheRef.current.get(barrioKey);
    if (cached) {
      setRealBuildings(cached);
      setBuildingsStatus('ready');
      return;
    }

    if (buildingsAbortRef.current) {
      buildingsAbortRef.current.abort();
    }
    const ctrl = new AbortController();
    buildingsAbortRef.current = ctrl;
    setBuildingsStatus('loading');

    void fetchBuildingsInPolygon(selectedBarrio, {
      limitPerTile: 3000,
      signal: ctrl.signal,
      onSource: setBuildingsSource,
    })
      .then(({buildings, bbox: bBox}) => {
        if (ctrl.signal.aborted) return;
        if (buildingsBoxCacheRef.current.size >= 30) {
          const oldest = buildingsBoxCacheRef.current.keys().next().value;
          if (oldest) buildingsBoxCacheRef.current.delete(oldest);
        }
        buildingsBoxCacheRef.current.set(barrioKey, buildings);
        setRealBuildings(buildings);
        setBuildingsStatus('ready');
        void prefetchTerrariumBounds(bBox[1], bBox[3], bBox[0], bBox[2], 12).then(
          (loaded) => {
            if (loaded > 0) scheduleTerrariumTick();
          }
        );
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setRealBuildings([]);
        setBuildingsStatus('error');
      });

    return () => {
      ctrl.abort();
    };
  }, [
    showPolysOverlay,
    importedBuildings.length,
    selectedBarrio,
    district.id,
    scheduleTerrariumTick,
  ]);

  // Prefetch Terrarium DEM on pan/zoom without fetching buildings (paused until barrio is selected)
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const onMoveEnd = () => {
      setMapZoom(map.getZoom());
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const b = map.getBounds();
        void prefetchTerrariumBounds(
          b.getSouth(),
          b.getNorth(),
          b.getWest(),
          b.getEast(),
          12
        ).then((loaded) => {
          if (loaded > 0) scheduleTerrariumTick();
        });
      }, 220);
    };

    map.on('moveend', onMoveEnd);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      map.off('moveend', onMoveEnd);
    };
  }, [scheduleTerrariumTick, mapVersion]);

  const handleOpenBuildingsUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    setImportError(null);
    setImportProgressLabel(null);

    try {
      const shpFile = fileList.find((f) =>
        f.name.toLowerCase().endsWith('.shp')
      );
      const prjFile = fileList.find((f) =>
        f.name.toLowerCase().endsWith('.prj')
      );
      const textFile =
        fileList.find((f) => {
          const lower = f.name.toLowerCase();
          return (
            lower.endsWith('.geojson') ||
            lower.endsWith('.json') ||
            lower.endsWith('.csv')
          );
        }) ?? (!shpFile ? fileList[0] : undefined);

      let parsed;
      let labelName = '';
      const strictBbox: [number, number, number, number] = [
        activeBbox[0],
        activeBbox[1],
        activeBbox[2],
        activeBbox[3],
      ];

      if (shpFile) {
        labelName = shpFile.name;
        setImportProgressLabel(`Filtrando ${district.name} (0%)...`);
        const prjText = prjFile ? await prjFile.text() : undefined;
        parsed = await parseShapefileBuildings(shpFile, {
          bboxFilter: strictBbox,
          polygonContains: isPointInActiveAoi,
          prjText,
          maxCount: 40000,
          onProgress: (pct) => {
            setImportProgressLabel(`Filtrando ${district.name} (${pct}%)...`);
          },
        });
      } else if (textFile) {
        labelName = textFile.name;
        if (textFile.size > 120 * 1024 * 1024) {
          setImportError(
            'El archivo supera 120 MB en texto. Selecciona el .shp directamente (sin .dbf) o recórtalo al distrito en QGIS/GEE.'
          );
          return;
        }
        const text = await textFile.text();
        parsed = parseOpenBuildingsFile(
          textFile.name,
          text,
          40000,
          strictBbox,
          isPointInActiveAoi
        );
      } else {
        setImportError(
          'Selecciona el archivo .shp (opcionalmente junto con .prj), o un recorte .geojson / .csv.'
        );
        return;
      }

      if (!parsed || parsed.length === 0) {
        setImportError(
          `No se encontraron polígonos dentro de ${district.name} en el archivo seleccionado.`
        );
        return;
      }

      setImportedBuildings(parsed);
      setImportedFileLabel(labelName);
      setShowPolysOverlay(true);

      // Prefetch Terrarium DEM across imported footprints
      let s = 90;
      let n = -90;
      let w = 180;
      let eastB = -180;
      const stride = Math.max(1, Math.floor(parsed.length / 400));
      for (let i = 0; i < parsed.length; i += stride) {
        const pt = parsed[i];
        if (pt.centerLat < s) s = pt.centerLat;
        if (pt.centerLat > n) n = pt.centerLat;
        if (pt.centerLon < w) w = pt.centerLon;
        if (pt.centerLon > eastB) eastB = pt.centerLon;
      }
      if (s < n && w < eastB) {
        const map = leafletMapRef.current;
        map?.fitBounds(
          [
            [s, w],
            [n, eastB],
          ],
          {padding: [20, 20], maxZoom: 14}
        );
        void prefetchTerrariumBounds(s, n, w, eastB, 12).then((loaded) => {
          if (loaded > 0) scheduleTerrariumTick();
        });
      }
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'No se pudo leer el archivo. Formatos compatibles: .shp, .geojson o .csv.'
      );
    } finally {
      setImportProgressLabel(null);
    }
  };

  // Evaluate each real building against real Terrarium SRTM elevation & current riverBaselineM
  const evaluatedBuildings = useMemo(() => {
    const rawList =
      importedBuildings.length > 0
        ? importedBuildings
        : realBuildings.length > 0
          ? realBuildings
          : buildingsStatus === 'error' && mapZoom >= 14
            ? housingPolys2026
            : [];

    const sourceList = rawList.filter((b) =>
      isPointInActiveAoi(b.centerLat, b.centerLon)
    );

    let totalUnits = 0;
    let atRiskCount = 0;
    let atRiskUnits = 0;
    const items = sourceList.map((b) => {
      totalUnits += b.unitsEstimated;
      const real = sampleCachedTerrariumElevation(b.centerLat, b.centerLon, 12);
      const elev = real
        ? real.elevM
        : sampleDistrictElevation(b.centerLat, b.centerLon, district);
      const slope = real
        ? real.slopeDeg
        : sampleDistrictSlopeDeg(b.centerLat, b.centerLon, district);
      const bfsCell = useConnectedBfs
        ? sampleHydraulicBfsAtLatLon(bfsFloodResult, b.centerLat, b.centerLon)
        : null;
      const risk = computeFloodRiskIndex(elev, slope, riverBaselineM, {
        districtDatumM: district.riverBaselineM,
        hydraulicallyConnected: bfsCell ? !bfsCell.isIsolatedDepression : null,
      });
      if (risk.level === 'Crítico' || risk.level === 'Alto') {
        atRiskCount++;
        atRiskUnits += b.unitsEstimated;
      }
      return {
        ...b,
        riskLevel: risk.level,
      };
    });

    return {
      items,
      totalCount: items.length,
      totalUnits,
      atRiskCount,
      atRiskUnits,
      isRealFootprints: importedBuildings.length > 0 || realBuildings.length > 0,
      isImportedOpenBuildings: importedBuildings.length > 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    importedBuildings,
    realBuildings,
    buildingsStatus,
    mapZoom,
    housingPolys2026,
    district,
    riverBaselineM,
    useConnectedBfs,
    bfsFloodResult,
    realTerrariumTick,
    isPointInActiveAoi,
  ]);

  const combinedExposure = useMemo(
    () =>
      computeCombinedDemographicExposure(
        ineStats,
        evaluatedBuildings.totalCount,
        evaluatedBuildings.totalUnits,
        evaluatedBuildings.atRiskUnits
      ),
    [
      ineStats,
      evaluatedBuildings.totalCount,
      evaluatedBuildings.totalUnits,
      evaluatedBuildings.atRiskUnits,
    ]
  );

  // Render building footprints incrementally in rAF chunks via Leaflet Canvas renderer
  useEffect(() => {
    const buildingsGroup = buildingsGroupRef.current;
    const renderer = buildingsRendererRef.current;
    if (!buildingsGroup || !renderer) return;

    buildingsGroup.clearLayers();
    if (!showPolysOverlay || evaluatedBuildings.items.length === 0) return;

    const items = evaluatedBuildings.items;
    const CHUNK_SIZE = 500;
    let idx = 0;
    let rafId = 0;
    let cancelled = false;

    const drawNextChunk = () => {
      if (cancelled) return;
      const end = Math.min(idx + CHUNK_SIZE, items.length);
      for (; idx < end; idx++) {
        const poly = items[idx];
        let color = '#065f46';
        let fillColor = '#00c896';
        let fillOpacity = 0.52;
        if (poly.riskLevel === 'Crítico') {
          color = '#7f1d1d';
          fillColor = '#dc2626';
          fillOpacity = 0.78;
        } else if (poly.riskLevel === 'Alto') {
          color = '#7c2d12';
          fillColor = '#ea580c';
          fillOpacity = 0.72;
        } else if (poly.riskLevel === 'Moderado') {
          color = '#713f12';
          fillColor = '#eab308';
          fillOpacity = 0.62;
        }

        L.polygon(
          poly.vertices.map((v) => [v.lat, v.lon] as [number, number]),
          {
            renderer,
            color,
            weight: 1,
            fillColor,
            fillOpacity,
            interactive: false,
          }
        ).addTo(buildingsGroup);
      }
      if (idx < items.length) {
        rafId = requestAnimationFrame(drawNextChunk);
      }
    };

    drawNextChunk();
    return () => {
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [showPolysOverlay, evaluatedBuildings, mapVersion]);

  // Fit map bounds when district / buffer / AOI changes
  const activeBboxRef = useRef(activeBbox);
  activeBboxRef.current = activeBbox;

  const fitMapToAoi = useCallback(() => {
    const map = leafletMapRef.current;
    const el = mapContainerRef.current;
    if (!map || !el || !isVisibleRef.current || el.clientWidth === 0 || el.clientHeight === 0) {
      pendingFitRef.current = true;
      return;
    }
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) {
      pendingFitRef.current = true;
      return;
    }
    const [west, south, east, north] = activeBbox;
    pendingFitRef.current = false;
    map.fitBounds(
      [
        [south, west],
        [north, east],
      ],
      {padding: [20, 20], maxZoom: 14, animate: true}
    );
  }, [activeBbox]);

  useEffect(() => {
    fitMapToAoi();
  }, [fitMapToAoi]);

  // Handle inspecting a specific coordinate with real Terrarium elevation
  const triggerPointInspection = useCallback(
    async (lat: number, lon: number, label: string, panIfOutside = false) => {
      const map = leafletMapRef.current;
      setSelectedPoint({lat, lon, label});
      setBarrioSelectionActive(true);
      setProfilePopupAnchor(null);
      setClickPopupOpen(true);

      if (map) {
        if (panIfOutside && !map.getBounds().contains([lat, lon])) {
          map.panTo([lat, lon], {animate: true});
        }
        const pt = map.latLngToContainerPoint([lat, lon]);
        setPopupPixel({x: pt.x, y: pt.y});
      }

      const [west, south, east, north] = activeBbox;
      const midLat = (south + north) / 2;
      const halfLatKm = ((north - south) / 2) * 110.78;
      const dyFromCenterKm = (lat - midLat) * 110.78;
      setProfileLatOffsetKm(
        Math.max(-halfLatKm * 0.85, Math.min(halfLatKm * 0.85, dyFromCenterKm))
      );

      const realSample = await sampleRealTerrariumElevation(lat, lon, 12);
      if (realSample) {
        setClickedRealSrtm({
          lat,
          lon,
          elevM: realSample.elevM,
          slopeDeg: realSample.slopeDeg,
        });
      }
    },
    [activeBbox]
  );

  // Map mousemove, click, and move/zoom listeners to keep popup pinned over clicked coordinate
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!map) return;

    const onMouseMove = (e: L.LeafletMouseEvent) => {
      setHoverPoint({
        lat: e.latlng.lat,
        lon: e.latlng.lng,
        label: 'Vista previa de cursor',
      });
    };

    const onMouseOut = () => setHoverPoint(null);

    const onClick = (e: L.LeafletMouseEvent) => {
      void triggerPointInspection(
        e.latlng.lat,
        e.latlng.lng,
        'Punto inspeccionado (clic)'
      );
    };

    const syncPopupPosition = () => {
      if (!clickPopupOpen) return;
      const pt = map.latLngToContainerPoint([selectedPoint.lat, selectedPoint.lon]);
      setPopupPixel({x: pt.x, y: pt.y});
    };

    map.on('mousemove', onMouseMove);
    map.on('mouseout', onMouseOut);
    map.on('click', onClick);
    map.on('move', syncPopupPosition);
    map.on('zoom', syncPopupPosition);

    return () => {
      map.off('mousemove', onMouseMove);
      map.off('mouseout', onMouseOut);
      map.off('click', onClick);
      map.off('move', syncPopupPosition);
      map.off('zoom', syncPopupPosition);
    };
  }, [triggerPointInspection, clickPopupOpen, selectedPoint.lat, selectedPoint.lon, mapVersion]);

  // Render Asunción clickable landmark markers
  useEffect(() => {
    const markerGroup = markerLayerRef.current;
    if (!markerGroup) return;
    markerGroup.clearLayers();

    if (district.id !== 'asuncion') return;

    for (const lm of ASUNCION_LANDMARKS) {
      const marker = L.circleMarker([lm.lat, lm.lon], {
        radius: 5.5,
        color: '#0f172a',
        weight: 1.5,
        fillColor: '#ffffff',
        fillOpacity: 0.95,
      });
      marker.bindTooltip(`${lm.name} (${lm.elevationM} m)`, {
        direction: 'top',
        offset: [0, -6],
      });
      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        void triggerPointInspection(lm.lat, lm.lon, lm.name);
      });
      marker.addTo(markerGroup);
    }
  }, [district.id, triggerPointInspection, mapVersion]);

  // Render active selected crosshair ring on Leaflet
  useEffect(() => {
    const selectionGroup = selectionLayerRef.current;
    if (!selectionGroup) return;
    selectionGroup.clearLayers();

    L.circle([selectedPoint.lat, selectedPoint.lon], {
      radius: 450,
      color: '#0284c7',
      weight: 1.5,
      dashArray: '4 3',
      fillColor: '#0284c7',
      fillOpacity: 0.14,
      interactive: false,
    }).addTo(selectionGroup);

    L.circleMarker([selectedPoint.lat, selectedPoint.lon], {
      radius: 5,
      color: '#ffffff',
      weight: 2,
      fillColor: '#0284c7',
      fillOpacity: 1,
      interactive: false,
    }).addTo(selectionGroup);
  }, [selectedPoint, mapVersion]);

  const inspectPoint = useCallback(
    (pt: InspectedPoint, allowOverride = true) => {
      const cachedReal = sampleCachedTerrariumElevation(pt.lat, pt.lon, 12);
      const useAsyncOverride =
        allowOverride &&
        clickedRealSrtm &&
        Math.abs(clickedRealSrtm.lat - pt.lat) < 0.0001 &&
        Math.abs(clickedRealSrtm.lon - pt.lon) < 0.0001;

      const elev = useAsyncOverride
        ? clickedRealSrtm.elevM
        : cachedReal
          ? cachedReal.elevM
          : sampleDistrictElevation(pt.lat, pt.lon, district);
      const slope = useAsyncOverride
        ? clickedRealSrtm.slopeDeg
        : cachedReal
          ? cachedReal.slopeDeg
          : sampleDistrictSlopeDeg(pt.lat, pt.lon, district);
      const isRealDem = Boolean(useAsyncOverride || cachedReal);

      const bfsCell = useConnectedBfs
        ? sampleHydraulicBfsAtLatLon(bfsFloodResult, pt.lat, pt.lon)
        : null;
      const projBfsCell =
        useConnectedBfs && projectedBfsResult
          ? sampleHydraulicBfsAtLatLon(projectedBfsResult, pt.lat, pt.lon)
          : null;
      const inProjectedExpansion = Boolean(
        projBfsCell?.connected && !bfsCell?.connected
      );
      const zone = getZoneForElevation(elev, riverBaselineM);
      const risk = computeFloodRiskIndex(elev, slope, riverBaselineM, {
        districtDatumM: district.riverBaselineM,
        hydraulicallyConnected: bfsCell ? !bfsCell.isIsolatedDepression : null,
      });

      let inDistrict = isInsidePolygon(pt.lat, pt.lon, fallbackPolygon);
      let distFromDistrictKm = distanceToPolygonKm(
        pt.lat,
        pt.lon,
        fallbackPolygon
      );

      if (realDistrictFeature) {
        inDistrict = booleanPointInPolygon([pt.lon, pt.lat], realDistrictFeature);
        if (inDistrict) {
          distFromDistrictKm = 0;
        } else {
          // Approximate distance to boundary center/vertices using Turf distance
          const coords =
            realDistrictFeature.geometry.type === 'Polygon'
              ? realDistrictFeature.geometry.coordinates[0]
              : realDistrictFeature.geometry.coordinates[0]?.[0] ?? [];
          let minKm = Infinity;
          const step = Math.max(1, Math.floor(coords.length / 40));
          for (let i = 0; i < coords.length; i += step) {
            const dKm = distance([pt.lon, pt.lat], coords[i], {
              units: 'kilometers',
            });
            if (dKm < minKm) minKm = dKm;
          }
          distFromDistrictKm = Number.isFinite(minKm) ? minKm : 0;
        }
      }

      const fact = getInterestingLocationFact(
        elev,
        slope,
        pt.lat,
        pt.lon,
        district,
        inDistrict
      );

      let nearbyPolygons = 0;
      let nearbyAtRiskUnits = 0;
      const probeRadiusKm = evaluatedBuildings.isRealFootprints ? 0.45 : 1.0;
      for (const poly of evaluatedBuildings.items) {
        const d = latLonToOffsetKm(
          poly.centerLat,
          poly.centerLon,
          pt.lat,
          pt.lon
        );
        if (Math.sqrt(d.dxKm * d.dxKm + d.dyKm * d.dyKm) <= probeRadiusKm) {
          nearbyPolygons++;
          if (poly.riskLevel === 'Crítico' || poly.riskLevel === 'Alto') {
            nearbyAtRiskUnits += poly.unitsEstimated;
          }
        }
      }

      const estimatedPopAtRisk = Math.round(
        nearbyAtRiskUnits * combinedExposure.calibratedFactor
      );

      return {
        elev,
        slope,
        isRealDem,
        bfsCell,
        projBfsCell,
        inProjectedExpansion,
        zone,
        risk,
        fact,
        inDistrict,
        distFromDistrictKm,
        nearbyPolygons,
        nearbyAtRiskUnits,
        estimatedPopAtRisk,
      };
    },
    [
      clickedRealSrtm,
      district,
      riverBaselineM,
      useConnectedBfs,
      bfsFloodResult,
      projectedBfsResult,
      fallbackPolygon,
      realDistrictFeature,
      evaluatedBuildings,
      combinedExposure.calibratedFactor,
      realTerrariumTick,
    ]
  );

  const activePoint = hoverPoint ?? selectedPoint;

  const activeInspection = useMemo(
    () => inspectPoint(activePoint, !hoverPoint),
    [inspectPoint, activePoint, hoverPoint]
  );

  const clickedInspection = useMemo(
    () => inspectPoint(selectedPoint, true),
    [inspectPoint, selectedPoint]
  );

  // Compute NEW proximal flooded surface area using ONLY real NASA SRTM Terrarium satellite DEM
  // (excluding normal river channel <= district.riverBaselineM + 1.5m), split into:
  // inside district, outside within 5 km buffer, and combined sum
  const floodSurfaceStats = useMemo(() => {
    const {
      cols,
      rows,
      zoneArr,
      elevArr,
      slopeArr,
      cellAreaKm2Arr,
      districtAreaKm2,
      buffer5kmAreaKm2,
      totalZoneCells,
      validDemZoneCells,
    } = demSpatialGrid;
    const normalRiverLevelM = district.riverBaselineM + 1.5;
    const floodThresholdM = Math.max(normalRiverLevelM + 2.5, riverBaselineM + 2.5);

    let floodedDistrictKm2 = 0;
    let floodedBuffer5kmKm2 = 0;

    for (let gy = 0; gy < rows; gy++) {
      const cellAreaKm2 = cellAreaKm2Arr[gy];
      const rowOff = gy * cols;
      for (let gx = 0; gx < cols; gx++) {
        const idx = rowOff + gx;
        const zone = zoneArr[idx];
        if (zone === 0) continue;

        const elevM = elevArr[idx];
        if (Number.isNaN(elevM)) continue;

        const isGentle = slopeArr[idx] <= 8.0;
        const isNewFloodSurge =
          isGentle && elevM > normalRiverLevelM && elevM < floodThresholdM;

        if (isNewFloodSurge) {
          if (zone === 1) {
            floodedDistrictKm2 += cellAreaKm2;
          } else {
            floodedBuffer5kmKm2 += cellAreaKm2;
          }
        }
      }
    }

    const floodedTotalKm2 = floodedDistrictKm2 + floodedBuffer5kmKm2;
    const totalArea5kmKm2 = districtAreaKm2 + buffer5kmAreaKm2;
    const districtFloodPct =
      districtAreaKm2 > 0 ? (floodedDistrictKm2 / districtAreaKm2) * 100 : 0;
    const buffer5kmFloodPct =
      buffer5kmAreaKm2 > 0 ? (floodedBuffer5kmKm2 / buffer5kmAreaKm2) * 100 : 0;
    const totalFloodPct =
      totalArea5kmKm2 > 0 ? (floodedTotalKm2 / totalArea5kmKm2) * 100 : 0;

    return {
      floodedDistrictKm2,
      floodedBuffer5kmKm2,
      floodedTotalKm2,
      districtAreaKm2,
      buffer5kmAreaKm2,
      totalArea5kmKm2,
      districtFloodPct,
      buffer5kmFloodPct,
      totalFloodPct,
      realDemPct:
        totalZoneCells > 0
          ? Math.round((validDemZoneCells / totalZoneCells) * 100)
          : 0,
      realDemReady: validDemZoneCells > 0,
      normalRiverLevelM,
      floodThresholdM,
    };
  }, [demSpatialGrid, district.riverBaselineM, riverBaselineM]);

  useEffect(() => {
    if (!onLiveMapSummaryChange) return;
    const buildingsSourceLabel = evaluatedBuildings.isImportedOpenBuildings
      ? `Catastro HDX / Shapefile (${importedFileLabel ?? 'archivo importado'})`
      : evaluatedBuildings.isRealFootprints
        ? `${buildingsSource} + filtro SRTM 30 m`
        : 'HDX · Buildings of Paraguay (2026-12-02) + Sentinel-2 2026';

    const baseTopoDist =
      useConnectedBfs && bfsFloodResult.realDemReady
        ? bfsFloodResult.connectedSurgeDistrictKm2
        : floodSurfaceStats.floodedDistrictKm2;
    const baseTopoBuf =
      useConnectedBfs && bfsFloodResult.realDemReady
        ? bfsFloodResult.connectedSurgeBuffer5kmKm2
        : floodSurfaceStats.floodedBuffer5kmKm2;
    const baseTopoTotal =
      useConnectedBfs && bfsFloodResult.realDemReady
        ? bfsFloodResult.connectedSurgeTotalKm2
        : floodSurfaceStats.floodedTotalKm2;

    const hasSatSummary =
      showSatelliteWater &&
      satMetrics &&
      satMetrics.districtWaterKm2 !== null &&
      satMetrics.buffer5kmWaterKm2 !== null;

    const effectiveFloodDistrictKm2 =
      hasSatSummary && useConnectedBfs && bfsFloodResult.realDemReady
        ? Math.max(
            Math.max(satMetrics.districtWaterKm2!, baseTopoDist),
            Math.min(
              satMetrics.districtWaterKm2! + baseTopoDist,
              satMetrics.districtWaterKm2! +
                baseTopoDist -
                (satMetrics.bfsOverlapDistrictKm2 ?? 0)
            )
          )
        : baseTopoDist;
    const effectiveFloodBuffer5kmKm2 =
      hasSatSummary && useConnectedBfs && bfsFloodResult.realDemReady
        ? Math.max(
            Math.max(satMetrics.buffer5kmWaterKm2!, baseTopoBuf),
            Math.min(
              satMetrics.buffer5kmWaterKm2! + baseTopoBuf,
              satMetrics.buffer5kmWaterKm2! +
                baseTopoBuf -
                (satMetrics.bfsOverlapBuffer5kmKm2 ?? 0)
            )
          )
        : baseTopoBuf;
    const effectiveFloodTotalKm2 =
      hasSatSummary && useConnectedBfs && bfsFloodResult.realDemReady
        ? effectiveFloodDistrictKm2 + effectiveFloodBuffer5kmKm2
        : baseTopoTotal;

    onLiveMapSummaryChange({
      activePointLabel: selectedPoint.label,
      activeLat: selectedPoint.lat,
      activeLon: selectedPoint.lon,
      activeElevM: clickedInspection.elev,
      activeSlopeDeg: clickedInspection.slope,
      activeHeightAboveRiverM: clickedInspection.risk.heightAboveRiverM,
      activeIriScore: clickedInspection.risk.iriScore,
      activeRiskLevel: clickedInspection.risk.level,
      activeZoneLabel: clickedInspection.zone.label,
      inDistrict: clickedInspection.inDistrict,
      floodedDistrictKm2: Number(effectiveFloodDistrictKm2.toFixed(2)),
      floodedBuffer5kmKm2: Number(effectiveFloodBuffer5kmKm2.toFixed(2)),
      floodedTotalKm2: Number(effectiveFloodTotalKm2.toFixed(2)),
      satFloodedDistrictKm2: satMetrics?.districtWaterKm2 ?? null,
      satFloodedBuffer5kmKm2: satMetrics?.buffer5kmWaterKm2 ?? null,
      satFloodedTotalKm2: satMetrics?.totalZoneWaterKm2 ?? null,
      buildingsTotalCount: evaluatedBuildings.totalCount,
      buildingsTotalUnits: evaluatedBuildings.totalUnits,
      buildingsAtRiskCount: evaluatedBuildings.atRiskCount,
      buildingsAtRiskUnits: evaluatedBuildings.atRiskUnits,
      estimatedPopAtRiskTotal: combinedExposure.estimatedPopAtRisk,
      estimatedPopCoveredTotal: combinedExposure.estimatedPopCovered,
      calibratedPopFactor: combinedExposure.calibratedFactor,
      dwellingStockCoveragePct: combinedExposure.dwellingStockCoveragePct,
      pctDistrictPopAtRisk: combinedExposure.pctDistrictPopAtRisk,
      buildingsSourceLabel,
    });
  }, [
    onLiveMapSummaryChange,
    selectedPoint,
    clickedInspection,
    floodSurfaceStats,
    useConnectedBfs,
    bfsFloodResult,
    satMetrics,
    evaluatedBuildings,
    buildingsSource,
    combinedExposure,
    importedFileLabel,
  ]);

  // West-to-East real SRTM elevation cross-section across the real district bounding box
  const crossSection = useMemo(() => {
    const [west, south, east, north] = activeBbox;
    const midLat = (south + north) / 2;
    const transectLat = midLat + profileLatOffsetKm / 110.78;
    const samples = 96;
    const points: Array<{xKm: number; elev: number; lat: number; lon: number}> =
      [];
    const spanKm = distance([west, transectLat], [east, transectLat], {
      units: 'kilometers',
    });
    const halfSpan = Math.max(1, spanKm / 2);

    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const lon = west + t * (east - west);
      const xKm = -halfSpan + t * 2 * halfSpan;
      const real = sampleCachedTerrariumElevation(transectLat, lon, 12);
      points.push({
        xKm,
        lat: transectLat,
        lon,
        elev: real
          ? real.elevM
          : sampleDistrictElevation(transectLat, lon, district),
      });
    }
    return {points, halfSpan, transectLat};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBbox, profileLatOffsetKm, district, realTerrariumTick]);

  const profileSvgWidth = 600;
  const profileSvgHeight = 136;
  const padX = 42;
  const padTop = 14;
  const padBottom = 24;

  const {minElevAxis, maxElevAxis} = useMemo(() => {
    const vals = crossSection.points.map((p) => p.elev);
    const minVal = vals.length ? Math.min(...vals, district.minElevM) : district.minElevM;
    const maxVal = vals.length ? Math.max(...vals, district.maxElevM) : district.maxElevM;
    return {
      minElevAxis: Math.max(0, Math.floor((minVal - 8) / 10) * 10),
      maxElevAxis: Math.ceil((maxVal + 12) / 10) * 10,
    };
  }, [crossSection.points, district.minElevM, district.maxElevM]);

  const elevTicks = useMemo(() => {
    const step = Math.max(10, Math.round((maxElevAxis - minElevAxis) / 3 / 5) * 5);
    return [
      minElevAxis + Math.round(step * 0.5),
      minElevAxis + Math.round(step * 1.5),
      minElevAxis + Math.round(step * 2.5),
    ];
  }, [minElevAxis, maxElevAxis]);

  const profilePath = useMemo(() => {
    const pts = crossSection.points;
    if (pts.length === 0) return '';
    return pts
      .map((p, i) => {
        const x = padX + (i / (pts.length - 1)) * (profileSvgWidth - padX - 14);
        const yNorm =
          (p.elev - minElevAxis) / Math.max(1, maxElevAxis - minElevAxis);
        const y =
          profileSvgHeight -
          padBottom -
          yNorm * (profileSvgHeight - padTop - padBottom);
        return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [crossSection.points, minElevAxis, maxElevAxis]);

  const profileAreaPath = useMemo(() => {
    if (!profilePath) return '';
    const endX = profileSvgWidth - 14;
    const baseY = profileSvgHeight - padBottom;
    return `${profilePath} L${endX},${baseY} L${padX},${baseY} Z`;
  }, [profilePath]);

  const floodCritElev = riverBaselineM + 6;
  const floodLineY =
    profileSvgHeight -
    padBottom -
    Math.max(
      0,
      Math.min(
        1,
        (floodCritElev - minElevAxis) / Math.max(1, maxElevAxis - minElevAxis)
      )
    ) *
      (profileSvgHeight - padTop - padBottom);

  const maxNsOffsetKm = useMemo(() => {
    const [, south, , north] = activeBbox;
    return Math.max(2, (((north - south) * 110.78) / 2) * 0.8);
  }, [activeBbox]);

  const activeLayerCount =
    Number(showSatelliteWater) +
    Number(useConnectedBfs) +
    Number(useRiverSlope) +
    Number(showHandOverlay) +
    Number(isForecastLayerActive) +
    Number(showCoastalDefenses && activeDistrictDefenses.length > 0) +
    Number(highlightSafeZones) +
    Number(showPolysOverlay) +
    Number(shelters.length > 0 && showSheltersOverlay);

  const sensorShortLabel =
    satSensorMode === 'fusion'
      ? 'S1+S2'
      : satSensorMode === 's2-mndwi'
        ? `S2 ${activeS2Index === 'aweish' ? 'AWEIsh' : activeS2Index.toUpperCase()}`
        : activeS1Method === 'sdwi-log'
          ? 'S1 SDWI'
          : activeS1Method === 'vv-otsu'
            ? 'S1 Otsu'
            : 'S1 SAR';

  const basemapShortLabel =
    basemap === 'esri'
      ? 'Esri HD'
      : basemap === 'sentinel'
        ? 'Sentinel-2'
        : 'OSM Vial';

  return (
    <div className="apple-surface rounded-[22px] overflow-hidden transition-colors">
      {/* Unified Apple-inspired Map Toolbar (Segmented switcher + glass menu triggers + Fit) */}
      <div
        ref={toolbarRef}
        className="relative flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/85 text-xs"
      >
        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto min-w-0">
          {/* Segmented Render Mode Switcher */}
          <div
            className={`grid ${
              simplified ? 'grid-cols-2' : 'grid-cols-3'
            } sm:flex items-center gap-0.5 p-1 bg-black/[0.055] dark:bg-white/[0.08] rounded-xl w-full sm:w-auto shrink-0`}
          >
            {(
              simplified
                ? ([
                    {id: 'flood-risk', label: 'Zonas de riesgo'},
                    {id: 'hypsometric', label: 'Altura'},
                  ] as const)
                : ([
                    {id: 'flood-risk', label: 'Riesgo IRI'},
                    {id: 'hypsometric', label: 'Elevación'},
                    {id: 'classes', label: '5 Pisos'},
                  ] as const)
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setRenderMode(mode.id)}
                className={`px-2 sm:px-3 py-1.5 sm:py-1 text-center text-[11.5px] sm:text-xs font-semibold rounded-[8px] transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                  renderMode === mode.id
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.1)]'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {!simplified && (
            <>
          <span className="hidden sm:inline-block h-5 w-px bg-black/[0.08] dark:bg-white/[0.1]" aria-hidden="true" />
          {/* Mobile backdrop for map dropdown sheets */}
          {openMapMenu && (
            <div
              className="sm:hidden fixed inset-0 z-[1210] bg-black/35 backdrop-blur-[2px]"
              onClick={() => setOpenMapMenu(null)}
              aria-hidden="true"
            />
          )}
          {/* Dropdown 1: Mapa Base & Opacidad SRTM */}
          <div className="relative">
            <button
              type="button"
              aria-expanded={openMapMenu === 'basemap'}
              onClick={() =>
                setOpenMapMenu((prev) =>
                  prev === 'basemap' ? null : 'basemap'
                )
              }
              className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-medium transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                openMapMenu === 'basemap'
                  ? 'bg-[#1d1d1f] dark:bg-white text-white dark:text-[#1d1d1f] border-transparent shadow-sm'
                  : 'bg-white dark:bg-white/[0.07] border-black/[0.09] dark:border-white/[0.11] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.03] dark:hover:bg-white/[0.12]'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
              <span>Base: {basemapShortLabel}</span>
              <span className="opacity-60 font-mono tabular-nums">
                {Math.round(overlayOpacity * 100)}%
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 opacity-60 transition-transform duration-200 ${
                  openMapMenu === 'basemap' ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {openMapMenu === 'basemap' && (
              <div className="ui-sheet-in sm:ui-popover-in fixed inset-x-3 bottom-[76px] sm:inset-auto sm:bottom-auto sm:absolute sm:left-0 sm:top-full sm:mt-2 z-[1220] sm:w-72 max-h-[70dvh] overflow-y-auto rounded-[20px] apple-popover p-3.5 space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                      Capa cartográfica base
                    </span>
                    <button
                      type="button"
                      onClick={() => setOpenMapMenu(null)}
                      aria-label="Cerrar menú de base"
                      className="sm:hidden inline-flex items-center justify-center w-6 h-6 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8]"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="space-y-0.5">
                    {(Object.keys(BASEMAP_SOURCES) as BasemapId[]).map((id) => {
                      const active = basemap === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setBasemap(id)}
                          className={`w-full flex items-center justify-between px-3 py-2 sm:py-1.5 rounded-xl text-[12.5px] sm:text-xs font-medium transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#33658A]/12 dark:bg-[#33658A]/20 text-[#33658A] dark:text-[#55DDE0] font-semibold'
                              : 'text-[#1d1d1f] dark:text-[#e5e5ea] hover:bg-black/[0.04] dark:hover:bg-white/[0.07]'
                          }`}
                        >
                          <span>{BASEMAP_SOURCES[id].label}</span>
                          {active && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pt-2.5 border-t border-black/[0.06] dark:border-white/[0.08] space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="srtm-opacity-slider"
                      className="text-xs font-medium text-[#1d1d1f] dark:text-[#e5e5ea]"
                    >
                      Opacidad capa SRTM
                    </label>
                    <span className="font-mono tabular-nums font-semibold text-[#1d1d1f] dark:text-white">
                      {Math.round(overlayOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    id="srtm-opacity-slider"
                    type="range"
                    min="0"
                    max="0.9"
                    step="0.05"
                    value={overlayOpacity}
                    onChange={(e) => setOverlayOpacity(parseFloat(e.target.value))}
                    className="w-full accent-[#33658A] cursor-pointer"
                  />
                  <p className="text-[10.5px] leading-snug text-[#6e6e73] dark:text-[#a1a1aa]">
                    Solo ajusta el relieve SRTM; conectividad hidráulica, HAND y proyección mantienen su intensidad.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Dropdown 2: Capas & Edificaciones */}
          <div className="relative">
            <button
              type="button"
              aria-expanded={openMapMenu === 'layers'}
              onClick={() =>
                setOpenMapMenu((prev) => (prev === 'layers' ? null : 'layers'))
              }
              className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-medium transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                openMapMenu === 'layers'
                  ? 'bg-[#1d1d1f] dark:bg-white text-white dark:text-[#1d1d1f] border-transparent shadow-sm'
                  : 'bg-white dark:bg-white/[0.07] border-black/[0.09] dark:border-white/[0.11] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.03] dark:hover:bg-white/[0.12]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#34c759] dark:text-[#30d158]" aria-hidden="true" />
              <span>Capas ({activeLayerCount})</span>
              <ChevronDown
                className={`w-3.5 h-3.5 opacity-60 transition-transform duration-200 ${
                  openMapMenu === 'layers' ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {openMapMenu === 'layers' && (
              <div className="ui-sheet-in sm:ui-popover-in fixed inset-x-3 bottom-[76px] sm:inset-auto sm:bottom-auto sm:absolute sm:left-0 sm:top-full sm:mt-2 z-[1220] sm:w-80 max-h-[70dvh] overflow-y-auto rounded-[20px] apple-popover p-3.5 space-y-1">
                <div className="flex items-center justify-between px-1.5 pb-1.5">
                  <span className="text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                    Capas visibles en el mapa
                  </span>
                  <button
                    type="button"
                    onClick={() => setOpenMapMenu(null)}
                    aria-label="Cerrar menú de capas"
                    className="sm:hidden inline-flex items-center justify-center w-6 h-6 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8]"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>

                <div
                  onClick={() => setShowBarriosLayer((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-violet-50/70 dark:hover:bg-violet-950/30 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#8b5cf6] border border-[#6d28d9] inline-block shrink-0" />
                    Barrios y Localidades (INE 2024)
                  </span>
                  <ToggleSwitch
                    checked={showBarriosLayer}
                    onChange={setShowBarriosLayer}
                    accent="sky"
                    ariaLabel="Barrios y Localidades INE 2024"
                  />
                </div>

                <div
                  onClick={() => setShowSatelliteWater((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span>Agua Satelital (Sentinel)</span>
                  <ToggleSwitch
                    checked={showSatelliteWater}
                    onChange={setShowSatelliteWater}
                    accent="sky"
                    ariaLabel="Agua Satelital Sentinel"
                  />
                </div>

                <div
                  onClick={() => setUseConnectedBfs((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span>Conectividad hidráulica (BFS DEM)</span>
                  <ToggleSwitch
                    checked={useConnectedBfs}
                    onChange={setUseConnectedBfs}
                    accent="sky"
                    ariaLabel="Conectividad hidráulica BFS DEM"
                  />
                </div>

                <div
                  onClick={() => setUseRiverSlope((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span>Pendiente fluvial interpolada</span>
                  <ToggleSwitch
                    checked={useRiverSlope}
                    onChange={setUseRiverSlope}
                    accent="sky"
                    ariaLabel="Pendiente fluvial interpolada"
                  />
                </div>

                <div
                  onClick={() => setShowHandOverlay((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-fuchsia-50/70 dark:hover:bg-fuchsia-950/30 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#c026d3] border border-fuchsia-950 inline-block shrink-0" />
                    Corredores pluviales (HAND ≤ 2.5 m)
                  </span>
                  <ToggleSwitch
                    checked={showHandOverlay}
                    onChange={setShowHandOverlay}
                    accent="fuchsia"
                    ariaLabel="Corredores pluviales HAND"
                  />
                </div>

                {forecastProjection.available && (
                  <div
                    onClick={() => {
                      if (forecastProjection.deltaM > 0.01) {
                        setUseForecastScenario((v) => !v);
                      }
                    }}
                    className={`flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg text-xs text-slate-700 dark:text-slate-200 transition-colors ${
                      forecastProjection.deltaM > 0.01
                        ? 'hover:bg-orange-50/70 dark:hover:bg-orange-950/30 cursor-pointer'
                        : 'opacity-60 cursor-not-allowed'
                    }`}
                    title={`${forecastProjection.sourceLabel} · ${forecastProjection.formulaNote}${
                      forecastProjection.deltaMaxM != null && forecastProjection.deltaMaxM > forecastProjection.deltaM
                        ? ` · Rango máx. ensamble: +${forecastProjection.deltaMaxM.toFixed(2)} m`
                        : ''
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-xs bg-[#f97316] border border-[#c2410c] inline-block shrink-0" />
                      {forecastProjection.deltaM > 0.01
                        ? `Proyección 14d (+${forecastProjection.deltaM.toFixed(2)} m)`
                        : `Proyección 14d (sin alza)`}
                    </span>
                    <ToggleSwitch
                      checked={useForecastScenario}
                      disabled={forecastProjection.deltaM <= 0.01}
                      onChange={setUseForecastScenario}
                      accent="orange"
                      ariaLabel="Proyección 14 días"
                    />
                  </div>
                )}

                {activeDistrictDefenses.length > 0 && (
                  <div
                    onClick={() => setShowCoastalDefenses((v) => !v)}
                    className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-amber-50/70 dark:hover:bg-amber-950/30 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Shield className="w-3.5 h-3.5 text-amber-500 shrink-0" aria-hidden="true" />
                      Defensas costeras OSM ({activeDistrictDefenses.length})
                    </span>
                    <ToggleSwitch
                      checked={showCoastalDefenses}
                      onChange={setShowCoastalDefenses}
                      accent="amber"
                      ariaLabel="Defensas costeras OSM"
                    />
                  </div>
                )}

                <div
                  onClick={() => setHighlightSafeZones((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#00c896] border border-emerald-900 inline-block shrink-0" />
                    Zonas Seguras (Riesgo Bajo)
                  </span>
                  <ToggleSwitch
                    checked={highlightSafeZones}
                    onChange={setHighlightSafeZones}
                    accent="emerald"
                    ariaLabel="Zonas Seguras Riesgo Bajo"
                  />
                </div>

                <div
                  onClick={() => setShowPolysOverlay((v) => !v)}
                  className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                >
                  <span>Viviendas Base 2026</span>
                  <ToggleSwitch
                    checked={showPolysOverlay}
                    onChange={setShowPolysOverlay}
                    accent="sky"
                    ariaLabel="Viviendas Base 2026"
                  />
                </div>

                {shelters.length > 0 && (
                  <div
                    onClick={() => setShowSheltersOverlay((v) => !v)}
                    className="flex items-center justify-between gap-2.5 px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800/70 cursor-pointer text-xs text-slate-700 dark:text-slate-200 transition-colors"
                  >
                    <span>Refugios ({shelters.length})</span>
                    <ToggleSwitch
                      checked={showSheltersOverlay}
                      onChange={setShowSheltersOverlay}
                      accent="emerald"
                      ariaLabel="Refugios"
                    />
                  </div>
                )}

                <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <button
                    type="button"
                    disabled={Boolean(importProgressLabel)}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200 rounded-md border border-emerald-200 dark:border-emerald-800 cursor-pointer disabled:opacity-60"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    {importProgressLabel
                      ? importProgressLabel
                      : importedFileLabel
                        ? `Edificios HDX (${importedBuildings.length.toLocaleString('es-PY')})`
                        : 'Importar Edificios HDX (.shp/.geojson)'}
                  </button>
                  {importedFileLabel && (
                    <button
                      type="button"
                      onClick={() => {
                        setImportedBuildings([]);
                        setImportedFileLabel(null);
                        setImportError(null);
                      }}
                      className="w-full text-center text-[11px] text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                    >
                      Quitar archivo importado ({importedFileLabel})
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={customDemBusy}
                    onClick={() => demFileInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-900 dark:text-indigo-200 rounded-md border border-indigo-200 dark:border-indigo-800 cursor-pointer disabled:opacity-60"
                  >
                    <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                    {customDemBusy
                      ? 'Leyendo GeoTIFF...'
                      : customDemMeta
                        ? `DEM propio: ${customDemMeta.fileName.slice(0, 18)}`
                        : 'Cargar DEM propio (.tif FABDEM/LIDAR)'}
                  </button>
                  {customDemMeta && (
                    <div className="text-[10px] font-mono text-indigo-700 dark:text-indigo-300 text-center space-y-0.5">
                      <div>
                        {customDemMeta.width}×{customDemMeta.height} px · {customDemMeta.minElevM}–{customDemMeta.maxElevM} m
                      </div>
                      <button
                        type="button"
                        onClick={handleClearCustomDem}
                        className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        Volver a Copernicus DEM GLO-30
                      </button>
                    </div>
                  )}
                  {customDemError && (
                    <div className="text-[10px] text-red-600 dark:text-red-400 leading-snug">
                      {customDemError}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Dropdown 3: Configuración Satelital Sentinel-1 / Sentinel-2 */}
          {showSatelliteWater && (
            <div className="relative">
              <button
                type="button"
                aria-expanded={openMapMenu === 'satellite'}
                onClick={() =>
                  setOpenMapMenu((prev) =>
                    prev === 'satellite' ? null : 'satellite'
                  )
                }
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-full border text-xs font-medium transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap ${
                  openMapMenu === 'satellite'
                    ? 'bg-[#33658A] text-white border-[#33658A] shadow-sm'
                    : 'bg-[#33658A]/10 dark:bg-[#33658A]/15 border-[#33658A]/25 dark:border-[#55DDE0]/30 text-[#33658A] dark:text-[#55DDE0] hover:bg-[#33658A]/15 dark:hover:bg-[#33658A]/25'
                }`}
              >
                <Droplets className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Satélite: {sensorShortLabel}</span>
                {satMetrics?.lowCoverageWarning && (
                  <AlertTriangle
                    className="w-3.5 h-3.5 text-amber-500"
                    aria-label="Cobertura menor al 85%"
                  />
                )}
                <ChevronDown
                  className={`w-3.5 h-3.5 opacity-75 transition-transform duration-200 ${
                    openMapMenu === 'satellite' ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {openMapMenu === 'satellite' && (
                <div className="ui-sheet-in sm:ui-popover-in fixed inset-x-3 bottom-[76px] sm:inset-auto sm:bottom-auto sm:absolute sm:right-0 lg:left-0 lg:right-auto sm:top-full sm:mt-2 z-[1220] sm:w-[360px] max-h-[72dvh] overflow-y-auto rounded-[20px] apple-popover p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-black/[0.06] dark:border-white/[0.08]">
                    <span className="font-semibold text-[13px] tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Calibración satelital
                    </span>
                    <div className="flex items-center gap-1.5">
                      {onExportSatelliteCsv && (
                        <button
                          type="button"
                          onClick={onExportSatelliteCsv}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-black/[0.05] dark:bg-white/[0.1] hover:bg-black/[0.09] dark:hover:bg-white/[0.15] text-[#1d1d1f] dark:text-[#f5f5f7] cursor-pointer"
                        >
                          <Download className="w-3 h-3" aria-hidden="true" />
                          CSV
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setOpenMapMenu(null)}
                        aria-label="Cerrar calibración satelital"
                        className="sm:hidden inline-flex items-center justify-center w-6 h-6 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8]"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {/* Sensor selector */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Sensor activo
                    </div>
                    <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                      {(
                        [
                          {id: 'fusion', label: 'Fusión S1+S2'},
                          {id: 's2-mndwi', label: 'S2 Óptico'},
                          {id: 's1-sar', label: 'S1 SAR'},
                        ] as const
                      ).map((mode) => (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setSatSensorMode(mode.id)}
                          className={`px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                            satSensorMode === mode.id
                              ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {mode.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* S2 Optical Index & S1 SAR Method selectors */}
                  <div className="space-y-2">
                    {satSensorMode !== 's1-sar' && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          Índice óptico Sentinel-2
                        </div>
                        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                          {(
                            [
                              {id: 'mndwi', label: 'MNDWI'},
                              {id: 'aweish', label: 'AWEIsh'},
                              {id: 'ndwi', label: 'NDWI 10m'},
                            ] as const
                          ).map((idx) => (
                            <button
                              key={idx.id}
                              type="button"
                              onClick={() => setActiveS2Index(idx.id)}
                              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                                activeS2Index === idx.id
                                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {idx.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {satSensorMode !== 's2-mndwi' && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          Método radar Sentinel-1 SAR
                        </div>
                        <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                          {(
                            [
                              {id: 'vv-vh', label: 'VV + VH'},
                              {id: 'sdwi-log', label: 'SDWI log'},
                              {id: 'vv-otsu', label: 'VV Otsu'},
                            ] as const
                          ).map((mtd) => (
                            <button
                              key={mtd.id}
                              type="button"
                              onClick={() => setActiveS1Method(mtd.id)}
                              className={`px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                                activeS1Method === mtd.id
                                  ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              {mtd.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Water view mode */}
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Visualización de lámina de agua
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {(
                        [
                          {id: 'new-only', label: 'Solo Crecida Nueva'},
                          {id: 'both', label: 'Crecida + Cauce Ref.'},
                          {id: 'november', label: 'Cauce Normal'},
                          {id: 'current', label: 'Lámina Total'},
                          {
                            id: 'raw-direct',
                            label: 'Agua Directa (sin JRC · campo)',
                            span: true,
                          },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSatWaterMode(opt.id)}
                          title={
                            opt.id === 'raw-direct'
                              ? 'Muestra el agua detectada en la escena actual sin restar JRC ni línea base previa (solo limpia píxeles aislados).'
                              : undefined
                          }
                          className={`px-2.5 py-1.5 rounded border text-[11px] font-medium text-left transition-colors cursor-pointer ${
                            'span' in opt && opt.span ? 'col-span-2' : ''
                          } ${
                            satWaterMode === opt.id
                              ? opt.id === 'raw-direct'
                                ? 'bg-purple-700 text-white border-purple-700'
                                : 'bg-sky-700 text-white border-sky-700'
                              : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Threshold sliders */}
                  <div className="space-y-2.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                    {satSensorMode !== 's1-sar' && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <label
                            htmlFor="map-mndwi-slider"
                            className="text-slate-600 dark:text-slate-300"
                          >
                            Umbral{' '}
                            {activeS2Index === 'aweish'
                              ? 'AWEIsh'
                              : activeS2Index.toUpperCase()}{' '}
                            (óptico)
                          </label>
                          <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                            {activeMndwiThreshold >= 0 ? '+' : ''}
                            {activeMndwiThreshold.toFixed(2)}
                          </strong>
                        </div>
                        <input
                          id="map-mndwi-slider"
                          type="range"
                          min="-0.40"
                          max={activeS2Index === 'aweish' ? '0.40' : '0.30'}
                          step="0.02"
                          value={activeMndwiThreshold}
                          onChange={(e) =>
                            setActiveMndwiThreshold(parseFloat(e.target.value))
                          }
                          className="w-full accent-sky-600 cursor-pointer"
                        />
                        {activeS2Index === 'mndwi' && (
                          <div className="flex items-center justify-between gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                            <button
                              type="button"
                              onClick={() => setActiveMndwiThreshold(-0.15)}
                              className={`hover:underline cursor-pointer ${
                                Math.abs(activeMndwiThreshold - -0.15) < 0.005
                                  ? 'font-bold text-sky-700 dark:text-sky-400'
                                  : ''
                              }`}
                            >
                              Somera -0.15
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveMndwiThreshold(-0.06)}
                              className={`hover:underline cursor-pointer ${
                                Math.abs(activeMndwiThreshold - -0.06) < 0.005
                                  ? 'font-bold text-sky-700 dark:text-sky-400'
                                  : ''
                              }`}
                            >
                              Borde -0.06
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveMndwiThreshold(0.0)}
                              className={`hover:underline cursor-pointer ${
                                Math.abs(activeMndwiThreshold) < 0.005
                                  ? 'font-bold text-sky-700 dark:text-sky-400'
                                  : ''
                              }`}
                            >
                              Estándar 0.00
                            </button>
                            <button
                              type="button"
                              onClick={() => setActiveMndwiThreshold(0.14)}
                              className={`hover:underline cursor-pointer ${
                                Math.abs(activeMndwiThreshold - 0.14) < 0.005
                                  ? 'font-bold text-sky-700 dark:text-sky-400'
                                  : ''
                              }`}
                            >
                              +0.14
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {satSensorMode !== 's2-mndwi' && activeS1Method === 'vv-vh' && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <label
                            htmlFor="map-sar-slider"
                            className="text-slate-600 dark:text-slate-300"
                          >
                            Umbral SAR VV (radar)
                          </label>
                          <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                            {activeSarDbThreshold.toFixed(1)} dB
                          </strong>
                        </div>
                        <input
                          id="map-sar-slider"
                          type="range"
                          min="-20.0"
                          max="-12.0"
                          step="0.5"
                          value={activeSarDbThreshold}
                          onChange={(e) =>
                            setActiveSarDbThreshold(parseFloat(e.target.value))
                          }
                          className="w-full accent-sky-600 cursor-pointer"
                        />
                      </div>
                    )}

                    {satSensorMode !== 's2-mndwi' && activeS1Method === 'sdwi-log' && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <label
                            htmlFor="map-sdwi-slider"
                            className="text-slate-600 dark:text-slate-300"
                          >
                            Umbral SDWI log (VV×VH)
                          </label>
                          <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                            {activeSdwiThreshold >= 0 ? '+' : ''}
                            {activeSdwiThreshold.toFixed(2)}
                          </strong>
                        </div>
                        <input
                          id="map-sdwi-slider"
                          type="range"
                          min="-1.50"
                          max="1.50"
                          step="0.05"
                          value={activeSdwiThreshold}
                          onChange={(e) =>
                            setActiveSdwiThreshold(parseFloat(e.target.value))
                          }
                          className="w-full accent-sky-600 cursor-pointer"
                        />
                      </div>
                    )}

                    {satSensorMode !== 's2-mndwi' && activeS1Method === 'vv-otsu' && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <label
                            htmlFor="map-otsu-slider"
                            className="text-slate-600 dark:text-slate-300"
                          >
                            Otsu AOI (
                            {satMetrics?.otsuThresholdDb != null
                              ? `${satMetrics.otsuThresholdDb.toFixed(1)} dB`
                              : 'auto'}
                            ) · Sesgo
                          </label>
                          <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                            {activeOtsuBiasDb >= 0 ? '+' : ''}
                            {activeOtsuBiasDb.toFixed(1)} dB
                          </strong>
                        </div>
                        <input
                          id="map-otsu-slider"
                          type="range"
                          min="-3.0"
                          max="3.0"
                          step="0.5"
                          value={activeOtsuBiasDb}
                          onChange={(e) =>
                            setActiveOtsuBiasDb(parseFloat(e.target.value))
                          }
                          className="w-full accent-sky-600 cursor-pointer"
                        />
                      </div>
                    )}
                  </div>

                  {/* Compact scene dates & coverage info */}
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1 text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                    {s2ScenesLoading ? (
                      <div>Buscando escenas Sentinel-1 / Sentinel-2...</div>
                    ) : s2Scenes ? (
                      <>
                        {satSensorMode !== 's1-sar' && (
                          <div>
                            S2: {s2Scenes.baselineDate ?? s2Scenes.novemberDate ?? 'S/E'} →{' '}
                            {s2Scenes.currentDate ?? 'S/E'}
                            {s2Scenes.currentCloudPct !== null
                              ? ` (${s2Scenes.currentCloudPct}% nubes)`
                              : ''}
                          </div>
                        )}
                        {satSensorMode !== 's2-mndwi' && (
                          <div>
                            S1 SAR: {s2Scenes.s1BaselineDate ?? 'S/E'} →{' '}
                            {s2Scenes.s1CurrentDate ?? 'S/E'}
                          </div>
                        )}
                      </>
                    ) : (
                      <div>Escenas satelitales no disponibles para este sector</div>
                    )}

                    {satMetrics && satMetrics.tilesSampled > 0 && (
                      <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-slate-300">
                        <span>
                          Cob. comparable:{' '}
                          <strong>
                            {satMetrics.comparablePct !== null
                              ? `${satMetrics.comparablePct}%`
                              : 'S/D'}
                          </strong>
                        </span>
                        <span>
                          Cauce JRC:{' '}
                          <strong>
                            {satMetrics.baseWaterKm2 !== null
                              ? `${satMetrics.baseWaterKm2.toFixed(2)} km²`
                              : 'S/D'}
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* National Calibration: biome preset, baseline window & station datum offset */}
                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        Calibración nacional · {hydroProfile.regionLabel}
                      </span>
                      <button
                        type="button"
                        onClick={applyRegionalPreset}
                        title={hydroProfile.presetRationale}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-700 text-white text-[10px] font-medium cursor-pointer shrink-0"
                      >
                        <Compass className="w-3 h-3" aria-hidden="true" />
                        Aplicar preset
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-md">
                      {(
                        [
                          {id: 'recent', label: 'Base reciente ~30d'},
                          {id: 'seasonal', label: 'Estacional seca'},
                        ] as const
                      ).map((bm) => (
                        <button
                          key={bm.id}
                          type="button"
                          onClick={() => setSatBaselineMode(bm.id)}
                          className={`px-2 py-1 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                            satBaselineMode === bm.id
                              ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {bm.label}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <label
                          htmlFor="map-datum-offset-slider"
                          className="text-slate-600 dark:text-slate-300"
                        >
                          Offset datum estación ({hydroProfile.datumVerified ? 'verificado' : 'provisorio'})
                        </label>
                        <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                          {datumOffsetM >= 0 ? '+' : ''}
                          {datumOffsetM.toFixed(1)} m
                        </strong>
                      </div>
                      <input
                        id="map-datum-offset-slider"
                        type="range"
                        min="-2.0"
                        max="2.0"
                        step="0.1"
                        value={datumOffsetM}
                        onChange={(e) => setDatumOffsetM(parseFloat(e.target.value))}
                        className="w-full accent-sky-600 cursor-pointer"
                      />
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {hydroProfile.datumNote}
                        {bfsFloodResult.slopeActive
                          ? ` · Pendiente ~${(hydroProfile.riverSlopeMPerKm * 100).toFixed(1)} cm/km`
                          : ''}
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept=".shp,.prj,.geojson,.json,.csv"
            multiple
            onChange={handleOpenBuildingsUpload}
            className="hidden"
          />
          <input
            ref={demFileInputRef}
            type="file"
            accept=".tif,.tiff"
            onChange={handleCustomDemUpload}
            className="hidden"
          />
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-1.5 sm:gap-2 w-full sm:w-auto shrink-0">
          {importedFileLabel && (
            <span className="hidden sm:inline text-[11px] font-mono text-emerald-700 dark:text-emerald-400">
              {importedBuildings.length.toLocaleString('es-PY')} edificios cargados
            </span>
          )}
          <button
            type="button"
            onClick={fitMapToAoi}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 h-8 px-3 text-xs font-medium bg-white dark:bg-white/[0.07] hover:bg-black/[0.04] dark:hover:bg-white/[0.12] text-[#1d1d1f] dark:text-[#f5f5f7] rounded-full border border-black/[0.09] dark:border-white/[0.11] active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
          >
            <LocateFixed className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
            <span>Encuadrar</span>
          </button>
          <button
            type="button"
            onClick={() => setIsMapFullscreen((v) => !v)}
            aria-label={isMapFullscreen ? 'Salir de pantalla completa' : 'Ver mapa en pantalla completa'}
            title={isMapFullscreen ? 'Salir de pantalla completa (Esc)' : 'Pantalla completa'}
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 h-8 px-3 text-xs font-medium bg-white dark:bg-white/[0.07] hover:bg-black/[0.04] dark:hover:bg-white/[0.12] text-[#1d1d1f] dark:text-[#f5f5f7] rounded-full border border-black/[0.09] dark:border-white/[0.11] active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap"
          >
            <Maximize2 className="w-3.5 h-3.5 text-[#515154] dark:text-[#d4d4d8]" aria-hidden="true" />
            <span>{isMapFullscreen ? 'Salir' : 'Expandir'}</span>
          </button>
        </div>
      </div>

      {importError && (
        <div className="px-4 py-1.5 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {importError}
        </div>
      )}

      {/* Clean 3-metric Flooded Surface Strip */}
      {(() => {
        const hasSatNewFlood =
          showSatelliteWater &&
          satMetrics &&
          satMetrics.districtWaterKm2 !== null &&
          satMetrics.buffer5kmWaterKm2 !== null &&
          satMetrics.totalZoneWaterKm2 !== null;

        const useBfsMetrics = useConnectedBfs && bfsFloodResult.realDemReady;
        const topoDistrictKm2 = useBfsMetrics
          ? bfsFloodResult.connectedSurgeDistrictKm2
          : floodSurfaceStats.floodedDistrictKm2;
        const topoBuffer5kmKm2 = useBfsMetrics
          ? bfsFloodResult.connectedSurgeBuffer5kmKm2
          : floodSurfaceStats.floodedBuffer5kmKm2;
        const topoTotalKm2 = useBfsMetrics
          ? bfsFloodResult.connectedSurgeTotalKm2
          : floodSurfaceStats.floodedTotalKm2;

        const hasCombinedUnion = Boolean(hasSatNewFlood && useBfsMetrics);
        const satDistKm2 = satMetrics?.districtWaterKm2 ?? 0;
        const satBufKm2 = satMetrics?.buffer5kmWaterKm2 ?? 0;
        const satTotKm2 = satMetrics?.totalZoneWaterKm2 ?? 0;
        const ovDistKm2 = satMetrics?.bfsOverlapDistrictKm2 ?? 0;
        const ovBufKm2 = satMetrics?.bfsOverlapBuffer5kmKm2 ?? 0;

        const mainDistrictKm2 = hasCombinedUnion
          ? Math.max(
              Math.max(satDistKm2, topoDistrictKm2),
              Math.min(satDistKm2 + topoDistrictKm2, satDistKm2 + topoDistrictKm2 - ovDistKm2)
            )
          : hasSatNewFlood
            ? satDistKm2
            : topoDistrictKm2;
        const mainBuffer5kmKm2 = hasCombinedUnion
          ? Math.max(
              Math.max(satBufKm2, topoBuffer5kmKm2),
              Math.min(satBufKm2 + topoBuffer5kmKm2, satBufKm2 + topoBuffer5kmKm2 - ovBufKm2)
            )
          : hasSatNewFlood
            ? satBufKm2
            : topoBuffer5kmKm2;
        const mainTotalKm2 = hasCombinedUnion
          ? mainDistrictKm2 + mainBuffer5kmKm2
          : hasSatNewFlood
            ? satTotKm2
            : topoTotalKm2;

        const areaDistKm2 = useBfsMetrics
          ? bfsFloodResult.grid.districtAreaKm2
          : floodSurfaceStats.districtAreaKm2;
        const areaBufKm2 = useBfsMetrics
          ? bfsFloodResult.grid.buffer5kmAreaKm2
          : floodSurfaceStats.buffer5kmAreaKm2;
        const areaTotKm2 = areaDistKm2 + areaBufKm2;

        const mainDistrictPct =
          areaDistKm2 > 0 ? (mainDistrictKm2 / areaDistKm2) * 100 : 0;
        const mainBufferPct =
          areaBufKm2 > 0 ? (mainBuffer5kmKm2 / areaBufKm2) * 100 : 0;
        const mainTotalPct =
          areaTotKm2 > 0 ? (mainTotalKm2 / areaTotKm2) * 100 : 0;
        const srtmReady = useBfsMetrics || floodSurfaceStats.realDemReady;

        if (simplified) {
          return (
            <div className="grid grid-cols-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-white/80 dark:bg-[#101218]/60">
              <div className="px-3.5 sm:px-5 py-2.5 sm:py-3 border-r border-black/[0.06] dark:border-white/[0.08]">
                <div className="text-[11px] font-medium text-[#6e6e73] dark:text-[#a1a1aa]">
                  Agua en {district.name}
                </div>
                <div className="text-lg sm:text-xl font-bold tracking-tight tabular-nums text-[#33658A] dark:text-[#55DDE0] mt-0.5">
                  {mainDistrictKm2.toFixed(1)} km²
                </div>
                <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                  {mainDistrictPct.toFixed(1)}% del territorio
                </div>
              </div>
              <div className="px-3.5 sm:px-5 py-2.5 sm:py-3">
                <div className="text-[11px] font-medium text-[#6e6e73] dark:text-[#a1a1aa]">
                  Personas en zona baja
                </div>
                <div className="text-lg sm:text-xl font-bold tracking-tight tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7] mt-0.5">
                  {combinedExposure.estimatedPopAtRisk > 0
                    ? `~${combinedExposure.estimatedPopAtRisk.toLocaleString('es-PY')}`
                    : '0'}
                </div>
                <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                  Tocá el mapa para ver un barrio
                </div>
              </div>
            </div>
          );
        }

        return (
          <div className="px-3 sm:px-4 pt-2.5 sm:pt-3 pb-0 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/70 dark:bg-[#171922]/55">
            <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 mb-2 sm:mb-2.5">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
                <div className="text-[11.5px] sm:text-xs font-semibold tracking-tight text-slate-900 dark:text-slate-100 leading-snug">
                  Superficie inundable{' '}
                  {hasCombinedUnion ? 'combinada' : ''} · {district.name} + 5 km
                </div>
                {forecastProjection.available && (
                  <button
                    type="button"
                    disabled={forecastProjection.deltaM <= 0.01}
                    onClick={() => setUseForecastScenario((v) => !v)}
                    title={`${forecastProjection.sourceLabel} · ${forecastProjection.formulaNote}${
                      forecastProjection.deltaMaxM != null && forecastProjection.deltaMaxM > forecastProjection.deltaM
                        ? ` · Tope máx. ensamble: +${forecastProjection.deltaMaxM.toFixed(2)} m`
                        : ''
                    }. No sustituye modelo hidrodinámico 2D oficial.`}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                      forecastProjection.deltaM <= 0.01
                        ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 cursor-not-allowed'
                        : useForecastScenario
                          ? 'bg-orange-600 text-white border-orange-700 cursor-pointer hover:bg-orange-700 shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-orange-700 dark:text-orange-300 border-orange-300 dark:border-orange-700 hover:bg-orange-50 dark:hover:bg-orange-950/50 cursor-pointer'
                    }`}
                  >
                    <TrendingUp className="w-3 h-3" aria-hidden="true" />
                    {forecastProjection.deltaM <= 0.01
                      ? `Proyección 14d: sin alza (${forecastProjection.pctChange >= 0 ? '+' : ''}${forecastProjection.pctChange.toFixed(0)}%)`
                      : useForecastScenario
                        ? `Proyección 14d activa (+${forecastProjection.deltaM.toFixed(2)} m${
                            forecastProjection.peakDate ? ` · ${forecastProjection.peakDate}` : ''
                          })`
                        : `Proyectar 14d (+${forecastProjection.deltaM.toFixed(2)} m${
                            forecastProjection.peakDate ? ` · ${forecastProjection.peakDate}` : ''
                          })`}
                  </button>
                )}
              </div>

              <button
                type="button"
                aria-expanded={showStripTechDetails}
                onClick={() => setShowStripTechDetails((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition-colors cursor-pointer"
              >
                <Info className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showStripTechDetails ? 'Ocultar detalles' : 'Detalles técnicos'}</span>
              </button>
            </div>

            {showStripTechDetails && (
              <div className="ui-fade-in mb-2.5 px-3 py-1.5 rounded-md bg-white dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800 text-[11px] font-mono text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {hasCombinedUnion
                    ? `Unión ${sensorShortLabel} ∪ ${customDemMeta ? 'DEM propio' : 'DEM GLO-30'} BFS (cota actual ${bfsTargetWaterM.toFixed(2)} m${
                        isForecastLayerActive ? ` · proy. ${projectedBfsTargetWaterM.toFixed(2)} m` : ''
                      })`
                    : srtmReady
                      ? useBfsMetrics
                        ? `${customDemMeta ? 'DEM propio' : 'DEM GLO-30'} BFS (cota ${bfsTargetWaterM.toFixed(2)} m${
                            isForecastLayerActive ? ` · proy. ${projectedBfsTargetWaterM.toFixed(2)} m` : ''
                          }) · ${bfsFloodResult.isolatedTotalKm2.toFixed(2)} km² aisladas excluidas`
                        : `DEM ${floodSurfaceStats.normalRiverLevelM.toFixed(1)}–${floodSurfaceStats.floodThresholdM.toFixed(1)} m s.n.m.`
                      : 'Sincronizando Copernicus DEM GLO-30...'}
                </span>
                {hasCombinedUnion && (
                  <span className="text-slate-500 dark:text-slate-400">
                    Sat. total: {satTotKm2.toFixed(2)} km² · BFS total: {topoTotalKm2.toFixed(2)} km²
                  </span>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 border-t border-black/[0.06] dark:border-white/[0.08] -mx-3 sm:-mx-4 bg-white dark:bg-[#101218]/60">
              <div className="px-3 sm:px-4 py-2.5 sm:py-3 border-r border-black/[0.06] dark:border-white/[0.08] min-w-0">
                <div className="text-[10.5px] sm:text-[11px] font-medium text-cyan-800 dark:text-cyan-300 truncate">
                  Dentro de {district.name}
                </div>
                {!hasSatNewFlood && !srtmReady ? (
                  <div className="mt-1.5 space-y-1.5">
                    <span className="ui-skeleton h-5 sm:h-6 w-24 sm:w-28" />
                    <span className="ui-skeleton h-3 w-16 sm:w-20 block" />
                  </div>
                ) : (
                  <>
                    <div className="flex items-baseline flex-wrap gap-x-1.5 sm:gap-x-2 mt-0.5">
                      <span className="text-[19px] sm:text-2xl font-mono tabular-nums font-bold tracking-tight text-cyan-800 dark:text-cyan-300 whitespace-nowrap">
                        {mainDistrictKm2.toFixed(2)}
                        <span className="text-[11px] sm:text-xs font-medium text-cyan-700/80 dark:text-cyan-400/80 ml-0.5 sm:ml-1">
                          km²
                        </span>
                      </span>
                      <span className="text-[10.5px] sm:text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {mainDistrictPct.toFixed(1)}% · {Math.round(mainDistrictKm2 * 100).toLocaleString('es-PY')} ha
                      </span>
                    </div>
                    {isForecastLayerActive && (
                      <div className="text-[10.5px] sm:text-[11px] font-mono tabular-nums font-semibold text-orange-700 dark:text-orange-400 mt-0.5 sm:mt-1">
                        +{projectedDeltaStats.deltaDistrictKm2.toFixed(2)} km² proy. 14d
                      </div>
                    )}
                    {showStripTechDetails && hasCombinedUnion && (
                      <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        Sat.: {satDistKm2.toFixed(2)} · BFS: {topoDistrictKm2.toFixed(2)} km²
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="px-3 sm:px-4 py-2.5 sm:py-3 sm:border-r border-black/[0.06] dark:border-white/[0.08] min-w-0">
                <div className="text-[10.5px] sm:text-[11px] font-medium text-slate-600 dark:text-slate-400 truncate">
                  Buffer externo (5 km)
                </div>
                {!hasSatNewFlood && !srtmReady ? (
                  <div className="mt-1.5 space-y-1.5">
                    <span className="ui-skeleton h-5 sm:h-6 w-24 sm:w-28" />
                    <span className="ui-skeleton h-3 w-16 sm:w-20 block" />
                  </div>
                ) : (
                  <>
                    <div className="flex items-baseline flex-wrap gap-x-1.5 sm:gap-x-2 mt-0.5">
                      <span className="text-[19px] sm:text-2xl font-mono tabular-nums font-bold tracking-tight text-amber-700 dark:text-amber-400 whitespace-nowrap">
                        {mainBuffer5kmKm2.toFixed(2)}
                        <span className="text-[11px] sm:text-xs font-medium text-amber-700/80 dark:text-amber-400/80 ml-0.5 sm:ml-1">
                          km²
                        </span>
                      </span>
                      <span className="text-[10.5px] sm:text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {mainBufferPct.toFixed(1)}% · {Math.round(mainBuffer5kmKm2 * 100).toLocaleString('es-PY')} ha
                      </span>
                    </div>
                    {isForecastLayerActive && (
                      <div className="text-[10.5px] sm:text-[11px] font-mono tabular-nums font-semibold text-orange-700 dark:text-orange-400 mt-0.5 sm:mt-1">
                        +{projectedDeltaStats.deltaBuffer5kmKm2.toFixed(2)} km² proy. 14d
                      </div>
                    )}
                    {showStripTechDetails && hasCombinedUnion && (
                      <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                        Sat.: {satBufKm2.toFixed(2)} · BFS: {topoBuffer5kmKm2.toFixed(2)} km²
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="col-span-2 sm:col-span-1 border-t sm:border-t-0 border-black/[0.06] dark:border-white/[0.08] px-3 sm:px-4 py-2 sm:py-3 flex sm:block items-baseline justify-between gap-2 min-w-0">
                <div className="text-[10.5px] sm:text-[11px] font-medium text-slate-600 dark:text-slate-400 shrink-0">
                  Total área analizada
                </div>
                {!hasSatNewFlood && !srtmReady ? (
                  <div className="mt-1 sm:mt-1.5 space-y-1.5">
                    <span className="ui-skeleton h-5 sm:h-6 w-24 sm:w-28" />
                    <span className="ui-skeleton h-3 w-16 sm:w-20 block" />
                  </div>
                ) : (
                  <div className="sm:mt-0.5">
                    <div className="flex items-baseline justify-end sm:justify-start flex-wrap gap-x-1.5 sm:gap-x-2">
                      <span className="text-[19px] sm:text-2xl font-mono tabular-nums font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {mainTotalKm2.toFixed(2)}
                        <span className="text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400 ml-0.5 sm:ml-1">
                          km²
                        </span>
                      </span>
                      <span className="text-[10.5px] sm:text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {mainTotalPct.toFixed(1)}% · {Math.round(mainTotalKm2 * 100).toLocaleString('es-PY')} ha
                      </span>
                    </div>
                    {isForecastLayerActive && (
                      <div className="text-[10.5px] sm:text-[11px] font-mono tabular-nums font-semibold text-orange-700 dark:text-orange-400 mt-0.5 sm:mt-1 text-right sm:text-left">
                        +{projectedDeltaStats.deltaTotalKm2.toFixed(2)} km² proy. 14d · +{forecastProjection.deltaM.toFixed(2)} m
                      </div>
                    )}
                    {showStripTechDetails && hasCombinedUnion && (
                      <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 text-right sm:text-left">
                        Sat.: {satTotKm2.toFixed(2)} · BFS: {topoTotalKm2.toFixed(2)} km²
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 xl:grid-cols-12">
        {/* Real Interactive Satellite + SRTM Map Column */}
        <div
          className={`${
            simplified
              ? 'xl:col-span-12'
              : 'xl:col-span-7 border-b xl:border-b-0 xl:border-r border-black/[0.06] dark:border-white/[0.08]'
          } p-3 sm:p-4 flex flex-col`}
        >
          <div
            ref={mapWrapperRef}
            className={
              isMapFullscreen
                ? 'apple-map-fullscreen bg-[#e8ecf2] dark:bg-[#181c26] overflow-hidden'
                : `relative isolate z-0 w-full ${
                    simplified
                      ? 'h-[400px] sm:h-[520px] xl:h-[560px]'
                      : 'h-[380px] sm:h-[520px] xl:h-[600px]'
                  } border border-black/[0.08] dark:border-white/[0.1] rounded-2xl overflow-hidden bg-[#e8ecf2] dark:bg-[#181c26]`
            }
          >
            <div
              ref={mapContainerRef}
              className="w-full h-full cursor-crosshair"
            />

            {/* Floating Fullscreen Controls (Apple Maps style) */}
            {isMapFullscreen ? (
              <div
                style={{top: 'max(env(safe-area-inset-top, 0px), 12px)'}}
                className="absolute inset-x-3 z-[980] flex items-center justify-between gap-2 pointer-events-none"
              >
                <div className="apple-map-control pointer-events-auto rounded-full px-3.5 h-10 inline-flex items-center gap-2 text-xs font-semibold min-w-0 max-w-[58vw]">
                  <span className="truncate">{district.name}</span>
                  <span className="hidden sm:inline font-normal opacity-50" aria-hidden="true">·</span>
                  <span className="hidden sm:inline font-mono font-medium text-[11px] opacity-75">
                    {renderMode === 'flood-risk'
                      ? 'Riesgo IRI'
                      : renderMode === 'hypsometric'
                        ? 'Elevación'
                        : '5 Pisos'}
                  </span>
                </div>
                <div className="flex items-center gap-2 pointer-events-auto shrink-0">
                  <button
                    type="button"
                    onClick={fitMapToAoi}
                    aria-label="Encuadrar área de estudio"
                    className="apple-map-control h-10 px-3 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold active:scale-95 cursor-pointer"
                  >
                    <LocateFixed className="w-4 h-4 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
                    <span className="hidden sm:inline">Encuadrar</span>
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

            {/* Compact Click Popover strictly clamped inside map container */}
            {clickPopupOpen &&
              popupPixel &&
              (() => {
                const wrapW = mapWrapperRef.current?.clientWidth ?? 520;
                const wrapH = mapWrapperRef.current?.clientHeight ?? 600;
                const pad = 12;
                const popW = Math.min(340, Math.max(250, wrapW - pad * 2));
                const maxPopH = Math.max(180, wrapH - pad * 2);
                const estCardH = Math.min(340, maxPopH);

                const preferLeft =
                  popupPixel.x > wrapW * 0.55
                    ? popupPixel.x - popW - 14
                    : popupPixel.x + 14;
                const clampedLeft = Math.max(
                  pad,
                  Math.min(Math.max(pad, wrapW - popW - pad), preferLeft)
                );

                const preferTop =
                  popupPixel.y > wrapH * 0.55
                    ? popupPixel.y - estCardH - 12
                    : popupPixel.y + 12;
                const clampedTop = Math.max(
                  pad,
                  Math.min(Math.max(pad, wrapH - estCardH - pad), preferTop)
                );

                const barrioProps = selectedBarrio?.properties;
                const barrioStats = (() => {
                  if (!selectedBarrio || !barrioProps) return null;
                  let totalInBarrio = 0;
                  let atRiskInBarrio = 0;
                  let atRiskUnitsInBarrio = 0;
                  if (evaluatedBuildings.items.length > 0) {
                    for (const b of evaluatedBuildings.items) {
                      try {
                        if (
                          booleanPointInPolygon(
                            [b.centerLon, b.centerLat],
                            selectedBarrio
                          )
                        ) {
                          totalInBarrio++;
                          if (
                            b.riskLevel === 'Crítico' ||
                            b.riskLevel === 'Alto'
                          ) {
                            atRiskInBarrio++;
                            atRiskUnitsInBarrio += b.unitsEstimated;
                          }
                        }
                      } catch {
                        // ignore invalid point/polygon check
                      }
                    }
                  }
                  return {
                    name: barrioProps.barrio || 'Barrio sin nombre',
                    distrito: barrioProps.distrito || district.name,
                    claveBar: barrioProps.claveBar || '',
                    totalInBarrio,
                    atRiskInBarrio,
                    atRiskUnitsInBarrio,
                  };
                })();

                const isNarrowMap = wrapW < 520;
                return (
                  <div
                    role="dialog"
                    aria-label="Detalle del punto seleccionado y barrio INE"
                    style={
                      isNarrowMap
                        ? {
                            left: '10px',
                            right: '10px',
                            bottom: '10px',
                            maxHeight: `${Math.min(280, Math.round(wrapH * 0.62))}px`,
                          }
                        : {
                            left: `${clampedLeft}px`,
                            top: `${clampedTop}px`,
                            width: `${popW}px`,
                            maxHeight: `${maxPopH}px`,
                          }
                    }
                    className="ui-sheet-in sm:ui-popover-in absolute z-[1000] overflow-y-auto apple-popover rounded-[20px] text-xs"
                  >
                    <div className="sticky top-0 z-10 flex items-start justify-between gap-2 px-3.5 py-2.5 bg-white/85 dark:bg-[#161820]/85 backdrop-blur-xl border-b border-black/[0.06] dark:border-white/[0.08]">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-[13px] tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                            {barrioStats ? formatBarrioLabel(barrioStats.name) : selectedPoint.label}
                          </span>
                          <span
                            className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold text-white shrink-0"
                            style={{backgroundColor: clickedInspection.risk.color}}
                          >
                            IRI {clickedInspection.risk.iriScore} · {clickedInspection.risk.level}
                          </span>
                        </div>
                        <div className="text-[10.5px] font-mono text-[#6e6e73] dark:text-[#a1a1aa] mt-0.5 truncate">
                          {selectedPoint.lat.toFixed(5)}, {selectedPoint.lon.toFixed(5)} ·{' '}
                          {isGaul
                            ? clickedInspection.inDistrict
                              ? `${district.name}`
                              : `Buffer +${clickedInspection.distFromDistrictKm.toFixed(2)} km`
                            : `Radio ${radiusKm.toFixed(1)} km`}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setClickPopupOpen(false);
                          setBarrioSelectionActive(false);
                        }}
                        aria-label="Cerrar ventana emergente y deseleccionar barrio"
                        className="inline-flex items-center justify-center w-7 h-7 text-[#515154] hover:text-[#1d1d1f] dark:text-[#d4d4d8] dark:hover:text-white rounded-full bg-black/[0.06] hover:bg-black/[0.11] dark:bg-white/[0.1] dark:hover:bg-white/[0.18] active:scale-95 cursor-pointer shrink-0 transition-all"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>

                    <div className="p-2.5 space-y-2 text-[11px]">
                      {barrioStats && (
                        <div className="rounded-lg border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/30 px-2.5 py-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-amber-900 dark:text-amber-200 truncate">
                              Barrio INE 2024: {formatBarrioLabel(barrioStats.name)}
                            </span>
                            {barrioStats.claveBar && (
                              <span className="text-[10px] font-mono text-amber-700 dark:text-amber-300 shrink-0">
                                #{barrioStats.claveBar}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-amber-800/90 dark:text-amber-300/90 mt-0.5">
                            {evaluatedBuildings.items.length > 0
                              ? `Edificaciones en este barrio (vista): ${barrioStats.totalInBarrio} · ${barrioStats.atRiskInBarrio} en riesgo Crítico/Alto (~${Math.round(
                                  barrioStats.atRiskUnitsInBarrio *
                                    combinedExposure.calibratedFactor
                                ).toLocaleString('es-PY')} hab.)`
                              : 'Acerca el mapa (zoom ≥ 14) para cruzar edificaciones en este barrio'}
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-1.5">
                        <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.045] px-2.5 py-2">
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa]">
                            Altitud / Pendiente
                          </div>
                          <div className="font-mono font-semibold tabular-nums text-[#1d1d1f] dark:text-white mt-0.5">
                            {clickedInspection.elev.toFixed(1)} m · {clickedInspection.slope.toFixed(1)}°
                          </div>
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                            {clickedInspection.zone.label}
                          </div>
                        </div>

                        <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.045] px-2.5 py-2">
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa]">
                            Sobre cota río
                          </div>
                          <div className="font-mono font-semibold tabular-nums text-[#33658A] dark:text-[#55DDE0] mt-0.5">
                            {clickedInspection.risk.heightAboveRiverM >= 0 ? '+' : ''}
                            {clickedInspection.risk.heightAboveRiverM.toFixed(1)} m
                          </div>
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                            {liveHydro?.dmhLevelM != null
                              ? `${liveHydro.dmhStation}: ${liveHydro.dmhLevelM.toFixed(2)} m`
                              : `Base ${riverBaselineM.toFixed(1)} m`}
                          </div>
                        </div>

                        <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.045] px-2.5 py-2">
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa]">
                            Caudal GloFAS
                          </div>
                          <div className="font-mono font-semibold tabular-nums text-[#1d1d1f] dark:text-white mt-0.5">
                            {liveHydro?.glofasDischargeM3s != null
                              ? `${Math.round(liveHydro.glofasDischargeM3s).toLocaleString('es-PY')} m³/s`
                              : 'Sincronizando...'}
                          </div>
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                            {liveHydro?.glofasForecastPeakM3s != null
                              ? `Pico 14d: ${Math.round(liveHydro.glofasForecastPeakM3s).toLocaleString('es-PY')} m³/s`
                              : liveHydro?.geoglowsRiverId != null
                                ? `GEOGLOWS #${liveHydro.geoglowsRiverId}`
                                : 'Pronóstico regional'}
                          </div>
                        </div>

                        <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.025] dark:bg-white/[0.045] px-2.5 py-2">
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa]">
                            Riesgo local (450 m)
                          </div>
                          <div className="font-mono font-semibold tabular-nums text-[#1d1d1f] dark:text-white mt-0.5">
                            {clickedInspection.nearbyAtRiskUnits > 0
                              ? `~${clickedInspection.estimatedPopAtRisk.toLocaleString('es-PY')} hab.`
                              : '0 hab. en riesgo'}
                          </div>
                          <div className="text-[10px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
                            {clickedInspection.nearbyAtRiskUnits > 0
                              ? `${clickedInspection.nearbyAtRiskUnits} viv. · ${combinedExposure.calibratedFactor.toFixed(2)} h/v`
                              : `Factor ${combinedExposure.calibratedFactor.toFixed(2)} h/v`}
                          </div>
                        </div>
                      </div>

                      {(useConnectedBfs && clickedInspection.bfsCell) ||
                      (isForecastLayerActive &&
                        clickedInspection.inProjectedExpansion &&
                        clickedInspection.projBfsCell) ? (
                        <div className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.035] px-2.5 py-1.5 text-[10px] font-mono space-y-0.5">
                          {useConnectedBfs && clickedInspection.bfsCell && (
                            <div className="text-sky-700 dark:text-sky-400">
                              {clickedInspection.bfsCell.isIsolatedDepression
                                ? 'BFS: Depresión aislada sin conexión al cauce'
                                : clickedInspection.bfsCell.connected
                                  ? clickedInspection.bfsCell.state === 1
                                    ? 'BFS: Cauce fluvial conectado'
                                    : `BFS: Conectado al río (lámina ~${clickedInspection.bfsCell.depthM.toFixed(1)} m)`
                                  : `BFS: Fuera de lámina actual (${bfsTargetWaterM.toFixed(2)} m)`}
                            </div>
                          )}
                          {isForecastLayerActive &&
                            clickedInspection.inProjectedExpansion &&
                            clickedInspection.projBfsCell && (
                              <div className="font-semibold text-orange-700 dark:text-orange-400">
                                Proyección 14d: +lámina ~{clickedInspection.projBfsCell.depthM.toFixed(1)} m (cota {projectedBfsTargetWaterM.toFixed(2)} m)
                              </div>
                            )}
                        </div>
                      ) : null}
                    </div>
                  </div>
                );
              })()}
          </div>

          {/* Dynamic Color Legend */}
          {simplified ? (
            <div className="w-full mt-3.5 space-y-2.5 rounded-2xl bg-black/[0.025] dark:bg-white/[0.04] px-3.5 py-3">
              {renderMode === 'flood-risk' ? (
                <>
                  <div
                    className="h-2.5 w-full rounded-full"
                    style={{
                      background:
                        'linear-gradient(90deg, #00b87c 0%, #10b981 28%, #eab308 50%, #ea580c 72%, #dc2626 100%)',
                    }}
                  />
                  <div className="flex justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                    <span className="text-emerald-700 dark:text-emerald-400">Segura</span>
                    <span className="text-amber-700 dark:text-amber-400">Media</span>
                    <span className="text-orange-700 dark:text-orange-400">Alta</span>
                    <span className="text-red-700 dark:text-red-400">Peligro</span>
                  </div>
                </>
              ) : (
                <>
                  <div
                    className="h-2.5 w-full rounded-full"
                    style={{
                      background:
                        'linear-gradient(90deg, #1d4ed8 0%, #0ea5e9 20%, #10b981 42%, #eab308 65%, #f97316 84%, #991b1b 100%)',
                    }}
                  />
                  <div className="flex justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
                    <span>Zona baja ({district.minElevM} m)</span>
                    <span>Media</span>
                    <span>Zona alta ({district.maxElevM} m)</span>
                  </div>
                </>
              )}

              <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-700 dark:text-slate-200 pt-1">
                {isGaul && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3.5 h-1 rounded-full inline-block bg-sky-500 shrink-0" />
                    Límite de ciudad
                  </span>
                )}
                {(renderMode === 'flood-risk' ||
                  highlightSafeZones ||
                  showPolysOverlay) && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 inline-block bg-[#00c896] rounded-sm shrink-0" />
                    Zona segura
                  </span>
                )}
                {useConnectedBfs && bfsFloodResult.realDemReady && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 inline-block bg-[#0ea5e9] rounded-sm shrink-0" />
                    Agua actual
                  </span>
                )}
                {isForecastLayerActive && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 inline-block bg-[#f97316] rounded-sm shrink-0" />
                    Posible crecida
                  </span>
                )}
                {showCoastalDefenses && activeDistrictDefenses.length > 0 && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3.5 h-1 rounded-full inline-block bg-amber-500 shrink-0" />
                    Defensas
                  </span>
                )}
                {showHandOverlay && bfsFloodResult.handArr && (
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 inline-block bg-[#c026d3] rounded-sm shrink-0" />
                    Zonas bajas de lluvia
                  </span>
                )}
                {showSatelliteWater && (
                  <>
                    {(satWaterMode === 'both' ||
                      satWaterMode === 'new-only' ||
                      satWaterMode === 'current' ||
                      satWaterMode === 'raw-direct') && (
                      <span className="inline-flex items-center gap-2 font-medium">
                        <span className="w-3 h-3 inline-block bg-[#00e5ff] rounded-sm shrink-0" />
                        Crecida nueva
                      </span>
                    )}
                    {(satWaterMode === 'both' ||
                      satWaterMode === 'november' ||
                      satWaterMode === 'current') && (
                      <span className="inline-flex items-center gap-2 font-medium">
                        <span className="w-3 h-3 inline-block bg-[#1764AD] rounded-sm shrink-0" />
                        Agua del río
                      </span>
                    )}
                  </>
                )}
                {showPolysOverlay && (
                  <>
                    <span className="inline-flex items-center gap-2 font-medium">
                      <span className="w-3 h-3 inline-block bg-red-600 rounded-sm shrink-0" />
                      Vivienda en peligro
                    </span>
                    <span className="inline-flex items-center gap-2 font-medium">
                      <span className="w-3 h-3 inline-block bg-orange-600 rounded-sm shrink-0" />
                      Riesgo alto
                    </span>
                  </>
                )}
              </div>
            </div>
          ) : (
          <div className="w-full mt-3 space-y-2">
            {renderMode === 'flood-risk' ? (
              <>
                <div
                  className="h-2 w-full rounded-sm border border-slate-200 dark:border-slate-700"
                  style={{
                    background:
                      'linear-gradient(90deg, #00b87c 0%, #10b981 28%, #eab308 50%, #ea580c 72%, #dc2626 100%)',
                  }}
                />
                <div className="flex justify-between gap-2 text-[10px] sm:text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  <span>IRI 0 · Segura</span>
                  <span className="hidden sm:inline">Moderado</span>
                  <span>Alto</span>
                  <span>Crítico (&lt;+6 m)</span>
                </div>
              </>
            ) : (
              <>
                <div
                  className="h-2 w-full rounded-sm border border-slate-200 dark:border-slate-700"
                  style={{
                    background:
                      'linear-gradient(90deg, #1d4ed8 0%, #0ea5e9 20%, #10b981 42%, #eab308 65%, #f97316 84%, #991b1b 100%)',
                  }}
                />
                <div className="flex justify-between text-[10.5px] sm:text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  <span>{district.minElevM} m</span>
                  <span>
                    {Math.round(
                      district.minElevM +
                        (district.maxElevM - district.minElevM) * 0.33
                    )}{' '}
                    m
                  </span>
                  <span>
                    {Math.round(
                      district.minElevM +
                        (district.maxElevM - district.minElevM) * 0.66
                    )}{' '}
                    m
                  </span>
                  <span>{district.maxElevM} m</span>
                </div>
              </>
            )}

            <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 text-[10.5px] sm:text-[11px] text-slate-600 dark:text-slate-400 pt-0.5">
              {isGaul && (
                <span className="inline-flex items-center gap-1.5 font-medium text-sky-700 dark:text-sky-400">
                  <span className="w-3 h-0.5 inline-block bg-sky-500" />
                  Límite distrital
                </span>
              )}
              {(renderMode === 'flood-risk' ||
                highlightSafeZones ||
                showPolysOverlay) && (
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                  <span className="w-2.5 h-2.5 inline-block bg-[#00c896] border border-emerald-900 rounded-xs" />
                  Zona segura
                </span>
              )}
              {useConnectedBfs && bfsFloodResult.realDemReady && (
                <span className="inline-flex items-center gap-1.5 font-medium text-sky-700 dark:text-sky-400">
                  <span className="w-2.5 h-2.5 inline-block bg-[#0ea5e9] border border-sky-900 rounded-xs" />
                  Inundación BFS actual ({bfsTargetWaterM.toFixed(1)} m
                  {bfsFloodResult.slopeActive ? ' · pend.' : ''})
                </span>
              )}
              {isForecastLayerActive && (
                <span className="inline-flex items-center gap-1.5 font-medium text-orange-700 dark:text-orange-400">
                  <span className="w-2.5 h-2.5 inline-block bg-[#f97316] border border-[#c2410c] rounded-xs" />
                  Proyección 14d (+{forecastProjection.deltaM.toFixed(2)} m · {projectedBfsTargetWaterM.toFixed(2)} m
                  {forecastProjection.peakDate ? ` · ${forecastProjection.peakDate}` : ''})
                </span>
              )}
              {showCoastalDefenses && activeDistrictDefenses.length > 0 && (
                <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-400">
                  <span className="w-3.5 h-0.5 inline-block bg-amber-500" />
                  Defensas (OSM · cresta ref.)
                </span>
              )}
              {showHandOverlay && bfsFloodResult.handArr && (
                <span className="inline-flex items-center gap-1.5 font-medium text-fuchsia-700 dark:text-fuchsia-400">
                  <span className="w-2.5 h-2.5 inline-block bg-[#c026d3] border border-fuchsia-950 rounded-xs" />
                  HAND pluvial (≤ 2.5 m)
                </span>
              )}
              {customDemMeta && (
                <span className="inline-flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-400">
                  DEM propio activo ({customDemMeta.fileName})
                </span>
              )}
              {fieldPoints.length > 0 && (
                <span className="inline-flex items-center gap-1.5 font-medium text-blue-700 dark:text-blue-400">
                  <span className="w-2.5 h-2.5 inline-block bg-[#2563eb] border border-white rounded-full" />
                  Campo ({fieldPoints.length} · {fieldValidationStats.accuracyPct}% acierto)
                </span>
              )}
              {showSatelliteWater && (
                <>
                  {satWaterMode === 'raw-direct' && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-purple-700 dark:text-purple-400">
                      <span className="w-2.5 h-2.5 inline-block bg-[#a55bff] border border-purple-900 rounded-xs" />
                      Agua directa (PB04+)
                    </span>
                  )}
                  {(satWaterMode === 'both' ||
                    satWaterMode === 'new-only' ||
                    satWaterMode === 'current') && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-cyan-700 dark:text-cyan-400">
                      <span className="w-2.5 h-2.5 inline-block bg-[#00e5ff] border border-cyan-800 rounded-xs" />
                      Crecida nueva
                    </span>
                  )}
                  {(satWaterMode === 'both' ||
                    satWaterMode === 'november' ||
                    satWaterMode === 'current') && (
                    <span className="inline-flex items-center gap-1.5 font-medium text-blue-700 dark:text-blue-400">
                      <span className="w-2.5 h-2.5 inline-block bg-[#1764AD] border border-blue-950 rounded-xs" />
                      {satWaterMode === 'current' ? 'Agua actual' : 'Cauce JRC'}
                    </span>
                  )}
                </>
              )}
              {showPolysOverlay && (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 inline-block bg-red-600 rounded-xs" />
                    Vivienda Crítica
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 inline-block bg-orange-600 rounded-xs" />
                    Riesgo Alto
                  </span>
                  <span className="font-mono text-slate-600 dark:text-slate-300 inline-flex items-center gap-2">
                    {buildingsStatus === 'loading'
                      ? `· Cargando viviendas de ${selectedBarrio?.properties?.barrio || 'barrio'}...`
                      : !selectedBarrio && importedBuildings.length === 0
                        ? '· Carga en pausa · selecciona un barrio en el mapa para cargar viviendas'
                        : (
                            <>
                              <span>
                                · {evaluatedBuildings.totalCount.toLocaleString('es-PY')} edificios
                                {selectedBarrio?.properties?.barrio
                                  ? ` en ${selectedBarrio.properties.barrio}`
                                  : ''}{' '}
                                ({evaluatedBuildings.atRiskCount.toLocaleString('es-PY')} en riesgo)
                              </span>
                              {selectedBarrio && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBarrioSelectionActive(false);
                                    setClickPopupOpen(false);
                                  }}
                                  className="px-2 py-0.5 text-[11px] font-sans font-semibold rounded bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100 cursor-pointer"
                                >
                                  Deseleccionar
                                </button>
                              )}
                            </>
                          )}
                  </span>
                </>
              )}
            </div>
          </div>
          )}
        </div>

        {/* Right: Tabbed Inspector + SRTM Profile + Field Validation */}
        <div
          className={
            simplified
              ? 'hidden'
              : 'xl:col-span-5 flex flex-col bg-slate-50/40 dark:bg-slate-900/30'
          }
        >
          {/* Clean Segmented Tabs */}
          <div className="px-4 pt-3 pb-2.5 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-slate-900/60">
            <div
              role="tablist"
              aria-label="Panel de inspección y perfil"
              className="grid grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg"
            >
              {(
                [
                  {id: 'inspector', label: 'Inspector'},
                  {id: 'profile', label: 'Perfil SRTM'},
                  {
                    id: 'field',
                    label:
                      fieldPoints.length > 0
                        ? `Campo (${fieldPoints.length})`
                        : 'Campo',
                  },
                ] as const
              ).map((tab) => {
                const active = rightPanelTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setRightPanelTab(tab.id)}
                    className={`px-2 py-1.5 rounded-md text-xs font-semibold transition-all duration-150 cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="p-4 flex-1 flex flex-col gap-4 overflow-y-auto">
            {rightPanelTab === 'inspector' && (
              <div className="ui-fade-in flex flex-col gap-3.5 flex-1">
                <div className="border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:shadow-none space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {activePoint.label}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                        {activePoint.lat.toFixed(4)}, {activePoint.lon.toFixed(4)}
                      </div>
                    </div>
                    <span
                      className="inline-flex items-center gap-1.5 text-[11px] font-semibold shrink-0"
                      style={{color: activeInspection.risk.color}}
                    >
                      <span
                        className="w-2 h-2 rounded-full inline-block shrink-0"
                        style={{backgroundColor: activeInspection.risk.color}}
                        aria-hidden="true"
                      />
                      {activeInspection.risk.level}
                    </span>
                  </div>

                  {isGaul && (
                    <div className="text-[11px] font-medium text-sky-800 dark:text-sky-300 bg-sky-50/80 dark:bg-sky-950/45 border border-sky-200/70 dark:border-sky-800/70 rounded-lg px-2.5 py-1.5">
                      {activeInspection.inDistrict
                        ? `Dentro de ${district.name} (${district.department})`
                        : activeInspection.distFromDistrictKm <= radiusKm
                          ? `Buffer ${radiusKm.toFixed(1)} km (~${activeInspection.distFromDistrictKm.toFixed(2)} km fuera del límite)`
                          : 'Fuera del límite del distrito'}
                    </div>
                  )}

                  <div className="grid grid-cols-3 divide-x divide-slate-200/80 dark:divide-slate-800 py-2.5 border-y border-slate-200/80 dark:border-slate-800">
                    <div className="pr-2">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Altitud {activeInspection.isRealDem ? 'SRTM' : 'Ref.'}
                      </div>
                      <div className="text-xl font-mono tabular-nums font-bold tracking-tight text-slate-900 dark:text-white mt-0.5">
                        {activeInspection.elev.toFixed(1)}
                        <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-0.5">
                          m
                        </span>
                      </div>
                    </div>
                    <div className="px-3">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Sobre cota
                      </div>
                      <div className="text-xl font-mono tabular-nums font-bold tracking-tight text-slate-900 dark:text-white mt-0.5">
                        {activeInspection.risk.heightAboveRiverM >= 0 ? '+' : ''}
                        {activeInspection.risk.heightAboveRiverM.toFixed(1)}
                        <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-0.5">
                          m
                        </span>
                      </div>
                    </div>
                    <div className="pl-3">
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Índice IRI
                      </div>
                      <div
                        className="text-xl font-mono tabular-nums font-bold tracking-tight mt-0.5"
                        style={{color: activeInspection.risk.color}}
                      >
                        {activeInspection.risk.iriScore}
                        <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-0.5">
                          /100
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-slate-500 dark:text-slate-400">
                      Exposición local (INE)
                    </span>
                    <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                      {activeInspection.nearbyAtRiskUnits > 0
                        ? `~${activeInspection.estimatedPopAtRisk.toLocaleString('es-PY')} hab. (${activeInspection.nearbyAtRiskUnits} viv.)`
                        : '0 hab. en riesgo'}
                    </span>
                  </div>

                  <div className="bg-slate-50/80 dark:bg-slate-800/45 border border-slate-200/70 dark:border-slate-800 rounded-lg px-3 py-2.5 text-xs text-slate-700 dark:text-slate-300 leading-relaxed space-y-1.5">
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        Dato del sitio:{' '}
                      </span>
                      {activeInspection.fact}
                    </div>
                    {useConnectedBfs && activeInspection.bfsCell && (
                      <div className="space-y-0.5 text-[11px] font-mono text-sky-700 dark:text-sky-400 pt-1 border-t border-slate-200/70 dark:border-slate-700/60">
                        <div>
                          {activeInspection.bfsCell.isIsolatedDepression
                            ? 'BFS: Depresión aislada (sin conexión hidráulica)'
                            : activeInspection.bfsCell.connected
                              ? activeInspection.bfsCell.state === 1
                                ? 'BFS: Cauce fluvial principal'
                                : `BFS: Desborde conectado (~${activeInspection.bfsCell.depthM.toFixed(1)} m a ${activeInspection.bfsCell.localTargetM.toFixed(2)} m)`
                              : `BFS: Terreno alto fuera de lámina (${activeInspection.bfsCell.localTargetM.toFixed(2)} m)`}
                        </div>
                        {isForecastLayerActive && activeInspection.inProjectedExpansion && activeInspection.projBfsCell && (
                          <div className="font-semibold text-orange-700 dark:text-orange-400">
                            Proyección 14d ({forecastProjection.peakDate ?? 'pico'}): expansión adicional (~{activeInspection.projBfsCell.depthM.toFixed(1)} m a {projectedBfsTargetWaterM.toFixed(2)} m)
                          </div>
                        )}
                        {activeInspection.bfsCell.handM !== null && (
                          <div
                            className={
                              activeInspection.bfsCell.handM <= 2.5
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-slate-600 dark:text-slate-400'
                            }
                          >
                            HAND pluvial: {activeInspection.bfsCell.handM.toFixed(1)} m
                            {activeInspection.bfsCell.handM <= 2.5
                              ? ' · sensible a raudales'
                              : ''}
                            {hydroProfile.isPluvialFocus
                              ? ` (${bfsFloodResult.pluvialHotspotPct}% ≤ 2.5 m)`
                              : ''}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {district.id === 'asuncion' ? (
                  <div className="flex flex-col flex-1 min-h-0">
                    <div className="flex items-center justify-between gap-2 mb-1.5 px-0.5">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Puntos críticos en Asunción
                      </span>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {ASUNCION_LANDMARKS.length} sitios
                      </span>
                    </div>
                    <div className="divide-y divide-slate-200/80 dark:divide-slate-800 border border-slate-200/90 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 max-h-60 overflow-y-auto">
                      {ASUNCION_LANDMARKS.map((lm) => {
                        const isSelected =
                          Math.abs(selectedPoint.lat - lm.lat) < 0.0005 &&
                          Math.abs(selectedPoint.lon - lm.lon) < 0.0005;
                        const lmRisk = computeFloodRiskIndex(
                          lm.elevationM,
                          2.0,
                          riverBaselineM,
                          {districtDatumM: district.riverBaselineM}
                        );
                        return (
                          <button
                            key={lm.id}
                            type="button"
                            onClick={() =>
                              void triggerPointInspection(lm.lat, lm.lon, lm.name, true)
                            }
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                              isSelected
                                ? 'bg-sky-50 dark:bg-sky-950/60 text-sky-950 dark:text-sky-200 font-semibold'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/70 text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            <span className="truncate">{lm.name}</span>
                            <span className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                              <span
                                className="text-[11px] font-medium"
                                style={{color: lmRisk.color}}
                              >
                                {lmRisk.level}
                              </span>
                              <span className="text-slate-900 dark:text-slate-100">
                                {lm.elevationM} m
                              </span>
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 space-y-2.5 text-xs">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      Ficha Geográfica · {district.name} ({district.department})
                    </div>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                      {district.summary}
                    </p>
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300">
                      <div>Sistema: {district.riverSystem}</div>
                      <div className="text-right">
                        Rango: {district.minElevM} – {district.maxElevM} m
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {rightPanelTab === 'profile' && (
              <div className="ui-fade-in flex flex-col gap-3.5 flex-1">
                <div className="relative border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:shadow-none space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Perfil SRTM O→E
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Umbral crítico: <span className="font-mono font-semibold text-red-600 dark:text-red-400">{floodCritElev.toFixed(1)} m</span> · clic en la curva para inspeccionar
                      </div>
                    </div>
                    <span className="text-xs font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400 shrink-0">
                      ΔN {profileLatOffsetKm >= 0 ? '+' : ''}
                      {profileLatOffsetKm.toFixed(1)} km
                    </span>
                  </div>

                  <div className="relative pt-1">
                    <svg
                      viewBox={`0 0 ${profileSvgWidth} ${profileSvgHeight}`}
                      className="w-full h-48 block cursor-crosshair"
                      aria-label="Perfil topográfico Oeste a Este (clic para inspeccionar)"
                      onClick={async (e) => {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const svgX =
                          ((e.clientX - rect.left) / rect.width) * profileSvgWidth;
                        const minX = padX;
                        const maxX = profileSvgWidth - 14;
                        const ratio = Math.max(
                          0,
                          Math.min(1, (svgX - minX) / (maxX - minX))
                        );
                        const idxFloat = ratio * (crossSection.points.length - 1);
                        const samplePt =
                          crossSection.points[Math.round(idxFloat)] ??
                          crossSection.points[0];
                        if (!samplePt) return;

                        setSelectedPoint({
                          lat: samplePt.lat,
                          lon: samplePt.lon,
                          label: `Corte O→E (${samplePt.xKm >= 0 ? '+' : ''}${samplePt.xKm.toFixed(1)} km)`,
                        });
                        setClickPopupOpen(false);

                        const real = await sampleRealTerrariumElevation(
                          samplePt.lat,
                          samplePt.lon,
                          12
                        );
                        if (real) {
                          setClickedRealSrtm({
                            lat: samplePt.lat,
                            lon: samplePt.lon,
                            elevM: real.elevM,
                            slopeDeg: real.slopeDeg,
                          });
                        }

                        const ptElev = real ? real.elevM : samplePt.elev;
                        const yNorm =
                          (ptElev - minElevAxis) /
                          Math.max(1, maxElevAxis - minElevAxis);
                        const svgY =
                          profileSvgHeight -
                          padBottom -
                          Math.max(0, Math.min(1, yNorm)) *
                            (profileSvgHeight - padTop - padBottom);
                        setProfilePopupAnchor({
                          leftPct:
                            ((minX + ratio * (maxX - minX)) / profileSvgWidth) * 100,
                          topPct: (svgY / profileSvgHeight) * 100,
                        });
                      }}
                    >
                      {elevTicks.map((elevTick) => {
                        const y =
                          profileSvgHeight -
                          padBottom -
                          ((elevTick - minElevAxis) /
                            Math.max(1, maxElevAxis - minElevAxis)) *
                            (profileSvgHeight - padTop - padBottom);
                        return (
                          <g key={elevTick}>
                            <line
                              x1={padX}
                              y1={y}
                              x2={profileSvgWidth - 14}
                              y2={y}
                              className="stroke-slate-200 dark:stroke-slate-800"
                              strokeWidth="1"
                            />
                            <text
                              x={padX - 6}
                              y={y + 3.5}
                              textAnchor="end"
                              className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
                            >
                              {elevTick}m
                            </text>
                          </g>
                        );
                      })}

                      <line
                        x1={padX}
                        y1={floodLineY}
                        x2={profileSvgWidth - 14}
                        y2={floodLineY}
                        stroke="#dc2626"
                        strokeWidth="1.2"
                        strokeDasharray="4 3"
                      />

                      <path d={profileAreaPath} fill="rgba(2, 132, 199, 0.16)" />
                      <path
                        d={profilePath}
                        fill="none"
                        stroke="#0ea5e9"
                        strokeWidth="2.2"
                      />

                      {profilePopupAnchor && (
                        <circle
                          cx={(profilePopupAnchor.leftPct / 100) * profileSvgWidth}
                          cy={(profilePopupAnchor.topPct / 100) * profileSvgHeight}
                          r="4.5"
                          fill="#0ea5e9"
                          stroke="#ffffff"
                          strokeWidth="1.5"
                        />
                      )}

                      <text
                        x={padX}
                        y={profileSvgHeight - 6}
                        className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
                      >
                        -{crossSection.halfSpan.toFixed(1)} km (O)
                      </text>
                      <text
                        x={profileSvgWidth - 14}
                        y={profileSvgHeight - 6}
                        textAnchor="end"
                        className="fill-slate-500 dark:fill-slate-400 text-[10px] font-mono"
                      >
                        +{crossSection.halfSpan.toFixed(1)} km (E)
                      </text>
                    </svg>

                    {profilePopupAnchor && (
                      <div
                        role="dialog"
                        aria-label="Detalle del punto en el perfil topográfico"
                        style={{
                          left: `${Math.max(16, Math.min(84, profilePopupAnchor.leftPct))}%`,
                          top: `${Math.max(8, Math.min(92, profilePopupAnchor.topPct))}%`,
                        }}
                        className="ui-popover-in absolute z-30 w-64 max-w-[calc(100%-20px)] apple-popover rounded-2xl p-3 text-[11px] -translate-x-1/2 -translate-y-[calc(100%+10px)]"
                      >
                        <div className="flex items-start justify-between gap-2 pb-1.5 mb-1.5 border-b border-black/[0.06] dark:border-white/[0.08]">
                          <div className="min-w-0">
                            <div className="font-semibold text-[12px] tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7] truncate">
                              {selectedPoint.label}
                            </div>
                            <div className="text-[10px] font-mono text-[#6e6e73] dark:text-[#a1a1aa]">
                              {selectedPoint.lat.toFixed(4)},{' '}
                              {selectedPoint.lon.toFixed(4)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setProfilePopupAnchor(null)}
                            aria-label="Cerrar detalle de perfil"
                            className="inline-flex items-center justify-center w-6 h-6 text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white rounded-full bg-black/[0.06] dark:bg-white/[0.1] cursor-pointer shrink-0 transition-colors"
                          >
                            <X className="w-3 h-3" aria-hidden="true" />
                          </button>
                        </div>
                        <div className="space-y-1 text-[10px]">
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-400">
                              Altitud:
                            </span>
                            <strong className="font-mono text-slate-900 dark:text-slate-100">
                              {clickedInspection.elev.toFixed(1)} m (
                              {clickedInspection.slope.toFixed(1)}°)
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-400">
                              Crecida s/cota:
                            </span>
                            <strong className="font-mono text-sky-700 dark:text-sky-400">
                              {clickedInspection.risk.heightAboveRiverM >= 0
                                ? '+'
                                : ''}
                              {clickedInspection.risk.heightAboveRiverM.toFixed(1)} m
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-400">
                              Riesgo IRI:
                            </span>
                            <strong
                              className="font-mono"
                              style={{color: clickedInspection.risk.color}}
                            >
                              {clickedInspection.risk.iriScore}/100 (
                              {clickedInspection.risk.level})
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-400">
                              Cauce actual:
                            </span>
                            <strong className="font-mono text-slate-900 dark:text-slate-100">
                              {liveHydro?.glofasDischargeM3s != null
                                ? `${Math.round(liveHydro.glofasDischargeM3s).toLocaleString('es-PY')} m³/s`
                                : 'Sincronizando...'}
                            </strong>
                          </div>
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-600 dark:text-slate-400">
                              Población en riesgo:
                            </span>
                            <strong className="font-mono text-slate-900 dark:text-slate-100">
                              {clickedInspection.nearbyAtRiskUnits > 0
                                ? `~${clickedInspection.estimatedPopAtRisk.toLocaleString('es-PY')} hab.`
                                : '0 hab. en riesgo'}
                            </strong>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <label
                        htmlFor="transect-slider"
                        className="font-medium text-slate-700 dark:text-slate-300"
                      >
                        Desplazar corte Norte / Sur
                      </label>
                      <button
                        type="button"
                        onClick={() => setProfileLatOffsetKm(0)}
                        className="text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                      >
                        Centrar
                      </button>
                    </div>
                    <input
                      id="transect-slider"
                      type="range"
                      min={(-maxNsOffsetKm).toFixed(1)}
                      max={maxNsOffsetKm.toFixed(1)}
                      step="0.3"
                      value={profileLatOffsetKm}
                      onChange={(e) =>
                        setProfileLatOffsetKm(parseFloat(e.target.value))
                      }
                      className="w-full"
                    />
                    <div className="flex justify-between text-[10px] font-mono text-slate-400 dark:text-slate-500">
                      <span>Sur (−{maxNsOffsetKm.toFixed(1)} km)</span>
                      <span>Centro (0.0 km)</span>
                      <span>Norte (+{maxNsOffsetKm.toFixed(1)} km)</span>
                    </div>
                  </div>
                </div>

                <div className="border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5 bg-white/80 dark:bg-slate-900/60 text-xs text-slate-600 dark:text-slate-400 space-y-1.5">
                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                    Referencia rápida del transecto
                  </div>
                  <div className="grid grid-cols-2 gap-2 font-mono tabular-nums text-[11px]">
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Cota base:</span>{' '}
                      <strong className="text-slate-900 dark:text-slate-100">
                        {riverBaselineM.toFixed(2)} m
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500 dark:text-slate-400">Umbral rojo:</span>{' '}
                      <strong className="text-red-600 dark:text-red-400">
                        {floodCritElev.toFixed(2)} m
                      </strong>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {rightPanelTab === 'field' && (
              <div className="ui-fade-in flex flex-col gap-3.5 flex-1">
                <div className="border border-slate-200/90 dark:border-slate-800 rounded-xl p-4 bg-white dark:bg-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:shadow-none space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Validación de campo
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate max-w-[260px]">
                        Punto activo: {activePoint.label}
                      </div>
                    </div>
                    {fieldPoints.length > 0 && (
                      <button
                        type="button"
                        onClick={clearFieldValidationPoints}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Limpiar
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        addFieldValidationPoint(
                          activePoint.lat,
                          activePoint.lon,
                          'inundado',
                          activePoint.label
                        )
                      }
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" aria-hidden="true" />
                      Marcar inundado
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        addFieldValidationPoint(
                          activePoint.lat,
                          activePoint.lon,
                          'seco',
                          activePoint.label
                        )
                      }
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                      Marcar seco
                    </button>
                  </div>

                  {fieldPoints.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1">
                      <div className="font-medium text-slate-700 dark:text-slate-300">
                        Sin puntos registrados todavía
                      </div>
                      <p className="text-[11px] leading-relaxed">
                        Haz clic en cualquier ubicación del mapa y regístrala como inundada o seca para calcular acierto e índice IoU frente al modelo.
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-4 divide-x divide-slate-200/80 dark:divide-slate-800 py-2 border-y border-slate-200/80 dark:border-slate-800 text-center">
                        <div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            Acierto
                          </div>
                          <div className="text-sm font-mono tabular-nums font-bold text-slate-900 dark:text-white mt-0.5">
                            {fieldValidationStats.accuracyPct}%
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            IoU
                          </div>
                          <div className="text-sm font-mono tabular-nums font-bold text-sky-700 dark:text-sky-400 mt-0.5">
                            {fieldValidationStats.iouPct !== null
                              ? `${fieldValidationStats.iouPct}%`
                              : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            FP
                          </div>
                          <div className="text-sm font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                            {fieldValidationStats.fp}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400">
                            FN
                          </div>
                          <div className="text-sm font-mono tabular-nums font-bold text-red-600 dark:text-red-400 mt-0.5">
                            {fieldValidationStats.fn}
                          </div>
                        </div>
                      </div>

                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 -mx-1 px-1">
                        {fieldPoints.map((fp) => (
                          <div
                            key={fp.id}
                            className="flex items-center justify-between gap-2 py-2 text-xs"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                void triggerPointInspection(fp.lat, fp.lon, fp.label, true)
                              }
                              className="flex items-center gap-2 min-w-0 text-left text-slate-700 dark:text-slate-300 hover:text-sky-700 dark:hover:text-sky-400 cursor-pointer"
                            >
                              <span
                                className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                                  fp.status === 'inundado' ? 'bg-sky-600' : 'bg-slate-400'
                                }`}
                              />
                              <span className="truncate">
                                <span className="font-semibold">
                                  {fp.status === 'inundado' ? 'Inundado' : 'Seco'}
                                </span>{' '}
                                · {fp.label}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => removeFieldValidationPoint(fp.id)}
                              aria-label="Eliminar punto de validación"
                              className="text-slate-400 hover:text-red-500 p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                            >
                              <X className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
