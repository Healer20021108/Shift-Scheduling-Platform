import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DISTRIBUTIONS, type Distribution, effectiveAvailability, employeeLimits, isPlain, type ProposedShift } from '../../shared/autoschedule';
import { applyDayAction, projectEntries, reviewPreview, type DayAction } from '../../shared/dayEdit';
import { coverage, isWorking, shortName } from '../../shared/calc';
import { WEEKDAY_ZH, addDays, isValidDate, isWeekend, shortDate, startOfWeek, todayLocal, weekDates } from '../../shared/dates';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import { SHIFT_PREFERENCE_LABEL, type Availability, type DayAvailability, type Employee, type Entry, type SpecialDay } from '../../shared/types';
import { api, type AutoPreview } from '../api';
import { useApp } from '../context';
import { navigate, useIsPhone } from '../hooks';
import { DemandSummary } from '../components/DemandSummary';
import { AvailabilityInput, availabilityText, invalidWindow } from '../components/availability';
import { OFF_LABEL } from '../components/shift';
import { SpecialBadge, dateRangeLabel, specialNeedText } from '../components/specialDays';
import { Empty, Icon, Modal } from '../components/ui';
import { PreferenceChip } from '../components/shiftPreference';
import { CoverageMini, CoverageGuides, coverageScale } from '../components/CoverageMini';
import { DayEditor } from './DayEditor';

interface AvTarget {
  employee: Employee;
  date: string;
  current: DayAvailability;
}

