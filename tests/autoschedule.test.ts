import { describe, expect, it } from 'vitest';
import { autoSchedule, employeeLimits, type AutoScheduleInput } from '../src/shared/autoschedule';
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
  it('新進人員從到職日才可排，個人最高工時低於正職預設時也不會要求超排', () => {
    const emp = makeEmployee(1, { hireDate: dates[5], employmentType: 'FT', maxWeeklyHours: 12 });
    const s = settings();
    expect(employeeLimits(emp, s.auto)).toMatchObject({ minHours: 12, maxHours: 12 });
    const result = run([emp, makeEmployee(2, { hireDate: addDays(WEEK, 7), employmentType: 'FT' })], s, { maxIterations: 3000 });
    expect(workDays(result, 1)).toEqual(dates.slice(5));
    expect(workDays(result, 2)).toEqual([]);
    expect(result.issues.some((i) => i.employeeId === 2 && i.message.includes('最低工時'))).toBe(false);
  });

  it('開收店準備設為 0 仍要有能開收店的人，人數為 0 的那天則不限制', () => {
    const s = settings({ openPrep: 0, closeAfter: 0, peaks: [] });
    s.businessHours = dates.map((_, d) => ({ open: 10, close: 16, closed: d > 1 }));
    s.auto.openCount[1] = s.auto.closeCount[1] = 0;
    const result = run([makeEmployee(1, { canOpen: false, canClose: false })], s, { maxIterations: 1000 });
    expect(result.shifts).toEqual([
      { employeeId: 1, date: dates[0], start: 10.5, end: 15.5 },
      { employeeId: 1, date: dates[1], start: 10, end: 16 },
    ]);
    expect(result.employees[0]).toMatchObject({ opens: 0, closes: 0 });
  });

  it('排週末前會往後檢查下週已排的班，不讓連續工作跨週超過六天', () => {
    const nextWeek = Array.from({ length: 5 }, (_, k) => makeShift(1, addDays(WEEK, 7 + k), 12, 20));
    const result = run([makeEmployee(1)], settings(), {
      entries: nextWeek,
      availability: weekAvail(1, (d) => d < 5 ? NONE : ANY),
      maxIterations: 3000,
    });
    expect(result.shifts).toHaveLength(1);
  });

  it('保留已排班並提醒可上班時間、跨日休息和連續上班的衝突', () => {
    const entries = [
      makeShift(1, dates[5], 17, 25.5),
      makeShift(1, dates[6], 10, 16),
      ...Array.from({ length: 5 }, (_, k) => makeShift(1, addDays(WEEK, 7 + k), 12, 20)),
    ];
    const result = run([makeEmployee(1)], settings(), { entries, availability: weekAvail(1, () => NONE) });
    expect(result.replacedIds).toEqual([]);
    const sunday = result.issues.filter((issue) => issue.date === dates[6] && issue.employeeId === 1);
    for (const keyword of ['可上班', '8.5 小時', '連續上班']) {
      expect(sunday.some((i) => i.message.includes(keyword))).toBe(true);
    }
  });

  it('長班同時缺人、缺值班與開收店能力也不能突破每週最多天數', () => {
    const s = settings({
      openPrep: 0, closeAfter: 0, openSkill: '值班', closeSkill: '值班', leadSkill: '值班',
      minShiftHours: 16, maxShiftHours: 16, maxDaysPerWeek: 1,
    });
    s.businessHours = dates.map((_, d) => ({ open: 6, close: 22, closed: d !== 0 && d !== 3 }));
    const result = run([makeEmployee(1, { skills: ['值班'], employmentType: 'FT' })], s, { maxIterations: 1000 });
    expect(result.shifts).toHaveLength(1);
  });

  it('固定班無法移動，兼職工時公平不應造成額外重複排班', () => {
    const s = settings({ peaks: [], openCount: dates.map(() => 0), closeCount: dates.map(() => 0) });
    s.businessHours = dates.map((_, d) => ({ open: 9, close: 17.5, closed: d >= 5 }));
    s.minStaff = 1;
    const entries = dates.slice(0, 4).map((date) => makeShift(1, date, 9, 17.5));
    const result = run([makeEmployee(1), makeEmployee(2)], s, { entries, maxIterations: 5000 });
    expect(result.shifts).toEqual([{ employeeId: 2, date: dates[4], start: 9, end: 17.5 }]);
    expect(result.totalHours).toBe(40);
  });

  it('不能同班的人在上週日跨午夜上班，週一凌晨需等他下班', () => {
    const s = settings({ conflicts: [{ a: 1, b: 2 }], openPrep: 0, closeAfter: 0 });
    s.businessHours = dates.map((_, d) => ({ open: 0, close: 6, closed: d > 0 }));
    const entries = [makeShift(1, addDays(WEEK, -1), 20, 26)];
    const result = run([makeEmployee(1), makeEmployee(2)], s, { entries, maxIterations: 2000 });
    expect(result.shifts).toEqual([{ employeeId: 2, date: dates[0], start: 2, end: 6 }]);
    entries.push(makeShift(2, dates[0], 1, 5));
    const kept = run([makeEmployee(1), makeEmployee(2)], s, { entries });
    expect(kept.issues.some((i) => i.date === dates[0] && i.message.includes('同一時段'))).toBe(true);
  });

  it('跨日保留班與可上班時間有 15 分鐘尾數，自動班往內對齊半小時', () => {
    const result = run([makeEmployee(1)], settings(), {
      entries: [makeShift(1, addDays(WEEK, -1), 17, 25.25)],
      availability: weekAvail(1, (d) => d === 0 ? { kind: 'window', from: 10.25, to: 17.75 } : NONE),
      maxIterations: 1000,
    });
    expect(result.shifts).toEqual([{ employeeId: 1, date: dates[0], start: 12.5, end: 17.5 }]);
  });

  it('外援計入生產工時、外派與訓練僅計入個人工時，收店前 15 分鐘缺人也會提醒', () => {
    const s = settings({ openPrep: 0, closeAfter: 0, peaks: [], closeSkill: '清帳' });
    s.businessHours = dates.map((_, d) => ({ open: 9, close: 14.5, closed: d > 0 }));
    s.minStaff = s.auto.openCount[0] = s.auto.closeCount[0] = 1;
    const entries = [
      makeShift(1, dates[0], 9.25, 14.25),
      makeShift(2, dates[0], 9, 14.5, { training: true }),
      makeShift(3, dates[0], 9, 14.5, { location: '板橋' }),
      makeShift(null, dates[0], 9, 9.25),
    ];
    const result = run([makeEmployee(1, { skills: ['清帳'] }), makeEmployee(2), makeEmployee(3)], s, { entries });
    expect(result.totalHours).toBe(4.75);
    expect(result.employees.map((emp) => emp.hours)).toEqual([4.5, 5, 5]);
    expect(result.issues).toHaveLength(2);
    expect(result.issues[0].message).toContain('14:15–14:30 需要 1 人，只排到 0 人');
    expect(result.issues[1].message).toContain('收店人員中沒有具備');
  });

  it('手排 11:15 無縫交接只計一人，延後 15 分鐘時精確指出缺口和缺少值班能力的時段', () => {
    const s = settings({ openPrep: 0, closeAfter: 0, peaks: [], leadSkill: '值班', minShiftHours: 1 });
    s.businessHours = dates.map((_, d) => ({ open: 9, close: 14, closed: d > 0 }));
    s.minStaff = s.auto.openCount[0] = s.auto.closeCount[0] = 1;
    const staff = [1, 2].map((id) => makeEmployee(id, { skills: ['值班'] }));
    const entries = [makeShift(1, dates[0], 9, 11.25), makeShift(2, dates[0], 11.25, 14)];
    expect(run(staff, s, { entries })).toMatchObject({ issues: [], score: 0 });

    entries[1].start = 11.5;
    const gap = run(staff, s, { entries });
    expect(gap.issues).toHaveLength(2);
    expect(gap.issues[0].message).toContain('11:15–11:30 需要 1 人，只排到 0 人');
    expect(gap.issues[1].message).toContain('11:15–11:30 沒有具備「值班」的人在場');
    expect(gap.score).toBe(70); // 半小時缺人 100 分、缺值班 40 分，15 分鐘各扣一半

    const guest = run(staff, s, { entries: [...entries, makeShift(null, dates[0], 11.25, 11.5)] });
    expect(guest.issues).toEqual([gap.issues[1]]);
    expect(guest.score).toBe(20);

    const filled = run([...staff, makeEmployee(3, { skills: ['值班'] })], s, { entries, maxIterations: 1000 });
    expect(filled.issues).toEqual([]);
    expect(filled.shifts).toHaveLength(1);
    expect(filled.shifts[0].start % 0.5).toBe(0);
    expect(filled.shifts[0].end % 0.5).toBe(0);
  });

  it('同一位外援有重疊記錄時，每個時段只算一人', () => {
    const s = settings({ openPrep: 0, closeAfter: 0, peaks: [] });
    s.businessHours = dates.map((_, d) => ({ open: 9, close: 15, closed: d > 0 }));
    const result = run([], s, { entries: [makeShift(null, dates[0], 9, 13), makeShift(null, dates[0], 12, 15)] });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain('09:00–15:00 需要 2 人，只排到 1 人');
  });

  it('只有特殊日有 15 分鐘尾數時，也能指出短暫缺口，原有半小時的開收店需求不縮短', () => {
    const s = settings({ openPrep: 0, closeAfter: 0, peaks: [] });
    s.businessHours = dates.map((_, d) => ({ open: 9, close: 15, closed: d > 0 }));
    s.minStaff = 1;
    const result = run([], s, {
      entries: [makeShift(null, dates[0], 9, 15)],
      specialDays: [{ storeId: 1, date: dates[0], name: '活動', from: 11.25, to: 11.5, minStaff: 2, note: '' }],
    });
    expect(result.issues.map((i) => i.message.split(' ')[0])).toEqual(['09:00–09:30', '11:15–11:30', '14:30–15:00']);
    expect(result.score).toBe(250);
  });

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
    // 2 只能上一～三，3 只能上四～日：不可能同一天上班（兩人都有最低工時，不能只排其中一人）
    for (const e of employees) if (e.id === 2 || e.id === 3) e.minWeeklyHours = 16;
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

  describe('依給的班公平分配（立足點平等）', () => {
    // 週一～六 09:00–17:30 各要 1 人（每班 8 小時），週日公休，共 6 天班
    const oneADay = () => {
      const s = settings({ openPrep: 0, closeAfter: 0, peaks: [], openCount: dates.map(() => 0), closeCount: dates.map(() => 0) });
      s.businessHours = dates.map((_, d) => ({ open: 9, close: 17.5, closed: d === 6 }));
      s.minStaff = 1;
      return s;
    };
    // A 只給週一～三，B 每天都可以
    const onlyMonToWed = weekAvail(1, (d) => (d < 3 ? ANY : NONE));
    const days = (result: ReturnType<typeof run>) => [workDays(result, 1).length, workDays(result, 2).length];

    it('給 3 天的人排 2 天、給 6 天的人排 4 天，不是各排 3 天', () => {
      const result = run([makeEmployee(1), makeEmployee(2)], oneADay(), { availability: onlyMonToWed, maxIterations: 20000 });
      expect(result.issues.filter((i) => i.level === 'error')).toEqual([]);
      expect(days(result)).toEqual([2, 4]);
      const a = result.employees.find((e) => e.employeeId === 1)!;
      const b = result.employees.find((e) => e.employeeId === 2)!;
      expect([a.offeredHours, b.offeredHours]).toEqual([24, 48]);
      expect([a.fairHours, b.fairHours]).toEqual([16, 32]);
    });

    it('都沒有限制可上班時間時，仍然平均分配', () => {
      const result = run([makeEmployee(1), makeEmployee(2)], oneADay(), { maxIterations: 20000 });
      expect(days(result)).toEqual([3, 3]);
    });

    it('班多的人分配比例 2 倍，班少的人 0.5 倍', () => {
      const more = run([makeEmployee(1, { shiftPreference: 'more' }), makeEmployee(2)], oneADay(), { availability: onlyMonToWed, maxIterations: 20000 });
      expect(days(more)).toEqual([3, 3]);
      const less = run([makeEmployee(1, { shiftPreference: 'less' }), makeEmployee(2)], oneADay(), { availability: onlyMonToWed, maxIterations: 20000 });
      expect(days(less)).toEqual([1, 5]);
      // B 班少時，B 的份額減半，A 的 3 天都排滿
      const bLess = run([makeEmployee(1), makeEmployee(2, { shiftPreference: 'less' })], oneADay(), { availability: onlyMonToWed, maxIterations: 20000 });
      expect(days(bLess)).toEqual([3, 3]);
    });

    it('正職設定班多時優先加班，班少時盡量不加班', () => {
      // 週一～五各要 2 人、週六 1 人，共 11 個班；兩位正職每週最多 6 天，必須有一人加班
      const s = oneADay();
      s.auto.maxDaysPerWeek = 6;
      s.auto.peaks = [{ days: [0, 1, 2, 3, 4], from: 9, to: 17.5, min: 2 }];
      for (const [a, b, who] of [['more', 'normal', 1], ['normal', 'more', 2], ['less', 'normal', 2], ['normal', 'less', 1]] as const) {
        const result = run(
          [makeEmployee(1, { employmentType: 'FT', shiftPreference: a }), makeEmployee(2, { employmentType: 'FT', shiftPreference: b })],
          s,
          { maxIterations: 20000 },
        );
        expect(result.issues.filter((i) => i.level === 'error')).toEqual([]);
        expect(workDays(result, who)).toHaveLength(6);
        expect(workDays(result, 3 - who)).toHaveLength(5);
      }
    });
  });

  it('同樣的種子會得到同樣的結果', () => {
    const a = run(team(), settings(), { maxIterations: 5000 });
    const b = run(team(), settings(), { maxIterations: 5000 });
    expect(a.shifts).toEqual(b.shifts);
  });
});

