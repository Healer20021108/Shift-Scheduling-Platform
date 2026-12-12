import { useEffect, useState } from 'react';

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
  | { view: 'settings'; section?: 'auto-rules' | 'special-days' };

function parseHash(hash: string): Route {
  const [view, arg, arg2] = hash.replace(/^#\/?/, '').split('/');
  if (view === 'month') return { view: 'month', month: arg || null };
  if (view === 'auto') return { view: 'auto', date: arg || null };
  if (view === 'employees') return { view: 'employees', startAdding: arg === 'new' };
  if (view === 'calendar') return { view: 'calendar', employeeId: Number(arg) || null, month: arg2 || null };
  if (view === 'settings') return { view: 'settings', section: arg === 'auto-rules' || arg === 'special-days' ? arg : undefined };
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
