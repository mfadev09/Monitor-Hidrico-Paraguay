import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Check,
  ChevronDown,
  CloudRain,
  Code2,
  Download,
  FileDown,
  FileText,
  Home,
  LayoutGrid,
  Map as MapIcon,
  MapPin,
  Megaphone,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  RouteOff,
  SlidersHorizontal,
  Sun,
  Waves,
  X,
} from 'lucide-react';
import {AsuncionTopoCanvas, LiveMapSummary} from './components/AsuncionTopoCanvas';
import {GeeCodeViewer} from './components/GeeCodeViewer';
import {HydrologyLivePanel, LiveHydroSummary} from './components/HydrologyLivePanel';
import {RainfallCrossingsPanel} from './components/RainfallCrossingsPanel';
import {RefugiosPanel} from './components/RefugiosPanel';
import {CorteInvisiblePanel} from './components/CorteInvisiblePanel';
import {BoletinComunitarioPanel} from './components/BoletinComunitarioPanel';
import {SimplifiedView, type SimpleTabTarget} from './components/SimplifiedView';
import type {IsolationSummarySnapshot} from './utils/isolationSimulator';
import {CustomSelect} from './components/CustomSelect';
import {ToggleSwitch} from './components/ToggleSwitch';
import {PWAInstallButton} from './components/PWAInstallButton';
import {OfflineIndicator} from './components/OfflineIndicator';
import {
  type ShelterBaselineMode,
  type ShelterRecord,
  buildSheltersFromMappedRows,
  evaluateShelterZone,
  fetchGoogleSheetWorkbook,
  parseWorkbookSheet,
} from './utils/shelterExcelParser';
import {
  LEGAL_DISCLAIMER_TEXT,
  type SatelliteTelemetrySnapshot,
  exportExecutiveReportPdf,
  exportExecutiveReportTxt,
  exportSatelliteMetadataCsv,
} from './utils/executiveReportExporter';
import {scanDistrictBarrioExposure} from './utils/barrioExposureScanner';
import type {
  S1SarMethod,
  S2OpticalIndex,
  SatelliteSensorMode,
} from './utils/sentinelWaterLayer';
import {
  fetchIneDistrictStats,
  type IneDistrictCensusStats,
} from './utils/ineCensusClient';
import {
  ELEVATION_ZONES,
  EXPOSED_HOUSING_SECTORS_2026,
  estimateDistrictBufferAreaKm2,
} from './data/asuncionTopography';
import {
  PARAGUAY_DEPARTMENTS,
  PARAGUAY_DISTRICTS,
  findDistrictById,
} from './data/paraguayDistricts';
import {
  ASUNCION_PRESETS,
  AoiMode,
  DEFAULT_GEE_CONFIG,
  GeeScriptConfig,
  generateGeeScript,
} from './utils/geeScriptGenerator';

type WorkspaceTab =
  | 'mapa'
  | 'hidrologia'
  | 'lluvia-cauces'
  | 'refugios'
  | 'aislamiento'
  | 'viviendas'
  | 'boletin'
  | 'gee';

