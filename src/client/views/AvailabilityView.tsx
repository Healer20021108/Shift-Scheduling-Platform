import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { effectiveAvailability } from '../../shared/autoschedule';
import { fullName, isWorking, shortName } from '../../shared/calc';
import { WEEKDAY_ZH, addMonths, isValidMonth, isWeekend, monthDates, monthOf, shortDate, todayLocal, weekdayIndex } from '../../shared/dates';
import { formatTime } from '../../shared/time';
import type { Availability, DayAvailability, Entry, SpecialDay } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { navigate, usePeriodKeys, useSwipe } from '../hooks';
import { AvailabilityInput, availabilityText, calendarGesture, commonAvailability, conflictsWithShift, dragSelection, invalidWindow } from '../components/availability';
import { OFF_LABEL } from '../components/shift';
import { SpecialBadge } from '../components/specialDays';
import { Empty, Icon } from '../components/ui';
import './AvailabilityView.css';

/** 每位員工自己的可上班月曆：一天一天填可以上班的時間，可以提前填好幾週 */
export function AvailabilityView({ employeeId, month }: { employeeId: number | null; month: string | null }) {
  const { store, allEmployees, canEdit, timeFormat: fmt, run, notify } = useApp();
  const m = month && isValidMonth(month) ? month : monthOf(todayLocal());
  // 已指定員工時絕不回退到其他人，停用者可查看原有紀錄。
  const employees = allEmployees.filter((e) => e.storeId === store!.id && (e.active || e.id === employeeId));
  const emp = employeeId === null ? employees[0] : employees.find((e) => e.id === employeeId);
  const dates = useMemo(() => monthDates(m), [m]);
  const today = todayLocal();

  const [avail, setAvail] = useState<Availability[] | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [specials, setSpecials] = useState<SpecialDay[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [override, setOverride] = useState<DayAvailability | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedDays, setSavedDays] = useState(0);
  const [failed, setFailed] = useState(false);
  const reqId = useRef(0);
  const calRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    anchor: string;
    end: string | null;
    startX: number;
    startY: number;
    gesture: ReturnType<typeof calendarGesture>;
  } | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const highlighted = preview ?? selected;
  const suppressClick = useRef(false);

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
    return () => { reqId.current++; };
  }, [load, run]);

  useEffect(() => {
    drag.current = null;
    setPreview(null);
    setSelected([]);
    setOverride(null);
    setSavedDays(0);
    setFailed(false);
  }, [m, emp?.id]);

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

  const navTo = (offset: number) => emp && go(emp.id, addMonths(m, offset));
  usePeriodKeys({ prev: () => navTo(-1), next: () => navTo(1), today: () => emp && go(emp.id, monthOf(today)) });
  useSwipe(calRef, { prev: () => navTo(-1), next: () => navTo(1) }, !!view && !!emp);

  // 橫拖時阻止瀏覽器啟動慣性捲動，以免放開後的下一次點按被吃掉。
  const canDrag = !!view && canEdit && emp?.active && !busy;
  useEffect(() => {
    const cal = calRef.current;
    if (!cal || !canDrag) return;
    const onMove = (e: TouchEvent) => {
      if (e.cancelable && e.touches.length === 1 && drag.current?.gesture === 'select') e.preventDefault();
    };
    cal.addEventListener('touchmove', onMove, { passive: false });
    return () => cal.removeEventListener('touchmove', onMove);
  }, [canDrag]);

  if (!emp) {
    return (
      <div className="page narrow">
        <Empty>
          {employeeId ? '找不到這位員工。' : '還沒有在職員工。'}<a href="#/employees">回到員工列表</a>
        </Empty>
      </div>
    );
  }

  const editable = canEdit && emp.active;
  const select = (next: string[]) => {
    setFailed(false);
    setSavedDays(0);
    if (!next.length) setOverride(null);
    setSelected(next);
  };
  const toggleDays = (days: string[]) => {
    const removing = days.every((d) => selected.includes(d));
    select(removing ? selected.filter((d) => !days.includes(d)) : [...new Set([...selected, ...days])].sort());
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>, anchor: string) => {
    if (!e.isPrimary || e.button !== 0 || !canDrag) return;
    suppressClick.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointerId: e.pointerId, anchor, end: null,
      startX: e.clientX, startY: e.clientY,
      gesture: e.pointerType === 'touch' ? 'pending' : 'select',
    };
  };
  // 觸控時事件會留在起點，依螢幕座標判斷手指下的日期。放開前只預覽，取消時保留原選取。
  const updateDrag = (e: ReactPointerEvent) => {
    const g = drag.current;
    if (!g || g.pointerId !== e.pointerId || !editable || busy) return;
    // 起手方向確定後就鎖定，避免捲動時手指偏移或在頁面邊界誤選。
    if (g.gesture === 'pending') {
      g.gesture = calendarGesture(e.clientX - g.startX, e.clientY - g.startY);
      if (g.gesture !== 'pending') suppressClick.current = true;
    }
    if (g.gesture !== 'select') return;
    const day = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLButtonElement>('.av-day[data-date]');
    const d = day?.dataset.date;
    if (!d || !calRef.current?.contains(day) || d === (g.end ?? g.anchor)) return;
    g.end = d;
    setPreview(dragSelection(dates, selected, g.anchor, d));
  };
  const endDrag = (e: ReactPointerEvent) => {
    const g = drag.current;
    if (!g || g.pointerId !== e.pointerId) return;
    if (e.type === 'pointerup' && editable && !busy) {
      updateDrag(e);
      if (g.end) {
        suppressClick.current = true;
        select(dragSelection(dates, selected, g.anchor, g.end));
      }
    }
    drag.current = null;
    setPreview(null);
  };
  const future = dates.filter((d) => d >= today);
  const groups = [
    { label: '平日', days: future.filter((d) => !isWeekend(d)) },
    { label: '週末', days: future.filter(isWeekend) },
    { label: '全部', days: future },
  ];
  const current = view && commonAvailability(selected.map((d) => effectiveAvailability(emp.id, d, view.mine)));
  const value = override ?? current;
  const dirty = editable && selected.length > 0 && !!override && (!current || !commonAvailability([current, override]));
  function leave(target: string) {
    if (busy || (dirty && !window.confirm('可上班時間尚未儲存，確定放棄變更並離開？'))) return;
    navigate(target);
  }
  function go(empId: number, month: string) {
    leave(`#/calendar/${empId}/${month}`);
  }
  const canSave = dirty && !busy && !!value && !invalidWindow(value);
  function saveStatus() {
    if (!editable) return '僅供檢視';
    if (!view) return '載入中…';
    if (busy) return '儲存中…';
    if (preview) return `已選 ${preview.length} 天`;
    if (failed) return '儲存失敗，請重試';
    if (dirty) return '尚未儲存';
    if (selected.length) return `已選 ${selected.length} 天`;
    return savedDays ? `已儲存 ${savedDays} 天` : '請先選日期';
  }

  const conflicts = value && !invalidWindow(value) ? selected.filter((d) => conflictsWithShift(value, view?.entryOf.get(d))) : [];

  async function apply(exit: boolean) {
    if (!canSave || !value || !emp) return;
    const id = reqId.current;
    setBusy(true);
    const ok = await run(() => api.saveAvailability(store!.id, { employeeId: emp.id, dates: selected, kind: value.kind, from: value.from, to: value.to }));
    setBusy(false);
    if (id !== reqId.current) return;
    if (ok) {
      const label = availabilityText(value, fmt);
      notify(`已儲存 ${selected.length} 天：${label === '可' ? '全天可以' : label}`);
      setSelected([]);
      setOverride(null);
      setSavedDays(selected.length);
      setFailed(false);
      if (exit) navigate('#/employees');
      else {
        // API 回傳選取起迄日間的所有人資料，保留區間以外的紀錄。
        setAvail((prev) => [...(prev ?? []).filter((a) => a.date < selected[0] || a.date > selected[selected.length - 1]), ...ok]);
      }
    } else setFailed(true);
  }

  const [y, mo] = m.split('-').map(Number);
  const lead = weekdayIndex(dates[0]);
  const selecting = editable && !!view && selected.length > 0;

  return (
    <div className={`page av-page${selecting ? ' selecting' : ''}`}>
      <div className="av-save-bar no-print">
        <button className="btn small" disabled={busy} onClick={() => leave('#/employees')}>
          <Icon name="left" size={15} /> 返回員工
        </button>
        <span role="status" className={failed ? 'error-text' : dirty ? 'pending' : savedDays ? 'saved' : ''}>{saveStatus()}</span>
        {editable && (
          <button className="btn small primary" disabled={!canSave} onClick={() => apply(true)}>儲存並返回</button>
        )}
      </div>
      <div className="toolbar">
        <div className="nav-group">
          <button className="icon-btn" disabled={busy} onClick={() => go(emp.id, addMonths(m, -1))} aria-label="上個月" title="上個月（←）">
            <Icon name="left" />
          </button>
          <h1 className="period">
            {y} 年 {mo} 月
          </h1>
          <button className="icon-btn" disabled={busy} onClick={() => go(emp.id, addMonths(m, 1))} aria-label="下個月" title="下個月（→）">
            <Icon name="right" />
          </button>
        </div>
        <select className="av-emp-select" disabled={busy} value={emp.id} onChange={(e) => go(Number(e.target.value), m)} aria-label="選擇員工">
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {fullName(e)}{e.code && ` · #${e.code}`}{!e.active && '（已停用）'}
            </option>
          ))}
        </select>
      </div>

      <section className="card av-intro">
        <div>
          <h2>{shortName(emp)} 的可上班時間</h2>
          <p className="hint">
            {!emp.active
              ? '員工已停用，重新啟用後才能修改。'
              : editable
                ? (
                    <>
                      先選日期，再選可上班時段並按「儲存」。可多選，點星期可整月選取。
                      <span className="hover-only">按住滑鼠拖過多天可一次選取。</span>
                      <span className="touch-only">上下滑動可捲動頁面。左右拖曳日期可連選多天，從已選日期開始可取消選取。左右滑動星期列可換月。</span>
                      未填視為全天可，休假優先。
                    </>
                  )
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

      {editable && view && future.length > 0 && (
        <div className="action-group">
          <span className="hint">{m === monthOf(today) ? '今天起至月底' : '整個月'}</span>
          {groups.map(({ label, days }) => {
            const on = days.length > 0 && days.every((d) => selected.includes(d));
            return (
              <button key={label} className={`btn small${on ? ' active' : ''}`} disabled={busy || !days.length} aria-pressed={on} onClick={() => toggleDays(days)}>
                {label}
              </button>
            );
          })}
        </div>
      )}

      {!view ? (
        <div className="loading">載入中…</div>
      ) : (
        <div
          className="calendar av-calendar"
          ref={calRef}
          onPointerMove={updateDrag}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          {WEEKDAY_ZH.map((w, i) => (
            <button
              key={w}
              className={`cal-head${i >= 5 ? ' weekend' : ''}`}
              onClick={() => toggleDays(dates.filter((d) => weekdayIndex(d) === i))}
              disabled={!editable || busy}
              title={`選取每個星期${w}`}
            >
              {w}
            </button>
          ))}
          {Array.from({ length: lead }, (_, i) => (
            <div key={`lead-${i}`} className="cal-day blank" />
          ))}
          {dates.map((d) => {
            const av = effectiveAvailability(emp.id, d, view.mine);
            const entry = view.entryOf.get(d);
            const conflict = conflictsWithShift(av, entry);
            const sp = view.specialOf.get(d);
            const off = entry && !isWorking(entry) ? OFF_LABEL[entry.type] : undefined;
            const cls = [
              'cal-day',
              'av-day',
              `av-${av.kind}`,
              isWeekend(d) ? 'weekend' : '',
              d === today ? 'today' : '',
              d < today ? 'past' : '',
              highlighted.includes(d) ? 'selected' : '',
              sp?.minStaff ? 'special' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={d}
                data-date={d}
                data-no-swipe={canDrag ? '' : undefined}
                onPointerDown={(e) => onPointerDown(e, d)}
                className={cls}
                disabled={!editable || busy}
                onClick={(e) => {
                  if (!suppressClick.current || e.detail === 0) toggleDays([d]);
                  suppressClick.current = false;
                }}
                aria-pressed={highlighted.includes(d)}
              >
                <div className="cal-top">
                  <span className="cal-num">{Number(d.slice(8))}</span>
                  {highlighted.includes(d) && <Icon name="check" size={14} />}
                </div>
                <SpecialBadge sp={sp} fmt={fmt} />
                <span className="av-text">{av.kind === 'any' ? '可' : availabilityText(av, fmt)}</span>
                {emp.hireDate && d < emp.hireDate && <span className="av-entry">未到職</span>}
                {off && <span className={`av-entry chip ${off.cls}`}>{off.short}</span>}
                {entry && isWorking(entry) && (
                  <span className="av-entry">
                    {conflict ? <strong className="error-text">衝突</strong> : '已排'} {formatTime(entry.start, fmt)}–{formatTime(entry.end, fmt)}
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
        <div className="av-action-bar no-print" style={preview ? { visibility: 'hidden' } : undefined}>
          <div className="ab-head">
            <b>{selected.length === 1 ? shortDate(selected[0]) : `已選 ${selected.length} 天`}</b>
            <button className="btn small" disabled={busy} onClick={() => toggleDays(selected)}>
              取消選取
            </button>
          </div>
          {!dirty && <p className="hint">{value ? '目前顯示已儲存的時段，修改後即可儲存。' : '原有設定不同，請選擇要統一套用的時段。'}</p>}
          {conflicts.length > 0 && (
            <p className="error-text" role="status">
              {conflicts.slice(0, 3).map(shortDate).join('、')}{conflicts.length > 3 && `等 ${conflicts.length} 天`} 與已排班衝突，套用後請到週班表調整。
            </p>
          )}
          <div className="ab-body" inert={busy}>
            <AvailabilityInput value={value} onChange={(next) => { setFailed(false); setOverride(next); }} fmt={fmt} minShiftHours={store!.settings.auto.minShiftHours} />
            <button className="btn primary" onClick={() => apply(false)} disabled={!canSave}>
              {busy ? '儲存中…' : `儲存這 ${selected.length} 天`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
