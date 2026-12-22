import React, {useState} from 'react';
import {createPortal} from 'react-dom';
import {Download, MoreVertical, Share, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  className = '',
}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const isInIframe =
    typeof window !== 'undefined' && window.self !== window.top;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => {
          void install();
        }}
        aria-label="Instalar aplicación"
        className={`inline-flex items-center justify-center gap-1.5 rounded-full bg-[#1B4D75] hover:bg-[#163e5e] text-white font-semibold transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 ${
          compact
            ? 'h-8 px-2.5 text-[11.5px]'
            : 'h-9 px-3.5 text-[12.5px] w-full'
        } ${className}`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : ''}>Instalar app</span>
      </button>
    );
  }

  const guideModal =
    showGuide && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[1400] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-label={
              isIOS
                ? 'Cómo instalar la aplicación en iPhone o iPad'
                : 'Cómo instalar la aplicación en Chrome'
            }
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#171922] border border-black/[0.08] dark:border-white/[0.1] p-5 shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-[16px] font-bold text-[#1d1d1f] dark:text-white leading-snug">
                  {isIOS
                    ? 'Instalar en iPhone o iPad'
                    : 'Instalar en Chrome'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Cerrar"
                  className="p-1 rounded-full text-[#6e6e73] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              {isIOS ? (
                <ol className="space-y-2.5 text-[13px] text-[#3a3a3c] dark:text-[#d4d4d8] leading-relaxed">
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      1
                    </span>
                    <span>
                      Tocá el botón{' '}
                      <strong className="inline-flex items-center gap-0.5">
                        Compartir{' '}
                        <Share className="w-3.5 h-3.5 inline" aria-hidden="true" />
                      </strong>{' '}
                      en la barra de Safari.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      2
                    </span>
                    <span>
                      Deslizá hacia abajo y elegí <strong>Agregar a inicio</strong>.
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                      3
                    </span>
                    <span>
                      Así vas a poder abrir mapas, barrios y refugios incluso con poca señal.
                    </span>
                  </li>
                </ol>
              ) : (
                <div className="space-y-3 text-[13px] text-[#3a3a3c] dark:text-[#d4d4d8] leading-relaxed">
                  {isInIframe && (
                    <div className="rounded-xl border border-amber-500/25 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2 text-[12px] text-amber-900 dark:text-amber-200">
                      Estás en una vista previa integrada. Abrí la app en una pestaña independiente de Chrome para que aparezca la opción de instalar.
                    </div>
                  )}
                  <ol className="space-y-2.5">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span>
                        En Chrome (PC), tocá el ícono <strong>Instalar</strong> en la derecha de la barra de direcciones, o abrí el menú{' '}
                        <MoreVertical className="w-3.5 h-3.5 inline align-text-bottom" aria-hidden="true" />.
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Elegí <strong>Transmitir, guardar y compartir → Instalar página como app</strong> (en Android: <strong>Instalar app</strong> o <strong>Agregar a la pantalla principal</strong>).
                      </span>
                    </li>
                  </ol>
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="w-full h-10 rounded-xl bg-[#1B4D75] hover:bg-[#163e5e] text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        aria-label={isIOS ? 'Instalar en iPhone o iPad' : 'Cómo instalar en Chrome'}
        className={`inline-flex items-center justify-center gap-1.5 rounded-full border border-black/[0.12] dark:border-white/[0.16] bg-white/80 dark:bg-white/[0.06] text-[#1d1d1f] dark:text-[#f5f5f7] hover:bg-black/[0.04] dark:hover:bg-white/[0.1] font-semibold transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 ${
          compact
            ? 'h-8 px-2.5 text-[11.5px]'
            : 'h-9 px-3.5 text-[12.5px] w-full'
        } ${className}`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span className={compact ? 'hidden sm:inline' : ''}>Instalar app</span>
      </button>
      {guideModal}
    </>
  );
};
