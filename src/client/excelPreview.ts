// 在網頁上預覽匯出的 Excel：把工作表轉成 HTML 表格需要的資料（欄寬、列高、合併、格式、顯示文字）。
// 只看列印範圍，隱藏的欄和列不顯示；公式顯示檔案裡算好的結果。
import { FONT, type BorderStyle, type CellStyle, type CellValue, type Sheet } from './xlsx';

export interface PreviewCell {
  /** 例如 'C17' */
  key: string;
  text: string;
  rowSpan: number;
  colSpan: number;
  style: Record<string, string>;
}

export interface PreviewGrid {
  cols: { col: number; width: number }[];
  rows: { row: number; height: number; cells: PreviewCell[] }[];
  /** 表格總寬（px） */
  width: number;
}

/** Excel 欄寬（字元數）換成像素：基本字型的數字寬約 7px，另加 5px 邊距 */
export const colPx = (w: number) => Math.round(w * 7 + 5);
/** 點換成像素 */
const pt = (n: number) => Math.round((n * 4) / 3);

const DEFAULT_WIDTH = 8.43;
const DEFAULT_HEIGHT = 18.75;

function colNumber(s: string): number {
  return [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
}

function parseRange(range: string): { r1: number; c1: number; r2: number; c2: number } {
  const [a, b = a] = range.split(':');
  const ma = a.match(/^([A-Z]+)(\d+)$/)!;
  const mb = b.match(/^([A-Z]+)(\d+)$/)!;
  return { r1: Number(ma[2]), c1: colNumber(ma[1]), r2: Number(mb[2]), c2: colNumber(mb[1]) };
}

// ---- 數字格式：只做班表會用到的部分（小數位、千分位、%、文字、日期 m/d、分段 正;負;零;文字） ----

/** 用分號分段，引號裡的分號不算 */
function sections(fmt: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < fmt.length; i++) {
    const ch = fmt[i];
    if (ch === '"') quoted = !quoted;
    if (ch === '\\' && !quoted && i + 1 < fmt.length) {
      cur += ch + fmt[++i];
      continue;
    }
    if (ch === ';' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

type Token = { kind: 'lit'; text: string } | { kind: 'num'; pattern: string } | { kind: 'date'; code: string } | { kind: 'text' };

function tokenize(section: string): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < section.length; i++) {
    const ch = section[i];
    if (ch === '"') {
      const close = section.indexOf('"', i + 1);
      const end = close === -1 ? section.length : close;
      tokens.push({ kind: 'lit', text: section.slice(i + 1, end) });
      i = end;
    } else if (ch === '\\') {
      tokens.push({ kind: 'lit', text: section[++i] ?? '' });
    } else if (ch === '_') {
      i++;
      tokens.push({ kind: 'lit', text: ' ' });
    } else if (ch === '[') {
      // 顏色或條件，例如 [Red]：預覽不處理
      const close = section.indexOf(']', i);
      i = close === -1 ? section.length : close;
    } else if (ch === '@') {
      tokens.push({ kind: 'text' });
    } else if (/[0#?]/.test(ch) || (ch === '.' && /[0#?]/.test(section[i + 1] ?? ''))) {
      let j = i;
      while (j < section.length && /[0#?,.]/.test(section[j])) j++;
      tokens.push({ kind: 'num', pattern: section.slice(i, j) });
      i = j - 1;
    } else if (/[mdyMDY]/.test(ch)) {
      let j = i;
      while (j < section.length && section[j].toLowerCase() === ch.toLowerCase()) j++;
      tokens.push({ kind: 'date', code: section.slice(i, j).toLowerCase() });
      i = j - 1;
    } else {
      tokens.push({ kind: 'lit', text: ch });
    }
  }
  return tokens;
}

function formatDigits(n: number, pattern: string): string {
  const [intPat, decPat = ''] = pattern.split('.');
  const decimals = decPat.replace(/[^0#?]/g, '').length;
  const minInt = intPat.replace(/[^0]/g, '').length;
  const grouping = intPat.includes(',');
  const fixed = (Math.abs(n) + 1e-9).toFixed(decimals);
  let [int, dec = ''] = fixed.split('.');
  if (int === '0' && minInt === 0) int = '';
  int = int.padStart(minInt, '0');
  if (grouping) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimals ? `${int}.${dec}` : int;
}

/** Excel「通用」格式：最多 10 位有效數字 */
function general(n: number): string {
  return String(Number(n.toPrecision(10)));
}

function excelDateParts(serial: number) {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

/** 依 Excel 數字格式把數字變成文字，例如 (45600, '"$"#,##0') → '$45,600' */
export function formatNumber(n: number, fmt?: string): string {
  if (!Number.isFinite(n)) return '';
  if (!fmt || fmt === 'General') return general(n);
  const secs = sections(fmt);
  let sec = secs[0];
  let value = n;
  let sign = '';
  if (n < 0) {
    if (secs.length >= 2) {
      sec = secs[1];
      value = -n;
    } else sign = '-';
  } else if (n === 0 && secs.length >= 3) sec = secs[2];
  const tokens = tokenize(sec);
  const hasDate = tokens.some((t) => t.kind === 'date');
  if (hasDate) {
    const p = excelDateParts(value);
    return tokens
      .map((t) => {
        if (t.kind === 'lit') return t.text;
        if (t.kind !== 'date') return '';
        if (t.code.startsWith('y')) return t.code.length <= 2 ? String(p.y).slice(-2) : String(p.y);
        const v = t.code.startsWith('m') ? p.m : p.d;
        return t.code.length >= 2 ? String(v).padStart(2, '0') : String(v);
      })
      .join('');
  }
  if (tokens.some((t) => t.kind === 'lit' && t.text === '%')) value *= 100;
  let placed = false;
  const body = tokens
    .map((t) => {
      if (t.kind === 'lit') return t.text;
      if (t.kind === 'num' && !placed) {
        placed = true;
        return formatDigits(value, t.pattern);
      }
      return '';
    })
    .join('');
  return sign + body;
}

/** 格子裡實際看到的文字 */
export function displayText(value: CellValue, numFmt?: string): string {
  const v = value !== null && typeof value === 'object' ? value.v : value;
  if (v === null || v === '') return '';
  if (typeof v === 'number') return formatNumber(v, numFmt);
  // 文字：第四段（文字格式）有 @ 才套用
  const secs = numFmt ? sections(numFmt) : [];
  if (secs.length >= 4 && secs[3].includes('@')) {
    return tokenize(secs[3])
      .map((t) => (t.kind === 'text' ? v : t.kind === 'lit' ? t.text : ''))
      .join('');
  }
  return v;
}

// ---- 格子樣式 ----

const BORDER: Record<BorderStyle, string> = {
  thin: '1px solid',
  medium: '2px solid',
  double: '3px double',
  hair: '1px dotted',
};

function border(style: BorderStyle | undefined, color: string | undefined): string | undefined {
  return style ? `${BORDER[style]} #${color ?? '000000'}` : undefined;
}

function cssOf(
  s: CellStyle,
  edges: { left?: CellStyle; right?: CellStyle; top?: CellStyle; bottom?: CellStyle },
  fontSize: number,
  isNumber: boolean,
): Record<string, string> {
  const css: Record<string, string> = {
    fontSize: `${pt(s.size ?? fontSize)}px`,
    textAlign: s.h ?? (isNumber ? 'right' : 'left'),
    verticalAlign: s.v === 'top' ? 'top' : s.v === 'bottom' ? 'bottom' : 'middle',
    whiteSpace: s.wrap ? 'pre-wrap' : 'pre',
  };
  if (s.bold) css.fontWeight = '700';
  if (s.color) css.color = `#${s.color}`;
  if (s.fill) css.background = `#${s.fill}`;
  const sides = { left: edges.left ?? s, right: edges.right ?? s, top: edges.top ?? s, bottom: edges.bottom ?? s };
  for (const side of ['left', 'right', 'top', 'bottom'] as const) {
    const b = border(sides[side][side], sides[side].borderColor);
    if (b) css[`border${side[0].toUpperCase()}${side.slice(1)}`] = b;
  }
  return css;
}

/** 把工作表轉成預覽用的表格：只取列印範圍，略過隱藏的欄列 */
export function previewGrid(sheet: Sheet): PreviewGrid {
  const area = sheet.printArea ? parseRange(sheet.printArea) : { r1: 1, c1: 1, r2: sheet.maxRow, c2: sheet.maxCol };
  const cols: number[] = [];
  for (let c = area.c1; c <= area.c2; c++) if (!sheet.hiddenCols.has(c)) cols.push(c);
  const rows: number[] = [];
  for (let r = area.r1; r <= area.r2; r++) if (!sheet.hiddenRows.has(r)) rows.push(r);
  const visibleCol = new Set(cols);
  const visibleRow = new Set(rows);

  /**
   * 合併範圍畫在第一個看得到的格子（左上角在隱藏欄時，Excel 一樣會顯示內容），
   * 範圍裡其他格子被蓋掉
   */
  const mergeAt = new Map<string, { r1: number; c1: number; r2: number; c2: number }>();
  const covered = new Set<string>();
  for (const m of sheet.merges) {
    const g = parseRange(m);
    const ar = rows.find((r) => r >= g.r1 && r <= g.r2);
    const ac = cols.find((c) => c >= g.c1 && c <= g.c2);
    for (let r = g.r1; r <= g.r2; r++) for (let c = g.c1; c <= g.c2; c++) covered.add(`${r},${c}`);
    if (ar === undefined || ac === undefined) continue;
    mergeAt.set(`${ar},${ac}`, g);
    covered.delete(`${ar},${ac}`);
  }

  const colName = (c: number) => {
    let s = '';
    for (let n = c; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
  };
  const styleAt = (r: number, c: number) => sheet.get(r, c)?.style;

  const out: PreviewGrid['rows'] = rows.map((r) => {
    const cells: PreviewCell[] = [];
    for (const c of cols) {
      if (covered.has(`${r},${c}`)) continue;
      const m = mergeAt.get(`${r},${c}`);
      // 合併的內容和格式在範圍的左上角
      const cell = m ? sheet.get(m.r1, m.c1) : sheet.get(r, c);
      let rowSpan = 1;
      let colSpan = 1;
      const edges: Parameters<typeof cssOf>[1] = {};
      if (m) {
        rowSpan = rows.filter((x) => x >= m.r1 && x <= m.r2 && visibleRow.has(x)).length;
        colSpan = cols.filter((x) => x >= m.c1 && x <= m.c2 && visibleCol.has(x)).length;
        // 合併範圍的外框分別在右上、左下的格子上
        edges.right = styleAt(m.r1, m.c2);
        edges.bottom = styleAt(m.r2, m.c1);
      }
      const v = cell?.value ?? null;
      const raw = v !== null && typeof v === 'object' ? v.v : v;
      cells.push({
        key: `${colName(c)}${r}`,
        text: cell ? displayText(cell.value, cell.style.numFmt) : '',
        rowSpan,
        colSpan,
        style: cell ? cssOf(cell.style, edges, sheet.fontSize, typeof raw === 'number') : {},
      });
    }
    return { row: r, height: pt(sheet.rowHeights.get(r) ?? DEFAULT_HEIGHT), cells };
  });

  const colWidths = cols.map((c) => ({ col: c, width: colPx(sheet.colWidths.get(c) ?? DEFAULT_WIDTH) }));
  return { cols: colWidths, rows: out, width: colWidths.reduce((s, c) => s + c.width, 0) };
}

export const PREVIEW_FONT = `"${FONT}", "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif`;
