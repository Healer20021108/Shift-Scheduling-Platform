// 極簡 Excel（.xlsx）產生器：只做匯出班表需要的部分（多張工作表、格式、合併儲存格、公式、隱藏欄列、列印範圍）。
// .xlsx 是 zip 壓縮檔，裡面放幾個 XML；這裡用不壓縮的 zip，Excel、Numbers、Google 試算表都能開。

export type Align = 'left' | 'center' | 'right';
export type BorderStyle = 'thin' | 'medium' | 'double' | 'hair';

export interface CellStyle {
  bold?: boolean;
  /** 文字顏色，例如 'FF0000' */
  color?: string;
  size?: number;
  /** 底色，例如 'FFFF00' */
  fill?: string;
  /** 框線：每一邊可以不同 */
  left?: BorderStyle;
  right?: BorderStyle;
  top?: BorderStyle;
  bottom?: BorderStyle;
  borderColor?: string;
  h?: Align;
  v?: 'top' | 'center' | 'bottom';
  wrap?: boolean;
  /** Excel 數字格式，例如 '0.0'、'"NT$"#,##0' */
  numFmt?: string;
}

/** 公式（不含等號）和先算好的結果，沒有重新計算的程式也看得到數字 */
export interface Formula {
  f: string;
  v: number | string;
}

export type CellValue = string | number | Formula | null;

interface Cell {
  value: CellValue;
  style: CellStyle;
}

export const FONT = '微軟正黑體';

/** 第 1 欄 = A */
export function colName(col: number): string {
  let s = '';
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function ref(row: number, col: number): string {
  return `${colName(col)}${row}`;
}

export class Sheet {
  readonly cells = new Map<number, Map<number, Cell>>();
  readonly merges: string[] = [];
  readonly colWidths = new Map<number, number>();
  readonly rowHeights = new Map<number, number>();
  readonly hiddenCols = new Set<number>();
  readonly hiddenRows = new Set<number>();
  /** 沒有指定字級的格子用這個大小 */
  fontSize = 11;
  /**
   * 活頁簿的基本字型大小。Excel 的欄寬是用基本字型的字寬當單位，
   * 所以它要和原本的檔案一樣，欄寬才會一樣寬（格子裡的字用 fontSize）。
   */
  baseFontSize = 11;
  /** 開檔時的顯示比例（%） */
  zoom = 100;
  /** 列印範圍，例如 'A2:AL50'；沒設定就印整張 */
  printArea: string | null = null;

  constructor(public name: string) {}

  set(row: number, col: number, value: CellValue, style: CellStyle = {}) {
    let r = this.cells.get(row);
    if (!r) this.cells.set(row, (r = new Map()));
    r.set(col, { value, style: { ...style } });
  }

  get(row: number, col: number): Cell | undefined {
    return this.cells.get(row)?.get(col);
  }

  /**
   * 合併儲存格：值放在左上角，格式套用到每一格（Excel 的框線和底色是一格一格畫的），
   * 外框只畫在範圍的外緣。
   */
  merge(row: number, col: number, toRow: number, toCol: number, value: CellValue, style: CellStyle = {}) {
    for (let r = row; r <= toRow; r++) {
      for (let c = col; c <= toCol; c++) {
        this.set(r, c, r === row && c === col ? value : null, {
          ...style,
          left: c === col ? style.left : undefined,
          right: c === toCol ? style.right : undefined,
          top: r === row ? style.top : undefined,
          bottom: r === toRow ? style.bottom : undefined,
        });
      }
    }
    if (row !== toRow || col !== toCol) this.merges.push(`${ref(row, col)}:${ref(toRow, toCol)}`);
  }

  width(col: number, w: number) {
    this.colWidths.set(col, w);
  }

  height(row: number, h: number) {
    this.rowHeights.set(row, h);
  }

  hideCol(col: number) {
    this.hiddenCols.add(col);
  }

  hideRow(row: number) {
    this.hiddenRows.add(row);
  }

  get maxRow(): number {
    return Math.max(1, ...this.cells.keys(), ...this.rowHeights.keys(), ...this.hiddenRows);
  }

  get maxCol(): number {
    let max = 1;
    for (const r of this.cells.values()) for (const c of r.keys()) max = Math.max(max, c);
    return max;
  }
}

export function escapeXml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string)
    // XML 不允許的控制字元（換行與 tab 除外）
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
}

function num(n: number): string {
  // 去掉浮點數的雜訊，例如 0.1 + 0.2
  return String(Number(n.toFixed(10)));
}

const argb = (rgb: string) => `FF${rgb.replace(/^#/, '').toUpperCase()}`;

