import { describe, expect, it } from 'vitest';
import { applyDayAction, compareCandidates, coversShift, dayOptions, firstGap, fitShift, previewTotals, reviewPreview, type ScheduleContext } from '../src/shared/dayEdit';
import { addDays, weekDates } from '../src/shared/dates';
import { defaultSettings, type Availability } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

const WEEK = '2026-12-28';
const dates = weekDates(WEEK);

/** 週一～日 09:00–17:30 每段至少 1 人，沒有開收店準備 */
function ctx(over: Partial<ScheduleContext> = {}): ScheduleContext {
  const settings = defaultSettings();
  settings.auto = { ...settings.auto, openPrep: 0, closeAfter: 0, peaks: [], openCount: dates.map(() => 0), closeCount: dates.map(() => 0) };
  settings.businessHours = dates.map(() => ({ open: 9, close: 17.5, closed: false }));
  settings.minStaff = 1;
  return {
    weekStart: WEEK,
    settings,
    employees: [makeEmployee(1), makeEmployee(2), makeEmployee(3)],
    entries: [],
    availability: [],
    specialDays: [],
    revenue: null,
    ...over,
  };
}

const shift = (employeeId: number, d: number, start = 9, end = 17.5) => ({ employeeId, date: dates[d], start, end });
const option = (list: ReturnType<typeof dayOptions>, id: number) => list.find((o) => o.employee.id === id)!;

describe('自動排班預覽：單日調整', () => {
  it('刪掉一個班後重新檢查，列出缺口並更新工時', () => {
    const c = ctx();
    const full = dates.map((_, d) => shift((d % 3) + 1, d));
    expect(reviewPreview(c, full, []).issues.filter((i) => i.level === 'error')).toEqual([]);
    const removed = full.filter((s) => s.date !== dates[2]);
    const review = reviewPreview(c, removed, []);
    expect(review.shifts).toBe(removed);
    expect(review.issues.some((i) => i.date === dates[2] && i.message.includes('需要 1 人，只排到 0 人'))).toBe(true);
    expect(review.employees.find((e) => e.employeeId === 3)!.hours).toBe(8);
    expect(review.dayHours[2]).toBe(0);
  });

  it('手動改的班超出可上班時間或班長時，用「這個班」提醒', () => {
    const availability: Availability[] = [{ storeId: 1, employeeId: 1, date: dates[0], kind: 'window', from: 12, to: 17.5 }];
    const review = reviewPreview(ctx({ availability }), [shift(1, 0, 9, 17.5), shift(2, 1, 9, 11)], []);
    expect(review.issues.find((i) => i.employeeId === 1 && i.date === dates[0])?.message).toBe('這個班不在可上班時間內');
    expect(review.issues.find((i) => i.employeeId === 2 && i.date === dates[1])?.message).toContain('不在每班 4–8.5 小時內');
  });

  it('列出這天誰已經上班、誰可以、誰不行和原因', () => {
    const c = ctx({
      employees: [makeEmployee(1), makeEmployee(2), makeEmployee(3), makeEmployee(4, { maxDaysPerWeek: 1 }), makeEmployee(5, { hireDate: dates[5] })],
      entries: [makeOff(2, dates[3])],
      availability: [{ storeId: 1, employeeId: 3, date: dates[3], kind: 'window', from: 13, to: 22 }],
    });
    const list = dayOptions(c, [shift(1, 3, 9, 15), shift(4, 0)], [], dates[3]);
    expect(option(list, 1)).toMatchObject({ status: 'working', shift: { start: 9, end: 15, proposed: true } });
    expect(option(list, 2)).toMatchObject({ status: 'unavailable', reason: '夥伴畫休' });
    // 可上班 13:00–22:00 和營業時段 09:00–17:30 取交集
    expect(option(list, 3)).toMatchObject({ status: 'available', window: { from: 13, to: 17.5 } });
    expect(option(list, 4)).toMatchObject({ status: 'unavailable', reason: '本週已排 1 天（上限 1 天）' });
    expect(option(list, 5)).toMatchObject({ status: 'unavailable', reason: '尚未到職' });
  });

  it('前後一天有班時，可以的時間會扣掉 11 小時休息', () => {
    const c = ctx();
    c.settings.businessHours = dates.map(() => ({ open: 7, close: 23, closed: false }));
    const list = dayOptions(c, [shift(1, 1, 15, 23), shift(1, 3, 7, 15)], [], dates[2]);
    // 前一天 23:00 下班 → 最早 10:00；隔天 07:00 上班 → 最晚 20:00
    expect(option(list, 1)).toMatchObject({ status: 'available', window: { from: 10, to: 20 } });
    expect(option(list, 1).notes).toHaveLength(2);
  });

  it('連續上班會超過 6 天時不能排，前一週的班也算', () => {
    const entries = [1, 2, 3].map((k) => makeShift(1, addDays(WEEK, -k), 9, 17.5));
    const list = dayOptions(ctx({ entries }), [0, 1, 3].map((d) => shift(1, d)), [], dates[2]);
    expect(option(list, 1)).toMatchObject({ status: 'unavailable', reason: '排了會連續上班 7 天' });
  });

  it('換人時盡量沿用原本的時間，超出可以的時間就縮進去', () => {
    const s = ctx().settings;
    expect(fitShift({ from: 9, to: 17.5 }, { start: 9, end: 17.5 }, s)).toEqual({ start: 9, end: 17.5, full: true });
    expect(fitShift({ from: 13, to: 17.5 }, { start: 9, end: 17.5 }, s)).toEqual({ start: 13, end: 17.5, full: false });
    // 交集只有 2 小時時補到最短 4 小時
    expect(fitShift({ from: 13, to: 22 }, { start: 9, end: 15 }, s)).toEqual({ start: 13, end: 17, full: false });
  });

  it('補人的預設時段是第一段缺人的時間', () => {
    expect(firstGap(ctx(), [shift(1, 0, 9, 13)], [], dates[0])).toEqual({ start: 13, end: 17.5 });
  });

  it('空白的一天：補人的預設時段不超過最長班長', () => {
    const c = ctx();
    c.settings.businessHours = dates.map(() => ({ open: 8, close: 22, closed: false }));
    expect(firstGap(c, [], [], dates[0])).toEqual({ start: 8, end: 8 + c.settings.auto.maxShiftHours });
  });

  it('單日調整的動作：改時間、移除、加一個班、換人', () => {
    const list = [shift(1, 0), shift(2, 0, 12, 17.5), shift(1, 1)];
    expect(applyDayAction(list, { type: 'time', employeeId: 2, date: dates[0], start: 13, end: 17 })).toEqual([shift(1, 0), shift(2, 0, 13, 17), shift(1, 1)]);
    expect(applyDayAction(list, { type: 'remove', employeeId: 1, date: dates[0] })).toEqual([shift(2, 0, 12, 17.5), shift(1, 1)]);
    expect(applyDayAction(list, { type: 'add', employeeId: 3, date: dates[1], start: 9, end: 13 })).toEqual([...list, shift(3, 1, 9, 13)]);
    const swapped = applyDayAction(list, { type: 'replace', from: 1, employeeId: 3, date: dates[0], start: 10, end: 17.5 });
    expect(swapped).toEqual([shift(2, 0, 12, 17.5), shift(1, 1), shift(3, 0, 10, 17.5)]);
    // 原本的陣列不會被改
    expect(list).toHaveLength(3);
  });
});

