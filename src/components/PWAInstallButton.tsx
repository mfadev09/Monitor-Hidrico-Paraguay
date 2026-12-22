import React, {useState} from 'react';
import {Download, Share, X} from 'lucide-react';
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
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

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

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label="Instalar en iPhone o iPad"
          className={`inline-flex items-center justify-center gap-1.5 rounded-full border border-black/[0.12] dark:border-white/[0.16] bg-white/80 dark:bg-white/[0.06] text-[#1d1d1f] dark:text-[#f5f5f7] font-semibold transition-all active:scale-[0.97] cursor-pointer whitespace-nowrap shrink-0 ${
            compact
              ? 'h-8 px-2.5 text-[11.5px]'
              : 'h-9 px-3.5 text-[12.5px] w-full'
          } ${className}`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span className={compact ? 'hidden sm:inline' : ''}>Instalar app</span>
        </button>

        {showIOSGuide && (
          <div
            className="fixed inset-0 z-[1300] flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Cómo instalar la aplicación en iPhone o iPad"
          >
            <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#171922] border border-black/[0.08] dark:border-white/[0.1] p-5 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-[16px] font-bold text-[#1d1d1f] dark:text-white leading-snug">
                  Instalar en iPhone o iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Cerrar"
                  className="p-1 rounded-full text-[#6e6e73] hover:bg-black/[0.06] dark:hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <ol className="space-y-2.5 text-[13px] text-[#3a3a3c] dark:text-[#d4d4d8] leading-relaxed">
                <li className="flex items-start gap-2">
                  <span className="w-5 h-5 rounded-full bg-[#33658A]/12 text-[#33658A] dark:text-[#55DDE0] text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                    1
                  </span>
                  <span>
                    Tocá el botón <strong className="inline-flex items-center gap-0.5">Compartir <Share className="w-3.5 h-3.5 inline" aria-hidden="true" /></strong> en la barra de Safari.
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
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full h-10 rounded-xl bg-[#1B4D75] hover:bg-[#163e5e] text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                Entendido
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
