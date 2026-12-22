import React, {useEffect, useState} from 'react';
import {Wifi, WifiOff} from 'lucide-react';

export const OfflineIndicator: React.FC = () => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [justReconnected, setJustReconnected] = useState(false);

  useEffect(() => {
    let timer: number | undefined;
    const handleOnline = () => {
      setIsOnline(true);
      setJustReconnected(true);
      timer = window.setTimeout(() => setJustReconnected(false), 3200);
    };
    const handleOffline = () => {
      setIsOnline(false);
      setJustReconnected(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  if (isOnline && !justReconnected) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed left-3 right-3 sm:left-auto sm:right-4 bottom-[72px] lg:bottom-4 z-[1200] flex items-center justify-center sm:justify-start gap-2 rounded-2xl px-3.5 py-2 text-[12px] font-semibold text-white shadow-lg transition-all ${
        isOnline
          ? 'bg-emerald-600'
          : 'bg-amber-600'
      }`}
    >
      {isOnline ? (
        <>
          <Wifi className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Conexión recuperada</span>
        </>
      ) : (
        <>
          <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>Sin conexión — usando datos guardados</span>
        </>
      )}
    </div>
  );
};
