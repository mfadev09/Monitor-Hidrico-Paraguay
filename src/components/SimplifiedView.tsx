import React, {useMemo} from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Droplets,
  ExternalLink,
  MapPin,
  Megaphone,
  Minus,
  Phone,
  RouteOff,
  ShieldCheck,
  Waves,
} from 'lucide-react';
import type {ParaguayDistrict} from '../data/paraguayDistricts';
import type {EvaluatedShelter} from '../utils/shelterExcelParser';
import type {IneDistrictCensusStats} from '../utils/ineCensusClient';
import type {LiveHydroSummary} from './HydrologyLivePanel';
import type {LiveMapSummary} from './AsuncionTopoCanvas';
import {CustomSelect} from './CustomSelect';

export type SimpleTabTarget =
  | 'mapa'
  | 'hidrologia'
  | 'lluvia-cauces'
  | 'refugios'
  | 'aislamiento'
  | 'boletin';

interface SimplifiedViewProps {
  district: ParaguayDistrict;
  districts: ParaguayDistrict[];
  onSelectDistrict: (districtId: string) => void;
  liveHydro: LiveHydroSummary;
  liveMap?: LiveMapSummary;
  ineStats: IneDistrictCensusStats | null;
  shelters: EvaluatedShelter[];
  onOpenSimpleTab: (tab: SimpleTabTarget) => void;
}

type CitizenStatusLevel = 'normal' | 'watch' | 'alert' | 'loading';

function getCitizenStatus(hydro: LiveHydroSummary): {
  level: CitizenStatusLevel;
  title: string;
  subtitle: string;
  badgeText: string;
} {
  const alert = hydro.dmhAlertStatus;
  const variation = hydro.dmhVariationCm ?? 0;

  if (!hydro.dmhStation && hydro.dmhLevelM == null) {
    return {
      level: 'loading',
      title: 'Consultando estado del río...',
      subtitle:
        'Estamos trayendo las lecturas más recientes para darte un resumen claro de la situación.',
      badgeText: 'Actualizando',
    };
  }

  if (alert === 'Crítico') {
    return {
      level: 'alert',
      title: 'Atención: nivel alto del río',
      subtitle:
        'El río alcanzó una altura crítica en esta referencia. Si estás en zona ribereña o baja, seguí las indicaciones oficiales y ubicá tu refugio seguro.',
      badgeText: 'Nivel crítico',
    };
  }

  if (alert === 'Alerta' || variation >= 15) {
    return {
      level: 'watch',
      title:
        alert === 'Alerta'
          ? 'En vigilancia: el río está subiendo'
          : 'Atención: subida rápida del río',
      subtitle:
        'Conviene estar atento a los próximos avisos de lluvia y revisar los refugios habilitados cerca de tu barrio.',
      badgeText: 'En vigilancia',
    };
  }

  if (alert === 'Bajo') {
    return {
      level: 'normal',
      title: 'Situación tranquila (río bajo)',
      subtitle:
        'El nivel del río está por debajo de lo habitual y no muestra riesgo de crecida inmediata en zonas altas.',
      badgeText: 'Río bajo',
    };
  }

  return {
    level: 'normal',
    title: 'Situación normal y estable',
    subtitle:
      'El río se mantiene dentro de valores habituales. Podés consultar el mapa, lluvias o refugios en cualquier momento.',
    badgeText: 'Normal',
  };
}

