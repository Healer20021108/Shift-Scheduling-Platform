import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EntryEditor } from '../src/client/components/EntryEditor';
import { defaultSettings, type Entry } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

vi.mock('../src/client/context', () => ({
  useApp: () => ({ store: { id: 1, settings: defaultSettings() }, stores: [], timeFormat: 'clock' }),
}));

const date = '2026-12-16';

function render(entry: Entry | null) {
  return renderToStaticMarkup(createElement(EntryEditor, {
    target: { date, employee: entry?.employeeId === null ? null : makeEmployee(1), entry },
    allEntries: [],
    onClose: () => {},
    onSaved: () => {},
  }));
}

describe('手動排班', () => {
  it('新增可直接選常用班別或上下班時間，其他欄位預設收合', () => {
    const [basic, advanced] = render(null).split('<details class="advanced-settings">');
    expect(basic).toContain('常用班別');
    expect(basic).toContain('上班時間');
    expect(basic).toContain('下班時間');
    expect(advanced).toContain('自訂班別標記');
    expect(advanced).toContain('到其他門市支援');
  });

  it('收合時仍提示既有支援、訓練和備註，時間錯誤保持可見', () => {
    const entry = makeShift(1, date, 10, 11, {
      breakHours: 1, tag: '盤點', location: '信義店', training: true, note: '交接',
    });
    const [basic, advanced] = render(entry).split('<details');
    expect(basic).toContain('休息時間必須短於班別長度');
    expect(advanced.split('</summary>')[0]).toContain('盤點、支援信義店、教育訓練、已填備註');
    expect(advanced).toContain('value="交接"');
  });

  it('支援人員的姓名和請假的備註保留在外層', () => {
    const guest = render(makeShift(null, date, 10, 16));
    expect(guest.split('<details')[0]).toContain('支援人員姓名');
    expect(guest).not.toContain('到其他門市支援');
    const leave = render(makeOff(1, date, 'leave'));
    expect(leave).toContain('備註');
    expect(leave).not.toContain('<details');
  });
});
