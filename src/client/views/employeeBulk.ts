import { isValidDate } from '../../shared/dates';
import type { Employee, EmploymentType, ShiftPreference, StoreSettings } from '../../shared/types';
import { employeeInputs } from './employeeInputs';

/** 大量編輯中一位員工的草稿；數字欄位保留輸入文字，方便顯示錯誤 */
export interface BulkRow {
  id: number;
  nameZh: string;
  nameEn: string;
  code: string;
  position: string;
  employmentType: EmploymentType;
  hireDate: string;
  canOpen: boolean;
  canClose: boolean;
  skills: string[];
  wage: string;
  minH: string;
  maxH: string;
  maxD: string;
  shiftPreference: ShiftPreference;
}

export type BulkField = Exclude<keyof BulkRow, 'id'>;

export const FIELD_LABEL: Record<BulkField, string> = {
  nameZh: '中文姓名',
  nameEn: '英文名',
  code: '員工編號',
  position: '職級',
  employmentType: '類型',
  hireDate: '到職日',
  canOpen: '可以開店',
  canClose: '可以收店',
  skills: '能力',
  wage: '時薪',
  minH: '每週最低工時',
  maxH: '每週最高工時',
  maxD: '每週最多天數',
  shiftPreference: '排班量',
};

const numText = (n: number | null) => (n === null ? '' : String(n));

export function toRow(e: Employee): BulkRow {
  return {
    id: e.id,
    nameZh: e.nameZh,
    nameEn: e.nameEn,
    code: e.code,
    position: e.position,
    employmentType: e.employmentType,
    hireDate: e.hireDate ?? '',
    canOpen: e.canOpen,
    canClose: e.canClose,
    skills: [...e.skills],
    wage: numText(e.hourlyWage),
    minH: numText(e.minWeeklyHours),
    maxH: numText(e.maxWeeklyHours),
    maxD: numText(e.maxDaysPerWeek),
    shiftPreference: e.shiftPreference,
  };
}

const sameSkills = (a: string[], b: string[]) => a.length === b.length && a.every((s) => b.includes(s));

/** 和原本資料不同的欄位；數字比較數值，所以「40」改成「40.0」不算修改 */
export function changedFields(row: BulkRow, original: BulkRow): BulkField[] {
  return (Object.keys(FIELD_LABEL) as BulkField[]).filter((f) => {
    if (f === 'skills') return !sameSkills(row.skills, original.skills);
    if (f === 'wage' || f === 'minH' || f === 'maxH' || f === 'maxD') {
      const a = row[f].trim();
      const b = original[f].trim();
      return a !== b && !(a !== '' && b !== '' && Number(a) === Number(b));
    }
    return typeof row[f] === 'string' ? (row[f] as string).trim() !== (original[f] as string).trim() : row[f] !== original[f];
  });
}

export type RowErrors = Partial<Record<BulkField, string>>;

/** 檢查一位員工；沒有錯誤時回傳要送出的資料 */
export function checkRow(row: BulkRow, settings: StoreSettings) {
  const { values, errors: numErrors } = employeeInputs(
    { wage: row.wage, minH: row.minH, maxH: row.maxH, maxD: row.maxD },
    row.employmentType,
    settings,
  );
  const errors: RowErrors = {};
  if (!row.nameZh.trim() && !row.nameEn.trim()) errors.nameZh = '請輸入中文或英文姓名';
  if (row.hireDate && !isValidDate(row.hireDate)) errors.hireDate = '到職日格式不正確';
  if (numErrors.wage) errors.wage = numErrors.wage;
  if (numErrors.minH) errors.minH = numErrors.minH;
  if (numErrors.maxH) errors.maxH = numErrors.maxH;
  if (numErrors.maxD) errors.maxD = numErrors.maxD;
  if (Object.keys(errors).length || !values) return { payload: null, errors };
  return {
    errors,
    payload: {
      id: row.id,
      nameZh: row.nameZh.trim(),
      nameEn: row.nameEn.trim(),
      code: row.code.trim(),
      position: row.position.trim(),
      employmentType: row.employmentType,
      hireDate: row.hireDate || null,
      canOpen: row.canOpen,
      canClose: row.canClose,
      skills: row.skills,
      shiftPreference: row.shiftPreference,
      ...values,
    } satisfies Partial<Employee> & { id: number },
  };
}

/** 勾選多位員工後，一次把同一個設定套用到他們身上 */
export type BatchAction =
  | { field: 'employmentType'; value: EmploymentType }
  | { field: 'canOpen' | 'canClose'; value: boolean }
  | { field: 'shiftPreference'; value: ShiftPreference }
  | { field: 'addSkill' | 'removeSkill'; value: string }
  | { field: 'position' | 'wage' | 'minH' | 'maxH' | 'maxD'; value: string };

export function applyBatch(rows: BulkRow[], ids: ReadonlySet<number>, action: BatchAction): BulkRow[] {
  return rows.map((r) => {
    if (!ids.has(r.id)) return r;
    switch (action.field) {
      case 'addSkill':
        return r.skills.includes(action.value) ? r : { ...r, skills: [...r.skills, action.value] };
      case 'removeSkill':
        return { ...r, skills: r.skills.filter((s) => s !== action.value) };
      default:
        return { ...r, [action.field]: action.value };
    }
  });
}
