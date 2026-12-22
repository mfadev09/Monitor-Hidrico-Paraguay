// Real barrio / district hazard analyzer for Boletín Comunitario.
// Combines real DEM elevation (Terrarium/SRTM), building footprints inside the
// exact INE barrio polygon, OSM waterways/road crossings, live river level,
// local rainfall, and shelter safety status — 100% in castellano.
import bbox from '@turf/bbox';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import {
  computeFloodRiskIndex,
  sampleDistrictElevation,
  sampleDistrictSlopeDeg,
} from '../data/asuncionTopography';
import {apiUrl} from './apiBase';
import {
  type BarrioGeoFeature,
  fetchBuildingsInPolygon,
} from './barrioExposureScanner';
import {
  prefetchTerrariumBounds,
  sampleCachedTerrariumElevation,
} from './terrariumElevation';
import type {EvaluatedShelter} from './shelterExcelParser';
import type {LiveHydroSummary} from '../components/HydrologyLivePanel';
import type {LiveMapSummary} from '../components/AsuncionTopoCanvas';
import type {IsolationSummarySnapshot} from './isolationSimulator';

export type HazardRiskLevel = 'critico' | 'alto' | 'vigilancia' | 'bajo';

export interface BarrioHazardReport {
  scope: 'barrio' | 'distrito';
  label: string;
  minElevM: number;
  meanElevM: number;
  maxElevM: number;
  effectiveWaterM: number;
  marginAboveRiverM: number; // minElevM - effectiveWaterM
  meanMarginAboveRiverM: number; // meanElevM - effectiveWaterM
  usedRealDem: boolean;
  totalBuildings: number;
  criticalBuildings: number;
  highRiskBuildings: number;
  atRiskBuildings: number;
  atRiskPercent: number;
  estimatedPopAtRisk: number;
  floodedAreaKm2: number | null;
  namedWaterways: Array<{
    name: string;
    category: 'rio' | 'arroyo' | 'riachuelo';
  }>;
  crossingsCount: number;
  criticalCrossings: Array<{
    title: string;
    waterwayName: string;
    kind: 'puente-vial' | 'confluencia';
  }>;
  sheltersInsideTotal: number;
  sheltersInsideRisky: number;
  sheltersInsideCritical: number;
  riskLevel: HazardRiskLevel;
  riskLabel: 'Peligro crítico' | 'Riesgo alto' | 'En vigilancia' | 'Bajo peligro';
  verdictTitle: string;
  verdictReasons: string[];
  recommendedAction: string;
}

interface WaterwaysPayload {
  waterways?: Array<{
    name?: string;
    category?: 'rio' | 'arroyo' | 'riachuelo';
    vertices?: Array<{lat: number; lon: number}>;
  }>;
  crossings?: Array<{
    title?: string;
    waterwayName?: string;
    kind?: 'puente-vial' | 'confluencia';
    lat?: number;
    lon?: number;
  }>;
}

function isUsefulName(name: string): boolean {
  const clean = name.trim().toLowerCase();
  if (!clean) return false;
  if (clean.includes('s/n') || clean === 'sin nombre' || clean === 'arroyo' || clean === 'rio' || clean === 'río') {
    return false;
  }
  return true;
}

function formatNum(n: number): string {
  return n.toFixed(1).replace('.', ',');
}

