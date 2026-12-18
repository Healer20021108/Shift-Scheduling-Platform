import { describe, expect, it } from 'vitest';
import { businessHoursText, buildWeekSheet, COLORS, excelDate, guestLabel, remarkLines, weekExcelBytes, type WeekExcelInput } from '../src/client/weekExcel';
import { Sheet, colName, crc32, escapeXml, type CellValue, type Formula } from '../src/client/xlsx';
import { defaultSettings, type DayNote } from '../src/shared/types';
import { makeEmployee, makeOff, makeShift } from './helpers';

const MON = '2026-12-14';
const day = (i: number) => `2026-12-${14 + i}`;

function sample(): WeekExcelInput {
  const settings = defaultSettings();
  settings.businessHours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: 11, close: d < 4 ? 21.5 : 22, closed: false }));
  const emily = makeEmployee(1, { nameZh: '', nameEn: 'Emily', employmentType: 'FT' });
  const kelly = makeEmployee(2, { nameZh: '凱莉', nameEn: '' });
  const note = (i: number, over: Partial<DayNote>): DayNote => ({
    storeId: 1, date: day(i), keyNote: '', breakNote: '', tasks: '', earlyDuty: '', lateDuty: '', ...over,
  });
  return {
    storeName: '新店裕隆誠',
    settings,
    weekStart: MON,
    employees: [emily, kelly],
    entries: [
      makeShift(1, day(0), 10, 18.5, { tag: '交班' }),
      makeOff(2, day(0), 'off_request'),
      makeOff(2, day(1), 'off_assigned'),
      makeShift(1, day(2), 10, 17, { location: '新光' }),
      makeShift(2, day(3), 12, 16, { training: true }),
      makeShift(1, day(4), 14, 22.5, { tag: '交班/清帳', breakHours: 1 }),
      { ...makeOff(2, day(6), 'leave'), note: '喪假' },
      makeShift(null, day(5), 12.5, 20.5, { guestName: 'Andy（南港店）' }),
      // 別週的班不會出現
      makeShift(1, '2026-12-21', 10, 18),
    ],
    dayNotes: [
      note(0, { breakNote: 'Emily 14:00 休、Andy 16:30 休', tasks: 'Emily 訂甜甜圈／備品；Kelly 換錢；盤點', keyNote: '早班訂貨、確認備品；早晚班下班前整理備品' }),
    ],
    specialDays: [{ storeId: 1, date: day(3), name: '聖誕夜', from: 14, to: 22, minStaff: 4, note: '' }],
    meta: { storeId: 1, weekStart: MON, revenueForecast: 185000, laborCostTarget: null, dutyManager: 'Emily', remarks: '早中晚班記得使用交接表格' },
    ft: { month: '2026-12', hours: 176, offDays: 9 },
    duties: [0, 1, 2, 3, 4, 5, 6].map(() => ({ early: 'Emily', late: '' })),
  };
}

const at = (sheet: Sheet, a1: string) => {
  const m = a1.match(/^([A-Z]+)(\d+)$/)!;
  const col = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  return sheet.get(Number(m[2]), col);
};
const val = (sheet: Sheet, a1: string) => {
  const v = at(sheet, a1)?.value ?? null;
  return v !== null && typeof v === 'object' ? v.v : v;
};
const formula = (sheet: Sheet, a1: string) => (at(sheet, a1)?.value as Formula).f;

/** 找 B 欄是 label 的列（from 之後的第一列） */
const rowOf = (sheet: Sheet, label: string, from = 1) =>
  [...sheet.cells.entries()].sort((a, b) => a[0] - b[0]).find(([r, cells]) => r >= from && cells.get(2)?.value === label)![0];

