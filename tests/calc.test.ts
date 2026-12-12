import { describe, expect, it } from 'vitest';
import { coverage, entryHours, laborMetrics, scheduleWarnings, suggestDuty, summarizeDay, summarizeEmployeeMonth } from '../src/shared/calc';
import { addDays, monthDates, startOfWeek, weekdayIndex } from '../src/shared/dates';
import { defaultSettings, type Employee } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

const s = defaultSettings();
const shift = makeShift;
const emp = (id: number, position = 'PT時薪人員', hireDate = '2024-01-01', wage: number | null = 200): Employee =>
  makeEmployee(id, { position, hireDate, hourlyWage: wage });

describe('日期', () => {
  it('以星期一為一週開始', () => {
    expect(startOfWeek('2026-12-20')).toBe('2026-12-14');
    expect(startOfWeek('2026-12-14')).toBe('2026-12-14');
    expect(weekdayIndex('2026-12-19')).toBe(5);
  });
  it('跨月、跨年加減日期', () => {
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(monthDates('2027-02')).toHaveLength(28);
  });
});

describe('工時（與紙本班表一致）', () => {
  it.each([
    [9, 17.5, 8],
    [9.5, 16, 6],
    [18, 22.5, 4.5],
    [17, 22.5, 5],
    [14, 20.5, 6],
    [8.5, 15, 6],
  ])('%s–%s 為 %s 小時', (start, end, hours) => {
    expect(entryHours(shift(1, '2026-12-14', start, end), s)).toBe(hours);
  });
  it('可手動指定休息時數', () => {
    expect(entryHours(shift(1, '2026-12-14', 9, 18, { breakHours: 1 }), s)).toBe(8);
  });
});

describe('每日統計與人力指標', () => {
  const d = '2026-12-14';
  const entries = [
    shift(1, d, 9, 17.5),
    shift(2, d, 14, 22.5, { training: true }),
    shift(3, d, 10, 16, { location: '板橋' }),
    shift(null, d, 12, 20),
  ];
  it('區分本店、外派、支援與訓練工時', () => {
    const sum = summarizeDay(d, entries, s);
    expect(sum.headcount).toBe(3);
    expect(sum.laborHours).toBe(8 + 8 + 7.5);
    expect(sum.scheduledHours).toBe(8 + 8 + 7.5 + 5.5);
    expect(sum.supportOutHours).toBe(5.5);
    expect(sum.supportInHours).toBe(7.5);
    expect(sum.trainingHours).toBe(8);
    expect(sum.productiveHours).toBe(15.5);
  });
  it('依營業額換算目標時數', () => {
    const m = laborMetrics(190000, entries, [emp(1), emp(2), emp(3)], { ...s, laborPctTarget: 20, avgWage: 190 });
    expect(m.targetCost).toBe(38000);
    expect(m.targetHours).toBe(200);
    // 已排時數含外派的 5.5 小時
    expect(m.scheduledHours).toBe(29);
    expect(m.diffHours).toBe(-171);
    // 員工 200 元（含外派），支援人員以平均時薪 190 計
    expect(m.estLaborCost).toBe((16 + 5.5) * 200 + 7.5 * 190);
  });
  it('找出人力不足的時段', () => {
    const { gaps } = coverage(d, 0, [shift(1, d, 10, 21.5), shift(2, d, 12, 21.5)], s);
    expect(gaps).toEqual([{ from: 10, to: 12, minCount: 1, need: 2 }]);
  });
  it('特殊日的時段要求較多人力', () => {
    const special = { storeId: 1, date: d, name: '聖誕節', from: 14, to: 18, minStaff: 3, note: '' };
    const { gaps, slots } = coverage(d, 0, [shift(1, d, 10, 21.5), shift(2, d, 10, 21.5)], s, special);
    expect(gaps).toEqual([{ from: 14, to: 18, minCount: 2, need: 3 }]);
    expect(slots.find((x) => x.time === 13.5)!.need).toBe(2);
    expect(slots.find((x) => x.time === 14)!.need).toBe(3);
    // 平常不足和特殊日不足分開列
    const empty = coverage(d, 0, [], s, special).gaps;
    expect(empty.map((g) => [g.from, g.to, g.need])).toEqual([
      [10, 14, 2],
      [14, 18, 3],
      [18, 21.5, 2],
    ]);
  });
});

describe('勞基法提醒', () => {
  const week = Array.from({ length: 7 }, (_, i) => addDays('2026-12-14', i));
  it('兩班間隔不足 11 小時', () => {
    const w = scheduleWarnings(week, [shift(1, '2026-12-18', 16, 22.5), shift(1, '2026-12-19', 8.5, 16)], [emp(1)], s);
    expect(w).toHaveLength(1);
    expect(w[0].date).toBe('2026-12-19');
    expect(w[0].message).toContain('10');
  });
  it('連續上班第 7 天（含上週）', () => {
    const entries = Array.from({ length: 7 }, (_, i) => shift(1, addDays('2026-12-12', i), 10, 14));
    const w = scheduleWarnings(week, entries, [emp(1)], s);
    expect(w.filter((x) => x.level === 'error').map((x) => x.date)).toEqual(['2026-12-18']);
  });
  it('單日超過 8 小時、週工時超過 40 小時', () => {
    const entries = week.slice(0, 5).map((d) => shift(1, d, 8, 18));
    const w = scheduleWarnings(week, entries, [emp(1)], s);
    expect(w.filter((x) => x.message.includes('超過 8 小時'))).toHaveLength(5);
    expect(w.some((x) => x.date === null && x.message.includes('47.5'))).toBe(true);
  });
});

describe('值班人員建議', () => {
  it('同時間上班時，選職級高、年資深的人', () => {
    const d = '2026-12-14';
    const employees = [emp(1, 'PT時薪人員', '2020-01-01'), emp(2, 'PT值班經理', '2025-01-01'), emp(3, 'PT時薪人員', '2019-01-01')];
    const entries = [shift(1, d, 9, 16), shift(2, d, 9, 16), shift(3, d, 14, 22.5), shift(1, addDays(d, 1), 9, 16)];
    expect(suggestDuty(d, entries, employees, s)).toEqual({ early: 'E2', late: 'E3' });
  });
});

describe('月統計', () => {
  it('計算工時、上班天數與休假天數', () => {
    const dates = monthDates('2026-12');
    const entries = [
      shift(1, '2026-12-01', 9, 17.5),
      shift(1, '2026-12-02', 9, 17.5),
      makeOff(1, '2026-12-03'),
      shift(1, '2026-11-30', 9, 17.5),
    ];
    expect(summarizeEmployeeMonth(1, dates, entries, s)).toEqual({ hours: 16, workDays: 2, offDays: 29, requestedOff: 1, leaveDays: 0 });
  });
});
