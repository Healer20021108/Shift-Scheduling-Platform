import { describe, expect, it } from 'vitest';
import { autoSchedule, type AutoScheduleInput } from '../src/shared/autoschedule';
import { entryHours, scheduleWarnings } from '../src/shared/calc';
import { addDays, weekDates } from '../src/shared/dates';
import { defaultSettings, type Availability, type DayAvailability, type Employee, type Entry, type StoreSettings } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

const WEEK = '2026-12-28';
const dates = weekDates(WEEK);

function settings(over: Partial<StoreSettings['auto']> = {}): StoreSettings {
  const s = defaultSettings();
  s.auto = { ...s.auto, ...over };
  return s;
}

function run(employees: Employee[], s: StoreSettings, extra: Partial<AutoScheduleInput> = {}) {
  return autoSchedule({
    weekStart: WEEK,
    settings: s,
    employees,
    entries: [],
    availability: [],
    mode: 'keep',
    seed: 7,
    maxIterations: 60000,
    timeLimitMs: 20000,
    ...extra,
  });
}

function asEntries(result: ReturnType<typeof run>): Entry[] {
  return result.shifts.map((sh) => makeShift(sh.employeeId, sh.date, sh.start, sh.end));
}

/** 某位員工這週每天的可上班時間 */
const weekAvail = (employeeId: number, pick: (d: number) => DayAvailability): Availability[] =>
  dates.map((date, d) => ({ storeId: 1, employeeId, date, ...pick(d) }));
const ANY: DayAvailability = { kind: 'any', from: null, to: null };
const NONE: DayAvailability = { kind: 'none', from: null, to: null };

const workDays = (result: ReturnType<typeof run>, id: number) => result.shifts.filter((sh) => sh.employeeId === id).map((sh) => sh.date);
const nested = (a: string[], b: string[]) => a.every((d) => b.includes(d)) || b.every((d) => a.includes(d));

const team = () => [
  makeEmployee(1, { employmentType: 'FT', skills: ['值班', '清帳'] }),
  makeEmployee(2, { skills: ['值班', '清帳'] }),
  makeEmployee(3, { skills: ['值班'] }),
  makeEmployee(4, { skills: ['清帳'] }),
  makeEmployee(5),
  makeEmployee(6),
  makeEmployee(7, { canOpen: false }),
  makeEmployee(8, { canClose: false, maxWeeklyHours: 20 }),
  makeEmployee(9),
];

