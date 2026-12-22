import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import L from 'leaflet';
import type {Feature, MultiPolygon, Polygon} from 'geojson';
import {
  AlertOctagon,
  AlertTriangle,
  Crosshair,
  ExternalLink,
  LifeBuoy,
  Maximize2,
  Megaphone,
  Minimize2,
  RefreshCw,
  RouteOff,
  ShieldCheck,
  Users,
  Waves,
} from 'lucide-react';
import {apiUrl} from '../utils/apiBase';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {getDistrictBoundaryPolygon} from '../data/asuncionTopography';
import type {EvaluatedShelter} from '../utils/shelterExcelParser';
import type {IneDistrictCensusStats} from '../utils/ineCensusClient';
import type {LiveHydroSummary} from './HydrologyLivePanel';
import {
  type IsolatedPocket,
  type IsolationSimulationResult,
  type IsolationSummarySnapshot,
  type SimCrossingInput,
  type SimWaterwayPath,
  computeStudyBounds,
  ensureIsolationDemLoaded,
  runIsolationSimulation,
} from '../utils/isolationSimulator';

interface CorteInvisiblePanelProps {
  district: ParaguayDistrict;
  riverBaselineM: number;
  liveHydro: LiveHydroSummary;
  ineStats: IneDistrictCensusStats | null;
  shelters: EvaluatedShelter[];
  isVisible: boolean;
  simplified?: boolean;
  onSummaryChange?: (summary: IsolationSummarySnapshot) => void;
  onOpenBulletin?: () => void;
}

const SCENARIO_PRESETS: Array<{label: string; deltaM: number; hint: string}> = [
  {label: 'Actual', deltaM: 0.0, hint: 'Cota actual'},
  {label: '+1.0 m', deltaM: 1.0, hint: 'Subida moderada'},
  {label: '+2.0 m', deltaM: 2.0, hint: 'Crecida importante'},
  {label: '+3.5 m', deltaM: 3.5, hint: 'Crecida severa'},
  {label: '+5.0 m', deltaM: 5.0, hint: 'Escenario extremo'},
];

function priorityBadgeClass(p: IsolatedPocket['priority']): string {
  if (p === 'Crítica') {
    return 'bg-red-500/12 text-red-700 dark:text-red-300 border-red-500/25';
  }
  if (p === 'Alta') {
    return 'bg-amber-500/14 text-amber-800 dark:text-amber-300 border-amber-500/25';
  }
  return 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25';
}

