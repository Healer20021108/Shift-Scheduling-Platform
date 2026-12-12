import { employeeLimits } from '../../shared/autoschedule';
import { staffingDemand, staffingStep } from '../../shared/calc';
import { WEEKDAY_ZH } from '../../shared/dates';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import type { Employee, SpecialDay, StoreSettings } from '../../shared/types';

/** 設定頁試算一般週，排班頁才會帶入該週的特殊日。 */
export function DemandSummary({ settings, employees, fmt, dates, specials, collapsible = false }: {
  settings: StoreSettings;
  employees: Employee[];
  fmt: TimeFormat;
  dates?: string[];
  specials?: SpecialDay[];
  collapsible?: boolean;
}) {
  const a = settings.auto;
  const days = settings.businessHours.map((_, d) => {
    const special = specials?.find((s) => s.date === dates?.[d]);
    const step = staffingStep([], special);
    const { start, end, req } = staffingDemand(settings, d, special, step);
    const hours = req.reduce((sum, n) => sum + n * step, 0);
    return { start, end, hours, peak: Math.max(0, ...req), closed: !req.length };
  });
  const total = days.reduce((sum, d) => sum + d.hours, 0);
  const max = Math.max(1, ...days.map((d) => d.hours));
  const available = employees.filter((e) => {
    const limits = employeeLimits(e, a);
    return limits.maxDays > 0 && limits.maxHours > 0 && (!dates || !e.hireDate || e.hireDate <= dates[6]);
  });
  const warnings: string[] = [];
  for (const role of ['open', 'close'] as const) {
    const opening = role === 'open';
    const need = Math.max(...days.map((day, d) => day.closed ? 0 : (opening ? a.openCount : a.closeCount)[d]));
    if (!need) continue;
    const label = opening ? '開店' : '收店';
    const skill = opening ? a.openSkill : a.closeSkill;
    const staff = available.filter((e) => opening ? e.canOpen : e.canClose);
    if (staff.length < need) warnings.push(`${label}最多需要 ${need} 人，符合資格的員工只有 ${staff.length} 人。`);
    if (skill && !staff.some((e) => e.skills.includes(skill))) warnings.push(`可${label}的員工中，沒有人具備「${skill}」能力。`);
  }
  if (a.leadSkill && days.some((d) => !d.closed) && !available.some((e) => e.skills.includes(a.leadSkill))) {
    warnings.push(`目前沒有人具備營業時段需要的「${a.leadSkill}」能力。`);
  }
  const peak = Math.max(...days.map((d) => d.peak));
  if (peak > available.length) warnings.push(`最高需求為 ${peak} 人，目前可排班員工共 ${available.length} 人。`);
  const title = dates ? '本週最低人力需求' : '一般週最低人力需求';
  const amount = `${formatHours(total)} 人時`;
  const breakdown = (
    <>
      <p className="hint">依各時段最低人數與時長加總，含開收店{dates ? '和本週特殊日' : '，不含特殊日'}。不扣休息，也未計入個人可上班時間。</p>
      <div className="demand-day muted"><span>週</span><span>排班時段</span><span>最多需</span><span>最低人時</span></div>
      {days.map((day, i) => (
        <div className="demand-day" key={i}>
          <b>{WEEKDAY_ZH[i]}</b>
          {day.closed ? <span className="muted">公休</span> : <>
            <span>{formatTime(day.start, fmt)}–{formatTime(day.end, fmt)}</span>
            <span>{day.peak} 人</span>
            <span className="demand-hours">
              <i style={{ width: `${day.hours * 100 / max}%` }} />
              <b>{formatHours(day.hours)}</b>
            </span>
          </>}
        </div>
      ))}
    </>
  );

  const alerts = warnings.map((warning) => <p className="gap-text" key={warning}>{warning}</p>);
  if (collapsible) {
    return (
      <div>
        <details className="advanced-settings">
          <summary>{title}<small>{amount}</small></summary>
          {breakdown}
        </details>
        {alerts}
      </div>
    );
  }
  return (
    <section className="demand-summary">
      <h3>{title} <strong>{amount}</strong></h3>
      {breakdown}
      {alerts}
    </section>
  );
}
