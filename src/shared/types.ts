/** shift=上班；off_request=夥伴畫休；off_assigned=門市排休；leave=請假 */
export type EntryType = 'shift' | 'off_request' | 'off_assigned' | 'leave';

export const ENTRY_TYPE_LABEL: Record<EntryType, string> = {
  shift: '上班',
  off_request: '夥伴畫休',
  off_assigned: '門市排休',
  leave: '請假',
};

/** 時間以「小時小數」表示，例如 9.5 = 09:30、22.5 = 22:30（與紙本班表相同）。 */
export interface BusinessHours {
  open: number;
  close: number;
  closed: boolean;
}

export interface ShiftTemplate {
  name: string;
  start: number;
  end: number;
}

export interface StoreSettings {
  /** 索引 0 = 星期一 … 6 = 星期日 */
  businessHours: BusinessHours[];
  /** 人力成本占營業額目標（%） */
  laborPctTarget: number;
  /** 平均時薪 */
  avgWage: number;
  /** 班長超過此時數就扣休息 */
  breakThreshold: number;
  /** 休息時數 */
  breakLength: number;
  templates: ShiftTemplate[];
  /** 班別標記，例如 交班、清帳 */
  tags: string[];
  /** 職級，排越前面越資深（用於自動建議值班人員） */
  positions: string[];
  /** 正職每月預設工時與休假天數 */
  ftMonthlyHours: number;
  ftMonthlyOffDays: number;
  /** 每個時段最少人力，低於此數會提醒 */
  minStaff: number;
}

export interface Store {
  id: number;
  name: string;
  settings: StoreSettings;
}

export type EmploymentType = 'FT' | 'PT';

export interface Employee {
  id: number;
  storeId: number;
  code: string;
  nameZh: string;
  nameEn: string;
  hireDate: string | null;
  position: string;
  employmentType: EmploymentType;
  hourlyWage: number | null;
  active: boolean;
  sortOrder: number;
}

export interface Entry {
  id: number;
  storeId: number;
  date: string;
  /** 本店員工；外店支援人員則為 null，並填 guestName */
  employeeId: number | null;
  guestName: string | null;
  type: EntryType;
  start: number | null;
  end: number | null;
  /** null 代表依門市規則自動計算 */
  breakHours: number | null;
  tag: string;
  /** 有填代表到其他門市支援（例如「新光」） */
  location: string;
  training: boolean;
  note: string;
}

export type EntryInput = Omit<Entry, 'id'> & { id?: number };

export interface DayNote {
  storeId: number;
  date: string;
  keyNote: string;
  breakNote: string;
  tasks: string;
  earlyDuty: string;
  lateDuty: string;
}

export interface WeekMeta {
  storeId: number;
  weekStart: string;
  revenueForecast: number | null;
  dutyManager: string;
  remarks: string;
}

export interface MonthMeta {
  storeId: number;
  month: string;
  ftHours: number | null;
  ftOffDays: number | null;
}

export interface ScheduleData {
  entries: Entry[];
  dayNotes: DayNote[];
}

export function defaultSettings(): StoreSettings {
  const weekday = { open: 10, close: 21.5, closed: false };
  const weekend = { open: 10, close: 22, closed: false };
  return {
    businessHours: [weekday, weekday, weekday, weekday, weekend, weekend, weekend].map((h) => ({ ...h })),
    laborPctTarget: 18,
    avgWage: 190,
    breakThreshold: 4.5,
    breakLength: 0.5,
    templates: [
      { name: '早班', start: 9, end: 17.5 },
      { name: '中班', start: 12, end: 20.5 },
      { name: '晚班', start: 14, end: 22.5 },
      { name: '晚短', start: 16, end: 22.5 },
      { name: '打烊', start: 18, end: 22.5 },
    ],
    tags: ['交班', '清帳', '交班/清帳', '開店', '打烊', '訂貨'],
    positions: ['店經理', '店副經理', '正職人員', 'PT值班經理', 'PT時薪人員'],
    ftMonthlyHours: 176,
    ftMonthlyOffDays: 9,
    minStaff: 2,
  };
}

/** 補齊舊資料缺少的設定欄位 */
export function normalizeSettings(raw: Partial<StoreSettings> | null | undefined): StoreSettings {
  const d = defaultSettings();
  const s = { ...d, ...(raw ?? {}) };
  if (!Array.isArray(s.businessHours) || s.businessHours.length !== 7) s.businessHours = d.businessHours;
  if (!Array.isArray(s.templates)) s.templates = d.templates;
  if (!Array.isArray(s.tags)) s.tags = d.tags;
  if (!Array.isArray(s.positions)) s.positions = d.positions;
  return s;
}
