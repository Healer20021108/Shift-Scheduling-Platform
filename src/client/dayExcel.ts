import { Sheet, colName, ref, type CellStyle, type Formula } from './xlsx';

interface WeekLayout {
  sheet: Sheet;
  dateRow: number;
  startCol: number;
  firstPerson: number;
  firstGuest: number;
  lastPerson: number;
  keyRow: number;
  breakRow: number;
}

const box: CellStyle = {
  size: 10, h: 'center', top: 'thin', bottom: 'thin', left: 'thin', right: 'thin', borderColor: 'B7C9D6',
};
const header = { ...box, fill: '254663', color: 'FFFFFF', bold: true };
const input = { ...box, fill: 'FFF2CA' };
const total = { ...box, fill: 'DCEBF5', bold: true };
const first = 9;
const slots = 39; // F:AR，06:00 到隔日 01:00，每半小時一格

export function buildDaySheet(name: string, layout: WeekLayout): Sheet {
  const { sheet: week, startCol: col, dateRow, firstPerson, lastPerson, firstGuest, keyRow, breakRow } = layout;
  const day = new Sheet(name);
  const last = first + lastPerson - firstPerson;
  day.printArea = `A2:AT${last}`;
  day.zoom = 75;
  for (let c = 1; c <= 46; c++) day.width(c, c >= 6 && c <= 44 ? 4.5 : 9);
  day.width(2, 22);
  day.width(3, 18);
  for (let r = 2; r <= last; r++) day.height(r, r === 8 ? 32 : 23);

  // 同時保留原始公式及預覽用的值，空白時間不能變成午夜 0 點。
  const link = (row: number, column: number): Formula => {
    const source = `WEEKLY!${ref(row, column)}`;
    const value = week.get(row, column)?.value ?? '';
    return { f: `IF(ISBLANK(${source}),"",${source})`, v: typeof value === 'object' ? value.v : value };
  };

  day.merge(2, 4, 2, 5, 'SALES', header);
  day.merge(2, 6, 2, 12, 'TOTAL', header);
  day.merge(2, 13, 2, 19, 'LUNCH (open-16)', header);
  day.merge(2, 20, 2, 26, 'DINNER (16-close)', header);
  day.merge(2, 27, 2, 30, 'Labor Hours', header);
  day.merge(2, 31, 2, 34, '重點事項', header);
  day.merge(2, 35, 2, 46, '休息說明', header);
  day.merge(3, 31, 4, 34, link(keyRow, col), { ...box, wrap: true });
  day.merge(3, 35, 4, 46, link(breakRow, col), { ...box, wrap: true });
  day.merge(3, 4, 4, 5, { f: 'M4*Q4+T4*X4', v: 0 }, { ...total, numFmt: '#,##0.00' });
  for (const c of [6, 13, 20]) {
    day.merge(3, c, 3, c + 3, 'TC', total);
    day.merge(3, c + 4, 3, c + 6, 'AC', total);
  }
  day.merge(4, 6, 4, 9, { f: 'M4+T4', v: 0 }, box);
  day.merge(4, 10, 4, 12, { f: 'IFERROR(D3/F4,"")', v: '' }, { ...box, numFmt: '0.00' });
  day.merge(4, 13, 4, 16, { f: 'SUM(L6:Y6)', v: 0 }, box);
  day.merge(4, 17, 4, 19, null, input);
  day.merge(4, 20, 4, 23, { f: 'SUM(Z6:AK6)', v: 0 }, box);
  day.merge(4, 24, 4, 26, null, input);
  day.merge(5, 3, 5, 5, link(dateRow, col), { ...total, numFmt: 'yyyy/m/d' });
  day.merge(6, 2, 7, 2, 'SCHEDULE', header);
  day.merge(6, 3, 6, 5, name, total);
  day.merge(6, 6, 6, 11, '預估入店來客數', total);
  for (let c = 12; c <= 36; c += 2) day.merge(6, c, 6, c + 1, null, input);
  day.merge(7, 3, 7, 5, '排班人數', total);
  ['序號', 'NAME', '工作站／標記', '上班', '下班'].forEach((label, i) => day.set(8, i + 1, label, header));
  day.set(8, 45, '時數', header);
  day.set(8, 46, '工時', header);

  const counts = Array<number>(slots).fill(0);
  let labor = 0;
  for (let r = first; r <= last; r++) {
    const source = firstPerson + r - first;
    const start = link(source, col);
    const end = link(source, col + 2);
    const marker = link(source, col + 1);
    const guest = source >= firstGuest;
    day.set(r, 1, r - first + 1, box);
    day.set(r, 2, guest ? marker : link(source, 2), box);
    day.set(r, 3, guest ? link(source, 2) : marker, { ...box, wrap: true });
    day.set(r, 4, start, box);
    day.set(r, 5, end, box);
    const from = start.v, to = end.v;
    const working = typeof from === 'number' && typeof to === 'number';
    for (let i = 0; i < slots; i++) {
      const t = 6 + i / 2;
      const c = colName(6 + i);
      const v = working && from <= t && t < to ? 1 : 0;
      counts[i] += v;
      day.set(r, 6 + i, {
        f: `IF(AND(ISNUMBER($D${r}),ISNUMBER($E${r}),$D${r}<=${c}$8,${c}$8<$E${r}),1,0)`, v,
      }, { ...box, numFmt: '[Blue]"■";;""' });
    }
    const span = working ? to - from : 0;
    day.set(r, 45, { f: `IF(COUNT(D${r}:E${r})=2,E${r}-D${r},0)`, v: span }, box);
    // 日表沿用範本的兩級休息門檻，週表另依門市設定計算。
    const hours = span - (span >= 11.5 ? 1 : span >= 5.5 ? 0.5 : 0);
    labor += hours;
    const raw = `AS${r}`;
    day.set(r, 46, {
      f: `IF(${raw}=0,"",IF(${raw}>=11.5,${raw}-1,IF(${raw}>=5.5,${raw}-0.5,${raw})))`,
      v: span ? hours : '',
    }, total);
  }
  counts.forEach((v, i) => {
    const c = colName(i + 6);
    day.set(7, i + 6, { f: `SUM(${c}${first}:${c}${last})`, v }, total);
    day.set(8, i + 6, 6 + i / 2, { ...header, size: 8 });
  });
  day.merge(3, 27, 4, 30, { f: `SUM(AT${first}:AT${last})`, v: labor }, total);
  return day;
}
