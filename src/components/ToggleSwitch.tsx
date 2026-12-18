import React from 'react';

export type ToggleAccent = 'sky' | 'orange' | 'fuchsia' | 'emerald' | 'amber';

const ACCENT_TRACK: Record<ToggleAccent, string> = {
  sky: 'bg-sky-600 dark:bg-sky-500',
  orange: 'bg-orange-500 dark:bg-orange-500',
  fuchsia: 'bg-fuchsia-600 dark:bg-fuchsia-500',
  emerald: 'bg-emerald-600 dark:bg-emerald-500',
  amber: 'bg-amber-500 dark:bg-amber-500',
};

const ACCENT_RING: Record<ToggleAccent, string> = {
  sky: 'focus-visible:ring-sky-500/60',
  orange: 'focus-visible:ring-orange-500/60',
  fuchsia: 'focus-visible:ring-fuchsia-500/60',
  emerald: 'focus-visible:ring-emerald-500/60',
  amber: 'focus-visible:ring-amber-500/60',
};

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  accent?: ToggleAccent;
  ariaLabel?: string;
  size?: 'sm' | 'md';
}

export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  accent = 'sky',
  ariaLabel,
  size = 'sm',
}) => {
  const trackSize = size === 'sm' ? 'h-4 w-7' : 'h-5 w-9';
  const thumbSize = size === 'sm' ? 'h-3 w-3' : 'h-4 w-4';
  const thumbTranslate =
    size === 'sm'
      ? checked
        ? 'translate-x-3.5'
        : 'translate-x-0.5'
      : checked
        ? 'translate-x-4.5'
        : 'translate-x-0.5';

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
      className={`relative inline-flex ${trackSize} shrink-0 items-center rounded-full transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900 ${
        ACCENT_RING[accent]
      } ${
        checked ? ACCENT_TRACK[accent] : 'bg-slate-300 dark:bg-slate-700'
      } ${disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block ${thumbSize} transform rounded-full bg-white shadow-xs ring-1 ring-slate-950/5 transition-transform duration-150 ease-out ${thumbTranslate}`}
      />
    </button>
  );
};
