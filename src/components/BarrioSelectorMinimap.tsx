import React, {useEffect, useRef, useState} from 'react';
import L from 'leaflet';
import {AlertTriangle, Crosshair, Route, ShieldCheck} from 'lucide-react';
import type {BarrioGeoFeature} from '../utils/barrioExposureScanner';
import type {
  BarrioRiskSummary,
  EvaluatedRoutingCrossing,
  SafeEvacuationRoute,
} from '../utils/safeEvacuationRouter';
import type {HazardRiskLevel} from '../utils/barrioBulletinAnalyzer';

export interface MinimapBarrioItem {
  id: string;
  name: string;
  lat: number;
  lon: number;
  feature: BarrioGeoFeature;
}

export interface MinimapShelterItem {
  id: string;
  name: string;
  lat: number;
  lon: number;
  distanceLabel: string;
}

interface BarrioSelectorMinimapProps {
  districtName: string;
  districtCenter: {lat: number; lon: number};
  barrios: MinimapBarrioItem[];
  barrioRiskMap?: Record<string, BarrioRiskSummary>;
  selectedBarrioId: string;
  selectedBarrioCenter?: {lat: number; lon: number} | null;
  nearestShelters: MinimapShelterItem[];
  selectedShelterId?: string;
  activeRoute?: SafeEvacuationRoute | null;
  hazardCrossings?: EvaluatedRoutingCrossing[];
  onSelectBarrio: (barrioId: string) => void;
  onSelectShelter?: (shelterId: string) => void;
}

const ESRI_STREET_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
const ESRI_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

const RISK_STYLE: Record<
  HazardRiskLevel,
  {fill: string; stroke: string; label: string; dot: string}
> = {
  critico: {
    fill: '#DC2626',
    stroke: '#991B1B',
    label: 'Crítico',
    dot: 'bg-red-600',
  },
  alto: {
    fill: '#EA580C',
    stroke: '#9A3412',
    label: 'Alto',
    dot: 'bg-orange-500',
  },
  vigilancia: {
    fill: '#EAB308',
    stroke: '#A16207',
    label: 'Vigilancia',
    dot: 'bg-yellow-500',
  },
  bajo: {
    fill: '#10B981',
    stroke: '#047857',
    label: 'Bajo',
    dot: 'bg-emerald-500',
  },
};

