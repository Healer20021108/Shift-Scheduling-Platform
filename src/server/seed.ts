import { addDays, startOfWeek, todayLocal } from '../shared/dates';
import { defaultSettings, type DayAvailability, type Employee, type EntryInput } from '../shared/types';
import type { Repo } from './db';

/**
 * 示範資料：依照門市實際使用的週班表格式（一週 11 位夥伴、外派、外店支援、休息與工作分配）。
 * 人名與店名皆為虛構。
 */
const DEMO_EMPLOYEES = [
  { code: '10000011', hireDate: '2026-12-01', position: 'PT時薪人員', nameZh: '王立宏', nameEn: 'Leo', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000001', hireDate: '2019-01-14', position: '店副經理', nameZh: '林雅婷', nameEn: 'Grace', employmentType: 'FT', hourlyWage: null },
  { code: '10000006', hireDate: '2025-03-10', position: 'PT時薪人員', nameZh: '陳佳穎', nameEn: 'Vivian', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000004', hireDate: '2024-05-20', position: 'PT值班經理', nameZh: '吳承恩', nameEn: 'Ethan', employmentType: 'PT', hourlyWage: 205 },
  { code: '10000002', hireDate: '2023-02-24', position: 'PT值班經理', nameZh: '蔡宜庭', nameEn: 'Ivy', employmentType: 'PT', hourlyWage: 210 },
  { code: '10000003', hireDate: '2023-06-02', position: 'PT值班經理', nameZh: '謝欣怡', nameEn: 'Cindy', employmentType: 'PT', hourlyWage: 205 },
  { code: '10000009', hireDate: '2026-07-01', position: 'PT時薪人員', nameZh: '黃子晴', nameEn: 'Zoe', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000008', hireDate: '2026-02-18', position: 'PT時薪人員', nameZh: '劉冠宇', nameEn: 'Kevin', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000005', hireDate: '2024-09-09', position: 'PT值班經理', nameZh: '張詩涵', nameEn: 'Sandy', employmentType: 'PT', hourlyWage: 205 },
  { code: '10000007', hireDate: '2025-01-06', position: 'PT時薪人員', nameZh: '許志豪', nameEn: 'Ryan', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000010', hireDate: '2026-10-01', position: 'PT值班經理', nameZh: '周品妤', nameEn: 'Penny', employmentType: 'PT', hourlyWage: 205 },
] as const;

const ANY: DayAvailability = { kind: 'any', from: null, to: null };
const NONE: DayAvailability = { kind: 'none', from: null, to: null };
/** 每週固定可上班時間：off = 不能上班的星期（0 = 一），from / to = 其他天的時段 */
const week = (off: number[], from: number | null = null, to: number | null = null): DayAvailability[] =>
  [0, 1, 2, 3, 4, 5, 6].map((d) => (off.includes(d) ? NONE : from === null && to === null ? ANY : { kind: 'window', from, to }));

/** 示範用的自動排班設定（依序對應 DEMO_EMPLOYEES，依班表上的畫休與上班時段整理） */
const DEMO_AUTO: Partial<Employee>[] = [
  { canOpen: false, canClose: false, maxWeeklyHours: 12 }, // 新人，跟著 Grace 上班
  { skills: ['值班', '清帳', '訂貨'] },
  { canOpen: false, maxWeeklyHours: 16, availability: week([2, 5, 6], 13.5) },
  { skills: ['值班', '訂貨'], canClose: false, maxWeeklyHours: 16, availability: week([1, 4, 6], null, 16) },
  { skills: ['值班', '清帳', '訂貨'], maxWeeklyHours: 20, availability: week([3, 5]) },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20, availability: week([0, 3], 16) },
  { maxWeeklyHours: 12, availability: [...week([5], 17).slice(0, 6), ANY] },
  { canOpen: false, maxWeeklyHours: 16, availability: week([2, 3], 16) },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20, availability: week([0, 4, 5, 6], 14) },
  { maxWeeklyHours: 24, availability: week([5]) },
  { skills: ['值班', '清帳'], canOpen: false, maxWeeklyHours: 20, availability: week([5], 13.5) },
];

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
  { keyNote: KEY_NOTE, breakNote: 'Grace 14:00 休', tasks: 'Grace 訂甜甜圈／備品；Vivian 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Grace 14:00 休', tasks: 'Grace 訂甜甜圈／備品；Penny 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Ethan 14:00 休', tasks: 'Ethan 訂甜甜圈／備品；Cindy 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Grace 14:00 休', tasks: 'Grace 訂甜甜圈／備品；Sandy 換錢' },
  { keyNote: '', breakNote: 'Grace 17:30 休', tasks: 'Ivy 訂甜甜圈；Grace 換錢' },
  { keyNote: '', breakNote: 'Ethan 14:00 休、Amy 16:30 休', tasks: 'Ethan 訂甜甜圈；Grace 換錢' },
  { keyNote: KEY_NOTE, breakNote: 'Ivy 14:00 休、Zoe 16:30 休', tasks: 'Ivy 訂甜甜圈／備品；Penny 換錢' },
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
    const employees = DEMO_EMPLOYEES.map((e, i) =>
      repo.saveEmployee({
        ...e,
        storeId: store.id,
        active: true,
        sortOrder: i + 1,
        skills: [],
        canOpen: true,
        canClose: true,
        minWeeklyHours: null,
        maxWeeklyHours: null,
        maxDaysPerWeek: null,
        availability: null,
        ...DEMO_AUTO[i],
      }),
    );
    const id = (nameEn: string) => employees.find((e) => e.nameEn === nameEn)!.id;
    // 示範：Vivian 和 Cindy 不排在同一時段；新人 Leo 跟著 Grace 上班；Zoe 和 Cindy 一起休假
    repo.updateStore(store.id, store.name, {
      ...settings,
      auto: {
        ...settings.auto,
        conflicts: [{ a: id('Vivian'), b: id('Cindy') }],
        together: [{ a: id('Grace'), b: id('Leo') }],
        offTogether: [{ a: id('Zoe'), b: id('Cindy') }],
      },
    });
    const thisWeek = startOfWeek(todayLocal());
    // 上週和這週有班表；下週起留白，可以用「自動排班」試排
    for (const weekOffset of [-7, 0]) {
      const weekStart = addDays(thisWeek, weekOffset);
      repo.saveWeekMeta({ storeId: store.id, weekStart, revenueForecast: 185000, dutyManager: 'Grace', remarks: REMARKS });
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
        storeId: store.id, date: addDays(weekStart, 5), employeeId: null, guestName: 'Amy（中和店）', type: 'shift',
        start: 12.5, end: 20.5, breakHours: null, tag: '', location: '', training: false, note: '週末支援',
      });
      DAY_NOTES.forEach((note, day) => {
        repo.saveDayNote({ storeId: store.id, date: addDays(weekStart, day), ...note, earlyDuty: '', lateDuty: '' });
      });
    }
  });
}
