import { addDays, startOfWeek, todayLocal } from '../shared/dates';
import { defaultSettings, type DayAvailability, type Employee, type EntryInput, type SpecialDay } from '../shared/types';
import type { Repo } from './db';

/**
 * 示範資料：依照門市實際使用的週班表（一週 11 位夥伴、外派、外店支援、休息與工作分配）。
 * 員工用英文代稱；店名為虛構。職級依班表上誰負責交班推測，員工編號、到職日、個別時薪留空。
 */
const DEMO_STAFF: [nameEn: string, position: string, type: 'FT' | 'PT'][] = [
  ['Wayne', 'PT時薪人員', 'PT'],
  ['Emily', '正職人員', 'FT'],
  ['Kelly', 'PT時薪人員', 'PT'],
  ['Andrew', 'PT值班經理', 'PT'],
  ['Isa', 'PT值班經理', 'PT'],
  ['Kiki', 'PT值班經理', 'PT'],
  ['Tiffany', 'PT時薪人員', 'PT'],
  ['Ricardo', 'PT時薪人員', 'PT'],
  ['Jenna', 'PT值班經理', 'PT'],
  ['Theo', 'PT時薪人員', 'PT'],
  ['Joanna', 'PT值班經理', 'PT'],
];

/** 示範用的自動排班設定（依序對應 DEMO_STAFF） */
const DEMO_AUTO: Partial<Employee>[] = [
  { maxWeeklyHours: 8 },
  { skills: ['值班', '清帳', '訂貨'] },
  { canOpen: false, maxWeeklyHours: 16 },
  { skills: ['值班', '訂貨'], canClose: false, maxWeeklyHours: 16 },
  { skills: ['值班', '清帳', '訂貨'], maxWeeklyHours: 20 },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20 },
  { maxWeeklyHours: 12 },
  { canOpen: false, maxWeeklyHours: 16 },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20 },
  { maxWeeklyHours: 24 },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20 },
];

const ANY: DayAvailability = { kind: 'any', from: null, to: null };
const NONE: DayAvailability = { kind: 'none', from: null, to: null };
/** 一週的可上班時間：off = 不能上班的星期（0 = 一），from / to = 其他天的時段 */
const week = (off: number[], from: number | null = null, to: number | null = null): DayAvailability[] =>
  [0, 1, 2, 3, 4, 5, 6].map((d) => (off.includes(d) ? NONE : from === null && to === null ? ANY : { kind: 'window', from, to }));

/** 每位夥伴每週給的可上班時間（依班表上的畫休與上班時段整理），示範資料填這週起四週 */
const DEMO_AVAIL: DayAvailability[][] = [
  week([]),
  week([]),
  week([2, 5, 6], 13.5),
  week([1, 4, 6], null, 16),
  week([3, 5]),
  week([0, 3], 16),
  [...week([5], 17).slice(0, 6), ANY],
  week([2, 3], 16),
  week([0, 4, 5, 6], 14),
  week([5]),
  week([5], 13.5),
];
const AVAIL_WEEKS = 4;

/** 下一次出現的日期（今天或之後），mmdd 例如 '12-24' */
function nextDate(today: string, mmdd: string): string {
  const year = Number(today.slice(0, 4));
  const d = `${year}-${mmdd}`;
  return d >= today ? d : `${year + 1}-${mmdd}`;
}

/** 農曆除夕（國曆），示範資料用 */
const LUNAR_NEW_YEAR_EVE = ['2026-02-16', '2027-02-05', '2028-01-25', '2029-02-12', '2030-02-02'];

/** 接下來的節日，示範「需要多一點人力」的設定 */
function demoSpecialDays(today: string): Omit<SpecialDay, 'storeId'>[] {
  const day = (date: string, name: string, from: number | null, to: number | null, minStaff: number | null, note = '') => ({ date, name, from, to, minStaff, note });
  const days = [
    day(nextDate(today, '12-24'), '聖誕夜', 14, 22, 4, '聖誕禮盒取貨'),
    day(nextDate(today, '12-25'), '聖誕節', 14, 22, 4),
    day(nextDate(today, '12-31'), '跨年夜', 16, 22, 4),
    day(nextDate(today, '01-01'), '元旦', 12, 20, 3),
  ];
  const eve = LUNAR_NEW_YEAR_EVE.find((d) => d >= today);
  if (eve) {
    days.push(day(eve, '除夕', null, null, null, '確認營業時間，可能提早打烊'));
    for (let i = 1; i <= 3; i++) days.push(day(addDays(eve, i), '春節', 12, 20, 3, '初一～初三'));
  }
  return days;
}