export function AutoView({ date }: { date: string | null }) {
  const { store, employees, allEmployees, canEdit, timeFormat: fmt, run, notify } = useApp();
  const settings = store!.settings;
  const rules = settings.auto;
  const isPhone = useIsPhone();
  const weekStart = startOfWeek(date && isValidDate(date) ? date : addDays(todayLocal(), 7));
  const dates = useMemo(() => weekDates(weekStart), [weekStart]);

  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [overrides, setOverrides] = useState<Availability[]>([]);
  const [specials, setSpecials] = useState<SpecialDay[]>([]);
  const [editing, setEditing] = useState<AvTarget | null>(null);
  const [mode, setMode] = useState<'keep' | 'replace'>('keep');
  const [weekly, setWeekly] = useState<Distribution>('balanced');
  const [daily, setDaily] = useState<Partial<Record<number, Distribution>>>({});
  const distribution = dates.map((_, d) => daily[d] ?? weekly);
  const [preview, setPreview] = useState<AutoPreview | null>(null);
  /** 自動排出來、還沒手動調整的版本（復原用） */
  const [base, setBase] = useState<AutoPreview | null>(null);
  const [dayEdit, setDayEdit] = useState<{ date: string; focus: number | null } | null>(null);
  const closeDayEdit = useCallback(() => setDayEdit(null), []);
  const [busy, setBusy] = useState(false);
  const reqId = useRef(0);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const [sched, av] = await Promise.all([
      api.schedule(store!.id, weekStart, addDays(weekStart, 6)),
      api.availability(store!.id, weekStart, addDays(weekStart, 6)),
    ]);
    if (id !== reqId.current) return;
    setEntries(sched.entries);
    setSpecials(sched.specialDays);
    setOverrides(av);
  }, [store, weekStart]);

  useEffect(() => {
    setMode('keep');
    setWeekly('balanced');
    setDaily({});
    setEntries(null);
    setPreview(null);
    setBase(null);
    setDayEdit(null);
    setEditing(null);
    setBusy(false);
    run(load);
    return () => { reqId.current++; };
  }, [load, run]);

  // 一進來先給一張空白班表，可以自己排，也可以按「自動排班」
  const hasDraft = !!preview && preview.mode === mode && preview.weekStart === weekStart;
  useEffect(() => {
    if (entries && canEdit && employees.length && !hasDraft) loadDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, canEdit, mode, employees.length]);

  const entryOf = useMemo(() => {
    const m = new Map<string, Entry>();
    for (const e of entries ?? []) if (e.employeeId !== null) m.set(`${e.employeeId}|${e.date}`, e);
    return m;
  }, [entries]);

  const activeIds = new Set(employees.map((emp) => emp.id));
  const plainCount = (entries ?? []).filter((e) => e.employeeId !== null && activeIds.has(e.employeeId) && isPlain(e)).length;

  const limitedCount = new Set(overrides.filter((av) => activeIds.has(av.employeeId) && av.kind !== 'any').map((av) => av.employeeId)).size;

  function changeMode(next: 'keep' | 'replace') {
    if (!confirmDrop()) return;
    setMode(next);
    setPreview(null);
    setBase(null);
    setDayEdit(null);
  }

  /** 草稿裡已經有班時先確認，避免清空或換模式時弄丟 */
  function confirmDrop() {
    return !preview?.shifts.length || window.confirm('這週排好的草稿會清空，確定？');
  }

  /**
   * 向伺服器要一份草稿。
   * blank：不自動排班，只檢查；fixed：使用者自己排的班，自動排班時保留。
   * draftBlank：草稿是不是還沒自動排過（預設同 blank）；keepBase：「復原這天」仍回到上次排出來的樣子。
   */
  async function request(opts: { blank: boolean; onlyDay?: number; fixed?: ProposedShift[]; manual?: string[]; draftBlank?: boolean; keepBase?: boolean }) {
    const id = reqId.current;
    setBusy(true);
    const r = await run(() => api.autoSchedule(store!.id, weekStart, mode, undefined, { blank: opts.blank, fixed: opts.fixed, distribution, onlyDay: opts.onlyDay }));
    if (id !== reqId.current) return;
    setBusy(false);
    if (!r) return;
    if (opts.onlyDay !== undefined && preview && r.revision !== preview.revision) {
      notify('班表或排班條件已變更，請重新確認整週草稿。', 'error');
      return;
    }
    const draft: AutoPreview = { ...r, blank: opts.draftBlank ?? opts.blank, manual: opts.manual ?? [] };
    if (opts.onlyDay !== undefined && base) {
      const day = dates[opts.onlyDay];
      const onDay = (k: string) => k.endsWith(`|${day}`);
      draft.editedDays = preview?.editedDays?.filter((d) => d !== day);
      setBase({
        ...draft,
        shifts: [...base.shifts.filter((x) => x.date !== day), ...draft.shifts.filter((x) => x.date === day)],
        manual: [...(base.manual ?? []).filter((k) => !onDay(k)), ...(draft.manual ?? []).filter(onDay)],
      });
      setPreview(draft);
      return;
    }
    setPreview(draft);
    setBase((b) => (opts.keepBase && b ? { ...draft, shifts: b.shifts, manual: b.manual } : draft));
  }

  /** 可上班時間或班表變了：保留草稿，重新檢查 */
  function recheck() {
    if (!preview) return;
    return request({ blank: true, fixed: preview.shifts, manual: preview.manual, draftBlank: preview.blank, keepBase: true });
  }

  /** 一開始給一張空白班表，讓使用者自己排 */
  function loadDraft() {
    setDayEdit(null);
    return request({ blank: true });
  }

  /** 自動排班：保留使用者自己排的班，只排其餘的空缺 */
  function autoFill(onlyDay?: number) {
    setDayEdit(null);
    const manual = new Set(preview?.manual ?? []);
    const fixed = (preview?.shifts ?? []).filter((x) =>
      (onlyDay !== undefined && x.date !== dates[onlyDay]) || manual.has(`${x.employeeId}|${x.date}`));
    return request({ blank: false, onlyDay, fixed, manual: [...manual] });
  }

  function clearDraft() {
    if (!confirmDrop()) return;
    loadDraft();
  }

  /** 修改草稿後重新檢查整週（不重新排班） */
  function editShifts(shifts: ProposedShift[], manual = preview?.manual ?? []) {
    if (!preview || !base) return;
    const review = reviewPreview(preview.context, shifts, preview.replacedIds);
    const sig = (list: ProposedShift[], d: string) =>
      list.filter((x) => x.date === d).map((x) => `${x.employeeId}|${x.start}|${x.end}`).sort().join(',');
    const original = new Map(base.employees.map((st) => [st.employeeId, st]));
    setPreview({
      ...preview,
      shifts,
      manual,
      issues: review.issues,
      totalHours: review.totalHours,
      score: review.score,
      metrics: review.metrics,
      dayHours: review.dayHours,
      // 給的班與公平工時看的是排班時的條件，不因手動調整改變
      employees: review.employees.map((st) => {
        const o = original.get(st.employeeId);
        return o ? { ...st, capacity: o.capacity, offeredHours: o.offeredHours, fairHours: o.fairHours } : st;
      }),
      editedDays: dates.filter((d) => sig(shifts, d) !== sig(base.shifts, d)),
    });
  }

  /** 單日調整：換人、改時間、移除或加一個班。動過的班都算自己排的，下次自動排班時保留 */
  function onAction(a: DayAction) {
    if (!preview) return;
    const manual = new Set(preview.manual ?? []);
    const key = (employeeId: number) => `${employeeId}|${a.date}`;
    if (a.type === 'remove') manual.delete(key(a.employeeId));
    else {
      if (a.type === 'replace') manual.delete(key(a.from));
      manual.add(key(a.employeeId));
    }
    editShifts(applyDayAction(preview.shifts, a), [...manual]);
  }

  function resetDay(date: string) {
    if (!preview || !base) return;
    const onDay = (k: string) => k.endsWith(`|${date}`);
    editShifts(
      [...preview.shifts.filter((x) => x.date !== date), ...base.shifts.filter((x) => x.date === date)],
      [...(preview.manual ?? []).filter((k) => !onDay(k)), ...(base.manual ?? []).filter(onDay)],
    );
  }

  async function apply() {
    if (!preview || busy || !canEdit || preview.weekStart !== weekStart || preview.mode !== mode) return;
    if (preview.replacedIds.length && !window.confirm(`會刪除本週 ${preview.replacedIds.length} 個原本排好的班，換成新的班表。確定套用？`)) return;
    const id = reqId.current;
    setBusy(true);
    const r = await run(() => api.applyAutoSchedule(store!.id, preview));
    if (id !== reqId.current) return;
    setBusy(false);
    if (r) {
      notify(`已套用 ${r.created} 個班${r.skipped ? `，略過 ${r.skipped} 個已有排班的格子` : ''}`);
      navigate(`#/week/${weekStart}`);
    } else {
      // 多半是班表在這期間被改過：重新載入並檢查，草稿保留
      run(load);
      recheck();
    }
  }

  const label = `${weekStart.replaceAll('-', '/')} – ${shortDate(dates[6])}`;
  const dailyCount = Object.values(daily).filter(Boolean).length;
  const manualKeys = new Set(hasDraft ? (preview?.manual ?? []) : []);
  const manualCount = hasDraft ? (preview?.shifts ?? []).filter((x) => manualKeys.has(`${x.employeeId}|${x.date}`)).length : 0;

  return (
    <div className="page">
      <div className="toolbar">
        <div className="nav-group">
          <button className="icon-btn" onClick={() => navigate(`#/auto/${addDays(weekStart, -7)}`)} aria-label="上一週">
            <Icon name="left" />
          </button>
          <h1 className="period">{label}</h1>
          <button className="icon-btn" onClick={() => navigate(`#/auto/${addDays(weekStart, 7)}`)} aria-label="下一週">
            <Icon name="right" />
          </button>
        </div>
        <a className="btn small" href={`#/week/${weekStart}`}>
          <Icon name="week" size={16} /> 看這週班表
        </a>
      </div>

      {employees.length === 0 ? (
        <Empty>
          <p>這間門市還沒有啟用中的員工。</p>
          {canEdit ? (
            <a className="btn primary" href="#/employees/new"><Icon name="plus" size={16} /> 新增員工</a>
          ) : (
            <a href="#/employees">查看員工名單</a>
          )}
        </Empty>
      ) : !entries ? (
        <div className="loading">載入中…</div>
      ) : (
        <>
          <section className="card step">
            <div className="toolbar">
              <div>
                <h2>排班 · {employees.length} 位員工</h2>
                {mode === 'replace' && plainCount > 0 ? (
                  <p className="error-text" role="alert">
                    整週重新排。套用時將取代本週的 {plainCount} 個一般班。
                  </p>
                ) : (
                  <p className="hint">
                    {canEdit ? '點下面班表的日期或格子，自己挑當天誰上班；也可以按「自動排班」幫你排。' : ''}
                    {mode === 'keep' ? '已排好的班會保留。' : '整週重新排，本週沒有可取代的一般班。'}
                    {canEdit && '按「套用到週班表」才會儲存。'}
                  </p>
                )}
              </div>
              {canEdit ? (
                <div className="auto-fill">
                  <button className="btn primary" onClick={() => autoFill()} disabled={busy}>
                    <Icon name="spark" size={16} />
                    {busy ? '處理中…' : '自動排班'}
                  </button>
                  {manualCount > 0 && <small className="muted">保留你排的 {manualCount} 個班，只排其餘空缺</small>}
                </div>
              ) : (
                <span className="hint">登入管理者後才能排班。</span>
              )}
            </div>
            {canEdit && (
              <div className="distribution">
                <div className="action-group">
                  <label htmlFor="week-distribution"><b>整週排班偏好</b></label>
                  <select id="week-distribution" value={weekly} disabled={busy}
                    onChange={(e) => setWeekly(e.target.value as Distribution)}>
                    {Object.entries(DISTRIBUTIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                  {dailyCount > 0 && <button className="btn small" disabled={busy} onClick={() => setDaily({})}>全部跟隨整週</button>}
                </div>
                <p className="hint">「更多人有班」盡量讓不同員工分到班。「集中排班」優先由一人連續上完，能不拆班就不拆。調整後按「自動排班」產生新草稿。</p>
                <details className="advanced-settings">
                  <summary>按日期調整<small>{dailyCount ? `${dailyCount} 天已另設偏好` : '預設跟隨整週'}</small></summary>
                  <div className="distribution-days">
                    {dates.map((date, d) => (
                      <div className="field" key={date}>
                        <label htmlFor={`distribution-${d}`}>{shortDate(date)}（{WEEKDAY_ZH[d]}）</label>
                        <select id={`distribution-${d}`} value={daily[d] ?? ''} disabled={busy}
                          onChange={(e) => setDaily({ ...daily, [d]: (e.target.value || undefined) as Distribution | undefined })}>
                          <option value="">跟隨整週</option>
                          {Object.entries(DISTRIBUTIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                        </select>
                        {hasDraft && !preview.blank && (
                          <button className="btn small" disabled={busy} onClick={() => autoFill(d)}>只重排這天</button>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              </div>
            )}
            {specials.length > 0 && (
              <ul className="special-week no-print">
                {specials.map((sp) => (
                  <li key={sp.date}>
                    <b>{dateRangeLabel([sp.date])}</b>
                    <span className={`special-badge${sp.minStaff !== null ? ' need' : ''}`}>{sp.name}</span>
                    <span>{specialNeedText(sp, fmt) || '只標記'}</span>
                    {sp.note && <small className="muted">{sp.note}</small>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {preview && hasDraft && canEdit && (
            <PreviewPanel
              preview={preview}
              employees={employees}
              dates={dates}
              entryOf={entryOf}
              fmt={fmt}
              isPhone={isPhone}
              busy={busy}
              manual={manualKeys}
              onOpenDay={(d, focus = null) => setDayEdit({ date: d, focus })}
              onApply={apply}
              onAnother={() => autoFill()}
              onClear={clearDraft}
            />
          )}

          {preview && dayEdit && hasDraft && canEdit && (
            <DayEditor
              key={String(dayEdit.focus)}
              data={{
                ctx: preview.context,
                shifts: preview.shifts,
                replacedIds: preview.replacedIds,
                issues: preview.issues,
                stats: preview.employees,
                editedDays: preview.blank ? undefined : preview.editedDays,
              }}
              dates={dates}
              date={dayEdit.date}
              focus={dayEdit.focus}
              fmt={fmt}
              edited={!preview.blank && !!preview.editedDays?.includes(dayEdit.date)}
              busy={busy}
              fixedHint="到週班表修改"
              onDate={(d) => setDayEdit({ date: d, focus: null })}
              onAction={onAction}
              onReset={() => resetDay(dayEdit.date)}
              onClose={closeDayEdit}
            />
          )}

          <section className="card step">
            <details className="advanced-settings">
              <summary>
                可上班時間
                <small>{limitedCount > 0 && `${limitedCount} 人有時段限制。`}未填視為全天可排，休假除外。</small>
              </summary>
              <div className="step">
                <p className="hint">
                  已帶入<a href="#/employees">員工的可上班月曆</a>。{canEdit && '點選格子可修改時間。'}畫休、排休和請假當天都不排班。
                </p>
                <AvailabilityGrid
                  employees={employees}
                  dates={dates}
                  specials={specials}
                  overrides={overrides}
                  entryOf={entryOf}
                  fmt={fmt}
                  canEdit={canEdit && !busy}
                  isPhone={isPhone}
                  onEdit={setEditing}
                />
              </div>
            </details>
            <details className="advanced-settings">
              <summary>進階設定<small>整週重新排、排班規則與特殊日</small></summary>
              <div className="step">
                <div className="mode-options">
                  <label className={`mode-option${mode === 'keep' ? ' active' : ''}`}>
                    <input type="radio" name="mode" checked={mode === 'keep'} disabled={busy || !canEdit} onChange={() => changeMode('keep')} />
                    <span>
                      <b>只排空白格</b>
                      <small>保留這週已經排好的班{plainCount ? `（${plainCount} 個）` : ''}</small>
                    </span>
                  </label>
                  <label className={`mode-option${mode === 'replace' ? ' active' : ''}`}>
                    <input type="radio" name="mode" checked={mode === 'replace'} disabled={busy || !canEdit} onChange={() => changeMode('replace')} />
                    <span>
                      <b>整週重新排</b>
                      <small>保留畫休、排休、請假、外店支援與教育訓練</small>
                    </span>
                  </label>
                </div>
                <div className="action-group">
                  <a className="btn small" href="#/settings/auto-rules">修改排班規則</a>
                  <a className="btn small" href="#/settings/special-days">節日與特殊日</a>
                  <a className="btn small" href="#/employees">員工工時與能力</a>
                </div>
                <RulesSummary />
              </div>
            </details>
            <DemandSummary settings={settings} employees={employees} fmt={fmt} dates={dates} specials={specials} collapsible />
          </section>
        </>
      )}

      {editing && (
        <AvailabilityEditor
          target={editing}
          weekDates={dates}
          fmt={fmt}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            run(load);
            recheck();
          }}
        />
      )}
    </div>
  );

  function RulesSummary() {
    const sameCounts = (arr: number[]) => (arr.every((v) => v === arr[0]) ? `${arr[0]} 人` : arr.map((v, i) => `${WEEKDAY_ZH[i]}${v}`).join(' '));
    const nameOf = (id: number) => {
      const e = allEmployees.find((x) => x.id === id);
      return e ? shortName(e) + (e.active ? '' : '（已停用）') : '已刪除';
    };
    return (
      <ul className="rules-summary">
        <li>
          <b>開店</b>提前 {rules.openPrep} 小時，{sameCounts(rules.openCount)}
          {rules.openSkill && `，至少一位「${rules.openSkill}」`}
        </li>
        <li>
          <b>收店</b>打烊後 {rules.closeAfter} 小時，{sameCounts(rules.closeCount)}
          {rules.closeSkill && `，至少一位「${rules.closeSkill}」`}
        </li>
        <li>
          <b>人力</b>每個時段至少 {settings.minStaff} 人
          {rules.peaks.map((p, i) => (
            <span key={i}>
              ；{p.days.length === 7 ? '每天' : p.days.map((d) => WEEKDAY_ZH[d]).join('')} {formatTime(p.from, fmt)}–{formatTime(p.to, fmt)} 至少 {p.min} 人
            </span>
          ))}
          {rules.leadSkill && `；隨時要有一位「${rules.leadSkill}」`}
        </li>
        <li>
          <b>班別</b>每班 {rules.minShiftHours}–{rules.maxShiftHours} 小時，每週最多 {rules.maxDaysPerWeek} 天；正職 {rules.ftMinHours}–{rules.ftMaxHours} 小時，兼職最多{' '}
          {rules.ptMaxHours} 小時
        </li>
        <li>
          <b>公平</b>兼職工時依每個人給的班（可上班時數）按比例分配，給得多的人排得多
          {(['more', 'less'] as const).map((p) => {
            const names = allEmployees.filter((e) => e.active && e.shiftPreference === p).map(shortName);
            return names.length ? <span key={p}>；{SHIFT_PREFERENCE_LABEL[p]}：{names.join('、')}</span> : null;
          })}
        </li>
        {rules.conflicts.length > 0 && (
          <li>
            <b>不同班</b>
            {rules.conflicts.map((c) => `${nameOf(c.a)} × ${nameOf(c.b)}`).join('、')}
          </li>
        )}
        {rules.together.length > 0 && (
          <li>
            <b>一起上</b>
            {rules.together.map((c) => `${nameOf(c.a)} ＋ ${nameOf(c.b)}`).join('、')}
          </li>
        )}
        {rules.offTogether.length > 0 && (
          <li>
            <b>一起休</b>
            {rules.offTogether.map((c) => `${nameOf(c.a)} ＋ ${nameOf(c.b)}`).join('、')}
          </li>
        )}
      </ul>
    );
  }
}

function AvailabilityGrid({
  employees,
  dates,
  specials,
  overrides,
  entryOf,
  fmt,
  canEdit,
  isPhone,
  onEdit,
}: {
  employees: Employee[];
  dates: string[];
  specials: SpecialDay[];
  overrides: Availability[];
  entryOf: Map<string, Entry>;
  fmt: TimeFormat;
  canEdit: boolean;
  isPhone: boolean;
  onEdit: (t: AvTarget) => void;
}) {
  const { store } = useApp();
  const rules = store!.settings.auto;
  const specialOf = new Map(specials.map((s) => [s.date, s]));

  const cell = (emp: Employee, d: string) => {
    const entry = entryOf.get(`${emp.id}|${d}`);
    const av = effectiveAvailability(emp.id, d, overrides);
    if (entry && !isWorking(entry)) {
      return { cls: `av-off ${OFF_LABEL[entry.type]?.cls ?? ''}`, text: OFF_LABEL[entry.type]?.short ?? '', sub: '', editable: false, av };
    }
    if (emp.hireDate && d < emp.hireDate) {
      return { cls: 'av-none', text: '未到職', sub: entry ? '已有排班' : '', editable: false, av };
    }
    const shift = entry && isWorking(entry) ? `已排 ${formatTime(entry.start, fmt)}–${formatTime(entry.end, fmt)}` : '';
    return { cls: `av-${av.kind}`, text: availabilityText(av, fmt), sub: shift, editable: canEdit, av };
  };

  if (isPhone) {
    return (
      <ul className="person-list">
        {employees.map((emp) => {
          const lim = employeeLimits(emp, rules);
          return (
            <li key={emp.id} className="person-card flat">
              <div className="pc-head">
                <span className="si-name">{shortName(emp)}</span>
                <span className="muted">
                  {emp.employmentType === 'FT' ? '正職' : '兼職'} {lim.minHours ? `${lim.minHours}–` : '≤'}
                  {lim.maxHours}h
                </span>
                <PreferenceChip value={emp.shiftPreference} />
              </div>
              <div className="pc-days">
                {dates.map((d, di) => {
                  const c = cell(emp, d);
                  return (
                    <button
                      key={d}
                      className={`pc-day av-cell ${c.cls}${isWeekend(d) ? ' weekend' : ''}${specialOf.get(d)?.minStaff ? ' special' : ''}`}
                      disabled={!c.editable}
                      onClick={() => onEdit({ employee: emp, date: d, current: c.av })}
                    >
                      <span className="wd">{WEEKDAY_ZH[di]}</span>
                      <span className="t">{c.text}</span>
                      {c.sub && <i className="av-has-shift" />}
                    </button>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="table-wrap flat">
      <table className="week-table av-table hover-grid">
        <thead>
          <tr>
            <th className="sticky-col corner">員工</th>
            {dates.map((d, di) => (
              <th key={d} className={isWeekend(d) ? 'weekend' : ''}>
                <div className="th-day">{WEEKDAY_ZH[di]}</div>
                <div className="th-date">{shortDate(d)}</div>
                <SpecialBadge sp={specialOf.get(d)} fmt={fmt} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {employees.map((emp) => {
            const lim = employeeLimits(emp, rules);
            return (
              <tr key={emp.id}>
                <th className="sticky-col emp-cell">
                  <a className="emp-name" href={`#/calendar/${emp.id}/${dates[0].slice(0, 7)}`} title="打開可上班月曆">
                    {shortName(emp)}
                  </a>
                  <div className="emp-sub">
                    {emp.employmentType === 'FT' ? '正職' : '兼職'} {lim.minHours ? `${lim.minHours}–` : '≤ '}
                    {lim.maxHours}h · {lim.maxDays}天
                    {!emp.canOpen && ' · 不開'}
                    {!emp.canClose && ' · 不收'}
                    {emp.shiftPreference !== 'normal' && <> <PreferenceChip value={emp.shiftPreference} /></>}
                  </div>
                </th>
                {dates.map((d) => {
                  const c = cell(emp, d);
                  return (
                    <td key={d} className={c.cls}>
                      <button className="cell-btn av-btn" disabled={!c.editable} onClick={() => onEdit({ employee: emp, date: d, current: c.av })}>
                        <span>{c.text}</span>
                        {c.sub && <small>{c.sub}</small>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="legend av-legend">
        <span>
          <i className="lg av-any" />可以
        </span>
        <span>
          <i className="lg av-window" />只能某段時間
        </span>
        <span>
          <i className="lg av-none" />不能上班
        </span>
      </div>
    </div>
  );
}

function AvailabilityEditor({
  target,
  weekDates: dates,
  fmt,
  onClose,
  onSaved,
}: {
  target: AvTarget;
  weekDates: string[];
  fmt: TimeFormat;
  onClose: () => void;
  onSaved: (list: Availability[]) => void;
}) {
  const { store, run } = useApp();
  const [value, setValue] = useState<DayAvailability>(target.current);
  const [wholeWeek, setWholeWeek] = useState(false);
  const di = dates.indexOf(target.date);

  async function save() {
    const r = await run(() =>
      api.saveAvailability(store!.id, {
        employeeId: target.employee.id,
        dates: wholeWeek ? dates : [target.date],
        kind: value.kind,
        from: value.from,
        to: value.to,
      }),
    );
    if (r) onSaved(r);
  }

  return (
    <Modal
      title={
        <>
          {shortName(target.employee)}
          <span className="muted">
            {' '}
            · {shortDate(target.date)}（{WEEKDAY_ZH[di]}）
          </span>
        </>
      }
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={invalidWindow(value)} onClick={() => save()}>
            儲存
          </button>
        </>
      }
    >
      <div className="form">
        <AvailabilityInput value={value} onChange={setValue} fmt={fmt} minShiftHours={store!.settings.auto.minShiftHours} />
        <label className="check-inline">
          <input type="checkbox" checked={wholeWeek} onChange={(e) => setWholeWeek(e.target.checked)} />
          這週每天都套用
        </label>
        <p className="hint">
          想提前填好幾週，可以到{' '}
          <a href={`#/calendar/${target.employee.id}/${target.date.slice(0, 7)}`}>{shortName(target.employee)} 的可上班月曆</a>。
        </p>
      </div>
    </Modal>
  );
}

function DraftCoverage({ preview, dates, fmt, busy, onOpenDay }: {
  preview: AutoPreview;
  dates: string[];
  fmt: TimeFormat;
  busy: boolean;
  onOpenDay: (date: string) => void;
}) {
  const days = useMemo(() => {
    const { context, shifts, replacedIds } = preview;
    const entries = projectEntries(context, shifts, replacedIds);
    return dates.map((date, d) => coverage(date, d, entries, context.settings, context.specialDays.find((s) => s.date === date), 'exact'));
  }, [preview, dates]);
  const scale = coverageScale(days);
  const shortDays = days.filter((day) => day.gaps.length).length;
  return (
    <section className="draft-coverage" aria-label="草稿人力分布">
      <div className="action-group">
        <b>人力分布</b>
        <strong aria-live="polite" style={{ color: shortDays ? 'var(--red)' : 'var(--ok)' }}>
          {shortDays ? `${shortDays} 天缺人` : '各時段人數充足'}
        </strong>
        <small className="muted">紅色代表人數不足，點日期可調整。含外援，不含外派及訓練。</small>
      </div>
      <div className="draft-days">
        {days.map(({ slots, gaps, end }, d) => (
          <button type="button" className="draft-day" key={dates[d]} disabled={busy} onClick={() => onOpenDay(dates[d])}>
            <b>{shortDate(dates[d])}（{WEEKDAY_ZH[d]}）</b>
            {slots.length ? (
              <>
                <div className="coverage-big">
                  <div className="coverage-scale" style={{ height: scale.height }}>
                    <CoverageGuides peak={scale.peak} labels />
                  </div>
                  <CoverageMini slots={slots} gaps={gaps} fmt={fmt} scale={scale} />
                  <div className="coverage-axis">
                    <span>{formatTime(slots[0].time, fmt)}</span>
                    <span>{formatTime(end, fmt)}</span>
                  </div>
                </div>
                {gaps.length ? gaps.map((gap) => (
                  <div className="draft-gap" key={gap.from}>
                    <span>{formatTime(gap.from, fmt)}–{formatTime(gap.to, fmt)}</span>
                    <strong>缺 {gap.need - gap.minCount} 人</strong>
                  </div>
                )) : <span className="draft-ok">人數充足</span>}
              </>
            ) : <span className="muted">公休</span>}
          </button>
        ))}
      </div>
    </section>
  );
}

function PreviewPanel({
  preview,
  employees,
  dates,
  entryOf,
  fmt,
  isPhone,
  busy,
  manual,
  onOpenDay,
  onApply,
  onAnother,
  onClear,
}: {
  preview: AutoPreview;
  employees: Employee[];
  dates: string[];
  entryOf: Map<string, Entry>;
  fmt: TimeFormat;
  isPhone: boolean;
  busy: boolean;
  /** 使用者自己排的班（員工 id|日期） */
  manual: Set<string>;
  onOpenDay: (date: string, focus?: number | null) => void;
  onApply: () => void;
  onAnother: () => void;
  onClear: () => void;
}) {
  const { metrics, dayHours } = preview;
  const replaced = new Set(preview.replacedIds);
  const proposed = new Map(preview.shifts.map((s) => [`${s.employeeId}|${s.date}`, s]));
  const stats = new Map(preview.employees.map((s) => [s.employeeId, s]));
  const errors = preview.issues.filter((i) => i.level === 'error');
  const warns = preview.issues.filter((i) => i.level === 'warn');
  const empName = (id: number | null) => {
    const e = employees.find((x) => x.id === id);
    return e ? shortName(e) : '';
  };

  const issues = [...errors, ...warns].map((i, k) => (
    <li key={k} className={i.level}>
      {i.date && <b>{`${shortDate(i.date)}（${WEEKDAY_ZH[dates.indexOf(i.date)]}）`}</b>}
      {i.employeeId !== null && <b>{empName(i.employeeId)}</b>} {i.message}
    </li>
  ));

  // 草稿裡也有自動排的班時，才標出哪些是自己排的
  const mixed = preview.shifts.some((x) => !manual.has(`${x.employeeId}|${x.date}`));
  const edited = new Set(preview.blank ? [] : (preview.editedDays ?? []));
  const dayErrors = new Set(errors.map((i) => i.date));
  const empty = preview.shifts.length === 0;
  const cellOf = (emp: Employee, d: string) => {
    const p = proposed.get(`${emp.id}|${d}`);
    if (p) return { kind: 'new' as const, start: p.start, end: p.end, changed: mixed && manual.has(`${emp.id}|${d}`) };
    const e = entryOf.get(`${emp.id}|${d}`);
    if (!e || replaced.has(e.id)) return null;
    if (isWorking(e)) return { kind: 'kept' as const, start: e.start as number, end: e.end as number, entry: e };
    return { kind: 'off' as const, entry: e };
  };

  const ptHours = preview.employees.filter((s) => employees.find((e) => e.id === s.employeeId)?.employmentType !== 'FT').map((s) => s.hours);
  const spread = ptHours.length ? Math.max(...ptHours) - Math.min(...ptHours) : 0;
  return (
    <section className="card preview">
      <div className="preview-head">
        <h2>{preview.blank ? '班表草稿' : '建議班表'}</h2>
        <div className="preview-stats">
          <span>
            <b>{preview.shifts.length}</b> 個新班
          </span>
          <span>
            <b>{preview.employees.filter((emp) => emp.hours > 0).length}</b> 人有班
          </span>
          <span>
            已排總工時 <b>{formatHours(metrics.scheduledHours)}</b>
          </span>
          {metrics.diffHours !== null && (
            <span className={metrics.diffHours > 0 ? 'bad' : ''}>
              {metrics.diffHours > 0 ? '超出目標' : '剩餘時數'} <b>{formatHours(Math.abs(metrics.diffHours))}</b> 小時
            </span>
          )}
          {preview.replacedIds.length > 0 && <span className="bad">取代 {preview.replacedIds.length} 個原班</span>}
          {!empty && <span className={errors.length ? 'bad' : 'good'}>{errors.length ? `${errors.length} 項需處理` : '人力需求已排滿'}</span>}
          {!empty && warns.length > 0 && <span>{warns.length} 項提醒</span>}
        </div>
      </div>

      {empty ? (
        <p className="hint draft-empty">
          {preview.blank ? '還沒排任何班。' : '沒有排出新的班。'}點日期或格子挑當天誰上班，或按上面的「自動排班」。
        </p>
      ) : issues.length > 0 && (
        <div>
          <ul className="warn-list preview-issues">{issues.slice(0, 2)}</ul>
          {issues.length > 2 && (
            <details className="advanced-settings">
              <summary>其餘 {issues.length - 2} 項排班提醒</summary>
              <ul className="warn-list preview-issues">{issues.slice(2)}</ul>
            </details>
          )}
        </div>
      )}

      <DraftCoverage preview={preview} dates={dates} fmt={fmt} busy={busy} onOpenDay={onOpenDay} />

      <div className="preview-day-bar no-print" role="group" aria-label="單日調整">
        <span className="label">{preview.blank ? '逐日排班' : '單日調整'}</span>
        {dates.map((d, di) => (
          <button
            key={d}
            type="button"
            className={`${edited.has(d) ? 'edited' : ''}${dayErrors.has(d) ? ' has-error' : ''}`}
            onClick={() => onOpenDay(d)}
            aria-label={`調整 ${shortDate(d)}（${WEEKDAY_ZH[di]}）${edited.has(d) ? '，已調整' : ''}${dayErrors.has(d) ? '，有問題' : ''}`}
            title={`${shortDate(d)}：換人、改時間或加一個班`}
          >
            {WEEKDAY_ZH[di]}
          </button>
        ))}
        <span className="muted">
          {isPhone ? '點日期或格子' : '點日期、表頭或格子'}
          {preview.blank ? '挑誰上班，會列出當天可以的人與時段' : '可以換人、改時間'}
        </span>
      </div>

      {isPhone ? (
        <ul className="person-list">
          {employees.map((emp) => {
            const st = stats.get(emp.id);
            return (
              <li key={emp.id} className="person-card flat">
                <div className="pc-head">
                  <span className="si-name">{shortName(emp)}</span>
                  <PreferenceChip value={emp.shiftPreference} />
                  <span className="muted">
                    開{st?.opens ?? 0} 收{st?.closes ?? 0}
                  </span>
                  <span className={`pc-hours${st && st.hours < st.minHours ? ' bad' : ''}`}>{formatHours(st?.hours ?? 0)}h</span>
                </div>
                <div className="pc-days">
                  {dates.map((d, di) => {
                    const c = cellOf(emp, d);
                    return (
                      <button
                        type="button"
                        key={d}
                        className={`pc-day ${c ? `pv-${c.kind}` : ''}${c?.kind === 'off' ? ` has-${c.entry.type}` : ''}${isWeekend(d) ? ' weekend' : ''}${c?.kind === 'new' && c.changed ? ' pv-changed' : ''}`}
                        onClick={() => onOpenDay(d, emp.id)}
                        aria-label={`調整 ${shortDate(d)} ${shortName(emp)}`}
                      >
                        <span className="wd">{WEEKDAY_ZH[di]}</span>
                        {c && c.kind !== 'off' ? (
                          <>
                            <span className="t">{formatTime(c.start, fmt)}</span>
                            <span className="t">{formatTime(c.end, fmt)}</span>
                          </>
                        ) : (
                          <span className="t off">{c?.kind === 'off' ? OFF_LABEL[c.entry.type]?.short : ''}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="table-wrap flat">
          <table className="week-table preview-table hover-grid">
            <thead>
              <tr>
                <th className="sticky-col corner">員工</th>
                {dates.map((d, di) => (
                  <th key={d} className={isWeekend(d) ? 'weekend' : ''}>
                    <button type="button" className="th-edit" onClick={() => onOpenDay(d)} title="單日調整：換人、改時間或加一個班">
                      <div className="th-day">{WEEKDAY_ZH[di]}</div>
                      <div className="th-date">{shortDate(d)}</div>
                    </button>
                  </th>
                ))}
                <th className="total-col">工時</th>
                <th className="total-col">天數</th>
                <th className="total-col">開／收</th>
              </tr>
            </thead>
            <tbody>
              {employees.map((emp) => {
                const st = stats.get(emp.id);
                return (
                  <tr key={emp.id}>
                    <th className="sticky-col emp-cell">
                      <div className="emp-name">{shortName(emp)}</div>
                      <div className="emp-sub">
                        {emp.employmentType === 'FT' ? '正職' : '兼職'}
                        {emp.shiftPreference !== 'normal' && <> <PreferenceChip value={emp.shiftPreference} /></>}
                      </div>
                    </th>
                    {dates.map((d) => {
                      const c = cellOf(emp, d);
                      return (
                        <td
                          key={d}
                          className={`pv-click${c ? ` pv-${c.kind}${c.kind === 'off' ? ` has-${c.entry.type}` : ''}` : ''}`}
                          onClick={() => onOpenDay(d, emp.id)}
                        >
                          {c && c.kind !== 'off' ? (
                            <div className="pv-cell">
                              <span>
                                {formatTime(c.start, fmt)}–{formatTime(c.end, fmt)}
                              </span>
                              {c.kind === 'kept' && <small>原本的班</small>}
                              {c.kind === 'new' && c.changed && <small className="pv-edited">自己排</small>}
                            </div>
                          ) : c?.kind === 'off' ? (
                            <div className="pv-cell off">{OFF_LABEL[c.entry.type]?.short}</div>
                          ) : null}
                        </td>
                      );
                    })}
                    <td className={`total-col${st && st.hours < st.minHours - 0.01 ? ' mismatch' : ''}`} title={st ? hoursTip(st) : ''}>
                      {formatHours(st?.hours ?? 0)}
                      <small className="range">
                        {st?.minHours ? `${st.minHours}–` : '≤'}
                        {st?.maxHours}
                      </small>
                    </td>
                    <td className="total-col">{st?.days ?? 0}</td>
                    <td className="total-col">
                      {st?.opens ?? 0}／{st?.closes ?? 0}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="strong">
                <th className="sticky-col">每日工時</th>
                {dayHours.map((h, i) => (
                  <td key={dates[i]}>{formatHours(h)}</td>
                ))}
                <td className="total-col">{formatHours(dayHours.reduce((a, b) => a + b, 0))}</td>
                <td colSpan={2} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      <details className="advanced-settings">
        <summary>
          工時與成本明細
          <small>
            預估人力成本 ${Math.round(metrics.estLaborCost).toLocaleString('zh-TW')}
            {metrics.estLaborPct !== null && `（${metrics.estLaborPct.toFixed(1)}%）`}
          </small>
        </summary>
        <div className="preview-stats">
          <span>本店生產工時 <b>{formatHours(preview.totalHours)}</b></span>
          {ptHours.length > 1 && <span>兼職工時差距 <b>{formatHours(spread)}</b> 小時</span>}
        </div>
        <p className="hint">總工時含支援、外派及訓練。本店生產工時扣除外派與訓練。
          {metrics.targetCost === null && <a href={`#/week/${preview.weekStart}/metrics`}>在週班表的「人力指標」填寫預估營業額或人力成本目標可比較成本目標。</a>}
        </p>
      </details>

      <div className="btn-row preview-actions">
        <button className="btn primary" onClick={onApply} disabled={busy || !preview.shifts.length}>
          套用到週班表
        </button>
        {!preview.blank && (
          <button className="btn" onClick={onAnother} disabled={busy} title={manual.size ? '保留你自己排的班，其餘重新排' : undefined}>
            換一個版本
          </button>
        )}
        <button className="btn" onClick={onClear} disabled={busy || empty}>
          清空
        </button>
      </div>
    </section>
  );
}

/** 預覽工時欄的說明：範圍，以及兼職依給的班算出的公平工時 */
function hoursTip(st: AutoPreview['employees'][number]) {
  const range = `範圍 ${st.minHours ? `${st.minHours}–` : '≤ '}${st.maxHours} 小時`;
  if (st.fairHours === null) return range;
  const pref = st.shiftPreference === 'normal' ? '' : `（${SHIFT_PREFERENCE_LABEL[st.shiftPreference]}）`;
  return `${range}\n給的班 ${formatHours(st.offeredHours)} 小時，公平分配約 ${formatHours(st.fairHours)} 小時${pref}`;
}