function resolveEffectiveWaterM(
  district: ParaguayDistrict,
  riverBaselineM: number,
  liveHydro: LiveHydroSummary
): number {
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

function computeRiskVerdict(params: {
  scope: 'barrio' | 'distrito';
  label: string;
  minElevM: number;
  meanElevM: number;
  marginAboveRiverM: number;
  totalBuildings: number;
  criticalBuildings: number;
  highRiskBuildings: number;
  atRiskBuildings: number;
  atRiskPercent: number;
  estimatedPopAtRisk: number;
  floodedAreaKm2: number | null;
  namedWaterways: BarrioHazardReport['namedWaterways'];
  crossingsCount: number;
  criticalCrossings: BarrioHazardReport['criticalCrossings'];
  sheltersInsideCritical: number;
  sheltersInsideRisky: number;
  liveHydro: LiveHydroSummary;
  rainAccum24hMm: number;
  rainAdvisoryActive: boolean;
  isolationSummary: IsolationSummarySnapshot | null;
}): {
  riskLevel: HazardRiskLevel;
  riskLabel: BarrioHazardReport['riskLabel'];
  verdictTitle: string;
  verdictReasons: string[];
  recommendedAction: string;
} {
  const {
    scope,
    label,
    marginAboveRiverM,
    meanElevM,
    totalBuildings,
    criticalBuildings,
    atRiskBuildings,
    atRiskPercent,
    estimatedPopAtRisk,
    floodedAreaKm2,
    namedWaterways,
    crossingsCount,
    criticalCrossings,
    sheltersInsideCritical,
    sheltersInsideRisky,
    liveHydro,
    rainAccum24hMm,
    rainAdvisoryActive,
    isolationSummary,
  } = params;

  const isLowTerrain = marginAboveRiverM <= 1.5;
  const isVeryLowTerrain = marginAboveRiverM <= 0.6;
  const isModerateTerrain = marginAboveRiverM > 1.5 && marginAboveRiverM <= 3.5;
  const hydroCritical = liveHydro.dmhAlertStatus === 'Crítico';
  const hydroAlert = liveHydro.dmhAlertStatus === 'Alerta';
  const risingFast = (liveHydro.dmhVariationCm ?? 0) >= 15;
  const heavyRain = rainAccum24hMm >= 35 || rainAdvisoryActive;
  const moderateRain = rainAccum24hMm >= 15;
  const hasSignificantExposure =
    criticalBuildings >= 15 || atRiskPercent >= 12 || atRiskBuildings >= 60;
  const hasModerateExposure =
    criticalBuildings >= 3 || atRiskPercent >= 4 || atRiskBuildings >= 15;

  let riskLevel: HazardRiskLevel = 'bajo';
  if (
    (hydroCritical && (isLowTerrain || hasSignificantExposure)) ||
    (isVeryLowTerrain && (criticalBuildings >= 20 || heavyRain || risingFast)) ||
    (atRiskPercent >= 25 && atRiskBuildings >= 30)
  ) {
    riskLevel = 'critico';
  } else if (
    hasSignificantExposure ||
    (isLowTerrain && (hydroAlert || risingFast || heavyRain || namedWaterways.length > 0)) ||
    (sheltersInsideCritical > 0 && (hydroAlert || heavyRain))
  ) {
    riskLevel = 'alto';
  } else if (
    hasModerateExposure ||
    isLowTerrain ||
    isModerateTerrain ||
    hydroAlert ||
    risingFast ||
    moderateRain ||
    rainAdvisoryActive ||
    (isolationSummary != null && isolationSummary.pocketsCount > 0)
  ) {
    riskLevel = 'vigilancia';
  }

  const reasons: string[] = [];

  if (isVeryLowTerrain) {
    reasons.push(
      `Tiene zonas muy bajas, a solo ${formatNum(Math.max(0, marginAboveRiverM))} m del nivel de referencia del río (promedio ${formatNum(meanElevM)} m s.n.m.).`
    );
  } else if (isLowTerrain) {
    reasons.push(
      `Presenta sectores bajos a ${formatNum(marginAboveRiverM)} m sobre el nivel del río (promedio ${formatNum(meanElevM)} m s.n.m.).`
    );
  } else {
    reasons.push(
      `Su cota mínima está ${formatNum(marginAboveRiverM)} m por encima del nivel de referencia del río (promedio ${formatNum(meanElevM)} m s.n.m.).`
    );
  }

  if (totalBuildings > 0) {
    if (atRiskBuildings > 0) {
      reasons.push(
        `${atRiskBuildings.toLocaleString('es-PY')} de ${totalBuildings.toLocaleString('es-PY')} edificaciones detectadas (${atRiskPercent.toFixed(1).replace('.', ',')}%) se ubican en terreno bajo o riesgoso${estimatedPopAtRisk > 0 ? ` (~${estimatedPopAtRisk.toLocaleString('es-PY')} hab.)` : ''}.`
      );
    } else {
      reasons.push(
        `Ninguna de las ${totalBuildings.toLocaleString('es-PY')} edificaciones analizadas quedó en cota crítica con el nivel actual del río.`
      );
    }
  } else if (floodedAreaKm2 != null && floodedAreaKm2 > 0) {
    reasons.push(
      `Se estiman ${formatNum(floodedAreaKm2)} km² en zonas bajas propensas a acumular agua dentro del distrito.`
    );
  }

  if (namedWaterways.length > 0) {
    const namesList = namedWaterways
      .slice(0, 3)
      .map((w) => w.name)
      .join(', ');
    const crossingNote =
      crossingsCount > 0
        ? ` (${crossingsCount} ${crossingsCount === 1 ? 'cruce vial o confluencia' : 'cruces viales y confluencias'} en el entorno)`
        : '';
    reasons.push(`Cauces que atraviesan o bordean el sector: ${namesList}${crossingNote}.`);
  } else if (crossingsCount > 0) {
    reasons.push(
      `Se registran ${crossingsCount} ${crossingsCount === 1 ? 'cruce o puente' : 'cruces y puentes'} sobre cauces menores cercanos.`
    );
  }

  if (criticalCrossings.length > 0 && isUsefulName(criticalCrossings[0].title)) {
    reasons.push(`Punto vial a vigilar: ${criticalCrossings[0].title}.`);
  }

  if (sheltersInsideCritical > 0) {
    reasons.push(
      `Atención: ${sheltersInsideCritical} ${sheltersInsideCritical === 1 ? 'refugio registrado dentro' : 'refugios registrados dentro'} de esta zona está en cota crítica; priorizá los refugios seguros más cercanos.`
    );
  } else if (sheltersInsideRisky > 0) {
    reasons.push(
      `${sheltersInsideRisky} ${sheltersInsideRisky === 1 ? 'refugio local' : 'refugios locales'} presenta riesgo moderado ante lluvias intensas.`
    );
  }

  if (rainAdvisoryActive) {
    reasons.push('Hay un aviso meteorológico vigente en la región.');
  } else if (heavyRain) {
    reasons.push(
      `Se prevén lluvias importantes (${formatNum(rainAccum24hMm)} mm en 24 h), con riesgo de raudales en calles bajas.`
    );
  } else if (moderateRain) {
    reasons.push(
      `Se esperan lluvias moderadas (${formatNum(rainAccum24hMm)} mm en 24 h); conviene revisar desagües y arroyos.`
    );
  }

  if (scope === 'distrito' && isolationSummary && isolationSummary.pocketsCount > 0) {
    reasons.push(
      `La simulación de Corte Invisible marca ${isolationSummary.pocketsCount} ${isolationSummary.pocketsCount === 1 ? 'zona seca' : 'zonas secas'} con riesgo de aislamiento.`
    );
  }

  const labelMap: Record<HazardRiskLevel, BarrioHazardReport['riskLabel']> = {
    critico: 'Peligro crítico',
    alto: 'Riesgo alto',
    vigilancia: 'En vigilancia',
    bajo: 'Bajo peligro',
  };

  const titleMap: Record<HazardRiskLevel, string> = {
    critico: `${label}: en situación de peligro por agua`,
    alto: `${label}: riesgo alto en sectores bajos y cerca de cauces`,
    vigilancia: `${label}: en vigilancia preventiva`,
    bajo: `${label}: sin peligro inmediato por crecida`,
  };

  const actionMap: Record<HazardRiskLevel, string> = {
    critico:
      'Evitá permanecer en zonas ribereñas o calles inundadas, resguardá documentos y trasladate preventivamente al refugio seguro más cercano.',
    alto:
      'Mantenete alerta si llueve fuerte o si el río sigue subiendo. Evitá cruzar arroyos y tené ubicado tu refugio seguro más cercano.',
    vigilancia:
      'Seguí las actualizaciones del río y las lluvias antes de circular por calles bajas o puentes sobre arroyos.',
    bajo:
      'El terreno principal está en buena altura frente al río actual. Igual evitá raudales puntuales si ocurren tormentas fuertes.',
  };

  return {
    riskLevel,
    riskLabel: labelMap[riskLevel],
    verdictTitle: titleMap[riskLevel],
    verdictReasons: reasons.slice(0, 5),
    recommendedAction: actionMap[riskLevel],
  };
}

export async function analyzeBarrioHazard(params: {
  barrioFeature: BarrioGeoFeature;
  barrioDisplayName: string;
  barrioCenter: {lat: number; lon: number};
  district: ParaguayDistrict;
  riverBaselineM: number;
  liveHydro: LiveHydroSummary;
  shelters: EvaluatedShelter[];
  rainAccum24hMm: number;
  rainAdvisoryActive: boolean;
  isolationSummary: IsolationSummarySnapshot | null;
  personsPerDwelling?: number;
  signal?: AbortSignal;
}): Promise<BarrioHazardReport> {
  const {
    barrioFeature,
    barrioDisplayName,
    barrioCenter,
    district,
    riverBaselineM,
    liveHydro,
    shelters,
    rainAccum24hMm,
    rainAdvisoryActive,
    isolationSummary,
    personsPerDwelling = 3.8,
    signal,
  } = params;

  const effectiveWaterM = resolveEffectiveWaterM(district, riverBaselineM, liveHydro);
  const [rawWest, rawSouth, rawEast, rawNorth] = bbox(barrioFeature);
  const pad = 0.003; // ~330 m buffer to catch bordering arroyos and bridges
  const west = Math.max(-63.49, rawWest);
  const south = Math.max(-28.49, rawSouth);
  const east = Math.min(-53.51, rawEast);
  const north = Math.min(-18.51, rawNorth);

  // 1) Prefetch DEM + fetch buildings + fetch nearby waterways in parallel
  const demPromise = prefetchTerrariumBounds(south, north, west, east, 12).catch(
    () => undefined
  );
  const buildingsPromise = fetchBuildingsInPolygon(barrioFeature, {
    limitPerTile: 2000,
    signal,
  }).catch(() => ({buildings: [], bbox: [west, south, east, north] as [number, number, number, number]}));
  const waterwaysPromise = fetch(
    apiUrl(
      `/api/geo/waterways?south=${(south - pad).toFixed(4)}&west=${(west - pad).toFixed(4)}&north=${(north + pad).toFixed(4)}&east=${(east + pad).toFixed(4)}&centerLat=${barrioCenter.lat.toFixed(4)}&centerLon=${barrioCenter.lon.toFixed(4)}`
    ),
    {signal}
  )
    .then((r) => (r.ok ? (r.json() as Promise<WaterwaysPayload>) : null))
    .catch(() => null);

  const [, {buildings}, waterwaysPayload] = await Promise.all([
    demPromise,
    buildingsPromise,
    waterwaysPromise,
  ]);

  // 2) Sample DEM elevation across a grid strictly inside the barrio polygon
  const gridN = 9;
  const elevSamples: number[] = [];
  let usedRealDem = false;
  for (let r = 0; r < gridN; r++) {
    const lat = south + ((r + 0.5) / gridN) * (north - south);
    for (let c = 0; c < gridN; c++) {
      const lon = west + ((c + 0.5) / gridN) * (east - west);
      let inside = false;
      try {
        inside = booleanPointInPolygon([lon, lat], barrioFeature);
      } catch {
        inside = false;
      }
      if (!inside) continue;
      const real = sampleCachedTerrariumElevation(lat, lon);
      if (real) {
        usedRealDem = true;
        elevSamples.push(real.elevM);
      } else {
        elevSamples.push(sampleDistrictElevation(lat, lon, district));
      }
    }
  }
  if (elevSamples.length === 0) {
    const real = sampleCachedTerrariumElevation(barrioCenter.lat, barrioCenter.lon);
    if (real) {
      usedRealDem = true;
      elevSamples.push(real.elevM);
    } else {
      elevSamples.push(
        sampleDistrictElevation(barrioCenter.lat, barrioCenter.lon, district)
      );
    }
  }

  elevSamples.sort((a, b) => a - b);
  const minElevM = elevSamples[0];
  const maxElevM = elevSamples[elevSamples.length - 1];
  const meanElevM = elevSamples.reduce((s, v) => s + v, 0) / elevSamples.length;
  const marginAboveRiverM = minElevM - effectiveWaterM;
  const meanMarginAboveRiverM = meanElevM - effectiveWaterM;

  // 3) Evaluate buildings strictly inside the barrio polygon
  let criticalBuildings = 0;
  let highRiskBuildings = 0;
  let atRiskUnits = 0;
  for (const b of buildings) {
    const real = sampleCachedTerrariumElevation(b.centerLat, b.centerLon);
    const elev = real
      ? real.elevM
      : sampleDistrictElevation(b.centerLat, b.centerLon, district);
    const slope = real
      ? real.slopeDeg
      : sampleDistrictSlopeDeg(b.centerLat, b.centerLon, district);
    const risk = computeFloodRiskIndex(elev, slope, effectiveWaterM, {
      districtDatumM: district.riverBaselineM,
    });
    if (risk.level === 'Crítico') {
      criticalBuildings++;
      atRiskUnits += b.unitsEstimated;
    } else if (risk.level === 'Alto') {
      highRiskBuildings++;
      atRiskUnits += b.unitsEstimated;
    }
  }
  const atRiskBuildings = criticalBuildings + highRiskBuildings;
  const atRiskPercent =
    buildings.length > 0 ? (atRiskBuildings / buildings.length) * 100 : 0;
  const estimatedPopAtRisk = Math.round(atRiskUnits * personsPerDwelling);

  // 4) Find named waterways and crossings intersecting or close to the barrio
  const namedMap = new Map<string, 'rio' | 'arroyo' | 'riachuelo'>();
  for (const w of waterwaysPayload?.waterways ?? []) {
    const name = String(w.name || '').trim();
    if (!isUsefulName(name)) continue;
    const verts = Array.isArray(w.vertices) ? w.vertices : [];
    const touches = verts.some((v) => {
      if (
        v.lat < south - 0.0025 ||
        v.lat > north + 0.0025 ||
        v.lon < west - 0.0025 ||
        v.lon > east + 0.0025
      ) {
        return false;
      }
      try {
        if (booleanPointInPolygon([v.lon, v.lat], barrioFeature)) return true;
      } catch {
        // fallback to near-center check
      }
      return haversineKm(barrioCenter.lat, barrioCenter.lon, v.lat, v.lon) <= 0.65;
    });
    if (touches && !namedMap.has(name)) {
      namedMap.set(name, w.category || 'arroyo');
    }
  }

  const nearbyCrossings: BarrioHazardReport['criticalCrossings'] = [];
  let crossingsCount = 0;
  for (const c of waterwaysPayload?.crossings ?? []) {
    if (typeof c.lat !== 'number' || typeof c.lon !== 'number') continue;
    let insideOrNear = false;
    try {
      insideOrNear = booleanPointInPolygon([c.lon, c.lat], barrioFeature);
    } catch {
      insideOrNear = false;
    }
    if (!insideOrNear) {
      insideOrNear =
        c.lat >= south - 0.002 &&
        c.lat <= north + 0.002 &&
        c.lon >= west - 0.002 &&
        c.lon <= east + 0.002;
    }
    if (!insideOrNear) continue;
    crossingsCount++;
    const title = String(c.title || '').trim();
    if (isUsefulName(title) && nearbyCrossings.length < 4) {
      nearbyCrossings.push({
        title,
        waterwayName: String(c.waterwayName || ''),
        kind: c.kind === 'confluencia' ? 'confluencia' : 'puente-vial',
      });
    }
  }

  const namedWaterways = Array.from(namedMap.entries())
    .map(([name, category]) => ({name, category}))
    .sort((a, b) => {
      const rank = {rio: 0, arroyo: 1, riachuelo: 2};
      return rank[a.category] - rank[b.category];
    })
    .slice(0, 5);

  // 5) Check shelters physically inside this barrio polygon
  let sheltersInsideTotal = 0;
  let sheltersInsideRisky = 0;
  let sheltersInsideCritical = 0;
  for (const s of shelters) {
    if (typeof s.lat !== 'number' || typeof s.lon !== 'number') continue;
    try {
      if (booleanPointInPolygon([s.lon, s.lat], barrioFeature)) {
        sheltersInsideTotal++;
        if (s.zoneStatus === 'critica') sheltersInsideCritical++;
        else if (s.zoneStatus === 'riesgosa') sheltersInsideRisky++;
      }
    } catch {
      // skip invalid geometry
    }
  }

  const label = `Barrio ${barrioDisplayName}`;
  const verdict = computeRiskVerdict({
    scope: 'barrio',
    label,
    minElevM,
    meanElevM,
    marginAboveRiverM,
    totalBuildings: buildings.length,
    criticalBuildings,
    highRiskBuildings,
    atRiskBuildings,
    atRiskPercent,
    estimatedPopAtRisk,
    floodedAreaKm2: null,
    namedWaterways,
    crossingsCount,
    criticalCrossings: nearbyCrossings,
    sheltersInsideCritical,
    sheltersInsideRisky,
    liveHydro,
    rainAccum24hMm,
    rainAdvisoryActive,
    isolationSummary,
  });

  return {
    scope: 'barrio',
    label,
    minElevM,
    meanElevM,
    maxElevM,
    effectiveWaterM,
    marginAboveRiverM,
    meanMarginAboveRiverM,
    usedRealDem,
    totalBuildings: buildings.length,
    criticalBuildings,
    highRiskBuildings,
    atRiskBuildings,
    atRiskPercent,
    estimatedPopAtRisk,
    floodedAreaKm2: null,
    namedWaterways,
    crossingsCount,
    criticalCrossings: nearbyCrossings,
    sheltersInsideTotal,
    sheltersInsideRisky,
    sheltersInsideCritical,
    ...verdict,
  };
}

export async function analyzeDistrictHazard(params: {
  district: ParaguayDistrict;
  riverBaselineM: number;
  liveHydro: LiveHydroSummary;
  liveMap?: LiveMapSummary;
  shelters: EvaluatedShelter[];
  rainAccum24hMm: number;
  rainAdvisoryActive: boolean;
  isolationSummary: IsolationSummarySnapshot | null;
  signal?: AbortSignal;
}): Promise<BarrioHazardReport> {
  const {
    district,
    riverBaselineM,
    liveHydro,
    liveMap,
    shelters,
    rainAccum24hMm,
    rainAdvisoryActive,
    isolationSummary,
    signal,
  } = params;

  const effectiveWaterM = resolveEffectiveWaterM(district, riverBaselineM, liveHydro);
  const pad = 0.035;
  const south = district.lat - pad;
  const north = district.lat + pad;
  const west = district.lon - pad;
  const east = district.lon + pad;

  const waterwaysPayload = await fetch(
    apiUrl(
      `/api/geo/waterways?south=${south.toFixed(4)}&west=${west.toFixed(4)}&north=${north.toFixed(4)}&east=${east.toFixed(4)}&centerLat=${district.lat.toFixed(4)}&centerLon=${district.lon.toFixed(4)}`
    ),
    {signal}
  )
    .then((r) => (r.ok ? (r.json() as Promise<WaterwaysPayload>) : null))
    .catch(() => null);

  const namedMap = new Map<string, 'rio' | 'arroyo' | 'riachuelo'>();
  for (const w of waterwaysPayload?.waterways ?? []) {
    const name = String(w.name || '').trim();
    if (!isUsefulName(name)) continue;
    if (!namedMap.has(name)) {
      namedMap.set(name, w.category || 'arroyo');
    }
  }
  const namedWaterways = Array.from(namedMap.entries())
    .map(([name, category]) => ({name, category}))
    .sort((a, b) => {
      const rank = {rio: 0, arroyo: 1, riachuelo: 2};
      return rank[a.category] - rank[b.category];
    })
    .slice(0, 5);

  const crossingsAll = waterwaysPayload?.crossings ?? [];
  const criticalCrossings = crossingsAll
    .filter((c) => isUsefulName(String(c.title || '')))
    .slice(0, 4)
    .map((c) => ({
      title: String(c.title || '').trim(),
      waterwayName: String(c.waterwayName || ''),
      kind: (c.kind === 'confluencia' ? 'confluencia' : 'puente-vial') as
        | 'puente-vial'
        | 'confluencia',
    }));

  const minElevM = district.minElevM;
  const maxElevM = district.maxElevM;
  const meanElevM = (district.minElevM + district.maxElevM) / 2;
  const marginAboveRiverM = minElevM - effectiveWaterM;

  const totalBuildings = liveMap?.buildingsTotalCount ?? 0;
  const atRiskBuildings = liveMap?.buildingsAtRiskCount ?? 0;
  const atRiskPercent =
    totalBuildings > 0 ? (atRiskBuildings / totalBuildings) * 100 : 0;
  const estimatedPopAtRisk = liveMap?.estimatedPopAtRiskTotal ?? 0;
  const floodedAreaKm2 = liveMap?.floodedDistrictKm2 ?? null;

  const districtShelters = shelters.filter(
    (s) => s.nearestDistrictId === district.id
  );
  const sheltersInsideCritical = districtShelters.filter(
    (s) => s.zoneStatus === 'critica'
  ).length;
  const sheltersInsideRisky = districtShelters.filter(
    (s) => s.zoneStatus === 'riesgosa'
  ).length;

  const label = `Distrito de ${district.name}`;
  const verdict = computeRiskVerdict({
    scope: 'distrito',
    label,
    minElevM,
    meanElevM,
    marginAboveRiverM,
    totalBuildings,
    criticalBuildings: Math.round(atRiskBuildings * 0.4),
    highRiskBuildings: Math.round(atRiskBuildings * 0.6),
    atRiskBuildings,
    atRiskPercent,
    estimatedPopAtRisk,
    floodedAreaKm2,
    namedWaterways,
    crossingsCount: crossingsAll.length,
    criticalCrossings,
    sheltersInsideCritical,
    sheltersInsideRisky,
    liveHydro,
    rainAccum24hMm,
    rainAdvisoryActive,
    isolationSummary,
  });

  return {
    scope: 'distrito',
    label,
    minElevM,
    meanElevM,
    maxElevM,
    effectiveWaterM,
    marginAboveRiverM,
    meanMarginAboveRiverM: meanElevM - effectiveWaterM,
    usedRealDem: false,
    totalBuildings,
    criticalBuildings: Math.round(atRiskBuildings * 0.4),
    highRiskBuildings: Math.round(atRiskBuildings * 0.6),
    atRiskBuildings,
    atRiskPercent,
    estimatedPopAtRisk,
    floodedAreaKm2,
    namedWaterways,
    crossingsCount: crossingsAll.length,
    criticalCrossings,
    sheltersInsideTotal: districtShelters.length,
    sheltersInsideRisky,
    sheltersInsideCritical,
    ...verdict,
  };
}
