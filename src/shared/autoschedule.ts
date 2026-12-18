/**
 * 自動排班
 *
 * 作法：把「每位員工每一天」當成一格，每格可以是休息或某一個班（上下班時間以 30 分鐘為單位）。
 * 先排除違反硬性規則的新班，再用模擬退火（simulated annealing）
 * 反覆嘗試調整班表，留下分數最低的版本。
 *
 * 硬性規則：到職日、可上班時間、畫休／排休／請假、不能開店／收店、最短／最長班、
 * 工時上限、每週天數上限、兩班間隔 11 小時、連續上班不超過 6 天、不能同班的人。
 * 盡量滿足：開店／收店人數與能力、各時段人力（含特殊日加開的人力）、值班能力、最低工時、要一起上班／一起休假的人。
 * 公平（立足點平等）：兼職工時依每個人「給的班」（可上班時數）按比例分配，給得多的人排得多，
 * 不是每個人一樣多；員工設定「班多」「班少」時，分配比例乘上 2 倍或 0.5 倍。
 * 開店、收店、週末班依上班天數平均分配。
 */
import { autoBreak, entryHours, isInStore, isWorking, MAX_CONSECUTIVE_DAYS, MIN_REST_HOURS, staffingDemand, staffingStep } from './calc';
import { diffDays, weekDates } from './dates';
import { formatHours, formatTime } from './time';
import {
  ALL_DAY,
  type AutoRules,
  type Availability,
  type DayAvailability,
  type Employee,
  type EmployeePair,
  type Entry,
  type ShiftPreference,
  type SpecialDay,
  type StoreSettings,
} from './types';

export const DISTRIBUTIONS = { balanced: '均衡', spread: '更多人有班', compact: '集中排班' } as const;
export type Distribution = keyof typeof DISTRIBUTIONS;

export interface AutoScheduleInput {
  /** 週一至週日的分配偏好，未指定沿用均衡。 */
  distribution?: Distribution[];
  /** 單日重算時，其他日期的草稿由呼叫端當作固定班傳入。 */
  onlyDay?: number;
  weekStart: string;
  settings: StoreSettings;
  /** 要排班的員工（在職） */
  employees: Employee[];
  /** 至少包含本週及其前後各 6 天的班表，避免跨週連上 7 天 */
  entries: Entry[];
  /** 本週各天的可上班時間（沒設定的日子代表全天可以） */
  availability: Availability[];
  /** 本週的特殊日（過年過節、活動），有設定人數時會提高那天的人力需求 */
  specialDays?: SpecialDay[];
  /** keep：保留本週已排的班，只排空白；replace：重排本週一般班（保留畫休、外派、訓練、支援人員） */
  mode: 'keep' | 'replace';
  seed?: number;
  /**
   * 只檢查、不排班：用在手動調整過的建議班表。
   * 呼叫端把建議的班當成 id 為負數的班放進 entries，這裡只重新計算提醒與統計。
   */
  evaluateOnly?: boolean;
  timeLimitMs?: number;
  maxIterations?: number;
}

export interface ProposedShift {
  employeeId: number;
  date: string;
  start: number;
  end: number;
}

export interface AutoIssue {
  level: 'error' | 'warn';
  date: string | null;
  employeeId: number | null;
  message: string;
}

export interface AutoEmployeeStat {
  employeeId: number;
  hours: number;
  minHours: number;
  maxHours: number;
  days: number;
  maxDays: number;
  opens: number;
  closes: number;
  weekendDays: number;
  /** 本週最多可以排到的工時（依可上班時間估算） */
  capacity: number;
  /** 本週給的班：每個可上班日最長可排的工時加總（不受每週天數、工時上限影響） */
  offeredHours: number;
  /** 依給的班按比例算出的公平工時；正職或沒有可排的格子時為 null */
  fairHours: number | null;
  shiftPreference: ShiftPreference;
}

export interface AutoScheduleResult {
  shifts: ProposedShift[];
  /** replace 模式下要刪除的既有班 */
  replacedIds: number[];
  issues: AutoIssue[];
  employees: AutoEmployeeStat[];
  /** 本週在店生產工時（含保留的班與支援人員，扣除外派及訓練） */
  totalHours: number;
  iterations: number;
  score: number;
}

const W = {
  SHORT: 100, // 每缺 1 人 × 30 分鐘
  OVER: 3, // 每多 1 人 × 30 分鐘
  LEAD: 40, // 每 30 分鐘沒有值班能力的人
  SKILL: 250, // 開店／收店缺少指定能力
  MIN: 30, // 每少 1 小時最低工時
  FT_OVER: 4, // 正職每多 1 小時（加班）
  COMPACT: 42, // 少排一個完整班的收益低於缺半小時的人力代價
  SPREAD: 24, // 分散日每多一位上班者的獎勵
  SHIFT: 5, // 每多一個班（偏好較少、較完整的班）
  FAIR: 1.5, // 兼職工時與公平值差距（平方）
  ROLE: 4, // 開店／收店次數與公平值差距（平方）
  WEEKEND: 2, // 週末班次數與公平值差距（平方）
  PAIR: 250, // 要一起上班／一起休假，每一天沒對齊
  PAIR_TIME: 50, // 要一起上班，時數較少的人每 1 小時不在另一人的班內
};

/** 班多／班少：兼職公平工時的分配比例 */
export const SHARE_WEIGHT: Record<ShiftPreference, number> = { more: 2, normal: 1, less: 0.5 };
/** 班多／班少：正職超過最低工時（加班）的成本倍數 */
const FT_OVER_SCALE: Record<ShiftPreference, number> = { more: 0.25, normal: 1, less: 3 };

export const MIN_REST = MIN_REST_HOURS;
export const MAX_CONSECUTIVE = MAX_CONSECUTIVE_DAYS;

export function employeeLimits(
  emp: Pick<Employee, 'employmentType' | 'minWeeklyHours' | 'maxWeeklyHours' | 'maxDaysPerWeek'>,
  rules: AutoRules,
) {
  const ft = emp.employmentType === 'FT';
  const maxHours = emp.maxWeeklyHours ?? (ft ? rules.ftMaxHours : rules.ptMaxHours);
  return {
    minHours: Math.min(emp.minWeeklyHours ?? (ft ? rules.ftMinHours : 0), maxHours),
    maxHours,
    maxDays: emp.maxDaysPerWeek ?? rules.maxDaysPerWeek,
  };
}