describe('週班表匯出 Excel：版面和店裡的 WEEKLY 工作表一樣', () => {
  const sheet = buildWeekSheet(sample());

  it('工作表叫 WEEKLY；每天五欄，班長那欄藏起來；第 8～13 列（營業額、來客數、生產力）藏起來', () => {
    expect(sheet.name).toBe('WEEKLY');
    expect([...sheet.hiddenCols].map(colName)).toEqual(['F', 'K', 'P', 'U', 'Z', 'AE', 'AJ']);
    expect([...sheet.hiddenRows]).toEqual([8, 9, 10, 11, 12, 13]);
    expect(['B8', 'B9', 'B10', 'B11', 'B12', 'B13'].map((a) => val(sheet, a))).toEqual([
      'Sales 營業額', 'TC 來客數', 'AC 平均客單價', 'Productivity (Per man hours)', 'Productivity $', 'Labor Hours',
    ]);
    expect(formula(sheet, 'C10')).toBe('IF(C8>0,IFERROR(C8/C9,""),"")');
    expect(formula(sheet, 'C13')).toBe(`C${rowOf(sheet, 'Labor Hours', 17)}`);
    expect(sheet.printArea).toBe('A2:AL35');
    expect(sheet.zoom).toBe(60);
    expect(sheet.fontSize).toBe(14);
  });

  it('最上面是門市、營業額、人力成本目標，位置和原檔相同，數字都用公式算', () => {
    expect(val(sheet, 'C2')).toBe('WEEKLY SCHEDULE');
    expect(val(sheet, 'X2')).toBe('SHOP');
    expect(val(sheet, 'AB2')).toBe('新店裕隆誠');
    expect(val(sheet, 'AE2')).toBe('預估週營業額');
    expect(val(sheet, 'AJ2')).toBe(185000);
    expect(at(sheet, 'AJ2')!.style.numFmt).toBe('"NT$"#,##0');
    expect(val(sheet, 'B4')).toBe('12月 FT: off9-176HR');
    expect(sheet.merges).toContain('B4:B5');
    expect(val(sheet, 'B6')).toBe('值班主管：Emily');
    expect(val(sheet, 'C3')).toBe('營業時間');
    expect(val(sheet, 'M3')).toBe('一～四 11:00~21:30　五～日 11:00~22:00');
    expect(val(sheet, 'AF4')).toBe('非生產力工時：');
    expect(val(sheet, 'H5')).toBe(0.18);
    expect(at(sheet, 'H5')!.style).toMatchObject({ fill: COLORS.input, borderColor: COLORS.inputBorder, left: 'medium' });
    expect(formula(sheet, 'S5')).toBe('IF(AJ2>0,AJ2*H5,"")');
    expect(val(sheet, 'S5')).toBeCloseTo(33300);
    expect(val(sheet, 'AB5')).toBe(190);
    expect(val(sheet, 'AE5')).toBe('每人平均可上班次:');
    expect(formula(sheet, 'H6')).toBe('IFERROR(S5/AB5,"")');
    expect(val(sheet, 'H6')).toBeCloseTo(33300 / 190);
    // 預估班表時數 = 隱藏的 Labor Hours 列合計（原檔是 =AL13）
    expect(formula(sheet, 'S6')).toBe('AL13');
    expect(val(sheet, 'S6')).toBe(33.5);
    expect(formula(sheet, 'AB6')).toBe('IFERROR(S6-H6,"")');
    expect(formula(sheet, 'AL6')).toBe('IF(AJ2>0,IFERROR(AJ2/H6,""),"")');
  });

  it('表頭：星期、真的日期（節日寫在格式裡）、營業時間照原檔公式算', () => {
    expect(['B7', 'C7', 'H7', 'AG7'].map((a) => val(sheet, a))).toEqual(['Day', 'MON', 'TUE', 'SUN']);
    expect(['B14', 'C14', 'AG14'].map((a) => val(sheet, a))).toEqual(['DATE', excelDate(MON), excelDate(day(6))]);
    expect(at(sheet, 'C14')!.style.numFmt).toBe('m/d');
    expect(at(sheet, 'R14')!.style.numFmt).toBe('m/d" 聖誕夜"');
    expect(['B15', 'C15', 'D15', 'E15', 'G15', 'AB15', 'AD15', 'AF15'].map((a) => val(sheet, a))).toEqual(['營業時間', 11, '~', 21.5, 10, 11, 22, 10.5]);
    expect(formula(sheet, 'F15')).toBe('E15-C15');
    expect(formula(sheet, 'G15')).toBe('IF(F15=0,"",IF(F15>=11.5,F15-1,IF(F15>=5.5,F15-0.5,F15)))');
    expect(['B16', 'C16', 'AL16'].map((a) => val(sheet, a))).toEqual(['NAME', 'MON', 'Total']);
    expect(sheet.merges).toContain('C7:G7');
    expect(sheet.merges).toContain('AG14:AK14');
  });

  it('每天五欄：上班、標記、下班、班長（隱藏）、工時；交班綠色、清帳黃色、外派橘色、訓練淺藍', () => {
    expect(['B17', 'C17', 'D17', 'E17', 'F17', 'G17'].map((a) => val(sheet, a))).toEqual(['Emily - ( FT )', 10, '交班', 18.5, 8.5, 8]);
    expect(formula(sheet, 'F17')).toBe('E17-C17');
    expect(formula(sheet, 'G17')).toBe('IF(F17>4.5,F17-0.5,F17)');
    expect(at(sheet, 'D17')!.style.fill).toBe(COLORS.handover);
    expect(at(sheet, 'C17')!.style.fill).toBeUndefined();
    expect(['M17', 'N17', 'O17', 'Q17'].map((a) => val(sheet, a))).toEqual([10, '新光', 17, 6.5]);
    expect(['M17', 'N17', 'O17'].map((a) => at(sheet, a)!.style.fill)).toEqual([COLORS.orange, COLORS.orange, COLORS.orange]);
    expect(at(sheet, 'N17')!.style.bold).toBe(true);
    // 自訂休息 1 小時
    expect(['X17', 'AA17'].map((a) => val(sheet, a))).toEqual(['交班/清帳', 7.5]);
    expect(formula(sheet, 'AA17')).toBe('MAX(0,Z17-1)');
    expect(at(sheet, 'X17')!.style.fill).toBe(COLORS.cash);
    expect(formula(sheet, 'AL17')).toBe('SUM(G17,L17,Q17,V17,AA17,AF17,AK17)');
    expect(val(sheet, 'AL17')).toBe(22);
    // 別週的班沒有算進來
    expect(val(sheet, 'AG17')).toBeNull();
  });

  it('未手動標記時依早晚值班補標記，已指定清帳時不重複指派', () => {
    const input = sample();
    input.entries = [makeShift(1, MON, 10, 18.5), makeShift(2, MON, 18, 22)];
    input.duties[0] = { early: 'Emily', late: '凱莉' };
    const auto = buildWeekSheet(input);
    expect(val(auto, 'D17')).toBe('交班');
    expect(at(auto, 'D17')!.style).toMatchObject({ fill: COLORS.handover, h: 'center', bold: true });
    expect(val(auto, 'D18')).toBe('交班/清帳');
    expect(at(auto, 'D18')!.style).toMatchObject({ fill: COLORS.cash, h: 'center', bold: true });
    input.entries[0].tag = '清帳';
    const manual = buildWeekSheet(input);
    expect(val(manual, 'D17')).toBe('清帳');
    expect(val(manual, 'D18')).toBeNull();
  });

  it('員工空格依可上班月曆補 OFF，整天未排班也顯示，支援空格留白', () => {
    const input = sample();
    input.entries = [makeShift(1, MON, 10, 18), makeShift(1, day(1), 10, 18)];
    input.availability = [{ storeId: 1, employeeId: 2, date: MON, kind: 'none', from: null, to: null }];
    const auto = buildWeekSheet(input);
    expect(val(auto, 'D18')).toBe('OFF');
    expect(at(auto, 'D18')!.style.color).toBe(COLORS.red);
    expect(val(auto, 'I18')).toBe('OFF');
    expect(at(auto, 'I18')!.style.color).toBe(COLORS.black);
    expect(val(auto, 'N18')).toBe('OFF');
    expect(at(auto, 'N18')!.style.color).toBe(COLORS.black);
    expect(val(auto, 'D19')).toBeNull();
    expect(input.entries).toHaveLength(2);
  });

  it('夥伴畫休紅字 OFF、門市排休黑字 OFF、請假顯示備註', () => {
    expect(val(sheet, 'B18')).toBe('凱莉');
    expect(val(sheet, 'D18')).toBe('OFF');
    expect(at(sheet, 'D18')!.style.color).toBe(COLORS.red);
    expect(val(sheet, 'I18')).toBe('OFF');
    expect(at(sheet, 'I18')!.style.color).toBe(COLORS.black);
    expect(val(sheet, 'AH18')).toBe('請假 喪假');
    expect(['R18', 'S18', 'V18'].map((a) => val(sheet, a))).toEqual([12, '訓練', 4]);
    expect(at(sheet, 'R18')!.style.fill).toBe(COLORS.training);
  });

  it('外店支援：店名放在標題欄，人名放中間；至少留三列支援', () => {
    expect(['B19', 'AB19', 'AC19', 'AD19', 'AF19'].map((a) => val(sheet, a))).toEqual(['南港店支援', 12.5, 'Andy', 20.5, 7.5]);
    expect(at(sheet, 'AC19')!.style.fill).toBe(COLORS.guest);
    expect(['B20', 'B21'].map((a) => val(sheet, a))).toEqual(['支援', '支援']);
    expect(val(sheet, 'AL20')).toBe(0);
    expect(at(sheet, 'AL20')!.style.numFmt).toBe('0.0;-0.0;;@');
  });

  it('每日統計：人數、工時、支援、教育訓練、實際生產時數', () => {
    expect(rowOf(sheet, 'Manpower')).toBe(22);
    expect(formula(sheet, 'C22')).toBe('COUNTA(C17:C21)');
    const row = (label: string) => {
      const n = rowOf(sheet, label, 17);
      return [0, 1, 2, 3, 4, 5, 6].map((d) => val(sheet, `${colName(3 + d * 5)}${n}`)).concat(val(sheet, `AL${n}`));
    };
    expect(row('Manpower')).toEqual([1, 0, 1, 1, 1, 1, 0, 5]);
    expect(row('Labor Hours')).toEqual([8, 0, 6.5, 4, 7.5, 7.5, 0, 33.5]);
    expect(row('支援時數')).toEqual([0, 0, 0, 0, 0, 7.5, 0, 7.5]);
    expect(row('教育訓練時數')).toEqual([0, 0, 0, 4, 0, 0, 0, 4]);
    expect(row('實際生產時數')).toEqual([8, 0, 6.5, 0, 7.5, 0, 0, 22]);
    expect(formula(sheet, `R${rowOf(sheet, '教育訓練時數')}`)).toBe('SUM(V18)');
    expect(formula(sheet, 'C23')).toBe('SUM(G17:G21)');
  });

  it('值班、休息說明（兩列高）、工作分配（一項一列）、重點事項、備註（第一行紅色大字）', () => {
    expect(val(sheet, `C${rowOf(sheet, '值班人員')}`)).toBe('早 Emily');
    const brk = rowOf(sheet, '休息說明');
    expect(val(sheet, `C${brk}`)).toBe('Emily 14:00 休\nAndy 16:30 休');
    expect(sheet.merges).toContain(`B${brk}:B${brk + 1}`);
    expect(sheet.merges).toContain(`C${brk}:G${brk + 1}`);
    const task = rowOf(sheet, '每日工作分配');
    expect(task).toBe(brk + 2);
    expect([0, 1, 2].map((i) => val(sheet, `C${task + i}`))).toEqual(['Emily 訂甜甜圈／備品', 'Kelly 換錢', '盤點']);
    expect(sheet.merges).toContain(`B${task}:B${task + 2}`);
    const key = rowOf(sheet, '重點事項');
    expect(key).toBe(task + 3);
    expect(val(sheet, `C${key}`)).toBe('早班訂貨、確認備品\n早晚班下班前整理備品');
    expect(at(sheet, `C${key}`)!.style).toMatchObject({ fill: COLORS.orange, bold: true, size: 16 });
    expect(val(sheet, `B${key + 1}`)).toBe('備註：');
    expect(val(sheet, `C${key + 1}`)).toBe('早中晚班記得使用交接表格');
    expect(at(sheet, `C${key + 1}`)!.style).toMatchObject({ color: COLORS.red, size: 18, fill: COLORS.remarks });
    expect(sheet.merges).toContain(`C${key + 1}:AK${key + 1}`);
    // 第二行留著，圖例「班表修正」在這一列
    expect(val(sheet, `C${key + 2}`)).toBeNull();
    expect(at(sheet, `C${key + 2}`)!.style.fill).toBe(COLORS.remarks);
  });

  it('圖例放在 AL 欄，和原檔一樣', () => {
    const brk = rowOf(sheet, '休息說明');
    const legend = (r: number) => [val(sheet, `AL${r}`), at(sheet, `AL${r}`)!.style.color ?? at(sheet, `AL${r}`)!.style.fill ?? null];
    expect(legend(brk)).toEqual(['夥伴畫休', COLORS.red]);
    expect(legend(brk + 1)).toEqual(['門市排休', null]);
    expect(legend(brk + 2)).toEqual(['工作分配', null]);
    expect(legend(34)).toEqual(['新進教育訓練(多出人力)', COLORS.training]);
    expect(legend(35)).toEqual(['班表修正', COLORS.fix]);
  });

  it('右邊有班表異動表（不印出來），姓名跟著 B 欄', () => {
    expect(val(sheet, 'AQ14')).toBe('班表異動');
    expect(sheet.merges).toContain('AQ14:AX14');
    expect(['AR16', 'AS16', 'AT16', 'AU16'].map((a) => val(sheet, a))).toEqual(['原時段', '更改後夥伴', '更改後', '原因']);
    expect(formula(sheet, 'AQ15')).toBe('B15');
    expect(val(sheet, 'AQ15')).toBe('營業時間');
    expect(formula(sheet, 'AQ17')).toBe('B17');
    expect(val(sheet, 'AQ17')).toBe('Emily - ( FT )');
    expect(val(sheet, 'AQ22')).toBe('特殊');
    expect(sheet.merges).toContain('AU17:AX17');
  });

  it('合併儲存格不重疊（重疊時 Excel 會要求修復檔案）', () => {
    const cells = new Set<string>();
    for (const m of sheet.merges) {
      const [a, b] = m.split(':').map((x) => x.match(/^([A-Z]+)(\d+)$/)!);
      const c = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
      for (let r = Number(a[2]); r <= Number(b[2]); r++) {
        for (let col = c(a[1]); col <= c(b[1]); col++) {
          expect(cells.has(`${r},${col}`), `${m} 重疊`).toBe(false);
          cells.add(`${r},${col}`);
        }
      }
    }
  });

  it('每個公式先算好的結果和公式本身一致（不重新計算的預覽也看得到正確數字）', () => {
    expect(checkFormulas(sheet)).toBeGreaterThan(100);
  });

  it('手動填的人力成本目標寫成可以改的格子，目標排班時數等公式照著它算', () => {
    const base = sample();
    const manual = buildWeekSheet({ ...base, meta: { ...base.meta!, laborCostTarget: 46986 } });
    expect(val(manual, 'S5')).toBe(46986);
    expect(at(manual, 'S5')!.style).toMatchObject({ fill: COLORS.input, borderColor: COLORS.inputBorder, numFmt: '"$"#,##0' });
    expect(manual.merges).toContain('S5:U5');
    expect(formula(manual, 'H6')).toBe('IFERROR(S5/AB5,"")');
    expect(Math.round(val(manual, 'H6') as number)).toBe(247);
    expect(Math.round(val(manual, 'AL6') as number)).toBe(748);
    expect(val(manual, 'AB6')).toBeCloseTo(33.5 - 46986 / 190);
    checkFormulas(manual);
    // 沒有營業額也能算目標時數，生產力留白
    const noRevenue = buildWeekSheet({ ...base, meta: { ...base.meta!, revenueForecast: null, laborCostTarget: 19000 } });
    expect(val(noRevenue, 'H6')).toBe(100);
    expect(val(noRevenue, 'AL6')).toBe('');
    checkFormulas(noRevenue);
  });

  it('沒有預估營業額時，目標相關欄位留白', () => {
    const empty = buildWeekSheet({ ...sample(), meta: null, entries: [] });
    expect(val(empty, 'AJ2')).toBeNull();
    for (const a of ['S5', 'H6', 'AB6', 'AL6']) expect(val(empty, a), a).toBe('');
    expect(val(empty, 'S6')).toBe(0);
    expect(val(empty, 'B6')).toBeNull();
    // 沒有備註也留兩列
    expect(val(empty, `B${rowOf(empty, '重點事項') + 1}`)).toBe('備註：');
    checkFormulas(empty);
  });

  it('公休的日子：營業時間寫公休，工時留白', () => {
    const base = sample();
    const settings = { ...base.settings, businessHours: base.settings.businessHours.map((h, d) => (d === 0 ? { ...h, closed: true } : h)) };
    const closed = buildWeekSheet({ ...base, settings });
    expect(['C15', 'D15', 'E15', 'F15', 'G15'].map((a) => val(closed, a))).toEqual([null, '公休', null, 0, '']);
    checkFormulas(closed);
  });
});