/** 把格式整理成 styles.xml 需要的字型、底色、框線、數字格式，重複的只寫一次 */
class StyleTable {
  fonts: string[];
  fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  numFmts: string[] = [];
  xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  private index = new Map<string, number>();

  constructor(
    baseFontSize = 11,
    private fontSize = 11,
  ) {
    this.fonts = [`<font><sz val="${baseFontSize}"/><color rgb="FF000000"/><name val="${FONT}"/><family val="2"/><charset val="136"/></font>`];
  }

  private add(list: string[], xml: string): number {
    const i = list.indexOf(xml);
    if (i !== -1) return i;
    list.push(xml);
    return list.length - 1;
  }

  id(s: CellStyle): number {
    const key = JSON.stringify(s, Object.keys(s).sort());
    const hit = this.index.get(key);
    if (hit !== undefined) return hit;

    const font = this.add(
      this.fonts,
      `<font>${s.bold ? '<b/>' : ''}<sz val="${s.size ?? this.fontSize}"/><color rgb="${argb(s.color ?? '000000')}"/><name val="${FONT}"/><family val="2"/><charset val="136"/></font>`,
    );
    const fill = s.fill
      ? this.add(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${argb(s.fill)}"/><bgColor indexed="64"/></patternFill></fill>`)
      : 0;
    const side = (name: string, style?: BorderStyle) =>
      style ? `<${name} style="${style}"><color rgb="${argb(s.borderColor ?? '000000')}"/></${name}>` : `<${name}/>`;
    const border = this.add(
      this.borders,
      `<border>${side('left', s.left)}${side('right', s.right)}${side('top', s.top)}${side('bottom', s.bottom)}<diagonal/></border>`,
    );
    let numFmt = 0;
    if (s.numFmt) {
      const i = this.add(this.numFmts, s.numFmt);
      numFmt = 164 + i;
    }
    const align =
      s.h || s.v || s.wrap
        ? `<alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="${s.v ?? 'center'}"${s.wrap ? ' wrapText="1"' : ''}/>`
        : '<alignment vertical="center"/>';
    const xf =
      `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0"` +
      ` applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`;
    const id = this.add(this.xfs, xf);
    this.index.set(key, id);
    return id;
  }

  xml(): string {
    const numFmts = this.numFmts.length
      ? `<numFmts count="${this.numFmts.length}">${this.numFmts
          .map((code, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(code)}"/>`)
          .join('')}</numFmts>`
      : '';
    return (
      XML_HEAD +
      `<styleSheet xmlns="${NS_MAIN}">${numFmts}` +
      `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function cellXml(r: string, cell: Cell, styleId: number): string {
  const s = styleId ? ` s="${styleId}"` : '';
  const v = cell.value;
  if (v === null || v === '') return `<c r="${r}"${s}/>`;
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${r}"${s}><v>${num(v)}</v></c>` : `<c r="${r}"${s}/>`;
  if (typeof v === 'string') return `<c r="${r}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v)}</t></is></c>`;
  const f = `<f>${escapeXml(v.f)}</f>`;
  return typeof v.v === 'number'
    ? `<c r="${r}"${s}>${f}<v>${num(v.v)}</v></c>`
    : `<c r="${r}"${s} t="str">${f}<v>${escapeXml(v.v)}</v></c>`;
}

export interface PageSetup {
  landscape?: boolean;
  /** 縮放到一頁寬、一頁高 */
  fitToPage?: boolean;
  /** 邊界（英吋） */
  margins?: { left: number; right: number; top: number; bottom: number; header: number; footer: number };
}

const DEFAULT_MARGINS = { left: 0.25, right: 0.25, top: 0.3, bottom: 0.3, header: 0.1, footer: 0.1 };

function sheetXml(sheet: Sheet, styles: StyleTable, page: PageSetup): string {
  const rows: string[] = [];
  const maxRow = sheet.maxRow;
  for (let r = 1; r <= maxRow; r++) {
    const cells = sheet.cells.get(r);
    const ht = sheet.rowHeights.get(r);
    const hidden = sheet.hiddenRows.has(r);
    if (!cells && ht === undefined && !hidden) continue;
    const body = cells
      ? [...cells.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([c, cell]) => cellXml(ref(r, c), cell, styles.id(cell.style)))
          .join('')
      : '';
    rows.push(`<row r="${r}"${ht !== undefined ? ` ht="${ht}" customHeight="1"` : ''}${hidden ? ' hidden="1"' : ''}>${body}</row>`);
  }
  const cols = [...new Set([...sheet.colWidths.keys(), ...sheet.hiddenCols])]
    .sort((a, b) => a - b)
    .map((c) => `<col min="${c}" max="${c}" width="${sheet.colWidths.get(c) ?? 8.43}" customWidth="1"${sheet.hiddenCols.has(c) ? ' hidden="1"' : ''}/>`)
    .join('');
  const m = page.margins ?? DEFAULT_MARGINS;
  const zoom = sheet.zoom !== 100 ? ` zoomScale="${sheet.zoom}" zoomScaleNormal="${sheet.zoom}"` : '';
  const merges = sheet.merges.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>`
    : '';
  return (
    XML_HEAD +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
    (page.fitToPage ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : '') +
    `<dimension ref="A1:${ref(maxRow, sheet.maxCol)}"/>` +
    `<sheetViews><sheetView showGridLines="0"${zoom} workbookViewId="0"/></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="16.5"/>' +
    (cols ? `<cols>${cols}</cols>` : '') +
    `<sheetData>${rows.join('')}</sheetData>` +
    merges +
    '<printOptions horizontalCentered="1"/>' +
    `<pageMargins left="${m.left}" right="${m.right}" top="${m.top}" bottom="${m.bottom}" header="${m.header}" footer="${m.footer}"/>` +
    `<pageSetup paperSize="9" orientation="${page.landscape ? 'landscape' : 'portrait'}"${page.fitToPage ? ' fitToWidth="1" fitToHeight="1"' : ''}/>` +
    '</worksheet>'
  );
}

