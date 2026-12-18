/**
 * 自動排班預覽的單日調整：
 * - reviewPreview：手動改過建議班表後，重新計算提醒、工時與人力成本（不重新排班）
 * - dayOptions：某一天每位員工能不能上班、可以的時間，用來換人或加人
 */
import { autoSchedule, effectiveAvailability, employeeLimits, type AutoScheduleResult, type ProposedShift } from './autoschedule';
import { autoBreak, entryHours, isInStore, isWorking, laborMetrics, MAX_CONSECUTIVE_DAYS, MIN_REST_HOURS, shortName, staffingDemand, summarizeDay, type LaborMetrics } from './calc';
import { addDays, weekDates, weekdayIndex } from './dates';
import { ENTRY_TYPE_LABEL, type Availability, type Employee, type Entry, type SpecialDay, type StoreSettings } from './types';

/** 產生預覽時用到的資料，預覽回傳給前端，調整時不必再問伺服器 */
export interface ScheduleContext {
  weekStart: string;
  settings: StoreSettings;
  /** 門市所有員工（含停用） */
  employees: Employee[];
  /** 本週及前後各一週的班表 */
  entries: Entry[];
  availability: Availability[];
  specialDays: SpecialDay[];
  revenue: number | null;
  /** 手動填的人力成本目標；沒有填（或舊版資料沒有這欄）代表用營業額計算 */
  laborCost?: number | null;
}

export interface PreviewTotals {
  metrics: LaborMetrics;
  dayHours: number[];
}

/** 建議的班轉成班表資料；id 為負數，代表還沒存進資料庫 */
export function proposedEntry(shift: ProposedShift, id: number, storeId = 0): Entry {
  return {
    id,
    storeId,
    date: shift.date,
    employeeId: shift.employeeId,
    guestName: null,
    type: 'shift',
    start: shift.start,
    end: shift.end,
    breakHours: null,
    tag: '',
    location: '',
    training: false,
    note: '',
  };
}

/** 套用預覽後的班表（含前後週），新班的 id 為負數 */
export function projectEntries(ctx: ScheduleContext, shifts: ProposedShift[], replacedIds: number[]): Entry[] {
  const replaced = new Set(replacedIds);
  const list = ctx.entries.filter((e) => !replaced.has(e.id));
  shifts.forEach((sh, k) => list.push(proposedEntry(sh, -(k + 1))));
  return list;
}

/** 預覽上方的工時、成本和每日工時 */
export function previewTotals(ctx: ScheduleContext, shifts: ProposedShift[], replacedIds: number[]): PreviewTotals {
  const dates = weekDates(ctx.weekStart);
  const week = projectEntries(ctx, shifts, replacedIds).filter((e) => dates.includes(e.date));
  return {
    metrics: laborMetrics(ctx.revenue, week, ctx.employees, ctx.settings, ctx.laborCost ?? null),
    dayHours: dates.map((date) => summarizeDay(date, week, ctx.settings).scheduledHours),
  };
}

/** 手動調整過的建議班表：重新計算提醒與統計，班表本身不變 */
export function reviewPreview(
  ctx: ScheduleContext,
  shifts: ProposedShift[],
  replacedIds: number[],
): AutoScheduleResult & PreviewTotals {
  const result = autoSchedule({
    weekStart: ctx.weekStart,
    settings: ctx.settings,
    employees: ctx.employees.filter((e) => e.active),
    entries: projectEntries(ctx, shifts, replacedIds),
    availability: ctx.availability,
    specialDays: ctx.specialDays,
    mode: 'keep',
    evaluateOnly: true,
  });
  return { ...result, shifts, replacedIds, ...previewTotals(ctx, shifts, replacedIds) };
}

export interface DayOption {
  employee: Employee;
  /** working = 這天已經有班；available = 可以排；unavailable = 不能排（reason 說明原因） */
  status: 'working' | 'available' | 'unavailable';
  /** 這天的班（working），proposed = 是建議的新班 */
  shift: { start: number; end: number; proposed: boolean; label: string } | null;
  /** 可以的時間（已扣掉休息間隔、不能開收店等限制） */
  window: { from: number; to: number } | null;
  reason: string;
  /** 例如「和 Halo 不能同班」 */
  notes: string[];
  weekHours: number;
  maxHours: number;
  weekDays: number;
  maxDays: number;
}

const ceilHalf = (h: number) => Math.ceil(h * 2 - 1e-9) / 2;
const floorHalf = (h: number) => Math.floor(h * 2 + 1e-9) / 2;

/**
 * 某一天每位在職員工的狀況。shifts / replacedIds 是目前的預覽（含手動調整）。
 * 檢查到職日、畫休／排休／請假、可上班時間、能否開收店、兩班間隔 11 小時、
 * 連續上班不超過 6 天、每週天數與工時上限，和這天的營業時段取交集。
 */
