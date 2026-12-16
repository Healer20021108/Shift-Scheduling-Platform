import { describe, expect, it } from 'vitest';
import { businessHoursText, buildWeekSheet, COLORS, guestLabel, weekExcelBytes, type WeekExcelInput } from '../src/client/weekExcel';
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

/** 找第一欄是 label 的列 */
const rowOf = (sheet: Sheet, label: string) => [...sheet.cells.entries()].find(([, cells]) => cells.get(1)?.value === label)![0];

describe('週班表匯出 Excel：版面和店裡的週班表一樣', () => {
  const sheet = buildWeekSheet(sample());

  it('最上面是門市、營業額、人力成本目標，數字都用公式算', () => {
    expect(sheet.name).toBe('12.14-12.20');
    expect(val(sheet, 'B1')).toBe('WEEKLY SCHEDULE');
    expect(val(sheet, 'V1')).toBe('新店裕隆誠');
    expect(val(sheet, 'AD1')).toBe(185000);
    expect(at(sheet, 'AD1')!.style.numFmt).toBe('"NT$"#,##0');
    expect(val(sheet, 'A2')).toBe('12月 FT: off9-176HR');
    expect(val(sheet, 'A4')).toBe('值班主管：Emily');
    expect(val(sheet, 'F2')).toBe('一～四 11:00~21:30　五～日 11:00~22:00');
    expect(val(sheet, 'F3')).toBe(0.18);
    expect(formula(sheet, 'N3')).toBe('IF(AD1>0,AD1*F3,"")');
    expect(val(sheet, 'N3')).toBeCloseTo(33300);
    expect(val(sheet, 'V3')).toBe(190);
    expect(formula(sheet, 'F4')).toBe('IFERROR(N3/V3,"")');
    expect(val(sheet, 'F4')).toBeCloseTo(33300 / 190);
  });

  it('表頭：星期、日期（含節日）、每天的營業時間', () => {
    expect(['A5', 'B5', 'F5', 'Z5'].map((a) => val(sheet, a))).toEqual(['Day', 'MON', 'TUE', 'SUN']);
    expect(['A6', 'B6', 'N6'].map((a) => val(sheet, a))).toEqual(['DATE', '12/14', '12/17 聖誕夜']);
    expect(['A7', 'B7', 'C7', 'D7', 'E7', 'V7', 'X7', 'Y7'].map((a) => val(sheet, a))).toEqual(['營業時間', 11, '~', 21.5, 10.5, 11, 22, 11]);
    expect(['A8', 'B8', 'AD8'].map((a) => val(sheet, a))).toEqual(['NAME', 'MON', 'Total']);
    expect(sheet.merges).toContain('B5:E5');
    expect(sheet.merges).toContain('Z6:AC6');
  });

  it('每天四欄：上班、標記、下班、工時；交班綠色、清帳黃色、外派橘色、訓練淺藍', () => {
    expect(['A9', 'B9', 'C9', 'D9', 'E9'].map((a) => val(sheet, a))).toEqual(['Emily - ( FT )', 10, '交班', 18.5, 8]);
    expect(formula(sheet, 'E9')).toBe('IF(D9-B9>4.5,D9-B9-0.5,D9-B9)');
    expect(at(sheet, 'C9')!.style.fill).toBe(COLORS.handover);
    expect(at(sheet, 'B9')!.style.fill).toBeUndefined();
    expect(['J9', 'K9', 'L9', 'M9'].map((a) => val(sheet, a))).toEqual([10, '新光', 17, 6.5]);
    expect(['J9', 'K9', 'L9'].map((a) => at(sheet, a)!.style.fill)).toEqual([COLORS.orange, COLORS.orange, COLORS.orange]);
    expect(at(sheet, 'K9')!.style.bold).toBe(true);
    // 自訂休息 1 小時
    expect(['S9', 'U9'].map((a) => val(sheet, a))).toEqual(['交班/清帳', 7.5]);
    expect(formula(sheet, 'U9')).toBe('MAX(0,T9-R9-1)');
    expect(at(sheet, 'S9')!.style.fill).toBe(COLORS.cash);
    expect(formula(sheet, 'AD9')).toBe('SUM(E9,I9,M9,Q9,U9,Y9,AC9)');
    expect(val(sheet, 'AD9')).toBe(22);
    // 別週的班沒有算進來
    expect(val(sheet, 'AC9')).toBeNull();
  });

  it('夥伴畫休紅字 OFF、門市排休黑字 OFF、請假顯示備註', () => {
    expect(val(sheet, 'A10')).toBe('凱莉');
    expect(val(sheet, 'C10')).toBe('OFF');
    expect(at(sheet, 'C10')!.style.color).toBe(COLORS.red);
    expect(val(sheet, 'G10')).toBe('OFF');
    expect(at(sheet, 'G10')!.style.color).toBeUndefined();
    expect(val(sheet, 'AA10')).toBe('請假 喪假');
    expect(['N10', 'O10', 'Q10'].map((a) => val(sheet, a))).toEqual([12, '訓練', 4]);
    expect(at(sheet, 'N10')!.style.fill).toBe(COLORS.training);
  });

  it('外店支援：店名放在第一欄，人名放中間；至少留三列支援', () => {
    expect(['A11', 'V11', 'W11', 'X11', 'Y11'].map((a) => val(sheet, a))).toEqual(['南港店支援', 12.5, 'Andy', 20.5, 7.5]);
    expect(at(sheet, 'W11')!.style.fill).toBe(COLORS.orange);
    expect(['A12', 'A13'].map((a) => val(sheet, a))).toEqual(['支援', '支援']);
    expect(val(sheet, 'AD12')).toBe(0);
    expect(at(sheet, 'AD12')!.style.numFmt).toBe('0.0;-0.0;;@');
  });

  it('每日統計：人數、工時、支援、教育訓練、實際生產時數', () => {
    const r = rowOf(sheet, 'Manpower');
    expect(r).toBe(14);
    expect(formula(sheet, 'B14')).toBe('COUNT(E9:E13)');
    const row = (label: string) => {
      const n = rowOf(sheet, label);
      return [0, 1, 2, 3, 4, 5, 6].map((d) => val(sheet, `${colName(2 + d * 4)}${n}`)).concat(val(sheet, `AD${n}`));
    };
    expect(row('Manpower')).toEqual([1, 0, 1, 1, 1, 1, 0, 5]);
    expect(row('Labor Hours')).toEqual([8, 0, 6.5, 4, 7.5, 7.5, 0, 33.5]);
    expect(row('支援時數')).toEqual([0, 0, 0, 0, 0, 7.5, 0, 7.5]);
    expect(row('教育訓練時數')).toEqual([0, 0, 0, 4, 0, 0, 0, 4]);
    expect(row('實際生產時數')).toEqual([8, 0, 6.5, 0, 7.5, 0, 0, 22]);
    expect(formula(sheet, `N${rowOf(sheet, '教育訓練時數')}`)).toBe('SUM(Q10)');
    // 預估班表時數 = Labor Hours 合計
    expect(formula(sheet, 'N4')).toBe(`AD${rowOf(sheet, 'Labor Hours')}`);
    expect(val(sheet, 'N4')).toBe(33.5);
  });

  it('值班、休息說明、工作分配（一項一列）、重點事項、備註', () => {
    expect(val(sheet, `B${rowOf(sheet, '值班人員')}`)).toBe('早 Emily');
    expect(val(sheet, `B${rowOf(sheet, '休息說明')}`)).toBe('Emily 14:00 休\nAndy 16:30 休');
    const task = rowOf(sheet, '每日工作分配');
    expect([0, 1, 2].map((i) => val(sheet, `B${task + i}`))).toEqual(['Emily 訂甜甜圈／備品', 'Kelly 換錢', '盤點']);
    expect(sheet.merges).toContain(`A${task}:A${task + 2}`);
    const key = rowOf(sheet, '重點事項');
    expect(key).toBe(task + 3);
    expect(val(sheet, `B${key}`)).toBe('早班訂貨、確認備品\n早晚班下班前整理備品');
    expect(val(sheet, `B${key + 1}`)).toBe('早中晚班記得使用交接表格');
    expect(at(sheet, `B${key + 1}`)!.style.color).toBe(COLORS.red);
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
    expect(checkFormulas(sheet)).toBeGreaterThan(50);
  });

  it('手動填的人力成本目標寫成可以改的格子，目標排班時數等公式照著它算', () => {
    const base = sample();
    const manual = buildWeekSheet({ ...base, meta: { ...base.meta!, laborCostTarget: 46986 } });
    expect(val(manual, 'N3')).toBe(46986);
    expect(at(manual, 'N3')!.style).toMatchObject({ fill: COLORS.input, borderColor: COLORS.inputBorder, numFmt: '"$"#,##0' });
    expect(manual.merges).toContain('N3:P3');
    expect(formula(manual, 'F4')).toBe('IFERROR(N3/V3,"")');
    expect(Math.round(val(manual, 'F4') as number)).toBe(247);
    expect(Math.round(val(manual, 'AD4') as number)).toBe(748);
    expect(val(manual, 'V4')).toBeCloseTo(33.5 - 46986 / 190);
    checkFormulas(manual);
    // 沒有營業額也能算目標時數，生產力留白
    const noRevenue = buildWeekSheet({ ...base, meta: { ...base.meta!, revenueForecast: null, laborCostTarget: 19000 } });
    expect(val(noRevenue, 'F4')).toBe(100);
    expect(val(noRevenue, 'AD4')).toBe('');
    checkFormulas(noRevenue);
  });

  it('沒有預估營業額時，目標相關欄位留白', () => {
    const empty = buildWeekSheet({ ...sample(), meta: null, entries: [] });
    expect(val(empty, 'AD1')).toBeNull();
    for (const a of ['N3', 'F4', 'V4', 'AD4']) expect(val(empty, a), a).toBe('');
    expect(val(empty, 'N4')).toBe(0);
    expect(val(empty, 'A4')).toBeNull();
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
      'xl/worksheets/sheet1.xml',
      'xl/styles.xml',
    ]);
    const text = (name: string) => new TextDecoder().decode(files.get(name));
    expect(text('xl/workbook.xml')).toContain('<sheet name="12.14-12.20" sheetId="1" r:id="rId1"/>');
    const xml = text('xl/worksheets/sheet1.xml');
    expect(xml).toContain('<c r="C9" s="');
    expect(xml).toContain('t="inlineStr"><is><t xml:space="preserve">交班</t></is></c>');
    expect(xml).toContain('<f>IF(D9-B9&gt;4.5,D9-B9-0.5,D9-B9)</f><v>8</v>');
    expect(xml).toContain('<mergeCell ref="B5:E5"/>');
    expect(xml).toContain('orientation="landscape" fitToWidth="1" fitToHeight="1"');
    const styles = text('xl/styles.xml');
    expect(styles).toContain(`<fgColor rgb="FF${COLORS.handover}"/>`);
    expect(styles).toContain('formatCode="&quot;NT$&quot;#,##0"');
    // 每個 XML 都能解析
    for (const [name] of files) expect(text(name).startsWith('<?xml'), name).toBe(true);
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

// ---- 迷你公式計算：只支援班表用到的 SUM、COUNT、IF、IFERROR、MAX 和四則運算 ----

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