/** 某位員工某天的可上班時間；沒設定代表全天可以 */
export function effectiveAvailability(employeeId: number, date: string, list: Availability[]): DayAvailability {
  return list.find((a) => a.employeeId === employeeId && a.date === date) ?? ALL_DAY;
}


/** 可重現的亂數 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Shift {
  s: number;
  e: number;
  h: number;
  /** 是否算入本店人力 */
  inStore: boolean;
  /** 手動調整的建議班（evaluateOnly），提醒文字用「這個班」而不是「保留班」 */
  proposed?: boolean;
}

interface Cand {
  s: number;
  e: number;
  h: number;
}

interface DayInfo {
  date: string;
  closed: boolean;
  open: number;
  close: number;
  /** 開店人員到店時間 */
  start: number;
  /** 收店人員離開時間 */
  end: number;
  /** 手排交接或特殊日可能需要精確到 15 分鐘，新班仍以 30 分鐘為單位 */
  step: 0.25 | 0.5;
  n: number;
  req: number[];
  leadReq: number[];
  fixedCnt: number[];
  fixedLead: number[];
  fixedOpenSkill: boolean;
  fixedCloseSkill: boolean;
  openCount: number;
  closeCount: number;
}

interface EmpInfo {
  emp: Employee;
  ft: boolean;
  minHours: number;
  maxHours: number;
  maxDays: number;
  lead: boolean;
  openSkill: boolean;
  closeSkill: boolean;
  canOpen: boolean;
  canClose: boolean;
  capacity: number;
  /** 給的班（可上班時數），兼職公平分配的依據 */
  offered: number;
  pref: ShiftPreference;
}

interface Cell {
  i: number;
  d: number;
  cands: Cand[];
  index: Map<number, number>;
}

const key = (s: number, e: number) => Math.round(s * 2) * 1000 + Math.round(e * 2);
const ceilHalf = (h: number) => Math.ceil(h * 2 - 1e-9) / 2;
const floorHalf = (h: number) => Math.floor(h * 2 + 1e-9) / 2;
const clock = (h: number) => formatTime(h, 'clock');