export function dayOptions(ctx: ScheduleContext, shifts: ProposedShift[], replacedIds: number[], date: string): DayOption[] {
  const { settings } = ctx;
  const rules = settings.auto;
  const all = projectEntries(ctx, shifts, replacedIds);
  const dates = weekDates(ctx.weekStart);
  const special = ctx.specialDays.find((s) => s.date === date);
  const wd = weekdayIndex(date);
  const bh = settings.businessHours[wd];
  const { start: dayStart, end: dayEnd, req } = staffingDemand(settings, wd, special);
  const closed = req.length === 0;
  const openCount = rules.openCount[wd];
  const closeCount = rules.closeCount[wd];
  const byKey = new Map<string, Entry[]>();
  for (const e of all) {
    if (e.employeeId === null) continue;
    const k = `${e.employeeId}|${e.date}`;
    byKey.set(k, [...(byKey.get(k) ?? []), e]);
  }
  const workingOn = (id: number, d: string) => (byKey.get(`${id}|${d}`) ?? []).filter(isWorking);
  const nameOf = new Map(ctx.employees.map((e) => [e.id, shortName(e)]));

  return ctx.employees
    .filter((emp) => emp.active)
    .map((emp): DayOption => {
      const lim = employeeLimits(emp, rules);
      let weekHours = 0;
      let weekDays = 0;
      for (const d of dates) {
        const list = workingOn(emp.id, d);
        if (list.length) weekDays++;
        for (const e of list) weekHours += entryHours(e, settings);
      }
      const base = { employee: emp, window: null, notes: [] as string[], weekHours, maxHours: lim.maxHours, weekDays, maxDays: lim.maxDays };
      const today = byKey.get(`${emp.id}|${date}`) ?? [];
      const work = today.find(isWorking);
      if (work) {
        const proposed = work.id < 0;
        const label = proposed ? '' : work.location ? `外派 ${work.location}` : work.training ? '教育訓練' : '原本的班';
        return { ...base, status: 'working', shift: { start: work.start!, end: work.end!, proposed, label }, reason: '' };
      }
      const no = (reason: string): DayOption => ({ ...base, status: 'unavailable', shift: null, reason });
      const off = today.find((e) => !isWorking(e));
      if (off) return no(ENTRY_TYPE_LABEL[off.type]);
      if (closed) return no('公休');
      if (emp.hireDate && date < emp.hireDate) return no('尚未到職');
      if (!lim.maxHours || !lim.maxDays) return no('設定為不自動排班');
      const av = effectiveAvailability(emp.id, date, ctx.availability);
      if (av.kind === 'none') return no('這天不能上班');
      if (weekDays >= lim.maxDays) return no(`本週已排 ${weekDays} 天（上限 ${lim.maxDays} 天）`);
      if (weekHours >= lim.maxHours - 1e-9) return no(`本週工時已滿 ${lim.maxHours} 小時`);
      // 連續上班：往前、往後數已經上班的天數（含前後週）
      let run = 0;
      for (const step of [-1, 1]) {
        for (let k = 1; k <= MAX_CONSECUTIVE_DAYS; k++) {
          if (!workingOn(emp.id, addDays(date, step * k)).length) break;
          run++;
        }
      }
      if (run >= MAX_CONSECUTIVE_DAYS) return no(`排了會連續上班 ${run + 1} 天`);

      let from = Math.max(dayStart, av.kind === 'window' ? (av.from ?? 0) : 0);
      let to = Math.min(dayEnd, av.kind === 'window' ? (av.to ?? 30) : 30);
      if (!emp.canOpen && openCount > 0) from = Math.max(from, bh.open, dayStart + 0.5);
      if (!emp.canClose && closeCount > 0) to = Math.min(to, bh.close, dayEnd - 0.5);
      from = ceilHalf(from);
      to = floorHalf(to);
      if (to <= from) return no(av.kind === 'window' ? '可上班的時段不在營業時間內' : '不能開店或收店');
      const ability = { from, to };
      // 兩班間隔 11 小時
      const prev = workingOn(emp.id, addDays(date, -1))[0];
      const next = workingOn(emp.id, addDays(date, 1))[0];
      const restFrom = prev ? ceilHalf(prev.end! - 24 + MIN_REST_HOURS) : -Infinity;
      const restTo = next ? floorHalf(24 + next.start! - MIN_REST_HOURS) : Infinity;
      const notes: string[] = [];
      if (restFrom > from) {
        from = restFrom;
        notes.push(`前一天上到 ${clock(prev!.end!)}，最早 ${clock(from)} 上班`);
      }
      if (restTo < to) {
        to = restTo;
        notes.push(`隔天 ${clock(next!.start!)} 上班，最晚 ${clock(to)} 下班`);
      }
      if (to <= from) {
        // 只靠其中一邊就排不進去時，指出那一邊；兩邊一起才排不進去時都列出
        const side = restFrom >= ability.to ? '前一天' : restTo <= ability.from ? '隔天' : '前一天和隔天';
        return no(`和${side}的班間隔不到 ${MIN_REST_HOURS} 小時`);
      }
      if (to - from < rules.minShiftHours - 1e-9) notes.push(`可以的時間不到每班最短 ${rules.minShiftHours} 小時`);
      for (const pair of rules.conflicts) {
        const other = pair.a === emp.id ? pair.b : pair.b === emp.id ? pair.a : null;
        const w = other === null ? undefined : workingOn(other, date)[0];
        if (w) notes.push(`和 ${nameOf.get(other!) ?? ''} 不能同班（${fmtRange(w.start!, w.end!)}）`);
      }
      return { ...base, status: 'available', shift: null, window: { from, to }, reason: '', notes };
    });
}