/** 每個公式重新算一次，和檔案裡存的數字比較；回傳檢查了幾個公式 */
function checkFormulas(sheet: Sheet): number {
  let count = 0;
  for (const [r, cells] of sheet.cells) {
    for (const [c, cell] of cells) {
      const v = cell.value;
      if (v === null || typeof v !== 'object') continue;
      count++;
      const got = evaluate(sheet, r, c);
      if (typeof v.v === 'number') expect(got, `${colName(c)}${r}: ${v.f}`).toBeCloseTo(v.v, 9);
      else expect(got, `${colName(c)}${r}: ${v.f}`).toBe(v.v);
    }
  }
  return count;
}

describe('週班表匯出的小工具', () => {
  it('外店支援人員：「名字（店名）」拆成店名和名字', () => {
    expect(guestLabel('Andy（南港店）')).toEqual({ label: '南港店支援', name: 'Andy' });
    expect(guestLabel('Amy (A8)')).toEqual({ label: 'A8支援', name: 'Amy' });
    expect(guestLabel('小明')).toEqual({ label: '支援', name: '小明' });
    expect(guestLabel('（南港店）')).toEqual({ label: '支援', name: '（南港店）' });
  });

  it('營業時間：相同的連續幾天合併，公休也列出', () => {
    const open = { open: 10, close: 21.5, closed: false };
    expect(businessHoursText(Array(7).fill(open))).toBe('10:00~21:30');
    expect(businessHoursText([{ ...open, closed: true }, ...Array(6).fill(open)])).toBe('一 公休　二～日 10:00~21:30');
  });

  it('備註分兩行：有換行照換行，只有一行就把第一句放第一行', () => {
    expect(remarkLines('早中晚班記得使用交接表格，確認該班要完成的事項。上班超過 4.5 小時（含）記得休息半小時。二、四、日信差袋記得繳回。')).toEqual([
      '早中晚班記得使用交接表格，確認該班要完成的事項。',
      '上班超過 4.5 小時（含）記得休息半小時。二、四、日信差袋記得繳回。',
    ]);
    expect(remarkLines('第一行\n第二行\n\n第三行')).toEqual(['第一行', '第二行', '第三行']);
    expect(remarkLines('記得繳回信差袋！')).toEqual(['記得繳回信差袋！']);
    expect(remarkLines('沒有句號')).toEqual(['沒有句號']);
    expect(remarkLines('  ')).toEqual([]);
  });

  it('Excel 日期序號', () => {
    expect(excelDate('2026-12-14')).toBe(46370);
    expect(excelDate('1900-03-01')).toBe(61);
  });

  it('XML 特殊字元與控制字元', () => {
    expect(escapeXml('A&B <c> "d"\u0001\n')).toBe('A&amp;B &lt;c&gt; &quot;d&quot;\n');
  });
});

