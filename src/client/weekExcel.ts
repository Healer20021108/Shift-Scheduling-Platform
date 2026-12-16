// 週班表匯出成 Excel：版面照店裡原本的 WEEKLY SCHEDULE。
// 每天四欄（上班、標記、下班、工時），工時、合計和人力指標都是公式，在 Excel 裡改時間會自動重算。
import { entryHours, isWorking, shortName } from '../shared/calc';
import { WEEKDAY_EN, WEEKDAY_ZH, shortDate, weekDates } from '../shared/dates';
import { formatTime } from '../shared/time';
import type { BusinessHours, DayNote, Employee, Entry, SpecialDay, StoreSettings, WeekMeta } from '../shared/types';
import { Sheet, ref, workbookBytes, type CellStyle, type CellValue } from './xlsx';

export interface WeekExcelInput {
  storeName: string;
  settings: StoreSettings;
  weekStart: string;
  /** 要列出的員工（照週班表的順序） */
  employees: Employee[];
  /** 這週的班（其他日期會略過） */
  entries: Entry[];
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
  orange: 'FFC000',
  handover: 'A9D08E',
  cash: 'FFFF00',
  training: 'BDD7EE',
  supportRow: 'FCE4D6',
  yellow: 'FFFF00',
  duty: 'F4B084',
  breakRow: 'B4C6E7',
  taskRow: 'A9D08E',
  remarks: 'FFE699',
  ftBox: 'FF99FF',
  input: 'FFFF99',
  inputBorder: 'C00000',
  revenue: 'D8E4BC',
  red: 'FF0000',
} as const;

const T = 'thin' as const;
const LABEL = 1;
const start = (d: number) => 2 + d * 4;
const mid = (d: number) => 3 + d * 4;
const end = (d: number) => 4 + d * 4;
const hoursCol = (d: number) => 5 + d * 4;
const TOTAL = 30;
const LEGEND = 31;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** 支援人員至少留三列，跟原本的表一樣可以手寫補上 */
const MIN_SUPPORT_ROWS = 3;
const LINE = 16;

