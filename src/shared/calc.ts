import { addDays } from './dates';
import type { Employee, Entry, SpecialDay, StoreSettings } from './types';

const EPS = 1e-9;

export function isWorking(e: Pick<Entry, 'type' | 'start' | 'end'>): boolean {
  return e.type === 'shift' && e.start !== null && e.end !== null && e.end > e.start;
}

/** 在本店上班（不含到外店支援） */
export function isInStore(e: Entry): boolean {
  return isWorking(e) && !e.location.trim();
}

export function shiftSpan(e: Pick<Entry, 'type' | 'start' | 'end'>): number {
  return isWorking(e) ? (e.end as number) - (e.start as number) : 0;
}

/** 班長超過門檻（預設 4.5 小時）才扣休息 */
export function autoBreak(span: number, s: Pick<StoreSettings, 'breakThreshold' | 'breakLength'>): number {
  return span > s.breakThreshold + EPS ? s.breakLength : 0;
}

export function effectiveBreak(
  e: Pick<Entry, 'type' | 'start' | 'end' | 'breakHours'>,
  s: Pick<StoreSettings, 'breakThreshold' | 'breakLength'>,
): number {
  if (!isWorking(e)) return 0;
  return e.breakHours ?? autoBreak(shiftSpan(e), s);
}

/** 實際工時 = 班長 − 休息 */
export function entryHours(
  e: Pick<Entry, 'type' | 'start' | 'end' | 'breakHours'>,
  s: Pick<StoreSettings, 'breakThreshold' | 'breakLength'>,
): number {
  if (!isWorking(e)) return 0;
  return Math.max(0, shiftSpan(e) - effectiveBreak(e, s));
}

export function personKey(e: Pick<Entry, 'employeeId' | 'guestName'>): string {
  return e.employeeId !== null ? `e${e.employeeId}` : `g${e.guestName ?? ''}`;
}

export function shortName(emp: Pick<Employee, 'nameZh' | 'nameEn'>): string {
  return emp.nameEn.trim() || emp.nameZh.trim();
}

export function fullName(emp: Pick<Employee, 'nameZh' | 'nameEn'>): string {
  const zh = emp.nameZh.trim();
  const en = emp.nameEn.trim();
  return zh && en ? `${zh} / ${en}` : zh || en;
}

export interface DaySummary {
  date: string;
  /** 在本店上班的人數（含外店支援進來的人） */
  headcount: number;
  /** 在本店的總工時 */
  laborHours: number;
  /** 當天排的總工時 = 本店工時 + 外派工時 */
  scheduledHours: number;
  /** 本店員工到外店支援的工時 */
  supportOutHours: number;
  /** 外店支援進來的工時 */
  supportInHours: number;
  trainingHours: number;
  /** 實際生產時數 = 本店工時 − 教育訓練 */
  productiveHours: number;
  offCount: number;
}

export function summarizeDay(date: string, entries: Entry[], s: StoreSettings): DaySummary {
  const day = entries.filter((e) => e.date === date);
  const people = new Set<string>();
  let laborHours = 0;
  let supportOutHours = 0;
  let supportInHours = 0;
  let trainingHours = 0;
  let offCount = 0;
  for (const e of day) {
    if (!isWorking(e)) {
      if (e.type !== 'shift') offCount++;
      continue;
    }
    const h = entryHours(e, s);
    if (!isInStore(e)) {
      supportOutHours += h;
      continue;
    }
    people.add(personKey(e));
    laborHours += h;
    if (e.employeeId === null) supportInHours += h;
    if (e.training) trainingHours += h;
  }
  return {
    date,
    headcount: people.size,
    laborHours,
    scheduledHours: laborHours + supportOutHours,
    supportOutHours,
    supportInHours,
    trainingHours,
    productiveHours: laborHours - trainingHours,
    offCount,
  };
}

export interface LaborMetrics {
  revenue: number | null;
  targetCost: number | null;
  /** 人力成本目標是手動填的（不是營業額 × %） */
  targetCostManual: boolean;
  targetHours: number | null;
  /** 已排時數：本店工時加上本店員工外派的工時 */
  scheduledHours: number;
  diffHours: number | null;
  targetProductivity: number | null;
  scheduledProductivity: number | null;
  estLaborCost: number;
  estLaborPct: number | null;
}

/**
 * 依預估營業額換算目標排班時數（公式與紙本週班表相同的概念）。
 * 有手動填人力成本目標時用手動的數字，沒有填營業額也能算目標時數。
 */
