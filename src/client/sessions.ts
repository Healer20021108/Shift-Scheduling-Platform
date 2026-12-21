import { normalizeStoreName } from '../shared/syncKey';

// 每個分頁固定使用啟動時的身分。切店時重新載入，避免舊畫面或延遲的寫入用到新店的憑證。
export interface Session {
  store: string;
  token: string;
}

export function sessions<T extends Session>(mode: 'cloud' | 'server') {
  const activeKey = 'shift.active.' + mode;
  const prefix = 'shift.session.' + mode + '.';
  const key = (name: string) => prefix + normalizeStoreName(name);
  const read = (name: string): T | null => {
    try {
      const s = JSON.parse(localStorage.getItem(key(name)) ?? 'null');
      return s && typeof s.store === 'string' && key(s.store) === key(name) && typeof s.token === 'string' && s.token ? s : null;
    } catch {
      return null;
    }
  };
  const selected = () => localStorage.getItem(activeKey);
  const active = () => read(selected() ?? '');
  const save = (s: T) => localStorage.setItem(key(s.store), JSON.stringify(s));
  const list = () => Object.keys(localStorage).filter(k => k.startsWith(prefix))
    .map(k => read(k.slice(prefix.length))).filter((s): s is T => !!s);
  function select(name: string | null) {
    if (name === null) localStorage.removeItem(activeKey);
    else localStorage.setItem(activeKey, name);
  }
  function forget(s: T) {
    if (read(s.store)?.token !== s.token) return;
    localStorage.removeItem(key(s.store));
    if (selected() === s.store) select(null);
  }
  function watch() {
    const name = selected();
    const token = active()?.token;
    const check = () => {
      if (selected() !== name || active()?.token !== token) window.location.reload();
    };
    window.addEventListener('storage', check);
    window.addEventListener('pageshow', check);
  }
  return { read, active, selected, list, save, select, forget, watch };
}

export function returnToSchedule() {
  history.replaceState(null, '', '#/week');
  window.location.reload();
}
