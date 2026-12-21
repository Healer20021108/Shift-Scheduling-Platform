import type { LaborMetrics } from '../shared/calc';
import type { AutoScheduleResult, Distribution, ProposedShift } from '../shared/autoschedule';
import type { ScheduleContext } from '../shared/dayEdit';
import type {
  Availability,
  AvailabilityKind,
  DayNote,
  Employee,
  Entry,
  EntryInput,
  MonthMeta,
  ScheduleData,
  SpecialDay,
  Store,
  StoreSettings,
  WeekMeta,
} from '../shared/types';

import { LOCAL_MODE, localRequest } from '@local';
import { sessions, returnToSchedule, type Session } from './sessions';
import { computeAutoPreview } from './autoCompute';
import { settingsError } from '../shared/settings';

export type AutoPreview = AutoScheduleResult & {
  seed: number;
  mode: 'keep' | 'replace';
  weekStart: string;
  revision: string;
  metrics: LaborMetrics;
  dayHours: number[];
  /** 產生預覽用的資料，單日調整時在前端即時檢查 */
  context: ScheduleContext;
  /** 前端：單日調整過的天（日期） */
  editedDays?: string[];
  /** 前端：使用者自己排或改過的班（員工 id|日期） */
  manual?: string[];
  /** 前端：還沒自動排班的空白班表 */
  blank?: boolean;
};

export const serverAccounts = sessions<Session>('server');
export const serverSession = LOCAL_MODE || typeof window === 'undefined' ? null : serverAccounts.active();

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown, token = serverSession?.token): Promise<T> {
  if (LOCAL_MODE) {
    // 試用版：資料庫在瀏覽器裡（見 client/local）
    let r: { status: number; data: unknown };
    try {
      r = await localRequest(method, path, body);
    } catch (err) {
      throw new ApiError(0, `資料庫無法開啟：${err instanceof Error ? err.message : String(err)}`);
    }
    if (r.status >= 400) throw new ApiError(r.status, (r.data as { error?: string } | null)?.error ?? `發生錯誤（${r.status}）`);
    return r.data as T;
  }
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, '無法連線到伺服器，請檢查網路');
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && serverSession && !path.startsWith('/auth/')) {
      serverAccounts.forget(serverSession);
      returnToSchedule();
    }
    throw new ApiError(res.status, data.error ?? `發生錯誤（${res.status}）`);
  }
  return data as T;
}

/** 自動排班在哪裡算：Cloudflare 免費版回傳 client，由瀏覽器自己算 */
let computeIn: 'server' | 'client' = 'server';

/** 在瀏覽器裡產生預覽：拿 schedule-context 的資料，用和伺服器同一份程式計算 */
async function autoScheduleHere(
  storeId: number,
  weekStart: string,
  mode: 'keep' | 'replace',
  seed: number | undefined,
  opts: { blank?: boolean; fixed?: ProposedShift[]; distribution?: Distribution[]; onlyDay?: number },
): Promise<AutoPreview> {
  const inputs = await api.scheduleContext(storeId, weekStart);
  const error = settingsError(inputs.settings);
  if (error) throw new ApiError(400, '請先調整門市設定，' + error);
  return computeAutoPreview(inputs, {
    storeId,
    mode,
    seed: seed ?? Math.floor(Math.random() * 1e9),
    blank: opts.blank === true,
    fixed: opts.fixed ?? [],
    distribution: opts.distribution,
    onlyDay: opts.onlyDay,
  });
}

