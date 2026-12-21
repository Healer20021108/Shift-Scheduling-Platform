import { Router, type Request } from 'express';
import { settingsError } from '../shared/settings';
import { autoBreak } from '../shared/calc';
import { DISTRIBUTIONS, isPlain, type ProposedShift } from '../shared/autoschedule';
import { buildAutoPreview, scheduleRevision } from '../shared/autoPreview';
import { addDays, diffDays, isValidDate, isValidMonth, monthDates, weekdayIndex } from '../shared/dates';
import {
  normalizeSettings,
  type AutoRules,
  type AvailabilityKind,
  type DayAvailability,
  type EmployeePair,
  type Employee,
  type EntryInput,
  type EntryType,
  type ShiftPreference,
  type StoreSettings,
  type Store,
} from '../shared/types';
import type { Repo } from './db';
import type { createAuth } from './auth';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const ENTRY_TYPES: EntryType[] = ['shift', 'off_request', 'off_assigned', 'leave'];
const MAX_RANGE_DAYS = 120;

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const optStr = (v: unknown, max = 200): string | null => {
  const s = str(v, max);
  return s ? s : null;
};
const optNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, '數字格式不正確');
  return n;
};
const intParam = (v: unknown, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${name} 不正確`);
  return n;
};
const dateParam = (v: unknown, name = '日期'): string => {
  if (!isValidDate(v)) throw new HttpError(400, `${name}格式應為 YYYY-MM-DD`);
  return v;
};
const isQuarterHour = (n: number) => Number.isInteger(n * 4);
/** 一次設定的日期（date 或 dates），排序後回傳，最多 31 天 */
const dateList = (b: Record<string, unknown>): string[] => {
  const dates = Array.isArray(b.dates) ? [...new Set(b.dates.map((d: unknown) => dateParam(d)))] : [dateParam(b.date)];
  if (!dates.length) throw new HttpError(400, '請選擇日期');
  if (dates.length > 31) throw new HttpError(400, '一次最多設定 31 天');
  return dates.sort();
};
const AVAILABILITY_KINDS: AvailabilityKind[] = ['any', 'none', 'window'];

function parseDayAvailability(raw: unknown): DayAvailability {
  const r = (raw ?? {}) as Record<string, unknown>;
  const kind = r.kind as AvailabilityKind;
  if (!AVAILABILITY_KINDS.includes(kind)) throw new HttpError(400, '請選擇可上班狀態');
  if (kind !== 'window') return { kind, from: null, to: null };
  const from = optNum(r.from);
  const to = optNum(r.to);
  if (from === null && to === null) return { kind: 'any', from: null, to: null };
  if ((from !== null && (from < 0 || from > 30)) || (to !== null && (to < 0 || to > 30))) throw new HttpError(400, '可上班時間不正確');
  if ([from, to].some((v) => v !== null && !isQuarterHour(v))) throw new HttpError(400, '可上班時間請以 15 分鐘為單位');
  if ((to ?? 30) <= (from ?? 0)) throw new HttpError(400, '可上班的結束時間要晚於開始時間');
  return { kind, from, to };
}

function parseSettings(raw: unknown): StoreSettings {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, '門市設定格式不正確');
  const s = normalizeSettings(raw as Partial<StoreSettings>);
  const error = settingsError(s);
  if (error) throw new HttpError(400, error);
  const a = s.auto;
  return {
    businessHours: s.businessHours.map(({ open, close, closed }) => ({ open, close, closed: Boolean(closed) })),
    laborPctTarget: s.laborPctTarget,
    avgWage: s.avgWage,
    breakThreshold: s.breakThreshold,
    breakLength: s.breakLength,
    templates: s.templates.map(({ name, start, end }) => ({ name: str(name, 20) || '班別', start, end })),
    tags: [...new Set(s.tags.map((t) => str(t, 20)).filter(Boolean))].slice(0, 30),
    positions: [...new Set(s.positions.map((t) => str(t, 30)).filter(Boolean))].slice(0, 30),
    ftMonthlyHours: s.ftMonthlyHours,
    ftMonthlyOffDays: s.ftMonthlyOffDays,
    minStaff: s.minStaff,
    skills: [...new Set(s.skills.map((t) => str(t, 20)).filter(Boolean))].slice(0, 30),
    auto: {
      openPrep: a.openPrep,
      closeAfter: a.closeAfter,
      openCount: a.openCount,
      closeCount: a.closeCount,
      openSkill: str(a.openSkill, 20),
      closeSkill: str(a.closeSkill, 20),
      leadSkill: str(a.leadSkill, 20),
      peaks: a.peaks.map(({ days, from, to, min }) => ({ days: [...new Set(days)], from, to, min })),
      minShiftHours: a.minShiftHours,
      maxShiftHours: a.maxShiftHours,
      maxDaysPerWeek: a.maxDaysPerWeek,
      ftMinHours: a.ftMinHours,
      ftMaxHours: a.ftMaxHours,
      ptMaxHours: a.ptMaxHours,
      ...parsePairs(a),
    },
  };
}

function pairList(raw: unknown): EmployeePair[] {
  if (!Array.isArray(raw)) return [];
  const out: EmployeePair[] = [];
  const seen = new Set<string>();
  for (const c of raw.slice(0, 100)) {
    const a = Number(c?.a);
    const b = Number(c?.b);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) continue;
    const k = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ a, b });
  }
  return out;
}

const pairKey = (p: EmployeePair) => (p.a < p.b ? `${p.a}-${p.b}` : `${p.b}-${p.a}`);

/** 不能排在一起／要一起上班／要一起休假 */
function parsePairs(a: AutoRules) {
  const conflicts = pairList(a.conflicts);
  const together = pairList(a.together);
  const offTogether = pairList(a.offTogether);
  const apart = new Set(conflicts.map(pairKey));
  if (together.some((p) => apart.has(pairKey(p)))) {
    throw new HttpError(400, '同一組人不能同時設定「不能排在一起」和「要一起上班」');
  }
  return { conflicts, together, offTogether };
}

function newShift(storeId: number, shift: ProposedShift): EntryInput {
  return {
    storeId,
    ...shift,
    guestName: null,
    type: 'shift',
    breakHours: null,
    tag: '',
    location: '',
    training: false,
    note: '',
  };
}

export interface RouteOptions {
  /** false：不在伺服器上跑自動排班（Cloudflare 免費版），前端改用 schedule-context 自己算 */
  serverCompute?: boolean;
}

export function createRoutes(repo: Repo, auth: ReturnType<typeof createAuth> | null, { serverCompute = true }: RouteOptions = {}): Router {
  const r = Router();

  const store = (req: Request) => {
    const s = repo.getStore(intParam(req.params.storeId, '門市'));
    if (!s || (auth && auth.current(req) !== s.id)) throw new HttpError(404, '找不到門市');
    return s;
  };

  const range = (req: Request) => {
    const from = dateParam(req.query.from, '起始日期');
    const to = dateParam(req.query.to, '結束日期');
    const days = diffDays(from, to);
    if (days < 0 || days > MAX_RANGE_DAYS) throw new HttpError(400, `日期區間需在 ${MAX_RANGE_DAYS} 天以內`);
    return { from, to };
  };

  r.get('/auth/status', (req, res) => {
    res.json({ authRequired: !!auth, canEdit: !auth || !!auth.current(req), compute: serverCompute ? 'server' : 'client' });
  });

  if (auth) {
    r.get('/auth/options', (_req, res) => res.json(auth.options()));
    r.post('/auth/login', async (req, res) => {
      const { name, password, create, adminPassword } = req.body ?? {};
      if (typeof name !== 'string' || typeof password !== 'string') throw new HttpError(400, '請輸入店名與密碼');
      res.json(await auth.login(name.trim(), password, create === true, adminPassword));
    });
    r.post('/auth/password', async (req, res) => {
      const { old, next } = req.body ?? {};
      if (typeof old !== 'string' || typeof next !== 'string') throw new HttpError(400, '請輸入密碼');
      await auth.changePassword(req, old, next);
      res.status(204).end();
    });
    r.post('/auth/logout', (req, res) => {
      auth.logout(req);
      res.status(204).end();
    });
    r.use((req, _res, next) => {
      if (!auth.current(req)) throw new HttpError(401, '請先登入門市');
      next();
    });
  }

  // ---------- 門市 ----------
  r.get('/stores', (req, res) => {
    const id = auth?.current(req);
    res.json(auth ? (id ? [repo.getStore(id)] : []) : repo.listStores());
  });

  r.post('/stores', (req, res) => {
    if (auth) throw new HttpError(403, '請使用「建立門市」設定獨立密碼');
    const name = str(req.body?.name, 50);
    if (!name) throw new HttpError(400, '請輸入門市名稱');
    const settings = req.body?.settings ? parseSettings(req.body.settings) : normalizeSettings(null);
    res.status(201).json(repo.createStore(name, settings));
  });

  r.put('/stores/:storeId', (req, res) => {
    const s = store(req);
    const name = str(req.body?.name, 50) || s.name;
    if (auth && name !== s.name) throw new HttpError(400, '登入店名不可修改');
    res.json(repo.updateStore(s.id, name, parseSettings(req.body?.settings ?? s.settings)));
  });

  r.delete('/stores/:storeId', (req, res) => {
    const s = store(req);
    if (auth) throw new HttpError(403, '無法刪除登入中的門市');
    if (repo.listStores().length <= 1) throw new HttpError(400, '至少要保留一間門市');
    repo.deleteStore(s.id);
    res.status(204).end();
  });

  // ---------- 員工 ----------
  r.get('/stores/:storeId/employees', (req, res) => {
    res.json(repo.listEmployees(store(req).id, req.query.all === '1'));
  });

  const limit = (v: unknown, old: number | null | undefined, label: string, max: number) => {
    if (v === undefined) return old ?? null;
    const n = optNum(v);
    if (n !== null && (n < 0 || n > max)) throw new HttpError(400, `${label}應介於 0～${max}`);
    return n;
  };

  const parsePreference = (v: unknown, old: ShiftPreference | undefined): ShiftPreference => {
    if (v === undefined) return old ?? 'normal';
    if (v === 'more' || v === 'less' || v === 'normal') return v;
    throw new HttpError(400, '排班量應為班多、一般或班少');
  };

  const parseEmployee = (body: Record<string, unknown>, storeId: number, existing?: Employee) => {
    const nameZh = str(body.nameZh, 30);
    const nameEn = str(body.nameEn, 30);
    if (!nameZh && !nameEn) throw new HttpError(400, '請輸入中文或英文姓名');
    const hireDate = optStr(body.hireDate, 10);
    if (hireDate && !isValidDate(hireDate)) throw new HttpError(400, '到職日格式應為 YYYY-MM-DD');
    const wage = optNum(body.hourlyWage);
    if (wage !== null && wage < 0) throw new HttpError(400, '時薪不可為負數');
    const minWeeklyHours = limit(body.minWeeklyHours, existing?.minWeeklyHours, '最低工時', 84);
    const maxWeeklyHours = limit(body.maxWeeklyHours, existing?.maxWeeklyHours, '最高工時', 84);
    const maxDaysPerWeek = limit(body.maxDaysPerWeek, existing?.maxDaysPerWeek, '每週最多天數', 7);
    if (minWeeklyHours !== null && maxWeeklyHours !== null && minWeeklyHours > maxWeeklyHours) {
      throw new HttpError(400, '每週最低工時不可超過最高工時');
    }
    if (maxDaysPerWeek !== null && !Number.isInteger(maxDaysPerWeek)) throw new HttpError(400, '每週最多天數請填整數');
    return {
      storeId,
      code: str(body.code, 30),
      nameZh,
      nameEn,
      hireDate,
      position: str(body.position, 30),
      employmentType: body.employmentType === 'FT' ? ('FT' as const) : ('PT' as const),
      hourlyWage: wage,
      active: body.active === undefined ? (existing?.active ?? true) : Boolean(body.active),
      sortOrder: existing?.sortOrder ?? repo.nextSortOrder(storeId),
      skills: Array.isArray(body.skills) ? [...new Set(body.skills.map((v) => str(v, 20)).filter(Boolean))] : (existing?.skills ?? []),
      canOpen: body.canOpen === undefined ? (existing?.canOpen ?? true) : Boolean(body.canOpen),
      canClose: body.canClose === undefined ? (existing?.canClose ?? true) : Boolean(body.canClose),
      minWeeklyHours,
      maxWeeklyHours,
      maxDaysPerWeek,
      shiftPreference: parsePreference(body.shiftPreference, existing?.shiftPreference),
    };
  };

  r.post('/stores/:storeId/employees', (req, res) => {
    const s = store(req);
    res.status(201).json(repo.saveEmployee(parseEmployee(req.body ?? {}, s.id)));
  });

  r.put('/stores/:storeId/employees/order', (req, res) => {
    const s = store(req);
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((v: unknown) => intParam(v, '員工')) : null;
    if (!ids) throw new HttpError(400, '排序資料不正確');
    repo.reorderEmployees(s.id, ids);
    res.json(repo.listEmployees(s.id, true));
  });

  // 大量編輯：全部檢查通過才一起寫入，任何一位有錯就都不改
  r.put('/stores/:storeId/employees', (req, res) => {
    const s = store(req);
    const list: unknown = req.body?.employees;
    if (!Array.isArray(list) || list.length === 0) throw new HttpError(400, '沒有要儲存的員工');
    if (list.length > 500) throw new HttpError(400, '一次最多儲存 500 位員工');
    const seen = new Set<number>();
    const parsed = list.map((raw: unknown) => {
      const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const id = intParam(body.id, '員工');
      const existing = repo.getEmployee(id);
      if (!existing || existing.storeId !== s.id) throw new HttpError(404, '找不到員工，請重新整理後再試');
      if (seen.has(id)) throw new HttpError(400, '同一位員工重複出現');
      seen.add(id);
      try {
        return { ...parseEmployee(body, s.id, existing), id };
      } catch (err) {
        const name = existing.nameZh || existing.nameEn;
        if (err instanceof HttpError) throw new HttpError(err.status, `${name}：${err.message}`);
        throw err;
      }
    });
    repo.saveEmployees(parsed);
    res.json(repo.listEmployees(s.id, true));
  });

  r.put('/employees/:id', (req, res) => {
    const existing = repo.getEmployee(intParam(req.params.id, '員工'));
    if (!existing || (auth && existing.storeId !== auth.current(req))) throw new HttpError(404, '找不到員工');
    res.json(repo.saveEmployee({ ...parseEmployee(req.body ?? {}, existing.storeId, existing), id: existing.id }));
  });

  r.delete('/employees/:id', (req, res) => {
    const id = intParam(req.params.id, '員工');
    if (auth && repo.getEmployee(id)?.storeId !== auth.current(req)) throw new HttpError(404, '找不到員工');
    repo.deleteEmployee(id);
    res.status(204).end();
  });

  // ---------- 班表 ----------
  r.get('/stores/:storeId/schedule', (req, res) => {
    const s = store(req);
    const { from, to } = range(req);
    res.json({
      entries: repo.listEntries(s.id, from, to),
      dayNotes: repo.listDayNotes(s.id, from, to),
      specialDays: repo.listSpecialDays(s.id, from, to),
    });
  });

  r.put('/stores/:storeId/entries', (req, res) => {
    const s = store(req);
    const b = req.body ?? {};
    const type = b.type as EntryType;
    if (!ENTRY_TYPES.includes(type)) throw new HttpError(400, '班別類型不正確');
    const date = dateParam(b.date);

    let employeeId: number | null = null;
    let guestName: string | null = null;
    if (b.employeeId !== null && b.employeeId !== undefined) {
      const emp = repo.getEmployee(intParam(b.employeeId, '員工'));
      if (!emp || emp.storeId !== s.id) throw new HttpError(400, '這位員工不屬於此門市');
      employeeId = emp.id;
    } else {
      guestName = optStr(b.guestName, 40);
      if (!guestName) throw new HttpError(400, '請輸入支援人員姓名');
      if (type !== 'shift') throw new HttpError(400, '支援人員只能排上班');
    }

    let start: number | null = null;
    let end: number | null = null;
    let breakHours: number | null = null;
    if (type === 'shift') {
      start = optNum(b.start);
      end = optNum(b.end);
      if (start === null || end === null) throw new HttpError(400, '請選擇上下班時間');
      if (start < 0 || start > 24 || end > 30 || end <= start) throw new HttpError(400, '下班時間要晚於上班時間');
      if (!isQuarterHour(start) || !isQuarterHour(end)) throw new HttpError(400, '時間請以 15 分鐘為單位');
      breakHours = optNum(b.breakHours);
      const rest = breakHours ?? autoBreak(end - start, s.settings);
      if (rest < 0 || rest >= end - start) throw new HttpError(400, '休息時間必須短於班別長度');
    }

    let id: number | undefined;
    if (b.id) {
      const existing = repo.getEntry(intParam(b.id, '班表'));
      if (!existing || existing.storeId !== s.id) throw new HttpError(404, '找不到這筆班表');
      id = existing.id;
    }

    const input: EntryInput = {
      id,
      storeId: s.id,
      date,
      employeeId,
      guestName,
      type,
      start,
      end,
      breakHours,
      tag: type === 'shift' ? str(b.tag, 30) : '',
      location: type === 'shift' ? str(b.location, 30) : '',
      training: type === 'shift' && Boolean(b.training),
      note: str(b.note, 200),
    };
    res.json(repo.saveEntry(input));
  });

  r.delete('/stores/:storeId/entries/:id', (req, res) => {
    const s = store(req);
    const e = repo.getEntry(intParam(req.params.id, '班表'));
    if (e && e.storeId === s.id) repo.deleteEntry(e.id);
    res.status(204).end();
  });

  r.post('/stores/:storeId/clear-week', (req, res) => {
    const s = store(req);
    const weekStart = dateParam(req.body?.weekStart, '週起始日');
    if (weekdayIndex(weekStart) !== 0) throw new HttpError(400, '週起始日必須是星期一');
    const end = addDays(weekStart, 6);
    const includeLeave = req.body.includeLeave === true;
    let cleared = 0;
    repo.tx(() => {
      const entries = repo.listEntries(s.id, weekStart, end);
      if (req.body.revision !== scheduleRevision(entries)) {
        throw new HttpError(409, '班表已變更，請重新確認後再清空');
      }
      if (includeLeave) {
        repo.deleteEntries(s.id, weekStart, end);
        cleared = entries.length;
      } else {
        for (const entry of entries) {
          if (entry.type !== 'shift') continue;
          repo.deleteEntry(entry.id);
          cleared++;
        }
      }
    });
    res.json({ cleared });
  });

  /** 複製某一週的班表到另一週 */
  r.post('/stores/:storeId/copy-week', (req, res) => {
    const s = store(req);
    const from = dateParam(req.body?.fromWeekStart, '來源週');
    const to = dateParam(req.body?.toWeekStart, '目標週');
    if (weekdayIndex(from) !== 0 || weekdayIndex(to) !== 0) throw new HttpError(400, '週起始日必須是星期一');
    if (from === to) throw new HttpError(400, '來源週與目標週相同');
    const overwrite = Boolean(req.body?.overwrite);
    const offset = diffDays(from, to);
    const activeIds = new Set(repo.listEmployees(s.id, false).map((e) => e.id));
    let copied = 0;
    let skipped = 0;
    repo.tx(() => {
      if (overwrite) repo.deleteEntries(s.id, to, addDays(to, 6));
      for (const e of repo.listEntries(s.id, from, addDays(from, 6))) {
        if (e.employeeId !== null && !activeIds.has(e.employeeId)) continue;
        const date = addDays(e.date, offset);
        if (e.employeeId !== null && repo.findEmployeeEntry(e.employeeId, date)) {
          skipped++;
          continue;
        }
        const { id: _omit, ...rest } = e;
        void _omit;
        repo.saveEntry({ ...rest, date });
        copied++;
      }
    });
    res.json({ copied, skipped });
  });

  // ---------- 可上班時間 ----------
  r.get('/stores/:storeId/availability', (req, res) => {
    const s = store(req);
    const { from, to } = range(req);
    res.json(repo.listAvailability(s.id, from, to));
  });

  /** 全天可以（kind 為 any 或 default）就刪掉當天的設定，沒設定的日子都當作全天可以 */
  r.put('/stores/:storeId/availability', (req, res) => {
    const s = store(req);
    const b = req.body ?? {};
    const emp = repo.getEmployee(intParam(b.employeeId, '員工'));
    if (!emp || emp.storeId !== s.id) throw new HttpError(400, '這位員工不屬於此門市');
    const dates = dateList(b);
    const av = b.kind === 'default' ? null : parseDayAvailability(b);
    repo.tx(() => {
      for (const date of dates) {
        if (!av || av.kind === 'any') repo.deleteAvailability(emp.id, date);
        else repo.saveAvailability({ storeId: s.id, employeeId: emp.id, date, ...av });
      }
    });
    res.json(repo.listAvailability(s.id, dates[0], dates[dates.length - 1]));
  });

  // ---------- 特殊日（過年過節、活動） ----------
  /** 不給 to 就列出 from 之後的全部，給設定頁列出接下來的特殊日 */
  r.get('/stores/:storeId/special-days', (req, res) => {
    const s = store(req);
    const from = dateParam(req.query.from, '起始日期');
    const to = req.query.to === undefined ? '9999-12-31' : dateParam(req.query.to, '結束日期');
    res.json(repo.listSpecialDays(s.id, from, to));
  });

  r.put('/stores/:storeId/special-days', (req, res) => {
    const s = store(req);
    const b = req.body ?? {};
    const dates = dateList(b);
    const name = str(b.name, 20);
    if (!name) throw new HttpError(400, '請輸入名稱，例如「除夕」');
    const from = optNum(b.from);
    const to = optNum(b.to);
    for (const t of [from, to]) {
      if (t !== null && (t < 0 || t > 30 || !isQuarterHour(t))) throw new HttpError(400, '時段不正確');
    }
    if (from !== null && to !== null && to <= from) throw new HttpError(400, '時段的結束時間要晚於開始時間');
    const minStaff = optNum(b.minStaff);
    if (minStaff !== null && (!Number.isInteger(minStaff) || minStaff < 1 || minStaff > 50)) throw new HttpError(400, '人數應介於 1～50');
    const note = str(b.note, 200);
    repo.tx(() => {
      for (const date of dates) repo.saveSpecialDay({ storeId: s.id, date, name, from, to, minStaff, note });
    });
    res.json(repo.listSpecialDays(s.id, dates[0], dates[dates.length - 1]));
  });

  r.delete('/stores/:storeId/special-days', (req, res) => {
    const s = store(req);
    const dates = dateList(req.body ?? {});
    repo.tx(() => {
      for (const date of dates) repo.deleteSpecialDay(s.id, date);
    });
    res.status(204).end();
  });

  // ---------- 自動排班 ----------
  const weekParam = (v: unknown) => {
    const w = dateParam(v, '週起始日');
    if (weekdayIndex(w) !== 0) throw new HttpError(400, '週起始日必須是星期一');
    return w;
  };

  const scheduleInputs = (s: Store, weekStart: string) => {
    const meta = repo.getWeekMeta(s.id, weekStart);
    return {
      weekStart,
      settings: s.settings,
      employees: repo.listEmployees(s.id, true),
      entries: repo.listEntries(s.id, addDays(weekStart, -7), addDays(weekStart, 12)),
      availability: repo.listAvailability(s.id, weekStart, addDays(weekStart, 6)),
      specialDays: repo.listSpecialDays(s.id, weekStart, addDays(weekStart, 6)),
      revenue: meta.revenueForecast,
      laborCost: meta.laborCostTarget,
    };
  };

  /** 使用者自己排、還沒儲存的班（自動排班時當作固定班） */
  const parseDraftShifts = (raw: unknown, storeId: number, weekStart: string): ProposedShift[] => {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > 2000) throw new HttpError(400, '班表資料不正確');
    const active = new Set(repo.listEmployees(storeId, false).map((e) => e.id));
    const weekEnd = addDays(weekStart, 6);
    const seen = new Set<string>();
    return raw.map((item) => {
      const employeeId = intParam(item?.employeeId, '員工');
      const date = dateParam(item?.date);
      const start = optNum(item?.start);
      const end = optNum(item?.end);
      if (!active.has(employeeId) || date < weekStart || date > weekEnd) throw new HttpError(400, '班表資料不正確');
      if (start === null || end === null || start < 0 || start > 24 || end > 30 || end <= start || !isQuarterHour(start) || !isQuarterHour(end)) {
        throw new HttpError(400, '班表時間不正確');
      }
      const k = `${employeeId}|${date}`;
      if (seen.has(k)) throw new HttpError(400, '同一位員工同一天只能排一個班');
      seen.add(k);
      return { employeeId, date, start, end };
    });
  };

  /**
   * 產生班表預覽（不會寫入資料庫）
   * - blank：不自動排，回傳空白班表（只保留原本的班），讓使用者自己排
   * - fixed：使用者自己排的班，自動排班時保留不動，只排其他空格
   */
  r.post('/stores/:storeId/auto-schedule', (req, res) => {
    const s = store(req);
    const weekStart = weekParam(req.body?.weekStart);
    const mode = req.body?.mode === 'replace' ? 'replace' : 'keep';
    const seed = Number.isInteger(req.body?.seed) ? req.body.seed : Math.floor(Math.random() * 1e9);
    const error = settingsError(s.settings);
    if (error) throw new HttpError(400, '請先調整門市設定，' + error);
    const fixed = parseDraftShifts(req.body?.fixed, s.id, weekStart);
    // Cloudflare 免費版每次請求的 CPU 時間很短，由瀏覽器自己算（見 client/autoCompute.ts）
    if (!serverCompute) throw new HttpError(501, '自動排班改在瀏覽器計算，請重新整理頁面');
    const { distribution, onlyDay } = req.body ?? {};
    if (onlyDay !== undefined && (!Number.isInteger(onlyDay) || onlyDay < 0 || onlyDay > 6)) {
      throw new HttpError(400, '請選擇本週的日期');
    }
    if (distribution !== undefined && (!Array.isArray(distribution) || distribution.length !== 7 ||
      distribution.some((v) => typeof v !== 'string' || !Object.hasOwn(DISTRIBUTIONS, v)))) {
      throw new HttpError(400, '請提供週一到週日的七個排班偏好');
    }
    res.json(buildAutoPreview(scheduleInputs(s, weekStart), { storeId: s.id, mode, seed, distribution, onlyDay, blank: req.body?.blank === true, fixed }));
  });

  /** 週班表的單日調整：可上班時間、前後週的班等，前端用來列出誰可以上班 */
  r.get('/stores/:storeId/schedule-context/:weekStart', (req, res) => {
    const s = store(req);
    res.json(scheduleInputs(s, weekParam(req.params.weekStart)));
  });

  /** 套用建議班表 */
  r.post('/stores/:storeId/auto-schedule/apply', (req, res) => {
    const s = store(req);
    const weekStart = weekParam(req.body?.weekStart);
    const weekEnd = addDays(weekStart, 6);
    const shifts = Array.isArray(req.body?.shifts) ? req.body.shifts : [];
    const replacedIds: number[] = Array.isArray(req.body?.replacedIds) ? req.body.replacedIds.map((v: unknown) => intParam(v, '班表')) : [];
    if (replacedIds.length && (!shifts.length || req.body?.mode !== 'replace')) {
      throw new HttpError(400, '只排空白格或沒有新班時，不能刪除原班表');
    }
    if (replacedIds.length && !req.body?.revision) throw new HttpError(409, '缺少原班表版本，請重新產生班表');
    const active = new Set(repo.listEmployees(s.id, false).map((e) => e.id));
    let created = 0;
    let skipped = 0;
    let removed = 0;
    repo.tx(() => {
      if (req.body?.revision !== undefined && req.body.revision !== scheduleRevision(scheduleInputs(store(req), weekStart))) {
        throw new HttpError(409, '預覽後班表、員工或設定已有變更，請重新產生班表');
      }
      for (const id of replacedIds) {
        const e = repo.getEntry(id);
        if (!e || e.storeId !== s.id || e.date < weekStart || e.date > weekEnd || e.employeeId === null || !active.has(e.employeeId) || !isPlain(e)) continue;
        repo.deleteEntry(id);
        removed++;
      }
      for (const raw of shifts) {
        const employeeId = intParam(raw?.employeeId, '員工');
        const date = dateParam(raw?.date);
        const start = optNum(raw?.start);
        const end = optNum(raw?.end);
        if (!active.has(employeeId) || date < weekStart || date > weekEnd) throw new HttpError(400, '班表資料不正確');
        if (start === null || end === null || start < 0 || start > 24 || end > 30 || end <= start || !isQuarterHour(start) || !isQuarterHour(end)) {
          throw new HttpError(400, '班表時間不正確');
        }
        if (repo.findEmployeeEntry(employeeId, date)) {
          skipped++;
          continue;
        }
        repo.saveEntry(newShift(s.id, { employeeId, date, start, end }));
        created++;
      }
    });
    res.json({ created, skipped, removed });
  });

  // ---------- 每日備註 / 週 / 月設定 ----------
  r.put('/stores/:storeId/day-notes/:date', (req, res) => {
    const s = store(req);
    const b = req.body ?? {};
    res.json(
      repo.saveDayNote({
        storeId: s.id,
        date: dateParam(req.params.date),
        keyNote: str(b.keyNote),
        breakNote: str(b.breakNote),
        tasks: str(b.tasks),
        earlyDuty: str(b.earlyDuty, 60),
        lateDuty: str(b.lateDuty, 60),
      }),
    );
  });

  r.get('/stores/:storeId/weeks/:weekStart', (req, res) => {
    res.json(repo.getWeekMeta(store(req).id, dateParam(req.params.weekStart)));
  });

  r.put('/stores/:storeId/weeks/:weekStart', (req, res) => {
    const s = store(req);
    const b = req.body ?? {};
    const revenue = optNum(b.revenueForecast);
    if (revenue !== null && revenue < 0) throw new HttpError(400, '營業額不可為負數');
    const laborCost = optNum(b.laborCostTarget);
    if (laborCost !== null && laborCost < 0) throw new HttpError(400, '人力成本目標不可為負數');
    res.json(
      repo.saveWeekMeta({
        storeId: s.id,
        weekStart: dateParam(req.params.weekStart),
        revenueForecast: revenue,
        laborCostTarget: laborCost,
        dutyManager: str(b.dutyManager, 60),
        remarks: str(b.remarks, 1000),
      }),
    );
  });

  r.get('/stores/:storeId/months/:month', (req, res) => {
    const month = req.params.month;
    if (!isValidMonth(month)) throw new HttpError(400, '月份格式應為 YYYY-MM');
    res.json(repo.getMonthMeta(store(req).id, month));
  });

  r.put('/stores/:storeId/months/:month', (req, res) => {
    const s = store(req);
    const month = req.params.month;
    if (!isValidMonth(month)) throw new HttpError(400, '月份格式應為 YYYY-MM');
    const ftHours = optNum(req.body?.ftHours);
    const ftOffDays = optNum(req.body?.ftOffDays);
    if (ftHours !== null && (!isQuarterHour(ftHours) || ftHours < 0 || ftHours > 400)) throw new HttpError(400, '月工時請填 0～400，以 15 分鐘為單位');
    const days = monthDates(month).length;
    if (ftOffDays !== null && (!Number.isInteger(ftOffDays) || ftOffDays < 0 || ftOffDays > days)) {
      throw new HttpError(400, `本月休假天數請填 0～${days} 的整數`);
    }
    res.json(repo.saveMonthMeta({ storeId: s.id, month, ftHours, ftOffDays }));
  });

  return r;
}