describe('.xlsx 檔案', () => {
  const bytes = weekExcelBytes(sample(), new Date(2026, 11, 15, 9, 30));

  it('是完整的 zip：檔案清單、大小、CRC 都正確', () => {
    const files = unzip(bytes);
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      ...Array.from({ length: 8 }, (_, i) => `xl/worksheets/sheet${i + 1}.xml`),
      'xl/styles.xml',
    ]);
    const text = (name: string) => new TextDecoder().decode(files.get(name));
    const workbook = text('xl/workbook.xml');
    expect(workbook).toContain('<sheet name="WEEKLY" sheetId="1" r:id="rId1"/>');
    expect(workbook).toContain(`<definedName name="_xlnm.Print_Area" localSheetId="0">'WEEKLY'!$A$2:$AL$35</definedName>`);
    const xml = text('xl/worksheets/sheet1.xml');
    expect(xml).toContain('<c r="D17" s="');
    expect(xml).toContain('t="inlineStr"><is><t xml:space="preserve">交班</t></is></c>');
    expect(xml).toContain('<f>IF(F17&gt;4.5,F17-0.5,F17)</f><v>8</v>');
    expect(xml).toContain('<mergeCell ref="C7:G7"/>');
    expect(xml).toContain('<col min="6" max="6" width="5.5" customWidth="1" hidden="1"/>');
    expect(xml).toContain('<row r="8" ht="21" customHeight="1" hidden="1">');
    expect(xml).toContain('zoomScale="60"');
    expect(xml).toContain('orientation="landscape" fitToWidth="1" fitToHeight="1"');
    const styles = text('xl/styles.xml');
    expect(styles).toContain(`<fgColor rgb="FF${COLORS.handover}"/>`);
    expect(styles).toContain('formatCode="&quot;NT$&quot;#,##0"');
    expect(styles).toContain('<sz val="14"/>');
    expect(styles).toContain('<left style="double">');
    // 每個 XML 都能解析
    for (const [name] of files) expect(text(name).startsWith('<?xml'), name).toBe(true);
  });

  it('週表與週一至週日雙向連結，休假不計人力，支援顯示姓名', () => {
    const files = unzip(bytes);
    const xml = (n: number) => new TextDecoder().decode(files.get(`xl/worksheets/sheet${n}.xml`));
    const week = xml(1);
    ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].forEach((name, d) => {
      const day = xml(d + 2);
      const col = colName(3 + d * 5);
      expect(week).toContain(`<f>${name}!D3</f>`);
      expect(week).toContain(`<f>${name}!F4</f>`);
      expect(day).toContain(`WEEKLY!${col}14`);
      expect(day).toContain(`WEEKLY!${col}17`);
      expect(day).toContain(`WEEKLY!${colName(5 + d * 5)}17`);
      expect(day).toContain('<f>M4*Q4+T4*X4</f>');
    });
    expect(xml(2)).toContain('WEEKLY!D18)</f><v>OFF</v>');
    expect(xml(2)).toContain('<f>SUM(N9:N13)</f><v>1</v>');
    expect(xml(2)).toContain('<f>SUM(AE9:AE13)</f><v>0</v>');
    expect(xml(2)).toContain('<f>SUM(AT9:AT13)</f><v>8</v>');
    expect(xml(7)).toContain('WEEKLY!AC19)</f><v>Andy</v>');
  });

  it('超過原範本列數的末位員工與跨日班也列入統計', () => {
    const data = sample();
    data.employees = Array.from({ length: 20 }, (_, i) => makeEmployee(i + 1));
    data.entries = [makeShift(20, day(6), 14, 26)];
    const sun = new TextDecoder().decode(unzip(weekExcelBytes(data)).get('xl/worksheets/sheet8.xml'));
    expect(sun).toContain('WEEKLY!AG36)</f><v>14</v>');
    expect(sun).toContain('<f>SUM(AQ9:AQ31)</f><v>1</v>');
    expect(sun).toContain('<f>SUM(AT9:AT31)</f><v>11</v>');
  });

  it('CRC32 和標準值一致', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});