/** 工作表名稱：最多 31 字，不能有 []:*?/\ */
export function safeSheetName(name: string): string {
  return name.replace(/[[\]:*?/\\]/g, '-').slice(0, 31) || 'Sheet1';
}

/** 'A2:AL50' → $A$2:$AL$50 */
function absolute(range: string): string {
  return range.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
}

/** 產生 .xlsx 檔案內容 */
export function workbookBytes(input: Sheet | Sheet[], page: PageSetup = {}, date = new Date()): Uint8Array<ArrayBuffer> {
  const sheets = Array.isArray(input) ? input : [input];
  const styles = new StyleTable(sheets[0].baseFontSize, sheets[0].fontSize);
  const parts = sheets.map((sheet, i) => ({
    id: i + 1,
    name: safeSheetName(sheet.name),
    path: `worksheets/sheet${i + 1}.xml`,
    area: sheet.printArea,
    body: sheetXml(sheet, styles, page),
  }));
  const areas = parts.map(({ name, area }, i) => area
    ? `<definedName name="_xlnm.Print_Area" localSheetId="${i}">${escapeXml(`'${name.replace(/'/g, "''")}'!${absolute(area)}`)}</definedName>`
    : '').join('');
  const enc = new TextEncoder();
  const files: [string, string][] = [
    [
      '[Content_Types].xml',
      XML_HEAD +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        parts.map(({ path }) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>',
    ],
    [
      '_rels/.rels',
      XML_HEAD +
        `<Relationships xmlns="${NS_PKG_REL}">` +
        `<Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/>` +
        '</Relationships>',
    ],
    [
      'xl/workbook.xml',
      XML_HEAD +
        `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">` +
        '<bookViews><workbookView/></bookViews>' +
        '<sheets>' + parts.map(({ name, id }) => `<sheet name="${escapeXml(name)}" sheetId="${id}" r:id="rId${id}"/>`).join('') + '</sheets>' +
        (areas ? `<definedNames>${areas}</definedNames>` : '') +
        // 開檔時重新計算公式，Excel 會以自己的計算結果為準
        '<calcPr calcId="191029" fullCalcOnLoad="1"/>' +
        '</workbook>',
    ],
    [
      'xl/_rels/workbook.xml.rels',
      XML_HEAD +
        `<Relationships xmlns="${NS_PKG_REL}">` +
        parts.map(({ path, id }) => `<Relationship Id="rId${id}" Type="${NS_REL}/worksheet" Target="${path}"/>`).join('') +
        `<Relationship Id="rId${parts.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/>` +
        '</Relationships>',
    ],
    ...parts.map(({ path, body }): [string, string] => [`xl/${path}`, body]),
    ['xl/styles.xml', styles.xml()],
  ];
  return zipStore(
    files.map(([name, text]) => ({ name, data: enc.encode(text) })),
    date,
  );
}

// ---- zip（不壓縮） ----

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zipStore(files: { name: string; data: Uint8Array }[], date = new Date()): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // 檔名為 UTF-8
    lv.setUint16(8, 0, true); // 不壓縮
    lv.setUint16(10, time, true);
    lv.setUint16(12, day, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, day, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, f.data);
    centrals.push(central);
    offset += local.length + f.data.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + end.length);
  let p = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}
