// 週班表匯出成 Excel：版面照店裡原本的 WEEKLY 工作表，欄位位置、隱藏欄列和公式都和原檔一樣。
// A 欄留給店裡手寫，B 欄是標題；每天五欄（上班、標記、下班、班長〔隱藏〕、工時），週一 C～G、週日 AG～AK，AL 是合計。
// 工時、合計和人力指標都是公式，在 Excel 裡改時間會自動重算。
import { entryHours, isWorking, shortName } from '../shared/calc';
import { WEEKDAY_EN, WEEKDAY_ZH, weekDates } from '../shared/dates';
import { formatTime } from '../shared/time';
import type { Availability, BusinessHours, DayNote, Employee, Entry, SpecialDay, StoreSettings, WeekMeta } from '../shared/types';
import { buildDaySheet } from './dayExcel';
import { Sheet, colName, ref, workbookBytes, type CellStyle, type CellValue } from './xlsx';

export interface WeekExcelInput {
  storeName: string;
  settings: StoreSettings;
  weekStart: string;
  /** 要列出的員工（照週班表的順序） */
  employees: Employee[];
  /** 這週的班（其他日期會略過） */
  entries: Entry[];
  availability?: Availability[];
  dayNotes: DayNote[];
  specialDays: SpecialDay[];
  meta: WeekMeta | null;
  /** 正職當月的工時與休假天數，例如 12 月 176 小時、休 9 天 */
  ft: { month: string; hours: number; offDays: number };
  /** 每天的早班／晚班值班人員（週一～日） */
  duties: { early: string; late: string }[];
}

/** 與店裡 Excel 相同的顏色 */
export const COLORS = {
  name: 'FFFF99',
  /** 營業時間標題、到外店支援、重點事項 */
  orange: 'FFC000',
  /** 外店來支援的人 */
  guest: 'FFCC00',
  handover: 'A9D08E',
  cash: 'FFFF00',
  /** 新進教育訓練（多出人力） */
  training: 'DEEBF7',
  supportRow: 'FBE4D5',
  yellow: 'FFFF00',
  duty: 'F4B183',
  breakRow: 'B4C6E7',
  taskRow: 'A9D08E',
  remarks: 'FFE699',
  ftBox: 'FF99FF',
  /** 班表修正 */
  fix: 'FF99FF',
  input: 'FFFF99',
  inputBorder: 'FF0000',
  revenue: 'D7E4BD',
  changeLog: 'FFCCFF',
  red: 'FF0000',
  black: '000000',
  white: 'FFFFFF',
} as const;

const T = 'thin' as const;
const NUM = 1;
const LABEL = 2;
const start = (d: number) => 3 + d * 5;
const mid = (d: number) => 4 + d * 5;
const end = (d: number) => 5 + d * 5;
/** 班長（下班 − 上班），原檔把這欄藏起來 */
const spanCol = (d: number) => 6 + d * 5;
const hoursCol = (d: number) => 7 + d * 5;
const TOTAL = 38; // AL
/** 右邊列印範圍外的「班表異動」表：AQ 姓名、AR 原時段、AS 更改後夥伴、AT 更改後、AU～AX 原因 */
const LOG = 43;
const LOG_REASON = 47;
const LOG_END = 50;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** 支援人員至少留三列，跟原本的表一樣可以手寫補上 */
const MIN_SUPPORT_ROWS = 3;
const FONT_SIZE = 14;

/** 上面幾列的位置和原檔相同，第 8～13 列是隱藏的營業額、來客數、生產力 */
const ROW = { title: 2, hours: 3, ft: 4, pct: 5, target: 6, day: 7, sales: 8, tc: 9, ac: 10, prodTc: 11, prodSales: 12, labor: 13, date: 14, bh: 15, name: 16, first: 17 };

const box: CellStyle = { left: T, right: T, top: T, bottom: T, h: 'center' };
const HOURS_FMT = '0.0';
/** 0 不顯示：空白的支援列合計留白 */
const HOURS_OR_BLANK = '0.0;-0.0;;@';
const MONEY_FMT = '"NT$"#,##0';

/** 'Andy（南港店）' → 南港店支援 / Andy */
export function guestLabel(guestName: string): { label: string; name: string } {
  const m = guestName.match(/^(.*?)\s*[（(]\s*([^）)]+?)\s*[）)]\s*$/);
  return m && m[1] ? { label: `${m[2]}支援`, name: m[1] } : { label: '支援', name: guestName };
}

