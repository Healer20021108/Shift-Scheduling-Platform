import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copyHours, describeHours } from '../src/client/components/BusinessHoursEditor';
import { SettingsView } from '../src/client/views/SettingsView';
import { settingsIssue } from '../src/shared/settings';
import { defaultSettings, type StoreSettings } from '../src/shared/types';

vi.mock('../src/client/context', () => ({
  useApp: () => ({
    store: { id: 1, name: '我的門市', settings: defaultSettings() },
    stores: [],
    allEmployees: [],
    employees: [],
    canEdit: true,
    timeFormat: 'clock',
  }),
}));

describe('門市快速設定', () => {
  it('先顯示兩個欄位，可直接前往新增員工，進階功能預設收起', () => {
    const html = renderToStaticMarkup(createElement(SettingsView));
    const visible = html.replace(/<details\b[^>]*>[\s\S]*?<\/details>/g, '');
    expect(visible.match(/<(input|select|textarea)\b/g)).toHaveLength(2);
    expect(visible).toContain('門市名稱');
    expect(visible).toContain('每時段最少人數');
    expect(visible).toContain('新增員工');
    expect(visible).not.toContain('尚未儲存');
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    for (const name of ['營業時間與公休', '自動排班規則', '工時與成本', '節日與特殊日', '班別與能力']) {
      expect(html).toContain('<summary>' + name);
    }
  });

  it('相鄰時段以週別合併，跨日、公休與其他時段分開顯示', () => {
    const { businessHours: hours } = defaultSettings();
    expect(describeHours(hours, 'clock')).toEqual(['週一至週四 10:00–21:30', '週五至週日 10:00–22:00']);
    hours[1].closed = true;
    hours[4].close = 25.5;
    expect(describeHours(hours, 'clock')).toEqual([
      '週一 10:00–21:30', '週二 公休', '週三至週四 10:00–21:30', '週五 10:00–25:30', '週六至週日 10:00–22:00',
    ]);
  });

  it('統一營業時間不改動公休及原始資料，整週一致時僅顯示一行', () => {
    const { businessHours: hours } = defaultSettings();
    hours[0].closed = true;
    hours[5].closed = true;
    const updated = copyHours(hours, 1, 6);
    expect(updated[0]).toEqual(hours[0]);
    expect(updated[5]).toEqual({ open: 10, close: 22, closed: true });
    expect(updated[6].close).toBe(21.5);
    expect(hours[6].close).toBe(22);
    const all = copyHours(defaultSettings().businessHours, 0, 6);
    expect(describeHours(all, 'decimal')).toEqual(['每天 10.0–21.5']);
    expect(describeHours(all.map((h) => ({ ...h, closed: true })), 'clock')).toEqual(['每天 公休']);
  });

  it.each<[string, (s: StoreSettings) => void]>([
    ['basic', (s) => { s.minStaff = NaN; }],
    ['hours', (s) => { s.businessHours[2].close = 8; }],
    ['costs', (s) => { s.avgWage = -1; }],
    ['templates', (s) => { s.templates[0].end = 0; }],
    ['auto-rules', (s) => { s.auto.peaks[0].days = []; }],
  ])('設定錯誤可回到對應區塊 %s', (section, change) => {
    const settings = defaultSettings();
    change(settings);
    expect(settingsIssue(settings)?.section).toBe(section);
  });
});
