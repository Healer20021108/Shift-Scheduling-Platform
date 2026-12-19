import { addDays, startOfWeek, todayLocal } from '../shared/dates';
import { defaultSettings, type DayAvailability, type EntryInput, type SpecialDay } from '../shared/types';
import type { Repo } from './db';

// 虛構的星球主題門市。兩組各五人輪值，班次與可上班時段共用同一份規則。
const DEMO_STAFF = ['Orbit', 'Nova', 'Comet', 'Luna', 'Solar', 'Dust', 'Halo', 'Flare', 'Cosmo', 'Quasar'];
const TEAM_SIZE = DEMO_STAFF.length / 2;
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

type Cell = 'R' | 'A' | [number, number, Partial<Pick<EntryInput, 'tag' | 'location' | 'training'>>?];

// 每天兩人開店、兩人收店，另外安排午班和機動支援。
const LEAD: Cell[] = [[9, 16, { tag: '交班' }], [11, 18], [14, 21, { tag: '交班/清帳' }], 'A', 'R'];
const CREW: Cell[] = [[9, 14], 'R', [16, 21], 'A', 'A'];
function demoCell(index: number, day: number): Cell {
  const slot = (index + day) % TEAM_SIZE;
  if (index < TEAM_SIZE) return LEAD[slot];
  if (slot === 3 && day === 1) return [13, 16, { training: true }];
  if (slot === 3 && day === 3) return [12, 16, { location: '星環站' }];
  if (slot === 3 && day >= 5) return [12, 17];
  return CREW[slot];
}

function availability(cell: Cell): DayAvailability {
  if (cell === 'R') return { kind: 'none', from: null, to: null };
  if (cell !== 'A' && cell[0] === 16) return { kind: 'window', from: 15, to: null };
  return { kind: 'any', from: null, to: null };
}

const REMARKS = '本週主題為星際市集。閉店前請收好展示道具。';

function demoSettings() {
  const settings = defaultSettings();
  settings.businessHours = Array.from({ length: 7 }, () => ({ open: 10, close: 20, closed: false }));
  settings.minStaff = 2;
  settings.templates = [
    { name: '早班', start: 9, end: 16 },
    { name: '午班', start: 11, end: 18 },
    { name: '晚班', start: 14, end: 21 },
    { name: '早短', start: 9, end: 14 },
    { name: '晚短', start: 16, end: 21 },
  ];
  settings.auto = {
    ...settings.auto,
    openPrep: 1,
    closeAfter: 1,
    openCount: [2, 2, 2, 2, 2, 2, 2],
    closeCount: [2, 2, 2, 2, 2, 2, 2],
    openSkill: '訂貨',
    closeSkill: '清帳',
    leadSkill: '值班',
    peaks: [{ days: [5, 6], from: 12, to: 17, min: 3 }],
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
  const store = repo.createStore('星雲站（示範門市）', settings);

  repo.tx(() => {
    const employees = DEMO_STAFF.map((nameEn, i) =>
      repo.saveEmployee({
        code: '',
        nameZh: '',
        nameEn,
        hireDate: null,
        position: i < TEAM_SIZE ? '值班人員' : '服務人員',
        employmentType: i < TEAM_SIZE ? 'FT' : 'PT',
        hourlyWage: null,
        storeId: store.id,
        active: true,
        sortOrder: i + 1,
        skills: i < TEAM_SIZE ? ['值班', '訂貨', '清帳'] : [],
        canOpen: true,
        canClose: true,
        minWeeklyHours: null,
        maxWeeklyHours: i < TEAM_SIZE ? 40 : 24,
        maxDaysPerWeek: null,
        shiftPreference: 'normal',
      }),
    );
    const today = todayLocal();
    const thisWeek = startOfWeek(today);
    // 每位夥伴這週起四週的可上班時間（員工頁的月曆可以看到）
    for (let w = 0; w < AVAIL_WEEKS; w++) {
      employees.forEach((employee, ei) => {
        for (let d = 0; d < 7; d++) {
          const av = availability(demoCell(ei, d));
          if (av.kind === 'any') continue;
          repo.saveAvailability({ storeId: store.id, employeeId: employee.id, date: addDays(thisWeek, w * 7 + d), ...av });
        }
      });
    }
    for (const sp of demoSpecialDays(today)) repo.saveSpecialDay({ storeId: store.id, ...sp });
    // 上週和這週有班表；下週起留白，可以用「自動排班」試排
    for (const weekOffset of [-7, 0]) {
      const weekStart = addDays(thisWeek, weekOffset);
      repo.saveWeekMeta({ storeId: store.id, weekStart, revenueForecast: 200000, laborCostTarget: 45600, dutyManager: employees[0].nameEn, remarks: REMARKS });
      employees.forEach((employee, ei) => {
        for (let day = 0; day < 7; day++) {
          const cell = demoCell(ei, day);
          const date = addDays(weekStart, day);
          const base = { storeId: store.id, date, employeeId: employee.id, guestName: null, breakHours: null, tag: '', location: '', training: false, note: '' };
          if (cell === 'R' || cell === 'A') {
            repo.saveEntry({ ...base, type: cell === 'R' ? 'off_request' : 'off_assigned', start: null, end: null });
          } else {
            const [start, end, extra] = cell;
            repo.saveEntry({ ...base, type: 'shift', start, end, ...extra });
          }
        }
      });
      repo.saveEntry({
        storeId: store.id, date: addDays(weekStart, 5), employeeId: null, guestName: 'Meteor（星砂站）', type: 'shift',
        start: 11, end: 15, breakHours: null, tag: '', location: '', training: false, note: '週末支援',
      });
      for (let day = 0; day < 7; day++) {
        const opener = employees[(TEAM_SIZE - (day % TEAM_SIZE)) % TEAM_SIZE].nameEn;
        repo.saveDayNote({
          storeId: store.id, date: addDays(weekStart, day), earlyDuty: '', lateDuty: '',
          keyNote: day >= 5 ? '星際市集開放體驗' : '確認展示區照明',
          breakNote: `${opener} 12:00 休`, tasks: `${opener} 補充星圖卡`,
        });
      }
    }
  });
}