const SHELTERS_STORAGE_KEY = 'monitor_hidrico_shelters_v2';
const THEME_STORAGE_KEY = 'monitor_hidrico_theme';
const VIEW_MODE_STORAGE_KEY = 'monitor_hidrico_view_mode';

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
      if (
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ) {
        return 'dark';
      }
    } catch {
      // ignore storage errors
    }
    return 'light';
  });
  const [config, setConfig] = useState<GeeScriptConfig>(DEFAULT_GEE_CONFIG);
  const [deptFilter, setDeptFilter] = useState<string>('Todos');
  const [liveHydroSummary, setLiveHydroSummary] = useState<LiveHydroSummary>({});
  const [liveMapSummary, setLiveMapSummary] = useState<LiveMapSummary | undefined>(undefined);
  const [isolationSummary, setIsolationSummary] =
    useState<IsolationSummarySnapshot | null>(null);
  const [ineStats, setIneStats] = useState<IneDistrictCensusStats | null>(null);
  const [ineLoading, setIneLoading] = useState<boolean>(false);
  const [exportFeedback, setExportFeedback] = useState<'pdf' | 'txt' | 'csv' | null>(null);
  const [pdfProgressLabel, setPdfProgressLabel] = useState<string | null>(null);
  const [openExportMenu, setOpenExportMenu] = useState<boolean>(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);
  const [openSidebarSections, setOpenSidebarSections] = useState<{
    district: boolean;
    hydro: boolean;
    layers: boolean;
  }>({
    district: true,
    hydro: true,
    layers: false,
  });
  const [sensorMode, setSensorMode] = useState<SatelliteSensorMode>('fusion');
  const [satelliteTelemetry, setSatelliteTelemetry] =
    useState<SatelliteTelemetrySnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('mapa');
  const [simpleTab, setSimpleTab] = useState<'resumen' | SimpleTabTarget>('resumen');
  const [viewMode, setViewMode] = useState<'technical' | 'simplified'>(() => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
      if (saved === 'simplified' || saved === 'technical') return saved;
    } catch {
      // ignore storage errors
    }
    return 'technical';
  });

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // ignore storage errors
    }
  }, [viewMode]);
  const [shelterBaselineMode, setShelterBaselineMode] =
    useState<ShelterBaselineMode>('nearest-district');
  const [shelters, setShelters] = useState<ShelterRecord[]>(() => {
    try {
      localStorage.removeItem('monitor_hidrico_shelters_v1');
      localStorage.removeItem('monitor_hidrico_sheet_url_v1');
      const saved = localStorage.getItem(SHELTERS_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [autoSyncEnabled, setAutoSyncEnabled] = useState<boolean>(true);
  const [sheetSyncing, setSheetSyncing] = useState<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [sheetSyncNotice, setSheetSyncNotice] = useState<string | null>(null);
  const [sheetSyncError, setSheetSyncError] = useState<string | null>(null);

  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const coordCacheRef = useRef<
    Map<string, {lat: number; lon: number; resolvedUrl: string}>
  >(new Map());
  const syncInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    if (!openExportMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setOpenExportMenu(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenExportMenu(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openExportMenu]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  useEffect(() => {
    try {
      localStorage.setItem(SHELTERS_STORAGE_KEY, JSON.stringify(shelters));
    } catch {
      // ignore storage quota errors
    }
  }, [shelters]);

  const syncFromGoogleSheet = useCallback(async () => {
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    setSheetSyncing(true);
    setSheetSyncError(null);

    try {
      const buffer = await fetchGoogleSheetWorkbook();
      const preview = parseWorkbookSheet(buffer);
      const {shelters: parsed, resolvedShortLinksCount, unresolvedShortLinksCount} =
        await buildSheltersFromMappedRows(
          preview,
          preview.suggestedMapping,
          coordCacheRef.current
        );

      if (parsed.length > 0) {
        setShelters(parsed);
        const located = parsed.filter((s) => s.lat !== null && s.lon !== null).length;
        const nowStr = new Date().toLocaleTimeString('es-PY', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        setLastSyncedAt(nowStr);
        const parts = [
          `Matriz oficial sincronizada (${parsed.length} refugios · ${located} georreferenciados`,
        ];
        if (resolvedShortLinksCount > 0) {
          parts.push(`${resolvedShortLinksCount} enlaces nuevos resueltos`);
        }
        if (unresolvedShortLinksCount > 0) {
          parts.push(`${unresolvedShortLinksCount} enlaces sin coordenadas`);
        }
        setSheetSyncNotice(`${parts.join(' · ')})`);
      } else {
        setSheetSyncError('La matriz oficial no devolvió filas de refugios.');
      }
    } catch (err) {
      setSheetSyncError(
        err instanceof Error
          ? err.message
          : 'No se pudo sincronizar la matriz oficial.'
      );
    } finally {
      syncInFlightRef.current = false;
      setSheetSyncing(false);
    }
  }, []);

  // Initial sync on load + real-time 60s polling when enabled
  useEffect(() => {
    void syncFromGoogleSheet();
  }, [syncFromGoogleSheet]);

  useEffect(() => {
    if (!autoSyncEnabled) return;
    const timer = setInterval(() => {
      void syncFromGoogleSheet();
    }, 60_000);
    return () => clearInterval(timer);
  }, [autoSyncEnabled, syncFromGoogleSheet]);

  const openWorkspaceTab = (tab: WorkspaceTab) => {
    setActiveTab(tab);
    setViewMode('technical');
    setMobileNavOpen(false);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const openSimpleTab = (tab: 'resumen' | SimpleTabTarget) => {
    setSimpleTab(tab);
    setViewMode('simplified');
    setMobileNavOpen(false);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const sortedDistrictsForSimple = useMemo(
    () =>
      [...PARAGUAY_DISTRICTS].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    []
  );

  const selectedDistrict = useMemo(
    () => findDistrictById(config.districtId),
    [config.districtId]
  );

  const evaluatedSheltersForMap = useMemo(
    () =>
      shelters.map((s) =>
        evaluateShelterZone(
          s,
          selectedDistrict,
          config.riverBaselineM,
          shelterBaselineMode
        )
      ),
    [shelters, selectedDistrict, config.riverBaselineM, shelterBaselineMode]
  );

  useEffect(() => {
    let active = true;
    setIneStats(null);
    setIneLoading(true);
    fetchIneDistrictStats(selectedDistrict)
      .then((data) => {
        if (!active) return;
        setIneStats(data);
      })
      .catch(() => {
        if (!active) return;
        setIneStats(null);
      })
      .finally(() => {
        if (active) setIneLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedDistrict]);

  const filteredDistricts = useMemo(() => {
    if (deptFilter === 'Todos') return PARAGUAY_DISTRICTS;
    return PARAGUAY_DISTRICTS.filter((d) => d.department === deptFilter);
  }, [deptFilter]);

  const geeCode = useMemo(() => generateGeeScript(config), [config]);

  const isGaul = config.aoiMode === 'fao-gaul-buffer';

  const activeDistrictName = config.useCustomDistrictName
    ? `${config.customAdm2 || 'Distrito'} (${config.customAdm1 || 'Depto.'})`
    : `${selectedDistrict.name} (${selectedDistrict.department})`;

  const totalAreaKm2 = useMemo(() => {
    if (isGaul) {
      return estimateDistrictBufferAreaKm2(
        selectedDistrict,
        config.radiusKm,
        config.excludeChacoMargin
      );
    }
    return Math.PI * Math.max(1, config.radiusKm) * Math.max(1, config.radiusKm);
  }, [isGaul, selectedDistrict, config.radiusKm, config.excludeChacoMargin]);

  const totalExposedHouses2026 = useMemo(
    () =>
      selectedDistrict.id === 'asuncion'
        ? EXPOSED_HOUSING_SECTORS_2026.reduce(
            (acc, item) => acc + item.estimatedHouses,
            0
          )
        : 0,
    [selectedDistrict.id]
  );

  const handleExportPdf = async () => {
    if (pdfProgressLabel) return;
    setPdfProgressLabel('Preparando PDF...');
    try {
      let barrioBreakdown = null;
      try {
        barrioBreakdown = await scanDistrictBarrioExposure({
          district: selectedDistrict,
          riverBaselineM: config.riverBaselineM,
          ineStats,
          onProgress: (done, total) => {
            setPdfProgressLabel(`PDF ${done}/${total}`);
          },
        });
      } catch {
        barrioBreakdown = null;
      }

      exportExecutiveReportPdf({
        config,
        district: selectedDistrict,
        activeDistrictName,
        totalAreaKm2,
        totalExposedHouses2026,
        liveHydro: liveHydroSummary,
        liveMap: liveMapSummary,
        ineStats,
        satelliteTelemetry,
        barrioBreakdown,
      });
      setExportFeedback('pdf');
      setTimeout(() => setExportFeedback(null), 2200);
    } finally {
      setPdfProgressLabel(null);
    }
  };

  const handleExportTxt = () => {
    exportExecutiveReportTxt({
      config,
      district: selectedDistrict,
      activeDistrictName,
      totalAreaKm2,
      totalExposedHouses2026,
      liveHydro: liveHydroSummary,
      liveMap: liveMapSummary,
      ineStats,
      satelliteTelemetry,
    });
    setExportFeedback('txt');
    setTimeout(() => setExportFeedback(null), 2200);
  };

  const handleExportSatelliteCsv = () => {
    exportSatelliteMetadataCsv({
      district: selectedDistrict,
      activeDistrictName,
      liveHydro: liveHydroSummary,
      satelliteTelemetry,
      mndwiThreshold: config.mndwiThreshold,
      sarDbThreshold: config.sarDbThreshold,
    });
    setExportFeedback('csv');
    setTimeout(() => setExportFeedback(null), 2200);
  };

  const handleSelectDistrict = (districtId: string) => {
    const found = findDistrictById(districtId);
    setConfig((prev) => ({
      ...prev,
      districtId: found.id,
      useCustomDistrictName: false,
      centerName: `${found.name} (${found.department})`,
      lat: found.lat,
      lon: found.lon,
      riverBaselineM: found.riverBaselineM,
      liveRiverNote: undefined,
    }));
  };

  const handleDepartmentChange = (dept: string) => {
    setDeptFilter(dept);
    if (dept !== 'Todos') {
      const firstInDept = PARAGUAY_DISTRICTS.find((d) => d.department === dept);
      if (firstInDept) {
        handleSelectDistrict(firstInDept.id);
      }
    }
  };

  const handleAoiModeChange = (mode: AoiMode) => {
    if (mode === 'fao-gaul-buffer') {
      setConfig((prev) => ({
        ...prev,
        aoiMode: 'fao-gaul-buffer',
        centerName: `${selectedDistrict.name} (FAO GAUL)`,
        lat: selectedDistrict.lat,
        lon: selectedDistrict.lon,
        radiusKm: 0.0,
      }));
    } else {
      setConfig((prev) => ({
        ...prev,
        aoiMode: 'point-buffer',
        centerName: ASUNCION_PRESETS[0].label,
        lat: ASUNCION_PRESETS[0].lat,
        lon: ASUNCION_PRESETS[0].lon,
        radiusKm: 6.7,
      }));
    }
  };

  const handlePresetChange = (presetId: string) => {
    const found = ASUNCION_PRESETS.find((p) => p.id === presetId);
    if (!found) return;
    setConfig((prev) => ({
      ...prev,
      centerName: found.label,
      lat: found.lat,
      lon: found.lon,
    }));
  };

  const selectedPresetId =
    ASUNCION_PRESETS.find(
      (p) =>
        Math.abs(p.lat - config.lat) < 0.0005 &&
        Math.abs(p.lon - config.lon) < 0.0005
    )?.id ?? 'custom';

  const riverSliderMin = Math.max(
    30,
    Math.floor(selectedDistrict.minElevM - 5)
  );
  const riverSliderMax = Math.max(
    riverSliderMin + 15,
    Math.ceil(selectedDistrict.riverBaselineM + 12),
    Math.ceil(config.riverBaselineM + 2)
  );

  const activeTopographicLayerCount =
    Number(config.includeHousingPolygons2026) +
    Number(config.includeHillshade) +
    Number(config.includeContours) +
    Number(isGaul && config.radiusKm > 0 && config.excludeChacoMargin);

  const activeTabMeta: Record<WorkspaceTab, {label: string; group: string}> = {
    mapa: {label: 'Mapa y Riesgo', group: 'Monitoreo'},
    hidrologia: {label: 'Hidrología en Vivo', group: 'Monitoreo'},
    'lluvia-cauces': {label: 'Cruces y Lluvia DMH', group: 'Monitoreo'},
    refugios: {label: 'Refugios y Albergues', group: 'Impacto y Gestión'},
    aislamiento: {label: 'Corte Invisible', group: 'Impacto y Gestión'},
    viviendas: {label: 'Viviendas y Relieve', group: 'Impacto y Gestión'},
    boletin: {label: 'Boletín WhatsApp / Radio', group: 'Herramientas'},
    gee: {label: 'Código Earth Engine', group: 'Herramientas'},
  };

  const navGroups: Array<{
    title: string;
    items: Array<{
      id: WorkspaceTab;
      label: string;
      icon: typeof MapIcon;
      count?: number;
    }>;
  }> = [
    {
      title: 'Monitoreo',
      items: [
        {id: 'mapa', label: 'Mapa y Riesgo', icon: MapIcon},
        {id: 'hidrologia', label: 'Hidrología en Vivo', icon: Activity},
        {id: 'lluvia-cauces', label: 'Cruces y Lluvia', icon: CloudRain},
      ],
    },
    {
      title: 'Impacto y gestión',
      items: [
        {
          id: 'refugios',
          label: 'Refugios',
          icon: Building2,
          count: shelters.length > 0 ? shelters.length : undefined,
        },
        {id: 'aislamiento', label: 'Corte Invisible', icon: RouteOff},
        {id: 'viviendas', label: 'Viviendas y Relieve', icon: Home},
      ],
    },
    {
      title: 'Herramientas',
      items: [
        {id: 'boletin', label: 'Boletín WhatsApp / Radio', icon: Megaphone},
        {id: 'gee', label: 'Código Earth Engine', icon: Code2},
      ],
    },
  ];

  const shortDistrictName = isGaul
    ? config.useCustomDistrictName
      ? config.customAdm2 || 'Personalizado'
      : selectedDistrict.name
    : `Radio ${config.radiusKm.toFixed(1)} km`;

  return (
    <div className="min-h-screen flex flex-col bg-[#f5f5f7] dark:bg-[#09090d] text-[#1d1d1f] dark:text-[#f5f5f7] transition-colors">
      {/* Apple-style frosted single-row top bar */}
      <header className="sticky top-0 z-[1100] h-14 pt-safe apple-glass border-b border-black/[0.065] dark:border-white/[0.08]">
        <div className="h-full w-full px-2.5 sm:px-5 flex items-center justify-between gap-2 sm:gap-4">
          {/* Zone 1: Menu toggle + institutional brand */}
          <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Abrir menú y parámetros"
              className="lg:hidden inline-flex items-center justify-center w-9 h-9 rounded-full text-[#1d1d1f] dark:text-[#f5f5f7] bg-black/[0.045] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.14] active:scale-95 transition-all cursor-pointer shrink-0"
            >
              <Menu className="w-[18px] h-[18px]" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={sidebarOpen ? 'Ocultar panel lateral' : 'Mostrar panel lateral'}
              title={sidebarOpen ? 'Ocultar panel lateral' : 'Mostrar panel lateral'}
              className={`${
                viewMode === 'technical' ? 'hidden lg:inline-flex' : 'hidden'
              } items-center justify-center w-8 h-8 rounded-full text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white hover:bg-black/[0.05] dark:hover:bg-white/[0.08] active:scale-95 transition-all cursor-pointer shrink-0`}
            >
              {sidebarOpen ? (
                <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            <a
              href="#workspace-main"
              onClick={(e) => {
                e.preventDefault();
                if (viewMode === 'simplified') openSimpleTab('resumen');
                else openWorkspaceTab('mapa');
              }}
              className="flex items-center gap-2 sm:gap-2.5 min-w-0 focus-visible:outline-none"
              title="Agencia Espacial del Paraguay · GEO Lab — Monitor Hídrico Paraguay"
            >
              <img
                src={`${import.meta.env.BASE_URL}assets/aistudio/Agencia_Espacial_d6f1945a.png`}
                alt="Agencia Espacial del Paraguay"
                className="block dark:hidden h-[21px] sm:h-8 w-auto max-w-none object-contain shrink-0"
              />
              <span className="hidden dark:inline-flex items-center overflow-hidden h-[21px] sm:h-8 shrink-0">
                <img
                  src={`${import.meta.env.BASE_URL}assets/aistudio/GEOLab_letras_blancas_ce69944a.png`}
                  alt="Agencia Espacial del Paraguay"
                  className="h-[43px] sm:h-[65px] w-auto max-w-none object-contain shrink-0"
                />
              </span>
              <span className="h-4 sm:h-6 w-px bg-black/[0.1] dark:bg-white/[0.12] shrink-0" aria-hidden="true" />
              <img
                src={`${import.meta.env.BASE_URL}assets/aistudio/geolab_logo_negro_3ef27b35.png`}
                alt="GEO Lab"
                className="block dark:hidden h-[19px] sm:h-[26px] w-auto object-contain shrink-0"
              />
              <img
                src={`${import.meta.env.BASE_URL}assets/aistudio/GEO_Lab_fondo_blanco_49b48acd.png`}
                alt="GEO Lab"
                className="hidden dark:block h-[21px] sm:h-[28px] w-auto object-contain shrink-0"
              />
              <span className="hidden md:inline-block h-4 w-px bg-black/[0.1] dark:bg-white/[0.12] shrink-0" aria-hidden="true" />
              <span className="hidden md:inline-block text-[13.5px] font-semibold tracking-[-0.015em] text-[#1d1d1f] dark:text-[#f5f5f7] whitespace-nowrap">
                Monitor Hídrico
              </span>
            </a>
          </div>

          {/* Zone 2: Quiet breadcrumb context */}
          <div className="hidden xl:flex items-center gap-2 text-[12px] text-[#6e6e73] dark:text-[#a1a1aa] truncate">
            {viewMode === 'simplified' ? (
              <>
                <span className="font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                  Vista simple
                </span>
                <span className="opacity-40" aria-hidden="true">/</span>
                <span>
                  {simpleTab === 'resumen'
                    ? 'Resumen'
                    : simpleTab === 'mapa'
                      ? 'Mapa'
                      : simpleTab === 'hidrologia'
                        ? 'Río'
                        : simpleTab === 'lluvia-cauces'
                          ? 'Lluvias y cruces'
                          : simpleTab === 'aislamiento'
                            ? 'Aisladas'
                            : simpleTab === 'boletin'
                              ? 'Boletín'
                              : 'Refugios'}
                </span>
                <span className="opacity-40" aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-[#515154] dark:text-[#d4d4d8]">
                  {shortDistrictName}
                </span>
              </>
            ) : (
              <>
                <span>{activeTabMeta[activeTab].group}</span>
                <span className="opacity-40" aria-hidden="true">/</span>
                <span className="font-medium text-[#1d1d1f] dark:text-[#f5f5f7]">
                  {activeTabMeta[activeTab].label}
                </span>
                <span className="opacity-40" aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-[#515154] dark:text-[#d4d4d8]">
                  {shortDistrictName}
                </span>
              </>
            )}
          </div>

          {/* Zone 3: View mode toggle + Unified Export popover + Theme toggle */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Desktop segmented switcher: Simple vs Técnica (on mobile it lives inside the menu drawer) */}
            <div
              role="group"
              aria-label="Modo de visualización"
              className="hidden md:inline-flex items-center gap-0.5 p-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.09] shrink-0"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'simplified'}
                onClick={() => setViewMode('simplified')}
                className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  viewMode === 'simplified'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                Simple
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'technical'}
                onClick={() => setViewMode('technical')}
                className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-full text-[11.5px] font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  viewMode === 'technical'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.12)]'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                Técnica
              </button>
            </div>

            <PWAInstallButton compact />

            <div ref={exportMenuRef} className="relative">
              <button
                type="button"
                aria-expanded={openExportMenu}
                aria-label="Exportar informe"
                disabled={Boolean(pdfProgressLabel)}
                onClick={() => setOpenExportMenu((v) => !v)}
                className="inline-flex items-center justify-center gap-1.5 w-9 h-9 sm:w-auto sm:h-8 sm:px-3.5 text-xs font-semibold text-white bg-[#33658A] hover:bg-[#2F4858] dark:bg-[#33658A] dark:hover:bg-[#2F4858] disabled:opacity-75 rounded-full shadow-[0_1px_2px_rgba(51,101,138,0.3)] active:scale-[0.97] transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#33658A]/50"
              >
                {pdfProgressLabel ? (
                  <>
                    <span className="w-3 h-3 rounded-full border-2 border-white/40 border-t-white animate-spin" />
                    <span className="hidden sm:inline">{pdfProgressLabel}</span>
                  </>
                ) : exportFeedback ? (
                  <>
                    <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">
                      {exportFeedback === 'pdf'
                        ? 'PDF listo'
                        : exportFeedback === 'txt'
                          ? 'TXT listo'
                          : 'CSV listo'}
                    </span>
                  </>
                ) : (
                  <>
                    <FileDown className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
                    <span className="hidden sm:inline">Exportar</span>
                    <ChevronDown
                      className={`hidden sm:block w-3.5 h-3.5 opacity-85 transition-transform duration-200 ${
                        openExportMenu ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </>
                )}
              </button>

              {openExportMenu && (
                <div className="ui-popover-in origin-top-right absolute right-0 mt-2 w-[264px] max-w-[calc(100vw-24px)] z-50 rounded-2xl apple-popover p-2 space-y-0.5 text-xs">
                  <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-[#6e6e73] dark:text-[#a1a1aa]">
                    Exportar informe
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(pdfProgressLabel)}
                    onClick={() => {
                      void handleExportPdf();
                      setOpenExportMenu(false);
                    }}
                    className="w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.045] dark:hover:bg-white/[0.08] active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <span className="w-8 h-8 rounded-xl bg-[#33658A]/10 dark:bg-[#33658A]/20 flex items-center justify-center shrink-0">
                      <FileDown className="w-4 h-4 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-[12.5px]">Resumen ejecutivo (.PDF)</div>
                      <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                        Informe completo para impresión
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleExportTxt();
                      setOpenExportMenu(false);
                    }}
                    className="w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.045] dark:hover:bg-white/[0.08] active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <span className="w-8 h-8 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
                      <FileText className="w-4 h-4 text-[#515154] dark:text-[#d4d4d8]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-[12.5px]">Informe técnico (.TXT)</div>
                      <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                        Resumen legible y métricas
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      handleExportSatelliteCsv();
                      setOpenExportMenu(false);
                    }}
                    className="w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.045] dark:hover:bg-white/[0.08] active:scale-[0.99] transition-all cursor-pointer"
                  >
                    <span className="w-8 h-8 rounded-xl bg-black/[0.05] dark:bg-white/[0.08] flex items-center justify-center shrink-0">
                      <Download className="w-4 h-4 text-[#515154] dark:text-[#d4d4d8]" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <div className="font-semibold text-[12.5px]">Datos satelitales (.CSV)</div>
                      <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa]">
                        Sentinel-1 / 2 y umbrales de agua
                      </div>
                    </div>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}
              title={theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}
              className="inline-flex items-center justify-center w-9 h-9 sm:w-8 sm:h-8 text-[#515154] dark:text-[#d4d4d8] bg-black/[0.045] dark:bg-white/[0.08] hover:bg-black/[0.08] dark:hover:bg-white/[0.14] rounded-full active:scale-95 transition-all shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#33658A]/50"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-[#ffd60a]" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4 text-[#515154]" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Drawer Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-[1150] bg-black/35 backdrop-blur-[3px] lg:hidden transition-opacity"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* App Shell: Frosted Sidebar + Full-Height Workspace */}
      <div className="flex-1 flex w-full relative">
        {/* Unified Left Sidebar (Navigation + Analysis Parameters) */}
        <aside
          aria-label="Menú y parámetros del análisis"
          className={`${
            mobileNavOpen ? 'translate-x-0 shadow-2xl shadow-black/25' : '-translate-x-full'
          } ${
            sidebarOpen && viewMode === 'technical'
              ? 'lg:flex lg:w-[276px]'
              : 'lg:hidden'
          } fixed lg:sticky top-0 lg:top-14 left-0 z-[1200] lg:z-20 h-[100dvh] lg:h-[calc(100vh-3.5rem)] w-[min(308px,88vw)] shrink-0 flex flex-col apple-glass lg:bg-white/65 lg:dark:bg-[#0e1016]/75 border-r border-black/[0.065] dark:border-white/[0.08] overflow-y-auto transition-transform duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] lg:translate-x-0 lg:shadow-none`}
        >
          {/* Mobile drawer header */}
          <div className="flex lg:hidden items-center justify-between px-4 h-14 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
            <span className="text-[15px] font-semibold tracking-[-0.015em] text-[#1d1d1f] dark:text-[#f5f5f7]">
              {viewMode === 'simplified' ? 'Menú' : 'Menú y parámetros'}
            </span>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Cerrar menú"
              className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#515154] dark:text-[#d4d4d8] hover:text-[#1d1d1f] dark:hover:text-white active:scale-95 transition-all cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {/* Mobile Drawer View Mode Switcher */}
          <div className="lg:hidden px-3 pt-3">
            <div className="text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa] px-1 mb-1.5">
              Tipo de vista
            </div>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/[0.055] dark:bg-white/[0.08]">
              <button
                type="button"
                aria-pressed={viewMode === 'simplified'}
                onClick={() => {
                  setViewMode('simplified');
                  setMobileNavOpen(false);
                }}
                className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-[9px] text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'simplified'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-xs'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa]'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                Simplificada
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'technical'}
                onClick={() => {
                  setViewMode('technical');
                  setMobileNavOpen(false);
                }}
                className={`inline-flex items-center justify-center gap-1.5 py-2 rounded-[9px] text-xs font-semibold transition-all cursor-pointer ${
                  viewMode === 'technical'
                    ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-xs'
                    : 'text-[#6e6e73] dark:text-[#a1a1aa]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                Técnica
              </button>
            </div>
            <div className="pt-2">
              <PWAInstallButton />
            </div>
          </div>

          {viewMode === 'simplified' && (
            <div className="lg:hidden p-3 space-y-4">
              <div className="rounded-2xl border border-black/[0.065] dark:border-white/[0.08] bg-white dark:bg-[#171922] p-3.5 space-y-2">
                <label
                  htmlFor="drawer-simple-district-select"
                  className="block text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]"
                >
                  Tu ciudad o distrito
                </label>
                <CustomSelect
                  id="drawer-simple-district-select"
                  ariaLabel="Tu ciudad o distrito"
                  value={selectedDistrict.id}
                  onChange={(val) => {
                    handleSelectDistrict(val);
                    setMobileNavOpen(false);
                  }}
                  leadingIcon={
                    <MapPin
                      className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]"
                      aria-hidden="true"
                    />
                  }
                  options={sortedDistrictsForSimple.map((d) => ({
                    value: d.id,
                    label: d.name,
                    sublabel: d.department,
                  }))}
                  searchPlaceholder="Buscar ciudad..."
                  className="w-full px-3 py-2 rounded-xl bg-black/[0.03] dark:bg-white/[0.06] border border-black/[0.08] dark:border-white/[0.12] text-[13px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]"
                />
                <p className="text-[11px] leading-relaxed text-[#6e6e73] dark:text-[#a1a1aa] pt-1">
                  Usá la barra inferior para moverte entre Resumen, Mapa, Río, Lluvias y Refugios. Cambiá a <strong className="text-[#1d1d1f] dark:text-white">Técnica</strong> para ver capas satelitales y datos avanzados.
                </p>
              </div>

              <div className="rounded-2xl border border-black/[0.065] dark:border-white/[0.08] bg-white dark:bg-[#171922] p-2.5 space-y-1">
                <div className="px-2 pb-1 text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                  Herramientas comunitarias
                </div>
                <button
                  type="button"
                  onClick={() => {
                    openSimpleTab('aislamiento');
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer ${
                    simpleTab === 'aislamiento'
                      ? 'bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0]'
                      : 'text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <RouteOff className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <span>Corte Invisible</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openSimpleTab('boletin');
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-[13px] font-semibold transition-colors cursor-pointer ${
                    simpleTab === 'boletin'
                      ? 'bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0]'
                      : 'text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <Megaphone className="w-4 h-4 text-[#33658A] dark:text-[#55DDE0]" aria-hidden="true" />
                  <span>Boletín WhatsApp / Radio</span>
                </button>
              </div>
            </div>
          )}

          {/* Primary Navigation (Grouped, Single Source of Truth - Technical Mode) */}
          <nav aria-label="Vistas de la plataforma" className={`${viewMode === 'simplified' ? 'hidden' : 'p-3 space-y-4'}`}>
            {navGroups.map((group) => (
              <div key={group.title} className="space-y-0.5">
                <div className="px-3 pb-1 text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                  {group.title}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => openWorkspaceTab(item.id)}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 lg:py-2 rounded-xl text-[13.5px] lg:text-[13px] transition-all duration-150 cursor-pointer whitespace-nowrap active:scale-[0.985] ${
                        isActive
                          ? 'bg-[#33658A]/12 dark:bg-[#33658A]/20 text-[#33658A] dark:text-[#55DDE0] font-semibold'
                          : 'text-[#1d1d1f]/85 dark:text-[#e5e5ea] font-medium hover:bg-black/[0.04] dark:hover:bg-white/[0.06] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive
                              ? 'text-[#33658A] dark:text-[#55DDE0]'
                              : 'text-[#6e6e73] dark:text-[#8e8e93]'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.count != null && (
                        <span
                          className={`text-[11px] font-mono tabular-nums shrink-0 ${
                            isActive
                              ? 'text-[#33658A] dark:text-[#55DDE0] font-semibold'
                              : 'text-[#6e6e73] dark:text-[#8e8e93]'
                          }`}
                        >
                          {item.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Parameters Section (Technical Mode) */}
          <div className={`${viewMode === 'simplified' ? 'hidden' : 'px-3 pt-3.5 pb-24 lg:pb-6 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2.5'}`}>
            <div className="flex items-center justify-between gap-2 px-1">
              <h2 className="text-[11px] font-semibold text-[#6e6e73] dark:text-[#a1a1aa]">
                Parámetros de análisis
              </h2>
              <button
                type="button"
                onClick={() => {
                  setDeptFilter('Todos');
                  setConfig(DEFAULT_GEE_CONFIG);
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#33658A] dark:text-[#55DDE0] hover:opacity-80 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                Restablecer
              </button>
            </div>


            {/* Accordion 1: Distrito y Ámbito */}
            <div className="rounded-2xl border border-black/[0.065] dark:border-white/[0.08] bg-white dark:bg-[#171922] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.025)]">
              <button
                type="button"
                aria-expanded={openSidebarSections.district}
                onClick={() =>
                  setOpenSidebarSections((prev) => ({...prev, district: !prev.district}))
                }
                className="w-full px-3.5 py-2.5 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                    Distrito y ámbito
                  </div>
                  {!openSidebarSections.district && (
                    <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] truncate mt-0.5">
                      {isGaul ? activeDistrictName : `Punto · ${config.centerName}`}
                    </div>
                  )}
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-[#8e8e93] shrink-0 transition-transform duration-200 ${
                    openSidebarSections.district ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {openSidebarSections.district && (
                <div className="px-3.5 pb-3.5 pt-2.5 space-y-3 border-t border-black/[0.05] dark:border-white/[0.06]">
                  <div className="grid grid-cols-2 gap-0.5 p-1 bg-black/[0.055] dark:bg-white/[0.08] rounded-xl">
                    <button
                      type="button"
                      onClick={() => handleAoiModeChange('fao-gaul-buffer')}
                      className={`px-2 py-1.5 text-center text-[11.5px] font-semibold rounded-[9px] transition-all cursor-pointer ${
                        isGaul
                          ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.1)]'
                          : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      Distrito (GAUL)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAoiModeChange('point-buffer')}
                      className={`px-2 py-1.5 text-center text-[11.5px] font-semibold rounded-[9px] transition-all cursor-pointer ${
                        !isGaul
                          ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.1)]'
                          : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                      }`}
                    >
                      Punto + Radio
                    </button>
                  </div>

                  {isGaul ? (
                    <div className="space-y-2.5">
                      <div>
                        <label
                          htmlFor="dept-select"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Departamento
                        </label>
                        <CustomSelect
                          id="dept-select"
                          ariaLabel="Departamento"
                          value={deptFilter}
                          onChange={(val) => handleDepartmentChange(val)}
                          disabled={config.useCustomDistrictName}
                          options={[
                            {
                              value: 'Todos',
                              label: `Todos (${PARAGUAY_DISTRICTS.length} distritos)`,
                            },
                            ...PARAGUAY_DEPARTMENTS.map((dept) => ({
                              value: dept,
                              label: dept,
                            })),
                          ]}
                          searchPlaceholder="Buscar departamento..."
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#1c1f29] border border-black/[0.12] dark:border-white/[0.14] rounded-xl text-[#1d1d1f] dark:text-[#f5f5f7]"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="district-select"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Distrito específico
                        </label>
                        <CustomSelect
                          id="district-select"
                          ariaLabel="Distrito específico"
                          value={config.districtId}
                          onChange={(val) => handleSelectDistrict(val)}
                          disabled={config.useCustomDistrictName}
                          options={filteredDistricts.map((dist) => ({
                            value: dist.id,
                            label: dist.name,
                            sublabel: dist.department,
                          }))}
                          searchPlaceholder="Buscar distrito..."
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#1c1f29] border border-black/[0.12] dark:border-white/[0.14] rounded-xl text-[#1d1d1f] dark:text-[#f5f5f7]"
                        />
                      </div>

                      <div
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            useCustomDistrictName: !prev.useCustomDistrictName,
                          }))
                        }
                        className="flex items-center justify-between gap-2.5 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300 pt-1 hover:text-slate-900 dark:hover:text-white transition-colors"
                      >
                        <span>Distrito manual (ADM1 / ADM2)</span>
                        <ToggleSwitch
                          checked={config.useCustomDistrictName}
                          onChange={(checked) =>
                            setConfig((prev) => ({
                              ...prev,
                              useCustomDistrictName: checked,
                            }))
                          }
                          ariaLabel="Distrito manual ADM1 y ADM2"
                        />
                      </div>

                      {config.useCustomDistrictName && (
                        <div className="grid grid-cols-2 gap-2 pt-0.5">
                          <div>
                            <label
                              htmlFor="custom-adm1"
                              className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                            >
                              Depto (ADM1)
                            </label>
                            <input
                              id="custom-adm1"
                              type="text"
                              value={config.customAdm1}
                              onChange={(e) =>
                                setConfig((prev) => ({
                                  ...prev,
                                  customAdm1: e.target.value,
                                }))
                              }
                              placeholder="ej. Central"
                              className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="custom-adm2"
                              className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                            >
                              Distrito (ADM2)
                            </label>
                            <input
                              id="custom-adm2"
                              type="text"
                              value={config.customAdm2}
                              onChange={(e) =>
                                setConfig((prev) => ({
                                  ...prev,
                                  customAdm2: e.target.value,
                                }))
                              }
                              placeholder="ej. Aregua"
                              className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div>
                        <label
                          htmlFor="preset-select"
                          className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1"
                        >
                          Punto de referencia
                        </label>
                        <CustomSelect
                          id="preset-select"
                          ariaLabel="Punto de referencia"
                          value={selectedPresetId}
                          onChange={(val) => handlePresetChange(val)}
                          options={[
                            ...ASUNCION_PRESETS.map((preset) => ({
                              value: preset.id,
                              label: preset.label,
                            })),
                            ...(selectedPresetId === 'custom'
                              ? [{value: 'custom', label: 'Coordenadas personalizadas'}]
                              : []),
                          ]}
                          searchable={false}
                          className="w-full px-2.5 py-1.5 text-xs bg-white dark:bg-[#1c1f29] border border-black/[0.12] dark:border-white/[0.14] rounded-xl text-[#1d1d1f] dark:text-[#f5f5f7]"
                        />
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label
                            htmlFor="lat-input"
                            className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                          >
                            Latitud
                          </label>
                          <input
                            id="lat-input"
                            type="number"
                            step="0.001"
                            value={config.lat}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value);
                              if (!Number.isNaN(val)) {
                                setConfig((prev) => ({
                                  ...prev,
                                  centerName: 'Coordenadas personalizadas',
                                  lat: val,
                                }));
                              }
                            }}
                            className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                          />
                        </div>
                        <div>
                          <label
                            htmlFor="lon-input"
                            className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1"
                          >
                            Longitud
                          </label>
                          <input
                            id="lon-input"
                            type="number"
                            step="0.001"
                            value={config.lon}
                            onChange={(e) => {
                              const val = parseFloat(e.target.value);
                              if (!Number.isNaN(val)) {
                                setConfig((prev) => ({
                                  ...prev,
                                  centerName: 'Coordenadas personalizadas',
                                  lon: val,
                                }));
                              }
                            }}
                            className="w-full px-2 py-1 text-xs font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-md"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Accordion 2: Cota del río y alcance */}
            <div className="rounded-2xl border border-black/[0.065] dark:border-white/[0.08] bg-white dark:bg-[#171922] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.025)]">
              <button
                type="button"
                aria-expanded={openSidebarSections.hydro}
                onClick={() =>
                  setOpenSidebarSections((prev) => ({...prev, hydro: !prev.hydro}))
                }
                className="w-full px-3.5 py-2.5 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                    Cota del río y alcance
                  </div>
                  {!openSidebarSections.hydro && (
                    <div className="text-[11px] font-mono tabular-nums text-[#6e6e73] dark:text-[#a1a1aa] mt-0.5">
                      {config.riverBaselineM.toFixed(2)} m · {isGaul ? 'Buffer' : 'Radio'} {config.radiusKm.toFixed(1)} km
                    </div>
                  )}
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-[#8e8e93] shrink-0 transition-transform duration-200 ${
                    openSidebarSections.hydro ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {openSidebarSections.hydro && (
                <div className="px-3.5 pb-3.5 pt-2.5 space-y-4 border-t border-black/[0.05] dark:border-white/[0.06]">
                  {/* River / flood baseline level */}
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="river-slider"
                        className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                      >
                        Cota hídrica de ref.
                      </label>
                      <span className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {config.riverBaselineM.toFixed(2)} m
                      </span>
                    </div>
                    <input
                      id="river-slider"
                      type="range"
                      min={riverSliderMin}
                      max={riverSliderMax}
                      step="0.1"
                      value={config.riverBaselineM}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          riverBaselineM: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-700 cursor-pointer"
                    />
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>{riverSliderMin} m</span>
                      {liveHydroSummary.dmhEstimatedWaterMsnm != null ? (
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({
                              ...prev,
                              riverBaselineM: Number(
                                liveHydroSummary.dmhEstimatedWaterMsnm!.toFixed(2)
                              ),
                              liveRiverNote: `Estación DMH ${liveHydroSummary.dmhStation ?? ''} (${liveHydroSummary.dmhLevelM?.toFixed(2) ?? ''} m · ${liveHydroSummary.dmhEstimatedWaterMsnm!.toFixed(2)} m s.n.m.)`,
                            }))
                          }
                          className="text-sky-700 dark:text-sky-400 hover:underline font-medium cursor-pointer"
                        >
                          Sincronizar DMH ({liveHydroSummary.dmhEstimatedWaterMsnm.toFixed(2)} m)
                        </button>
                      ) : (
                        <span>Base: {selectedDistrict.riverBaselineM} m</span>
                      )}
                      <span>{riverSliderMax} m</span>
                    </div>
                  </div>

                  {/* Buffer / Radius control */}
                  <div className="space-y-1.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="radius-slider"
                        className="text-xs font-semibold text-slate-700 dark:text-slate-200"
                      >
                        {isGaul ? 'Buffer externo' : 'Radio de cobertura'}
                      </label>
                      <span className="text-xs font-mono font-semibold text-sky-700 dark:text-sky-400">
                        {isGaul && config.radiusKm === 0
                          ? '0.0 km (Exacto)'
                          : `${config.radiusKm.toFixed(1)} km`}
                      </span>
                    </div>
                    <input
                      id="radius-slider"
                      type="range"
                      min={isGaul ? '0.0' : '1.0'}
                      max="15.0"
                      step="0.5"
                      value={config.radiusKm}
                      onChange={(e) =>
                        setConfig((prev) => ({
                          ...prev,
                          radiusKm: parseFloat(e.target.value),
                        }))
                      }
                      className="w-full accent-sky-700 cursor-pointer"
                    />
                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      {isGaul ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((prev) => ({...prev, radiusKm: 0.0}))
                            }
                            className="text-sky-700 dark:text-sky-400 hover:underline font-medium cursor-pointer"
                          >
                            0 km (Solo distrito)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((prev) => ({...prev, radiusKm: 5.0}))
                            }
                            className="text-sky-700 dark:text-sky-400 hover:underline font-medium cursor-pointer"
                          >
                            Buffer 5.0 km
                          </button>
                        </>
                      ) : (
                        <>
                          <span>1.0 km</span>
                          <button
                            type="button"
                            onClick={() =>
                              setConfig((prev) => ({...prev, radiusKm: 6.7}))
                            }
                            className="text-sky-700 dark:text-sky-400 hover:underline font-medium cursor-pointer"
                          >
                            Fijar 6.7 km
                          </button>
                          <span>15.0 km</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Accordion 3: Relieve y capas */}
            <div className="rounded-2xl border border-black/[0.065] dark:border-white/[0.08] bg-white dark:bg-[#171922] overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.025)]">
              <button
                type="button"
                aria-expanded={openSidebarSections.layers}
                onClick={() =>
                  setOpenSidebarSections((prev) => ({...prev, layers: !prev.layers}))
                }
                className="w-full px-3.5 py-2.5 hover:bg-black/[0.025] dark:hover:bg-white/[0.04] flex items-center justify-between gap-2 text-left cursor-pointer transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                    Relieve y capas
                  </div>
                  {!openSidebarSections.layers && (
                    <div className="text-[11px] text-[#6e6e73] dark:text-[#a1a1aa] mt-0.5">
                      {activeTopographicLayerCount} capa{activeTopographicLayerCount === 1 ? '' : 's'} activa{activeTopographicLayerCount === 1 ? '' : 's'} · Earth Engine
                    </div>
                  )}
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-[#8e8e93] shrink-0 transition-transform duration-200 ${
                    openSidebarSections.layers ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {openSidebarSections.layers && (
                <div className="px-3.5 pb-3.5 pt-2.5 space-y-2 border-t border-black/[0.05] dark:border-white/[0.06]">
                  <div
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        includeHousingPolygons2026: !prev.includeHousingPolygons2026,
                      }))
                    }
                    className="flex items-center justify-between gap-2.5 px-1.5 py-1 -mx-1.5 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer text-xs text-slate-700 dark:text-slate-300 transition-colors"
                  >
                    <span>Polígonos viviendas (Base 2026)</span>
                    <ToggleSwitch
                      checked={config.includeHousingPolygons2026}
                      onChange={(checked) =>
                        setConfig((prev) => ({
                          ...prev,
                          includeHousingPolygons2026: checked,
                        }))
                      }
                      ariaLabel="Polígonos viviendas Base 2026"
                    />
                  </div>

                  <div
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        includeHillshade: !prev.includeHillshade,
                      }))
                    }
                    className="flex items-center justify-between gap-2.5 px-1.5 py-1 -mx-1.5 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer text-xs text-slate-700 dark:text-slate-300 transition-colors"
                  >
                    <span>Relieve sombreado (Hillshade)</span>
                    <ToggleSwitch
                      checked={config.includeHillshade}
                      onChange={(checked) =>
                        setConfig((prev) => ({
                          ...prev,
                          includeHillshade: checked,
                        }))
                      }
                      ariaLabel="Relieve sombreado Hillshade"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          includeContours: !prev.includeContours,
                        }))
                      }
                      className="flex items-center justify-between gap-2.5 px-1.5 py-1 -mx-1.5 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer text-xs text-slate-700 dark:text-slate-300 transition-colors"
                    >
                      <span>Curvas de nivel</span>
                      <ToggleSwitch
                        checked={config.includeContours}
                        onChange={(checked) =>
                          setConfig((prev) => ({
                            ...prev,
                            includeContours: checked,
                          }))
                        }
                        ariaLabel="Curvas de nivel"
                      />
                    </div>

                    {config.includeContours && (
                      <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-700/60">
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">Paso:</span>
                        <div className="flex items-center gap-1">
                          {[5, 10, 20].map((val) => (
                            <button
                              key={val}
                              type="button"
                              onClick={() =>
                                setConfig((prev) => ({
                                  ...prev,
                                  contourIntervalM: val,
                                }))
                              }
                              className={`px-2 py-0.5 text-[11px] font-mono rounded-md border transition-colors cursor-pointer ${
                                config.contourIntervalM === val
                                  ? 'bg-sky-700 text-white border-sky-700'
                                  : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                              }`}
                            >
                              {val}m
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {isGaul && config.radiusKm > 0 && (
                    <div
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          excludeChacoMargin: !prev.excludeChacoMargin,
                        }))
                      }
                      className="flex items-center justify-between gap-2.5 px-1.5 py-1 -mx-1.5 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer text-xs text-slate-700 dark:text-slate-300 transition-colors"
                    >
                      <span>Excluir margen chaqueño</span>
                      <ToggleSwitch
                        checked={config.excludeChacoMargin}
                        onChange={(checked) =>
                          setConfig((prev) => ({
                            ...prev,
                            excludeChacoMargin: checked,
                          }))
                        }
                        ariaLabel="Excluir margen chaqueño Presidente Hayes"
                      />
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => openWorkspaceTab('gee')}
                      className="w-full inline-flex items-center justify-between px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-800/80 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                        Módulos Earth Engine
                      </span>
                      <span className="text-sky-700 dark:text-sky-400 font-semibold">Abrir</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
            </div>
          </aside>

          {/* Main Workspace Canvas */}
          <main
            id="workspace-main"
            className="flex-1 min-w-0 px-3 sm:px-6 pt-3 sm:pt-5 pb-24 lg:pb-6 space-y-3.5 sm:space-y-5"
          >
            {viewMode === 'simplified' && (
              <div
                className={`${
                  simpleTab === 'resumen' ? 'hidden lg:flex' : 'flex'
                } max-w-5xl mx-auto w-full flex-col sm:flex-row sm:items-center justify-between gap-2.5`}
              >
                {/* Desktop segmented menu (on mobile, bottom tab bar provides the same 5 tabs without duplication) */}
                <nav
                  aria-label="Secciones de vista simplificada"
                  className="hidden lg:inline-flex items-center gap-0.5 p-1 rounded-2xl bg-black/[0.055] dark:bg-white/[0.08] max-w-full"
                >
                  {(
                    [
                      {id: 'resumen' as const, label: 'Resumen', icon: LayoutGrid},
                      {id: 'mapa' as const, label: 'Mapa', icon: MapIcon},
                      {id: 'hidrologia' as const, label: 'Río', icon: Activity},
                      {id: 'lluvia-cauces' as const, label: 'Lluvias', icon: CloudRain},
                      {id: 'refugios' as const, label: 'Refugios', icon: Building2},
                      {id: 'aislamiento' as const, label: 'Aisladas', icon: RouteOff},
                      {id: 'boletin' as const, label: 'Boletín', icon: Megaphone},
                    ] as const
                  ).map((item) => {
                    const Icon = item.icon;
                    const active = simpleTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openSimpleTab(item.id)}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] text-[12.5px] font-semibold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-white dark:bg-[#2c2f3a] text-[#1d1d1f] dark:text-white shadow-[0_1px_3px_rgba(0,0,0,0.1)]'
                            : 'text-[#6e6e73] dark:text-[#a1a1aa] hover:text-[#1d1d1f] dark:hover:text-white'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </nav>

                {/* Compact city switcher shown on non-resumen simplified tabs */}
                {simpleTab !== 'resumen' && (
                  <div className="w-full sm:w-[225px] shrink-0">
                    <CustomSelect
                      ariaLabel="Seleccionar ciudad o distrito"
                      value={selectedDistrict.id}
                      onChange={(val) => handleSelectDistrict(val)}
                      align="right"
                      leadingIcon={
                        <MapPin
                          className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]"
                          aria-hidden="true"
                        />
                      }
                      options={sortedDistrictsForSimple.map((d) => ({
                        value: d.id,
                        label: d.name,
                        sublabel: d.department,
                      }))}
                      searchPlaceholder="Buscar ciudad..."
                      className="w-full px-3 py-2 sm:py-1.5 rounded-xl bg-white/95 dark:bg-[#171922] border border-black/[0.09] dark:border-white/[0.12] text-[13px] sm:text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] shadow-xs"
                    />
                  </div>
                )}
              </div>
            )}

            {viewMode === 'simplified' && simpleTab === 'resumen' && (
              <SimplifiedView
                district={selectedDistrict}
                districts={PARAGUAY_DISTRICTS}
                onSelectDistrict={handleSelectDistrict}
                liveHydro={liveHydroSummary}
                liveMap={liveMapSummary}
                ineStats={ineStats}
                shelters={evaluatedSheltersForMap}
                onOpenSimpleTab={(tab) => openSimpleTab(tab)}
              />
            )}

            <div
              className={
                viewMode === 'simplified' && simpleTab === 'resumen'
                  ? 'hidden'
                  : viewMode === 'simplified'
                    ? 'max-w-5xl mx-auto w-full space-y-3.5 sm:space-y-5'
                    : 'space-y-3.5 sm:space-y-5'
              }
            >
            {/* Compact Contextual Heading + Quiet Unboxed Telemetry (Technical Mode) */}
            {viewMode === 'technical' && (
            <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-2 pb-3 sm:pb-3.5 border-b border-black/[0.065] dark:border-white/[0.08]">
              <div className="min-w-0">
                <h1 className="text-[17px] sm:text-[22px] font-bold tracking-[-0.02em] text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug text-balance">
                  {activeTabMeta[activeTab].label}
                  <span className="font-normal text-[#8e8e93] mx-1.5">·</span>
                  <span className="font-semibold">
                    {isGaul
                      ? `${activeDistrictName}${config.radiusKm > 0 ? ` + ${config.radiusKm.toFixed(1)} km` : ''}`
                      : `Radio ${config.radiusKm.toFixed(1)} km`}
                  </span>
                </h1>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-[12px] leading-relaxed text-[#6e6e73] dark:text-[#a1a1aa] mt-1 font-mono tabular-nums">
                  <span className="font-sans">Sistema {selectedDistrict.riverSystem}</span>
                  <span className="opacity-50" aria-hidden="true">·</span>
                  <span>~{totalAreaKm2.toFixed(0)} km²</span>
                  <span className="opacity-50" aria-hidden="true">·</span>
                  <span>{selectedDistrict.minElevM}–{selectedDistrict.maxElevM} m s.n.m.</span>
                  <span className="opacity-50" aria-hidden="true">·</span>
                  <span className="inline-flex items-center">
                    {ineStats ? (
                      `${ineStats.populationTotal.toLocaleString('es-PY')} hab. (INE 2022)`
                    ) : ineLoading ? (
                      <span className="ui-skeleton h-3 w-24 align-middle" aria-label="Cargando datos INE" />
                    ) : selectedDistrict.id === 'asuncion' ? (
                      `~${totalExposedHouses2026.toLocaleString('es-PY')} viv. expuestas`
                    ) : (
                      'INE S/D'
                    )}
                  </span>
                  {ineStats &&
                    liveMapSummary &&
                    liveMapSummary.estimatedPopAtRiskTotal > 0 && (
                      <>
                        <span className="opacity-50" aria-hidden="true">·</span>
                        <span className="text-[#d70015] dark:text-[#ff453a] font-semibold">
                          ~{liveMapSummary.estimatedPopAtRiskTotal.toLocaleString('es-PY')} hab. en riesgo
                        </span>
                      </>
                    )}
                </div>
              </div>

              {/* Compact inline live hydrology strip */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] shrink-0">
                <span className="inline-flex items-center gap-1.5 text-[#1d1d1f] dark:text-[#e5e5ea] font-mono tabular-nums">
                  <Waves className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0] shrink-0" aria-hidden="true" />
                  {liveHydroSummary.dmhStation ? (
                    `${liveHydroSummary.dmhStation} ${
                      liveHydroSummary.dmhLevelM != null
                        ? `${liveHydroSummary.dmhLevelM.toFixed(2)} m`
                        : 'S/D'
                    } (${
                      liveHydroSummary.dmhVariationCm != null
                        ? `${liveHydroSummary.dmhVariationCm >= 0 ? '+' : ''}${liveHydroSummary.dmhVariationCm} cm`
                        : 's/d'
                    })`
                  ) : (
                    <span className="ui-skeleton h-3 w-28" aria-label="Sincronizando DMH" />
                  )}
                </span>
                <span className="text-black/20 dark:text-white/20 hidden sm:inline" aria-hidden="true">
                  ·
                </span>
                <span className="inline-flex items-center text-[#6e6e73] dark:text-[#a1a1aa] font-mono tabular-nums">
                  {liveHydroSummary.glofasDischargeM3s != null ? (
                    `GloFAS ${Math.round(liveHydroSummary.glofasDischargeM3s).toLocaleString('es-PY')} m³/s${
                      liveHydroSummary.glofasForecastPeakM3s != null
                        ? ` → ${Math.round(liveHydroSummary.glofasForecastPeakM3s).toLocaleString('es-PY')}`
                        : ''
                    }`
                  ) : (
                    <span className="ui-skeleton h-3 w-24" aria-label="Sincronizando GloFAS" />
                  )}
                </span>
                {activeTab !== 'hidrologia' && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('hidrologia')}
                    className="font-sans text-[12px] font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline underline-offset-4 cursor-pointer whitespace-nowrap"
                  >
                    Ver series →
                  </button>
                )}
              </div>
            </div>
            )}

            {/* Tab 2 (Mounted continuously so DMH + GloFAS stay synced across tabs & exports) */}
            <div
              className={
                (viewMode === 'technical' && activeTab === 'hidrologia') ||
                (viewMode === 'simplified' && simpleTab === 'hidrologia')
                  ? 'block ui-fade-in'
                  : 'hidden'
              }
            >
              <HydrologyLivePanel
                district={selectedDistrict}
                currentBaselineM={config.riverBaselineM}
                onApplyWaterBaseline={(newBaselineM, note) =>
                  setConfig((prev) => ({
                    ...prev,
                    riverBaselineM: newBaselineM,
                    liveRiverNote: note,
                  }))
                }
                onLiveSummaryChange={setLiveHydroSummary}
                simplified={viewMode === 'simplified'}
              />
            </div>

            {/* Tab 3: Crossing Seeds, Waterways & DMH Rainfall Time-to-Impact */}
            <div
              className={
                (viewMode === 'technical' && activeTab === 'lluvia-cauces') ||
                (viewMode === 'simplified' && simpleTab === 'lluvia-cauces')
                  ? 'block'
                  : 'hidden'
              }
            >
              <RainfallCrossingsPanel
                district={selectedDistrict}
                riverBaselineM={config.riverBaselineM}
                liveHydro={liveHydroSummary}
                isVisible={
                  (viewMode === 'technical' && activeTab === 'lluvia-cauces') ||
                  (viewMode === 'simplified' && simpleTab === 'lluvia-cauces')
                }
                simplified={viewMode === 'simplified'}
              />
            </div>

            {/* Tab 4: Refugios & Albergues (Static Real-Time Source + Excel Verification) */}
            <div
              className={
                (viewMode === 'technical' && activeTab === 'refugios') ||
                (viewMode === 'simplified' && simpleTab === 'refugios')
                  ? 'block'
                  : 'hidden'
              }
            >
              <RefugiosPanel
                district={selectedDistrict}
                riverBaselineM={config.riverBaselineM}
                shelters={shelters}
                onSheltersChange={setShelters}
                baselineMode={shelterBaselineMode}
                onBaselineModeChange={setShelterBaselineMode}
                autoSyncEnabled={autoSyncEnabled}
                onAutoSyncEnabledChange={setAutoSyncEnabled}
                sheetSyncing={sheetSyncing}
                lastSyncedAt={lastSyncedAt}
                sheetSyncNotice={sheetSyncNotice}
                sheetSyncError={sheetSyncError}
                onSyncGoogleSheetNow={syncFromGoogleSheet}
                isVisible={
                  (viewMode === 'technical' && activeTab === 'refugios') ||
                  (viewMode === 'simplified' && simpleTab === 'refugios')
                }
                simplified={viewMode === 'simplified'}
              />
            </div>

            {/* Tab 5: Corte Invisible (Isolated Dry-Land Pockets Simulator) */}
            <div
              className={
                (viewMode === 'technical' && activeTab === 'aislamiento') ||
                (viewMode === 'simplified' && simpleTab === 'aislamiento')
                  ? 'block'
                  : 'hidden'
              }
            >
              <CorteInvisiblePanel
                district={selectedDistrict}
                riverBaselineM={config.riverBaselineM}
                liveHydro={liveHydroSummary}
                ineStats={ineStats}
                shelters={evaluatedSheltersForMap}
                isVisible={
                  (viewMode === 'technical' && activeTab === 'aislamiento') ||
                  (viewMode === 'simplified' && simpleTab === 'aislamiento')
                }
                simplified={viewMode === 'simplified'}
                onSummaryChange={setIsolationSummary}
                onOpenBulletin={() => {
                  if (viewMode === 'simplified') openSimpleTab('boletin');
                  else setActiveTab('boletin');
                }}
              />
            </div>

            {/* Tab 6: Boletín Comunitario para WhatsApp y Radio (solo castellano) */}
            <div
              className={
                (viewMode === 'technical' && activeTab === 'boletin') ||
                (viewMode === 'simplified' && simpleTab === 'boletin')
                  ? 'block'
                  : 'hidden'
              }
            >
              <BoletinComunitarioPanel
                district={selectedDistrict}
                riverBaselineM={config.riverBaselineM}
                liveHydro={liveHydroSummary}
                liveMap={liveMapSummary}
                personsPerDwelling={ineStats?.personsPerTotalDwelling}
                shelters={evaluatedSheltersForMap}
                isolationSummary={isolationSummary}
                isVisible={
                  (viewMode === 'technical' && activeTab === 'boletin') ||
                  (viewMode === 'simplified' && simpleTab === 'boletin')
                }
                simplified={viewMode === 'simplified'}
                onOpenIsolation={() => {
                  if (viewMode === 'simplified') openSimpleTab('aislamiento');
                  else setActiveTab('aislamiento');
                }}
              />
            </div>

            {/* Tab 1: Interactive Satellite Map & Profile */}
            <section
              id="mapa-topografico"
              className={
                (viewMode === 'technical' && activeTab === 'mapa') ||
                (viewMode === 'simplified' && simpleTab === 'mapa')
                  ? 'block'
                  : 'hidden'
              }
            >
              <AsuncionTopoCanvas
                aoiMode={config.aoiMode}
                district={selectedDistrict}
                centerLat={config.lat}
                centerLon={config.lon}
                radiusKm={config.radiusKm}
                riverBaselineM={config.riverBaselineM}
                contourIntervalM={config.contourIntervalM}
                showHillshade={config.includeHillshade}
                showContours={config.includeContours}
                showHousingPolygons={config.includeHousingPolygons2026}
                liveHydro={liveHydroSummary}
                ineStats={ineStats}
                onLiveMapSummaryChange={setLiveMapSummary}
                sensorMode={sensorMode}
                onSensorModeChange={setSensorMode}
                s2Index={(config.s2Index ?? 'mndwi') as S2OpticalIndex}
                onS2IndexChange={(val) =>
                  setConfig((prev) => ({...prev, s2Index: val}))
                }
                s1Method={(config.s1Method ?? 'vv-vh') as S1SarMethod}
                onS1MethodChange={(val) =>
                  setConfig((prev) => ({...prev, s1Method: val}))
                }
                mndwiThreshold={config.mndwiThreshold}
                onMndwiThresholdChange={(val) =>
                  setConfig((prev) => ({...prev, mndwiThreshold: val}))
                }
                sarDbThreshold={config.sarDbThreshold}
                onSarDbThresholdChange={(val) =>
                  setConfig((prev) => ({...prev, sarDbThreshold: val}))
                }
                sdwiThreshold={config.sdwiThreshold ?? 0.0}
                onSdwiThresholdChange={(val) =>
                  setConfig((prev) => ({...prev, sdwiThreshold: val}))
                }
                otsuBiasDb={config.otsuBiasDb ?? 0.0}
                onOtsuBiasDbChange={(val) =>
                  setConfig((prev) => ({...prev, otsuBiasDb: val}))
                }
                onSatelliteTelemetryChange={setSatelliteTelemetry}
                onExportSatelliteCsv={handleExportSatelliteCsv}
                shelters={evaluatedSheltersForMap}
                isVisible={
                  (viewMode === 'technical' && activeTab === 'mapa') ||
                  (viewMode === 'simplified' && simpleTab === 'mapa')
                }
                simplified={viewMode === 'simplified'}
              />
            </section>

            {/* Tab 4: GEE Modules Configuration + Ready-to-run Script */}
            {viewMode === 'technical' && activeTab === 'gee' && (
              <section id="codigo-gee" className="space-y-5">
                <div className="apple-surface rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-black/[0.06] dark:border-white/[0.08]">
                    <div>
                      <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                        Módulos y exportación del script Earth Engine
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Personaliza las capas, paneles y sistema de referencia incluidos en el código generado
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <label htmlFor="gee-crs-select" className="text-xs text-slate-600 dark:text-slate-400">
                        CRS exportación:
                      </label>
                      <CustomSelect
                        id="gee-crs-select"
                        ariaLabel="CRS exportación"
                        value={config.exportCrs}
                        align="right"
                        searchable={false}
                        onChange={(val) =>
                          setConfig((prev) => ({
                            ...prev,
                            exportCrs: val as 'EPSG:32721' | 'EPSG:4326',
                          }))
                        }
                        options={[
                          {value: 'EPSG:32721', label: 'EPSG:32721 (UTM 21S)'},
                          {value: 'EPSG:4326', label: 'EPSG:4326 (WGS 84)'},
                        ]}
                        className="px-2.5 py-1.5 text-xs font-mono bg-white dark:bg-[#1c1f29] border border-black/[0.12] dark:border-white/[0.14] text-[#1d1d1f] dark:text-[#f5f5f7] rounded-xl min-w-[186px]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                    {[
                      {
                        key: 'includeClickInspector' as const,
                        label: 'Panel Map.onClick (altitud, jurisdicción y conteo)',
                      },
                      {
                        key: 'includeFloodRiskIndex' as const,
                        label: 'Índice IRI (SRTM + Pendiente + JRC Water)',
                      },
                      {
                        key: 'includeSentinel1Flood' as const,
                        label: 'Radar Sentinel-1 SAR (crecida sin nubes)',
                      },
                      {
                        key: 'includeSlope' as const,
                        label: 'Capa de pendiente en grados (Slope)',
                      },
                      {
                        key: 'includeLegend' as const,
                        label: 'Leyenda de riesgo y altitud en el mapa',
                      },
                      {
                        key: 'includeExport' as const,
                        label: 'Exportar GeoTIFF + Polígonos GeoJSON',
                      },
                    ].map((mod) => (
                      <div
                        key={mod.key}
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            [mod.key]: !prev[mod.key],
                          }))
                        }
                        className="flex items-center justify-between gap-3 cursor-pointer text-slate-700 dark:text-slate-200 px-3 py-2.5 rounded-lg border border-slate-200/90 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 transition-colors"
                      >
                        <span className="leading-snug">{mod.label}</span>
                        <ToggleSwitch
                          checked={config[mod.key]}
                          onChange={(checked) =>
                            setConfig((prev) => ({
                              ...prev,
                              [mod.key]: checked,
                            }))
                          }
                          ariaLabel={mod.label}
                        />
                      </div>
                    ))}
                  </div>

                  {/* Synced MNDWI & SAR Threshold Controls */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-200 dark:border-slate-800 text-xs">
                    <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor="gee-mndwi-slider"
                          className="font-semibold text-slate-800 dark:text-slate-200"
                        >
                          Umbral MNDWI Sentinel-2 (sincronizado con visor)
                        </label>
                        <span className="font-mono font-bold text-sky-800 dark:text-sky-400">
                          {config.mndwiThreshold >= 0 ? '+' : ''}
                          {config.mndwiThreshold.toFixed(2)}
                        </span>
                      </div>
                      <input
                        id="gee-mndwi-slider"
                        type="range"
                        min="-0.40"
                        max="0.30"
                        step="0.02"
                        value={config.mndwiThreshold}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            mndwiThreshold: parseFloat(e.target.value),
                          }))
                        }
                        className="w-full accent-sky-700 cursor-pointer"
                      />
                      <div className="flex justify-between gap-2 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({...prev, mndwiThreshold: -0.06}))
                          }
                          className="hover:underline cursor-pointer"
                        >
                          Borde -0.06
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({...prev, mndwiThreshold: 0.0}))
                          }
                          className="text-sky-700 dark:text-sky-400 hover:underline cursor-pointer font-semibold"
                        >
                          Estándar 0.00
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({...prev, mndwiThreshold: 0.14}))
                          }
                          className="hover:underline cursor-pointer"
                        >
                          Estricto +0.14
                        </button>
                      </div>
                    </div>

                    <div className="p-3 rounded border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label
                          htmlFor="gee-sar-slider"
                          className="font-semibold text-slate-800 dark:text-slate-200"
                        >
                          Umbral Radar Sentinel-1 SAR VV (sincronizado)
                        </label>
                        <span className="font-mono font-bold text-sky-800 dark:text-sky-400">
                          {config.sarDbThreshold.toFixed(1)} dB
                        </span>
                      </div>
                      <input
                        id="gee-sar-slider"
                        type="range"
                        min="-20.0"
                        max="-12.0"
                        step="0.5"
                        value={config.sarDbThreshold}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            sarDbThreshold: parseFloat(e.target.value),
                          }))
                        }
                        className="w-full accent-sky-700 cursor-pointer"
                      />
                      <div className="flex justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <span>-20.0 dB (estricto)</span>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig((prev) => ({...prev, sarDbThreshold: -16.0}))
                          }
                          className="text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
                        >
                          Default -16.0 dB
                        </button>
                        <span>-12.0 dB (más área)</span>
                      </div>
                    </div>
                  </div>
                </div>

                <GeeCodeViewer code={geeCode} radiusKm={config.radiusKm} />
              </section>
            )}

            {/* Tab 3: Exposed Housing Sectors & Elevation Zones */}
            {viewMode === 'technical' && activeTab === 'viviendas' && (
              <div className="space-y-6">
                {/* Combined INE Census 2022 + HDX Buildings 2026 Calibration Card */}
                <section className="apple-surface rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa] dark:bg-white/[0.02] flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                        Población oficial (INE 2022) × Edificios HDX (2026) · {selectedDistrict.name}
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Calibración demográfica directa desde el Portal Geoestadístico del INE (código {ineStats?.districtCode ?? 'distrital'}) aplicada a las edificaciones del visor
                      </p>
                    </div>
                    {ineStats && (
                      <a
                        href={ineStats.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline whitespace-nowrap"
                      >
                        Portal Geoestadístico INE ↗
                      </a>
                    )}
                  </div>

                  {ineStats ? (
                    <div className="p-4 space-y-4">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                        <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50/70 dark:bg-slate-800/50">
                          <div className="text-slate-500 dark:text-slate-400">Población Total (INE 2022)</div>
                          <div className="text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                            {ineStats.populationTotal.toLocaleString('es-PY')}
                            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-1">hab.</span>
                          </div>
                          {ineStats.densityKm2 !== null && (
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                              {ineStats.densityKm2.toLocaleString('es-PY')} hab./km²
                            </div>
                          )}
                        </div>

                        <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50/70 dark:bg-slate-800/50">
                          <div className="text-slate-500 dark:text-slate-400">Viviendas INE (Tot. / Ocup.)</div>
                          <div className="text-lg font-mono tabular-nums font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                            {ineStats.totalDwellings.toLocaleString('es-PY')}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            {ineStats.occupiedDwellings.toLocaleString('es-PY')} ocup. ({ineStats.occupancyRatePct}%)
                          </div>
                        </div>

                        <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50/70 dark:bg-slate-800/50">
                          <div className="text-slate-500 dark:text-slate-400">Factor Censal Aplicado</div>
                          <div className="text-lg font-mono tabular-nums font-bold text-sky-800 dark:text-sky-400 mt-0.5">
                            {ineStats.personsPerTotalDwelling.toFixed(2)}
                            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-1">hab./est.</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            {ineStats.personsPerOccupiedDwelling.toFixed(2)} hab./viv. ocupada
                          </div>
                        </div>

                        <div className="border border-slate-200 dark:border-slate-800 rounded-md p-3 bg-slate-50/70 dark:bg-slate-800/50">
                          <div className="text-slate-500 dark:text-slate-400">Vulnerabilidad Social (INE)</div>
                          <div className="text-lg font-mono tabular-nums font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                            {ineStats.nbiPct !== null ? `${ineStats.nbiPct}%` : 'S/D'}
                            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400 ml-1">NBI</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            Hacinamiento: {ineStats.overcrowdingPct !== null ? `${ineStats.overcrowdingPct}%` : 'S/D'}
                          </div>
                        </div>
                      </div>

                      <div className="border border-sky-200 dark:border-sky-900/70 bg-sky-50/60 dark:bg-sky-950/35 rounded-md p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                        <div className="space-y-1">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">
                            Cruce Activo en Visor ({liveMapSummary?.buildingsSourceLabel ?? 'Mapa Satelital'})
                          </div>
                          <div className="text-slate-600 dark:text-slate-400">
                            {liveMapSummary && liveMapSummary.buildingsTotalCount > 0
                              ? `${liveMapSummary.buildingsTotalCount.toLocaleString('es-PY')} huellas analizadas dentro de ${selectedDistrict.name}${
                                  liveMapSummary.dwellingStockCoveragePct !== null
                                    ? ` (${liveMapSummary.dwellingStockCoveragePct}% del stock total de viviendas INE)`
                                    : ''
                                }.`
                              : 'Las huellas de Buildings of Paraguay (HDX 2026-12-02) se cargan automáticamente en Mapa y Riesgo, o puedes importar tu archivo (.shp / .geojson) para cruzar con el Censo INE 2022.'}
                          </div>
                        </div>
                        {liveMapSummary && liveMapSummary.buildingsTotalCount > 0 && (
                          <div className="shrink-0 text-left sm:text-right font-mono tabular-nums">
                            <div className="text-sm font-bold text-red-700 dark:text-red-400">
                              ~{liveMapSummary.estimatedPopAtRiskTotal.toLocaleString('es-PY')} hab. en riesgo
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-slate-400">
                              {liveMapSummary.buildingsAtRiskCount.toLocaleString('es-PY')} edif. Crítico/Alto
                              {liveMapSummary.pctDistrictPopAtRisk !== null
                                ? ` · ${liveMapSummary.pctDistrictPopAtRisk}% del distrito`
                                : ''}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                      {ineLoading
                        ? 'Consultando Portal Geoestadístico del INE (Censo 2022)...'
                        : 'Sin respuesta temporal del Portal Geoestadístico del INE.'}
                    </div>
                  )}
                </section>

                <section
                  id="viviendas-2026"
                  className="apple-surface rounded-2xl overflow-hidden"
                >
                  <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa] dark:bg-white/[0.02]">
                    <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                      {selectedDistrict.id === 'asuncion'
                        ? 'Sectores con Viviendas en Peligro · Polígonos Base 2026 (Asunción)'
                        : `Análisis Habitacional Base 2026 · ${selectedDistrict.name} (${selectedDistrict.department})`}
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {selectedDistrict.id === 'asuncion'
                        ? 'Referencia de bañados y riberas en Asunción (conteo exacto en la consola de Google Earth Engine)'
                        : `En el visor se cruzan las huellas HDX (hotosm_pry_buildings · 2026-12-02) y en Earth Engine la máscara edificada Sentinel-2 2026 sobre ${selectedDistrict.name}.`}
                    </p>
                  </div>

                  {selectedDistrict.id === 'asuncion' ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-950/40">
                            <th className="py-2.5 px-4 font-medium">Sector / Barrio</th>
                            <th className="py-2.5 px-4 font-medium">Cota SRTM</th>
                            <th className="py-2.5 px-4 font-medium">Nivel de Riesgo</th>
                            <th className="py-2.5 px-4 font-medium text-right">Viviendas est.</th>
                            <th className="py-2.5 px-4 font-medium text-right">Polígonos (ha)</th>
                            <th className="py-2.5 px-4 font-medium">Observación Base 2026</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {EXPOSED_HOUSING_SECTORS_2026.map((sec) => (
                            <tr key={sec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-4 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {sec.sector}
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                {sec.elevationRange}
                              </td>
                              <td
                                className="py-2.5 px-4 font-semibold whitespace-nowrap"
                                style={{color: sec.color}}
                              >
                                <span className="inline-flex items-center gap-1.5">
                                  <span
                                    className="w-2 h-2 rounded-xs inline-block shrink-0"
                                    style={{backgroundColor: sec.color}}
                                    aria-hidden="true"
                                  />
                                  Riesgo {sec.riskLevel}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 text-right whitespace-nowrap">
                                {sec.estimatedHouses.toLocaleString('es-PY')}
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300 text-right whitespace-nowrap">
                                {sec.polygonAreaHa.toFixed(1)} ha
                              </td>
                              <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                                {sec.status2026}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                      <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-slate-50 dark:bg-slate-800/50">
                        <div className="text-slate-500 dark:text-slate-400">Sistema hídrico dominante</div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100 mt-1">
                          {selectedDistrict.riverSystem}
                        </div>
                      </div>
                      <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-slate-50 dark:bg-slate-800/50">
                        <div className="text-slate-500 dark:text-slate-400">Umbral Peligro Crítico</div>
                        <div className="font-mono tabular-nums font-semibold text-red-700 dark:text-red-400 mt-1">
                          &lt; {(config.riverBaselineM + 6).toFixed(1)} m s.n.m.
                        </div>
                      </div>
                      <div className="border border-slate-200 dark:border-slate-800 rounded p-3 bg-slate-50 dark:bg-slate-800/50">
                        <div className="text-slate-500 dark:text-slate-400">Umbral Riesgo Alto</div>
                        <div className="font-mono tabular-nums font-semibold text-orange-700 dark:text-orange-400 mt-1">
                          {(config.riverBaselineM + 6).toFixed(1)} –{' '}
                          {(config.riverBaselineM + 10.5).toFixed(1)} m s.n.m.
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                <section
                  id="pisos-altitudinales"
                  className="apple-surface rounded-2xl overflow-hidden"
                >
                  <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] bg-[#fafafa] dark:bg-white/[0.02]">
                    <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#1d1d1f] dark:text-[#f5f5f7]">
                      Pisos Altitudinales Relativos ({activeDistrictName})
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Clasificación adaptada a la cota base local ({config.riverBaselineM.toFixed(1)} m s.n.m.) sobre una superficie estimada de ~{totalAreaKm2.toFixed(0)} km²
                    </p>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 bg-slate-50/50 dark:bg-slate-950/40">
                          <th className="py-2.5 px-4 font-medium">Clase</th>
                          <th className="py-2.5 px-4 font-medium">Rango absoluto (m s.n.m.)</th>
                          <th className="py-2.5 px-4 font-medium">Unidad geomorfológica</th>
                          <th className="py-2.5 px-4 font-medium">Descripción</th>
                          <th className="py-2.5 px-4 font-medium text-right">Est. área</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {ELEVATION_ZONES.map((zone) => {
                          const estKm2 = (totalAreaKm2 * zone.estimatedPct) / 100;
                          const b0 = Math.round(config.riverBaselineM + 11);
                          const b1 = Math.round(config.riverBaselineM + 31);
                          const b2 = Math.round(config.riverBaselineM + 51);
                          const b3 = Math.round(config.riverBaselineM + 71);
                          const absLabels = [
                            `< ${b0} m`,
                            `${b0} – ${b1} m`,
                            `${b1} – ${b2} m`,
                            `${b2} – ${b3} m`,
                            `> ${b3} m`,
                          ];
                          return (
                            <tr key={zone.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                              <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                                <span className="inline-flex items-center gap-2">
                                  <span
                                    className="w-2.5 h-2.5 rounded-xs inline-block shrink-0"
                                    style={{backgroundColor: zone.color}}
                                    aria-hidden="true"
                                  />
                                  Clase {zone.id}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                                {absLabels[zone.id]}
                              </td>
                              <td className="py-2.5 px-4 font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                                {zone.label}
                              </td>
                              <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">
                                {zone.neighborhoods}
                              </td>
                              <td className="py-2.5 px-4 font-mono tabular-nums text-slate-900 dark:text-slate-100 text-right whitespace-nowrap">
                                {estKm2.toFixed(1)} km² ({zone.estimatedPct.toFixed(1)}%)
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}
            </div>
          </main>
        </div>

      {/* Quiet full-width legal disclaimer bar above footer */}
      <div className="border-t border-black/[0.06] dark:border-white/[0.08] bg-[#ececef]/70 dark:bg-[#0e1016]">
        <div className="max-w-[1440px] mx-auto px-3.5 sm:px-6 py-2 flex items-start sm:items-center gap-2 text-[10.5px] sm:text-[11px] leading-snug text-[#6e6e73] dark:text-[#a1a1aa]">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
          <span>{LEGAL_DISCLAIMER_TEXT}</span>
        </div>
      </div>

      <footer
        id="fuentes-metodologia"
        className="bg-[#0e0f13] text-slate-200 border-t border-white/[0.08] pt-6 sm:pt-9 pb-[calc(env(safe-area-inset-bottom,0px)+76px)] lg:pb-8"
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6">
          {viewMode === 'simplified' ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-400">
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center overflow-hidden h-7 shrink-0">
                    <img
                      src={`${import.meta.env.BASE_URL}assets/aistudio/GEOLab_letras_blancas_ce69944a.png`}
                      alt="Agencia Espacial del Paraguay"
                      className="h-[57px] w-auto max-w-none object-contain shrink-0"
                    />
                  </span>
                  <span className="h-5 w-px bg-white/15 shrink-0" aria-hidden="true" />
                  <img
                    src={`${import.meta.env.BASE_URL}assets/aistudio/GEO_Lab_fondo_blanco_49b48acd.png`}
                    alt="GEO Lab"
                    className="h-6 w-auto object-contain"
                  />
                </div>
                <p className="text-[11px] text-slate-400 leading-relaxed max-w-md">
                  Información de referencia basada en datos abiertos. Ante emergencias seguí los avisos oficiales de la DMH y la SEN.
                </p>
              </div>
              <div className="text-[11px] text-slate-400 sm:text-right shrink-0">
                <div>© 2026 Agencia Espacial del Paraguay · GEO Lab</div>
                <div className="text-slate-500 mt-0.5">Asunción, Paraguay</div>
              </div>
            </div>
          ) : (
            <>
          {/* Top Brand + Mission Tagline + Quick Action */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 sm:gap-6 pb-5 sm:pb-8 border-b border-white/10">
            <div className="space-y-3 sm:space-y-4 max-w-2xl">
              <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                <span className="inline-flex items-center overflow-hidden h-7 sm:h-9 shrink-0">
                  <img
                    src={`${import.meta.env.BASE_URL}assets/aistudio/GEOLab_letras_blancas_ce69944a.png`}
                    alt="Agencia Espacial del Paraguay"
                    className="h-[57px] sm:h-[73px] w-auto max-w-none object-contain shrink-0"
                  />
                </span>
                <span className="h-5 sm:h-6 w-px bg-white/15 shrink-0" aria-hidden="true" />
                <img
                  src={`${import.meta.env.BASE_URL}assets/aistudio/GEO_Lab_fondo_blanco_49b48acd.png`}
                  alt="GEO Lab"
                  className="h-6 sm:h-8 w-auto object-contain"
                />
              </div>

              <h2 className="text-[15px] sm:text-xl font-bold tracking-tight text-white leading-snug text-balance">
                Vigilancia hidroespacial, riesgo altitudinal y teledetección
                operativa para el territorio paraguayo.
              </h2>

              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => openWorkspaceTab('gee')}
                  className="inline-flex items-center gap-1.5 bg-white text-[#121316] hover:bg-slate-200 font-semibold text-xs px-3.5 py-1.5 sm:px-4 sm:py-2 rounded-full transition-colors cursor-pointer"
                >
                  Generar Script Earth Engine
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => openWorkspaceTab('mapa')}
                  className="inline-flex items-center gap-1.5 border border-white/20 text-slate-200 hover:bg-white/10 font-medium text-xs px-3.5 py-1.5 sm:px-4 sm:py-2 rounded-full transition-colors cursor-pointer"
                >
                  Volver al mapa
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-x-4 sm:gap-x-8 gap-y-2 text-[11px] sm:text-xs border-t md:border-t-0 pt-4 md:pt-0 border-white/10 shrink-0">
              <div>
                <div className="text-slate-400">Resolución</div>
                <div className="text-[13px] sm:text-base font-semibold tabular-nums text-white mt-0.5">
                  30 m / px
                </div>
              </div>
              <div>
                <div className="text-slate-400">Cadencia</div>
                <div className="text-[13px] sm:text-base font-semibold tabular-nums text-white mt-0.5">
                  10–15 min
                </div>
              </div>
              <div>
                <div className="text-slate-400">Censo INE</div>
                <div className="text-[13px] sm:text-base font-semibold tabular-nums text-white mt-0.5">
                  {ineStats
                    ? `${ineStats.personsPerTotalDwelling.toFixed(2)} hab/viv`
                    : '2022'}
                </div>
              </div>
            </div>
          </div>

          {/* Mobile compact collapsible sources & methodology */}
          <details className="sm:hidden border-b border-white/10 group">
            <summary className="py-3 flex items-center justify-between text-xs font-semibold text-slate-200 cursor-pointer list-none">
              <span>Ver fuentes y metodología técnica</span>
              <ChevronDown className="w-4 h-4 text-slate-400 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <div className="pb-4 space-y-3 text-[11.5px] text-slate-300 leading-relaxed">
              <div>
                <div className="text-slate-400 font-medium mb-1">Fuentes principales</div>
                <p>NASA/USGS SRTM 30 m · DMH/DINAC Paraguay · Copernicus GloFAS v4 · GEOGLOWS v2 · Sentinel-1/2 · NASA POWER GPM · INE Censo 2022 · HDX Buildings 2026 · OpenStreetMap.</p>
              </div>
              <div>
                <div className="text-slate-400 font-medium mb-1">Metodología</div>
                <p>Índice IRI = 0.62·Cota + 0.23·Pendiente + 0.15·Crecida. Umbral crítico: &lt; +6.0 m sobre cota local. CRS EPSG:4326 / EPSG:32721.</p>
              </div>
            </div>
          </details>

          {/* Multi-Column Sources, Technical Parameters & Sections (Desktop/Tablet) */}
          <div className="hidden sm:grid sm:grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-8 py-10 border-b border-white/10 text-sm">
            <div className="space-y-3">
              <h3 className="text-xs font-medium text-slate-400 tracking-wide">
                Fuentes Satelitales e Hídricas
              </h3>
              <ul className="space-y-2.5 text-slate-200">
                <li>
                  NASA / USGS SRTM 30 m{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    USGS/SRTMGL1_003 · Relieve y pendiente
                  </span>
                </li>
                <li>
                  AWS Terrarium Elevation Tiles{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Decodificación RGB en navegador
                  </span>
                </li>
                <li>
                  DMH / DINAC Paraguay{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Hidrometría, EMAs, lluvia automática y avisos en vivo
                  </span>
                </li>
                <li>
                  Copernicus GloFAS v4{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Open-Meteo Flood API (histórico + 14 d)
                  </span>
                </li>
                <li>
                  GEOGLOWS v2 (ECMWF · TDX-Hydro){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    geoglows.ecmwf.int/api/v2 · Ensamble 51 miembros (15 d) y retorno ERA5
                  </span>
                </li>
                <li>
                  Sentinel-1 RTC · Sentinel-2 L2A · JRC 5a{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    MNDWI + QA SCL &amp; SAR VV dB (-12m vs Actual) · Planetary Computer
                  </span>
                </li>
                <li>
                  NASA POWER GPM{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Precipitación satelital diaria PRECTOTCORR (7d / 14d)
                  </span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-medium text-slate-400 tracking-wide">
                Catastro, Límites y Base Visual
              </h3>
              <ul className="space-y-2.5 text-slate-200">
                <li>
                  Portal Geoestadístico INE (Censo 2022){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    portalgeoestad.ine.gov.py · Población, viviendas y NBI
                  </span>
                </li>
                <li>
                  INE / DGEEC Paraguay{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Límites distritales geoBoundaries ADM2
                  </span>
                </li>
                <li>
                  FAO GAUL Level 2{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    FAO/GAUL/2015/level2 en Earth Engine
                  </span>
                </li>
                <li>
                  HDX · Buildings of Paraguay (2026){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    hotosm_pry_buildings (2026-12-02 · PMTiles) + .SHP / GeoJSON
                  </span>
                </li>
                <li>
                  OpenStreetMap (Overpass API) · Red Hídrica{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Ríos, arroyos, canales, puentes viales y confluencias (cruces)
                  </span>
                </li>
                <li>
                  Semillas Hidráulicas de Ríos (BFS){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    DEM Terrarium/SRTM + reglas DMH y vaguada mínima distrital
                  </span>
                </li>
                <li>
                  Esri World Imagery &amp; Sentinel-2 Cloudless 2024 (EOX){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Imagen satelital HD y mosaico óptico sin nubosidad
                  </span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-medium text-slate-400 tracking-wide">
                Parámetros y Metodología
              </h3>
              <ul className="space-y-2.5 text-slate-200">
                <li>
                  Fórmula Índice IRI (0–100){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    0.62·Cota + 0.23·Pendiente + 0.15·Crecida
                  </span>
                </li>
                <li>
                  Umbral de Riesgo Crítico{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    &lt; +6.0 m sobre cota local del río
                  </span>
                </li>
                <li>
                  Población Expuesta Estimada{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Edificios HDX (2026) × factor censal INE distrital
                  </span>
                </li>
                <li>
                  Sistemas de Referencia (CRS){' '}
                  <span className="block text-xs font-mono text-slate-400">
                    EPSG:4326 (WGS 84) · EPSG:32721 (UTM 21S)
                  </span>
                </li>
                <li>
                  Exclusión de Margen Chaqueño{' '}
                  <span className="block text-xs font-mono text-slate-400">
                    Filtro geométrico en distritos ribereños
                  </span>
                </li>
              </ul>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-medium text-slate-400 tracking-wide">
                Secciones de la Plataforma
              </h3>
              <ul className="space-y-2.5 text-slate-200">
                <li>
                  <button
                    type="button"
                    onClick={() => openWorkspaceTab('hidrologia')}
                    className="hover:text-white hover:underline underline-offset-4 transition-colors cursor-pointer text-left"
                  >
                    Hidrología en Vivo (DMH + GloFAS)
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openWorkspaceTab('mapa')}
                    className="hover:text-white hover:underline underline-offset-4 transition-colors cursor-pointer text-left"
                  >
                    Mapa Satelital y Perfil Topográfico
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openWorkspaceTab('gee')}
                    className="hover:text-white hover:underline underline-offset-4 transition-colors cursor-pointer text-left"
                  >
                    Generador de Código Earth Engine
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openWorkspaceTab('lluvia-cauces')}
                    className="hover:text-white hover:underline underline-offset-4 transition-colors cursor-pointer text-left"
                  >
                    Cruces, Cauces y Lluvia DMH
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => openWorkspaceTab('viviendas')}
                    className="hover:text-white hover:underline underline-offset-4 transition-colors cursor-pointer text-left"
                  >
                    Viviendas Expuestas y Pisos Altitudinales
                  </button>
                </li>
              </ul>
            </div>
          </div>

          {/* Bottom Copyright & Legal Disclaimer */}
          <div className="pt-4 sm:pt-6 pb-1 sm:pb-4 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-[11px] sm:text-xs text-slate-400">
            <div className="space-y-0.5">
              <span>
                © 2026 Agencia Espacial del Paraguay (AEP) · GEO Lab
              </span>
              <p className="text-[10.5px] sm:text-[11px] text-amber-300/90">
                Herramienta técnica de monitoreo y referencia hidroespacial. No constituye alerta oficial (DMH / SEN).
              </p>
            </div>
            <div className="hidden sm:flex flex-wrap items-center gap-x-5 gap-y-1">
              <span>Asunción, Paraguay</span>
              <span>Base cartográfica oficial &amp; satélite abierto</span>
            </div>
          </div>

          {/* Large Footer Wordmark (Desktop/Tablet only) */}
          <div
            aria-hidden="true"
            className="hidden sm:block select-none pointer-events-none pt-3 text-center font-extrabold tracking-tight text-white/[0.045] leading-[0.88] text-[clamp(2.5rem,9vw,7rem)] whitespace-nowrap overflow-hidden"
          >
            monitor hídrico
          </div>
            </>
          )}
        </div>
      </footer>

      {/* iOS-style Fixed Bottom Tab Bar for Mobile Ergonomics */}
      <nav
        aria-label="Navegación principal móvil"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-[1100] apple-glass border-t border-black/[0.08] dark:border-white/[0.1] pb-safe"
      >
        {viewMode === 'simplified' ? (
          <div className="grid grid-cols-5 h-[56px] items-center">
            {(
              [
                {id: 'resumen' as const, label: 'Resumen', icon: LayoutGrid},
                {id: 'mapa' as const, label: 'Mapa', icon: MapIcon},
                {id: 'hidrologia' as const, label: 'Río', icon: Activity},
                {id: 'refugios' as const, label: 'Refugios', icon: Building2},
                {id: 'boletin' as const, label: 'Boletín', icon: Megaphone},
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = simpleTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openSimpleTab(item.id)}
                  className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] active:scale-95 transition-all cursor-pointer ${
                    active
                      ? 'text-[#33658A] dark:text-[#55DDE0]'
                      : 'text-[#6e6e73] dark:text-[#8e8e93]'
                  }`}
                >
                  <Icon
                    className="w-[20px] h-[20px]"
                    strokeWidth={active ? 2.25 : 1.75}
                    aria-hidden="true"
                  />
                  <span className={`text-[10px] tracking-tight leading-none ${active ? 'font-semibold' : 'font-medium'}`}>
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
        <div className="grid grid-cols-5 h-[56px] items-center">
          {(
            [
              {id: 'mapa' as const, label: 'Mapa', icon: MapIcon},
              {id: 'hidrologia' as const, label: 'Hidrología', icon: Activity},
              {id: 'lluvia-cauces' as const, label: 'Cruces', icon: CloudRain},
              {id: 'refugios' as const, label: 'Refugios', icon: Building2},
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => openWorkspaceTab(item.id)}
                className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] active:scale-95 transition-all cursor-pointer ${
                  active
                    ? 'text-[#33658A] dark:text-[#55DDE0]'
                    : 'text-[#6e6e73] dark:text-[#8e8e93]'
                }`}
              >
                <Icon
                  className="w-[20px] h-[20px]"
                  strokeWidth={active ? 2.25 : 1.75}
                  aria-hidden="true"
                />
                <span className={`text-[10px] tracking-tight leading-none ${active ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] active:scale-95 transition-all cursor-pointer ${
              mobileNavOpen || activeTab === 'viviendas' || activeTab === 'gee'
                ? 'text-[#33658A] dark:text-[#55DDE0]'
                : 'text-[#6e6e73] dark:text-[#8e8e93]'
            }`}
          >
            <SlidersHorizontal
              className="w-[20px] h-[20px]"
              strokeWidth={mobileNavOpen || activeTab === 'viviendas' || activeTab === 'gee' ? 2.25 : 1.75}
              aria-hidden="true"
            />
            <span className={`text-[10px] tracking-tight leading-none ${mobileNavOpen || activeTab === 'viviendas' || activeTab === 'gee' ? 'font-semibold' : 'font-medium'}`}>
              Más
            </span>
          </button>
        </div>
        )}
      </nav>
      <OfflineIndicator />
    </div>
  );
}
