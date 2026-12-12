import { Router, type Request } from 'express';
import { autoSchedule } from '../shared/autoschedule';
import { addDays, diffDays, isValidDate, isValidMonth, weekdayIndex } from '../shared/dates';
import {
  normalizeSettings,
  type AutoRules,
  type AvailabilityKind,
  type DayAvailability,
  type EmployeePair,
  type Employee,
  type EntryInput,
  type EntryType,
  type StoreSettings,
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
  const kind = AVAILABILITY_KINDS.includes(r.kind as AvailabilityKind) ? (r.kind as AvailabilityKind) : 'any';
  if (kind !== 'window') return { kind, from: null, to: null };
  const from = optNum(r.from);
  const to = optNum(r.to);
  if (from === null && to === null) return { kind: 'any', from: null, to: null };
  if ((from !== null && (from < 0 || from > 30)) || (to !== null && (to < 0 || to > 30))) throw new HttpError(400, '可上班時間不正確');
  if (from !== null && to !== null && to <= from) throw new HttpError(400, '可上班的結束時間要晚於開始時間');
  return { kind, from, to };
}

function parseSettings(raw: unknown): StoreSettings {
  if (!raw || typeof raw !== 'object') throw new HttpError(400, '門市設定格式不正確');
  const s = normalizeSettings(raw as Partial<StoreSettings>);
  const num = (v: unknown, min: number, max: number, label: string) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label}應介於 ${min}～${max}`);
    return n;
  };
  return {
    businessHours: s.businessHours.map((h, i) => {
      const open = num(h.open, 0, 24, '營業時間');
      const close = num(h.close, 0, 30, '營業時間');
      if (!h.closed && close <= open) throw new HttpError(400, `星期${'一二三四五六日'[i]}的打烊時間要晚於開店時間`);
      return { open, close, closed: Boolean(h.closed) };
    }),
    laborPctTarget: num(s.laborPctTarget, 0, 100, '人力成本目標'),
    avgWage: num(s.avgWage, 0, 100000, '平均時薪'),
    breakThreshold: num(s.breakThreshold, 0, 24, '休息門檻'),
    breakLength: num(s.breakLength, 0, 4, '休息時數'),
    templates: s.templates.slice(0, 30).map((t) => {
      const start = num(t.start, 0, 24, '班別時間');
      const end = num(t.end, 0, 30, '班別時間');
      if (end <= start) throw new HttpError(400, '班別的下班時間要晚於上班時間');
      return { name: str(t.name, 20) || '班別', start, end };
    }),
    tags: [...new Set(s.tags.map((t) => str(t, 20)).filter(Boolean))].slice(0, 30),
    positions: [...new Set(s.positions.map((t) => str(t, 30)).filter(Boolean))].slice(0, 30),
    ftMonthlyHours: num(s.ftMonthlyHours, 0, 400, '正職月工時'),
    ftMonthlyOffDays: num(s.ftMonthlyOffDays, 0, 31, '正職月休天數'),
    minStaff: num(s.minStaff, 0, 50, '最少人力'),
    skills: [...new Set(s.skills.map((t) => str(t, 20)).filter(Boolean))].slice(0, 30),
    auto: (() => {
      const a = s.auto;
      const counts = (arr: unknown[], label: string) => arr.map((v) => Math.round(num(v, 0, 50, label)));
      const minShiftHours = num(a.minShiftHours, 1, 16, '最短班');
      const maxShiftHours = num(a.maxShiftHours, 1, 16, '最長班');
      if (maxShiftHours < minShiftHours) throw new HttpError(400, '最長班不可短於最短班');
      return {
        openPrep: num(a.openPrep, 0, 4, '開店準備時間'),
        closeAfter: num(a.closeAfter, 0, 4, '收店時間'),
        openCount: counts(a.openCount, '開店人數'),
        closeCount: counts(a.closeCount, '收店人數'),
        openSkill: str(a.openSkill, 20),
        closeSkill: str(a.closeSkill, 20),
        leadSkill: str(a.leadSkill, 20),
        peaks: a.peaks.slice(0, 30).map((p) => {
          const from = num(p.from, 0, 30, '尖峰時段');
          const to = num(p.to, 0, 30, '尖峰時段');
          if (to <= from) throw new HttpError(400, '尖峰時段的結束時間要晚於開始時間');
          const days = Array.isArray(p.days) ? [...new Set(p.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))] : [];
          return { days, from, to, min: Math.round(num(p.min, 0, 50, '尖峰人數')) };
        }),
        minShiftHours,
        maxShiftHours,
        maxDaysPerWeek: Math.round(num(a.maxDaysPerWeek, 1, 7, '每週最多天數')),
        ftMinHours: num(a.ftMinHours, 0, 84, '正職最低工時'),
        ftMaxHours: num(a.ftMaxHours, 0, 84, '正職最高工時'),
        ptMaxHours: num(a.ptMaxHours, 0, 84, '兼職最高工時'),
        ...parsePairs(a),
      };
    })(),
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

export function createRoutes(repo: Repo, auth: ReturnType<typeof createAuth>): Router {
  const r = Router();

  const store = (req: Request) => {
    const s = repo.getStore(intParam(req.params.storeId, '門市'));
    if (!s) throw new HttpError(404, '找不到門市');
    return s;
  };

  const range = (req: Request) => {
    const from = dateParam(req.query.from, '起始日期');
    const to = dateParam(req.query.to, '結束日期');
    const days = diffDays(from, to);
    if (days < 0 || days > MAX_RANGE_DAYS) throw new HttpError(400, `日期區間需在 ${MAX_RANGE_DAYS} 天以內`);
    return { from, to };
  };

  r.use(auth.requireEditor);

  // ---------- 登入 ----------
  r.get('/auth/status', (req, res) => {
    res.json({ authRequired: auth.enabled, canEdit: auth.canEdit(req) });
  });

  r.post('/auth/login', async (req, res) => {
    if (!auth.enabled) return res.json({ token: null });
    if (!auth.checkPassword(req.body?.password)) {
      await new Promise((ok) => setTimeout(ok, 600));
      throw new HttpError(401, '密碼錯誤');
    }
    res.json({ token: auth.issueToken() });
  });

  // ---------- 門市 ----------
  r.get('/stores', (_req, res) => {
    res.json(repo.listStores());
  });

  r.post('/stores', (req, res) => {
    const name = str(req.body?.name, 50);
    if (!name) throw new HttpError(400, '請輸入門市名稱');
    const settings = req.body?.settings ? parseSettings(req.body.settings) : normalizeSettings(null);
    res.status(201).json(repo.createStore(name, settings));
  });

  r.put('/stores/:storeId', (req, res) => {
    const s = store(req);
    const name = str(req.body?.name, 50) || s.name;
    res.json(repo.updateStore(s.id, name, parseSettings(req.body?.settings ?? s.settings)));
  });

  r.delete('/stores/:storeId', (req, res) => {
    const s = store(req);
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

  const parseEmployee = (body: Record<string, unknown>, storeId: number, existing?: Employee) => {
    const nameZh = str(body.nameZh, 30);
    const nameEn = str(body.nameEn, 30);
    if (!nameZh && !nameEn) throw new HttpError(400, '請輸入中文或英文姓名');
    const hireDate = optStr(body.hireDate, 10);
    if (hireDate && !isValidDate(hireDate)) throw new HttpError(400, '到職日格式應為 YYYY-MM-DD');
    const wage = optNum(body.hourlyWage);
    if (wage !== null && wage < 0) throw new HttpError(400, '時薪不可為負數');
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
      minWeeklyHours: limit(body.minWeeklyHours, existing?.minWeeklyHours, '最低工時', 84),
      maxWeeklyHours: limit(body.maxWeeklyHours, existing?.maxWeeklyHours, '最高工時', 84),
      maxDaysPerWeek: limit(body.maxDaysPerWeek, existing?.maxDaysPerWeek, '每週最多天數', 7),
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

  r.put('/employees/:id', (req, res) => {
    const existing = repo.getEmployee(intParam(req.params.id, '員工'));
    if (!existing) throw new HttpError(404, '找不到員工');
    res.json(repo.saveEmployee({ ...parseEmployee(req.body ?? {}, existing.storeId, existing), id: existing.id }));
  });

  r.delete('/employees/:id', (req, res) => {
    repo.deleteEmployee(intParam(req.params.id, '員工'));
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
      if (breakHours !== null && (breakHours < 0 || breakHours >= end - start)) throw new HttpError(400, '休息時數不正確');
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

  /** 產生建議班表（不會寫入資料庫） */
  r.post('/stores/:storeId/auto-schedule', (req, res) => {
    const s = store(req);
    const weekStart = weekParam(req.body?.weekStart);
    const mode = req.body?.mode === 'replace' ? 'replace' : 'keep';
    const seed = Number.isInteger(req.body?.seed) ? req.body.seed : Math.floor(Math.random() * 1e9);
    const result = autoSchedule({
      weekStart,
      settings: s.settings,
      employees: repo.listEmployees(s.id, false),
      entries: repo.listEntries(s.id, addDays(weekStart, -7), addDays(weekStart, 7)),
      availability: repo.listAvailability(s.id, weekStart, addDays(weekStart, 6)),
      specialDays: repo.listSpecialDays(s.id, weekStart, addDays(weekStart, 6)),
      mode,
      seed,
      timeLimitMs: 1500,
    });
    res.json({ ...result, seed, mode, weekStart });
  });

  /** 套用建議班表 */
  r.post('/stores/:storeId/auto-schedule/apply', (req, res) => {
    const s = store(req);
    const weekStart = weekParam(req.body?.weekStart);
    const weekEnd = addDays(weekStart, 6);
    const shifts = Array.isArray(req.body?.shifts) ? req.body.shifts : [];
    const replacedIds: number[] = Array.isArray(req.body?.replacedIds) ? req.body.replacedIds.map((v: unknown) => intParam(v, '班表')) : [];
    const active = new Set(repo.listEmployees(s.id, false).map((e) => e.id));
    let created = 0;
    let skipped = 0;
    let removed = 0;
    repo.tx(() => {
      for (const id of replacedIds) {
        const e = repo.getEntry(id);
        if (!e || e.storeId !== s.id || e.date < weekStart || e.date > weekEnd || e.type !== 'shift' || e.location || e.training) continue;
        repo.deleteEntry(id);
        removed++;
      }
      for (const raw of shifts) {
        const employeeId = intParam(raw?.employeeId, '員工');
        const date = dateParam(raw?.date);
        const start = optNum(raw?.start);
        const end = optNum(raw?.end);
        if (!active.has(employeeId) || date < weekStart || date > weekEnd) throw new HttpError(400, '班表資料不正確');
        if (start === null || end === null || start < 0 || end > 30 || end <= start || !isQuarterHour(start) || !isQuarterHour(end)) {
          throw new HttpError(400, '班表時間不正確');
        }
        if (repo.findEmployeeEntry(employeeId, date)) {
          skipped++;
          continue;
        }
        repo.saveEntry({
          storeId: s.id,
          date,
          employeeId,
          guestName: null,
          type: 'shift',
          start,
          end,
          breakHours: null,
          tag: '',
          location: '',
          training: false,
          note: '',
        });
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
    res.json(
      repo.saveWeekMeta({
        storeId: s.id,
        weekStart: dateParam(req.params.weekStart),
        revenueForecast: revenue,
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
    res.json(repo.saveMonthMeta({ storeId: s.id, month, ftHours, ftOffDays: ftOffDays === null ? null : Math.round(ftOffDays) }));
  });

  return r;
}
