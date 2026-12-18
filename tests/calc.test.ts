import { describe, expect, it } from 'vitest';
import { coverage, entryHours, laborMetrics, scheduleWarnings, suggestDuty, summarizeDay, summarizeEmployeeMonth } from '../src/shared/calc';
import { addDays, monthDates, startOfWeek, weekdayIndex } from '../src/shared/dates';
import { formatHours, formatTime } from '../src/shared/time';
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
    expect(m.targetCostManual).toBe(false);
  });
  it('手動填的人力成本目標取代營業額 × %，沒有營業額也能算目標時數', () => {
    const settings = { ...s, laborPctTarget: 18, avgWage: 190 };
    const m = laborMetrics(185000, entries, [emp(1), emp(2), emp(3)], settings, 46986);
    expect(m.targetCost).toBe(46986);
    expect(m.targetCostManual).toBe(true);
    expect(Math.round(m.targetHours!)).toBe(247);
    expect(Math.round(m.diffHours!)).toBe(29 - 247);
    expect(Math.round(m.targetProductivity!)).toBe(748);
    const noRevenue = laborMetrics(null, entries, [emp(1)], settings, 19000);
    expect(noRevenue.targetHours).toBe(100);
    expect(noRevenue.targetProductivity).toBeNull();
    expect(noRevenue.estLaborPct).toBeNull();
    // 沒填（null）就照舊用營業額計算
    expect(laborMetrics(185000, entries, [emp(1)], settings, null).targetCost).toBe(33300);
  });
  const basic = defaultSettings();
  basic.auto.peaks = [];
  basic.auto.openPrep = basic.auto.closeAfter = 0;
  it('每半小時比較開店、尖峰、特殊日和收店需求，不把訓練或外派算成在崗人力', () => {
    const special = { storeId: 1, date: d, name: '活動', from: 13, to: 15, minStaff: 4, note: '' };
    const { slots, gaps } = coverage(d, 0, [
      shift(1, d, 9, 22.5), shift(null, d, 10, 21.5),
      shift(2, d, 9, 22.5, { training: true }), shift(3, d, 9, 22.5, { location: '其他分店' }),
    ], s, special);
    expect(slots[0]).toEqual({ time: 9, need: 2, count: 1 });
    expect(gaps).toEqual([
      { from: 9, to: 10, minCount: 1, need: 2 },
      { from: 11.5, to: 13, minCount: 2, need: 3 },
      { from: 13, to: 15, minCount: 2, need: 4 },
      { from: 21.5, to: 22.5, minCount: 1, need: 2 },
    ]);
  });
  it('找出半小時內的交接空窗，連續交接不會重複或漏算', () => {
    const settings = defaultSettings();
    settings.businessHours[0] = { open: 9, close: 14.5, closed: false };
    settings.auto.peaks = [];
    settings.minStaff = settings.auto.openCount[0] = settings.auto.closeCount[0] = 1;
    settings.auto.openPrep = settings.auto.closeAfter = 0;
    const first = shift(1, d, 9, 11.25);
    expect(coverage(d, 0, [first, shift(2, d, 11.5, 14.25)], settings).gaps).toEqual([
      { from: 11.25, to: 11.5, need: 1, minCount: 0 },
      { from: 14.25, to: 14.5, need: 1, minCount: 0 },
    ]);
    const full = coverage(d, 0, [first, shift(2, d, 11.25, 14.5)], settings);
    expect(full.gaps).toEqual([]);
    expect(full.slots.every((slot) => slot.count === 1)).toBe(true);
  });

  it('保留 15 分鐘的顯示精度', () => {
    expect(formatTime(9.25)).toBe('9.25');
    expect(formatHours(5.75)).toBe('5.75');
    expect(formatHours(8)).toBe('8.0');
    expect(formatTime(25.75, 'clock')).toBe('25:45');
  });
  it('找出人力不足的時段', () => {
    const { gaps } = coverage(d, 0, [shift(1, d, 10, 21.5), shift(2, d, 12, 21.5)], basic);
    expect(gaps).toEqual([{ from: 10, to: 12, minCount: 1, need: 2 }]);
  });
  it('草稿依實際缺額切分連續時段，包含 15 分鐘的交接', () => {
    const entries = [shift(1, d, 10.25, 21.5), shift(2, d, 12, 21.5)];
    expect(coverage(d, 0, entries, basic, undefined, 'exact').gaps).toEqual([
      { from: 10, to: 10.25, minCount: 0, need: 2 },
      { from: 10.25, to: 12, minCount: 1, need: 2 },
    ]);
  });
  it('特殊日的時段要求較多人力', () => {
    const special = { storeId: 1, date: d, name: '聖誕節', from: 14, to: 18, minStaff: 3, note: '' };
    const { gaps, slots } = coverage(d, 0, [shift(1, d, 10, 21.5), shift(2, d, 10, 21.5)], basic, special);
    expect(gaps).toEqual([{ from: 14, to: 18, minCount: 2, need: 3 }]);
    expect(slots.find((x) => x.time === 13.5)!.need).toBe(2);
    expect(slots.find((x) => x.time === 14)!.need).toBe(3);
    // 平常不足和特殊日不足分開列
    const empty = coverage(d, 0, [], basic, special).gaps;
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
