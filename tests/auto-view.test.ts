import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DemandSummary } from '../src/client/components/DemandSummary';
import { AutoView } from '../src/client/views/AutoView';
import { defaultSettings } from '../src/shared/types';
import { weekDates } from '../src/shared/dates';
import { makeEmployee } from './helpers';

vi.mock('../src/client/hooks', () => ({ useIsPhone: () => false }));
vi.mock('../src/client/context', () => ({
  useApp: () => ({
    store: { id: 1, settings: defaultSettings() },
    employees: [],
    allEmployees: [],
    canEdit: true,
    timeFormat: 'clock',
  }),
}));

describe('初次自動排班', () => {
  it('沒有員工時可直接開始新增，不顯示排班操作', () => {
    const html = renderToStaticMarkup(createElement(AutoView, { date: '2026-12-14' }));
    expect(html).toContain('href="#/employees/new"');
    expect(html).not.toContain('產生班表預覽');
  });

  it('預設收合逐日試算，仍然看得到總需求和人力不足提醒', () => {
    const html = renderToStaticMarkup(createElement(DemandSummary, {
      settings: defaultSettings(),
      employees: [makeEmployee(1, { canOpen: false })],
      dates: weekDates('2026-12-14'),
      fmt: 'clock',
      collapsible: true,
    }));
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    const [content, outside] = html.split('</details>');
    expect(content).toMatch(/<summary>本週最低人力需求.*人時.*<\/summary>/);
    expect(content).toContain('排班時段');
    expect(outside).toContain('符合資格的員工只有 0 人');
  });
});
