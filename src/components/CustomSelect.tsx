import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Check, ChevronsUpDown, Search} from 'lucide-react';

export interface CustomSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface CustomSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  disabled?: boolean;
  ariaLabel?: string;
  placeholder?: string;
  leadingIcon?: React.ReactNode;
  className?: string;
  menuClassName?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  align?: 'left' | 'right';
}

interface MenuCoords {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
  openUp: boolean;
}

export const CustomSelect: React.FC<CustomSelectProps> = ({
  id,
  value,
  onChange,
  options,
  disabled = false,
  ariaLabel,
  placeholder = 'Seleccionar...',
  leadingIcon,
  className = '',
  menuClassName = '',
  searchable,
  searchPlaceholder = 'Buscar...',
  align = 'left',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const generatedId = useId();
  const listboxId = `${id ?? generatedId}-listbox`;

  const showSearch = searchable ?? options.length >= 10;

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const filteredOptions = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(trimmed) ||
        (opt.sublabel ? opt.sublabel.toLowerCase().includes(trimmed) : false)
    );
  }, [options, query]);

  const computeCoords = () => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 6;
    const pad = 10;
    const spaceBelow = vh - rect.bottom - pad - gap;
    const spaceAbove = rect.top - pad - gap;
    const desiredHeight = Math.min(
      320,
      options.length * 36 + (showSearch ? 52 : 16)
    );
    const openUp = spaceBelow < Math.min(200, desiredHeight) && spaceAbove > spaceBelow;
    const available = Math.max(120, openUp ? spaceAbove : spaceBelow);
    const width = Math.min(
      Math.max(rect.width, 196),
      vw - pad * 2
    );
    let left = align === 'right' ? rect.right - width : rect.left;
    if (left + width > vw - pad) left = vw - pad - width;
    if (left < pad) left = pad;

    setCoords({
      top: openUp ? undefined : rect.bottom + gap,
      bottom: openUp ? vh - rect.top + gap : undefined,
      left,
      width,
      maxHeight: Math.min(320, available),
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    computeCoords();
    const selectedIdx = filteredOptions.findIndex((opt) => opt.value === value);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);

    const onResize = () => computeCoords();
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      computeCoords();
    };
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (
        !target ||
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('touchstart', onPointerDown, {passive: true});
    window.addEventListener('keydown', onKeyDown);

    const focusTimer = window.setTimeout(() => {
      if (showSearch) {
        searchInputRef.current?.focus({preventScroll: true});
      }
      const el = optionRefs.current[selectedIdx >= 0 ? selectedIdx : 0];
      el?.scrollIntoView({block: 'nearest'});
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('touchstart', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    setActiveIndex((prev) => {
      if (filteredOptions.length === 0) return 0;
      return Math.min(prev, filteredOptions.length - 1);
    });
  }, [filteredOptions.length, open]);

  const selectValue = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyNavigation = (e: React.KeyboardEvent) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!disabled) setOpen(true);
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (filteredOptions.length === 0) return;
      const next = (activeIndex + 1) % filteredOptions.length;
      setActiveIndex(next);
      optionRefs.current[next]?.scrollIntoView({block: 'nearest'});
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (filteredOptions.length === 0) return;
      const next = (activeIndex - 1 + filteredOptions.length) % filteredOptions.length;
      setActiveIndex(next);
      optionRefs.current[next]?.scrollIntoView({block: 'nearest'});
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0);
      optionRefs.current[0]?.scrollIntoView({block: 'nearest'});
    } else if (e.key === 'End') {
      e.preventDefault();
      const last = Math.max(0, filteredOptions.length - 1);
      setActiveIndex(last);
      optionRefs.current[last]?.scrollIntoView({block: 'nearest'});
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[activeIndex];
      if (target) selectValue(target.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => {
          if (!disabled) setOpen((prev) => !prev);
        }}
        onKeyDown={handleKeyNavigation}
        className={`group inline-flex items-center justify-between gap-2 text-left cursor-pointer transition-all disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-[#33658A]/50 dark:focus-visible:ring-[#55DDE0]/50 ${
          open ? 'ring-2 ring-[#33658A]/35 dark:ring-[#55DDE0]/35 border-[#33658A] dark:border-[#55DDE0]' : ''
        } ${className}`}
      >
        <span className="flex items-center gap-2 min-w-0 flex-1">
          {leadingIcon ? <span className="shrink-0 flex items-center">{leadingIcon}</span> : null}
          <span className="truncate">{selectedOption ? selectedOption.label : placeholder}</span>
        </span>
        <ChevronsUpDown
          className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
            open
              ? 'text-[#33658A] dark:text-[#55DDE0]'
              : 'text-[#6e6e73] dark:text-[#a1a1aa] group-hover:text-[#1d1d1f] dark:group-hover:text-white'
          }`}
          aria-hidden="true"
        />
      </button>

      {open && coords && typeof document !== 'undefined'
        ? createPortal(
            <div
              ref={menuRef}
              style={{
                top: coords.top,
                bottom: coords.bottom,
                left: coords.left,
                width: coords.width,
                maxHeight: coords.maxHeight,
              }}
              onKeyDown={handleKeyNavigation}
              className={`ui-popover-in fixed z-[1400] flex flex-col apple-popover rounded-2xl overflow-hidden text-[#1d1d1f] dark:text-[#f5f5f7] ${
                coords.openUp ? 'origin-bottom' : 'origin-top'
              } ${menuClassName}`}
            >
              {showSearch && (
                <div className="p-2 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
                  <div className="relative">
                    <Search
                      className="w-3.5 h-3.5 text-[#8e8e93] pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                      aria-hidden="true"
                    />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={searchPlaceholder}
                      aria-label={searchPlaceholder}
                      className="w-full pl-8 pr-2.5 py-1.5 rounded-xl text-[12px] bg-black/[0.04] dark:bg-white/[0.07] border border-transparent focus:border-[#33658A] dark:focus:border-[#55DDE0] text-[#1d1d1f] dark:text-[#f5f5f7] placeholder:text-[#8e8e93]"
                    />
                  </div>
                </div>
              )}

              <div
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                className="overflow-y-auto p-1.5 space-y-0.5 flex-1 min-h-0"
              >
                {filteredOptions.length === 0 ? (
                  <div className="px-3 py-4 text-center text-[12px] text-[#6e6e73] dark:text-[#a1a1aa]">
                    Sin resultados
                  </div>
                ) : (
                  filteredOptions.map((opt, idx) => {
                    const isSelected = opt.value === value;
                    const isActive = idx === activeIndex;
                    return (
                      <button
                        key={opt.value}
                        ref={(el) => {
                          optionRefs.current[idx] = el;
                        }}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => selectValue(opt.value)}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-left text-[12.5px] transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-[#33658A]/10 dark:bg-[#33658A]/20 text-[#2F4858] dark:text-[#55DDE0] font-semibold'
                            : isActive
                              ? 'bg-black/[0.05] dark:bg-white/[0.08] text-[#1d1d1f] dark:text-white'
                              : 'text-[#1d1d1f] dark:text-[#e5e5ea] hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                        }`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{opt.label}</span>
                          {opt.sublabel ? (
                            <span className="block truncate text-[10.5px] font-normal text-[#6e6e73] dark:text-[#a1a1aa]">
                              {opt.sublabel}
                            </span>
                          ) : null}
                        </span>
                        {isSelected ? (
                          <Check
                            className="w-3.5 h-3.5 shrink-0 text-[#33658A] dark:text-[#55DDE0]"
                            aria-hidden="true"
                          />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </div>,
            document.body
          )
        : null}
    </>
  );
};
