import { WEEKDAY_ZH } from './dates';
import type { StoreSettings } from './types';

const inRange = (n: number, min: number, max: number, step?: number) =>
  Number.isFinite(n) && n >= min && n <= max && (!step || Number.isInteger(n / step));

/** 設定頁、伺服器與離線版共用，不將空白或錯誤數字當成 0。 */
export function settingsError(s: StoreSettings): string | null {
  const a = s.auto;
  const checks: [number, string, number, number, number?][] = [
    [s.minStaff, '最少人力', 0, 50, 1],
    [s.laborPctTarget, '人力成本目標', 0, 100],
    [s.avgWage, '平均時薪', 0, 100000],
    [s.breakThreshold, '休息門檻', 0, 24, 0.25],
    [s.breakLength, '休息時數', 0, 4, 0.25],
    [s.ftMonthlyHours, '正職月工時', 0, 400, 0.25],
    [s.ftMonthlyOffDays, '正職月休天數', 0, 31, 1],
    [a.openPrep, '開店準備時間', 0, 4, 0.5],
    [a.closeAfter, '收店時間', 0, 4, 0.5],
    [a.minShiftHours, '每班最短時數', 1, 16, 0.5],
    [a.maxShiftHours, '每班最長時數', 1, 16, 0.5],
    [a.maxDaysPerWeek, '每週最多上班天數', 1, 7, 1],
    [a.ftMinHours, '正職每週最低工時', 0, 84, 0.25],
    [a.ftMaxHours, '正職每週最高工時', 0, 84, 0.25],
    [a.ptMaxHours, '兼職每週最高工時', 0, 84, 0.25],
  ];
  for (const [v, name, min, max, step] of checks) {
    if (!inRange(v, min, max)) return `${name}請填 ${min}～${max}`;
    if (step && !inRange(v, min, max, step)) {
      return name + (step === 1 ? '請填整數' : `請以 ${step * 60} 分鐘為單位`);
    }
  }
  if (a.maxShiftHours < a.minShiftHours) return '每班最長時數不可低於最短時數';
  if (a.ftMinHours > a.ftMaxHours) return '正職每週最低工時不可超過最高工時';
  if (s.breakLength >= Math.max(a.minShiftHours, Math.floor(s.breakThreshold * 2) / 2 + 0.5)) {
    return '自動扣除的休息時間過長，會使部分班別的工時為零';
  }
  for (const [i, h] of s.businessHours.entries()) {
    const day = '星期' + WEEKDAY_ZH[i];
    if (!h || !inRange(h.open, 0, 24, 0.5) || !inRange(h.close, 0, 30, 0.5)) return day + '的營業時間請以 30 分鐘為單位';
    if (!inRange(a.openCount[i], 0, 50, 1) || !inRange(a.closeCount[i], 0, 50, 1)) return day + '的開收店人數請填 0～50 的整數';
    if (h.closed) continue;
    if (h.close <= h.open) return day + '的打烊時間要晚於開店時間，跨日請選 24:00 以後';
    if (a.openCount[i] && h.open < a.openPrep) return day + '的開店準備早於 00:00，請縮短準備時間';
    if (a.closeCount[i] && h.close + a.closeAfter > 30) return day + '的收店時間超過隔天 06:00，請縮短收店時間';
  }
  if (s.templates.length > 30 || a.peaks.length > 30) return '常用班別和尖峰時段各最多 30 組';
  for (const [i, t] of s.templates.entries()) {
    if (!t || !inRange(t.start, 0, 24, 0.25) || !inRange(t.end, 0, 30, 0.25) || t.end <= t.start) {
      return `第 ${i + 1} 個班別請以 15 分鐘為單位，下班時間要晚於上班時間`;
    }
  }
  for (const [i, p] of a.peaks.entries()) {
    const label = `第 ${i + 1} 組尖峰時段`;
    if (!p || !Array.isArray(p.days) || !p.days.length || p.days.some((d) => !inRange(d, 0, 6, 1))) return label + '請選擇適用的星期';
    if (!inRange(p.from, 0, 30, 0.5) || !inRange(p.to, 0, 30, 0.5) || p.to <= p.from) return label + '請以 30 分鐘為單位，結束時間要晚於開始時間';
    if (!inRange(p.min, 1, 50, 1)) return label + '的人數請填 1～50 的整數';
  }
  for (const [list, title, length] of [[s.tags, '班別標記', 20], [s.positions, '職級', 30], [s.skills, '能力項目', 20]] as const) {
    if (list.length > 30 || list.some((item) => typeof item !== 'string' || item.length > length)) {
      return `${title}最多 30 項，每項最多 ${length} 字`;
    }
  }
  for (const skill of [a.openSkill, a.closeSkill, a.leadSkill]) {
    if (skill && !s.skills.includes(skill)) return `排班仍需要「${skill}」，請加回這項能力或修改排班規則`;
  }
  return null;
}
