import { describe, expect, it } from 'vitest';
import { staffingDemand } from '../src/shared/calc';
import { settingsError } from '../src/shared/settings';
import { defaultSettings, type StoreSettings } from '../src/shared/types';

describe('門市設定', () => {
  it.each<[string, (s: StoreSettings) => void]>([
    ['最少人力', (s) => { s.minStaff = 2.5; }],
    ['正職月休天數', (s) => { s.ftMonthlyOffDays = 8.5; }],
    ['平均時薪', (s) => { s.avgWage = NaN; }],
    ['開店準備時間', (s) => { s.auto.openPrep = 0.3; }],
    ['每週最多上班天數', (s) => { s.auto.maxDaysPerWeek = 5.5; }],
    ['最高工時', (s) => { s.auto.ftMaxHours = 30; }],
    ['最長時數', (s) => { s.auto.maxShiftHours = 3; }],
    ['休息時間過長', (s) => { s.breakThreshold = 1; s.breakLength = 4; }],
    ['星期一的開收店人數', (s) => { s.auto.openCount[0] = 1.2; }],
    ['早於 00:00', (s) => { s.businessHours[0].open = 0.5; }],
    ['超過隔天', (s) => { s.businessHours[0].close = 30; }],
    ['適用的星期', (s) => { s.auto.peaks[0].days = []; }],
    ['尖峰時段的人數', (s) => { s.auto.peaks[0].min = 2.3; }],
    ['排班仍需要', (s) => { s.auto.leadSkill = '舊能力'; }],
  ])('提示不合理的設定，%s', (message, change) => {
    const s = defaultSettings();
    change(s);
    expect(settingsError(s)).toContain(message);
  });

  it('跨日營業、零準備時間和不需開收店人員可分別設定', () => {
    const s = defaultSettings();
    s.businessHours[0] = { open: 22, close: 25, closed: false };
    s.auto.openPrep = 0;
    s.auto.openCount[0] = 3;
    s.auto.closeCount[0] = 1;
    s.auto.peaks = [{ days: [0], from: 23.5, to: 24.5, min: 4 }];
    expect(settingsError(s)).toBeNull();
    expect(staffingDemand(s, 0)).toEqual({ start: 22, end: 26, req: [3, 2, 2, 4, 4, 2, 1, 1] });
    s.auto.closeCount[0] = 0;
    expect(staffingDemand(s, 0).end).toBe(25);
    s.businessHours[0].closed = true;
    expect(staffingDemand(s, 0).req).toEqual([]);
  });
});
