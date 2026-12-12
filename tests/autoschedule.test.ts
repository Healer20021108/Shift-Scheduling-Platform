import { describe, expect, it } from 'vitest';
import { autoSchedule, type AutoScheduleInput } from '../src/shared/autoschedule';
import { entryHours, scheduleWarnings } from '../src/shared/calc';
import { addDays, weekDates } from '../src/shared/dates';
import { defaultSettings, type Employee, type Entry, type StoreSettings } from '../src/shared/types';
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
    employees[4].availability = Array.from({ length: 7 }, () => ({ kind: 'window' as const, from: 17, to: null }));
    const result = run(employees, settings(), {
      entries: [makeOff(2, dates[2]), makeOff(3, dates[5], 'leave')],
      availability: [{ storeId: 1, employeeId: 6, date: dates[0], kind: 'none', from: null, to: null }],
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

  it('同樣的種子會得到同樣的結果', () => {
    const a = run(team(), settings(), { maxIterations: 5000 });
    const b = run(team(), settings(), { maxIterations: 5000 });
    expect(a.shifts).toEqual(b.shifts);
  });
});
