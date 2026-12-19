import { useEffect, useRef, useState, type RefObject } from 'react';

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** 手機版面（寬度小於 720px） */
export const useIsPhone = () => useMediaQuery('(max-width: 719px)');

export type Route =
  | { view: 'week'; date: string | null; metrics: boolean }
  | { view: 'month'; month: string | null }
  | { view: 'auto'; date: string | null }
  | { view: 'employees'; startAdding: boolean }
  | { view: 'calendar'; employeeId: number | null; month: string | null }
  | { view: 'settings'; section?: 'auto-rules' | 'special-days' | 'data' };

function parseHash(hash: string): Route {
  const [view, arg, arg2] = hash.replace(/^#\/?/, '').split('/');
  if (view === 'month') return { view: 'month', month: arg || null };
  if (view === 'auto') return { view: 'auto', date: arg || null };
  if (view === 'employees') return { view: 'employees', startAdding: arg === 'new' };
  if (view === 'calendar') return { view: 'calendar', employeeId: Number(arg) || null, month: arg2 || null };
  if (view === 'settings') return { view: 'settings', section: arg === 'auto-rules' || arg === 'special-days' || arg === 'data' ? arg : undefined };
  return { view: 'week', date: arg || null, metrics: arg2 === 'metrics' };
}

export function useHashRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function navigate(hash: string, replace = false) {
  if (replace) window.history.replaceState(null, '', hash);
  else window.location.hash = hash;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** 正在輸入文字或開著對話框時，不處理快捷鍵與滑動 */
function busyTarget(target: EventTarget | null): boolean {
  if (document.querySelector('.modal-backdrop, dialog[open]')) return true;
  return target instanceof Element && !!target.closest('input, select, textarea, [contenteditable="true"]');
}

/** 電腦鍵盤：← → 換上一期／下一期，T 回到今天 */
export function usePeriodKeys(handlers: { prev: () => void; next: () => void; today?: () => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || busyTarget(e.target)) return;
      const h = ref.current;
      if (e.key === 'ArrowLeft') h.prev();
      else if (e.key === 'ArrowRight') h.next();
      else if ((e.key === 't' || e.key === 'T') && h.today) h.today();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** 起點在可以左右捲動的區塊（例如寬表格）裡時，左右滑交給捲動 */
function inHorizontalScroller(el: Element | null, root: Element): boolean {
  for (let node = el; node && node !== root.parentElement; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const ox = getComputedStyle(node).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

/**
 * 觸控：在區塊上左右滑動切換上一個／下一個（日期、週、月）。
 * 手指移動時內容會跟著稍微位移，放開後超過門檻才切換。
 */
export function useSwipe(
  ref: RefObject<HTMLElement | null>,
  handlers: { prev?: () => void; next?: () => void },
  /** false 時停用；值改變時（例如換了要掛上的區塊）重新綁定 */
  enabled: unknown = true,
) {
  const h = useRef(handlers);
  h.current = handlers;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let start: { x: number; y: number; t: number } | null = null;
    let horizontal: boolean | null = null;
    let dx = 0;

    const reset = (animate: boolean) => {
      el.style.transition = animate ? 'transform 0.18s ease-out, opacity 0.18s ease-out' : '';
      el.style.transform = '';
      el.style.opacity = '';
    };
    const onStart = (e: TouchEvent) => {
      const target = e.target;
      if (
        e.touches.length !== 1 || !(target instanceof Element) || busyTarget(target) ||
        target.closest('[data-no-swipe]') || inHorizontalScroller(target, el)
      ) {
        start = null;
        return;
      }
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY, t: e.timeStamp };
      horizontal = null;
      dx = 0;
      el.style.transition = '';
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const t = e.touches[0];
      dx = t.clientX - start.x;
      const dy = t.clientY - start.y;
      if (horizontal === null && Math.hypot(dx, dy) > 10) horizontal = Math.abs(dx) > Math.abs(dy) * 1.4;
      if (!horizontal) return;
      const can = dx > 0 ? !!h.current.prev : !!h.current.next;
      const shift = can ? dx * 0.35 : dx * 0.08; // 沒有上／下一個時只稍微晃動
      el.style.transform = `translateX(${shift}px)`;
      el.style.opacity = String(1 - Math.min(0.35, Math.abs(shift) / 400));
    };
    const onEnd = (e: TouchEvent) => {
      if (!start) return;
      const fast = Math.abs(dx) > 40 && e.timeStamp - start.t < 250;
      const go = horizontal && (Math.abs(dx) > 70 || fast);
      start = null;
      reset(true);
      if (!go) return;
      const fn = dx > 0 ? h.current.prev : h.current.next;
      if (!fn) return;
      fn();
      // 新內容從滑動方向進場
      el.animate?.(
        [
          { transform: `translateX(${dx > 0 ? -24 : 24}px)`, opacity: 0.4 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: 180, easing: 'ease-out' },
      );
    };
    const onCancel = () => {
      start = null;
      reset(true);
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: true });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onCancel);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
      reset(false);
    };
  }, [ref, enabled]);
}

/** 有未儲存的修改時，離開頁面或點其他頁面前先確認 */
export function useLeaveGuard(active: boolean, message = '修改尚未儲存，確定要離開？') {
  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest('a[href^="#"]') : null;
      if (!link || link.getAttribute('href') === window.location.hash) return;
      if (!window.confirm(message)) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [active, message]);
}