export const api = {
  authStatus: async () => {
    const r = await request<{ authRequired: boolean; canEdit: boolean; compute?: 'server' | 'client' }>('GET', '/auth/status');
    computeIn = r.compute === 'client' ? 'client' : 'server';
    return r;
  },
  options: () => request<{ adminRequired: boolean; publicStores: string[] }>('GET', '/auth/options'),
  async login(name: string, password: string, create = false, adminPassword?: string) {
    const s = await request<Session>('POST', '/auth/login', { name, password, create, adminPassword });
    serverAccounts.save(s);
    serverAccounts.select(s.store);
    returnToSchedule();
  },
  async switchTo(name: string) {
    const s = serverAccounts.read(name);
    if (!s || !(await request<{ canEdit: boolean }>('GET', '/auth/status', undefined, s.token)).canEdit) {
      if (s) serverAccounts.forget(s);
      throw new ApiError(401, '登入已失效，請輸入密碼');
    }
    serverAccounts.select(name);
    returnToSchedule();
  },
  changePassword: (old: string, next: string) => request<void>('POST', '/auth/password', { old, next }),
  async logout() {
    if (serverSession) {
      try {
        await request('POST', '/auth/logout');
      } finally {
        serverAccounts.forget(serverSession);
        returnToSchedule();
      }
    }
  },

  stores: () => request<Store[]>('GET', '/stores'),
  createStore: (name: string, settings?: StoreSettings) => request<Store>('POST', '/stores', { name, settings }),
  updateStore: (s: Store) => request<Store>('PUT', `/stores/${s.id}`, { name: s.name, settings: s.settings }),
  deleteStore: (id: number) => request<void>('DELETE', `/stores/${id}`),

  employees: (storeId: number) => request<Employee[]>('GET', `/stores/${storeId}/employees?all=1`),
  createEmployee: (storeId: number, e: Partial<Employee>) => request<Employee>('POST', `/stores/${storeId}/employees`, e),
  updateEmployee: (e: Partial<Employee> & { id: number }) => request<Employee>('PUT', `/employees/${e.id}`, e),
  deleteEmployee: (id: number) => request<void>('DELETE', `/employees/${id}`),
  /** 大量編輯：全部通過檢查才一起儲存，回傳門市所有員工 */
  updateEmployees: (storeId: number, employees: (Partial<Employee> & { id: number })[]) =>
    request<Employee[]>('PUT', `/stores/${storeId}/employees`, { employees }),
  reorderEmployees: (storeId: number, ids: number[]) => request<Employee[]>('PUT', `/stores/${storeId}/employees/order`, { ids }),

  schedule: (storeId: number, from: string, to: string) =>
    request<ScheduleData>('GET', `/stores/${storeId}/schedule?from=${from}&to=${to}`),
  saveEntry: (storeId: number, e: EntryInput) => request<Entry>('PUT', `/stores/${storeId}/entries`, e),
  deleteEntry: (storeId: number, id: number) => request<void>('DELETE', `/stores/${storeId}/entries/${id}`),
  clearWeek: (storeId: number, weekStart: string, revision: string, includeLeave: boolean) =>
    request<{ cleared: number }>('POST', `/stores/${storeId}/clear-week`, { weekStart, revision, includeLeave }),
  copyWeek: (storeId: number, fromWeekStart: string, toWeekStart: string, overwrite: boolean) =>
    request<{ copied: number; skipped: number }>('POST', `/stores/${storeId}/copy-week`, { fromWeekStart, toWeekStart, overwrite }),
  saveDayNote: (n: DayNote) => request<DayNote>('PUT', `/stores/${n.storeId}/day-notes/${n.date}`, n),

  week: (storeId: number, weekStart: string) => request<WeekMeta>('GET', `/stores/${storeId}/weeks/${weekStart}`),
  saveWeek: (m: WeekMeta) => request<WeekMeta>('PUT', `/stores/${m.storeId}/weeks/${m.weekStart}`, m),
  availability: (storeId: number, from: string, to: string) =>
    request<Availability[]>('GET', `/stores/${storeId}/availability?from=${from}&to=${to}`),
  saveAvailability: (
    storeId: number,
    body: { employeeId: number; dates: string[]; kind: AvailabilityKind | 'default'; from?: number | null; to?: number | null },
  ) => request<Availability[]>('PUT', `/stores/${storeId}/availability`, body),
  /** 不給 to 就列出 from 之後全部的特殊日 */
  specialDays: (storeId: number, from: string, to?: string) =>
    request<SpecialDay[]>('GET', `/stores/${storeId}/special-days?from=${from}${to ? `&to=${to}` : ''}`),
  saveSpecialDays: (storeId: number, body: Omit<SpecialDay, 'storeId' | 'date'> & { dates: string[] }) =>
    request<SpecialDay[]>('PUT', `/stores/${storeId}/special-days`, body),
  deleteSpecialDays: (storeId: number, dates: string[]) => request<void>('DELETE', `/stores/${storeId}/special-days`, { dates }),
  /** blank：空白班表讓使用者自己排；fixed：使用者自己排的班，自動排班時保留 */
  autoSchedule: (
    storeId: number,
    weekStart: string,
    mode: 'keep' | 'replace',
    seed?: number,
    opts: { blank?: boolean; fixed?: ProposedShift[]; distribution?: Distribution[]; onlyDay?: number } = {},
  ): Promise<AutoPreview> => {
    if (computeIn === 'client') return autoScheduleHere(storeId, weekStart, mode, seed, opts);
    return request<AutoPreview>('POST', `/stores/${storeId}/auto-schedule`, { weekStart, mode, seed, ...opts }).catch((err) => {
      // 伺服器不算（例如剛換成 Cloudflare 版）：改在瀏覽器算
      if (err instanceof ApiError && err.status === 501) {
        computeIn = 'client';
        return autoScheduleHere(storeId, weekStart, mode, seed, opts);
      }
      throw err;
    });
  },
  scheduleContext: (storeId: number, weekStart: string) => request<ScheduleContext>('GET', `/stores/${storeId}/schedule-context/${weekStart}`),
  applyAutoSchedule: (storeId: number, { weekStart, shifts, replacedIds, revision, mode }: AutoPreview) =>
    request<{ created: number; skipped: number; removed: number }>('POST', `/stores/${storeId}/auto-schedule/apply`, {
      weekStart,
      shifts,
      replacedIds,
      revision,
      mode,
    }),

  month: (storeId: number, month: string) => request<MonthMeta>('GET', `/stores/${storeId}/months/${month}`),
  saveMonth: (m: MonthMeta) => request<MonthMeta>('PUT', `/stores/${m.storeId}/months/${m.month}`, m),
};
