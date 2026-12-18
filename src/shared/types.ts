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
  /** 能力項目，例如 值班、清帳 */
  skills: string[];
  /** 自動排班規則 */
  auto: AutoRules;
}

/** 某時段需要較多人力，例如平日午餐 11:30–14:00 至少 3 人 */
export interface PeakRule {
  /** 0 = 星期一 … 6 = 星期日 */
  days: number[];
  from: number;
  to: number;
  min: number;
}

/** 兩位員工（員工 id），用在「不能排在一起」「要一起上班」「要一起休假」 */
export interface EmployeePair {
  a: number;
  b: number;
}

export interface AutoRules {
  /** 開店前幾小時要到店準備 */
  openPrep: number;
  /** 打烊後還要留幾小時收店 */
  closeAfter: number;
  /** 星期一～日，開店需要幾個人 */
  openCount: number[];
  /** 星期一～日，收店需要幾個人 */
  closeCount: number[];
  /** 開店人員中至少一位要具備的能力（空字串 = 不限） */
  openSkill: string;
  /** 收店人員中至少一位要具備的能力 */
  closeSkill: string;
  /** 營業時間內每個時段都要有一位具備此能力的人（例如值班） */
  leadSkill: string;
  peaks: PeakRule[];
  /** 單一班最短 / 最長的班長（含休息） */
  minShiftHours: number;
  maxShiftHours: number;
  /** 每週最多上班天數（可在員工個別設定） */
  maxDaysPerWeek: number;
  ftMinHours: number;
  ftMaxHours: number;
  ptMaxHours: number;
  /** 不能排在同一時段 */
  conflicts: EmployeePair[];
  /** 要一起上班：同一天上班，而且上班時間重疊 */
  together: EmployeePair[];
  /** 要一起休假：休假日對齊 */
  offTogether: EmployeePair[];
}

/** any = 全天可以；none = 不能上班；window = 只能在 from～to 之間（null 代表不限） */
export type AvailabilityKind = 'any' | 'none' | 'window';

export interface DayAvailability {
  kind: AvailabilityKind;
  from: number | null;
  to: number | null;
}

/** 某位員工某一天的可上班時間；沒有設定的日子代表全天都可以 */
export interface Availability extends DayAvailability {
  storeId: number;
  employeeId: number;
  date: string;
}

/** 特殊日（過年過節、活動）：先標出來，需要多一點人力時可以設定人數 */
export interface SpecialDay {
  storeId: number;
  date: string;
  name: string;
  /** 需要較多人力的時段；null 代表從開店起／到打烊 */
  from: number | null;
  to: number | null;
  /** 這個時段至少幾人；null 代表只是標記，不改變人力需求 */
  minStaff: number | null;
  note: string;
}

export interface Store {
  id: number;
  name: string;
  settings: StoreSettings;
}

export type EmploymentType = 'FT' | 'PT';

/**
 * 自動排班的排班量：normal = 依給的班（可上班時數）按比例公平分配；
 * more = 班多（分配比例 2 倍，正職較願意加班）；less = 班少（0.5 倍，正職盡量不加班）
 */
export type ShiftPreference = 'more' | 'normal' | 'less';

export const SHIFT_PREFERENCE_LABEL: Record<ShiftPreference, string> = {
  more: '班多',
  normal: '一般',
  less: '班少',
};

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
  /** 具備的能力，例如 值班、清帳 */
  skills: string[];
  canOpen: boolean;
  canClose: boolean;
  /** null 代表使用門市預設（正職 / 兼職） */
  minWeeklyHours: number | null;
  maxWeeklyHours: number | null;
  maxDaysPerWeek: number | null;
  /** 自動排班時多給或少給班，預設 normal */
  shiftPreference: ShiftPreference;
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
  /** 有填代表到其他門市支援（例如「星環」） */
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
  /** 人力成本目標，手動填寫；null 代表用預估營業額 × 人力成本目標 % 自動計算 */
  laborCostTarget: number | null;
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
  specialDays: SpecialDay[];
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
    skills: ['值班', '清帳', '訂貨'],
    auto: defaultAutoRules(),
  };
}

export function defaultAutoRules(): AutoRules {
  return {
    openPrep: 1,
    closeAfter: 1,
    openCount: [2, 2, 2, 2, 2, 2, 2],
    closeCount: [2, 2, 2, 2, 2, 2, 2],
    openSkill: '',
    closeSkill: '',
    leadSkill: '',
    peaks: [{ days: [0, 1, 2, 3, 4, 5, 6], from: 11.5, to: 14, min: 3 }],
    minShiftHours: 4,
    maxShiftHours: 8.5,
    maxDaysPerWeek: 5,
    ftMinHours: 40,
    ftMaxHours: 48,
    ptMaxHours: 40,
    conflicts: [],
    together: [],
    offTogether: [],
  };
}

export const ALL_DAY: DayAvailability = { kind: 'any', from: null, to: null };

/** 補齊舊資料缺少的設定欄位 */
export function normalizeSettings(raw: Partial<StoreSettings> | null | undefined): StoreSettings {
  const d = defaultSettings();
  const s = { ...d, ...(raw ?? {}) };
  if (!Array.isArray(s.businessHours) || s.businessHours.length !== 7) s.businessHours = d.businessHours;
  if (!Array.isArray(s.templates)) s.templates = d.templates;
  if (!Array.isArray(s.tags)) s.tags = d.tags;
  if (!Array.isArray(s.positions)) s.positions = d.positions;
  if (!Array.isArray(s.skills)) s.skills = d.skills;
  const a = { ...d.auto, ...((raw?.auto as Partial<AutoRules> | undefined) ?? {}) };
  if (!Array.isArray(a.openCount) || a.openCount.length !== 7) a.openCount = d.auto.openCount;
  if (!Array.isArray(a.closeCount) || a.closeCount.length !== 7) a.closeCount = d.auto.closeCount;
  if (!Array.isArray(a.peaks)) a.peaks = d.auto.peaks;
  if (!Array.isArray(a.conflicts)) a.conflicts = [];
  if (!Array.isArray(a.together)) a.together = [];
  if (!Array.isArray(a.offTogether)) a.offTogether = [];
  s.auto = a;
  return s;
}
