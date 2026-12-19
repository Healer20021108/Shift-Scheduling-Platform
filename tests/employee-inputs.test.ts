import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AvailabilityInput,
  calendarGesture,
  commonAvailability,
  conflictsWithShift,
  dragSelection,
  invalidWindow,
} from '../src/client/components/availability';
import { employeeInputs } from '../src/client/views/employeeInputs';
import { EmployeesView } from '../src/client/views/EmployeesView';
import { AvailabilityView } from '../src/client/views/AvailabilityView';
import { ALL_DAY, defaultSettings, type DayAvailability } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

vi.mock('../src/client/context', () => ({
  useApp: () => ({
    store: { id: 1, settings: defaultSettings() },
    allEmployees: [makeEmployee(1), makeEmployee(2, { active: false }), makeEmployee(3, { storeId: 2 })],
    canEdit: true,
    timeFormat: 'clock',
  }),
}));

describe('員工快速設定', () => {
  it('名單預設只顯示日常操作，排序、停用和刪除收進管理名單', () => {
    const html = renderToStaticMarkup(createElement(EmployeesView));
    expect(html).toContain('管理名單');
    expect(html).toContain('可上班月曆');
    expect(html).toContain('編輯');
    expect(html).toContain('href="#/auto"');
    expect(html).not.toContain('往上移');
    expect(html).not.toContain('>停用<');
    expect(html).not.toContain('>刪除<');
  });

  it('新增捷徑先顯示姓名與類型，其餘欄位放進預設收合的進階設定', () => {
    const html = renderToStaticMarkup(createElement(EmployeesView, { startAdding: true }));
    const form = html.split('<form ')[1].split('</form>')[0];
    const [basic, advanced] = form.split('<details class="advanced-settings">');
    expect(basic.match(/<input /g)).toHaveLength(1);
    expect(basic).toContain('姓名');
    expect(basic).toContain('兼職（PT）');
    expect(basic).toContain('正職（FT）');
    expect(advanced).toContain('進階設定');
    for (const label of ['排班能力', '可以開店', '可以收店', '每週最高工時', '職級', '員工編號', '到職日', '時薪']) {
      expect(advanced).toContain(label);
    }
  });
});

describe('員工排班參數', () => {
  const blank = { wage: '', minH: '', maxH: '', maxD: '' };

  it('空白沿用各類型的門市預設，0 保留為明確上限', () => {
    const settings = defaultSettings();
    settings.auto.ftMinHours = 36;
    settings.auto.ptMaxHours = 25;
    expect(employeeInputs(blank, 'FT', settings).hint).toContain('36～');
    expect(employeeInputs(blank, 'PT', settings).hint).toContain('0～25');
    const result = employeeInputs({ ...blank, wage: ' 206.5 ', maxD: '0' }, 'PT', settings);
    expect(result.values).toEqual({ hourlyWage: 206.5, minWeeklyHours: null, maxWeeklyHours: null, maxDaysPerWeek: 0 });
    expect(result.hint).toContain('不會自動排');
  });

  it('拒絕無效數字、半天、超過上限與個人上下限矛盾', () => {
    for (const input of [{ wage: '2O0' }, { wage: '-1' }, { maxD: '3.5' }, { maxD: '8' }, { minH: '85' }, { maxH: 'abc' }, { minH: '20', maxH: '18' }]) {
      const result = employeeInputs({ ...blank, ...input }, 'PT', defaultSettings());
      expect(result.values).toBeNull();
      expect(Object.keys(result.errors)).not.toHaveLength(0);
    }
  });

  it('個人上限優先於門市最低工時，工時不可達時提示但允許儲存', () => {
    const settings = defaultSettings();
    settings.auto.ftMinHours = 40;
    settings.auto.maxShiftHours = 8.5;
    settings.breakLength = 0.5;
    const capped = employeeInputs({ ...blank, maxH: '28' }, 'FT', settings);
    expect(capped.values?.maxWeeklyHours).toBe(28);
    expect(capped.hint).toContain('28 小時為上限');
    const short = employeeInputs({ ...blank, maxD: '4' }, 'FT', settings);
    expect(short.hint).toContain('最多可排 32 小時');
    expect(short.values?.maxDaysPerWeek).toBe(4);
    settings.auto.minShiftHours = 4;
    expect(employeeInputs({ ...blank, maxH: '2' }, 'PT', settings).hint).toContain('不足以安排一個班次');
  });
});