export const SimplifiedView: React.FC<SimplifiedViewProps> = ({
  district,
  districts,
  onSelectDistrict,
  liveHydro,
  liveMap,
  ineStats,
  shelters,
  onOpenSimpleTab,
}) => {
  const status = useMemo(() => getCitizenStatus(liveHydro), [liveHydro]);

  const sortedDistricts = useMemo(
    () => [...districts].sort((a, b) => a.name.localeCompare(b.name, 'es')),
    [districts]
  );

  const shelterCounts = useMemo(() => {
    let safe = 0;
    let risky = 0;
    let critical = 0;
    for (const s of shelters) {
      if (s.zoneStatus === 'segura') safe++;
      else if (s.zoneStatus === 'riesgosa') risky++;
      else if (s.zoneStatus === 'critica') critical++;
    }
    return {safe, risky, critical, total: shelters.length};
  }, [shelters]);

  const nearbySafeShelters = useMemo(() => {
    const safeList = shelters.filter((s) => s.zoneStatus === 'segura');
    return safeList
      .sort((a, b) => {
        const aSame = a.nearestDistrictId === district.id ? 0 : 1;
        const bSame = b.nearestDistrictId === district.id ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return a.distanceToDistrictKm - b.distanceToDistrictKm;
      })
      .slice(0, 4);
  }, [shelters, district.id]);

  const statusTone =
    status.level === 'alert'
      ? {
          card: 'bg-red-50/90 dark:bg-red-950/35 border-red-200/80 dark:border-red-900/60',
          badge: 'bg-red-600 text-white',
          Icon: AlertTriangle,
        }
      : status.level === 'watch'
        ? {
            card: 'bg-amber-50/90 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-900/55',
            badge: 'bg-amber-600 text-white',
            Icon: AlertTriangle,
          }
        : {
            card: 'bg-emerald-50/75 dark:bg-emerald-950/25 border-emerald-200/75 dark:border-emerald-900/50',
            badge: 'bg-emerald-600 text-white',
            Icon: CheckCircle2,
          };

  const StatusIcon = statusTone.Icon;
  const variationCm = liveHydro.dmhVariationCm;
  const floodedKm2 = liveMap?.floodedDistrictKm2 ?? null;
  const popAtRisk = liveMap?.estimatedPopAtRiskTotal ?? 0;

  return (
    <div className="max-w-5xl mx-auto space-y-3.5 sm:space-y-4 ui-fade-in">
      {/* Compact plain-language status hero */}
      <section
        className={`rounded-[20px] border p-4 sm:p-5 transition-colors ${statusTone.card}`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
          <div className="space-y-2 min-w-0 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${statusTone.badge}`}
              >
                <StatusIcon className="w-3.5 h-3.5" aria-hidden="true" />
                {status.badgeText}
              </span>
              {liveHydro.dmhDate && (
                <span className="text-[11px] text-[#515154] dark:text-[#b4b4bc]">
                  Actualizado: {liveHydro.dmhDate}
                </span>
              )}
            </div>

            <h1 className="text-[19px] sm:text-[24px] font-bold tracking-[-0.025em] text-[#1d1d1f] dark:text-[#f5f5f7] leading-tight text-balance">
              {status.title}
            </h1>

            <p className="text-[13px] sm:text-[14px] leading-relaxed text-[#3a3a3c] dark:text-[#d4d4d8]">
              {status.subtitle}
            </p>
          </div>

          {/* Compact city selector */}
          <div className="w-full sm:w-[215px] shrink-0">
            <label
              htmlFor="simple-district-select"
              className="block text-[11px] font-semibold text-[#515154] dark:text-[#a1a1aa] mb-1"
            >
              Tu ciudad o distrito
            </label>
            <CustomSelect
              id="simple-district-select"
              ariaLabel="Tu ciudad o distrito"
              value={district.id}
              align="right"
              onChange={(val) => onSelectDistrict(val)}
              leadingIcon={
                <MapPin
                  className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]"
                  aria-hidden="true"
                />
              }
              options={sortedDistricts.map((d) => ({
                value: d.id,
                label: d.name,
                sublabel: d.department,
              }))}
              searchPlaceholder="Buscar ciudad..."
              className="w-full px-3 py-2 rounded-xl bg-white/95 dark:bg-[#171922] border border-black/[0.1] dark:border-white/[0.14] text-[13px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] shadow-xs"
            />
            <div className="text-[10.5px] text-[#6e6e73] dark:text-[#a1a1aa] mt-1 truncate">
              {district.department} ·{' '}
              {ineStats
                ? `${ineStats.populationTotal.toLocaleString('es-PY')} hab.`
                : `Sistema ${district.riverSystem}`}
            </div>
          </div>
        </div>
      </section>

      {/* 3 balanced, compact citizen summary widgets */}
      <section
        aria-label="Resumen rápido"
        className="grid grid-cols-1 sm:grid-cols-3 gap-3"
      >
        {/* Card 1: River */}
        <article className="apple-surface rounded-[18px] p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              ¿Cómo está el río?
            </span>
            <span className="w-8 h-8 rounded-xl bg-[#33658A]/10 dark:bg-[#33658A]/18 flex items-center justify-center shrink-0">
              <Waves
                className="w-4 h-4 text-[#33658A] dark:text-[#55DDE0]"
                aria-hidden="true"
              />
            </span>
          </div>

          <div>
            <div className="text-[24px] sm:text-[28px] font-bold tracking-[-0.025em] tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7] leading-none">
              {liveHydro.dmhLevelM != null
                ? `${liveHydro.dmhLevelM.toFixed(2)} m`
                : 'Consultando...'}
            </div>
            <div className="mt-1.5 inline-flex items-center gap-1 text-[12px] font-medium">
              {variationCm == null ? (
                <span className="text-[#6e6e73] dark:text-[#a1a1aa]">
                  Esperando variación del día
                </span>
              ) : variationCm > 0 ? (
                <span className="inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  Subió {variationCm} cm hoy
                </span>
              ) : variationCm < 0 ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                  <ArrowDownRight className="w-3.5 h-3.5" aria-hidden="true" />
                  Bajó {Math.abs(variationCm)} cm hoy
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-[#515154] dark:text-[#d4d4d8]">
                  <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                  Sin cambios hoy
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenSimpleTab('hidrologia')}
            className="text-left inline-flex items-center gap-1 text-[12px] font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline underline-offset-4 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] cursor-pointer"
          >
            <span>Ver evolución del río</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </article>

        {/* Card 2: Water in area */}
        <article className="apple-surface rounded-[18px] p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Agua en tu ciudad
            </span>
            <span className="w-8 h-8 rounded-xl bg-cyan-500/12 dark:bg-cyan-400/18 flex items-center justify-center shrink-0">
              <Droplets
                className="w-4 h-4 text-cyan-700 dark:text-cyan-400"
                aria-hidden="true"
              />
            </span>
          </div>

          <div>
            <div className="text-[24px] sm:text-[28px] font-bold tracking-[-0.025em] tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7] leading-none">
              {floodedKm2 != null ? `${floodedKm2.toFixed(1)} km²` : '—'}
            </div>
            <div className="mt-1.5 text-[12px] font-medium text-[#515154] dark:text-[#d4d4d8]">
              {popAtRisk > 0
                ? `~${popAtRisk.toLocaleString('es-PY')} hab. en zonas bajas`
                : 'Superficie baja con posible agua'}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenSimpleTab('mapa')}
            className="text-left inline-flex items-center gap-1 text-[12px] font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline underline-offset-4 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] cursor-pointer"
          >
            <span>Ver mapa de {district.name}</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </article>

        {/* Card 3: Shelters */}
        <article className="apple-surface rounded-[18px] p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-[#515154] dark:text-[#a1a1aa]">
              Refugios seguros
            </span>
            <span className="w-8 h-8 rounded-xl bg-emerald-500/12 dark:bg-emerald-400/18 flex items-center justify-center shrink-0">
              <ShieldCheck
                className="w-4 h-4 text-emerald-700 dark:text-emerald-400"
                aria-hidden="true"
              />
            </span>
          </div>

          <div>
            <div className="text-[24px] sm:text-[28px] font-bold tracking-[-0.025em] tabular-nums text-[#1d1d1f] dark:text-[#f5f5f7] leading-none">
              {shelterCounts.safe}
              <span className="text-[12.5px] font-medium text-[#6e6e73] dark:text-[#a1a1aa] ml-1.5">
                en zona segura
              </span>
            </div>
            <div className="mt-1.5 text-[12px] text-[#515154] dark:text-[#d4d4d8]">
              {shelterCounts.total > 0
                ? `${shelterCounts.total} en total${shelterCounts.critical > 0 ? ` · ${shelterCounts.critical} zona crítica` : ''}`
                : 'Sin refugios cargados aún'}
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenSimpleTab('refugios')}
            className="text-left inline-flex items-center gap-1 text-[12px] font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline underline-offset-4 pt-2 border-t border-black/[0.06] dark:border-white/[0.08] cursor-pointer"
          >
            <span>Abrir mapa de refugios</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </article>
      </section>

      {/* Community tools: Corte Invisible & Boletín WhatsApp / Radio */}
      <section
        aria-label="Herramientas comunitarias"
        className="grid grid-cols-1 sm:grid-cols-2 gap-3"
      >
        <button
          type="button"
          onClick={() => onOpenSimpleTab('aislamiento')}
          className="text-left apple-surface rounded-[18px] p-4 flex items-start gap-3 hover:border-amber-500/40 transition-colors cursor-pointer group"
        >
          <span className="w-10 h-10 rounded-xl bg-amber-500/12 dark:bg-amber-400/18 flex items-center justify-center shrink-0">
            <RouteOff
              className="w-5 h-5 text-amber-700 dark:text-amber-400"
              aria-hidden="true"
            />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                Corte Invisible
              </h2>
              <ArrowRight
                className="w-4 h-4 text-[#6e6e73] group-hover:text-amber-700 dark:group-hover:text-amber-400 transition-colors shrink-0"
                aria-hidden="true"
              />
            </div>
            <p className="text-[12px] leading-relaxed text-[#515154] dark:text-[#b4b4bc]">
              Detecta zonas altas que siguen secas pero podrían quedar aisladas por agua en sus accesos.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenSimpleTab('boletin')}
          className="text-left apple-surface rounded-[18px] p-4 flex items-start gap-3 hover:border-[#33658A]/45 transition-colors cursor-pointer group"
        >
          <span className="w-10 h-10 rounded-xl bg-[#33658A]/12 dark:bg-[#55DDE0]/18 flex items-center justify-center shrink-0">
            <Megaphone
              className="w-5 h-5 text-[#33658A] dark:text-[#55DDE0]"
              aria-hidden="true"
            />
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
                Boletín WhatsApp y Radio
              </h2>
              <ArrowRight
                className="w-4 h-4 text-[#6e6e73] group-hover:text-[#33658A] dark:group-hover:text-[#55DDE0] transition-colors shrink-0"
                aria-hidden="true"
              />
            </div>
            <p className="text-[12px] leading-relaxed text-[#515154] dark:text-[#b4b4bc]">
              Armá al instante una tarjeta PNG, mensaje para grupos vecinales y guion de radio en castellano.
            </p>
          </div>
        </button>
      </section>

      {/* Safe Shelters nearby */}
      <section className="apple-surface rounded-[18px] p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] sm:text-[16px] font-semibold tracking-[-0.015em] text-[#1d1d1f] dark:text-[#f5f5f7]">
              Refugios en zona alta cercanos
            </h2>
            <p className="text-[12px] text-[#6e6e73] dark:text-[#a1a1aa] mt-0.5">
              Lugares registrados en terrenos más seguros frente a crecidas.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onOpenSimpleTab('refugios')}
            className="inline-flex items-center gap-1 h-7.5 px-3 rounded-full bg-black/[0.05] dark:bg-white/[0.08] hover:bg-black/[0.09] dark:hover:bg-white/[0.14] text-[11.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] transition-all cursor-pointer"
          >
            Ver todos
          </button>
        </div>

        {nearbySafeShelters.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {nearbySafeShelters.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-black/[0.06] dark:border-white/[0.08] bg-black/[0.02] dark:bg-white/[0.035] p-3 flex flex-col justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] leading-snug">
                      {s.name}
                    </h3>
                    <span className="shrink-0 inline-flex items-center gap-1 text-[10.5px] font-semibold text-emerald-700 dark:text-emerald-400">
                      <ShieldCheck className="w-3 h-3" aria-hidden="true" />
                      Segura
                    </span>
                  </div>
                  <p className="text-[11.5px] text-[#6e6e73] dark:text-[#a1a1aa] mt-0.5 truncate">
                    {s.neighborhood || s.districtName || s.nearestDistrictName}
                    {s.distanceToDistrictKm > 0
                      ? ` · a ${s.distanceToDistrictKm.toFixed(1)} km`
                      : ''}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-black/[0.05] dark:border-white/[0.07] text-[11.5px]">
                  <span className="text-[#515154] dark:text-[#d4d4d8]">
                    {s.capacityFamilies
                      ? `Cap. ${s.capacityFamilies.toLocaleString('es-PY')} fam.`
                      : s.capacityPeople
                        ? `Cap. ${s.capacityPeople.toLocaleString('es-PY')} pers.`
                        : s.type || 'Refugio habilitado'}
                  </span>
                  {s.googleMapsUrl ? (
                    <a
                      href={s.googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-[#33658A] dark:text-[#55DDE0] hover:underline whitespace-nowrap"
                    >
                      <span>Cómo llegar</span>
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-black/[0.12] dark:border-white/[0.14] px-4 py-5 text-center text-[12.5px] text-[#6e6e73] dark:text-[#a1a1aa] space-y-2">
            <p>No hay refugios sincronizados todavía para mostrar aquí.</p>
            <button
              type="button"
              onClick={() => onOpenSimpleTab('refugios')}
              className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-[#33658A] hover:bg-[#2F4858] text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
              Ver refugios
            </button>
          </div>
        )}
      </section>

      {/* Practical plain-language advice */}
      <section className="apple-surface rounded-[18px] p-4 sm:p-5 space-y-3">
        <h2 className="text-[15px] sm:text-[16px] font-semibold tracking-[-0.015em] text-[#1d1d1f] dark:text-[#f5f5f7]">
          ¿Qué conviene hacer?
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          <div className="rounded-xl bg-black/[0.025] dark:bg-white/[0.04] p-3.5 space-y-1">
            <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              1. Seguí lluvias y crecidas
            </div>
            <p className="text-[12px] leading-relaxed text-[#515154] dark:text-[#b4b4bc]">
              Revisá si el río sube varios días seguidos o si se anuncian tormentas antes de cruzar zonas bajas.
            </p>
          </div>

          <div className="rounded-xl bg-black/[0.025] dark:bg-white/[0.04] p-3.5 space-y-1">
            <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7]">
              2. Si vivís cerca del agua
            </div>
            <p className="text-[12px] leading-relaxed text-[#515154] dark:text-[#b4b4bc]">
              Protegé documentos y medicamentos en un lugar alto e identificá el refugio seguro más cercano.
            </p>
          </div>

          <div className="rounded-xl bg-black/[0.025] dark:bg-white/[0.04] p-3.5 space-y-1">
            <div className="text-[12.5px] font-semibold text-[#1d1d1f] dark:text-[#f5f5f7] inline-flex items-center gap-1.5">
              <Phone
                className="w-3.5 h-3.5 text-[#33658A] dark:text-[#55DDE0]"
                aria-hidden="true"
              />
              3. Emergencias
            </div>
            <p className="text-[12px] leading-relaxed text-[#515154] dark:text-[#b4b4bc]">
              <strong className="text-[#1d1d1f] dark:text-white font-mono">911</strong> Policía ·{' '}
              <strong className="text-[#1d1d1f] dark:text-white font-mono">132</strong> Bomberos ·{' '}
              <strong className="text-[#1d1d1f] dark:text-white font-mono">141</strong> SEME.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
};