export function laborMetrics(
  revenue: number | null,
  entries: Entry[],
  employees: Employee[],
  s: StoreSettings,
  laborCostTarget: number | null = null,
): LaborMetrics {
  const wageOf = new Map(employees.map((e) => [e.id, e.hourlyWage]));
  let scheduledHours = 0;
  let estLaborCost = 0;
  for (const e of entries) {
    if (!isWorking(e)) continue;
    const h = entryHours(e, s);
    scheduledHours += h;
    const wage = (e.employeeId !== null ? wageOf.get(e.employeeId) : null) ?? s.avgWage;
    estLaborCost += h * wage;
  }
  const hasRevenue = revenue !== null && revenue > 0;
  const manual = laborCostTarget !== null && laborCostTarget >= 0;
  const targetCost = manual ? laborCostTarget : hasRevenue ? (revenue * s.laborPctTarget) / 100 : null;
  const targetHours = targetCost !== null && s.avgWage > 0 ? targetCost / s.avgWage : null;
  return {
    revenue: hasRevenue ? revenue : null,
    targetCost,
    targetCostManual: manual,
    targetHours,
    scheduledHours,
    diffHours: targetHours !== null ? scheduledHours - targetHours : null,
    targetProductivity: hasRevenue && targetHours ? revenue / targetHours : null,
    scheduledProductivity: hasRevenue && scheduledHours > 0 ? revenue / scheduledHours : null,
    estLaborCost,
    estLaborPct: hasRevenue ? (estLaborCost / revenue) * 100 : null,
  };
}

/** 特殊日在 t 這個時間點要求的最少人數（沒有要求回傳 0） */
export function specialMin(sp: SpecialDay | undefined, t: number, open: number, close: number): number {
  if (!sp || sp.minStaff === null) return 0;
  const from = sp.from ?? open;
  const to = sp.to ?? close;
  return t >= from - EPS && t < to - EPS ? sp.minStaff : 0;
}

export interface CoverageSlot {
  time: number;
  count: number;
  /** 這個時段最少要幾人 */
  need: number;
}

export interface CoverageGap {
  from: number;
  to: number;
  minCount: number;
  need: number;
}

/** 有 15 分鐘的交接或特殊日邊界時，檢查兩個半小時間的缺口。 */
export function staffingStep(entries: Entry[], special?: SpecialDay): 0.25 | 0.5 {
  const partial = (t: number | null | undefined) => t != null && !Number.isInteger(t * 2);
  return partial(special?.from) || partial(special?.to) ||
    entries.some((e) => isInStore(e) && !e.training && (partial(e.start) || partial(e.end))) ? 0.25 : 0.5;
}

/** 開收店為零人時不延長排班區間，重疊需求取最高值。 */
export function staffingDemand(s: StoreSettings, weekday: number, special?: SpecialDay, step: 0.25 | 0.5 = 0.5) {
  const bh = s.businessHours[weekday];
  const a = s.auto;
  const req: number[] = [];
  if (!bh || bh.closed || bh.close <= bh.open) return { start: 0, end: 0, req };
  const opening = a.openCount[weekday];
  const closing = a.closeCount[weekday];
  const start = bh.open - (opening ? a.openPrep : 0);
  const end = bh.close + (closing ? a.closeAfter : 0);
  for (let t = start; t < end - EPS; t += step) {
    let need = t < bh.open ? opening : closing;
    if (t >= bh.open && t < bh.close) {
      need = Math.max(s.minStaff, specialMin(special, t, bh.open, bh.close));
      for (const peak of a.peaks) {
        if (peak.days.includes(weekday) && t >= peak.from && t < peak.to) need = Math.max(need, peak.min);
      }
    }
    if (t < start + 0.5) need = Math.max(need, opening);
    if (t + 0.5 >= end) need = Math.max(need, closing);
    req.push(need);
  }
  return { start, end, req };
}

/** 與自動排班共用人力需求。外援計入，外派與教育訓練不計。 */
export function coverage(
  date: string,
  weekday: number,
  entries: Entry[],
  s: StoreSettings,
  special?: SpecialDay,
  grouping: 'need' | 'exact' = 'need',
): { slots: CoverageSlot[]; gaps: CoverageGap[]; end: number } {
  const working = entries.filter((e) => e.date === date && isInStore(e) && !e.training);
  const step = staffingStep(working, special);
  const { start, end, req } = staffingDemand(s, weekday, special, step);
  const slots = req.map((need, index) => {
    const t = start + index * step;
    const people = new Set<string>();
    for (const e of working) {
      if ((e.start as number) <= t + EPS && (e.end as number) > t + EPS) people.add(personKey(e));
    }
    return { time: t, count: people.size, need };
  });
  const gaps: CoverageGap[] = [];
  for (const slot of slots) {
    if (slot.count >= slot.need) continue;
    const last = gaps[gaps.length - 1];
    // 需要的人數不同就分開列，例如平常 1 人、特殊日下午 4 人
    if (last && Math.abs(last.to - slot.time) < EPS && last.need === slot.need && (grouping === 'need' || last.minCount === slot.count)) {
      last.to = slot.time + step;
      last.minCount = Math.min(last.minCount, slot.count);
    } else {
      gaps.push({ from: slot.time, to: slot.time + step, minCount: slot.count, need: slot.need });
    }
  }
  return { slots, gaps, end };
}

export type WarningLevel = 'error' | 'warn';