export const BarrioSelectorMinimap: React.FC<BarrioSelectorMinimapProps> = ({
  districtName,
  districtCenter,
  barrios,
  barrioRiskMap,
  selectedBarrioId,
  selectedBarrioCenter = null,
  nearestShelters,
  selectedShelterId = '',
  activeRoute = null,
  hazardCrossings = [],
  onSelectBarrio,
  onSelectShelter,
}) => {
  const [baseStyle, setBaseStyle] = useState<'vial' | 'satelite'>('vial');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseTileRef = useRef<L.TileLayer | null>(null);
  const barriosLayerRef = useRef<L.LayerGroup | null>(null);
  const connectorsLayerRef = useRef<L.LayerGroup | null>(null);
  const sheltersLayerRef = useRef<L.LayerGroup | null>(null);
  const allBoundsRef = useRef<L.LatLngBounds | null>(null);
  const polyByIdRef = useRef<Map<string, L.GeoJSON>>(new Map());
  const onSelectRef = useRef(onSelectBarrio);
  const onSelectShelterRef = useRef(onSelectShelter);
  const lastDistrictRef = useRef<string>('');
  const lastFitKeyRef = useRef<string>('');

  onSelectRef.current = onSelectBarrio;
  onSelectShelterRef.current = onSelectShelter;

  // Initialize Leaflet map once on mount
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [districtCenter.lat, districtCenter.lon],
      zoom: 12,
      zoomControl: true,
      attributionControl: true,
    });

    const baseLayer = L.tileLayer(ESRI_STREET_URL, {
      maxNativeZoom: 18,
      maxZoom: 19,
      attribution: '© Esri',
    }).addTo(map);

    // Dedicated panes so safe routes, markers, and avoided crossings stay above barrio polygons
    const connectorsPane = map.createPane('connectorsPane');
    connectorsPane.style.zIndex = '620';
    connectorsPane.style.pointerEvents = 'none';

    const sheltersPane = map.createPane('sheltersPane');
    sheltersPane.style.zIndex = '650';

    const barriosLayer = L.layerGroup().addTo(map);
    const connectorsLayer = L.layerGroup().addTo(map);
    const sheltersLayer = L.layerGroup().addTo(map);

    mapRef.current = map;
    baseTileRef.current = baseLayer;
    barriosLayerRef.current = barriosLayer;
    connectorsLayerRef.current = connectorsLayer;
    sheltersLayerRef.current = sheltersLayer;

    const observer = new ResizeObserver(() => {
      if (mapRef.current) {
        mapRef.current.invalidateSize({animate: false});
      }
    });
    observer.observe(el);

    const t = window.setTimeout(() => {
      mapRef.current?.invalidateSize({animate: false});
    }, 80);

    return () => {
      window.clearTimeout(t);
      observer.disconnect();
      map.remove();
      mapRef.current = null;
      baseTileRef.current = null;
      barriosLayerRef.current = null;
      connectorsLayerRef.current = null;
      sheltersLayerRef.current = null;
      polyByIdRef.current.clear();
    };
  }, [districtCenter.lat, districtCenter.lon]);

  // Switch Esri basemap cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseTileRef.current) {
      map.removeLayer(baseTileRef.current);
    }
    const url = baseStyle === 'satelite' ? ESRI_IMAGERY_URL : ESRI_STREET_URL;
    const layer = L.tileLayer(url, {
      maxNativeZoom: 18,
      maxZoom: 19,
      attribution: '© Esri',
    }).addTo(map);
    layer.bringToBack();
    baseTileRef.current = layer;
  }, [baseStyle]);

  // Render clickable INE barrio polygons colored by real flood risk level
  const hasRiskData = Boolean(barrioRiskMap && Object.keys(barrioRiskMap).length > 0);

  useEffect(() => {
    const map = mapRef.current;
    const group = barriosLayerRef.current;
    if (!map || !group) return;

    group.clearLayers();
    polyByIdRef.current.clear();

    const combinedBounds = L.latLngBounds([]);

    barrios.forEach((b) => {
      const isSelected = b.id === selectedBarrioId;
      const risk = barrioRiskMap?.[b.id];
      const palette = risk ? RISK_STYLE[risk.level] : null;

      const baseFill = palette ? palette.fill : '#33658A';
      const baseStroke = palette
        ? isSelected
          ? '#0F172A'
          : baseStyle === 'satelite'
            ? 'rgba(255,255,255,0.85)'
            : palette.stroke
        : isSelected
          ? '#0284C7'
          : baseStyle === 'satelite'
            ? 'rgba(255,255,255,0.72)'
            : 'rgba(51,101,138,0.65)';
      const baseFillOpacity = palette
        ? isSelected
          ? 0.44
          : baseStyle === 'satelite'
            ? 0.32
            : 0.28
        : isSelected
          ? 0.34
          : 0.08;

      const layer = L.geoJSON(b.feature, {
        style: () => ({
          color: baseStroke,
          weight: isSelected ? 3.2 : 1.15,
          fillColor: baseFill,
          fillOpacity: baseFillOpacity,
        }),
      });

      const tooltipText = risk ? `${b.name} · ${risk.label}` : b.name;
      layer.bindTooltip(tooltipText, {
        sticky: true,
        direction: 'top',
        opacity: 0.96,
      });

      layer.on('mouseover', () => {
        if (b.id !== selectedBarrioId) {
          layer.setStyle({
            weight: 2.3,
            fillOpacity: Math.min(0.55, baseFillOpacity + 0.16),
          });
        }
      });

      layer.on('mouseout', () => {
        if (b.id !== selectedBarrioId) {
          layer.setStyle({
            color: baseStroke,
            weight: 1.15,
            fillOpacity: baseFillOpacity,
          });
        }
      });

      layer.on('click', () => {
        onSelectRef.current(b.id);
      });

      layer.addTo(group);
      polyByIdRef.current.set(b.id, layer);

      const bBounds = layer.getBounds();
      if (bBounds.isValid()) {
        combinedBounds.extend(bBounds);
      }
    });

    if (combinedBounds.isValid()) {
      allBoundsRef.current = combinedBounds;
      if (lastDistrictRef.current !== districtName) {
        lastDistrictRef.current = districtName;
        map.fitBounds(combinedBounds, {padding: [18, 18], animate: false});
      }
    } else {
      allBoundsRef.current = null;
      if (lastDistrictRef.current !== districtName) {
        lastDistrictRef.current = districtName;
        map.setView([districtCenter.lat, districtCenter.lon], 12, {
          animate: false,
        });
      }
    }

    const selectedLayer = polyByIdRef.current.get(selectedBarrioId);
    if (selectedLayer) {
      selectedLayer.bringToFront();
    }
  }, [
    barrios,
    barrioRiskMap,
    selectedBarrioId,
    baseStyle,
    districtName,
    districtCenter.lat,
    districtCenter.lon,
  ]);

  // Gently frame the selected barrio (and active safe route when available)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !selectedBarrioId) return;
    const fitKey = `${selectedBarrioId}|${activeRoute?.shelterId ?? ''}`;
    if (lastFitKeyRef.current === fitKey) return;

    const selectedLayer = polyByIdRef.current.get(selectedBarrioId);
    if (!selectedLayer) return;
    const bBounds = selectedLayer.getBounds();
    if (!bBounds.isValid()) return;

    if (activeRoute && activeRoute.points.length >= 2) {
      const routeBounds = L.latLngBounds(activeRoute.points);
      bBounds.extend(routeBounds);
    }

    lastFitKeyRef.current = fitKey;
    map.fitBounds(bBounds.pad(0.28), {maxZoom: 15, animate: false});
  }, [selectedBarrioId, activeRoute]);

  // Render active safe evacuation route, faint backup lines, shelter markers, and cut crossings
  const selectedBarrioLat = selectedBarrioCenter?.lat;
  const selectedBarrioLon = selectedBarrioCenter?.lon;

  useEffect(() => {
    const sheltersGroup = sheltersLayerRef.current;
    const connectorsGroup = connectorsLayerRef.current;
    if (!sheltersGroup || !connectorsGroup) return;
    sheltersGroup.clearLayers();
    connectorsGroup.clearLayers();

    const hasCenter =
      typeof selectedBarrioLat === 'number' &&
      Number.isFinite(selectedBarrioLat) &&
      typeof selectedBarrioLon === 'number' &&
      Number.isFinite(selectedBarrioLon);

    // Draw faint dashed connectors to non-active nearby safe shelters
    nearestShelters.forEach((s) => {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
      const isRouteTarget = activeRoute
        ? s.id === activeRoute.shelterId
        : s.id === selectedShelterId;

      if (hasCenter && !isRouteTarget) {
        L.polyline(
          [
            [selectedBarrioLat, selectedBarrioLon],
            [s.lat, s.lon],
          ],
          {
            pane: 'connectorsPane',
            color: '#059669',
            weight: 1.4,
            opacity: 0.4,
            dashArray: '4 6',
            interactive: false,
          }
        ).addTo(connectorsGroup);
      }
    });

    // Draw active safe evacuation route with crisp white halo underneath
    if (activeRoute && activeRoute.points.length >= 2) {
      L.polyline(activeRoute.points, {
        pane: 'connectorsPane',
        color: '#FFFFFF',
        weight: 6.5,
        opacity: 0.9,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false,
      }).addTo(connectorsGroup);

      L.polyline(activeRoute.points, {
        pane: 'connectorsPane',
        color: activeRoute.crossedLowZones ? '#D97706' : '#059669',
        weight: 3.5,
        opacity: 0.96,
        lineJoin: 'round',
        lineCap: 'round',
        interactive: false,
      }).addTo(connectorsGroup);
    }

    // Origin barrio centroid marker
    if (hasCenter) {
      L.circleMarker([selectedBarrioLat, selectedBarrioLon], {
        pane: 'connectorsPane',
        radius: 5,
        color: '#FFFFFF',
        weight: 2,
        fillColor: '#0284C7',
        fillOpacity: 1,
        interactive: false,
      }).addTo(connectorsGroup);
    }

    // Render avoided / hazardous waterway crossings near the route
    const crossingsToShow =
      activeRoute && activeRoute.avoidedCrossings.length > 0
        ? activeRoute.avoidedCrossings
        : hazardCrossings.filter((c) => c.status === 'cortado').slice(0, 8);

    crossingsToShow.forEach((x) => {
      const marker = L.circleMarker([x.lat, x.lon], {
        pane: 'sheltersPane',
        radius: 5.5,
        color: '#FFFFFF',
        weight: 1.75,
        fillColor: x.status === 'cortado' ? '#DC2626' : '#EA580C',
        fillOpacity: 0.95,
      });
      const prefix = x.status === 'cortado' ? 'Cruce cortado' : 'Cruce en riesgo';
      marker.bindTooltip(`${prefix}: ${x.title}`, {
        direction: 'top',
        offset: [0, -5],
      });
      marker.addTo(sheltersGroup);
    });

    // Render clickable safe shelter markers on top
    nearestShelters.forEach((s) => {
      if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
      const isTarget = activeRoute
        ? s.id === activeRoute.shelterId
        : s.id === selectedShelterId;

      const marker = L.circleMarker([s.lat, s.lon], {
        pane: 'sheltersPane',
        radius: isTarget ? 8.5 : 6.5,
        color: '#FFFFFF',
        weight: isTarget ? 2.5 : 2,
        fillColor: isTarget ? '#047857' : '#10B981',
        fillOpacity: 1,
      });
      marker.bindTooltip(
        `${s.name} · Seguro (${s.distanceLabel})${isTarget ? ' · Ruta activa' : ''}`,
        {
          direction: 'top',
          offset: [0, -6],
        }
      );
      if (onSelectShelterRef.current) {
        marker.on('click', () => {
          onSelectShelterRef.current?.(s.id);
        });
      }
      marker.addTo(sheltersGroup);
    });
  }, [
    nearestShelters,
    selectedBarrioLat,
    selectedBarrioLon,
    selectedShelterId,
    activeRoute,
    hazardCrossings,
  ]);

  const handleFitDistrict = () => {
    const map = mapRef.current;
    if (!map) return;
    if (allBoundsRef.current && allBoundsRef.current.isValid()) {
      map.fitBounds(allBoundsRef.current, {padding: [18, 18], animate: false});
    } else {
      map.setView([districtCenter.lat, districtCenter.lon], 12, {
        animate: false,
      });
    }
  };

  return (
    <div className="rounded-2xl border border-black/[0.08] dark:border-white/[0.1] overflow-hidden bg-white dark:bg-[#141720]">
      {/* Compact toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.03]">
        <div className="text-[11.5px] font-semibold text-[#515154] dark:text-[#b4b4bc] flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span>Tocá un barrio para seleccionarlo</span>
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            Refugios
          </span>
          {activeRoute && activeRoute.points.length >= 2 && (
            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
              <Route className="w-3.5 h-3.5" aria-hidden="true" />
              Ruta segura
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-black/[0.06] dark:bg-white/[0.08]">
            <button
              type="button"
              onClick={() => setBaseStyle('vial')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                baseStyle === 'vial'
                  ? 'bg-white dark:bg-[#232836] text-[#1d1d1f] dark:text-white shadow-2xs'
                  : 'text-[#6e6e73] dark:text-[#a1a1aa]'
              }`}
            >
              Vial
            </button>
            <button
              type="button"
              onClick={() => setBaseStyle('satelite')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                baseStyle === 'satelite'
                  ? 'bg-white dark:bg-[#232836] text-[#1d1d1f] dark:text-white shadow-2xs'
                  : 'text-[#6e6e73] dark:text-[#a1a1aa]'
              }`}
            >
              Satélite
            </button>
          </div>

          <button
            type="button"
            onClick={handleFitDistrict}
            className="inline-flex items-center gap-1 h-7 px-2.5 rounded-lg bg-black/[0.06] dark:bg-white/[0.08] hover:bg-black/[0.1] dark:hover:bg-white/[0.14] text-[11px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] transition-colors cursor-pointer"
          >
            <Crosshair className="w-3 h-3" aria-hidden="true" />
            Ver todo
          </button>
        </div>
      </div>

      {/* Interactive map */}
      <div
        ref={containerRef}
        className="w-full h-[300px] sm:h-[360px] relative z-0"
        aria-label={`Minimapa selector de barrios de ${districtName}`}
      />

      {/* Compact danger legend */}
      {hasRiskData && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 border-t border-black/[0.06] dark:border-white/[0.08] bg-black/[0.015] dark:bg-white/[0.02] text-[11px] font-medium text-[#515154] dark:text-[#b4b4bc]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {(['critico', 'alto', 'vigilancia', 'bajo'] as HazardRiskLevel[]).map(
              (lvl) => (
                <span key={lvl} className="inline-flex items-center gap-1.5">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${RISK_STYLE[lvl].dot}`}
                    aria-hidden="true"
                  />
                  {RISK_STYLE[lvl].label}
                </span>
              )
            )}
          </div>
          {hazardCrossings.some((c) => c.status === 'cortado') && (
            <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400 font-semibold">
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              Cruce bajo/cortado
            </span>
          )}
        </div>
      )}
    </div>
  );
};