/** 讀不壓縮的 zip（只給測試用） */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = bytes.length - 22;
  expect(v.getUint32(eocd, true)).toBe(0x06054b50);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  expect(p + v.getUint32(eocd + 12, true)).toBe(eocd);
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50);
    const crc = v.getUint32(p + 16, true);
    const size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const offset = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    expect(v.getUint32(offset, true)).toBe(0x04034b50);
    expect(v.getUint16(offset + 8, true)).toBe(0);
    const localNameLen = v.getUint16(offset + 26, true);
    const start = offset + 30 + localNameLen + v.getUint16(offset + 28, true);
    const data = bytes.subarray(start, start + size);
    expect(crc32(data), name).toBe(crc);
    out.set(name, data);
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

// ---- 迷你公式計算：只支援班表用到的 SUM、COUNT、COUNTA、IF、IFERROR、MAX 和四則運算 ----

type Val = number | string | null | { error: string };
const isErr = (v: unknown): v is { error: string } => typeof v === 'object' && v !== null && 'error' in v;

function evaluate(sheet: Sheet, row: number, col: number, seen = new Set<string>()): Val {
  const key = `${row},${col}`;
  if (seen.has(key)) throw new Error(`循環參照 ${key}`);
  const cell = sheet.get(row, col);
  const v: CellValue | undefined = cell?.value;
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'object') return v;
  const next = new Set(seen).add(key);
  return new Parser(v.f, (r, c) => evaluate(sheet, r, c, next)).parse();
}

