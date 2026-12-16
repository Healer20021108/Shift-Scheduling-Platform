import { describe, expect, it } from 'vitest';
import { colPx, displayText, formatNumber, previewGrid } from '../src/client/excelPreview';
import { buildWeekSheet, COLORS } from '../src/client/weekExcel';
import { defaultSettings } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

describe('Excel 數字格式（預覽用）', () => {
  it('匯出會用到的格式', () => {
    expect(formatNumber(8, '0.0')).toBe('8.0');
    expect(formatNumber(7.25, '0.0')).toBe('7.3');
    expect(formatNumber(185000, '"NT$"#,##0')).toBe('NT$185,000');
    expect(formatNumber(46986, '"$"#,##0')).toBe('$46,986');
    expect(formatNumber(0.18, '0.0%')).toBe('18.0%');
    expect(formatNumber(247.29, '#,##0')).toBe('247');
    expect(formatNumber(-64.79, '#,##0;-#,##0;0')).toBe('-65');
    expect(formatNumber(0, '#,##0;-#,##0;0')).toBe('0');
    expect(formatNumber(1234.5, '#,##0.00')).toBe('1,234.50');
    expect(formatNumber(8, '0.0_ ')).toBe('8.0 ');
  });

  it('0 不顯示的格式、負數、通用格式', () => {
    expect(formatNumber(0, '0.0;-0.0;;@')).toBe('');
    expect(formatNumber(7.5, '0.0;-0.0;;@')).toBe('7.5');
    expect(formatNumber(-2, '0.0;-0.0;;@')).toBe('-2.0');
    expect(formatNumber(-2, '0.0')).toBe('-2.0');
    expect(formatNumber(13.5)).toBe('13.5');
    expect(formatNumber(1 / 3, 'General')).toBe('0.3333333333');
  });

  it('日期：m/d，節日名稱寫在格式裡', () => {
    expect(formatNumber(46370, 'm/d')).toBe('12/14');
    expect(formatNumber(46373, 'm/d" 聖誕夜"')).toBe('12/17 聖誕夜');
    expect(formatNumber(46370, 'yyyy/mm/dd')).toBe('2026/12/14');
  });

  it('格子顯示的文字：公式顯示算好的結果', () => {
    expect(displayText({ f: 'E17-C17', v: 8.5 }, '0.0')).toBe('8.5');
    expect(displayText({ f: 'IFERROR(S5/AB5,"")', v: '' }, '#,##0')).toBe('');
    expect(displayText('OFF')).toBe('OFF');
    expect(displayText(null)).toBe('');
    expect(displayText('備品', '0.0;-0.0;;"#"@')).toBe('#備品');
  });
});

describe('Excel 版面預覽：和匯出的工作表一樣', () => {
  const settings = defaultSettings();
  settings.businessHours = [0, 1, 2, 3, 4, 5, 6].map(() => ({ open: 11, close: 21.5, closed: false }));
  const sheet = buildWeekSheet({
    storeName: '新店裕隆誠',
    settings,
    weekStart: '2026-12-14',
    employees: [makeEmployee(1, { nameEn: 'Emily', employmentType: 'FT' }), makeEmployee(2, { nameEn: 'Kelly' })],
    entries: [makeShift(1, '2026-12-14', 10, 18.5, { tag: '交班' }), makeOff(2, '2026-12-14', 'off_request')],
    dayNotes: [],
    specialDays: [],
    meta: { storeId: 1, weekStart: '2026-12-14', revenueForecast: 185000, laborCostTarget: 46986, dutyManager: '', remarks: '' },
    ft: { month: '2026-12', hours: 176, offDays: 9 },
    duties: [0, 1, 2, 3, 4, 5, 6].map(() => ({ early: '', late: '' })),
  });
  const grid = previewGrid(sheet);
  const cell = (key: string) => grid.rows.flatMap((r) => r.cells).find((c) => c.key === key);

  it('只顯示列印範圍 A～AL，隱藏的欄和列不顯示', () => {
    expect(grid.cols[0].col).toBe(1);
    expect(grid.cols.at(-1)!.col).toBe(38);
    // 38 欄扣掉 7 個隱藏的班長欄
    expect(grid.cols).toHaveLength(31);
    expect(grid.cols.some((c) => c.col === 6)).toBe(false);
    expect(grid.rows[0].row).toBe(2);
    expect(grid.rows.some((r) => r.row >= 8 && r.row <= 13)).toBe(false);
    expect(grid.width).toBe(grid.cols.reduce((s, c) => s + c.width, 0));
    expect(grid.cols.find((c) => c.col === 2)!.width).toBe(colPx(31.75));
  });

  it('合併儲存格：跨欄數不算隱藏欄，被蓋掉的格子不會出現', () => {
    // 星期列 C7:G7 有 5 欄，其中 F 欄隱藏
    expect(cell('C7')).toMatchObject({ text: 'MON', colSpan: 4, rowSpan: 1 });
    expect(cell('D7')).toBeUndefined();
    // 正職工時框 B4:B5
    expect(cell('B4')).toMatchObject({ text: '12月 FT: off9-176HR', rowSpan: 2 });
    expect(cell('B5')).toBeUndefined();
  });

  it('合併範圍的左上角在隱藏欄時，內容畫在第一個看得到的格子', () => {
    // 預估週營業額 AJ2:AL2，AJ 是週日的班長欄（隱藏）
    expect(cell('AJ2')).toBeUndefined();
    expect(cell('AK2')).toMatchObject({ text: 'NT$185,000', colSpan: 2 });
    expect(cell('AK2')!.style.background).toBe(`#${COLORS.revenue}`);
    // 「預估週營業額」AE2:AI2，AE 是週六的班長欄
    expect(cell('AF2')).toMatchObject({ text: '預估週營業額', colSpan: 4 });
  });

  it('顯示的文字和格式：金額、百分比、日期、工時', () => {
    expect(cell('H5')!.text).toBe('18.0%');
    expect(cell('S5')!.text).toBe('$46,986');
    expect(cell('H6')!.text).toBe('247');
    expect(cell('C14')!.text).toBe('12/14');
    expect(['C17', 'D17', 'E17', 'G17'].map((k) => cell(k)!.text)).toEqual(['10', '交班', '18.5', '8.0']);
    expect(cell('D18')!.text).toBe('OFF');
  });

  it('底色、字色、粗體、框線', () => {
    expect(cell('D17')!.style).toMatchObject({ background: `#${COLORS.handover}`, fontWeight: '700' });
    expect(cell('D18')!.style.color).toBe(`#${COLORS.red}`);
    expect(cell('B17')!.style.borderLeft).toBe('3px double #000000');
    expect(cell('H5')!.style).toMatchObject({ borderTop: `2px solid #${COLORS.inputBorder}`, borderRight: `2px solid #${COLORS.inputBorder}` });
    // 字級 14 點 ≈ 19px
    expect(cell('C17')!.style.fontSize).toBe('19px');
    expect(cell('C17')!.style.textAlign).toBe('center');
  });
});
