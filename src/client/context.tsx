import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Employee, Store } from '../shared/types';
import type { TimeFormat } from '../shared/time';
import { api, setUnauthorizedHandler, tokenStore } from './api';

interface Toast {
  id: number;
  kind: 'ok' | 'error';
  text: string;
}

interface AppState {
  stores: Store[];
  store: Store | null;
  selectStore: (id: number) => void;
  reloadStores: () => Promise<void>;
  replaceStore: (s: Store) => void;
  /** 含已停用的員工 */
  allEmployees: Employee[];
  employees: Employee[];
  reloadEmployees: () => Promise<void>;
  authRequired: boolean;
  canEdit: boolean;
  login: (password: string) => Promise<void>;
  logout: () => void;
  timeFormat: TimeFormat;
  setTimeFormat: (f: TimeFormat) => void;
  toasts: Toast[];
  notify: (text: string, kind?: Toast['kind']) => void;
  /** 執行動作，失敗時顯示錯誤訊息 */
  run: <T>(fn: () => Promise<T>, okText?: string) => Promise<T | undefined>;
  ready: boolean;
  loadError: string;
}

const Ctx = createContext<AppState | null>(null);

export const STORE_KEY = 'shift.storeId';
const TIME_KEY = 'shift.timeFormat';

export function AppProvider({ children }: { children: ReactNode }) {
  const [stores, setStores] = useState<Store[]>([]);
  const [storeId, setStoreId] = useState<number | null>(() => Number(localStorage.getItem(STORE_KEY)) || null);
  const [loadedEmployees, setLoadedEmployees] = useState<Employee[]>([]);
  const employeeRequest = useRef(0);
  const allEmployees = useMemo(() => loadedEmployees.filter((e) => e.storeId === storeId), [loadedEmployees, storeId]);
  const [authRequired, setAuthRequired] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(() => {
    const saved = localStorage.getItem(TIME_KEY);
    if (saved === 'clock' || saved === 'decimal') return saved;
    // 初次使用顯示 09:30。舊裝置即使沒選過時間格式，也維持原來的小數顯示。
    return storeId ? 'decimal' : 'clock';
  });
  useEffect(() => {
    localStorage.setItem(TIME_KEY, timeFormat);
  }, [timeFormat]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState('');

  const notify = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 5000 : 2500);
  }, []);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, okText?: string) => {
      try {
        const r = await fn();
        if (okText) notify(okText);
        return r;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), 'error');
        return undefined;
      }
    },
    [notify],
  );

  const reloadStores = useCallback(async () => {
    const list = await api.stores();
    setStores(list);
    setStoreId((cur) => (cur && list.some((s) => s.id === cur) ? cur : (list[0]?.id ?? null)));
  }, []);

  const store = useMemo(() => stores.find((s) => s.id === storeId) ?? null, [stores, storeId]);

  const reloadEmployees = useCallback(async () => {
    const request = ++employeeRequest.current;
    const list = storeId ? await api.employees(storeId) : [];
    if (request === employeeRequest.current) setLoadedEmployees(list);
  }, [storeId]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      tokenStore.set(null);
      setCanEdit(false);
    });
    Promise.all([api.authStatus(), reloadStores()])
      .then(([status]) => {
        setAuthRequired(status.authRequired);
        setCanEdit(status.canEdit);
        if (status.authRequired && !status.canEdit) tokenStore.set(null);
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)))
      .finally(() => setReady(true));
  }, [reloadStores]);

  useEffect(() => {
    if (storeId) localStorage.setItem(STORE_KEY, String(storeId));
    reloadEmployees().catch((err) => notify(err.message, 'error'));
  }, [storeId, reloadEmployees, notify]);

  const value: AppState = {
    stores,
    store,
    selectStore: setStoreId,
    reloadStores,
    replaceStore: (s) => setStores((list) => list.map((x) => (x.id === s.id ? s : x))),
    allEmployees,
    employees: useMemo(() => allEmployees.filter((e) => e.active), [allEmployees]),
    reloadEmployees,
    authRequired,
    canEdit,
    login: async (password) => {
      const { token } = await api.login(password);
      tokenStore.set(token);
      setCanEdit(true);
    },
    logout: () => {
      tokenStore.set(null);
      setCanEdit(!authRequired);
    },
    timeFormat,
    setTimeFormat,
    toasts,
    notify,
    run,
    ready,
    loadError,
  };

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used inside AppProvider');
  return v;
}