describe('可上班月曆', () => {
  const late: DayAvailability = { kind: 'window', from: 17.25, to: 24.75 };
  const none: DayAvailability = { kind: 'none', from: null, to: null };

  it('觸控起手先忽略輕微偏移，上下捲動，左右才選取', () => {
    expect(calendarGesture(4, -3)).toBe('pending');
    expect(calendarGesture(0, 80)).toBe('scroll');
    expect(calendarGesture(7, -30)).toBe('scroll');
    expect(calendarGesture(-12, 12)).toBe('scroll');
    expect(calendarGesture(-30, 5)).toBe('select');
    expect(calendarGesture(30, -4)).toBe('select');
  });

  it('跨週正反向拖曳都包含起迄日，從已選日期起拖則移除整段', () => {
    const dates = Array.from({ length: 14 }, (_, i) => `2027-02-${String(i + 1).padStart(2, '0')}`);
    const base = [dates[0], dates[7], dates[13]];
    const added = [dates[0], ...dates.slice(5, 10), dates[13]];
    expect(dragSelection(dates, base, dates[5], dates[9])).toEqual(added);
    expect(dragSelection(dates, base, dates[9], dates[5])).toEqual(added);
    expect(dragSelection(dates, added, dates[9], dates[5])).toEqual([dates[0], dates[13]]);
    expect(dragSelection(dates, base, dates[7], dates[7])).toEqual([dates[0], dates[13]]);
  });

  it('尚未選日期也能看見返回和儲存狀態，停用的員工只能檢視', () => {
    const render = (employeeId: number) => renderToStaticMarkup(createElement(AvailabilityView, { employeeId, month: '2026-12' }));
    const editable = render(1);
    expect(editable).toContain('返回員工');
    expect(editable).toContain('role="status"');
    expect(editable).toMatch(/<button[^>]*disabled[^>]*>儲存並返回/);
    const inactive = render(2);
    expect(inactive).toContain('返回員工');
    expect(inactive).toContain('僅供檢視');
    expect(inactive).not.toContain('儲存並返回');
  });

  it('停用、跨店或不存在的員工不會誤開其他人的月曆', () => {
    const render = (employeeId: number) => renderToStaticMarkup(createElement(AvailabilityView, { employeeId, month: '2026-12' }));
    expect(render(2)).toContain('E2 的可上班時間');
    expect(render(2)).toContain('員工已停用');
    expect(render(3)).toContain('找不到這位員工');
    expect(render(99)).not.toContain('E1 的可上班時間');
  });

  it('選取同一種設定會帶入原值，混合多選要重新指定', () => {
    expect(commonAvailability([late])).toEqual(late);
    expect(commonAvailability([late, { ...late }])).toEqual(late);
    expect(commonAvailability([late, { ...late, to: 22 }])).toBeNull();
    expect(commonAvailability([ALL_DAY, none])).toBeNull();
    expect(commonAvailability([])).toBeNull();
  });

  it('跨日時段可用，結束早於開始或等於開始會擋下', () => {
    expect(invalidWindow(late)).toBe(false);
    expect(invalidWindow({ ...late, to: 0.75 })).toBe(true);
    expect(invalidWindow({ ...late, to: 17.25 })).toBe(true);
    expect(invalidWindow({ ...late, from: null })).toBe(false);
  });

  it('可選 15 分鐘與跨日時間，並顯示自動排班實際可用的時段', () => {
    const html = renderToStaticMarkup(createElement(AvailabilityInput, { value: late, fmt: 'clock', onChange: () => {} }));
    expect(html).toContain('17:15');
    expect(html).toContain('24:45');
    expect(html).toContain('17:30–24:30');
    const short = renderToStaticMarkup(createElement(AvailabilityInput, {
      value: { ...late, to: 21.25 }, fmt: 'decimal', onChange: () => {}, minShiftHours: 4,
    }));
    expect(short).toContain('不足最短班 4 小時');
  });

  it('比對已排班，支援單邊時段、相同邊界與休假', () => {
    const day = '2026-12-18';
    const shift = makeShift(1, day, 17.25, 24.75);
    expect(conflictsWithShift(late, shift)).toBe(false);
    expect(conflictsWithShift({ ...late, from: 18, to: null }, shift)).toBe(true);
    expect(conflictsWithShift({ ...late, from: null, to: 24 }, shift)).toBe(true);
    expect(conflictsWithShift(none, shift)).toBe(true);
    expect(conflictsWithShift(none, makeOff(1, day))).toBe(false);
    expect(conflictsWithShift(ALL_DAY, shift)).toBe(false);
  });
});