class Parser {
  private i = 0;
  constructor(private src: string, private cell: (r: number, c: number) => Val) {}

  parse(): Val {
    const v = this.compare();
    if (this.i !== this.src.length) throw new Error(`無法解析：${this.src}`);
    return v;
  }

  private peek(re: RegExp): string | null {
    const m = this.src.slice(this.i).match(re);
    return m ? m[0] : null;
  }

  private eat(s: string) {
    if (!this.src.startsWith(s, this.i)) throw new Error(`預期 ${s}：${this.src}`);
    this.i += s.length;
  }

  private num(v: Val): number | { error: string } {
    if (isErr(v)) return v;
    if (v === null) return 0;
    if (typeof v === 'number') return v;
    return { error: '#VALUE!' };
  }

  private compare(): Val {
    const left = this.additive();
    const op = this.peek(/^(>=|<=|<>|>|<|=)/);
    if (!op) return left;
    this.i += op.length;
    const right = this.additive();
    const a = this.num(left);
    const b = this.num(right);
    if (op === '=' && (typeof left === 'string' || typeof right === 'string' || left === null || right === null)) {
      return (left ?? '') === (right ?? '') ? 1 : 0;
    }
    if (isErr(a)) return a;
    if (isErr(b)) return b;
    return { '>': a > b, '<': a < b, '>=': a >= b, '<=': a <= b, '<>': a !== b, '=': a === b }[op]! ? 1 : 0;
  }

