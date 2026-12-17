import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { formatTime, timeOptions, type TimeFormat } from '../../shared/time';

const PATHS: Record<string, string> = {
  left: 'M15 18l-6-6 6-6',
  right: 'M9 6l6 6-6 6',
  week: 'M3 5h18v15H3zM3 10h18M8 3v4M16 3v4M8 14h3M13 14h3M8 17h3',
  month: 'M3 5h18v15H3zM3 10h18M8 3v4M16 3v4M7 13h2M11 13h2M15 13h2M7 16h2M11 16h2M15 16h2',
  users: 'M16 20v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2M9 10a4 4 0 100-8 4 4 0 000 8zM22 20v-2a4 4 0 00-3-3.9M16 2.1a4 4 0 010 7.8',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 118 0v4',
  unlock: 'M5 11h14v10H5zM8 11V7a4 4 0 017.9-1',
  print: 'M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6z',
  download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
  copy: 'M9 9h11v11H9zM5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1',
  plus: 'M12 5v14M5 12h14',
  plan: 'M3 5h18v15H3zM3 10h18M8 3v4M16 3v4M12 12.5v5M9.5 15h5',
  swap: 'M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3',
  check: 'M5 12.5l4.5 4.5L19 7',
  close: 'M18 6L6 18M6 6l12 12',
  alert: 'M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 001.7 3h17a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  chart: 'M3 3v18h18M7 15l4-4 3 3 5-6',
  sheet: 'M3 4h18v16H3zM3 9h18M3 14h18M9 4v16M15 4v16',
  cloud: 'M7 19a5 5 0 01-.6-9.96A7 7 0 0119.9 10.5 4.25 4.25 0 0118.5 19z',
  spark: 'M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8zM19 15l.9 2.1 2.1.9-2.1.9L19 21l-.9-2.1-2.1-.9 2.1-.9z',
};

export function Icon({ name, size = 18 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name] ?? ''} />
    </svg>
  );
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    ref.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);
  useSheetDrag(ref, onClose);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? ' modal-wide' : ''}`} role="dialog" aria-modal="true" tabIndex={-1} ref={ref}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="關閉">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/**
 * 手機底部面板：按住標題列往下拉可以關閉，和原生 App 的面板一樣。
 * 只從標題列開始拖曳，內容區照常捲動。
 */
function useSheetDrag(ref: RefObject<HTMLDivElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const sheet = ref.current;
    if (!sheet || !window.matchMedia('(max-width: 719px)').matches) return;
    let startY: number | null = null;
    let startT = 0;
    let dy = 0;
    const grabbable = (t: EventTarget | null) =>
      t instanceof Element && !!t.closest('.sheet-handle, .modal-head') && !t.closest('button, a, input, select');
    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || !grabbable(e.target)) return;
      startY = e.touches[0].clientY;
      startT = e.timeStamp;
      dy = 0;
      sheet.style.transition = '';
    };
    const onMove = (e: TouchEvent) => {
      if (startY === null) return;
      dy = Math.max(0, e.touches[0].clientY - startY);
      e.preventDefault();
      sheet.style.transform = `translateY(${dy}px)`;
    };
    const onEnd = (e: TouchEvent) => {
      if (startY === null) return;
      const fling = dy > 30 && e.timeStamp - startT < 220;
      startY = null;
      if (dy > Math.min(140, sheet.offsetHeight * 0.3) || fling) {
        sheet.style.transition = 'transform 0.15s ease-in';
        sheet.style.transform = 'translateY(100%)';
        window.setTimeout(() => close.current(), 140);
      } else {
        sheet.style.transition = 'transform 0.18s ease-out';
        sheet.style.transform = '';
      }
    };
    sheet.addEventListener('touchstart', onStart, { passive: true });
    sheet.addEventListener('touchmove', onMove, { passive: false });
    sheet.addEventListener('touchend', onEnd);
    sheet.addEventListener('touchcancel', onEnd);
    return () => {
      sheet.removeEventListener('touchstart', onStart);
      sheet.removeEventListener('touchmove', onMove);
      sheet.removeEventListener('touchend', onEnd);
      sheet.removeEventListener('touchcancel', onEnd);
    };
  }, [ref]);
}

export function TimeSelect({
  value,
  onChange,
  fmt,
  from = 0,
  to = 24,
  step = 0.5,
  label,
}: {
  value: number | null;
  onChange: (v: number) => void;
  fmt: TimeFormat;
  from?: number;
  to?: number;
  step?: number;
  label: string;
}) {
  const opts = timeOptions(from, to, step);
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(Number(e.target.value))}>
      {value === null && <option value="">--</option>}
      {value !== null && !opts.includes(value) && <option value={value}>{formatTime(value, fmt)}</option>}
      {opts.map((h) => (
        <option key={h} value={h}>
          {formatTime(h, fmt)}
        </option>
      ))}
    </select>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  small,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  small?: boolean;
}) {
  return (
    <div className={`segmented${small ? ' small' : ''}`} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          className={o.value === value ? 'active' : ''}
          onClick={() => onChange(o.value)}
          type="button"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