describe('自動排班', () => {
  it('排滿人力需求，且遵守所有硬性規則', () => {
    const s = settings({ openSkill: '值班', closeSkill: '清帳', conflicts: [{ a: 5, b: 6 }] });
    const employees = team();
    const t0 = Date.now();
    const result = run(employees, s);
    const elapsed = Date.now() - t0;
    expect(result.issues.filter((i) => i.level === 'error')).toEqual([]);

    const entries = asEntries(result);
    // 勞基法：休息間隔、連續天數
    expect(scheduleWarnings(dates, entries, employees, s).filter((w) => w.message.includes('間隔') || w.message.includes('連續'))).toEqual([]);

    for (const emp of employees) {
      const mine = entries.filter((e) => e.employeeId === emp.id);
      const hours = mine.reduce((a, e) => a + entryHours(e, s), 0);
      expect(mine.length).toBeLessThanOrEqual(5);
      expect(hours).toBeLessThanOrEqual(emp.maxWeeklyHours ?? (emp.employmentType === 'FT' ? 48 : 40));
      for (const e of mine) {
        expect(e.end! - e.start!).toBeGreaterThanOrEqual(4);
        expect(e.end! - e.start!).toBeLessThanOrEqual(8.5);
      }
    }
    // 正職至少 40 小時
    expect(result.employees.find((e) => e.employeeId === 1)!.hours).toBeGreaterThanOrEqual(40);
    // 不能開店 / 收店
    const bh = s.businessHours;
    for (const e of entries.filter((x) => x.employeeId === 7)) expect(e.start!).toBeGreaterThanOrEqual(bh[dates.indexOf(e.date)].open);
    for (const e of entries.filter((x) => x.employeeId === 8)) expect(e.end!).toBeLessThanOrEqual(bh[dates.indexOf(e.date)].close);
    // 不能同班
    for (const d of dates) {
      const a = entries.find((e) => e.employeeId === 5 && e.date === d);
      const b = entries.find((e) => e.employeeId === 6 && e.date === d);
      if (a && b) expect(a.start! >= b.end! || b.start! >= a.end!).toBe(true);
    }
    // 兼職工時平均（沒有上限較低的人）
    const pt = result.employees.filter((e) => [2, 3, 4, 5, 6, 7, 9].includes(e.employeeId)).map((e) => e.hours);
    expect(Math.max(...pt) - Math.min(...pt)).toBeLessThanOrEqual(6);
    expect(elapsed).toBeLessThan(15000);
  });

  it('遵守可上班時間與畫休', () => {
    const employees = team();
    const result = run(employees, settings(), {
      entries: [makeOff(2, dates[2]), makeOff(3, dates[5], 'leave')],
      availability: [
        ...weekAvail(5, () => ({ kind: 'window', from: 17, to: null })),
        { storeId: 1, employeeId: 6, date: dates[0], kind: 'none', from: null, to: null },
      ],
    });
    for (const sh of result.shifts) {
      if (sh.employeeId === 5) expect(sh.start).toBeGreaterThanOrEqual(17);
      expect(sh.employeeId === 2 && sh.date === dates[2]).toBe(false);
      expect(sh.employeeId === 3 && sh.date === dates[5]).toBe(false);
      expect(sh.employeeId === 6 && sh.date === dates[0]).toBe(false);
    }
  });

  it('保留已排的班；重排模式只取代一般班', () => {
    const employees = team();
    const kept = makeShift(1, dates[0], 9, 17.5);
    const support = makeShift(2, dates[1], 10, 18, { location: '板橋' });
    const keep = run(employees, settings(), { entries: [kept, support] });
    expect(keep.shifts.some((sh) => sh.employeeId === 1 && sh.date === dates[0])).toBe(false);
    expect(keep.replacedIds).toEqual([]);

    const replace = run(employees, settings(), { entries: [kept, support], mode: 'replace' });
    expect(replace.replacedIds).toEqual([kept.id]);
    expect(replace.shifts.some((sh) => sh.employeeId === 2 && sh.date === dates[1])).toBe(false);
  });

  it('考慮前一週：不連續上班超過 6 天、休息間隔 11 小時', () => {
    const employees = [makeEmployee(1, { employmentType: 'FT' }), ...team().slice(1)];
    const prevWeek = Array.from({ length: 6 }, (_, k) => makeShift(1, addDays(WEEK, -6 + k), 14, 22.5));
    const result = run(employees, settings(), { entries: prevWeek });
    const mon = result.shifts.find((sh) => sh.employeeId === 1 && sh.date === dates[0]);
    expect(mon).toBeUndefined();
  });

  it('人手不足時列出缺口與原因', () => {
    const result = run([makeEmployee(1), makeEmployee(2)], settings({ openCount: [3, 2, 2, 2, 2, 2, 2] }));
    const mon = result.issues.filter((i) => i.date === dates[0]);
    expect(mon.some((i) => i.message.includes('需要 3 人') && i.message.includes('只有 2 人可以上班'))).toBe(true);
  });

  it('要一起上班：同一天上班，時數少的人整個班都在另一人的班內', () => {
    const s = settings({
      openSkill: '值班',
      closeSkill: '清帳',
      together: [
        { a: 1, b: 8 },
        { a: 5, b: 9 },
      ],
    });
    const result = run(team(), s);
    expect(result.issues.filter((i) => i.message.includes('一起'))).toEqual([]);
    for (const [a, b] of [
      [1, 8],
      [5, 9],
    ]) {
      const da = workDays(result, a);
      const db = workDays(result, b);
      expect(nested(da, db)).toBe(true);
      for (const d of da.filter((x) => db.includes(x))) {
        const sa = result.shifts.find((sh) => sh.employeeId === a && sh.date === d)!;
        const sb = result.shifts.find((sh) => sh.employeeId === b && sh.date === d)!;
        const contained = (sa.start >= sb.start && sa.end <= sb.end) || (sb.start >= sa.start && sb.end <= sa.end);
        expect(contained).toBe(true);
      }
    }
  });

  it('要一起休假：上班天數多的人休假時，另一人也休（含畫休）', () => {
    const s = settings({
      offTogether: [
        { a: 4, b: 6 },
        { a: 1, b: 7 },
      ],
    });
    const result = run(team(), s, { entries: [makeOff(4, dates[2]), makeOff(1, dates[5])] });
    expect(result.issues.filter((i) => i.message.includes('一起'))).toEqual([]);
    expect(nested(workDays(result, 4), workDays(result, 6))).toBe(true);
    expect(nested(workDays(result, 1), workDays(result, 7))).toBe(true);
    // 正職休的日子（畫休那天），兼職也休
    expect(workDays(result, 7)).not.toContain(dates[5]);
    expect(result.employees.find((e) => e.employeeId === 1)!.hours).toBeGreaterThanOrEqual(40);
  });

  it('做不到「一起上班」時列在問題裡', () => {
    const employees = team();
    // 2 只能上一～三，3 只能上四～日：不可能同一天上班
    const result = run(employees, settings({ together: [{ a: 2, b: 3 }] }), {
      availability: [...weekAvail(2, (d) => (d < 3 ? ANY : NONE)), ...weekAvail(3, (d) => (d >= 3 ? ANY : NONE))],
    });
    expect(result.issues.some((i) => i.message.includes('要一起上班'))).toBe(true);
  });

  it('特殊日設定的人數會提高那天的人力需求', () => {
    const employees = team();
    const s = settings({ peaks: [] });
    s.minStaff = 1;
    const christmas = dates[3];
    const special = { storeId: 1, date: christmas, name: '聖誕節', from: 14, to: 20, minStaff: 5, note: '' };
    const count = (shifts: ReturnType<typeof run>['shifts'], t: number) =>
      shifts.filter((sh) => sh.date === christmas && sh.start <= t && sh.end > t).length;
    const plain = run(employees, s);
    const busy = run(employees, s, { specialDays: [special] });
    for (const t of [14, 16, 18, 19.5]) expect(count(busy.shifts, t)).toBeGreaterThanOrEqual(5);
    expect(count(plain.shifts, 16)).toBeLessThan(5);
    expect(busy.issues.filter((i) => i.date === christmas)).toEqual([]);
  });

  it('同樣的種子會得到同樣的結果', () => {
    const a = run(team(), settings(), { maxIterations: 5000 });
    const b = run(team(), settings(), { maxIterations: 5000 });
    expect(a.shifts).toEqual(b.shifts);
  });
});
