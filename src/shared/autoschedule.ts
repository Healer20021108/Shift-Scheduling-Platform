/**
 * 自動排班
 *
 * 作法：把「每位員工每一天」當成一格，每格可以是休息或某一個班（上下班時間以 30 分鐘為單位）。
 * 所有規則換算成分數（違反越嚴重分數越高），再用模擬退火（simulated annealing）
 * 反覆嘗試調整班表，留下分數最低的版本。
 *
 * 一定要遵守（直接限制可選的班）：可上班時間、畫休／排休／請假、不能開店／收店、最短／最長班。
 * 幾乎一定要遵守（分數極高）：工時上限、每週天數上限、兩班間隔 11 小時、連續上班不超過 6 天、不能同班的人。
 * 盡量滿足：開店／收店人數與能力、各時段人力（含特殊日加開的人力）、值班能力、最低工時、要一起上班／一起休假的人。
 * 公平：兼職工時盡量平均（在各自上限內），開店、收店、週末班依上班天數平均分配。
 */
import { autoBreak, isInStore, isWorking, specialMin } from './calc';
import { addDays, weekDates } from './dates';
import { formatTime } from './time';
import {
  ALL_DAY,
  type AutoRules,
  type Availability,
  type DayAvailability,
  type Employee,
  type EmployeePair,
  type Entry,
  type SpecialDay,
  type StoreSettings,
} from './types';

export interface AutoScheduleInput {
  weekStart: string;
  settings: StoreSettings;
  /** 要排班的員工（在職） */
  employees: Employee[];
  /** 至少包含 weekStart 前 7 天到後 7 天的班表 */
  entries: Entry[];
  /** 本週各天的可上班時間（沒設定的日子代表全天可以） */
  availability: Availability[];
  /** 本週的特殊日（過年過節、活動），有設定人數時會提高那天的人力需求 */
  specialDays?: SpecialDay[];
  /** keep：保留本週已排的班，只排空白；replace：重排本週一般班（保留畫休、外派、訓練、支援人員） */
  mode: 'keep' | 'replace';
  seed?: number;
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
}

export interface AutoScheduleResult {
  shifts: ProposedShift[];
  /** replace 模式下要刪除的既有班 */
  replacedIds: number[];
  issues: AutoIssue[];
  employees: AutoEmployeeStat[];
  /** 本週在店總工時（含保留的班與支援人員） */
  totalHours: number;
  iterations: number;
  score: number;
}

const W = {
  SHORT: 100, // 每缺 1 人 × 30 分鐘
  OVER: 3, // 每多 1 人 × 30 分鐘
  LEAD: 40, // 每 30 分鐘沒有值班能力的人
  SKILL: 250, // 開店／收店缺少指定能力
  HARD: 5000, // 工時上限、天數上限、休息間隔、連續上班、不能同班
  MIN: 30, // 每少 1 小時最低工時
  FT_OVER: 4, // 正職每多 1 小時（加班）
  SHIFT: 5, // 每多一個班（偏好較少、較完整的班）
  FAIR: 1.5, // 兼職工時與公平值差距（平方）
  ROLE: 4, // 開店／收店次數與公平值差距（平方）
  WEEKEND: 2, // 週末班次數與公平值差距（平方）
  PAIR: 250, // 要一起上班／一起休假，每一天沒對齊
  PAIR_TIME: 50, // 要一起上班，時數較少的人每 1 小時不在另一人的班內
};

export const MIN_REST = 11;
export const MAX_CONSECUTIVE = 6;