export interface ScheduleWarning {
  level: WarningLevel;
  employeeId: number;
  /** 單日警示才有日期，週工時警示為 null */
  date: string | null;
  message: string;
}

export const MIN_REST_HOURS = 11;
export const MAX_CONSECUTIVE_DAYS = 6;

/**
 * 勞基法相關提醒（僅供參考）：
 * 單日超過 8 / 12 小時、兩班間隔不足 11 小時、連續上班超過 6 天、週工時超過 40 小時。
 * entries 需包含 dates 之前至少 7 天的資料，才能正確判斷連續上班天數。
 */
export function scheduleWarnings(
  dates: string[],
  entries: Entry[],
  employees: Employee[],
  s: StoreSettings,
): ScheduleWarning[] {
  const byKey = new Map<string, Entry>();
  for (const e of entries) {
    if (e.employeeId !== null && isWorking(e)) byKey.set(`${e.employeeId}|${e.date}`, e);
  }
  const out: ScheduleWarning[] = [];
  for (const emp of employees) {
    let weekHours = 0;
    for (const date of dates) {
      const e = byKey.get(`${emp.id}|${date}`);
      if (!e) continue;
      const h = entryHours(e, s);
      weekHours += h;
      if (h > 12 + EPS) out.push({ level: 'error', employeeId: emp.id, date, message: `單日工時 ${h} 小時，超過 12 小時上限` });
      else if (h > 8 + EPS) out.push({ level: 'warn', employeeId: emp.id, date, message: `單日工時 ${h} 小時，超過 8 小時（加班）` });

      const prev = byKey.get(`${emp.id}|${addDays(date, -1)}`);
      if (prev) {
        const rest = 24 - (prev.end as number) + (e.start as number);
        if (rest < MIN_REST_HOURS - EPS) {
          out.push({ level: 'warn', employeeId: emp.id, date, message: `與前一班只間隔 ${rest} 小時（建議至少 ${MIN_REST_HOURS} 小時）` });
        }
      }

      let streak = 1;
      for (let d = addDays(date, -1); byKey.has(`${emp.id}|${d}`) && streak <= 30; d = addDays(d, -1)) streak++;
      if (streak > MAX_CONSECUTIVE_DAYS) {
        out.push({ level: 'error', employeeId: emp.id, date, message: `連續上班第 ${streak} 天（每 7 天至少要休 1 天）` });
      }
    }
    if (weekHours > 40 + EPS) {
      out.push({ level: 'warn', employeeId: emp.id, date: null, message: `本週工時 ${weekHours} 小時，超過 40 小時` });
    }
  }
  return out;
}

/** 依最早上班 / 最晚下班的人，挑職級最高、年資最深者當早班 / 晚班值班人員 */
export function suggestDuty(
  date: string,
  entries: Entry[],
  employees: Employee[],
  s: StoreSettings,
): { early: string; late: string } {
  const empById = new Map(employees.map((e) => [e.id, e]));
  const working = entries.filter((e) => e.date === date && isInStore(e) && !e.training && e.employeeId !== null && empById.has(e.employeeId));
  if (!working.length) return { early: '', late: '' };
  const rank = (emp: Employee) => {
    const i = s.positions.indexOf(emp.position);
    return i === -1 ? s.positions.length : i;
  };
  const better = (a: Entry, b: Entry) => {
    const ea = empById.get(a.employeeId as number) as Employee;
    const eb = empById.get(b.employeeId as number) as Employee;
    if (rank(ea) !== rank(eb)) return rank(ea) - rank(eb);
    return (ea.hireDate ?? '9999').localeCompare(eb.hireDate ?? '9999');
  };
  const minStart = Math.min(...working.map((e) => e.start as number));
  const maxEnd = Math.max(...working.map((e) => e.end as number));
  const early = working.filter((e) => e.start === minStart).sort(better)[0];
  const late = working.filter((e) => e.end === maxEnd).sort(better)[0];
  return {
    early: shortName(empById.get(early.employeeId as number) as Employee),
    late: shortName(empById.get(late.employeeId as number) as Employee),
  };
}

export interface MonthEmployeeSummary {
  hours: number;
  workDays: number;
  /** 沒有排上班的天數 */
  offDays: number;
  requestedOff: number;
  leaveDays: number;
}

export function summarizeEmployeeMonth(
  employeeId: number,
  dates: string[],
  entries: Entry[],
  s: StoreSettings,
): MonthEmployeeSummary {
  const inMonth = new Set(dates);
  let hours = 0;
  const workDates = new Set<string>();
  let requestedOff = 0;
  let leaveDays = 0;
  for (const e of entries) {
    if (e.employeeId !== employeeId || !inMonth.has(e.date)) continue;
    if (isWorking(e)) {
      hours += entryHours(e, s);
      workDates.add(e.date);
    } else if (e.type === 'off_request') requestedOff++;
    else if (e.type === 'leave') leaveDays++;
  }
  return { hours, workDays: workDates.size, offDays: dates.length - workDates.size, requestedOff, leaveDays };
}