describe('排班預覽的人力成本目標', () => {
  it('週班表手動填的人力成本目標也用在排班預覽', () => {
    expect(Math.round(previewTotals(ctx({ revenue: 200000, laborCost: 45600 }), [], []).metrics.targetHours!)).toBe(240);
    expect(Math.round(previewTotals(ctx({ revenue: 200000 }), [], []).metrics.targetHours!)).toBe(189);
  });
});

describe('單日調整的候選人排序', () => {
  it('可以上班的時間完整蓋住要排的班：剛好對齊也算', () => {
    const shift = { start: 14, end: 22 };
    expect(coversShift({ from: 14, to: 22 }, shift)).toBe(true);
    expect(coversShift({ from: 10, to: 22.5 }, shift)).toBe(true);
    expect(coversShift({ from: 14.5, to: 22 }, shift)).toBe(false);
    expect(coversShift({ from: 10, to: 21.5 }, shift)).toBe(false);
  });

  it('完整蓋住的人往上提；其次不超過工時上限、整個班、離公平工時差最多', () => {
    const r = (id: number, covers: boolean, over = false, full = covers, gap = 0) => ({ id, covers, over, full, gap });
    const list = [
      r(1, false, false, false, 30), // 只能上一部分，但差很多工時
      r(2, true, true), // 蓋住，但會超過工時上限
      r(3, true, false, false, 5), // 蓋住，但本週剩下工時不夠、建議的班被縮短
      r(4, true, false, true, 2),
      r(5, true, false, true, 10),
      r(6, false, false, false, 40),
    ];
    expect([...list].sort((a, b) => compareCandidates(a, b, null)).map((x) => x.id)).toEqual([5, 4, 3, 2, 6, 1]);
    // 從格子點進來的人還是排第一
    expect([...list].sort((a, b) => compareCandidates(a, b, 1)).map((x) => x.id)).toEqual([1, 5, 4, 3, 2, 6]);
  });
});
