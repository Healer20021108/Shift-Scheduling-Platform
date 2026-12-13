import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  entryHours,
  fullName,
  isWorking,
  scheduleWarnings,
  shortName,
  summarizeDay,
  summarizeEmployeeMonth,
  type ScheduleWarning,
} from '../../shared/calc';
import { WEEKDAY_ZH, addDays, addMonths, isValidMonth, isWeekend, monthDates, monthOf, todayLocal, weekdayIndex } from '../../shared/dates';
import { formatHours, formatTime } from '../../shared/time';
import type { Employee, Entry, MonthMeta, ScheduleData, SpecialDay } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { navigate, useIsPhone, usePeriodKeys, useSwipe } from '../hooks';
import { downloadCsv } from '../export';
import { EntryEditor, type EditTarget } from '../components/EntryEditor';
import { OFF_LABEL } from '../components/shift';
import { Empty, Icon, Segmented } from '../components/ui';
import { SpecialBadge, specialTitle } from '../components/specialDays';

export function MonthView({ month }: { month: string | null }) {
  const { store, allEmployees, canEdit, timeFormat: fmt, run } = useApp();
  const settings = store!.settings;
  const isPhone = useIsPhone();
  const m = month && isValidMonth(month) ? month : monthOf(todayLocal());
  const dates = useMemo(() => monthDates(m), [m]);
  const [data, setData] = useState<ScheduleData | null>(null);
  const [meta, setMeta] = useState<MonthMeta | null>(null);
  const [mode, setMode] = useState<'table' | 'calendar'>(() => (window.matchMedia('(max-width: 719px)').matches ? 'calendar' : 'table'));
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const [sched, mm] = await Promise.all([
      api.schedule(store!.id, addDays(dates[0], -7), dates[dates.length - 1]),
      api.month(store!.id, m),
    ]);
    if (id !== reqId.current) return;
    setData(sched);
    setMeta(mm);
  }, [store, dates, m]);

  useEffect(() => {
    setData(null);
    setMeta(null);
    run(load);
  }, [load, run]);

  const view = useMemo(() => {
    if (!data) return null;
    const inMonth = new Set(dates);
    const monthEntries = data.entries.filter((e) => inMonth.has(e.date));
    const byEmp = new Map<string, Entry>();
    for (const e of monthEntries) if (e.employeeId !== null) byEmp.set(`${e.employeeId}|${e.date}`, e);
    const withEntries = new Set(monthEntries.map((e) => e.employeeId));
    const rows = allEmployees.filter((e) => e.active || withEntries.has(e.id));
    const summaries = dates.map((d) => summarizeDay(d, monthEntries, settings));
    const empSummary = new Map(rows.map((e) => [e.id, summarizeEmployeeMonth(e.id, dates, monthEntries, settings)]));
    const warnMap = new Map<string, ScheduleWarning[]>();
    for (const w of scheduleWarnings(dates, data.entries, rows, settings)) {
      if (!w.date) continue;
      const k = `${w.employeeId}|${w.date}`;
      warnMap.set(k, [...(warnMap.get(k) ?? []), w]);
    }
    const specialOf = new Map(data.specialDays.map((s) => [s.date, s]));
    return { monthEntries, byEmp, rows, summaries, empSummary, warnMap, specialOf };
  }, [data, dates, allEmployees, settings]);

  const ftHours = meta?.ftHours ?? settings.ftMonthlyHours;
  const ftOffDays = meta?.ftOffDays ?? settings.ftMonthlyOffDays;
  const [y, mo] = m.split('-').map(Number);
  const goMonth = (offset: number) => navigate(`#/month/${addMonths(m, offset)}`);
  usePeriodKeys({ prev: () => goMonth(-1), next: () => goMonth(1), today: () => navigate('#/month') });
  // 觸控：在月曆或放得下的表格上左右滑動換月
  const bodyRef = useRef<HTMLDivElement>(null);
  useSwipe(bodyRef, { prev: () => goMonth(-1), next: () => goMonth(1) }, view ? mode : false);

  const exportCsv = () => {
    if (!view) return;
    const header = ['員工編號', '姓名', '職級', ...dates.map((d) => `${Number(d.slice(8))}(${WEEKDAY_ZH[weekdayIndex(d)]})`), '工時', '上班天數', '未排班天數'];
    const rows = view.rows.map((emp) => {
      const s = view.empSummary.get(emp.id)!;
      return [
        emp.code,
        fullName(emp),
        emp.position,
        ...dates.map((d) => {
          const e = view.byEmp.get(`${emp.id}|${d}`);
          if (!e) return '';
          return isWorking(e) ? `${formatTime(e.start, fmt)}~${formatTime(e.end, fmt)}` : (OFF_LABEL[e.type]?.short ?? '');
        }),
        formatHours(s.hours),
        s.workDays,
        s.offDays,
      ];
    });
    downloadCsv(`${store!.name}_月班表_${m}.csv`, [header, ...rows]);
  };

  return (
    <div className="page">
      <div className="toolbar">
        <div className="nav-group">
          <button className="icon-btn" onClick={() => goMonth(-1)} aria-label="上個月" title="上個月（←）">
            <Icon name="left" />
          </button>
          <h1 className="period">
            {y} 年 {mo} 月<span className="print-only"> · {store!.name} 月班表</span>
          </h1>
          <button className="icon-btn" onClick={() => goMonth(1)} aria-label="下個月" title="下個月（→）">
            <Icon name="right" />
          </button>
          {m !== monthOf(todayLocal()) && (
            <button className="btn small" onClick={() => navigate('#/month')} title="回到本月（T）">
              本月
            </button>
          )}
        </div>
        <div className="action-group no-print">
          <Segmented
            small
            value={mode}
            onChange={setMode}
            options={[
              { value: 'table', label: '總表' },
              { value: 'calendar', label: '月曆' },
            ]}
          />
          <button className="btn small hide-phone" onClick={() => window.print()}>
            <Icon name="print" size={16} />
            <span className="hide-sm">列印</span>
          </button>
          <button className="btn small" onClick={exportCsv} disabled={!view}>
            <Icon name="download" size={16} />
            <span className="hide-sm">匯出</span>
          </button>
        </div>
      </div>

      {meta && <FtTargets meta={meta} ftHours={ftHours} ftOffDays={ftOffDays} onSaved={setMeta} />}

      {!view ? (
        <div className="loading">載入中…</div>
      ) : view.rows.length === 0 ? (
        <Empty>
          還沒有員工。<a href="#/employees">先到「員工」新增人員</a>。
        </Empty>
      ) : mode === 'table' ? (
        <div className="table-wrap freeze" ref={bodyRef}>
          <table className="month-table hover-grid">
            <thead>
              <tr>
                <th className="sticky-col corner">員工</th>
                {dates.map((d) => (
                  <th key={d} className={`${isWeekend(d) ? 'weekend' : ''}${d === todayLocal() ? ' today' : ''}`}>
                    <div className="th-date">{Number(d.slice(8))}</div>
                    <div className="th-day">{WEEKDAY_ZH[weekdayIndex(d)]}</div>
                    {view.specialOf.get(d) && (
                      <i
                        className={`special-dot${view.specialOf.get(d)!.minStaff !== null ? ' need' : ''}`}
                        title={specialTitle(view.specialOf.get(d)!, fmt)}
                        aria-label={specialTitle(view.specialOf.get(d)!, fmt)}
                      />
                    )}
                  </th>
                ))}
                <th className="total-col">工時</th>
                <th className="total-col">上班</th>
                <th className="total-col">休</th>
              </tr>
            </thead>
            <tbody>
              {view.rows.map((emp) => {
                const s = view.empSummary.get(emp.id)!;
                const isFt = emp.employmentType === 'FT';
                return (
                  <tr key={emp.id}>
                    <th className="sticky-col emp-cell">
                      <div className="emp-name">{shortName(emp)}</div>
                      <div className="emp-sub">
                        {emp.position}
                        {isFt && <span className="badge">正職</span>}
                      </div>
                    </th>
                    {dates.map((d) => {
                      const e = view.byEmp.get(`${emp.id}|${d}`);
                      const warns = view.warnMap.get(`${emp.id}|${d}`) ?? [];
                      return (
                        <td key={d} className={`${e ? `has-${e.type}` : ''}${isWeekend(d) ? ' weekend-col' : ''}`}>
                          <button
                            className="cell-btn mcell"
                            disabled={!canEdit}
                            onClick={() => setEdit({ date: d, employee: emp, entry: e ?? null })}
                            title={warns.map((w) => w.message).join('\n') || undefined}
                          >
                            {e && isWorking(e) ? (
                              <>
                                <span>{formatTime(e.start, fmt)}</span>
                                <span>{formatTime(e.end, fmt)}</span>
                              </>
                            ) : e ? (
                              <span className="off">{OFF_LABEL[e.type]?.short}</span>
                            ) : null}
                            {warns.length > 0 && <i className={`mwarn ${warns.some((w) => w.level === 'error') ? 'error' : 'warn'}`} />}
                          </button>
                        </td>
                      );
                    })}
                    <td className={`total-col${isFt && Math.abs(s.hours - ftHours) > 0.01 ? ' mismatch' : ''}`} title={isFt ? `目標 ${ftHours} 小時` : undefined}>
                      {formatHours(s.hours)}
                    </td>
                    <td className="total-col">{s.workDays}</td>
                    <td className={`total-col${isFt && s.offDays !== ftOffDays ? ' mismatch' : ''}`} title={isFt ? `目標休 ${ftOffDays} 天` : undefined}>
                      {s.offDays}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th className="sticky-col">在店人數</th>
                {view.summaries.map((s) => (
                  <td key={s.date}>{s.headcount}</td>
                ))}
                <td colSpan={3} />
              </tr>
              <tr className="strong">
                <th className="sticky-col">每日工時</th>
                {view.summaries.map((s) => (
                  <td key={s.date}>{formatHours(s.scheduledHours)}</td>
                ))}
                <td className="total-col">{formatHours(view.summaries.reduce((a, s) => a + s.scheduledHours, 0))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : (
        <div ref={bodyRef}>
          <Calendar dates={dates} entries={view.monthEntries} employees={view.rows} specialOf={view.specialOf} compact={isPhone} />
        </div>
      )}

      {edit && data && (
        <EntryEditor
          target={edit}
          allEntries={data.entries}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            run(load);
          }}
        />
      )}
    </div>
  );
}

function FtTargets({ meta, ftHours, ftOffDays, onSaved }: { meta: MonthMeta; ftHours: number; ftOffDays: number; onSaved: (m: MonthMeta) => void }) {
  const { canEdit, run, store } = useApp();
  const [h, setH] = useState(String(ftHours));
  const [d, setD] = useState(String(ftOffDays));
  useEffect(() => {
    setH(String(ftHours));
    setD(String(ftOffDays));
  }, [ftHours, ftOffDays, meta.month]);
  const dirty = h !== String(ftHours) || d !== String(ftOffDays);
  const days = monthDates(meta.month).length;
  const error = d.trim() && (!/^\d+$/.test(d.trim()) || Number(d) > days)
    ? `本月休假請填 0～${days} 的整數`
    : h.trim() && (!/^\d+(?:\.\d*)?$/.test(h.trim()) || !Number.isInteger(Number(h) * 4) || Number(h) > 400)
      ? '月工時請填 0～400，以 15 分鐘為單位' : '';
  async function save() {
    if (error) return;
    const hours = h === String(ftHours) ? meta.ftHours : h.trim() === '' ? null : Number(h);
    const offDays = d === String(ftOffDays) ? meta.ftOffDays : d.trim() === '' ? null : Number(d);
    const r = await run(() => api.saveMonth({ ...meta, ftHours: hours, ftOffDays: offDays }), '已儲存');
    if (r) {
      setH(String(hours ?? store!.settings.ftMonthlyHours));
      setD(String(offDays ?? store!.settings.ftMonthlyOffDays));
      onSaved(r);
    }
  }
  return (
    <div className="ft-targets">
      <span className="badge">正職</span>本月休
      <input inputMode="numeric" value={d} onChange={(e) => setD(e.target.value)} disabled={!canEdit} aria-label="正職本月休假天數" />
      天、工時
      <input inputMode="decimal" value={h} onChange={(e) => setH(e.target.value)} disabled={!canEdit} aria-label="正職本月工時" />
      小時
      {canEdit && dirty && (
        <button className="btn small primary" disabled={!!error} onClick={save}>
          儲存
        </button>
      )}
      {error ? <span className="error-text">{error}</span> : <span className="muted">清空可恢復門市預設</span>}
    </div>
  );
}

function Calendar({
  dates,
  entries,
  employees,
  specialOf,
  compact,
}: {
  dates: string[];
  entries: Entry[];
  employees: Employee[];
  specialOf: Map<string, SpecialDay>;
  compact: boolean;
}) {
  const { store, timeFormat: fmt } = useApp();
  const settings = store!.settings;
  const empById = new Map(employees.map((e) => [e.id, e]));
  const lead = weekdayIndex(dates[0]);
  const today = todayLocal();
  return (
    <div className={`calendar${compact ? ' compact' : ''}`}>
      {WEEKDAY_ZH.map((w, i) => (
        <div key={w} className={`cal-head${i >= 5 ? ' weekend' : ''}`}>
          {w}
        </div>
      ))}
      {Array.from({ length: lead }, (_, i) => (
        <div key={`lead-${i}`} className="cal-day blank" />
      ))}
      {dates.map((d) => {
        const day = entries
          .filter((e) => e.date === d && isWorking(e))
          .sort((a, b) => (a.start as number) - (b.start as number));
        const s = summarizeDay(d, entries, settings);
        const off = entries.filter((e) => e.date === d && !isWorking(e)).length;
        return (
          <button key={d} className={`cal-day${isWeekend(d) ? ' weekend' : ''}${d === today ? ' today' : ''}`} onClick={() => navigate(`#/week/${d}`)}>
            <div className="cal-top">
              <span className="cal-num">{Number(d.slice(8))}</span>
              {s.headcount > 0 &&
                (compact ? (
                  <span className="cal-sum">
                    {s.headcount}人
                    <br />
                    {formatHours(s.scheduledHours)}h
                  </span>
                ) : (
                  <span className="cal-sum">
                    {s.headcount}人 · {formatHours(s.scheduledHours)}h
                  </span>
                ))}
            </div>
            <SpecialBadge sp={specialOf.get(d)} fmt={fmt} />
            {!compact && (
              <ul>
                {day.map((e) => {
                  const emp = e.employeeId !== null ? empById.get(e.employeeId) : undefined;
                  return (
                    <li key={e.id} className={e.location ? 'support' : ''}>
                      <span>{emp ? shortName(emp) : e.guestName}</span>
                      <span className="muted">
                        {formatTime(e.start, fmt)}–{formatTime(e.end, fmt)}
                      </span>
                    </li>
                  );
                })}
                {off > 0 && <li className="muted">休 {off} 人</li>}
              </ul>
            )}
            {compact && day.length > 0 && (
              <div className="cal-dots">
                {day.slice(0, 8).map((e) => (
                  <i key={e.id} style={{ opacity: 0.35 + 0.65 * Math.min(1, entryHours(e, settings) / 8) }} />
                ))}
              </div>
            )}
          </button>
        );
      })}
    </div>
  );
}