  private additive(): Val {
    let v = this.term();
    for (let op = this.peek(/^[+-]/); op; op = this.peek(/^[+-]/)) {
      this.i++;
      const a = this.num(v);
      const b = this.num(this.term());
      v = isErr(a) ? a : isErr(b) ? b : op === '+' ? a + b : a - b;
    }
    return v;
  }

  private term(): Val {
    let v = this.unary();
    for (let op = this.peek(/^[*/]/); op; op = this.peek(/^[*/]/)) {
      this.i++;
      const a = this.num(v);
      const b = this.num(this.unary());
      v = isErr(a) ? a : isErr(b) ? b : op === '*' ? a * b : b === 0 ? { error: '#DIV/0!' } : a / b;
    }
    return v;
  }

  private unary(): Val {
    if (this.peek(/^-/)) {
      this.i++;
      const a = this.num(this.unary());
      return isErr(a) ? a : -a;
    }
    return this.atom();
  }

  private args(): (() => Val | Val[])[] {
    const list: (() => Val | Val[])[] = [];
    this.eat('(');
    if (this.peek(/^\)/)) {
      this.i++;
      return list;
    }
    for (;;) {
      // 參數延後計算，IF / IFERROR 才能只算需要的那一邊
      const start = this.i;
      this.skipArg();
      const text = this.src.slice(start, this.i);
      list.push(() => {
        const range = text.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
        if (range) return this.range(range);
        return new Parser(text, this.cell).parse();
      });
      if (this.peek(/^,/)) this.i++;
      else break;
    }
    this.eat(')');
    return list;
  }

  private skipArg() {
    let depth = 0;
    let inStr = false;
    for (; this.i < this.src.length; this.i++) {
      const ch = this.src[this.i];
      if (ch === '"') inStr = !inStr;
      if (inStr) continue;
      if (ch === '(') depth++;
      if (ch === ')') {
        if (depth === 0) return;
        depth--;
      }
      if (ch === ',' && depth === 0) return;
    }
  }

  private range(m: RegExpMatchArray): Val[] {
    const c = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    const out: Val[] = [];
    for (let r = Number(m[2]); r <= Number(m[4]); r++) for (let col = c(m[1]); col <= c(m[3]); col++) out.push(this.cell(r, col));
    return out;
  }

  private atom(): Val {
    const n = this.peek(/^\d+(\.\d+)?/);
    if (n) {
      this.i += n.length;
      return Number(n);
    }
    if (this.peek(/^"/)) {
      const s = this.peek(/^"[^"]*"/)!;
      this.i += s.length;
      return s.slice(1, -1);
    }
    if (this.peek(/^\(/)) {
      this.i++;
      const v = this.compare();
      this.eat(')');
      return v;
    }
    const fn = this.peek(/^[A-Z]+(?=\()/);
    if (fn) {
      this.i += fn.length;
      const args = this.args();
      const flat = () => args.flatMap((a) => a());
      switch (fn) {
        case 'SUM': {
          const err = flat().find(isErr);
          return err ?? flat().reduce<number>((s, x) => s + (typeof x === 'number' ? x : 0), 0);
        }
        case 'COUNT':
          return flat().filter((x) => typeof x === 'number').length;
        case 'COUNTA':
          return flat().filter((x) => x !== null).length;
        case 'MAX': {
          const nums = flat().filter((x): x is number => typeof x === 'number');
          return nums.length ? Math.max(...nums) : 0;
        }
        case 'IF': {
          const c = args[0]() as Val;
          const truthy = typeof c === 'number' ? c !== 0 : !!c;
          return truthy ? (args[1]() as Val) : args[2] ? (args[2]() as Val) : 0;
        }
        case 'IFERROR': {
          const v = args[0]() as Val;
          return isErr(v) ? (args[1]() as Val) : v;
        }
        default:
          throw new Error(`不支援的函數 ${fn}`);
      }
    }
    const ref = this.peek(/^[A-Z]+\d+/);
    if (ref) {
      this.i += ref.length;
      const m = ref.match(/^([A-Z]+)(\d+)$/)!;
      return this.cell(Number(m[2]), [...m[1]].reduce((s, ch) => s * 26 + ch.charCodeAt(0) - 64, 0));
    }
    throw new Error(`無法解析：${this.src.slice(this.i)}`);
  }
}
