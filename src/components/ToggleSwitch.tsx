import React from 'react';

export type ToggleAccent = 'sky' | 'orange' | 'fuchsia' | 'emerald' | 'amber';

const ACCENT_TRACK: Record<ToggleAccent, string> = {
  sky: 'bg-[#0071e3] dark:bg-[#0a84ff]',
  orange: 'bg-[#ff9500] dark:bg-[#ff9f0a]',
  fuchsia: 'bg-[#af52de] dark:bg-[#bf5af2]',
  emerald: 'bg-[#34c759] dark:bg-[#30d158]',
  amber: 'bg-[#f59e0b] dark:bg-[#ffd60a]',
};

const ACCENT_RING: Record<ToggleAccent, string> = {
  sky: 'focus-visible:ring-[#0071e3]/45',
  orange: 'focus-visible:ring-[#ff9500]/45',
  fuchsia: 'focus-visible:ring-[#af52de]/45',
  emerald: 'focus-visible:ring-[#34c759]/45',
  amber: 'focus-visible:ring-[#f59e0b]/45',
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
  const trackSize = size === 'sm' ? 'h-[20px] w-[34px]' : 'h-[24px] w-[42px]';
  const thumbSize = size === 'sm' ? 'h-[16px] w-[16px]' : 'h-[20px] w-[20px]';
  const thumbTranslate =
    size === 'sm'
      ? checked
        ? 'translate-x-[16px]'
        : 'translate-x-[2px]'
      : checked
        ? 'translate-x-[20px]'
        : 'translate-x-[2px]';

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
      className={`relative inline-flex ${trackSize} shrink-0 items-center rounded-full shadow-[inset_0_1px_2px_rgba(0,0,0,0.08)] transition-colors duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#13151c] ${
        ACCENT_RING[accent]
      } ${
        checked ? ACCENT_TRACK[accent] : 'bg-[#787880]/25 dark:bg-[#787880]/40'
      } ${disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer active:opacity-90'}`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block ${thumbSize} transform rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.2),0_2px_6px_rgba(0,0,0,0.08)] ring-[0.5px] ring-black/5 transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] ${thumbTranslate}`}
      />
    </button>
  );
};
