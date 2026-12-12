import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { effectiveAvailability } from '../../shared/autoschedule';
import { isWorking, shortName } from '../../shared/calc';
import { WEEKDAY_ZH, addMonths, isValidMonth, isWeekend, monthDates, monthOf, todayLocal, weekdayIndex } from '../../shared/dates';
import { formatTime } from '../../shared/time';
import type { Availability, DayAvailability, Entry, SpecialDay } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { navigate } from '../hooks';
import { AvailabilityInput, availabilityText } from '../components/availability';
import { OFF_LABEL } from '../components/shift';
import { SpecialBadge } from '../components/specialDays';
import { Empty, Icon } from '../components/ui';

/** 每位員工自己的可上班月曆：一天一天填可以上班的時間，可以提前填好幾週 */
export function AvailabilityView({ employeeId, month }: { employeeId: number | null; month: string | null }) {
  const { store, employees, canEdit, timeFormat: fmt, run, notify } = useApp();
  const m = month && isValidMonth(month) ? month : monthOf(todayLocal());
  const emp = employees.find((e) => e.id === employeeId) ?? employees[0];
  const dates = useMemo(() => monthDates(m), [m]);
  const today = todayLocal();

  const [avail, setAvail] = useState<Availability[] | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [specials, setSpecials] = useState<SpecialDay[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [value, setValue] = useState<DayAvailability>({ kind: 'none', from: null, to: null });
  const [busy, setBusy] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const from = dates[0];
    const to = dates[dates.length - 1];
    const [av, sched] = await Promise.all([api.availability(store!.id, from, to), api.schedule(store!.id, from, to)]);
    if (id !== reqId.current) return;
    setAvail(av);
    setEntries(sched.entries);
    setSpecials(sched.specialDays);
  }, [store, dates]);

  useEffect(() => {
    setAvail(null);
    run(load);
  }, [load, run]);

  useEffect(() => setSelected([]), [m, emp?.id]);

  const view = useMemo(() => {
    if (!avail || !emp) return null;
    const mine = avail.filter((a) => a.employeeId === emp.id);
    const entryOf = new Map(entries.filter((e) => e.employeeId === emp.id).map((e) => [e.date, e]));
    const specialOf = new Map(specials.map((s) => [s.date, s]));
    return {
      mine,
      entryOf,
      specialOf,
      noneDays: mine.filter((a) => a.kind === 'none').length,
      windowDays: mine.filter((a) => a.kind === 'window').length,
    };
  }, [avail, entries, specials, emp]);

  if (!emp) {
    return (
      <div className="page narrow">
        <Empty>
          還沒有員工。<a href="#/employees">先到「員工」新增人員</a>。
        </Empty>
      </div>
    );
  }

  const go = (empId: number, month: string) => navigate(`#/calendar/${empId}/${month}`);
  const toggle = (d: string) => setSelected((s) => (s.includes(d) ? s.filter((x) => x !== d) : [...s, d]));
  /** 點星期：選取（或取消）這個月每個星期幾 */
  const toggleWeekday = (w: number) => {
    const days = dates.filter((d) => weekdayIndex(d) === w);
    setSelected((s) => (days.every((d) => s.includes(d)) ? s.filter((x) => !days.includes(x)) : [...new Set([...s, ...days])]));
  };

  async function apply() {
    const days = [...selected].sort();
    setBusy(true);
    const ok = await run(() => api.saveAvailability(store!.id, { employeeId: emp.id, dates: days, kind: value.kind, from: value.from, to: value.to }));
    setBusy(false);
    if (!ok) return;
    notify(`已設定 ${days.length} 天：${availabilityText(value, fmt) === '可' ? '全天可以' : availabilityText(value, fmt)}`);
    setSelected([]);
    await run(load);
  }

  const [y, mo] = m.split('-').map(Number);
  const lead = weekdayIndex(dates[0]);
  const selecting = canEdit && selected.length > 0;

  return (
    <div className={`page av-page${selecting ? ' selecting' : ''}`}>
      <div className="toolbar">
        <div className="nav-group">
          <button className="icon-btn" onClick={() => go(emp.id, addMonths(m, -1))} aria-label="上個月">
            <Icon name="left" />
          </button>
          <h1 className="period">
            {y} 年 {mo} 月
          </h1>
          <button className="icon-btn" onClick={() => go(emp.id, addMonths(m, 1))} aria-label="下個月">
            <Icon name="right" />
          </button>
        </div>
        <select className="av-emp-select" value={emp.id} onChange={(e) => go(Number(e.target.value), m)} aria-label="選擇員工">
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {shortName(e)}
            </option>
          ))}
        </select>
      </div>

      <section className="card av-intro">
        <div>
          <h2>{shortName(emp)} 的可上班時間</h2>
          <p className="hint">
            {canEdit
              ? '點日期選取（可以一次選好幾天，點「一」～「日」可以選整個月的那一天），再設定那幾天可以上班的時間。沒填的日子代表全天都可以。'
              : '沒填的日子代表全天都可以。登入管理者後才能修改。'}
          </p>
        </div>
        {view && (
          <div className="av-month-sum">
            <span>
              不能上班 <b>{view.noneDays}</b> 天
            </span>
            <span>
              只能某段時間 <b>{view.windowDays}</b> 天
            </span>
          </div>
        )}
      </section>

      {!view ? (
        <div className="loading">載入中…</div>
      ) : (
        <div className="calendar av-calendar">
          {WEEKDAY_ZH.map((w, i) => (
            <button key={w} className={`cal-head${i >= 5 ? ' weekend' : ''}`} onClick={() => toggleWeekday(i)} disabled={!canEdit} title={`選取每個星期${w}`}>
              {w}
            </button>
          ))}
          {Array.from({ length: lead }, (_, i) => (
            <div key={`lead-${i}`} className="cal-day blank" />
          ))}
          {dates.map((d) => {
            const av = effectiveAvailability(emp.id, d, view.mine);
            const entry = view.entryOf.get(d);
            const sp = view.specialOf.get(d);
            const off = entry && !isWorking(entry) ? OFF_LABEL[entry.type] : undefined;
            const cls = [
              'cal-day',
              'av-day',
              `av-${av.kind}`,
              isWeekend(d) ? 'weekend' : '',
              d === today ? 'today' : '',
              d < today ? 'past' : '',
              selected.includes(d) ? 'selected' : '',
              sp?.minStaff ? 'special' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button key={d} className={cls} disabled={!canEdit} onClick={() => toggle(d)} aria-pressed={selected.includes(d)}>
                <div className="cal-top">
                  <span className="cal-num">{Number(d.slice(8))}</span>
                  {selected.includes(d) && <Icon name="check" size={14} />}
                </div>
                <SpecialBadge sp={sp} fmt={fmt} />
                <span className="av-text">{av.kind === 'any' ? '可' : availabilityText(av, fmt)}</span>
                {off && <span className={`av-entry chip ${off.cls}`}>{off.short}</span>}
                {entry && isWorking(entry) && (
                  <span className="av-entry">
                    已排 {formatTime(entry.start, fmt)}–{formatTime(entry.end, fmt)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="legend av-legend">
        <span>
          <i className="lg av-any" />可以（沒填）
        </span>
        <span>
          <i className="lg av-window" />只能某段時間
        </span>
        <span>
          <i className="lg av-none" />不能上班
        </span>
        <span>
          <i className="lg special-lg" />特殊日（需要多一點人力）
        </span>
      </div>

      {selecting && (
        <div className="av-action-bar no-print">
          <div className="ab-head">
            <b>已選 {selected.length} 天</b>
            <button className="btn small" onClick={() => setSelected([])}>
              取消選取
            </button>
          </div>
          <div className="ab-body">
            <AvailabilityInput value={value} onChange={setValue} fmt={fmt} />
            <button className="btn primary" onClick={apply} disabled={busy}>
              套用到這 {selected.length} 天
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