export const CorteInvisiblePanel: React.FC<CorteInvisiblePanelProps> = ({
  district,
  riverBaselineM,
  liveHydro,
  ineStats,
  shelters,
  isVisible,
  simplified = false,
  onSummaryChange,
  onOpenBulletin,
}) => {
  const [deltaM, setDeltaM] = useState<number>(2.0);
  const [basemap, setBasemap] = useState<'street' | 'sat'>('street');
  const [isMapFullscreen, setIsMapFullscreen] = useState<boolean>(false);
  const [selectedPocketId, setSelectedPocketId] = useState<string | null>(null);

  const [districtFeature, setDistrictFeature] =
    useState<Feature<Polygon | MultiPolygon> | null>(null);
  const [waterways, setWaterways] = useState<SimWaterwayPath[]>([]);
  const [crossings, setCrossings] = useState<SimCrossingInput[]>([]);
  const [loadingGeo, setLoadingGeo] = useState<boolean>(false);
  const [demReadyTick, setDemReadyTick] = useState<number>(0);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseTileRef = useRef<L.TileLayer | null>(null);
  const imageOverlayRef = useRef<L.ImageOverlay | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const boundaryLayerRef = useRef<L.LayerGroup | null>(null);
  const lastFitDistrictRef = useRef<string>('');
  const pendingFitRef = useRef<boolean>(true);
  const fetchGenRef = useRef<number>(0);

  const fallbackBoundary = useMemo(
    () => getDistrictBoundaryPolygon(district),
    [district]
  );

  const loadDistrictContext = useCallback(async () => {
    const gen = ++fetchGenRef.current;
    setLoadingGeo(true);
    let feature: Feature<Polygon | MultiPolygon> | null = null;
    try {
      const geoResp = await fetch(
        apiUrl(
          `/api/geo/district?name=${encodeURIComponent(district.name)}&alt=${encodeURIComponent(
            district.gaulAdm2
          )}&lat=${district.lat}&lon=${district.lon}`
        )
      );
      if (gen !== fetchGenRef.current) return;
      if (geoResp.ok) {
        const geoJson = (await geoResp.json()) as {
          feature: Feature<Polygon | MultiPolygon> | null;
        };
        feature = geoJson.feature ?? null;
        setDistrictFeature(feature);
      } else {
        setDistrictFeature(null);
      }
    } catch {
      if (gen !== fetchGenRef.current) return;
      setDistrictFeature(null);
    }

    const studyBounds = computeStudyBounds(district, feature);

    // Fetch real DEM tiles & OSM waterways in parallel
    const demPromise = ensureIsolationDemLoaded(studyBounds).then(() => {
      if (gen === fetchGenRef.current) setDemReadyTick((t) => t + 1);
    });

    const wwPromise = (async () => {
      try {
        const resp = await fetch(
          apiUrl(
            `/api/geo/waterways?south=${studyBounds.south.toFixed(4)}&west=${studyBounds.west.toFixed(
              4
            )}&north=${studyBounds.north.toFixed(4)}&east=${studyBounds.east.toFixed(
              4
            )}&centerLat=${district.lat.toFixed(5)}&centerLon=${district.lon.toFixed(5)}`
          )
        );
        if (gen !== fetchGenRef.current) return;
        if (resp.ok) {
          const data = (await resp.json()) as {
            waterways?: SimWaterwayPath[];
            crossings?: SimCrossingInput[];
          };
          setWaterways(Array.isArray(data.waterways) ? data.waterways : []);
          setCrossings(Array.isArray(data.crossings) ? data.crossings : []);
        } else {
          setWaterways([]);
          setCrossings([]);
        }
      } catch {
        if (gen !== fetchGenRef.current) return;
        setWaterways([]);
        setCrossings([]);
      }
    })();

    await Promise.all([demPromise, wwPromise]);
    if (gen === fetchGenRef.current) setLoadingGeo(false);
  }, [district]);

  useEffect(() => {
    void loadDistrictContext();
    setSelectedPocketId(null);
    pendingFitRef.current = true;
  }, [loadDistrictContext]);

  const effectiveBaseM = useMemo(() => {
    if (
      liveHydro.dmhEstimatedWaterMsnm != null &&
      Number.isFinite(liveHydro.dmhEstimatedWaterMsnm) &&
      Math.abs(liveHydro.dmhEstimatedWaterMsnm - riverBaselineM) < 8
    ) {
      return riverBaselineM;
    }
    return riverBaselineM;
  }, [liveHydro.dmhEstimatedWaterMsnm, riverBaselineM]);

  const simResult = useMemo<IsolationSimulationResult | null>(() => {
    if (!isVisible) return null;
    void demReadyTick;
    return runIsolationSimulation({
      district,
      districtFeature,
      baseRiverM: effectiveBaseM,
      deltaM,
      waterways,
      crossings,
      shelters,
      populationTotal: ineStats?.populationTotal ?? null,
      gridSize: simplified ? 96 : 112,
    });
  }, [
    isVisible,
    demReadyTick,
    district,
    districtFeature,
    effectiveBaseM,
    deltaM,
    waterways,
    crossings,
    shelters,
    ineStats?.populationTotal,
    simplified,
  ]);

  useEffect(() => {
    if (!simResult || !onSummaryChange) return;
    onSummaryChange({
      deltaM: simResult.deltaM,
      targetWaterM: simResult.targetWaterM,
      pocketsCount: simResult.pockets.length,
      isolatedHa: simResult.isolatedTotalHa,
      estimatedPop: simResult.estimatedPopulationIsolated,
      cutCrossingsCount: simResult.cutCrossingsCount,
      topPocketLabel: simResult.pockets[0]?.label,
      topCutCrossing: simResult.crossings.find((c) => c.status === 'cortado')?.title,
    });
  }, [simResult, onSummaryChange]);

  // Fullscreen body scroll lock & Escape handler
  useEffect(() => {
    const refresh = () => {
      try {
        mapRef.current?.invalidateSize({animate: false});
      } catch {
        /* ignore */
      }
    };
    const r = window.requestAnimationFrame(refresh);
    const t = window.setTimeout(refresh, 180);
    if (!isMapFullscreen) {
      return () => {
        window.cancelAnimationFrame(r);
        window.clearTimeout(t);
      };
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setIsMapFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener('keydown', onKey);
      window.cancelAnimationFrame(r);
      window.clearTimeout(t);
    };
  }, [isMapFullscreen]);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [district.lat, district.lon],
      zoom: 12,
      zoomControl: true,
    });

    const boundaryLayer = L.layerGroup().addTo(map);
    const markersLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    boundaryLayerRef.current = boundaryLayer;
    markersLayerRef.current = markersLayer;

    const ro = new ResizeObserver(() => {
      mapRef.current?.invalidateSize({animate: false});
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      baseTileRef.current = null;
      imageOverlayRef.current = null;
      markersLayerRef.current = null;
      boundaryLayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Basemap switcher (Esri World Street Map / World Imagery — reliable, keyless)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseTileRef.current) {
      map.removeLayer(baseTileRef.current);
      baseTileRef.current = null;
    }
    const url =
      basemap === 'street'
        ? 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}'
        : 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
    const layer = L.tileLayer(url, {
      maxNativeZoom: 18,
      maxZoom: 19,
      attribution:
        basemap === 'street'
          ? '© Esri · OpenStreetMap'
          : 'Imágenes: Esri World Imagery',
      zIndex: 1,
    }).addTo(map);
    layer.bringToBack();
    baseTileRef.current = layer;
  }, [basemap]);

  // Fit bounds when tab opens or district changes
  useEffect(() => {
    if (!isVisible || !mapRef.current) return;
    const fitNow = () => {
      const map = mapRef.current;
      if (!map) return;
      map.invalidateSize({animate: false});
      if (pendingFitRef.current || lastFitDistrictRef.current !== district.id) {
        const b = computeStudyBounds(district, districtFeature);
        map.fitBounds(
          [
            [b.south, b.west],
            [b.north, b.east],
          ],
          {padding: [16, 16], maxZoom: 13, animate: false}
        );
        lastFitDistrictRef.current = district.id;
        pendingFitRef.current = false;
      }
    };
    const r = window.requestAnimationFrame(fitNow);
    const t = window.setTimeout(fitNow, 150);
    return () => {
      window.cancelAnimationFrame(r);
      window.clearTimeout(t);
    };
  }, [isVisible, district, districtFeature]);

  // Draw district boundary
  useEffect(() => {
    const group = boundaryLayerRef.current;
    if (!group) return;
    group.clearLayers();
    if (districtFeature) {
      L.geoJSON(districtFeature, {
        style: {
          color: '#0f172a',
          weight: 1.75,
          dashArray: '5 4',
          fillOpacity: 0,
        },
        interactive: false,
      }).addTo(group);
    } else {
      L.polygon(
        fallbackBoundary.map((p) => [p.lat, p.lon] as [number, number]),
        {
          color: '#0f172a',
          weight: 1.75,
          dashArray: '5 4',
          fillOpacity: 0,
          interactive: false,
        }
      ).addTo(group);
    }
  }, [districtFeature, fallbackBoundary]);

  // Draw simulation raster + island markers + cut crossings + safe shelters
  useEffect(() => {
    const map = mapRef.current;
    const markers = markersLayerRef.current;
    if (!map || !markers || !simResult) return;

    if (imageOverlayRef.current) {
      map.removeLayer(imageOverlayRef.current);
      imageOverlayRef.current = null;
    }

    if (simResult.overlayDataUrl) {
      const b = simResult.bounds;
      const overlay = L.imageOverlay(
        simResult.overlayDataUrl,
        [
          [b.south, b.west],
          [b.north, b.east],
        ],
        {opacity: 0.9, interactive: false, zIndex: 250}
      ).addTo(map);
      imageOverlayRef.current = overlay;
    }

    markers.clearLayers();

    // Cut & at-risk crossings
    for (const cr of simResult.crossings) {
      if (cr.status === 'transitable') continue;
      const isCut = cr.status === 'cortado';
      L.circleMarker([cr.lat, cr.lon], {
        radius: isCut ? 5.5 : 4,
        color: '#ffffff',
        weight: 1.5,
        fillColor: isCut ? '#dc2626' : '#f59e0b',
        fillOpacity: 0.95,
      })
        .bindTooltip(
          `${isCut ? 'Cruce cortado' : 'En riesgo'}: ${cr.title} (${cr.waterwayName})`,
          {direction: 'top'}
        )
        .addTo(markers);
    }

    // Safe shelters in the study view
    const b = simResult.bounds;
    for (const sh of shelters) {
      if (
        sh.zoneStatus !== 'segura' ||
        sh.lat === null ||
        sh.lon === null ||
        sh.lat < b.south - 0.04 ||
        sh.lat > b.north + 0.04 ||
        sh.lon < b.west - 0.04 ||
        sh.lon > b.east + 0.04
      ) {
        continue;
      }
      L.circleMarker([sh.lat, sh.lon], {
        radius: 5.5,
        color: '#ffffff',
        weight: 1.75,
        fillColor: '#059669',
        fillOpacity: 0.95,
      })
        .bindTooltip(`Refugio seguro: ${sh.name}`, {direction: 'top'})
        .addTo(markers);
    }

    // Numbered isolated pocket markers
    for (const pocket of simResult.pockets) {
      const isSelected = pocket.id === selectedPocketId;
      const bg =
        pocket.priority === 'Crítica'
          ? '#dc2626'
          : pocket.priority === 'Alta'
            ? '#ea580c'
            : '#0284c7';
      const icon = L.divIcon({
        className: '',
        html: `<div style="display:flex;align-items:center;justify-content:center;width:${isSelected ? 32 : 26}px;height:${isSelected ? 32 : 26}px;border-radius:9999px;background:${bg};color:#fff;font-weight:700;font-size:${isSelected ? 13 : 11}px;border:2.5px solid #fff;box-shadow:0 4px 14px rgba(0,0,0,0.35);">${pocket.index}</div>`,
        iconSize: [isSelected ? 32 : 26, isSelected ? 32 : 26],
        iconAnchor: [isSelected ? 16 : 13, isSelected ? 16 : 13],
      });
      const marker = L.marker([pocket.centroidLat, pocket.centroidLon], {icon});
      marker.bindTooltip(
        `${pocket.label} · ${pocket.areaHa} ha secas aisladas (${pocket.priority})`,
        {direction: 'top', offset: [0, -10]}
      );
      marker.on('click', () => {
        setSelectedPocketId(pocket.id);
      });
      marker.addTo(markers);
    }
  }, [simResult, shelters, selectedPocketId]);

  const fitStudyArea = () => {
    const map = mapRef.current;
    if (!map) return;
    const b = computeStudyBounds(district, districtFeature);
    map.fitBounds(
      [
        [b.south, b.west],
        [b.north, b.east],
      ],
      {padding: [16, 16], maxZoom: 13}
    );
  };

  const focusPocket = (pocket: IsolatedPocket) => {
    setSelectedPocketId(pocket.id);
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [pocket.bounds.south - 0.008, pocket.bounds.west - 0.008],
        [pocket.bounds.north + 0.008, pocket.bounds.east + 0.008],
      ],
      {padding: [28, 28], maxZoom: 15}
    );
    mapContainerRef.current?.scrollIntoView({behavior: 'smooth', block: 'nearest'});
  };

  return (
    <div className="space-y-4 sm:space-y-5 w-full min-w-0 max-w-full overflow-x-clip">
      {/* Header + Scenario Simulator Bar */}
      <section className="apple-surface rounded-[22px] p-4 sm:p-5 space-y-4 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="inline-flex items-center gap-2 text-[#ea580c] dark:text-[#fb923c] text-xs font-semibold">
              <RouteOff className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Simulador de Corte Invisible</span>
            </div>
            <h2 className="text-[16px] sm:text-lg font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug">
              Zonas que quedan atrapadas como isla · {district.name}
            </h2>
            <p className="text-xs sm:text-[13px] text-[#6e6e73] dark:text-[#a1a1aa] max-w-3xl leading-relaxed">
              {simplified
                ? 'Detecta barrios y zonas altas que no se inundan pero pueden quedar aisladas cuando el agua corta las calles y puentes de salida.'
                : 'Análisis de conectividad sobre el terreno real (DEM + cauces y puentes OSM). Identifica bolsones secos rodeados por lámina de agua para priorizar ambulancias, lanchas y logística antes del encierro.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadDistrictContext()}
              disabled={loadingGeo}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-medium bg-white dark:bg-white/[0.06] border border-black/[0.09] dark:border-white/[0.12] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.12] cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingGeo ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {loadingGeo ? 'Actualizando...' : 'Recalcular'}
            </button>
            {onOpenBulletin && (
              <button
                type="button"
                onClick={onOpenBulletin}
                className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full text-xs font-semibold bg-[#0071e3] hover:bg-[#0077ed] dark:bg-[#0a84ff] text-white cursor-pointer whitespace-nowrap"
              >
                <Megaphone className="w-3.5 h-3.5" aria-hidden="true" />
                Armar boletín
              </button>
            )}
          </div>
        </div>

        {/* River Level Delta Control */}
        <div className="rounded-2xl bg-black/[0.025] dark:bg-white/[0.04] border border-black/[0.055] dark:border-white/[0.07] p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              ¿Cuánto sube el agua sobre la cota base ({effectiveBaseM.toFixed(1)} m)?
            </div>
            <div className="inline-flex items-baseline gap-2 tabular-nums">
              <span className="text-base sm:text-lg font-bold text-[#ea580c] dark:text-[#fb923c]">
                +{deltaM.toFixed(1)} m
              </span>
              <span className="text-[11.5px] text-[#6e6e73] dark:text-[#a1a1aa]">
                (Cota simulada: {(effectiveBaseM + deltaM).toFixed(1)} m s.n.m.)
              </span>
            </div>
          </div>

          <input
            type="range"
            aria-label="Metros de subida del río simulada"
            min={0}
            max={5.5}
            step={0.1}
            value={deltaM}
            onChange={(e) => setDeltaM(parseFloat(e.target.value))}
            className="w-full"
          />

          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            {SCENARIO_PRESETS.map((preset) => {
              const active = Math.abs(deltaM - preset.deltaM) < 0.05;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setDeltaM(preset.deltaM)}
                  title={preset.hint}
                  className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#ea580c] text-white border-[#ea580c]'
                      : 'bg-white dark:bg-white/[0.06] text-[#1d1d1f] dark:text-[#f5f5f7] border-black/[0.08] dark:border-white/[0.11] hover:bg-black/[0.04]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="apple-surface rounded-2xl px-3.5 py-3 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[#ea580c] dark:text-[#fb923c]">
            <RouteOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Zonas aisladas</span>
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums text-[#1d1d1f] dark:text-white">
              {simResult?.pockets.length ?? 0}
            </span>
            <span className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] tabular-nums truncate">
              {simResult ? `${simResult.isolatedTotalHa} ha secas` : '—'}
            </span>
          </div>
        </div>

        <div className="apple-surface rounded-2xl px-3.5 py-3 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-[#6e6e73] dark:text-[#a1a1aa]">
            <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Riesgo de encierro</span>
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-xl font-bold tabular-nums text-[#1d1d1f] dark:text-white">
              {simResult && simResult.estimatedPopulationIsolated > 0
                ? `~${simResult.estimatedPopulationIsolated.toLocaleString('es-PY')}`
                : '0'}
            </span>
            <span className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
              {ineStats?.populationTotal ? 'hab. est.' : 'sin censo'}
            </span>
          </div>
        </div>

        <div className="apple-surface rounded-2xl px-3.5 py-3 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-red-700 dark:text-red-400">
            <AlertOctagon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Cruces cortados</span>
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-xl font-bold tabular-nums text-[#1d1d1f] dark:text-white">
              {simResult?.cutCrossingsCount ?? 0}
            </span>
            <span className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] tabular-nums truncate">
              {simResult ? `de ${simResult.totalCrossingsEvaluated}` : '—'}
            </span>
          </div>
        </div>

        <div className="apple-surface rounded-2xl px-3.5 py-3 min-w-0">
          <div className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-sky-700 dark:text-sky-400">
            <Waves className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">Agua estimada</span>
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-xl font-bold tabular-nums text-[#1d1d1f] dark:text-white">
              {simResult ? simResult.floodedAreaKm2.toFixed(1) : '0.0'}
            </span>
            <span className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">km²</span>
          </div>
        </div>
      </div>

      {/* Interactive Map + Pockets List */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 min-w-0">
        <section className="xl:col-span-8 apple-surface rounded-[22px] overflow-hidden min-w-0">
          <div className="px-3.5 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/70 flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-full bg-black/[0.055] dark:bg-white/[0.08]">
              <button
                type="button"
                onClick={() => setBasemap('street')}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                  basemap === 'street'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-xs'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa]'
                }`}
              >
                Vial
              </button>
              <button
                type="button"
                onClick={() => setBasemap('sat')}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all cursor-pointer ${
                  basemap === 'sat'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-xs'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa]'
                }`}
              >
                Satélite
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={fitStudyArea}
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <Crosshair className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#2997ff]" aria-hidden="true" />
                <span className="hidden sm:inline">Encuadrar</span>
              </button>
              <button
                type="button"
                onClick={() => setIsMapFullscreen((v) => !v)}
                aria-label="Pantalla completa"
                className="inline-flex items-center gap-1 h-8 px-2.5 rounded-full border border-black/[0.09] dark:border-white/[0.11] bg-white dark:bg-white/[0.06] text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Expandir</span>
              </button>
            </div>
          </div>

          <div
            className={
              isMapFullscreen
                ? 'apple-map-fullscreen bg-[#e8ecf2] dark:bg-[#181c26]'
                : 'relative isolate z-0 w-full h-[360px] sm:h-[470px] bg-[#e8ecf2] dark:bg-[#181c26]'
            }
          >
            <div ref={mapContainerRef} className="w-full h-full" />
            {isMapFullscreen && (
              <div
                style={{top: 'max(env(safe-area-inset-top, 0px), 12px)'}}
                className="absolute inset-x-3 z-[980] flex items-center justify-between gap-2 pointer-events-none"
              >
                <div className="apple-map-control pointer-events-auto rounded-full px-3.5 h-10 inline-flex items-center gap-2 text-xs font-semibold">
                  <span>Corte Invisible · +{deltaM.toFixed(1)} m</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIsMapFullscreen(false)}
                  className="apple-map-control pointer-events-auto h-10 px-3.5 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                >
                  <Minimize2 className="w-4 h-4" aria-hidden="true" />
                  <span>Salir</span>
                </button>
              </div>
            )}
          </div>

          {/* Clear readable legend */}
          <div className="px-3.5 py-3 border-t border-black/[0.06] dark:border-white/[0.08] bg-white/90 dark:bg-[#13151c] grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-700 dark:text-slate-200">
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="w-3.5 h-3.5 rounded-sm bg-orange-500/70 border-2 border-rose-600 inline-block shrink-0" />
              Zona seca aislada
            </span>
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="w-3.5 h-3.5 rounded-sm bg-sky-500/70 inline-block shrink-0" />
              Agua simulada
            </span>
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="w-3 h-3 rounded-full bg-red-600 border border-white inline-block shrink-0" />
              Cruce cortado
            </span>
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="w-3 h-3 rounded-full bg-emerald-600 border border-white inline-block shrink-0" />
              Refugio seguro
            </span>
          </div>
        </section>

        {/* Side List of Isolated Pockets */}
        <section className="xl:col-span-4 apple-surface rounded-[22px] overflow-hidden flex flex-col min-w-0">
          <div className="px-4 py-3 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa]/90 dark:bg-[#171922]/70 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                Bolsas detectadas ({simResult?.pockets.length ?? 0})
              </h3>
              <p className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                Tocá un sector para enfocarlo en el mapa
              </p>
            </div>
            {simResult && !simResult.usedRealDem && (
              <span className="text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                Modelo ref.
              </span>
            )}
          </div>

          <div className="p-3 space-y-2.5 overflow-y-auto max-h-[500px] flex-1">
            {simResult && simResult.pockets.length > 0 ? (
              simResult.pockets.map((pocket) => {
                const active = pocket.id === selectedPocketId;
                return (
                  <button
                    key={pocket.id}
                    type="button"
                    onClick={() => focusPocket(pocket)}
                    className={`w-full text-left rounded-2xl border p-3.5 space-y-2 transition-all cursor-pointer ${
                      active
                        ? 'border-[#ea580c] bg-orange-50/70 dark:bg-orange-950/25 shadow-xs'
                        : 'border-black/[0.07] dark:border-white/[0.09] bg-black/[0.015] dark:bg-white/[0.025] hover:bg-black/[0.035] dark:hover:bg-white/[0.05]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[#1d1d1f] dark:text-white truncate">
                          {pocket.label}
                        </div>
                        <div className="text-[11.5px] text-[#6e6e73] dark:text-[#a1a1aa] tabular-nums mt-0.5">
                          {pocket.areaHa} ha secas · +{pocket.minDryMarginM.toFixed(1)} m sobre agua
                          {pocket.estimatedPopulation > 0
                            ? ` · ~${pocket.estimatedPopulation.toLocaleString('es-PY')} hab.`
                            : ''}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold border shrink-0 ${priorityBadgeClass(pocket.priority)}`}
                      >
                        {pocket.priority}
                      </span>
                    </div>

                    <div className="flex items-start gap-1.5 text-[11.5px] text-[#515154] dark:text-[#b4b4bc]">
                      <LifeBuoy className="w-3.5 h-3.5 text-[#ea580c] dark:text-[#fb923c] shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{pocket.accessRecommendation}</span>
                    </div>

                    {pocket.nearbyCutCrossings.length > 0 && (
                      <div className="flex items-start gap-1.5 text-[11px] text-red-700 dark:text-red-300">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                        <span className="truncate">
                          {pocket.nearbyCutCrossings.length} cruce
                          {pocket.nearbyCutCrossings.length === 1 ? '' : 's'} cortado
                          {pocket.nearbyCutCrossings.length === 1 ? '' : 's'} cerca:{' '}
                          {pocket.nearbyCutCrossings[0].title}
                        </span>
                      </div>
                    )}

                    {pocket.nearestSafeShelter && (
                      <div className="pt-1.5 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium min-w-0 truncate">
                          <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">
                            {pocket.nearestSafeShelter.name} ({pocket.nearestSafeShelter.distanceKm.toFixed(1)} km)
                          </span>
                        </span>
                        {pocket.nearestSafeShelter.googleMapsUrl && (
                          <a
                            href={pocket.nearestSafeShelter.googleMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center gap-0.5 font-semibold text-[#0071e3] dark:text-[#2997ff] hover:underline shrink-0"
                          >
                            Mapa
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    )}
                  </button>
                );
              })
            ) : (
              <div className="rounded-2xl border border-dashed border-black/[0.12] dark:border-white/[0.14] p-6 text-center space-y-2">
                <ShieldCheck className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mx-auto" aria-hidden="true" />
                <div className="text-[13px] font-semibold text-[#1d1d1f] dark:text-white">
                  Sin islas detectadas con +{deltaM.toFixed(1)} m
                </div>
                <p className="text-xs text-[#6e6e73] dark:text-[#a1a1aa] leading-relaxed">
                  Con este nivel simulado no se detectan zonas secas atrapadas sin salida por tierra. Probá subir la barra de escenario para evaluar crecidas mayores.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
