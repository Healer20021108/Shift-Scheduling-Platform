import {
  normalizeSettings,
  type Availability,
  type DayNote,
  type Employee,
  type Entry,
  type EntryInput,
  type MonthMeta,
  type SpecialDay,
  type Store,
  type StoreSettings,
  type WeekMeta,
} from '../shared/types';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  settings TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  code TEXT NOT NULL DEFAULT '',
  name_zh TEXT NOT NULL DEFAULT '',
  name_en TEXT NOT NULL DEFAULT '',
  hire_date TEXT,
  position TEXT NOT NULL DEFAULT '',
  employment_type TEXT NOT NULL DEFAULT 'PT',
  hourly_wage REAL,
  active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  employee_id INTEGER REFERENCES employees(id) ON DELETE CASCADE,
  guest_name TEXT,
  type TEXT NOT NULL,
  start_time REAL,
  end_time REAL,
  break_hours REAL,
  tag TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  training INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS entries_employee_date ON entries(employee_id, date) WHERE employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS entries_store_date ON entries(store_id, date);
CREATE TABLE IF NOT EXISTS day_notes (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  key_note TEXT NOT NULL DEFAULT '',
  break_note TEXT NOT NULL DEFAULT '',
  tasks TEXT NOT NULL DEFAULT '',
  early_duty TEXT NOT NULL DEFAULT '',
  late_duty TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, date)
);
CREATE TABLE IF NOT EXISTS week_meta (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  week_start TEXT NOT NULL,
  revenue_forecast REAL,
  labor_cost_target REAL,
  duty_manager TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, week_start)
);
CREATE TABLE IF NOT EXISTS availability (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  from_time REAL,
  to_time REAL,
  PRIMARY KEY (employee_id, date)
);
CREATE INDEX IF NOT EXISTS availability_store_date ON availability(store_id, date);
CREATE TABLE IF NOT EXISTS special_days (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  from_time REAL,
  to_time REAL,
  min_staff INTEGER,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (store_id, date)
);
CREATE TABLE IF NOT EXISTS month_meta (
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  month TEXT NOT NULL,
  ft_hours REAL,
  ft_off_days INTEGER,
  PRIMARY KEY (store_id, month)
);
`;

/** 舊版資料庫缺少的欄位，啟動時自動補上 */
const EMPLOYEE_COLUMNS: [string, string][] = [
  ['skills', "TEXT NOT NULL DEFAULT '[]'"],
  ['can_open', 'INTEGER NOT NULL DEFAULT 1'],
  ['can_close', 'INTEGER NOT NULL DEFAULT 1'],
  ['min_weekly_hours', 'REAL'],
  ['max_weekly_hours', 'REAL'],
  ['max_days_per_week', 'INTEGER'],
  ['shift_preference', "TEXT NOT NULL DEFAULT 'normal'"],
];

type Row = Record<string, unknown>;

export type SqlValue = null | number | bigint | string | Uint8Array;

/**
 * 用到的 SQLite 功能。伺服器用 node:sqlite（見 sqlite.ts），
 * 瀏覽器試用版用 sql.js（見 client/local/sqljs.ts），兩邊都符合這個介面。
 */
export interface SqlDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  /** 有的環境不能用 BEGIN／COMMIT（Cloudflare Durable Objects），由它自己提供交易 */
  transaction?<T>(fn: () => T): T;
}

/** 參數可以是依序的 ? 參數，或一個物件對應 $name 參數（物件的 key 不含 $） */
export interface SqlStatement {
  all(...params: SqlValue[]): unknown[];
  all(named: Record<string, SqlValue>, ...params: SqlValue[]): unknown[];
  get(...params: SqlValue[]): unknown;
  get(named: Record<string, SqlValue>, ...params: SqlValue[]): unknown;
  run(...params: SqlValue[]): { lastInsertRowid: number | bigint };
  run(named: Record<string, SqlValue>, ...params: SqlValue[]): { lastInsertRowid: number | bigint };
}

const parseJson = <T,>(v: unknown, fallback: T): T => {
  if (typeof v !== 'string' || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
};
const optNumber = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const toStore = (r: Row): Store => ({
  id: Number(r.id),
  name: String(r.name),
  settings: normalizeSettings(JSON.parse(String(r.settings))),
});

const toEmployee = (r: Row): Employee => ({
  id: Number(r.id),
  storeId: Number(r.store_id),
  code: String(r.code),
  nameZh: String(r.name_zh),
  nameEn: String(r.name_en),
  hireDate: (r.hire_date as string | null) ?? null,
  position: String(r.position),
  employmentType: r.employment_type === 'FT' ? 'FT' : 'PT',
  hourlyWage: r.hourly_wage === null ? null : Number(r.hourly_wage),
  active: Number(r.active) === 1,
  sortOrder: Number(r.sort_order),
  skills: parseJson<string[]>(r.skills, []),
  canOpen: Number(r.can_open) !== 0,
  canClose: Number(r.can_close) !== 0,
  minWeeklyHours: optNumber(r.min_weekly_hours),
  maxWeeklyHours: optNumber(r.max_weekly_hours),
  maxDaysPerWeek: optNumber(r.max_days_per_week),
  shiftPreference: r.shift_preference === 'more' || r.shift_preference === 'less' ? r.shift_preference : 'normal',
});

const toSpecialDay = (r: Row): SpecialDay => ({
  storeId: Number(r.store_id),
  date: String(r.date),
  name: String(r.name),
  from: optNumber(r.from_time),
  to: optNumber(r.to_time),
  minStaff: optNumber(r.min_staff),
  note: String(r.note),
});

const toAvailability = (r: Row): Availability => ({
  storeId: Number(r.store_id),
  employeeId: Number(r.employee_id),
  date: String(r.date),
  kind: r.kind as Availability['kind'],
  from: optNumber(r.from_time),
  to: optNumber(r.to_time),
});

const toEntry = (r: Row): Entry => ({
  id: Number(r.id),
  storeId: Number(r.store_id),
  date: String(r.date),
  employeeId: r.employee_id === null ? null : Number(r.employee_id),
  guestName: (r.guest_name as string | null) ?? null,
  type: r.type as Entry['type'],
  start: r.start_time === null ? null : Number(r.start_time),
  end: r.end_time === null ? null : Number(r.end_time),
  breakHours: r.break_hours === null ? null : Number(r.break_hours),
  tag: String(r.tag),
  location: String(r.location),
  training: Number(r.training) === 1,
  note: String(r.note),
});

const toDayNote = (r: Row): DayNote => ({
  storeId: Number(r.store_id),
  date: String(r.date),
  keyNote: String(r.key_note),
  breakNote: String(r.break_note),
  tasks: String(r.tasks),
  earlyDuty: String(r.early_duty),
  lateDuty: String(r.late_duty),
});

export type Repo = ReturnType<typeof createRepo>;

const PAIR_KEYS = ['conflicts', 'together', 'offTogether'] as const;

/** 搭配只屬於原門市。停用員工仍屬於該店，重新啟用時可以沿用。 */
function filterEmployeePairs(db: SqlDatabase, settings: StoreSettings, storeId?: number): StoreSettings {
  const rules = settings.auto;
  if (!PAIR_KEYS.some((key) => rules[key].length)) return settings;
  const rows = storeId === undefined ? [] : (db.prepare('SELECT id FROM employees WHERE store_id = ?').all(storeId) as Row[]);
  const ids = new Set(rows.map((r) => Number(r.id)));
  const auto = { ...rules };
  let changed = false;
  for (const key of PAIR_KEYS) {
    auto[key] = rules[key].filter((p) => p && p.a !== p.b && ids.has(p.a) && ids.has(p.b));
    if (auto[key].length !== rules[key].length) changed = true;
  }
  return changed ? { ...settings, auto } : settings;
}

function cleanStoredPairs(db: SqlDatabase, store: Store) {
  const settings = filterEmployeePairs(db, store.settings, store.id);
  if (settings !== store.settings) {
    db.prepare('UPDATE stores SET settings = ? WHERE id = ?').run(JSON.stringify(settings), store.id);
  }
}

function addMissingColumns(db: SqlDatabase, table: string, columns: readonly (readonly [string, string])[]) {
  const existing = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).map((r) => String(r.name)));
  for (const [name, type] of columns) {
    if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  }
}

/** 建立資料表，並補上舊版資料庫缺少的欄位 */
export function initDatabase<T extends SqlDatabase>(db: T): T {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  addMissingColumns(db, 'employees', EMPLOYEE_COLUMNS);
  addMissingColumns(db, 'week_meta', [['labor_cost_target', 'REAL']]);
  // 舊版備份可能留有已刪除員工的搭配。要在 SQLite 重新分配相同 id 前清理。
  for (const row of db.prepare('SELECT * FROM stores').all() as Row[]) cleanStoredPairs(db, toStore(row));
  return db;
}

export function createRepo(db: SqlDatabase) {
  function tx<T>(fn: () => T): T {
    if (db.transaction) return db.transaction(fn);
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const entryParams = (e: EntryInput) => ({
    store_id: e.storeId,
    date: e.date,
    employee_id: e.employeeId,
    guest_name: e.guestName,
    type: e.type,
    start_time: e.start,
    end_time: e.end,
    break_hours: e.breakHours,
    tag: e.tag,
    location: e.location,
    training: e.training ? 1 : 0,
    note: e.note,
  });

  const repo = {
    tx,

    // ---------- 門市 ----------
    listStores(): Store[] {
      return (db.prepare('SELECT * FROM stores ORDER BY id').all() as Row[]).map(toStore);
    },
    getStore(id: number): Store | null {
      const r = db.prepare('SELECT * FROM stores WHERE id = ?').get(id) as Row | undefined;
      return r ? toStore(r) : null;
    },
    createStore(name: string, settings: StoreSettings): Store {
      const filtered = filterEmployeePairs(db, settings);
      const res = db.prepare('INSERT INTO stores (name, settings) VALUES (?, ?)').run(name, JSON.stringify(filtered));
      return repo.getStore(Number(res.lastInsertRowid)) as Store;
    },
    updateStore(id: number, name: string, settings: StoreSettings): Store | null {
      const filtered = filterEmployeePairs(db, settings, id);
      db.prepare('UPDATE stores SET name = ?, settings = ? WHERE id = ?').run(name, JSON.stringify(filtered), id);
      return repo.getStore(id);
    },
    deleteStore(id: number): void {
      db.prepare('DELETE FROM stores WHERE id = ?').run(id);
    },

    // ---------- 員工 ----------
    listEmployees(storeId: number, includeInactive: boolean): Employee[] {
      const sql = `SELECT * FROM employees WHERE store_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY sort_order, id`;
      return (db.prepare(sql).all(storeId) as Row[]).map(toEmployee);
    },
    getEmployee(id: number): Employee | null {
      const r = db.prepare('SELECT * FROM employees WHERE id = ?').get(id) as Row | undefined;
      return r ? toEmployee(r) : null;
    },
    saveEmployee(e: Omit<Employee, 'id'> & { id?: number }): Employee {
      const p = {
        store_id: e.storeId,
        code: e.code,
        name_zh: e.nameZh,
        name_en: e.nameEn,
        hire_date: e.hireDate,
        position: e.position,
        employment_type: e.employmentType,
        hourly_wage: e.hourlyWage,
        active: e.active ? 1 : 0,
        sort_order: e.sortOrder,
        skills: JSON.stringify(e.skills),
        can_open: e.canOpen ? 1 : 0,
        can_close: e.canClose ? 1 : 0,
        min_weekly_hours: e.minWeeklyHours,
        max_weekly_hours: e.maxWeeklyHours,
        max_days_per_week: e.maxDaysPerWeek,
        shift_preference: e.shiftPreference,
      };
      if (e.id) {
        db.prepare(
          `UPDATE employees SET store_id = $store_id, code = $code, name_zh = $name_zh, name_en = $name_en,
           hire_date = $hire_date, position = $position, employment_type = $employment_type,
           hourly_wage = $hourly_wage, active = $active, sort_order = $sort_order, skills = $skills,
           can_open = $can_open, can_close = $can_close, min_weekly_hours = $min_weekly_hours,
           max_weekly_hours = $max_weekly_hours, max_days_per_week = $max_days_per_week,
           shift_preference = $shift_preference WHERE id = $id`,
        ).run({ ...p, id: e.id });
        return repo.getEmployee(e.id) as Employee;
      }
      const res = db
        .prepare(
          `INSERT INTO employees (store_id, code, name_zh, name_en, hire_date, position, employment_type, hourly_wage, active,
             sort_order, skills, can_open, can_close, min_weekly_hours, max_weekly_hours, max_days_per_week, shift_preference)
           VALUES ($store_id, $code, $name_zh, $name_en, $hire_date, $position, $employment_type, $hourly_wage, $active,
             $sort_order, $skills, $can_open, $can_close, $min_weekly_hours, $max_weekly_hours, $max_days_per_week, $shift_preference)`,
        )
        .run(p);
      return repo.getEmployee(Number(res.lastInsertRowid)) as Employee;
    },
    saveEmployees(list: (Omit<Employee, 'id'> & { id: number })[]): Employee[] {
      return tx(() => list.map((e) => repo.saveEmployee(e)));
    },
    nextSortOrder(storeId: number): number {
      const r = db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM employees WHERE store_id = ?').get(storeId) as Row;
      return Number(r.n);
    },
    reorderEmployees(storeId: number, ids: number[]): void {
      tx(() => {
        const stmt = db.prepare('UPDATE employees SET sort_order = ? WHERE id = ? AND store_id = ?');
        ids.forEach((id, i) => stmt.run(i + 1, id, storeId));
      });
    },
    deleteEmployee(id: number): void {
      tx(() => {
        const employee = repo.getEmployee(id);
        if (!employee) return;
        db.prepare('DELETE FROM employees WHERE id = ?').run(id);
        const store = repo.getStore(employee.storeId);
        if (store) cleanStoredPairs(db, store);
      });
    },

    // ---------- 班表 ----------
    listEntries(storeId: number, from: string, to: string): Entry[] {
      return (
        db.prepare('SELECT * FROM entries WHERE store_id = ? AND date BETWEEN ? AND ? ORDER BY date, id').all(storeId, from, to) as Row[]
      ).map(toEntry);
    },
    getEntry(id: number): Entry | null {
      const r = db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as Row | undefined;
      return r ? toEntry(r) : null;
    },
    findEmployeeEntry(employeeId: number, date: string): Entry | null {
      const r = db.prepare('SELECT * FROM entries WHERE employee_id = ? AND date = ?').get(employeeId, date) as Row | undefined;
      return r ? toEntry(r) : null;
    },
    /** 有 id 就更新；本店員工同一天只會有一筆，已存在就覆寫 */
    saveEntry(e: EntryInput): Entry {
      let id = e.id;
      if (!id && e.employeeId !== null) id = repo.findEmployeeEntry(e.employeeId, e.date)?.id;
      if (id) {
        db.prepare(
          `UPDATE entries SET store_id = $store_id, date = $date, employee_id = $employee_id, guest_name = $guest_name,
           type = $type, start_time = $start_time, end_time = $end_time, break_hours = $break_hours, tag = $tag,
           location = $location, training = $training, note = $note WHERE id = $id`,
        ).run({ ...entryParams(e), id });
        return repo.getEntry(id) as Entry;
      }
      const res = db
        .prepare(
          `INSERT INTO entries (store_id, date, employee_id, guest_name, type, start_time, end_time, break_hours, tag, location, training, note)
           VALUES ($store_id, $date, $employee_id, $guest_name, $type, $start_time, $end_time, $break_hours, $tag, $location, $training, $note)`,
        )
        .run(entryParams(e));
      return repo.getEntry(Number(res.lastInsertRowid)) as Entry;
    },
    deleteEntry(id: number): void {
      db.prepare('DELETE FROM entries WHERE id = ?').run(id);
    },
    deleteEntries(storeId: number, from: string, to: string): void {
      db.prepare('DELETE FROM entries WHERE store_id = ? AND date BETWEEN ? AND ?').run(storeId, from, to);
    },

    // ---------- 可上班時間 ----------
    listAvailability(storeId: number, from: string, to: string): Availability[] {
      return (
        db.prepare('SELECT * FROM availability WHERE store_id = ? AND date BETWEEN ? AND ? ORDER BY date').all(storeId, from, to) as Row[]
      ).map(toAvailability);
    },
    saveAvailability(a: Availability): Availability {
      db.prepare(
        `INSERT INTO availability (store_id, employee_id, date, kind, from_time, to_time) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (employee_id, date) DO UPDATE SET store_id = excluded.store_id, kind = excluded.kind,
           from_time = excluded.from_time, to_time = excluded.to_time`,
      ).run(a.storeId, a.employeeId, a.date, a.kind, a.from, a.to);
      return a;
    },
    deleteAvailability(employeeId: number, date: string): void {
      db.prepare('DELETE FROM availability WHERE employee_id = ? AND date = ?').run(employeeId, date);
    },

    // ---------- 特殊日 ----------
    listSpecialDays(storeId: number, from: string, to: string): SpecialDay[] {
      return (
        db.prepare('SELECT * FROM special_days WHERE store_id = ? AND date BETWEEN ? AND ? ORDER BY date').all(storeId, from, to) as Row[]
      ).map(toSpecialDay);
    },
    saveSpecialDay(d: SpecialDay): SpecialDay {
      db.prepare(
        `INSERT INTO special_days (store_id, date, name, from_time, to_time, min_staff, note) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (store_id, date) DO UPDATE SET name = excluded.name, from_time = excluded.from_time,
           to_time = excluded.to_time, min_staff = excluded.min_staff, note = excluded.note`,
      ).run(d.storeId, d.date, d.name, d.from, d.to, d.minStaff, d.note);
      return d;
    },
    deleteSpecialDay(storeId: number, date: string): void {
      db.prepare('DELETE FROM special_days WHERE store_id = ? AND date = ?').run(storeId, date);
    },

    // ---------- 每日備註 ----------
    listDayNotes(storeId: number, from: string, to: string): DayNote[] {
      return (
        db.prepare('SELECT * FROM day_notes WHERE store_id = ? AND date BETWEEN ? AND ? ORDER BY date').all(storeId, from, to) as Row[]
      ).map(toDayNote);
    },
    saveDayNote(n: DayNote): DayNote {
      db.prepare(
        `INSERT INTO day_notes (store_id, date, key_note, break_note, tasks, early_duty, late_duty)
         VALUES ($store_id, $date, $key_note, $break_note, $tasks, $early_duty, $late_duty)
         ON CONFLICT (store_id, date) DO UPDATE SET key_note = excluded.key_note, break_note = excluded.break_note,
           tasks = excluded.tasks, early_duty = excluded.early_duty, late_duty = excluded.late_duty`,
      ).run({
        store_id: n.storeId,
        date: n.date,
        key_note: n.keyNote,
        break_note: n.breakNote,
        tasks: n.tasks,
        early_duty: n.earlyDuty,
        late_duty: n.lateDuty,
      });
      return n;
    },

    // ---------- 週 / 月設定 ----------
    getWeekMeta(storeId: number, weekStart: string): WeekMeta {
      const r = db.prepare('SELECT * FROM week_meta WHERE store_id = ? AND week_start = ?').get(storeId, weekStart) as Row | undefined;
      return {
        storeId,
        weekStart,
        revenueForecast: r && r.revenue_forecast !== null ? Number(r.revenue_forecast) : null,
        laborCostTarget: r && r.labor_cost_target !== null && r.labor_cost_target !== undefined ? Number(r.labor_cost_target) : null,
        dutyManager: r ? String(r.duty_manager) : '',
        remarks: r ? String(r.remarks) : '',
      };
    },
    saveWeekMeta(m: WeekMeta): WeekMeta {
      db.prepare(
        `INSERT INTO week_meta (store_id, week_start, revenue_forecast, labor_cost_target, duty_manager, remarks) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (store_id, week_start) DO UPDATE SET revenue_forecast = excluded.revenue_forecast,
           labor_cost_target = excluded.labor_cost_target, duty_manager = excluded.duty_manager, remarks = excluded.remarks`,
      ).run(m.storeId, m.weekStart, m.revenueForecast, m.laborCostTarget, m.dutyManager, m.remarks);
      return m;
    },
    getMonthMeta(storeId: number, month: string): MonthMeta {
      const r = db.prepare('SELECT * FROM month_meta WHERE store_id = ? AND month = ?').get(storeId, month) as Row | undefined;
      return {
        storeId,
        month,
        ftHours: r && r.ft_hours !== null ? Number(r.ft_hours) : null,
        ftOffDays: r && r.ft_off_days !== null ? Number(r.ft_off_days) : null,
      };
    },
    saveMonthMeta(m: MonthMeta): MonthMeta {
      db.prepare(
        `INSERT INTO month_meta (store_id, month, ft_hours, ft_off_days) VALUES (?, ?, ?, ?)
         ON CONFLICT (store_id, month) DO UPDATE SET ft_hours = excluded.ft_hours, ft_off_days = excluded.ft_off_days`,
      ).run(m.storeId, m.month, m.ftHours, m.ftOffDays);
      return m;
    },
  };
  return repo;
}