const fmtRange = (s: number, e: number) => `${clock(s)}–${clock(e)}`;
const clock = (h: number) => {
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/**
 * 換人或加人時給這位員工的班：盡量沿用原本的時間，超出可以的時間就縮進去，
 * 太短時在可以的時間內補到最短班長。
 */
export function fitShift(
  window: { from: number; to: number },
  wanted: { start: number; end: number },
  settings: StoreSettings,
): { start: number; end: number; full: boolean } {
  const { minShiftHours: min, maxShiftHours: max } = settings.auto;
  let start = Math.max(wanted.start, window.from);
  let end = Math.min(wanted.end, window.to);
  if (end - start < min) {
    end = Math.min(window.to, Math.max(end, start + min));
    start = Math.max(window.from, Math.min(start, end - min));
  }
  if (end - start > max) end = start + max;
  if (end <= start) {
    start = window.from;
    end = Math.min(window.to, window.from + max);
  }
  return { start, end, full: start === wanted.start && end === wanted.end };
}

/** 可以上班的時間完整蓋住要排的班（時間軸上綠色蓋滿外框） */
export function coversShift(window: { from: number; to: number }, wanted: { start: number; end: number }): boolean {
  return window.from <= wanted.start + 1e-9 && window.to >= wanted.end - 1e-9;
}

/** 候選人排序用的資料 */
export interface CandidateRank {
  id: number;
  /** 可以上班的時間完整蓋住要排的班 */
  covers: boolean;
  /** 排了會超過本週最高工時 */
  over: boolean;
  /** 建議的班和要排的班完全一樣 */
  full: boolean;
  /** 離公平工時還差多少，越多越前面 */
  gap: number;
}

/**
 * 候選人排序：點進來的那位 → 可以上班的時間完整蓋住要排的班 → 不會超過工時上限
 * → 建議的班就是整個班 → 離公平工時差最多
 */
export function compareCandidates(a: CandidateRank, b: CandidateRank, focus: number | null): number {
  return (
    Number(b.id === focus) - Number(a.id === focus) ||
    Number(b.covers) - Number(a.covers) ||
    Number(a.over) - Number(b.over) ||
    Number(b.full) - Number(a.full) ||
    b.gap - a.gap
  );
}

/** 單日調整的動作；預覽在前端套用，週班表則直接存檔 */
export type DayAction =
  | { type: 'time'; employeeId: number; date: string; start: number; end: number }
  | { type: 'remove'; employeeId: number; date: string }
  | { type: 'add'; employeeId: number; date: string; start: number; end: number }
  | { type: 'replace'; from: number; employeeId: number; date: string; start: number; end: number };

export function applyDayAction(shifts: ProposedShift[], a: DayAction): ProposedShift[] {
  const drop = a.type === 'replace' ? a.from : a.employeeId;
  const rest = shifts.filter((s) => !(s.date === a.date && s.employeeId === drop));
  if (a.type === 'remove') return rest;
  const added = { employeeId: a.employeeId, date: a.date, start: a.start, end: a.end };
  // 改時間時保留原本的位置，預覽表與清單的順序才不會跳動
  if (a.type === 'time') return shifts.map((s) => (s.date === a.date && s.employeeId === a.employeeId ? added : s));
  return [...rest.filter((s) => !(s.date === a.date && s.employeeId === a.employeeId)), added];
}

/** 這個班扣掉休息後的工時 */
export function shiftHours(start: number, end: number, settings: StoreSettings): number {
  return end - start - autoBreak(end - start, settings);
}

/** 預覽中這天要補人時，預設的時段：第一段缺人的時間；沒缺人就整天的營業時段 */
export function firstGap(ctx: ScheduleContext, shifts: ProposedShift[], replacedIds: number[], date: string): { start: number; end: number } {
  const all = projectEntries(ctx, shifts, replacedIds);
  const special = ctx.specialDays.find((s) => s.date === date);
  const wd = weekdayIndex(date);
  const { start, end, req } = staffingDemand(ctx.settings, wd, special);
  const working = all.filter((e) => e.date === date && isInStore(e) && !e.training);
  let from = -1;
  let to = -1;
  for (let k = 0; k < req.length; k++) {
    const t = start + k * 0.5;
    const count = working.filter((e) => e.start! <= t + 1e-9 && e.end! > t + 1e-9).length;
    if (count < req[k]) {
      if (from < 0) from = t;
      to = t + 0.5;
    } else if (from >= 0) break;
  }
  const max = ctx.settings.auto.maxShiftHours;
  if (from < 0) return { start, end: Math.min(end, start + max) };
  return { start: from, end: Math.min(to, from + max) };
}