const box: CellStyle = { left: T, right: T, top: T, bottom: T, h: 'center' };
const HOURS_FMT = '0.0';
/** 0 不顯示：空白的支援列合計留白 */
const HOURS_OR_BLANK = '0.0;-0.0;;@';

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
  const s = input.settings;
  const dates = weekDates(input.weekStart);
  const inWeek = new Set(dates);
  const entries = input.entries.filter((e) => inWeek.has(e.date));
  const dot = (d: string) => shortDate(d).replace('/', '.');
  const sheet = new Sheet(`${dot(dates[0])}-${dot(dates[6])}`);

  sheet.width(LABEL, 20);
  for (const d of DAYS) {
    sheet.width(start(d), 5.5);
    sheet.width(mid(d), 9.5);
    sheet.width(end(d), 5.5);
    sheet.width(hoursCol(d), 5);
  }
  sheet.width(TOTAL, 12);
  sheet.width(LEGEND, 16);

  // ---- 表頭：星期、日期、營業時間 ----
  const headRow = (row: number, label: string, cell: (d: number) => CellValue, total: CellValue = null, style: CellStyle = {}) => {
    sheet.set(row, LABEL, label, { ...box, ...style });
    for (const d of DAYS) sheet.merge(row, start(d), row, hoursCol(d), cell(d), box);
    sheet.set(row, TOTAL, total, box);
    sheet.height(row, 18);
  };
  const specialOf = new Map(input.specialDays.map((sp) => [sp.date, sp]));
  headRow(5, 'Day', (d) => WEEKDAY_EN[d], null, { top: 'medium' });
  for (let c = start(0); c <= TOTAL; c++) sheet.get(5, c)!.style.top = 'medium';
  headRow(6, 'DATE', (d) => [shortDate(dates[d]), specialOf.get(dates[d])?.name].filter(Boolean).join(' '));

  const bhRow = 7;
  sheet.set(bhRow, LABEL, '營業時間', { ...box, fill: COLORS.orange });
  for (const d of DAYS) {
    const bh = s.businessHours[d];
    const open = bh && !bh.closed && bh.close > bh.open;
    sheet.set(bhRow, start(d), open ? bh.open : null, { left: T, top: T, bottom: T, h: 'center' });
    sheet.set(bhRow, mid(d), open ? '~' : '公休', { top: T, bottom: T, h: 'center' });
    sheet.set(bhRow, end(d), open ? bh.close : null, { top: T, bottom: T, h: 'center' });
    sheet.set(bhRow, hoursCol(d), open ? bh.close - bh.open : null, { ...box, numFmt: HOURS_FMT });
  }
  sheet.set(bhRow, TOTAL, null, box);
  sheet.height(bhRow, 18);
  headRow(8, 'NAME', (d) => WEEKDAY_EN[d], 'Total');

  // ---- 每個人一列 ----
  const firstPerson = 9;
  let row = firstPerson;
  /** 每天有上班的格子：哪一列、工時、是不是教育訓練或外店支援 */
  const hoursByDay: { row: number; hours: number; training: boolean; guest: boolean }[][] = DAYS.map(() => []);

  const personRow = (label: string, entryOf: (date: string) => Entry | undefined, guestName: string | null) => {
    sheet.set(row, LABEL, label, { ...box, fill: COLORS.name });
    const refs: string[] = [];
    let total = 0;
    for (const d of DAYS) {
      const e = entryOf(dates[d]);
      const cells: [CellValue, CellValue, CellValue, CellValue] = [null, null, null, null];
      let fill: string | undefined;
      let midFill: string | undefined;
      let midColor: string | undefined;
      let midBold = false;
      if (e && isWorking(e)) {
        const h = entryHours(e, s);
        const span = `${ref(row, end(d))}-${ref(row, start(d))}`;
        const f =
          e.breakHours === null
            ? s.breakLength > 0
              ? `IF(${span}>${s.breakThreshold},${span}-${s.breakLength},${span})`
              : span
            : e.breakHours > 0
              ? `MAX(0,${span}-${e.breakHours})`
              : span;
        cells[0] = e.start;
        cells[2] = e.end;
        cells[3] = { f, v: h };
        if (guestName !== null) {
          cells[1] = guestName || null;
          fill = COLORS.orange;
          midBold = true;
        } else if (e.location.trim()) {
          cells[1] = [e.location.trim(), e.tag].filter(Boolean).join(' ');
          fill = COLORS.orange;
          midBold = true;
        } else if (e.training) {
          cells[1] = e.tag || '訓練';
          fill = COLORS.training;
        } else {
          cells[1] = e.tag || null;
          midFill = tagFill(e.tag);
        }
        hoursByDay[d].push({ row, hours: h, training: e.training, guest: guestName !== null });
        total += h;
      } else if (e) {
        const label = e.type === 'leave' ? '請假' : 'OFF';
        cells[1] = e.note.trim() ? `${label} ${e.note.trim()}` : label;
        if (e.type === 'off_request') midColor = COLORS.red;
      }
      sheet.set(row, start(d), cells[0], { left: T, top: T, bottom: T, h: 'center', fill });
      sheet.set(row, mid(d), cells[1], { top: T, bottom: T, h: 'center', fill: midFill ?? fill, color: midColor, bold: midBold });
      sheet.set(row, end(d), cells[2], { top: T, bottom: T, h: 'center', fill });
      sheet.set(row, hoursCol(d), cells[3], { ...box, numFmt: HOURS_FMT });
      refs.push(ref(row, hoursCol(d)));
    }
    sheet.set(row, TOTAL, { f: `SUM(${refs.join(',')})`, v: total }, { ...box, numFmt: guestName === null ? HOURS_FMT : HOURS_OR_BLANK });
    sheet.height(row, 18);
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
    personRow(emp.employmentType === 'FT' ? `${name} - ( FT )` : name, (date) => byEmp.get(`${emp.id}|${date}`), null);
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
  const dayRange = (d: number, from: number, to: number) => `${ref(from, hoursCol(d))}:${ref(to, hoursCol(d))}`;
  const statRow = (
    label: string,
    style: CellStyle,
    cell: (d: number) => { f: string; v: number },
    totalStyle: CellStyle = style,
  ) => {
    const r = row++;
    sheet.set(r, LABEL, label, { ...box, bold: true, ...style });
    const values: number[] = [];
    for (const d of DAYS) {
      const c = cell(d);
      values.push(c.v);
      sheet.merge(r, start(d), r, hoursCol(d), c, { ...box, numFmt: HOURS_FMT, ...style });
    }
    sheet.set(r, TOTAL, { f: `SUM(${ref(r, start(0))}:${ref(r, hoursCol(6))})`, v: sum(values) }, { ...box, numFmt: HOURS_FMT, ...totalStyle });
    sheet.height(r, 18);
    return { row: r, values };
  };
  statRow('Manpower', {}, (d) => ({ f: `COUNT(${dayRange(d, firstPerson, lastPerson)})`, v: hoursByDay[d].length }));
  const labor = statRow('Labor Hours', {}, (d) => ({ f: `SUM(${dayRange(d, firstPerson, lastPerson)})`, v: sum(hoursByDay[d].map((x) => x.hours)) }));
  const support = statRow('支援時數', { fill: COLORS.supportRow }, (d) => ({
    f: `SUM(${dayRange(d, firstGuest, lastPerson)})`,
    v: sum(hoursByDay[d].filter((x) => x.guest).map((x) => x.hours)),
  }));
  const training = statRow(
    '教育訓練時數',
    { fill: COLORS.yellow },
    (d) => {
      const list = hoursByDay[d].filter((x) => x.training);
      return {
        f: list.length ? `SUM(${list.map((x) => ref(x.row, hoursCol(d))).join(',')})` : '0',
        v: sum(list.map((x) => x.hours)),
      };
    },
    {},
  );
  statRow(
    '實際生產時數',
    { fill: COLORS.yellow },
    (d) => {
      const at = (r: number) => ref(r, start(d));
      return {
        f: `${at(labor.row)}-${at(support.row)}-${at(training.row)}`,
        v: labor.values[d] - support.values[d] - training.values[d],
      };
    },
    {},
  );

  // ---- 每日事項 ----
  const noteOf = new Map(input.dayNotes.map((n) => [n.date, n]));
  const noteRow = (label: string, style: CellStyle, text: (d: number) => string, minLines = 1) => {
    const r = row++;
    sheet.set(r, LABEL, label, { ...box, bold: true, ...style });
    let maxLines = minLines;
    for (const d of DAYS) {
      const t = text(d);
      maxLines = Math.max(maxLines, wrapLines(t, 22));
      sheet.merge(r, start(d), r, hoursCol(d), t || null, { ...box, wrap: true, ...style });
    }
    sheet.set(r, TOTAL, null, { ...box });
    sheet.height(r, maxLines * LINE + 6);
    return r;
  };
  noteRow(
    '值班人員',
    { fill: COLORS.duty },
    (d) => [input.duties[d]?.early && `早 ${input.duties[d].early}`, input.duties[d]?.late && `晚 ${input.duties[d].late}`].filter(Boolean).join('\n'),
    2,
  );
  noteRow('休息說明', { fill: COLORS.breakRow }, (d) => lines(noteOf.get(dates[d])?.breakNote, /[、，,；;\n]/).join('\n'), 2);

  const tasks = dates.map((date) => lines(noteOf.get(date)?.tasks, /[；;\n]/));
  const taskRows = Math.max(2, ...tasks.map((t) => t.length));
  const firstTask = row;
  for (let i = 0; i < taskRows; i++) {
    noteRow('每日工作分配', { fill: COLORS.taskRow }, (d) => tasks[d][i] ?? '');
  }
  sheet.merge(firstTask, LABEL, row - 1, LABEL, '每日工作分配', { ...box, bold: true, fill: COLORS.taskRow });

  noteRow('重點事項', { fill: COLORS.orange, bold: true }, (d) => lines(noteOf.get(dates[d])?.keyNote, /[；;\n]/).join('\n'));
  // 標題欄不要底色，和原本的表一樣
  sheet.get(row - 1, LABEL)!.style.fill = undefined;

  const remarks = input.meta?.remarks.trim() ?? '';
  const remarksRow = row++;
  sheet.set(remarksRow, LABEL, '備註：', { h: 'right', bold: true });
  sheet.merge(remarksRow, start(0), remarksRow, TOTAL, remarks || null, {
    fill: COLORS.remarks,
    color: COLORS.red,
    bold: true,
    wrap: true,
    h: 'left',
    size: 12,
  });
  sheet.height(remarksRow, Math.max(2, wrapLines(remarks, 180)) * 18 + 4);

  // ---- 圖例 ----
  const legend: [string, CellStyle][] = [
    ['OFF  夥伴畫休', { color: COLORS.red }],
    ['OFF  門市排休', {}],
    ['請假', {}],
    ['交班', { fill: COLORS.handover }],
    ['清帳、交班/清帳', { fill: COLORS.cash }],
    ['外店支援', { fill: COLORS.orange }],
    ['教育訓練', { fill: COLORS.training }],
  ];
  sheet.set(8, LEGEND, '圖例', { bold: true, h: 'center' });
  legend.forEach(([text, style], i) => sheet.set(9 + i, LEGEND, text, { ...box, ...style }));

  // ---- 最上面：門市、營業額、人力成本目標 ----
  const label = (r: number, c1: number, c2: number, text: string) => sheet.merge(r, c1, r, c2, text, { h: 'center' });
  const input_: CellStyle = { ...box, fill: COLORS.input, borderColor: COLORS.inputBorder };
  for (const r of [1, 2, 3, 4]) sheet.height(r, 19);

  sheet.merge(1, start(0), 1, hoursCol(3), 'WEEKLY SCHEDULE', { h: 'center', size: 12, bottom: T });
  label(1, start(4), hoursCol(4), 'SHOP');
  sheet.merge(1, start(5), 1, end(5), input.storeName, input_);
  label(1, start(6), hoursCol(6), '預估週營業額');
  const revenue = input.meta?.revenueForecast ?? null;
  const revenueRef = ref(1, TOTAL);
  sheet.set(1, TOTAL, revenue, { ...box, fill: COLORS.revenue, numFmt: '"NT$"#,##0' });

  const ftMonth = Number(input.ft.month.slice(5));
  sheet.merge(2, LABEL, 3, LABEL, `${ftMonth}月 FT: off${input.ft.offDays}-${input.ft.hours}HR`, { fill: COLORS.ftBox, size: 13, h: 'center' });
  if (input.meta?.dutyManager.trim()) sheet.set(4, LABEL, `值班主管：${input.meta.dutyManager.trim()}`, { h: 'center' });
  label(2, start(0), hoursCol(0), '營業時間');
  sheet.merge(2, start(1), 2, hoursCol(3), businessHoursText(s.businessHours), { fill: COLORS.input, h: 'center' });
  label(2, start(6), hoursCol(6), '非生產力工時：');
  sheet.set(2, TOTAL, null, box);

  const pctRef = ref(3, start(1));
  const wageRef = ref(3, start(5));
  const costRef = ref(3, start(3));
  const targetRef = ref(4, start(1));
  const plannedRef = ref(4, start(3));
  const hasRevenue = revenue !== null && revenue > 0;
  // 手動填的人力成本目標直接寫成數字（和 Labor %、平均時薪一樣是可以改的格子），沒填就用公式
  const manualCost = input.meta?.laborCostTarget ?? null;
  const costIsManual = manualCost !== null && manualCost >= 0;
  const targetCost = costIsManual ? manualCost : hasRevenue ? (revenue * s.laborPctTarget) / 100 : null;
  const targetHours = targetCost !== null && s.avgWage > 0 ? targetCost / s.avgWage : null;
  const planned = sum(labor.values);

  label(3, start(0), hoursCol(0), 'Labor %目標：');
  sheet.merge(3, start(1), 3, end(1), s.laborPctTarget / 100, { ...input_, numFmt: '0.0%' });
  label(3, start(2), hoursCol(2), '人力成本$目標：');
  if (costIsManual) sheet.merge(3, start(3), 3, end(3), manualCost, { ...input_, numFmt: '"$"#,##0' });
  else sheet.merge(3, start(3), 3, hoursCol(3), { f: `IF(${revenueRef}>0,${revenueRef}*${pctRef},"")`, v: targetCost ?? '' }, { h: 'center', numFmt: '"$"#,##0' });
  label(3, start(4), hoursCol(4), '平均時薪：');
  sheet.merge(3, start(5), 3, end(5), s.avgWage, { ...input_, numFmt: '#,##0' });
  label(3, start(6), hoursCol(6), '每人平均可上班次:');
  sheet.set(3, TOTAL, null, input_);

  label(4, start(0), hoursCol(0), '目標排班時數：');
  sheet.merge(4, start(1), 4, end(1), { f: `IFERROR(${costRef}/${wageRef},"")`, v: targetHours ?? '' }, { h: 'center', numFmt: '0' });
  label(4, start(2), hoursCol(2), '預估班表時數：');
  sheet.merge(4, start(3), 4, hoursCol(3), { f: ref(labor.row, TOTAL), v: planned }, { h: 'center', numFmt: '0' });
  label(4, start(4), hoursCol(4), '時數超過 /不足');
  sheet.merge(4, start(5), 4, end(5), { f: `IFERROR(${plannedRef}-${targetRef},"")`, v: targetHours === null ? '' : planned - targetHours }, {
    h: 'center',
    numFmt: '+0;-0;0',
  });
  label(4, start(6), hoursCol(6), '目標生產力:');
  sheet.set(
    4,
    TOTAL,
    { f: `IF(${revenueRef}>0,IFERROR(${revenueRef}/${targetRef},""),"")`, v: hasRevenue && targetHours ? revenue / targetHours : '' },
    { ...box, numFmt: '#,##0' },
  );

  return sheet;
}

export function weekExcelBytes(input: WeekExcelInput, date?: Date): Uint8Array<ArrayBuffer> {
  return workbookBytes(buildWeekSheet(input), { landscape: true, fitToPage: true }, date);
}

export function weekExcelFileName(storeName: string, weekStart: string): string {
  return `${storeName}_週班表_${weekStart}.xlsx`;
}