type Cell = null | 'R' | 'A' | [number, number, Partial<Pick<EntryInput, 'tag' | 'location' | 'training'>>?];

const HANDOVER = { tag: '交班' };
const CLOSING = { tag: '交班/清帳' };

// 每列是一位員工的星期一到星期日；R = 夥伴畫休，A = 門市排休，null = 沒有排
const DEMO_WEEK: Cell[][] = [
  [[15, 18], null, null, null, null, null, null],
  [[10, 18.5, HANDOVER], [10, 18.5, HANDOVER], [13.5, 22], [10, 18.5, HANDOVER], [12, 20.5], [14, 22.5, CLOSING], 'R'],
  [[13.5, 22], 'A', 'R', [18, 22], 'A', 'R', 'R'],
  ['A', 'R', [10, 16, HANDOVER], 'A', 'R', [10, 16, HANDOVER], 'R'],
  [[18, 22, CLOSING], 'A', 'A', 'R', [10, 14, HANDOVER], 'R', [10, 16, HANDOVER]],
  ['R', 'A', [16, 22, CLOSING], 'R', [18.5, 22.5], 'A', [16, 22]],
  ['A', 'A', 'A', 'A', 'A', 'R', [12, 19.5]],
  ['A', 'A', 'R', 'R', [17.5, 22.5], [16, 22.5], 'A'],
  ['R', [14, 22], 'A', [14, 22, CLOSING], 'R', 'R', 'R'],
  ['A', 'A', [10, 17, { location: '信義店' }], 'A', [14, 22.5, { location: '信義店' }], 'R', [14, 22.5, { location: '中和店' }]],
  ['A', [16, 22, CLOSING], 'A', 'A', [14, 18, CLOSING], 'R', [13.5, 22, CLOSING]],
];

const KEY_NOTE = '早班訂貨、確認備品；早晚班下班前整理備品';
const DAY_NOTES: { keyNote: string; breakNote: string; tasks: string }[] = [
  { keyNote: KEY_NOTE, breakNote: 'Emily 14:00 休', tasks: 'Emily 訂甜甜圈／備品；Kelly 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Emily 14:00 休', tasks: 'Emily 訂甜甜圈／備品；Joanna 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Andrew 14:00 休', tasks: 'Andrew 訂甜甜圈／備品；Kiki 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Emily 14:00 休', tasks: 'Emily 訂甜甜圈／備品；Jenna 換錢' },
  { keyNote: '', breakNote: 'Emily 17:30 休', tasks: 'Isa 訂甜甜圈；Emily 換錢' },
  { keyNote: '', breakNote: 'Andrew 14:00 休、Andy 16:30 休', tasks: 'Andrew 訂甜甜圈；Emily 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Isa 14:00 休、Tiffany 16:30 休', tasks: 'Isa 訂甜甜圈／備品；Joanna 換錢' },
];

const REMARKS =
  '早中晚班記得使用交接表格，確認該班要完成的事項。上班超過 4.5 小時（含）記得休息半小時。二、四、日信差袋記得繳回。換錢時間：每日 11:00–11:30、16:00–16:30。';