export function autoSchedule(input: AutoScheduleInput): AutoScheduleResult {
  const { settings, weekStart, mode } = input;
  const rules = settings.auto;
  const dates = weekDates(weekStart);
  const distribution = dates.map((_, d) => input.distribution?.[d] ?? 'balanced');
  const rng = mulberry32(input.seed ?? 1);
  const hoursOf = (s: number, e: number) => e - s - autoBreak(e - s, settings);
  const emps = input.employees;
  const E = emps.length;
  const empIndex = new Map(emps.map((e, i) => [e.id, i]));

  // ---------- 每天的人力需求 ----------
  const specialOf = new Map((input.specialDays ?? []).map((s) => [s.date, s]));
  const days: DayInfo[] = dates.map((date, d) => {
    const bh = settings.businessHours[d];
    const special = specialOf.get(date);
    const step = staffingStep(input.entries.filter((e) => e.date === date), special);
    const { start, end, req } = staffingDemand(settings, d, special, step);
    const n = req.length;
    const closed = n === 0;
    const leadReq = req.map((_, k) => {
      const t = start + k * step;
      return rules.leadSkill && t >= bh.open && t < bh.close ? 1 : 0;
    });
    return {
      date,
      closed,
      open: closed ? 0 : bh.open,
      close: closed ? 0 : bh.close,
      start,
      end,
      step,
      n,
      req,
      leadReq,
      fixedCnt: new Array(n).fill(0),
      fixedLead: new Array(n).fill(0),
      fixedOpenSkill: false,
      fixedCloseSkill: false,
      openCount: rules.openCount[d],
      closeCount: rules.closeCount[d],
    };
  });

  const skillOf = (emp: Employee | null, skill: string) => !!skill && !!emp && emp.skills.includes(skill);

  const infos: EmpInfo[] = emps.map((emp) => {
    const lim = employeeLimits(emp, rules);
    if (emp.hireDate && emp.hireDate > dates[6]) lim.minHours = 0;
    return {
      emp,
      ft: emp.employmentType === 'FT',
      ...lim,
      lead: skillOf(emp, rules.leadSkill),
      openSkill: skillOf(emp, rules.openSkill),
      closeSkill: skillOf(emp, rules.closeSkill),
      canOpen: emp.canOpen,
      canClose: emp.canClose,
      capacity: 0,
      offered: 0,
      pref: emp.shiftPreference ?? 'normal',
    };
  });

  // ---------- 既有的班：保留、刪除或當作不能上班 ----------
  const fixed: (Shift | null)[][] = emps.map(() => new Array(7).fill(null));
  const outside = emps.map(() => new Map<number, Shift>());
  const blocked: boolean[][] = emps.map(() => new Array(7).fill(false));
  const replacedIds: number[] = [];
  const guestSlots = dates.map(() => new Map<string, Set<number>>());
  let supportHours = 0;

  const addFixedCoverage = (d: number, entry: Entry, emp: Employee | null) => {
    const day = days[d];
    if (day.closed) return;
    const s = entry.start!;
    const e = entry.end!;
    // 同一位外援若有多筆班，重疊的時段僅能算一人。
    let seen: Set<number> | undefined;
    if (entry.employeeId === null) {
      const name = entry.guestName ?? '';
      seen = guestSlots[d].get(name) ?? new Set<number>();
      guestSlots[d].set(name, seen);
    }
    // 與週班表一致，檢查每個時段的起點是否在 [s, e) 內。
    const i0 = Math.max(0, Math.ceil((s - day.start) / day.step - 1e-9));
    const i1 = Math.min(day.n, Math.ceil((e - day.start) / day.step - 1e-9));
    for (let k = i0; k < i1; k++) {
      if (seen?.has(k)) continue;
      seen?.add(k);
      day.fixedCnt[k]++;
      if (skillOf(emp, rules.leadSkill)) day.fixedLead[k]++;
    }
    if (i0 === 0 && i1 > 0 && skillOf(emp, rules.openSkill)) day.fixedOpenSkill = true;
    if (e >= day.end && i0 < day.n && skillOf(emp, rules.closeSkill)) day.fixedCloseSkill = true;
  };

  for (const entry of input.entries) {
    const i = entry.employeeId === null ? -1 : (empIndex.get(entry.employeeId) ?? -1);
    const d = diffDays(weekStart, entry.date);
    if (d < 0 || d > 6) {
      if (i >= 0 && isWorking(entry)) {
        outside[i].set(d, { s: entry.start!, e: entry.end!, h: 0, inStore: false });
      }
      continue;
    }
    const coverage = isInStore(entry) && !entry.training;
    if (i === -1) {
      // 支援人員或已停用的員工：一律保留，算入人力
      if (coverage) {
        addFixedCoverage(d, entry, null);
        supportHours += entryHours(entry, settings);
      }
      continue;
    }
    if (!isWorking(entry)) {
      blocked[i][d] = true;
      continue;
    }
    // id 為負數的是使用者自己排、還沒儲存的班，不會被取代
    if (mode === 'replace' && isPlain(entry) && entry.id > 0) {
      replacedIds.push(entry.id);
      continue;
    }
    const s = entry.start as number;
    const e = entry.end as number;
    fixed[i][d] = { s, e, h: entryHours(entry, settings), inStore: coverage, proposed: entry.id < 0 };
    if (coverage) addFixedCoverage(d, entry, emps[i]);
  }

  const fixedAt = (i: number, d: number) => d < 0 || d > 6 ? outside[i].get(d) ?? null : fixed[i][d];
  // 同一週中間補上一班，也可能把前後兩段連班接成超過六天。
  function adjacentDays(i: number, d: number, step: -1 | 1, read: typeof fixedAt) {
    let count = 0;
    while (count < MAX_CONSECUTIVE && read(i, d + step * (count + 1))) count++;
    return count;
  }

  function windowFor(info: EmpInfo, day: DayInfo) {
    const av = effectiveAvailability(info.emp.id, day.date, input.availability);
    if (av.kind === 'none' || (info.emp.hireDate && day.date < info.emp.hireDate)) return null;
    return av.kind === 'window' ? { start: av.from ?? 0, end: av.to ?? 30 } : { start: 0, end: 30 };
  }

  // 設定零準備時間時，第一／最後一個營業時段就是開店／收店班。
  const earliest = (info: EmpInfo, day: DayInfo) =>
    !info.canOpen && day.openCount > 0 ? Math.max(day.open, day.start + 0.5) : day.start;
  const latest = (info: EmpInfo, day: DayInfo) =>
    !info.canClose && day.closeCount > 0 ? Math.min(day.close, day.end - 0.5) : day.end;

  // ---------- 每格可選的班 ----------
  const cells: Cell[] = [];
  const cellAt: number[][] = emps.map(() => new Array(7).fill(-1));
  const cellsByDay: number[][] = dates.map(() => []);
  // 保留班不能移給別人，公平分配的起點不能低於已排時數。
  const fairMin = new Float64Array(E);
  for (let i = 0; i < E; i++) {
    const info = infos[i];
    const fixedHours = fixed[i].reduce((a, f) => a + (f ? f.h : 0), 0);
    const fixedDays = fixed[i].filter(Boolean).length;
    const perDayMax: number[] = [];
    for (let d = 0; d < 7; d++) {
      const day = days[d];
      // 給的班：已排的班照實計入；其他日子算當天最長可排的工時。
      // 每週天數、工時上限是排班的限制，不影響「給了多少班」。
      const kept = fixed[i][d];
      if (kept) {
        info.offered += kept.h;
        continue;
      }
      if (input.onlyDay !== undefined && d !== input.onlyDay) continue;
      if (day.closed || blocked[i][d]) continue;
      const window = windowFor(info, day);
      if (!window) continue;
      const before = fixedAt(i, d - 1);
      const after = fixedAt(i, d + 1);
      const ws = ceilHalf(Math.max(earliest(info, day), window.start, before ? before.e - 24 + MIN_REST : 0));
      const we = floorHalf(Math.min(latest(info, day), window.end, after ? 24 + after.s - MIN_REST : 30));
      const all: Cand[] = [];
      for (let s = ws; s <= 24 && s <= we - rules.minShiftHours + 1e-9; s += 0.5) {
        for (let e = s + ceilHalf(rules.minShiftHours); e <= Math.min(we, s + rules.maxShiftHours) + 1e-9; e += 0.5) {
          const h = hoursOf(s, e);
          if (h > 0) all.push({ s, e, h });
        }
      }
      if (!all.length) continue;
      info.offered += Math.max(...all.map((c) => c.h));
      if (fixedDays >= info.maxDays || fixedHours >= info.maxHours) continue;
      if (adjacentDays(i, d, -1, fixedAt) + adjacentDays(i, d, 1, fixedAt) >= MAX_CONSECUTIVE) continue;
      const cands = all.filter((c) => c.h + fixedHours <= info.maxHours + 1e-9);
      if (!cands.length) continue;
      const index = new Map(cands.map((c, k) => [key(c.s, c.e), k]));
      cellAt[i][d] = cells.length;
      cellsByDay[d].push(cells.length);
      cells.push({ i, d, cands, index });
      perDayMax.push(Math.max(...cands.map((c) => c.h)));
    }
    perDayMax.sort((a, b) => b - a);
    const free = perDayMax.slice(0, Math.max(0, info.maxDays - fixedDays)).reduce((a, b) => a + b, 0);
    info.capacity = Math.min(info.maxHours, fixedHours + free);
    fairMin[i] = Math.min(Math.max(info.minHours, fixedHours), info.capacity);
  }

  const toIdx = (list: EmployeePair[]) =>
    list
      .map((c) => [empIndex.get(c.a), empIndex.get(c.b)] as const)
      .filter((c): c is readonly [number, number] => c[0] !== undefined && c[1] !== undefined && c[0] !== c[1]);
  const conflicts = toIdx(rules.conflicts);
  const incompatible: number[][] = emps.map(() => []);
  for (const [a, b] of conflicts) {
    incompatible[a].push(b);
    incompatible[b].push(a);
  }
  /** together = 要一起上班（同一天、時間重疊）；否則 = 要一起休假（同一天休） */
  const pairs = [
    ...toIdx(rules.together).map(([a, b]) => ({ a, b, together: true })),
    ...toIdx(rules.offTogether).map(([a, b]) => ({ a, b, together: false })),
  ];

  // ---------- 狀態與分數 ----------
  const choice = new Int32Array(cells.length).fill(-1);

  const shiftAt = (i: number, d: number): Shift | null => {
    if (d < 0 || d > 6) return fixedAt(i, d);
    const c = cellAt[i][d];
    if (c >= 0) {
      const k = choice[c];
      if (k < 0) return null;
      const cand = cells[c].cands[k];
      return { s: cand.s, e: cand.e, h: cand.h, inStore: true };
    }
    return fixed[i][d];
  };

  // 跨午夜的班也可能與隔天的班重疊。
  function overlaps(sh: Cand | null, other: Shift | null, dayOffset = 0) {
    return !!sh && !!other && sh.s < other.e + 24 * dayOffset && other.s + 24 * dayOffset < sh.e;
  }

  function overnightClash(a: number, b: number, d: number) {
    return overlaps(shiftAt(a, d), shiftAt(b, d - 1), -1) || overlaps(shiftAt(b, d), shiftAt(a, d - 1), -1);
  }

  // 在整組換班完成後檢查每個新增的班，已保留的衝突則只列入提醒。
  function canPlace(cell: Cell, k: number) {
    const { i, d } = cell;
    const sh = cell.cands[k];
    const before = shiftAt(i, d - 1);
    const after = shiftAt(i, d + 1);
    if (before && 24 - before.e + sh.s < MIN_REST - 1e-9) return false;
    if (after && 24 - sh.e + after.s < MIN_REST - 1e-9) return false;
    if (adjacentDays(i, d, -1, shiftAt) + adjacentDays(i, d, 1, shiftAt) >= MAX_CONSECUTIVE) return false;
    for (const j of incompatible[i]) {
      if (overlaps(sh, shiftAt(j, d)) || overlaps(sh, shiftAt(j, d - 1), -1) || overlaps(sh, shiftAt(j, d + 1), 1)) return false;
    }
    return true;
  }

  const cntBuf = days.map((d) => new Array(d.n).fill(0));
  const leadBuf = days.map((d) => new Array(d.n).fill(0));

  /** 計算某天每個時段的人數（結果放在 cntBuf / leadBuf） */
  function countDay(d: number): { openOk: boolean; closeOk: boolean } {
    const day = days[d];
    const cnt = cntBuf[d];
    const lead = leadBuf[d];
    for (let k = 0; k < day.n; k++) {
      cnt[k] = day.fixedCnt[k];
      lead[k] = day.fixedLead[k];
    }
    let openOk = day.fixedOpenSkill;
    let closeOk = day.fixedCloseSkill;
    for (const c of cellsByDay[d]) {
      const k = choice[c];
      if (k < 0) continue;
      const cand = cells[c].cands[k];
      const info = infos[cells[c].i];
      const i0 = Math.round((cand.s - day.start) / day.step);
      const i1 = Math.round((cand.e - day.start) / day.step);
      for (let t = i0; t < i1; t++) {
        cnt[t]++;
        if (info.lead) lead[t]++;
      }
      if (i0 === 0 && info.openSkill) openOk = true;
      if (i1 === day.n && info.closeSkill) closeOk = true;
    }
    return { openOk, closeOk };
  }

  // 扣除固定人力後，只獎勵需求時數容得下的班數，避免為了多排人而刻意重疊。
  const spreadLimit = days.map((day) => {
    let hours = 0;
    for (let k = 0; k < day.n; k++) hours += Math.max(0, day.req[k] - day.fixedCnt[k]) * day.step;
    return Math.floor(hours / rules.minShiftHours);
  });

  function dayCost(d: number): number {
    const day = days[d];
    if (day.closed) return 0;
    const { openOk, closeOk } = countDay(d);
    const cnt = cntBuf[d];
    const lead = leadBuf[d];
    let cost = 0;
    for (let k = 0; k < day.n; k++) {
      const diff = cnt[k] - day.req[k];
      cost += diff < 0 ? -diff * W.SHORT : diff * W.OVER;
      if (day.leadReq[k] && lead[k] === 0) cost += W.LEAD;
    }
    // 人力及值班的權重以半小時計，開收店能力則按次計。
    cost *= day.step / 0.5;
    if (distribution[d] === 'spread') {
      let shifts = 0;
      for (const c of cellsByDay[d]) if (choice[c] >= 0) shifts++;
      cost -= Math.min(shifts, spreadLimit[d]) * (W.SPREAD + W.SHIFT);
    }
    if (rules.openSkill && day.openCount > 0 && !openOk) cost += W.SKILL;
    if (rules.closeSkill && day.closeCount > 0 && !closeOk) cost += W.SKILL;
    return cost;
  }

  const H = new Float64Array(E);
  const DY = new Int32Array(E);
  const OP = new Int32Array(E);
  const CL = new Int32Array(E);
  const WK = new Int32Array(E);

  function empCost(i: number): number {
    const info = infos[i];
    let hours = 0;
    let workDays = 0;
    let opens = 0;
    let closes = 0;
    let weekend = 0;
    let spread = false;
    let cost = 0;
    for (let d = 0; d < 7; d++) {
      const sh = shiftAt(i, d);
      if (!sh) continue;
      hours += sh.h;
      workDays++;
      if (cellAt[i][d] >= 0) {
        const preference = distribution[d];
        if (preference === 'spread') spread = true;
        cost += preference === 'compact' ? W.COMPACT : W.SHIFT;
      }
      if (sh.inStore && !days[d].closed) {
        if (days[d].openCount > 0 && sh.s <= days[d].start && sh.e > days[d].start) opens++;
        if (days[d].closeCount > 0 && sh.s < days[d].end && sh.e >= days[d].end) closes++;
      }
      if (d >= 5) weekend++;
    }
    // 優先讓本週還沒有班的人也能分到一班。
    if (spread && workDays === 1) cost -= 5;
    if (hours < info.minHours - 1e-9) cost += W.MIN * (info.minHours - hours);
    if (info.ft && hours > info.minHours) cost += W.FT_OVER * FT_OVER_SCALE[info.pref] * (hours - info.minHours);

    H[i] = hours;
    DY[i] = workDays;
    OP[i] = opens;
    CL[i] = closes;
    WK[i] = weekend;
    return cost;
  }

  const ptIdx = infos.map((info, i) => (!info.ft && cellAt[i].some((c) => c >= 0) ? i : -1)).filter((i) => i >= 0);
  const openIdx = infos.map((info, i) => (info.canOpen && cellAt[i].some((c) => c >= 0) ? i : -1)).filter((i) => i >= 0);
  const closeIdx = infos.map((info, i) => (info.canClose && cellAt[i].some((c) => c >= 0) ? i : -1)).filter((i) => i >= 0);
  const anyIdx = infos.map((_, i) => (cellAt[i].some((c) => c >= 0) ? i : -1)).filter((i) => i >= 0);

  /**
   * 兼職工時的公平值（立足點平等）：
   * 依每個人給的班按比例分配目前兼職的總工時（班多 2 倍、班少 0.5 倍），
   * 例如 A 給 3 天、B 給 7 天，共要排 6 天班時，大約是 A 2 天、B 4 天，而不是各 3 天。
   * 不超過各自上限、不低於各自下限，超出上限的部分再按比例分給其他人。
   */
  const shareWeight = new Float64Array(E);
  for (const i of ptIdx) shareWeight[i] = infos[i].offered * SHARE_WEIGHT[infos[i].pref];
  function fairTargets(): Map<number, number> {
    const targets = new Map<number, number>();
    if (!ptIdx.length) return targets;
    let total = 0;
    let hi = 0;
    for (const i of ptIdx) {
      total += H[i];
      hi = Math.max(hi, infos[i].capacity / shareWeight[i]);
    }
    const clamp = (L: number, i: number) => Math.min(Math.max(L * shareWeight[i], fairMin[i]), infos[i].capacity);
    let lo = 0;
    for (let it = 0; it < 30; it++) {
      const mid = (lo + hi) / 2;
      let sum = 0;
      for (const i of ptIdx) sum += clamp(mid, i);
      if (sum < total) lo = mid;
      else hi = mid;
    }
    for (const i of ptIdx) targets.set(i, clamp(hi, i));
    return targets;
  }

  function roleCost(idx: number[], counts: Int32Array, weight: number): number {
    let total = 0;
    let dayTotal = 0;
    for (const i of idx) {
      total += counts[i];
      dayTotal += DY[i];
    }
    if (!total || !dayTotal) return 0;
    let cost = 0;
    for (const i of idx) {
      const expected = (total * DY[i]) / dayTotal;
      cost += weight * (counts[i] - expected) ** 2;
    }
    return cost;
  }

  /**
   * 要一起上班／一起休假：
   * 兩人上班天數不同時，上班天數少的人，上班的日子要包含在另一人的上班日裡
   * （等於上班天數多的人休假時，另一人也休），所以只算 min(只有 A 上班的天數, 只有 B 上班的天數)。
   * 要一起上班時，兩人都上班的日子，時數較少的人整個班要在另一人的班內。
   */
  function pairStatus(p: (typeof pairs)[number]) {
    const aOnly: number[] = [];
    const bOnly: number[] = [];
    const partial: number[] = [];
    let missHours = 0;
    for (let d = 0; d < 7; d++) {
      const sa = shiftAt(p.a, d);
      const sb = shiftAt(p.b, d);
      const wa = !!sa && (!p.together || sa.inStore);
      const wb = !!sb && (!p.together || sb.inStore);
      if (wa && !wb) aOnly.push(d);
      else if (wb && !wa) bOnly.push(d);
      else if (wa && wb && p.together && sa && sb) {
        const overlap = Math.max(0, Math.min(sa.e, sb.e) - Math.max(sa.s, sb.s));
        const miss = Math.min(sa.e - sa.s, sb.e - sb.s) - overlap;
        if (miss > 1e-9) {
          missHours += miss;
          partial.push(d);
        }
      }
    }
    return { aOnly, bOnly, partial, missHours };
  }

  function pairCost(): number {
    let cost = 0;
    for (const p of pairs) {
      const st = pairStatus(p);
      cost += W.PAIR * Math.min(st.aOnly.length, st.bOnly.length) + W.PAIR_TIME * st.missHours;
    }
    return cost;
  }

  // 集中日容許較大的工時差距，否則公平工時的平方差會迫使完整班拆成短班。
  const fairWeights = cellAt.map((week) => {
    const available = week.filter((c) => c >= 0);
    const compact = available.filter((c) => distribution[cells[c].d] === 'compact').length;
    return W.FAIR * (1 - 0.85 * compact / Math.max(1, available.length));
  });

  function globalCost(): number {
    let cost = pairs.length ? pairCost() : 0;
    for (const [i, target] of fairTargets()) cost += fairWeights[i] * (H[i] - target) ** 2;
    cost += roleCost(openIdx, OP, W.ROLE);
    cost += roleCost(closeIdx, CL, W.ROLE);
    cost += roleCost(anyIdx, WK, W.WEEKEND);
    return cost;
  }

  const dayCosts = days.map((_, d) => dayCost(d));
  const empCosts = emps.map((_, i) => empCost(i));
  let glob = globalCost();
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  let total = sum(dayCosts) + sum(empCosts) + glob;
  let best = total;
  const bestChoice = Int32Array.from(choice);

  // ---------- 嘗試一組變更 ----------
  let temperature = 0;
  function attempt(changes: [number, number][]): boolean {
    if (!changes.length) return false;
    const old = changes.map(([c]) => choice[c]);
    if (changes.every(([, k], j) => old[j] === k)) return false;
    for (const [c, k] of changes) choice[c] = k;
    if (changes.some(([c, k]) => k >= 0 && !canPlace(cells[c], k))) {
      changes.forEach(([c], j) => (choice[c] = old[j]));
      return false;
    }
    const dSet = new Set<number>();
    const iSet = new Set<number>();
    for (const [c] of changes) {
      dSet.add(cells[c].d);
      iSet.add(cells[c].i);
    }
    const oldDay = new Map<number, number>();
    const oldEmp = new Map<number, [number, number, number, number, number, number]>();
    for (const d of dSet) oldDay.set(d, dayCosts[d]);
    for (const i of iSet) oldEmp.set(i, [empCosts[i], H[i], DY[i], OP[i], CL[i], WK[i]]);
    const oldGlob = glob;

    let delta = 0;
    for (const d of dSet) {
      const v = dayCost(d);
      delta += v - dayCosts[d];
      dayCosts[d] = v;
    }
    let overLimit = false;
    for (const i of iSet) {
      const v = empCost(i);
      delta += v - empCosts[i];
      empCosts[i] = v;
      if (H[i] > infos[i].maxHours + 1e-9 || DY[i] > infos[i].maxDays) overLimit = true;
    }
    if (!overLimit) {
      glob = globalCost();
      delta += glob - oldGlob;
    }

    if (!overLimit && (delta <= 0 || (temperature > 0 && rng() < Math.exp(-delta / temperature)))) {
      total += delta;
      if (total < best - 1e-9) {
        best = total;
        bestChoice.set(choice);
      }
      return true;
    }
    changes.forEach(([c], j) => (choice[c] = old[j]));
    for (const [d, v] of oldDay) dayCosts[d] = v;
    for (const [i, [v, h, dy, op, cl, wk]] of oldEmp) {
      empCosts[i] = v;
      H[i] = h;
      DY[i] = dy;
      OP[i] = op;
      CL[i] = cl;
      WK[i] = wk;
    }
    glob = oldGlob;
    return false;
  }

  const pick = <T,>(arr: T[]): T => arr[Math.floor(rng() * arr.length)];

  // ---------- 各種調整方式 ----------
  function moveReassign(): [number, number][] {
    const c = Math.floor(rng() * cells.length);
    if (choice[c] >= 0 && rng() < 0.3) return [[c, -1]];
    return [[c, Math.floor(rng() * cells[c].cands.length)]];
  }

  const TWEAKS: [number, number][] = [
    [-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5], [-1, 0], [1, 0], [0, -1], [0, 1],
    [-0.5, -0.5], [0.5, 0.5], [-1, -1], [1, 1],
  ];
  function moveTweak(): [number, number][] {
    const c = Math.floor(rng() * cells.length);
    const k = choice[c];
    if (k < 0) return [];
    const cand = cells[c].cands[k];
    const [ds, de] = pick(TWEAKS);
    const nk = cells[c].index.get(key(cand.s + ds, cand.e + de));
    return nk === undefined ? [] : [[c, nk]];
  }

  function moveSwap(): [number, number][] {
    const d = Math.floor(rng() * 7);
    const list = cellsByDay[d];
    if (list.length < 2) return [];
    const a = pick(list);
    const b = pick(list);
    if (a === b || (choice[a] < 0 && choice[b] < 0)) return [];
    const ka = choice[a];
    const kb = choice[b];
    const toB = ka < 0 ? -1 : cells[b].index.get(key(cells[a].cands[ka].s, cells[a].cands[ka].e));
    const toA = kb < 0 ? -1 : cells[a].index.get(key(cells[b].cands[kb].s, cells[b].cands[kb].e));
    if (toA === undefined || toB === undefined) return [];
    return [
      [a, toA],
      [b, toB],
    ];
  }

  function moveDay(): [number, number][] {
    const c1 = Math.floor(rng() * cells.length);
    if (choice[c1] < 0) return [];
    const { i } = cells[c1];
    const others = cellAt[i].filter((c) => c >= 0 && c !== c1 && choice[c] < 0);
    if (!others.length) return [];
    const c2 = pick(others);
    const cand = cells[c1].cands[choice[c1]];
    const k2 = cells[c2].index.get(key(cand.s, cand.e)) ?? Math.floor(rng() * cells[c2].cands.length);
    return [
      [c1, -1],
      [c2, k2],
    ];
  }

  // 一次交接兩段，避免搜尋時先拆班造成缺人。候選班已檢查長度與可上班時間。
  function moveSplit(c: number): [number, number][] {
    const { d, cands, index } = cells[c];
    const { s, e } = cands[choice[c]];
    const others = cellsByDay[d].filter((other) => choice[other] < 0);
    if (!others.length) return [];
    const other = pick(others);
    const cut = s + 0.5 * Math.floor(e - s);
    const first = rng() < 0.5;
    const a = index.get(first ? key(s, cut) : key(cut, e));
    const b = cells[other].index.get(first ? key(cut, e) : key(s, cut));
    return a === undefined || b === undefined ? [] : [[c, a], [other, b]];
  }

  /** 同一天相鄰或重疊的兩個班，合併成一個人的班（避免同一個時段被切成兩個短班） */
  function moveMergeOrSplit(c1 = Math.floor(rng() * cells.length)): [number, number][] {
    if (choice[c1] < 0) return [];
    const a = cells[c1].cands[choice[c1]];
    if (distribution[cells[c1].d] === 'spread' && a.e - a.s >= 2 * rules.minShiftHours && rng() < 0.7) {
      return moveSplit(c1);
    }
    const others = cellsByDay[cells[c1].d].filter((c) => {
      if (c === c1 || choice[c] < 0) return false;
      const b = cells[c].cands[choice[c]];
      return b.s <= a.e + 1e-9 && a.s <= b.e + 1e-9;
    });
    if (!others.length) return [];
    const c2 = pick(others);
    const b = cells[c2].cands[choice[c2]];
    const k = cells[c1].index.get(key(Math.min(a.s, b.s), Math.max(a.e, b.e)));
    return k === undefined ? [] : [
      [c1, k],
      [c2, -1],
    ];
  }

  /** 找一個人力不足的時段，挑一位當天休息的人補上 */
  function moveFix(): [number, number][] {
    const d = Math.floor(rng() * 7);
    const day = days[d];
    if (day.closed || !cellsByDay[d].length) return [];
    const { openOk, closeOk } = countDay(d);
    const gaps: number[] = [];
    for (let k = 0; k < day.n; k++) {
      if (cntBuf[d][k] < day.req[k] || (day.leadReq[k] && leadBuf[d][k] === 0)) gaps.push(k);
    }
    const needOpen = rules.openSkill && day.openCount > 0 && !openOk;
    const needClose = rules.closeSkill && day.closeCount > 0 && !closeOk;
    if (!gaps.length && !needOpen && !needClose) return [];
    const r = rng();
    if (needOpen && (r < 0.3 || !gaps.length)) return fillWith(d, (c) => c.s === day.start, (i) => infos[i].openSkill);
    if (needClose && (r < 0.6 || !gaps.length)) return fillWith(d, (c) => c.e === day.end, (i) => infos[i].closeSkill);
    const k = pick(gaps);
    const t = day.start + k * day.step;
    const needLead = day.leadReq[k] && leadBuf[d][k] === 0;
    return fillWith(d, (c) => c.s <= t + 1e-9 && c.e > t + 1e-9, needLead && rng() < 0.7 ? (i) => infos[i].lead : () => true);
  }

  function fillWith(d: number, fits: (c: Cand) => boolean, who: (i: number) => boolean): [number, number][] {
    const options = cellsByDay[d].filter((c) => who(cells[c].i) && (choice[c] < 0 || rng() < 0.3));
    if (!options.length) return [];
    const c = pick(options);
    const ks: number[] = [];
    cells[c].cands.forEach((cand, k) => fits(cand) && ks.push(k));
    return ks.length ? [[c, pick(ks)]] : [];
  }

  /** 一起調整一組「要一起上班／一起休假」的人當天的班（優先挑沒對齊的日子） */
  function movePair(): [number, number][] {
    const p = pick(pairs);
    let d = Math.floor(rng() * 7);
    if (rng() < 0.7) {
      const st = pairStatus(p);
      const bad = [...st.aOnly, ...st.bOnly, ...st.partial];
      if (bad.length) d = pick(bad);
    }
    return pairChanges(p, d, rng() < 0.4 ? 'off' : 'on');
  }

  function pairChanges(p: (typeof pairs)[number], d: number, how: 'off' | 'on' | 'toA' | 'toB'): [number, number][] {
    const ca = cellAt[p.a][d];
    const cb = cellAt[p.b][d];
    if (ca < 0 && cb < 0) return [];
    if (how === 'off') {
      // 兩人都休
      const out: [number, number][] = [];
      if (ca >= 0) out.push([ca, -1]);
      if (cb >= 0) out.push([cb, -1]);
      return out;
    }
    // 兩人都上班：以其中一人的班為準，另一人排同一個班或被包含／包含的班
    const sa = shiftAt(p.a, d);
    const sb = shiftAt(p.b, d);
    const ref = how === 'toA' ? sa : how === 'toB' ? sb : rng() < 0.5 ? (sa ?? sb) : (sb ?? sa);
    if ((how === 'toA' || how === 'toB') && !ref) return [];
    const out: [number, number][] = [];
    for (const c of how === 'toA' ? [cb] : how === 'toB' ? [ca] : [ca, cb]) {
      if (c < 0) continue;
      const cands = cells[c].cands;
      if (!ref) {
        out.push([c, choice[c] >= 0 ? choice[c] : Math.floor(rng() * cands.length)]);
        continue;
      }
      const same = cells[c].index.get(key(ref.s, ref.e));
      if (same !== undefined && (how !== 'on' || rng() < 0.6)) {
        out.push([c, same]);
        continue;
      }
      const nested: number[] = [];
      cands.forEach((x, k) => {
        if ((x.s >= ref.s - 1e-9 && x.e <= ref.e + 1e-9) || (x.s <= ref.s + 1e-9 && x.e >= ref.e - 1e-9)) nested.push(k);
      });
      out.push([c, nested.length ? pick(nested) : (same ?? Math.floor(rng() * cands.length))]);
    }
    return out;
  }

  // ---------- 模擬退火 ----------
  const timeLimit = input.timeLimitMs ?? 1500;
  const maxIter = input.maxIterations ?? Number.POSITIVE_INFINITY;
  const started = Date.now();
  const T0 = 25;
  const T1 = 0.2;
  let iterations = 0;
  if (cells.length && !input.evaluateOnly) {
    for (;;) {
      const progress = Number.isFinite(maxIter) ? iterations / maxIter : (Date.now() - started) / timeLimit;
      if (progress >= 1 || Date.now() - started > timeLimit) break;
      temperature = T0 * Math.pow(T1 / T0, progress);
      const r = rng();
      const changes =
        pairs.length && rng() < 0.12
          ? movePair()
          : r < 0.25
            ? moveFix()
            : r < 0.5
              ? moveReassign()
              : r < 0.75
                ? moveTweak()
                : r < 0.88
                  ? moveSwap()
                  : r < 0.94
                    ? moveDay()
                    : moveMergeOrSplit();
      attempt(changes);
      iterations++;
    }

    // 最後逐格微調，直到沒有更好的改法
    choice.set(bestChoice);
    days.forEach((_, d) => (dayCosts[d] = dayCost(d)));
    emps.forEach((_, i) => (empCosts[i] = empCost(i)));
    glob = globalCost();
    total = sum(dayCosts) + sum(empCosts) + glob;
    best = total;
    temperature = 0;
    for (let round = 0; round < 20; round++) {
      let improved = false;
      for (let c = 0; c < cells.length; c++) {
        const k = choice[c];
        const tries: number[] = [-1];
        if (k >= 0) {
          const cand = cells[c].cands[k];
          for (const [ds, de] of TWEAKS) {
            const nk = cells[c].index.get(key(cand.s + ds, cand.e + de));
            if (nk !== undefined) tries.push(nk);
          }
        }
        for (const nk of tries) if (nk !== choice[c] && attempt([[c, nk]])) improved = true;
        if (choice[c] >= 0 && attempt(moveMergeOrSplit(c))) improved = true;
      }
      // 一起上班／一起休假：兩人同時調整
      for (const p of pairs) {
        for (let d = 0; d < 7; d++) {
          for (const how of ['off', 'toA', 'toB'] as const) if (attempt(pairChanges(p, d, how))) improved = true;
        }
      }
      if (!improved) break;
    }
    bestChoice.set(choice);
  }

  // ---------- 結果 ----------
  choice.set(bestChoice);
  days.forEach((_, d) => (dayCosts[d] = dayCost(d)));
  emps.forEach((_, i) => (empCosts[i] = empCost(i)));
  glob = globalCost();
  const score = sum(dayCosts) + sum(empCosts) + glob;

  const shifts: ProposedShift[] = [];
  cells.forEach((cell, c) => {
    const k = choice[c];
    if (k < 0) return;
    const cand = cell.cands[k];
    shifts.push({ employeeId: emps[cell.i].id, date: days[cell.d].date, start: cand.s, end: cand.e });
  });

  const issues: AutoIssue[] = [];
  const name = (i: number) => emps[i].nameEn || emps[i].nameZh;
  let totalHours = supportHours;

  days.forEach((day, d) => {
    for (const [a, b] of conflicts) {
      // 跨日衝突列在後一日；若後一日為下週一，列在本週日。
      if (overlaps(shiftAt(a, d), shiftAt(b, d)) || overnightClash(a, b, d) || (d === 6 && overnightClash(a, b, 7))) {
        issues.push({ level: 'error', date: day.date, employeeId: null, message: `${name(a)} 和 ${name(b)} 被排在同一時段` });
      }
    }
    if (day.closed) return;
    const { openOk, closeOk } = countDay(d);
    const cnt = cntBuf[d];
    // 可上班人數（不考慮其他限制），用來說明為什麼排不滿
    const possible = new Array(day.n).fill(0);
    for (let k = 0; k < day.n; k++) {
      const t = day.start + k * day.step;
      possible[k] = day.fixedCnt[k];
      for (const c of cellsByDay[d]) if (cells[c].cands.some((cand) => cand.s <= t && cand.e > t)) possible[k]++;
    }
    const ranges: { from: number; to: number; need: number; have: number; possible: number; zone: string }[] = [];
    for (let k = 0; k < day.n; k++) {
      if (cnt[k] >= day.req[k]) continue;
      const t = day.start + k * day.step;
      const zone = t < day.open ? '開店' : t >= day.close ? '收店' : '營業';
      const last = ranges[ranges.length - 1];
      if (last && last.to === t && last.zone === zone && last.need === day.req[k] && last.have === cnt[k]) {
        last.to = t + day.step;
        last.possible = Math.min(last.possible, possible[k]);
      } else ranges.push({ from: t, to: t + day.step, need: day.req[k], have: cnt[k], possible: possible[k], zone });
    }
    for (const r of ranges) {
      const hint = r.possible < r.need ? `（這段時間只有 ${r.possible} 人可以上班）` : '';
      const label = r.zone === '營業' ? '' : `${r.zone} `;
      issues.push({
        level: 'error',
        date: day.date,
        employeeId: null,
        message: `${label}${clock(r.from)}–${clock(r.to)} 需要 ${r.need} 人，只排到 ${r.have} 人${hint}`,
      });
    }
    if (rules.openSkill && day.openCount > 0 && !openOk) {
      issues.push({ level: 'error', date: day.date, employeeId: null, message: `開店人員中沒有具備「${rules.openSkill}」的人` });
    }
    if (rules.closeSkill && day.closeCount > 0 && !closeOk) {
      issues.push({ level: 'error', date: day.date, employeeId: null, message: `收店人員中沒有具備「${rules.closeSkill}」的人` });
    }
    if (rules.leadSkill) {
      let from = -1;
      for (let k = 0; k <= day.n; k++) {
        const missing = k < day.n && day.leadReq[k] && leadBuf[d][k] === 0;
        if (missing && from < 0) from = k;
        if (!missing && from >= 0) {
          issues.push({
            level: 'warn',
            date: day.date,
            employeeId: null,
            message: `${clock(day.start + from * day.step)}–${clock(day.start + k * day.step)} 沒有具備「${rules.leadSkill}」的人在場`,
          });
          from = -1;
        }
      }
    }
  });

  for (const p of pairs) {
    const st = pairStatus(p);
    // 上班天數少的一方多出來的日子才算沒對齊
    const [extra, who, other] = st.aOnly.length <= st.bOnly.length ? [st.aOnly, p.a, p.b] : [st.bOnly, p.b, p.a];
    if (st.aOnly.length && st.bOnly.length) {
      for (const d of extra) {
        issues.push({
          level: 'error',
          date: days[d].date,
          employeeId: null,
          message: p.together
            ? `${name(who)} 和 ${name(other)} 要一起上班，但這天只排了 ${name(who)}`
            : `${name(who)} 和 ${name(other)} 要一起休假，但這天 ${name(other)} 休、${name(who)} 上班`,
        });
      }
    }
    for (const d of st.partial) {
      issues.push({
        level: 'warn',
        date: days[d].date,
        employeeId: null,
        message: `${name(p.a)} 和 ${name(p.b)} 要一起上班，但上班時間沒有完全重疊`,
      });
    }
  }

  function checkFixed(info: EmpInfo, i: number, d: number, sh: Shift) {
    const day = days[d];
    const issue = (message: string, level: AutoIssue['level'] = 'error') =>
      issues.push({ level, date: day.date, employeeId: info.emp.id, message: message.replace('保留班', sh.proposed ? '這個班' : '保留班') });
    if (sh.proposed) {
      const span = sh.e - sh.s;
      if (span < rules.minShiftHours - 1e-9 || span > rules.maxShiftHours + 1e-9) {
        issue(`這個班 ${formatHours(span)} 小時，不在每班 ${rules.minShiftHours}–${rules.maxShiftHours} 小時內`, 'warn');
      }
    }
    const window = windowFor(info, day);
    if (info.emp.hireDate && day.date < info.emp.hireDate) issue('保留班早於到職日');
    else if (!window || sh.s < window.start || sh.e > window.end) issue('保留班不在可上班時間內');
    if (sh.inStore && !day.closed) {
      if (!info.canOpen && day.openCount > 0 && sh.s < earliest(info, day)) issue('保留班與不能開店的設定衝突');
      if (!info.canClose && day.closeCount > 0 && sh.e > latest(info, day)) issue('保留班與不能收店的設定衝突');
    }
    const before = fixedAt(i, d - 1);
    const after = fixedAt(i, d + 1);
    const checkRest = (rest: number, label: string) => {
      if (rest < 0) issue(`保留班與${label}重疊 ${-rest} 小時`);
      else if (rest < MIN_REST - 1e-9) issue(`保留班與${label}間隔 ${rest} 小時，少於 ${MIN_REST} 小時`);
    };
    if (before) checkRest(24 - before.e + sh.s, '前一班');
    if (d === 6 && after) checkRest(24 - sh.e + after.s, '下週一');
    if ((d === 6 || !after) && adjacentDays(i, d, -1, fixedAt) + adjacentDays(i, d, 1, fixedAt) >= MAX_CONSECUTIVE) {
      issue(`保留班造成連續上班超過 ${MAX_CONSECUTIVE} 天`);
    }
  }

  const fair = fairTargets();
  const round1 = (h: number) => Math.round(h * 10) / 10;
  const stats: AutoEmployeeStat[] = infos.map((info, i) => {
    for (let d = 0; d < 7; d++) {
      const sh = shiftAt(i, d);
      if (sh?.inStore) totalHours += sh.h;
      const kept = fixed[i][d];
      if (kept) checkFixed(info, i, d, kept);
    }
    if (H[i] < info.minHours - 1e-9) {
      const why = info.capacity < info.minHours - 1e-9 ? '（可上班的時間不夠）' : '';
      issues.push({ level: 'warn', date: null, employeeId: info.emp.id, message: `最低工時 ${info.minHours} 小時，只排到 ${H[i]} 小時${why}` });
    }
    if (H[i] > info.maxHours + 1e-9) {
      issues.push({ level: 'error', date: null, employeeId: info.emp.id, message: `超過最高工時 ${info.maxHours} 小時（排了 ${H[i]} 小時）` });
    }
    if (DY[i] > info.maxDays) {
      issues.push({ level: 'error', date: null, employeeId: info.emp.id, message: `每週最多 ${info.maxDays} 天，排了 ${DY[i]} 天` });
    }
    return {
      employeeId: info.emp.id,
      hours: H[i],
      minHours: info.minHours,
      maxHours: info.maxHours,
      days: DY[i],
      maxDays: info.maxDays,
      opens: OP[i],
      closes: CL[i],
      weekendDays: WK[i],
      capacity: info.capacity,
      offeredHours: round1(info.offered),
      fairHours: fair.has(i) ? round1(fair.get(i)!) : null,
      shiftPreference: info.pref,
    };
  });

  return { shifts, replacedIds, issues, employees: stats, totalHours, iterations, score: Math.round(score) };
}

/** 一般的班（可以被自動排班取代）：在本店、不是教育訓練 */
export function isPlain(e: Entry): boolean {
  return isInStore(e) && !e.training;
}
