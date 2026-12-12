import { addDays, startOfWeek, todayLocal } from '../shared/dates';
import { defaultSettings, type DayAvailability, type Employee, type EntryInput } from '../shared/types';
import type { Repo } from './db';

/** 示範資料：人名皆為虛構。 */
const DEMO_EMPLOYEES = [
  { code: '10000001', hireDate: '2019-01-14', position: '店副經理', nameZh: '林雅婷', nameEn: 'Grace', employmentType: 'FT', hourlyWage: null },
  { code: '10000002', hireDate: '2023-02-24', position: 'PT值班經理', nameZh: '陳佳穎', nameEn: 'Vivian', employmentType: 'PT', hourlyWage: 210 },
  { code: '10000003', hireDate: '2023-06-02', position: 'PT時薪人員', nameZh: '張詩涵', nameEn: 'Sandy', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000004', hireDate: '2025-07-01', position: 'PT值班經理', nameZh: '黃子晴', nameEn: 'Zoe', employmentType: 'PT', hourlyWage: 205 },
  { code: '10000005', hireDate: '2026-01-05', position: 'PT時薪人員', nameZh: '吳承恩', nameEn: 'Ethan', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000006', hireDate: '2026-01-08', position: 'PT時薪人員', nameZh: '蔡宜庭', nameEn: 'Ivy', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000007', hireDate: '2026-02-18', position: 'PT時薪人員', nameZh: '鄭雅文', nameEn: 'Wendy', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000008', hireDate: '2026-02-24', position: 'PT時薪人員', nameZh: '周品妤', nameEn: 'Penny', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000009', hireDate: '2026-10-01', position: 'PT時薪人員', nameZh: '謝欣怡', nameEn: 'Cindy', employmentType: 'PT', hourlyWage: 196 },
  { code: '10000010', hireDate: '2026-11-23', position: 'PT時薪人員', nameZh: '劉冠宇', nameEn: 'Kevin', employmentType: 'PT', hourlyWage: 196 },
] as const;

const evenings: DayAvailability[] = [0, 1, 2, 3, 4, 5, 6].map((d) => (d < 5 ? { kind: 'window', from: 17, to: null } : { kind: 'any', from: null, to: null }));
const mornings: DayAvailability[] = [0, 1, 2, 3, 4, 5, 6].map(() => ({ kind: 'window', from: null, to: 17 }));
const noTueWed: DayAvailability[] = [0, 1, 2, 3, 4, 5, 6].map((d) => (d === 1 || d === 2 ? { kind: 'none', from: null, to: null } : { kind: 'any', from: null, to: null }));

/** 示範用的自動排班設定（依序對應 DEMO_EMPLOYEES） */
const DEMO_AUTO: Partial<Employee>[] = [
  { skills: ['值班', '清帳', '訂貨'] },
  { skills: ['值班', '清帳'] },
  { skills: ['值班', '清帳'], minWeeklyHours: 20 },
  { skills: ['值班'], maxWeeklyHours: 24 },
  { skills: ['清帳'] },
  { skills: ['訂貨'], availability: mornings },
  { availability: noTueWed },
  { canOpen: false, maxWeeklyHours: 20, availability: evenings },
  { skills: ['清帳'] },
  { canOpen: false, canClose: false, maxWeeklyHours: 24 },
];

type Cell = null | 'R' | 'A' | [number, number, Partial<Pick<EntryInput, 'tag' | 'location' | 'training'>>?];

// 每列是一位員工的星期一到星期日；R = 夥伴畫休，A = 門市排休
const DEMO_WEEK: Cell[][] = [
  ['R', [9, 17.5], [9.5, 16.5], [9.5, 16], 'A', [12, 20.5], [8.5, 17]],
  [null, [9.5, 18], [16.5, 22.5, { tag: '交班' }], null, [9.5, 16], [16, 22.5, { tag: '交班/清帳' }], null],
  [null, null, [9, 16], [16, 22.5, { tag: '交班' }], [16, 22.5, { tag: '清帳' }], 'R', [8.5, 17]],
  [[9, 16], [18, 22.5, { tag: '交班' }], 'A', 'A', 'A', null, null],
  [[14, 22.5, { tag: '清帳' }], null, [16, 22.5], null, null, [14, 22.5], 'R'],
  [[10, 16], null, null, [9, 16, { tag: '訂貨' }], [9, 16], [8.5, 15], null],
  [[17, 22.5], null, 'R', null, [16, 22.5], [8.5, 16], null],
  [null, [15, 22.5], null, null, [18, 22.5], [16, 22.5], [14, 22.5, { tag: '交班/清帳' }]],
  [null, [14, 22.5, { tag: '清帳' }], [14, 22.5, { tag: '交班' }], [14, 22.5, { tag: '清帳' }], null, null, null],
  [null, [11, 17], null, [16, 22.5, { training: true }], [14, 20.5, { location: '板橋' }], null, [10, 16]],
];

const DAY_TASKS = ['Vivian 訂甜甜圈／備品；Ethan 換錢', 'Grace 訂甜甜圈；Penny 換錢', 'Grace 訂甜甜圈／備品；Cindy 換錢', 'Ivy 訂甜甜圈；Cindy 換錢', 'Vivian 訂甜甜圈；Sandy 換錢', 'Grace 訂甜甜圈；Ethan 換錢', 'Grace 訂甜甜圈／備品；Penny 換錢'];

export function seedIfEmpty(repo: Repo, withDemo: boolean): void {
  if (repo.listStores().length) return;
  const settings = defaultSettings();
  if (!withDemo) {
    repo.createStore('我的門市', settings);
    return;
  }
  settings.auto = { ...settings.auto, openSkill: '值班', closeSkill: '清帳', closeCount: [2, 2, 2, 2, 3, 3, 2] };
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
    // 示範：Ethan 和 Kevin 不排在同一時段；新人 Kevin 跟著 Grace 上班；Vivian 和 Cindy 一起休假
    repo.updateStore(store.id, store.name, {
      ...settings,
      auto: {
        ...settings.auto,
        conflicts: [{ a: employees[4].id, b: employees[9].id }],
        together: [{ a: employees[0].id, b: employees[9].id }],
        offTogether: [{ a: employees[1].id, b: employees[8].id }],
      },
    });
    const thisWeek = startOfWeek(todayLocal());
    // 上週和這週有班表；下週起留白，可以用「自動排班」試排
    for (const weekOffset of [-7, 0]) {
      const weekStart = addDays(thisWeek, weekOffset);
      repo.saveWeekMeta({ storeId: store.id, weekStart, revenueForecast: 185000, dutyManager: 'Grace', remarks: '早、晚班記得使用交接表，確認該班自己要完成的事項。' });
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
        storeId: store.id, date: addDays(weekStart, 6), employeeId: null, guestName: 'Amy（中和店）', type: 'shift',
        start: 14, end: 22.5, breakHours: null, tag: '', location: '', training: false, note: '週末支援',
      });
      DAY_TASKS.forEach((tasks, day) => {
        repo.saveDayNote({
          storeId: store.id,
          date: addDays(weekStart, day),
          keyNote: day === 1 ? '新品上市，早班提早備料' : '',
          breakNote: day === 1 ? 'Grace 14:00 休息' : '',
          tasks,
          earlyDuty: '',
          lateDuty: '',
        });
      });
    }
  });
}