/** 依示範班表調整的門市設定 */
function demoSettings() {
  const settings = defaultSettings();
  settings.businessHours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: 11, close: d < 4 ? 21.5 : 22, closed: false }));
  settings.minStaff = 1;
  settings.templates = [
    { name: '早班', start: 10, end: 18.5 },
    { name: '早短', start: 10, end: 16 },
    { name: '午班', start: 12, end: 20.5 },
    { name: '中班', start: 13.5, end: 22 },
    { name: '晚班', start: 16, end: 22 },
    { name: '週末晚班', start: 16, end: 22.5 },
  ];
  settings.auto = {
    ...settings.auto,
    openPrep: 1,
    closeAfter: 0.5,
    openCount: [1, 1, 1, 1, 1, 1, 1],
    closeCount: [2, 2, 2, 2, 2, 2, 2],
    openSkill: '訂貨',
    closeSkill: '清帳',
    leadSkill: '值班',
    peaks: [
      { days: [0, 1, 2, 3, 4, 5, 6], from: 14, to: 22, min: 2 },
      { days: [5, 6], from: 14, to: 19.5, min: 3 },
    ],
  };
  return settings;
}

export function seedIfEmpty(repo: Repo, withDemo: boolean): void {
  if (repo.listStores().length) return;
  if (!withDemo) {
    repo.createStore('我的門市', defaultSettings());
    return;
  }
  const settings = demoSettings();
  const store = repo.createStore('示範門市', settings);

  repo.tx(() => {
    const employees = DEMO_STAFF.map(([nameEn, position, employmentType], i) =>
      repo.saveEmployee({
        code: '',
        nameZh: '',
        nameEn,
        hireDate: null,
        position,
        employmentType,
        hourlyWage: null,
        storeId: store.id,
        active: true,
        sortOrder: i + 1,
        skills: [],
        canOpen: true,
        canClose: true,
        minWeeklyHours: null,
        maxWeeklyHours: null,
        maxDaysPerWeek: null,
        shiftPreference: 'normal',
        ...DEMO_AUTO[i],
      }),
    );
    const today = todayLocal();
    const thisWeek = startOfWeek(today);
    // 每位夥伴這週起四週的可上班時間（員工頁的月曆可以看到）
    for (let w = 0; w < AVAIL_WEEKS; w++) {
      DEMO_AVAIL.forEach((days, ei) => {
        days.forEach((av, d) => {
          if (av.kind === 'any') return;
          repo.saveAvailability({ storeId: store.id, employeeId: employees[ei].id, date: addDays(thisWeek, w * 7 + d), ...av });
        });
      });
    }
    // 三週後 Isa 請了三天假，示範提前填寫
    for (let d = 0; d < 3; d++) {
      repo.saveAvailability({ storeId: store.id, employeeId: employees[4].id, date: addDays(thisWeek, 21 + d), ...NONE });
    }
    for (const sp of demoSpecialDays(today)) repo.saveSpecialDay({ storeId: store.id, ...sp });
    // 上週和這週有班表；下週起留白，可以用「自動排班」試排
    for (const weekOffset of [-7, 0]) {
      const weekStart = addDays(thisWeek, weekOffset);
      // 人力成本目標照門市週班表手動填的數字（目標排班時數 247 小時）
      repo.saveWeekMeta({ storeId: store.id, weekStart, revenueForecast: 185000, laborCostTarget: 46986, dutyManager: 'Emily', remarks: REMARKS });
      DEMO_WEEK.forEach((row, ei) => {
        row.forEach((cell, day) => {
          if (cell === null) return;
          const date = addDays(weekStart, day);
          const base = { storeId: store.id, date, employeeId: employees[ei].id, guestName: null, breakHours: null, tag: '', location: '', training: false, note: '' };
          if (cell === 'R' || cell === 'A') {
            repo.saveEntry({ ...base, type: cell === 'R' ? 'off_request' : 'off_assigned', start: null, end: null });
          } else {
            const [start, end, extra] = cell;
            repo.saveEntry({ ...base, type: 'shift', start, end, ...extra });
          }
        });
      });
      repo.saveEntry({
        storeId: store.id, date: addDays(weekStart, 5), employeeId: null, guestName: 'Andy（南港店）', type: 'shift',
        start: 12.5, end: 20.5, breakHours: null, tag: '', location: '', training: false, note: '週末支援',
      });
      DAY_NOTES.forEach((note, day) => {
        repo.saveDayNote({ storeId: store.id, date: addDays(weekStart, day), ...note, earlyDuty: '', lateDuty: '' });
      });
    }
  });
}
