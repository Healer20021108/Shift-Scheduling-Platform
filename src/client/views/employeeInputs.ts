import { employeeLimits, MAX_CONSECUTIVE } from '../../shared/autoschedule';
import { autoBreak } from '../../shared/calc';
import type { EmploymentType, StoreSettings } from '../../shared/types';

function optionalNumber(text: string) {
  const value = text.trim();
  if (!value) return null;
  // 只接受十進位數字，避免無效輸入變成 NaN 後被 JSON 存成 null（門市預設）。
  return /^(?:\d+\.?\d*|\.\d+)$/.test(value) ? Number(value) : NaN;
}

export function employeeInputs(
  fields: { wage: string; minH: string; maxH: string; maxD: string },
  employmentType: EmploymentType,
  settings: StoreSettings,
) {
  const hourlyWage = optionalNumber(fields.wage);
  const minWeeklyHours = optionalNumber(fields.minH);
  const maxWeeklyHours = optionalNumber(fields.maxH);
  const maxDaysPerWeek = optionalNumber(fields.maxD);
  const values = { hourlyWage, minWeeklyHours, maxWeeklyHours, maxDaysPerWeek };
  const errors: Partial<Record<keyof typeof fields, string>> = {};
  if (hourlyWage !== null && !Number.isFinite(hourlyWage)) errors.wage = '時薪請填 0 以上的數字';
  if (minWeeklyHours !== null && (!Number.isFinite(minWeeklyHours) || minWeeklyHours > 84)) errors.minH = '最低工時請填 0～84 小時';
  if (maxWeeklyHours !== null && (!Number.isFinite(maxWeeklyHours) || maxWeeklyHours > 84)) errors.maxH = '最高工時請填 0～84 小時';
  if (maxDaysPerWeek !== null && (!Number.isInteger(maxDaysPerWeek) || maxDaysPerWeek > 7)) errors.maxD = '天數請填 0～7 的整數';
  if (!errors.minH && !errors.maxH && minWeeklyHours !== null && maxWeeklyHours !== null && minWeeklyHours > maxWeeklyHours) {
    errors.minH = '最低工時不可高於最高工時';
  }
  if (Object.keys(errors).length) return { values: null, errors, hint: '' };

  const rules = settings.auto;
  const { maxDays, maxHours, minHours } = employeeLimits({ employmentType, ...values }, rules);
  const minTarget = minWeeklyHours ?? (employmentType === 'FT' ? rules.ftMinHours : 0);
  // 有些短班不扣休息，實際工時可能比剛超過門檻的長班多。
  let dayHours = 0;
  for (let span = Math.ceil(rules.minShiftHours * 2) / 2; span <= rules.maxShiftHours; span += 0.5) {
    const paid = span - autoBreak(span, settings);
    if (paid <= maxHours) dayHours = Math.max(dayHours, paid);
  }
  const days = Math.min(MAX_CONSECUTIVE, maxDays);
  const capacity = Math.round(days * dayHours * 100) / 100;
  let hint = `每週 ${minHours}～${maxHours} 小時，最多 ${days} 天。`;
  if (maxDays === 0 || maxHours === 0) {
    hint = '每週天數或最高工時為 0，系統不會自動排入新班。';
  } else if (!dayHours) {
    hint = `每週最高 ${maxHours} 小時不足以安排一個班次，請檢查工時上限與門市最短班。`;
  } else if (minTarget > maxHours) {
    hint = `最低工時 ${minTarget} 小時超過上限，自動排班以每週 ${maxHours} 小時為上限。`;
  } else if (minHours > capacity) {
    hint = `依最長班與休息規則，${days} 天最多可排 ${capacity} 小時，未達每週最低 ${minHours} 小時。`;
  } else if (maxDays > MAX_CONSECUTIVE) {
    hint = `受連續上班天數限制，每週最多自動排 ${MAX_CONSECUTIVE} 天。`;
  }
  return { values, errors, hint };
}
