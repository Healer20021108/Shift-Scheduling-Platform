import { WEEKDAY_ZH } from './dates';
import type { StoreSettings } from './types';

const inRange = (n: number, min: number, max: number, step?: number) =>
  Number.isFinite(n) && n >= min && n <= max && (!step || Number.isInteger(n / step));

/** 設定頁、伺服器與離線版共用，不將空白或錯誤數字當成 0。 */
export function settingsError(s: StoreSettings): string | null {
  return settingsIssue(s)?.message ?? null;
}

/** 收合選項時，讓使用者能從錯誤提示直接回到需要修正的區塊。 */
export function settingsIssue(s: StoreSettings) {
  const a = s.auto;
  type Section = 'basic' | 'hours' | 'costs' | 'templates' | 'auto-rules';
  const issue = (section: Section, message: string) => ({ section, message });
  const checks: [Section, number, string, number, number, number?][] = [
    ['basic', s.minStaff, '最少人力', 0, 50, 1],
    ['costs', s.laborPctTarget, '人力成本目標', 0, 100],
    ['costs', s.avgWage, '平均時薪', 0, 100000],
    ['costs', s.breakThreshold, '休息門檻', 0, 24, 0.25],
    ['costs', s.breakLength, '休息時數', 0, 4, 0.25],
    ['costs', s.ftMonthlyHours, '正職月工時', 0, 400, 0.25],
    ['costs', s.ftMonthlyOffDays, '正職月休天數', 0, 31, 1],
    ['auto-rules', a.openPrep, '開店準備時間', 0, 4, 0.5],
    ['auto-rules', a.closeAfter, '收店時間', 0, 4, 0.5],
    ['auto-rules', a.minShiftHours, '每班最短時數', 1, 16, 0.5],
    ['auto-rules', a.maxShiftHours, '每班最長時數', 1, 16, 0.5],
    ['auto-rules', a.maxDaysPerWeek, '每週最多上班天數', 1, 7, 1],
    ['auto-rules', a.ftMinHours, '正職每週最低工時', 0, 84, 0.25],
    ['auto-rules', a.ftMaxHours, '正職每週最高工時', 0, 84, 0.25],
    ['auto-rules', a.ptMaxHours, '兼職每週最高工時', 0, 84, 0.25],
  ];
  for (const [section, v, name, min, max, step] of checks) {
    if (!inRange(v, min, max)) return issue(section, `${name}請填 ${min}～${max}`);
    if (step && !inRange(v, min, max, step)) {
      return issue(section, name + (step === 1 ? '請填整數' : `請以 ${step * 60} 分鐘為單位`));
    }
  }
  if (a.maxShiftHours < a.minShiftHours) return issue('auto-rules', '每班最長時數不可低於最短時數');
  if (a.ftMinHours > a.ftMaxHours) return issue('auto-rules', '正職每週最低工時不可超過最高工時');
  if (s.breakLength >= Math.max(a.minShiftHours, Math.floor(s.breakThreshold * 2) / 2 + 0.5)) {
    return issue('costs', '自動扣除的休息時間過長，會使部分班別的工時為零');
  }
  for (const [i, h] of s.businessHours.entries()) {
    const day = '星期' + WEEKDAY_ZH[i];
    if (!h || !inRange(h.open, 0, 24, 0.5) || !inRange(h.close, 0, 30, 0.5)) return issue('hours', day + '的營業時間請以 30 分鐘為單位');
    if (!inRange(a.openCount[i], 0, 50, 1) || !inRange(a.closeCount[i], 0, 50, 1)) return issue('auto-rules', day + '的開收店人數請填 0～50 的整數');
    if (h.closed) continue;
    if (h.close <= h.open) return issue('hours', day + '的打烊時間要晚於開店時間，跨日請選 24:00 以後');
    if (a.openCount[i] && h.open < a.openPrep) return issue('auto-rules', day + '的開店準備早於 00:00，請縮短準備時間');
    if (a.closeCount[i] && h.close + a.closeAfter > 30) return issue('auto-rules', day + '的收店時間超過隔天 06:00，請縮短收店時間');
  }
  if (s.templates.length > 30 || a.peaks.length > 30) return issue(s.templates.length > 30 ? 'templates' : 'auto-rules', '常用班別和尖峰時段各最多 30 組');
  for (const [i, t] of s.templates.entries()) {
    if (!t || !inRange(t.start, 0, 24, 0.25) || !inRange(t.end, 0, 30, 0.25) || t.end <= t.start) {
      return issue('templates', `第 ${i + 1} 個班別請以 15 分鐘為單位，下班時間要晚於上班時間`);
    }
  }
  for (const [i, p] of a.peaks.entries()) {
    const label = `第 ${i + 1} 組尖峰時段`;
    if (!p || !Array.isArray(p.days) || !p.days.length || p.days.some((d) => !inRange(d, 0, 6, 1))) return issue('auto-rules', label + '請選擇適用的星期');
    if (!inRange(p.from, 0, 30, 0.5) || !inRange(p.to, 0, 30, 0.5) || p.to <= p.from) return issue('auto-rules', label + '請以 30 分鐘為單位，結束時間要晚於開始時間');
    if (!inRange(p.min, 1, 50, 1)) return issue('auto-rules', label + '的人數請填 1～50 的整數');
  }
  for (const [list, title, length] of [[s.tags, '班別標記', 20], [s.positions, '職級', 30], [s.skills, '能力項目', 20]] as const) {
    if (list.length > 30 || list.some((item) => typeof item !== 'string' || item.length > length)) {
      return issue('templates', `${title}最多 30 項，每項最多 ${length} 字`);
    }
  }
  for (const skill of [a.openSkill, a.closeSkill, a.leadSkill]) {
    if (skill && !s.skills.includes(skill)) return issue('templates', `排班仍需要「${skill}」，請加回這項能力或修改排班規則`);
  }
  return null;
}