export function employeeLimits(emp: Employee, rules: AutoRules) {
  const ft = emp.employmentType === 'FT';
  return {
    minHours: emp.minWeeklyHours ?? (ft ? rules.ftMinHours : 0),
    maxHours: emp.maxWeeklyHours ?? (ft ? rules.ftMaxHours : rules.ptMaxHours),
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
  const rng = mulberry32(input.seed ?? 1);
  const hoursOf = (s: number, e: number) => e - s - autoBreak(e - s, settings);
  const emps = input.employees;
  const E = emps.length;
  const empIndex = new Map(emps.map((e, i) => [e.id, i]));
  const inWeek = new Set(dates);

  // ---------- 每天的人力需求 ----------
  const specialOf = new Map((input.specialDays ?? []).map((s) => [s.date, s]));
  const days: DayInfo[] = dates.map((date, d) => {
    const bh = settings.businessHours[d];
    const closed = !bh || bh.closed || bh.close <= bh.open;
    const start = closed ? 0 : bh.open - rules.openPrep;
    const end = closed ? 0 : bh.close + rules.closeAfter;
    const n = closed ? 0 : Math.round((end - start) * 2);
    const req: number[] = [];
    const leadReq: number[] = [];
    for (let k = 0; k < n; k++) {
      const t = start + k / 2;
      let r: number;
      if (t < bh.open) r = rules.openCount[d];
      else if (t >= bh.close) r = rules.closeCount[d];
      else {
        r = settings.minStaff;
        for (const p of rules.peaks) if (p.days.includes(d) && t >= p.from - 1e-9 && t < p.to - 1e-9) r = Math.max(r, p.min);
        r = Math.max(r, specialMin(specialOf.get(date), t, bh.open, bh.close));
      }
      if (k === 0) r = Math.max(r, rules.openCount[d]);
      if (k === n - 1) r = Math.max(r, rules.closeCount[d]);
      req.push(r);
      leadReq.push(rules.leadSkill && t >= bh.open && t < bh.close ? 1 : 0);
    }
    return {
      date,
      closed,
      open: closed ? 0 : bh.open,
      close: closed ? 0 : bh.close,
      start,
      end,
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
    };
  });

  // ---------- 既有的班：保留、刪除或當作不能上班 ----------
  const fixed: (Shift | null)[][] = emps.map(() => new Array(7).fill(null));
  const blocked: boolean[][] = emps.map(() => new Array(7).fill(false));
  const replacedIds: number[] = [];

  const addFixedCoverage = (d: number, s: number, e: number, emp: Employee | null) => {
    const day = days[d];
    if (day.closed) return;
    const i0 = Math.max(0, Math.round((s - day.start) * 2));
    const i1 = Math.min(day.n, Math.round((e - day.start) * 2));
    for (let k = i0; k < i1; k++) {
      day.fixedCnt[k]++;
      if (skillOf(emp, rules.leadSkill)) day.fixedLead[k]++;
    }
    if (i0 === 0 && i1 > 0 && skillOf(emp, rules.openSkill)) day.fixedOpenSkill = true;
    if (i1 === day.n && i0 < day.n && skillOf(emp, rules.closeSkill)) day.fixedCloseSkill = true;
  };

  for (const entry of input.entries) {
    if (!inWeek.has(entry.date)) continue;
    const d = dates.indexOf(entry.date);
    const i = entry.employeeId === null ? -1 : (empIndex.get(entry.employeeId) ?? -1);
    const coverage = isInStore(entry) && !entry.training;
    if (i === -1) {
      // 支援人員或已停用的員工：一律保留，算入人力
      if (coverage) addFixedCoverage(d, entry.start as number, entry.end as number, null);
      continue;
    }
    if (!isWorking(entry)) {
      blocked[i][d] = true;
      continue;
    }
    if (mode === 'replace' && isPlain(entry)) {
      replacedIds.push(entry.id);
      continue;
    }
    const s = entry.start as number;
    const e = entry.end as number;
    fixed[i][d] = { s, e, h: e - s - (entry.breakHours ?? autoBreak(e - s, settings)), inStore: coverage };
    if (coverage) addFixedCoverage(d, s, e, emps[i]);
  }

  // 前一週（判斷連續上班與休息間隔）與下週一
  const prev: (Shift | null)[][] = emps.map(() => new Array(7).fill(null));
  const nextMon: (Shift | null)[] = emps.map(() => null);
  for (const entry of input.entries) {
    if (entry.employeeId === null || !isWorking(entry)) continue;
    const i = empIndex.get(entry.employeeId);
    if (i === undefined) continue;
    const s = entry.start as number;
    const e = entry.end as number;
    const sh = { s, e, h: e - s, inStore: false };
    for (let k = 1; k <= 7; k++) if (entry.date === addDays(weekStart, -k)) prev[i][7 - k] = sh;
    if (entry.date === addDays(weekStart, 7)) nextMon[i] = sh;
  }

  // ---------- 每格可選的班 ----------
  const cells: Cell[] = [];
  const cellAt: number[][] = emps.map(() => new Array(7).fill(-1));
  const cellsByDay: number[][] = dates.map(() => []);
  for (let i = 0; i < E; i++) {
    const info = infos[i];
    const perDayMax: number[] = [];
    for (let d = 0; d < 7; d++) {
      const day = days[d];
      if (day.closed || blocked[i][d] || fixed[i][d]) continue;
      const av = effectiveAvailability(info.emp.id, day.date, input.availability);
      if (av.kind === 'none') continue;
      let ws = day.start;
      let we = day.end;
      if (av.kind === 'window') {
        if (av.from !== null) ws = Math.max(ws, ceilHalf(av.from));
        if (av.to !== null) we = Math.min(we, floorHalf(av.to));
      }
      if (!info.canOpen) ws = Math.max(ws, day.open);
      if (!info.canClose) we = Math.min(we, day.close);
      const cands: Cand[] = [];
      for (let s = ws; s <= we - rules.minShiftHours + 1e-9; s += 0.5) {
        for (let e = s + rules.minShiftHours; e <= Math.min(we, s + rules.maxShiftHours) + 1e-9; e += 0.5) {
          cands.push({ s, e, h: hoursOf(s, e) });
        }
      }
      if (!cands.length) continue;
      const index = new Map(cands.map((c, k) => [key(c.s, c.e), k]));
      cellAt[i][d] = cells.length;
      cellsByDay[d].push(cells.length);
      cells.push({ i, d, cands, index });
      perDayMax.push(Math.max(...cands.map((c) => c.h)));
    }
    const fixedHours = fixed[i].reduce((a, f) => a + (f ? f.h : 0), 0);
    const fixedDays = fixed[i].filter(Boolean).length;
    perDayMax.sort((a, b) => b - a);
    const free = perDayMax.slice(0, Math.max(0, info.maxDays - fixedDays)).reduce((a, b) => a + b, 0);
    info.capacity = Math.min(info.maxHours, fixedHours + free);
  }

  const toIdx = (list: EmployeePair[]) =>
    list
      .map((c) => [empIndex.get(c.a), empIndex.get(c.b)] as const)
      .filter((c): c is readonly [number, number] => c[0] !== undefined && c[1] !== undefined && c[0] !== c[1]);
  const conflicts = toIdx(rules.conflicts);
  /** together = 要一起上班（同一天、時間重疊）；否則 = 要一起休假（同一天休） */
  const pairs = [
    ...toIdx(rules.together).map(([a, b]) => ({ a, b, together: true })),
    ...toIdx(rules.offTogether).map(([a, b]) => ({ a, b, together: false })),
  ];

  // ---------- 狀態與分數 ----------
  const choice = new Int32Array(cells.length).fill(-1);

  const shiftAt = (i: number, d: number): Shift | null => {
    const c = cellAt[i][d];
    if (c >= 0) {
      const k = choice[c];
      if (k < 0) return null;
      const cand = cells[c].cands[k];
      return { s: cand.s, e: cand.e, h: cand.h, inStore: true };
    }
    return fixed[i][d];
  };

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
      const i0 = Math.round((cand.s - day.start) * 2);
      const i1 = Math.round((cand.e - day.start) * 2);
      for (let t = i0; t < i1; t++) {
        cnt[t]++;
        if (info.lead) lead[t]++;
      }
      if (i0 === 0 && info.openSkill) openOk = true;
      if (i1 === day.n && info.closeSkill) closeOk = true;
    }
    return { openOk, closeOk };
  }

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
    if (rules.openSkill && day.openCount > 0 && !openOk) cost += W.SKILL;
    if (rules.closeSkill && day.closeCount > 0 && !closeOk) cost += W.SKILL;
    for (const [a, b] of conflicts) {
      const sa = shiftAt(a, d);
      const sb = shiftAt(b, d);
      if (sa && sb && sa.s < sb.e && sb.s < sa.e) cost += W.HARD;
    }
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
    let shifts = 0;
    let cost = 0;
    const week: (Shift | null)[] = [];
    for (let d = 0; d < 7; d++) {
      const sh = shiftAt(i, d);
      week.push(sh);
      if (!sh) continue;
      hours += sh.h;
      workDays++;
      if (cellAt[i][d] >= 0) shifts++;
      if (sh.inStore && !days[d].closed) {
        if (Math.abs(sh.s - days[d].start) < 1e-9) opens++;
        if (Math.abs(sh.e - days[d].end) < 1e-9) closes++;
      }
      if (d >= 5) weekend++;
    }
    cost += shifts * W.SHIFT;
    if (hours > info.maxHours + 1e-9) cost += W.HARD * (1 + hours - info.maxHours);
    if (hours < info.minHours - 1e-9) cost += W.MIN * (info.minHours - hours);
    if (info.ft && hours > info.minHours) cost += W.FT_OVER * (hours - info.minHours);
    if (workDays > info.maxDays) cost += W.HARD * (workDays - info.maxDays);

    // 兩班間隔
    for (let d = 0; d < 7; d++) {
      const sh = week[d];
      const before = d === 0 ? prev[i][6] : week[d - 1];
      if (sh && before && 24 - before.e + sh.s < MIN_REST - 1e-9) cost += W.HARD;
    }
    if (week[6] && nextMon[i] && 24 - week[6].e + (nextMon[i] as Shift).s < MIN_REST - 1e-9) cost += W.HARD;

    // 連續上班（含前一週）
    let run = 0;
    for (let d = 1; d <= 6; d++) run = prev[i][d] ? run + 1 : 0;
    for (let d = 0; d < 7; d++) {
      run = week[d] ? run + 1 : 0;
      if (run > MAX_CONSECUTIVE) cost += W.HARD;
    }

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

  /** 兼職工時的公平值：大家盡量一樣多，但不超過各自上限、不低於各自下限 */
  function fairTargets(): Map<number, number> {
    const targets = new Map<number, number>();
    if (!ptIdx.length) return targets;
    let total = 0;
    let hi = 0;
    for (const i of ptIdx) {
      total += H[i];
      hi = Math.max(hi, infos[i].capacity);
    }
    const clamp = (L: number, i: number) => Math.min(Math.max(L, Math.min(infos[i].minHours, infos[i].capacity)), infos[i].capacity);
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

  function globalCost(): number {
    let cost = pairs.length ? pairCost() : 0;
    for (const [i, target] of fairTargets()) cost += W.FAIR * (H[i] - target) ** 2;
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

    for (const [c, k] of changes) choice[c] = k;
    let delta = 0;
    for (const d of dSet) {
      const v = dayCost(d);
      delta += v - dayCosts[d];
      dayCosts[d] = v;
    }
    for (const i of iSet) {
      const v = empCost(i);
      delta += v - empCosts[i];
      empCosts[i] = v;
    }
    glob = globalCost();
    delta += glob - oldGlob;

    if (delta <= 0 || (temperature > 0 && rng() < Math.exp(-delta / temperature))) {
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
    const t = day.start + k / 2;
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
  if (cells.length) {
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
                  : moveDay();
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
  let totalHours = 0;

  days.forEach((day, d) => {
    if (day.closed) return;
    const { openOk, closeOk } = countDay(d);
    const cnt = cntBuf[d];
    // 可上班人數（不考慮其他限制），用來說明為什麼排不滿
    const possible = new Array(day.n).fill(0);
    for (let k = 0; k < day.n; k++) {
      const t = day.start + k / 2;
      possible[k] = day.fixedCnt[k];
      for (const c of cellsByDay[d]) if (cells[c].cands.some((cand) => cand.s <= t && cand.e > t)) possible[k]++;
    }
    const ranges: { from: number; to: number; need: number; have: number; possible: number; zone: string }[] = [];
    for (let k = 0; k < day.n; k++) {
      if (cnt[k] >= day.req[k]) continue;
      const t = day.start + k / 2;
      const zone = t < day.open ? '開店' : t >= day.close ? '收店' : '營業';
      const last = ranges[ranges.length - 1];
      if (last && last.to === t && last.zone === zone && last.need === day.req[k] && last.have === cnt[k]) {
        last.to = t + 0.5;
        last.possible = Math.min(last.possible, possible[k]);
      } else ranges.push({ from: t, to: t + 0.5, need: day.req[k], have: cnt[k], possible: possible[k], zone });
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
            message: `${clock(day.start + from / 2)}–${clock(day.start + k / 2)} 沒有具備「${rules.leadSkill}」的人在場`,
          });
          from = -1;
        }
      }
    }
    for (const [a, b] of conflicts) {
      const sa = shiftAt(a, d);
      const sb = shiftAt(b, d);
      if (sa && sb && sa.s < sb.e && sb.s < sa.e) {
        issues.push({ level: 'error', date: day.date, employeeId: null, message: `${name(a)} 和 ${name(b)} 被排在同一時段` });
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

  // 本週在店總工時（含支援人員與保留的班）
  for (const entry of input.entries) {
    if (!inWeek.has(entry.date) || !isInStore(entry) || entry.training) continue;
    if (entry.employeeId !== null && empIndex.has(entry.employeeId)) continue;
    totalHours += (entry.end as number) - (entry.start as number) - (entry.breakHours ?? autoBreak((entry.end as number) - (entry.start as number), settings));
  }

  const stats: AutoEmployeeStat[] = infos.map((info, i) => {
    for (let d = 0; d < 7; d++) {
      const sh = shiftAt(i, d);
      if (sh?.inStore) totalHours += sh.h;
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
    };
  });

  return { shifts, replacedIds, issues, employees: stats, totalHours, iterations, score: Math.round(score) };
}

/** 一般的班（可以被自動排班取代）：在本店、不是教育訓練 */
export function isPlain(e: Entry): boolean {
  return isInStore(e) && !e.training;
}
