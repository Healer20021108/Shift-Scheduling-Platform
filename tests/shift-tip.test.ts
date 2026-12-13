import { describe, expect, it } from 'vitest';
import { entryTip } from '../src/client/components/shift';
import { defaultSettings } from '../src/shared/types';
import { makeOff, makeShift } from './helpers';

const settings = defaultSettings();

describe('班表格子的滑鼠提示', () => {
  it('列出時間、工時、休息、標記、備註和提醒', () => {
    const entry = makeShift(1, '2026-12-16', 10, 18.5, { tag: '交班', location: '信義店', note: '帶新人' });
    const tip = entryTip('Emily', '2026-12-16', entry, settings, 'clock', [
      { employeeId: 1, date: '2026-12-16', level: 'error', message: '兩班間隔不到 11 小時' },
    ]);
    expect(tip.split('\n')).toEqual([
      'Emily · 12/16（三）',
      '10:00 – 18:30　工時 8.0h（休息 0.5h）',
      '交班、支援 信義店',
      '備註：帶新人',
      '需處理：兩班間隔不到 11 小時',
    ]);
  });

  it('休假顯示完整名稱，空白格沒有提示', () => {
    expect(entryTip('Kelly', '2026-12-16', makeOff(2, '2026-12-16', 'off_request'), settings, 'clock')).toBe('Kelly · 12/16（三）\n夥伴畫休');
    expect(entryTip('Kelly', '2026-12-16', undefined, settings, 'clock')).toBe('');
  });
});