describe('排班偏好', () => {
  const staff = [makeEmployee(1), makeEmployee(2), makeEmployee(3)];
  function store(days: number) {
    const s = settings({ peaks: [], openPrep: 0, closeAfter: 0, openCount: Array(7).fill(0), closeCount: Array(7).fill(0) });
    s.minStaff = 1;
    s.businessHours = dates.map((_, i) => ({ open: 9, close: 17, closed: i >= days }));
    return s;
  }

  it('八小時需求可集中給一人，或由兩人各接四小時，無額外重疊', () => {
    const s = store(1);
    for (const seed of [1, 7, 42]) {
      const compact = run(staff, s, { distribution: Array(7).fill('compact'), seed, maxIterations: 5000 });
      expect(compact.shifts).toHaveLength(1);
      expect(compact.shifts[0]).toMatchObject({ start: 9, end: 17 });
      const spread = run(staff, s, { distribution: Array(7).fill('spread'), seed, maxIterations: 5000 });
      expect(spread.shifts.map((x) => [x.start, x.end]).sort((a, b) => a[0] - b[0])).toEqual([[9, 13], [13, 17]]);
      expect(new Set(spread.shifts.map((x) => x.employeeId)).size).toBe(2);
    }
  });

  it('同一週可混合偏好，單日重排不會新增其他天的班', () => {
    const s = store(3);
    const mixed = run(staff, s, { distribution: ['compact', 'spread', 'compact'], maxIterations: 15000 });
    expect(dates.slice(0, 3).map((date) => mixed.shifts.filter((x) => x.date === date).length)).toEqual([1, 2, 1]);
    const only = run(staff, s, { distribution: ['spread', 'compact', 'spread'], onlyDay: 1,
      entries: [makeShift(1, dates[0], 9, 17), makeOff(2, dates[1], 'off_request')], maxIterations: 5000 });
    expect(only.shifts).toHaveLength(1);
    expect(only.shifts[0]).toMatchObject({ date: dates[1], start: 9, end: 17 });
    expect(only.shifts[0].employeeId).not.toBe(2);
  });

  it('集中排班仍遵守班長限制，分散也不會把四小時拆成兩班', () => {
    const s = store(1);
    s.auto.maxShiftHours = 4;
    expect(run(staff, s, { distribution: ['compact'], maxIterations: 3000 }).shifts).toHaveLength(2);
    s.businessHours[0].close = 13;
    expect(run(staff, s, { distribution: ['spread'], maxIterations: 3000 }).shifts).toHaveLength(1);
  });
});