/** 一～四 11:00~21:30　五～日 11:00~22:00 */
export function businessHoursText(hours: BusinessHours[]): string {
  const text = (h: BusinessHours) => (h.closed || h.close <= h.open ? '公休' : `${formatTime(h.open, 'clock')}~${formatTime(h.close, 'clock')}`);
  const groups: { from: number; to: number; text: string }[] = [];
  hours.forEach((h, d) => {
    const t = text(h);
    const last = groups[groups.length - 1];
    if (last && last.text === t) last.to = d;
    else groups.push({ from: d, to: d, text: t });
  });
  if (groups.length === 1) return groups[0].text;
  return groups
    .map((g) => `${g.from === g.to ? WEEKDAY_ZH[g.from] : `${WEEKDAY_ZH[g.from]}～${WEEKDAY_ZH[g.to]}`} ${g.text}`)
    .join('　');
}

/** Excel 的日期序號，例如 2026-12-14 → 46370 */
export function excelDate(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

/**
 * 備註分兩行，和原檔一樣第一行紅色大字：有換行就照換行分，
 * 只有一行時把第一句（到第一個「。」或「！」）放第一行。
 */
export function remarkLines(remarks: string): string[] {
  const lines = remarks
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  if (lines.length !== 1) return lines;
  const m = lines[0].match(/^(.+?[。！!])\s*(\S.*)$/);
  return m ? [m[1], m[2]] : lines;
}

const lines = (s: string | undefined, seps: RegExp) =>
  (s ?? '')
    .split(seps)
    .map((t) => t.trim())
    .filter(Boolean);

/** 標記的底色：交班綠色、清帳黃色 */
function tagFill(tag: string): string | undefined {
  if (tag.includes('清帳')) return COLORS.cash;
  if (tag.includes('交班')) return COLORS.handover;
  return undefined;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** 文字大概會折成幾行（中文字算兩個寬度） */
function wrapLines(text: string, width: number): number {
  return text.split('\n').reduce((n, line) => {
    const w = [...line].reduce((s, ch) => s + (ch.charCodeAt(0) > 0xff ? 2 : 1), 0);
    return n + Math.max(1, Math.ceil(w / width));
  }, 0);
}

export function buildWeekSheet(input: WeekExcelInput): Sheet {
  return weekLayout(input).sheet;
}

function weekLayout(input: WeekExcelInput) {
  const s = input.settings;
  const dates = weekDates(input.weekStart);
  const inWeek = new Set(dates);
  const entries = input.entries.filter((e) => inWeek.has(e.date));
  const sheet = new Sheet('WEEKLY');
  sheet.fontSize = FONT_SIZE;
  // 原檔的基本字型是 10 號，欄寬以它為單位
  sheet.baseFontSize = 10;
  sheet.zoom = 60;

  sheet.width(NUM, 4.25);
  sheet.width(LABEL, 31.75);
  for (const d of DAYS) {
    sheet.width(start(d), 7.25);
    sheet.width(mid(d), 12.25);
    sheet.width(end(d), 7.25);
    sheet.width(spanCol(d), 5.5);
    sheet.hideCol(spanCol(d));
    sheet.width(hoursCol(d), 6.75);
  }
  sheet.width(TOTAL, 23.75);
  for (let c = TOTAL + 1; c < LOG; c++) sheet.width(c, 8.5);
  [14.12, 12, 14, 14.12].forEach((w, i) => sheet.width(LOG + i, w));
  for (let c = LOG_REASON; c <= LOG_END; c++) sheet.width(c, 8.5);
  sheet.height(1, 19.5);

  /** 一天佔的五格合併成一格 */
  const dayCell = (r: number, d: number, value: CellValue, style: CellStyle, toRow = r) => sheet.merge(r, start(d), toRow, hoursCol(d), value, style);
  /** 表格外框：B 欄左邊、AL 欄右邊是雙線 */
  const labelCell = (r: number, value: CellValue, style: CellStyle = {}) => sheet.set(r, LABEL, value, { ...box, left: 'double', ...style });
  const totalCell = (r: number, value: CellValue, style: CellStyle = {}) => sheet.set(r, TOTAL, value, { ...box, right: 'double', ...style });

  // ---- 表頭：星期、隱藏的營業額列、日期、營業時間 ----
  const dayRow = (r: number, label: string, cell: (d: number) => CellValue, style: CellStyle = {}, total: CellValue = null) => {
    labelCell(r, label, { bold: true, ...style });
    for (const d of DAYS) dayCell(r, d, cell(d), { ...box, ...style });
    totalCell(r, total, style);
    sheet.height(r, 21);
  };
  dayRow(ROW.day, 'Day', (d) => WEEKDAY_EN[d], { top: 'double', bottom: 'double', bold: true });

  const specialOf = new Map(input.specialDays.map((sp) => [sp.date, sp]));
  dayRow(ROW.date, 'DATE', (d) => excelDate(dates[d]), { top: 'double', bottom: 'double' });
  for (const d of DAYS) {
    // 日期是真的日期（格式 m/d），節日名稱寫在格式裡
    const name = specialOf.get(dates[d])?.name.replace(/["\\]/g, '').trim();
    sheet.get(ROW.date, start(d))!.style.numFmt = name ? `m/d" ${name}"` : 'm/d';
  }
  sheet.height(ROW.date, 26.25);

  const bh = ROW.bh;
  labelCell(bh, '營業時間', { fill: COLORS.orange });
  for (const d of DAYS) {
    const h = s.businessHours[d];
    const open = h && !h.closed && h.close > h.open;
    const span = open ? h.close - h.open : 0;
    sheet.set(bh, start(d), open ? h.open : null, { left: T, top: T, bottom: T, h: 'center' });
    sheet.set(bh, mid(d), open ? '~' : '公休', { top: T, bottom: T, h: 'center' });
    sheet.set(bh, end(d), open ? h.close : null, { right: T, top: T, bottom: T, h: 'center' });
    const sp = ref(bh, spanCol(d));
    sheet.set(bh, spanCol(d), { f: `${ref(bh, end(d))}-${ref(bh, start(d))}`, v: span }, { ...box, color: COLORS.white, numFmt: HOURS_FMT });
    // 原檔營業時間這列的公式：滿 11.5 小時扣 1 小時、滿 5.5 小時扣半小時
    const bhHours = span === 0 ? '' : span >= 11.5 ? span - 1 : span >= 5.5 ? span - 0.5 : span;
    sheet.set(bh, hoursCol(d), { f: `IF(${sp}=0,"",IF(${sp}>=11.5,${sp}-1,IF(${sp}>=5.5,${sp}-0.5,${sp})))`, v: bhHours }, { ...box, numFmt: HOURS_FMT });
  }
  totalCell(bh, null);
  sheet.height(bh, 25.15);
  dayRow(ROW.name, 'NAME', (d) => WEEKDAY_EN[d], { top: 'double', bold: true }, 'Total');
  sheet.get(ROW.name, TOTAL)!.style.bold = false;
  sheet.height(ROW.name, 25.9);

  // ---- 每個人一列 ----
  const firstPerson = ROW.first;
  let row = firstPerson;
  /** 每天有上班的格子：哪一列、工時、是不是教育訓練或外店支援 */
  const hoursByDay: { row: number; hours: number; training: boolean; guest: boolean }[][] = DAYS.map(() => []);

  const unavailable = new Set(input.availability?.filter((a) => a.kind === 'none').map((a) => `${a.employeeId}|${a.date}`));
  const scheduled = new Set(entries.filter(isWorking).map((e) => e.date));

  // 值班欄位可手填中文或英文名。同名時不猜測，避免把標記加到另一位員工。
  const dutyId = (name: string) => {
    const matches = input.employees.filter((emp) => name.trim() &&
      [emp.nameZh.trim(), emp.nameEn.trim()].includes(name.trim()));
    return matches.length === 1 ? matches[0].id : undefined;
  };
  const duties = input.duties.map(({ early, late }, d) => {
    const tagged = entries.filter((e) => e.date === dates[d] && e.employeeId !== null && isWorking(e) &&
      !e.training && !e.location.trim() && e.tag);
    return {
      early: tagged.some((e) => e.tag.includes('交班') && !e.tag.includes('清帳')) ? undefined : dutyId(early),
      late: tagged.some((e) => e.tag.includes('清帳')) ? undefined : dutyId(late),
    };
  });
  const personRow = (label: string, entryOf: (date: string) => Entry | undefined, guestName: string | null, emp?: Employee) => {
    labelCell(row, label, { fill: COLORS.name });
    const refs: string[] = [];
    let total = 0;
    for (const d of DAYS) {
      const e = entryOf(dates[d]);
      const cells: [CellValue, CellValue, CellValue, CellValue, CellValue] = [null, null, null, null, null];
      let fill: string | undefined;
      let midFill: string | undefined;
      let midColor: string | undefined;
      let midBold = false;
      if (e && isWorking(e)) {
        const h = entryHours(e, s);
        const sp = ref(row, spanCol(d));
        const f =
          e.breakHours === null
            ? s.breakLength > 0
              ? `IF(${sp}>${s.breakThreshold},${sp}-${s.breakLength},${sp})`
              : sp
            : e.breakHours > 0
              ? `MAX(0,${sp}-${e.breakHours})`
              : sp;
        cells[0] = e.start;
        cells[2] = e.end;
        cells[3] = { f: `${ref(row, end(d))}-${ref(row, start(d))}`, v: (e.end as number) - (e.start as number) };
        cells[4] = { f, v: h };
        if (guestName !== null) {
          cells[1] = guestName || null;
          fill = COLORS.guest;
          midBold = true;
        } else if (e.location.trim()) {
          cells[1] = [e.location.trim(), e.tag].filter(Boolean).join(' ');
          fill = COLORS.orange;
          midBold = true;
        } else if (e.training) {
          cells[1] = e.tag || '訓練';
          fill = COLORS.training;
        } else {
          const duty = duties[d];
          const inferred = duty?.late === e.employeeId ? '交班/清帳' : duty?.early === e.employeeId ? '交班' : '';
          const tag = e.tag.trim() || inferred;
          cells[1] = tag || null;
          midFill = tagFill(tag);
          midBold = !!midFill;
        }
        hoursByDay[d].push({ row, hours: h, training: e.training, guest: guestName !== null });
        total += h;
      } else if (e?.type === 'leave') {
        cells[1] = ['請假', e.note.trim()].filter(Boolean).join(' ');
      } else if (emp) {
        const eligible = emp.active && (!emp.hireDate || emp.hireDate <= dates[d]);
        const requested = e ? e.type === 'off_request' : unavailable.has(`${emp.id}|${dates[d]}`);
        // 未開始排班的日期不推定為全員排休。
        if (e || (eligible && (requested || scheduled.has(dates[d])))) {
          cells[1] = 'OFF';
          midBold = true;
          midColor = requested ? COLORS.red : COLORS.black;
        }
      }
      sheet.set(row, start(d), cells[0], { left: T, top: T, bottom: T, h: 'center', fill });
      // 組合標記須留在上下班時間之間，避免縮放列印時文字蓋到兩側數字。
      const combined = midFill && typeof cells[1] === 'string' && cells[1].length >= 5;
      sheet.set(row, mid(d), cells[1], {
        top: T, bottom: T, h: 'center', v: 'center', fill: midFill ?? fill,
        color: midColor, bold: midBold, size: combined ? 12 : undefined,
      });
      sheet.set(row, end(d), cells[2], { right: T, top: T, bottom: T, h: 'center', fill });
      sheet.set(row, spanCol(d), cells[3], { ...box, color: COLORS.white, numFmt: HOURS_FMT });
      sheet.set(row, hoursCol(d), cells[4], { ...box, numFmt: HOURS_FMT });
      refs.push(ref(row, hoursCol(d)));
    }
    totalCell(row, { f: `SUM(${refs.join(',')})`, v: total }, { numFmt: guestName === null ? HOURS_FMT : HOURS_OR_BLANK });
    sheet.height(row, 25.9);
    row++;
  };

  const byEmp = new Map<string, Entry>();
  const byGuest = new Map<string, Entry>();
  for (const e of entries) {
    if (e.employeeId !== null) byEmp.set(`${e.employeeId}|${e.date}`, e);
    else byGuest.set(`${e.guestName ?? ''}|${e.date}`, e);
  }
  for (const emp of input.employees) {
    const name = shortName(emp);
    personRow(emp.employmentType === 'FT' ? `${name} - ( FT )` : name, (date) => byEmp.get(`${emp.id}|${date}`), null, emp);
  }
  const firstGuest = row;
  const guests = [...new Set(entries.filter((e) => e.employeeId === null).map((e) => e.guestName ?? ''))].sort();
  for (const g of guests) {
    const { label, name } = guestLabel(g);
    personRow(label, (date) => byGuest.get(`${g}|${date}`), name);
  }
  while (row - firstGuest < MIN_SUPPORT_ROWS) personRow('支援', () => undefined, '');
  const lastPerson = row - 1;

  // ---- 每日統計 ----
  const colRange = (col: number, from: number, to: number) => `${ref(from, col)}:${ref(to, col)}`;
  const statRow = (
    label: string,
    style: CellStyle,
    cell: (d: number) => { f: string; v: number },
    totalStyle: CellStyle = style,
  ) => {
    const r = row++;
    labelCell(r, label, { bold: true, ...style });
    const values: number[] = [];
    for (const d of DAYS) {
      const c = cell(d);
      values.push(c.v);
      dayCell(r, d, c, { ...box, numFmt: HOURS_FMT, ...style });
    }
    totalCell(r, { f: `SUM(${ref(r, start(0))}:${ref(r, hoursCol(6))})`, v: sum(values) }, { numFmt: HOURS_FMT, ...totalStyle });
    sheet.height(r, 24);
    return { row: r, values };
  };
  statRow('Manpower', {}, (d) => ({ f: `COUNTA(${colRange(start(d), firstPerson, lastPerson)})`, v: hoursByDay[d].length }));
  const labor = statRow('Labor Hours', { bold: true }, (d) => ({
    f: `SUM(${colRange(hoursCol(d), firstPerson, lastPerson)})`,
    v: sum(hoursByDay[d].map((x) => x.hours)),
  }));
  const support = statRow('支援時數', { fill: COLORS.supportRow, bold: true, top: 'double' }, (d) => ({
    f: `SUM(${colRange(hoursCol(d), firstGuest, lastPerson)})`,
    v: sum(hoursByDay[d].filter((x) => x.guest).map((x) => x.hours)),
  }));
  const training = statRow(
    '教育訓練時數',
    { fill: COLORS.yellow, bold: true },
    (d) => {
      const list = hoursByDay[d].filter((x) => x.training);
      return {
        f: list.length ? `SUM(${list.map((x) => ref(x.row, hoursCol(d))).join(',')})` : '0',
        v: sum(list.map((x) => x.hours)),
      };
    },
    { bold: true },
  );
  statRow(
    '實際生產時數',
    { fill: COLORS.yellow, bold: true, bottom: 'double' },
    (d) => {
      const at = (r: number) => ref(r, start(d));
      return {
        f: `${at(labor.row)}-${at(support.row)}-${at(training.row)}`,
        v: labor.values[d] - support.values[d] - training.values[d],
      };
    },
    { bold: true, bottom: 'double' },
  );

  // ---- 隱藏的第 8～13 列：營業額、來客數、客單價、生產力（匯出時連到每日分頁） ----
  const hiddenRow = (r: number, label: string, cell: (d: number) => CellValue, total: CellValue, numFmt: string) => {
    labelCell(r, label, { bold: true });
    for (const d of DAYS) dayCell(r, d, cell(d), { ...box, numFmt });
    totalCell(r, total, { numFmt });
    sheet.height(r, 21);
    sheet.hideRow(r);
  };
  const dayRef = (r: number, d: number) => ref(r, start(d));
  const tRef = (r: number) => ref(r, TOTAL);
  const sumRow = (r: number) => ({ f: `SUM(${ref(r, start(0))}:${ref(r, hoursCol(6))})`, v: 0 });
  /** a ÷ b；a 還沒填時留白（還沒有營業額、來客數時都是空的） */
  const ratio = (a: string, b: string) => ({ f: `IF(${a}>0,IFERROR(${a}/${b},""),"")`, v: '' });
  hiddenRow(ROW.sales, 'Sales 營業額', () => null, sumRow(ROW.sales), MONEY_FMT);
  hiddenRow(ROW.tc, 'TC 來客數', () => null, sumRow(ROW.tc), '#,##0');
  hiddenRow(ROW.ac, 'AC 平均客單價', (d) => ratio(dayRef(ROW.sales, d), dayRef(ROW.tc, d)), ratio(tRef(ROW.sales), tRef(ROW.tc)), MONEY_FMT);
  hiddenRow(ROW.prodTc, 'Productivity (Per man hours)', (d) => ratio(dayRef(ROW.tc, d), dayRef(ROW.labor, d)), ratio(tRef(ROW.tc), tRef(ROW.labor)), '#,##0.00');
  hiddenRow(ROW.prodSales, 'Productivity $', (d) => ratio(dayRef(ROW.sales, d), dayRef(ROW.labor, d)), ratio(tRef(ROW.sales), tRef(ROW.labor)), '#,##0.00');
  hiddenRow(
    ROW.labor,
    'Labor Hours',
    (d) => ({ f: ref(labor.row, start(d)), v: labor.values[d] }),
    { f: `SUM(${ref(ROW.labor, start(0))}:${ref(ROW.labor, hoursCol(6))})`, v: sum(labor.values) },
    '#,##0.0',
  );

  // ---- 每日事項 ----
  const noteOf = new Map(input.dayNotes.map((n) => [n.date, n]));
  /** 一列（或兩列合併）的每日文字，回傳第一列的列號 */
  const noteRow = (label: string, style: CellStyle, text: (d: number) => string, opts: { minLines?: number; rows?: number; lineHeight?: number; width?: number } = {}) => {
    const { minLines = 1, rows = 1, lineHeight = 20, width = 24 } = opts;
    const r = row;
    row += rows;
    sheet.merge(r, LABEL, r + rows - 1, LABEL, label, { ...box, bold: true, ...style });
    let maxLines = minLines;
    for (const d of DAYS) {
      const t = text(d);
      maxLines = Math.max(maxLines, wrapLines(t, width));
      dayCell(r, d, t || null, { ...box, wrap: true, ...style }, r + rows - 1);
    }
    const height = maxLines * lineHeight + 8;
    for (let i = 0; i < rows; i++) sheet.height(r + i, Math.max(20, height / rows));
    return r;
  };
  noteRow(
    '值班人員',
    { fill: COLORS.duty },
    (d) => [input.duties[d]?.early && `早 ${input.duties[d].early}`, input.duties[d]?.late && `晚 ${input.duties[d].late}`].filter(Boolean).join('\n'),
    { minLines: 2 },
  );
  const breakRow = noteRow('休息說明', { fill: COLORS.breakRow }, (d) => lines(noteOf.get(dates[d])?.breakNote, /[、，,；;\n]/).join('\n'), {
    minLines: 2,
    rows: 2,
  });

  const tasks = dates.map((date) => lines(noteOf.get(date)?.tasks, /[；;\n]/));
  const taskRows = Math.max(2, ...tasks.map((t) => t.length));
  const firstTask = row;
  for (let i = 0; i < taskRows; i++) noteRow('每日工作分配', { fill: COLORS.taskRow }, (d) => tasks[d][i] ?? '', { minLines: 2 });
  sheet.merge(firstTask, LABEL, row - 1, LABEL, '每日工作分配', { ...box, bold: true, fill: COLORS.taskRow });

  const keyRow = noteRow('重點事項', { fill: COLORS.orange, bold: true, size: 16 }, (d) => lines(noteOf.get(dates[d])?.keyNote, /[；;\n]/).join('\n'), {
    lineHeight: 22,
    width: 21,
  });
  // 標題欄不要底色、靠左，和原本的表一樣
  sheet.set(keyRow, LABEL, '重點事項', { bold: true, h: 'left' });

  // ---- 備註：第一行紅色大字，其餘黑字，至少兩列 ----
  const remarks = remarkLines(input.meta?.remarks ?? '');
  const firstRemark = row;
  const remarkCount = Math.max(2, remarks.length);
  for (let i = 0; i < remarkCount; i++) {
    const r = row++;
    const text = remarks[i] ?? '';
    const first = i === 0;
    sheet.merge(r, start(0), r, hoursCol(6), text || null, {
      fill: COLORS.remarks,
      color: first ? COLORS.red : undefined,
      bold: true,
      wrap: true,
      h: 'left',
      size: first ? 18 : FONT_SIZE,
    });
    sheet.height(r, first ? wrapLines(text, 130) * 26 + 4 : wrapLines(text, 170) * 20 + 4);
  }
  sheet.set(firstRemark, LABEL, '備註：', { h: 'right', bold: true });
  const lastRow = row - 1;

  // ---- 圖例（AL 欄，和原檔同位置） ----
  const legend = (r: number, text: string, style: CellStyle) => sheet.set(r, TOTAL, text, { h: 'left', ...style });
  legend(breakRow, '夥伴畫休', { color: COLORS.red });
  legend(breakRow + 1, '門市排休', {});
  legend(firstTask, '工作分配', {});
  legend(firstRemark, '新進教育訓練(多出人力)', { fill: COLORS.training });
  legend(firstRemark + 1, '班表修正', { fill: COLORS.fix });

  // ---- 最上面：門市、營業額、人力成本目標 ----
  const label = (r: number, c1: number, c2: number, text: string, style: CellStyle = {}) => sheet.merge(r, c1, r, c2, text, { h: 'center', ...style });
  const input_: CellStyle = {
    fill: COLORS.input,
    left: 'medium',
    right: 'medium',
    top: 'medium',
    bottom: 'medium',
    borderColor: COLORS.inputBorder,
    bold: true,
    h: 'center',
  };
  [26.25, 21, 21, 27.2, 27.2].forEach((h, i) => sheet.height(ROW.title + i, h));

  sheet.merge(ROW.title, start(0), ROW.title, start(4), 'WEEKLY SCHEDULE', { h: 'center', bold: true, bottom: 'medium' });
  label(ROW.title, mid(4), hoursCol(4), 'SHOP', { bold: true });
  sheet.merge(ROW.title, start(5), ROW.title, end(5), input.storeName, input_);
  label(ROW.title, spanCol(5), end(6), '預估週營業額', { bold: true, h: 'right' });
  const revenue = input.meta?.revenueForecast ?? null;
  const revenueRef = ref(ROW.title, spanCol(6));
  sheet.merge(ROW.title, spanCol(6), ROW.title, TOTAL, revenue, { fill: COLORS.revenue, bold: true, h: 'center', numFmt: MONEY_FMT });

  label(ROW.hours, start(0), spanCol(1), '營業時間');
  sheet.merge(ROW.hours, start(2), ROW.hours, hoursCol(4), businessHoursText(s.businessHours), { fill: COLORS.input, bold: true, h: 'center' });

  const ftMonth = Number(input.ft.month.slice(5));
  // 粉紅色的正職工時框佔兩列（B4～B5），和原檔一樣
  sheet.merge(ROW.ft, LABEL, ROW.pct, LABEL, `${ftMonth}月 FT: off${input.ft.offDays}-${input.ft.hours}HR`, { fill: COLORS.ftBox, size: 18, h: 'center' });
  if (input.meta?.dutyManager.trim()) sheet.set(ROW.target, LABEL, `值班主管：${input.meta.dutyManager.trim()}`, { h: 'center' });
  label(ROW.ft, hoursCol(5), end(6), '非生產力工時：');
  sheet.set(ROW.ft, TOTAL, null, box);

  const pctRef = ref(ROW.pct, start(1));
  const wageRef = ref(ROW.pct, start(5));
  const costRef = ref(ROW.pct, mid(3));
  const targetRef = ref(ROW.target, start(1));
  const plannedRef = ref(ROW.target, mid(3));
  const hasRevenue = revenue !== null && revenue > 0;
  // 手動填的人力成本目標直接寫成數字（和 Labor %、平均時薪一樣是可以改的格子），沒填就用公式
  const manualCost = input.meta?.laborCostTarget ?? null;
  const costIsManual = manualCost !== null && manualCost >= 0;
  const targetCost = costIsManual ? manualCost : hasRevenue ? (revenue * s.laborPctTarget) / 100 : null;
  const targetHours = targetCost !== null && s.avgWage > 0 ? targetCost / s.avgWage : null;
  const planned = sum(labor.values);

  label(ROW.pct, start(0), spanCol(0), 'Labor %目標：');
  sheet.merge(ROW.pct, start(1), ROW.pct, mid(1), s.laborPctTarget / 100, { ...input_, numFmt: '0.0%' });
  label(ROW.pct, start(2), start(3), '人力成本$目標：');
  if (costIsManual) sheet.merge(ROW.pct, mid(3), ROW.pct, spanCol(3), manualCost, { ...input_, numFmt: '"$"#,##0' });
  else {
    sheet.merge(ROW.pct, mid(3), ROW.pct, spanCol(3), { f: `IF(${revenueRef}>0,${revenueRef}*${pctRef},"")`, v: targetCost ?? '' }, { h: 'center', numFmt: '"$"#,##0' });
  }
  label(ROW.pct, start(4), spanCol(4), '平均時薪：');
  sheet.merge(ROW.pct, start(5), ROW.pct, mid(5), s.avgWage, { ...input_, numFmt: '#,##0' });
  label(ROW.pct, spanCol(5), spanCol(6), '每人平均可上班次:');
  sheet.set(ROW.pct, TOTAL, null, input_);

  label(ROW.target, start(0), spanCol(0), '目標排班時數：');
  sheet.merge(ROW.target, start(1), ROW.target, mid(1), { f: `IFERROR(${costRef}/${wageRef},"")`, v: targetHours ?? '' }, { h: 'center', bold: true, numFmt: '#,##0' });
  label(ROW.target, start(2), start(3), '預估班表時數：');
  sheet.merge(ROW.target, mid(3), ROW.target, spanCol(3), { f: tRef(ROW.labor), v: planned }, { h: 'center', bold: true, numFmt: '#,##0' });
  label(ROW.target, start(4), spanCol(4), '時數超過 /不足');
  sheet.merge(ROW.target, start(5), ROW.target, mid(5), { f: `IFERROR(${plannedRef}-${targetRef},"")`, v: targetHours === null ? '' : planned - targetHours }, {
    h: 'center',
    numFmt: '#,##0;-#,##0;0',
  });
  label(ROW.target, spanCol(5), spanCol(6), '目標生產力:');
  sheet.set(
    ROW.target,
    TOTAL,
    { f: `IF(${revenueRef}>0,IFERROR(${revenueRef}/${targetRef},""),"")`, v: hasRevenue && targetHours ? revenue / targetHours : '' },
    { h: 'center', numFmt: '#,##0' },
  );

  // ---- 右邊的班表異動表（不在列印範圍內，給店裡記錄改班） ----
  const hair = 'hair' as const;
  const logCell: CellStyle = { left: hair, right: hair, top: hair, bottom: hair, h: 'center' };
  const logRow = (r: number, name: CellValue, style: CellStyle = {}) => {
    sheet.set(r, LOG, name, { ...logCell, left: 'medium', right: 'medium', ...style });
    for (let c = LOG + 1; c < LOG_REASON; c++) sheet.set(r, c, null, { ...logCell, ...style });
    sheet.merge(r, LOG_REASON, r, LOG_END, null, { ...logCell, right: 'medium', h: 'left', ...style });
  };
  const medium: CellStyle = { left: 'medium', right: 'medium', top: 'medium', bottom: 'medium', h: 'center' };
  sheet.merge(ROW.date, LOG, ROW.date, LOG_END, '班表異動', { ...medium, fill: COLORS.changeLog });
  logRow(bh, { f: ref(bh, LABEL), v: '營業時間' });
  sheet.set(ROW.name, LOG, null, medium);
  ['原時段', '更改後夥伴', '更改後'].forEach((t, i) => sheet.set(ROW.name, LOG + 1 + i, t, medium));
  sheet.merge(ROW.name, LOG_REASON, ROW.name, LOG_END, '原因', medium);
  for (let r = firstPerson; r <= lastPerson; r++) logRow(r, { f: ref(r, LABEL), v: sheet.get(r, LABEL)!.value as string });
  logRow(lastPerson + 1, '特殊', { bottom: 'medium' });

  // ---- 列印：只印 A～AL，和原檔一樣 ----
  sheet.printArea = `A${ROW.title}:${colName(TOTAL)}${lastRow}`;
  return { sheet, firstPerson, firstGuest, lastPerson, breakRow, keyRow };
}

export function weekExcelBytes(input: WeekExcelInput, date?: Date): Uint8Array<ArrayBuffer> {
  const layout = weekLayout(input);
  const { sheet } = layout;
  const daily = DAYS.map((d) => {
    const name = WEEKDAY_EN[d];
    sheet.get(ROW.sales, start(d))!.value = { f: `${name}!D3`, v: 0 };
    sheet.get(ROW.tc, start(d))!.value = { f: `${name}!F4`, v: 0 };
    return buildDaySheet(name, { ...layout, dateRow: ROW.date, startCol: start(d) });
  });
  return workbookBytes(
    [sheet, ...daily],
    {
      landscape: true,
      fitToPage: true,
      // 原檔的邊界（英吋）
      margins: { left: 0.24, right: 0.24, top: 0.75, bottom: 0.75, header: 0.31, footer: 0.31 },
    },
    date,
  );
}

export function weekExcelFileName(storeName: string, weekStart: string): string {
  return `${storeName}_週班表_${weekStart}.xlsx`;
}
