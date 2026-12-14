import { useEffect, useMemo, useRef, useState } from 'react';
import type { AutoEmployeeStat, AutoIssue, ProposedShift } from '../../shared/autoschedule';
import { coverage, shortName } from '../../shared/calc';
import { WEEKDAY_ZH, shortDate, weekdayIndex } from '../../shared/dates';
import { dayOptions, firstGap, fitShift, projectEntries, shiftHours, type DayAction, type DayOption, type ScheduleContext } from '../../shared/dayEdit';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import { PreferenceChip } from '../components/shiftPreference';
import { Icon, Modal, TimeSelect } from '../components/ui';
import './DayEditor.css';

/** replace：換掉某人的班；add：加一個班 */
type Picking = { mode: 'replace'; employeeId: number; start: number; end: number } | { mode: 'add'; start: number; end: number };

/** 單日調整需要的資料：排班頁的草稿或週班表 */
export interface DayEditorData {
  ctx: ScheduleContext;
  /** 可以調整的班 */
  shifts: ProposedShift[];
  /** 被這些班取代、不再算入的原班 id */
  replacedIds: number[];
  issues: AutoIssue[];
  stats: AutoEmployeeStat[];
  /** 調整過的日子 */
  editedDays?: string[];
}

/**
 * 單日調整：改某人的上班時間、換人、移除或加一個班。
 * 每次修改都會立刻重新檢查整週（人力缺口、工時、休息間隔），換人時即時列出其他人可以的時間。
 * 排班頁與週班表共用；排班頁改的是草稿，週班表則直接存檔。
 */
export function DayEditor({
  data,
  dates,
  date,
  focus,
  replace = false,
  fmt,
  edited,
  busy = false,
  hint,
  fixedHint,
  onDate,
  onAction,
  onReset,
  onClose,
}: {
  data: DayEditorData;
  dates: string[];
  date: string;
  /** 點進來的員工 */
  focus: number | null;
  /** 直接打開 focus 這位的換人清單 */
  replace?: boolean;
  fmt: TimeFormat;
  /** 這天調整過（顯示「復原這天」） */
  edited: boolean;
  /** 存檔中，暫時不能再改 */
  busy?: boolean;
  /** 畫面上方的說明 */
  hint?: string;
  /** 不能在這裡改的班（外派、訓練、原本的班）要到哪裡改 */
  fixedHint: string;
  onDate: (date: string) => void;
  onAction: (action: DayAction) => void;
  onReset?: () => void;
  onClose: () => void;
}) {
  const { ctx, shifts, replacedIds } = data;
  const { settings } = ctx;
  const [picking, setPicking] = useState<Picking | null>(null);
  const di = dates.indexOf(date);
  const special = ctx.specialDays.find((s) => s.date === date);

  const options = useMemo(() => dayOptions(ctx, shifts, replacedIds, date), [ctx, shifts, replacedIds, date]);
  const cov = useMemo(
    () => coverage(date, weekdayIndex(date), projectEntries(ctx, shifts, replacedIds), settings, special),
    [ctx, shifts, replacedIds, date, settings, special],
  );
  const stats = useMemo(() => new Map(data.stats.map((s) => [s.employeeId, s])), [data.stats]);
  const issues = data.issues.filter((i) => i.date === date);
  const working = options.filter((o) => o.status === 'working').sort((a, b) => a.shift!.start - b.shift!.start);
  const axis = cov.slots.length ? { from: cov.slots[0].time, to: cov.end } : { from: 7, to: 24 };
  const addPicking = (): Picking => ({ mode: 'add', ...firstGap(ctx, shifts, replacedIds, date) });

  // 打開或換天時：從格子點進來的人沒班 → 打開「加一個班」；要換人 → 打開換人清單；
  // 這天還沒有人上班 → 直接列出可以上班的人
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (opened.current === date) return;
    const first = opened.current === null;
    opened.current = date;
    const mine = first && focus !== null ? options.find((o) => o.employee.id === focus) : undefined;
    if (mine?.status === 'working' && mine.shift?.proposed && replace) {
      setPicking({ mode: 'replace', employeeId: mine.employee.id, start: mine.shift.start, end: mine.shift.end });
    } else if ((mine && mine.status !== 'working') || (!working.length && cov.slots.length)) {
      setPicking(addPicking());
    } else setPicking(null);
    if (mine) window.setTimeout(() => document.querySelector(`.modal [data-emp="${focus}"]`)?.scrollIntoView({ block: 'nearest' }), 50);
  });

  // 加完一個人後，這天還缺人就繼續列出可以補的人
  const keepAdding = useRef(false);
  useEffect(() => {
    if (!keepAdding.current) return;
    keepAdding.current = false;
    setPicking(cov.gaps.length ? addPicking() : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shifts]);

  function setShift(employeeId: number, next: { start: number; end: number } | null) {
    if (busy) return;
    onAction(next ? { type: 'time', employeeId, date, ...next } : { type: 'remove', employeeId, date });
  }
  function retime(time: { start: number; end: number }) {
    setPicking((p) => p && { ...p, ...time });
  }
  function choose(o: DayOption, time: { start: number; end: number }) {
    if (!picking || busy) return;
    if (picking.mode === 'replace') onAction({ type: 'replace', from: picking.employeeId, employeeId: o.employee.id, date, ...time });
    else {
      keepAdding.current = true;
      onAction({ type: 'add', employeeId: o.employee.id, date, ...time });
    }
    setPicking(null);
  }

  const title = (
    <span className="de-title">
      <span>{`${shortDate(date)}（${WEEKDAY_ZH[di]}）單日調整`}</span>
      {special && <span className="special-badge">{special.name}</span>}
    </span>
  );

  return (
    <Modal
      wide
      title={title}
      onClose={onClose}
      footer={
        <>
          {edited && onReset && (
            <button className="btn" onClick={onReset} disabled={busy}>
              <Icon name="undo" size={16} /> 復原這天
            </button>
          )}
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            完成
          </button>
        </>
      }
    >
      <div className="de">
        <div className="de-days" role="tablist" aria-label="選擇日期">
          {dates.map((d, k) => {
            const errs = data.issues.some((i) => i.date === d && i.level === 'error');
            return (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={d === date}
                className={`${d === date ? 'active' : ''}${errs ? ' has-error' : ''}${data.editedDays?.includes(d) ? ' edited' : ''}`}
                onClick={() => onDate(d)}
                title={errs ? '這天有需要處理的問題' : undefined}
              >
                <span>{WEEKDAY_ZH[k]}</span>
                <small>{shortDate(d)}</small>
              </button>
            );
          })}
        </div>

        {hint && <p className="hint de-hint">{hint}</p>}

        {cov.slots.length === 0 ? (
          <p className="hint">這天公休，不需要排班。</p>
        ) : (
          <div className="de-coverage">
            <div className="coverage-mini" aria-hidden="true">
              {cov.slots.map((s) => {
                const max = Math.max(...cov.slots.map((x) => Math.max(x.count, x.need)), 1);
                return (
                  <span
                    key={s.time}
                    className={s.count < s.need ? 'low' : s.count > s.need ? 'over' : ''}
                    style={{ height: `${Math.max(8, (s.count / max) * 100)}%` }}
                    title={`${formatTime(s.time, fmt)} ${s.count} 人（需要 ${s.need} 人）`}
                  />
                );
              })}
            </div>
            <div className="coverage-axis">
              <span>{formatTime(axis.from, fmt)}</span>
              <span>每半小時人數</span>
              <span>{formatTime(axis.to, fmt)}</span>
            </div>
            {cov.gaps.length ? (
              <p className="gap-text" role="status">
                人力不足：{cov.gaps.map((g) => `${formatTime(g.from, fmt)}–${formatTime(g.to, fmt)}（${g.minCount}/${g.need} 人）`).join('、')}
              </p>
            ) : (
              <p className="de-ok" role="status">
                <Icon name="check" size={15} /> 這天每個時段人力都足夠
              </p>
            )}
          </div>
        )}

        <div className="de-h-row">
          <h3 className="de-h">這天的班（{working.length} 人）</h3>
          {working.length > 0 && (
            <ul className="de-legend" aria-label="時間軸說明">
              <li>
                <i className="lg-span" />
                上班時間{working.some((o) => o.shift?.proposed) && '（可拖動調整）'}
              </li>
              <li>
                <i className="lg-day" />
                這天要排人的時段
              </li>
            </ul>
          )}
        </div>
        <ul className="de-shifts">
          {working.map((o) => {
            const sh = o.shift!;
            const st = stats.get(o.employee.id);
            const mine = issues.filter((i) => i.employeeId === o.employee.id);
            const replacing = picking?.mode === 'replace' && picking.employeeId === o.employee.id;
            return (
              <li key={o.employee.id} data-emp={o.employee.id} className={`de-shift${replacing ? ' replacing' : ''}${focus === o.employee.id ? ' focus' : ''}`}>
                <div className="de-who">
                  <b>{shortName(o.employee)}</b>
                  <PreferenceChip value={o.employee.shiftPreference} />
                  <WeekLoad o={o} st={st} />
                </div>
                {sh.proposed ? (
                  <div className="de-time">
                    <TimeSelect
                      label={`${shortName(o.employee)} 上班時間`}
                      value={sh.start}
                      fmt={fmt}
                      from={Math.max(0, Math.floor(axis.from) - 2)}
                      to={Math.min(24, sh.end - 0.5)}
                      onChange={(start) => setShift(o.employee.id, { start, end: sh.end })}
                    />
                    <span>–</span>
                    <TimeSelect
                      label={`${shortName(o.employee)} 下班時間`}
                      value={sh.end}
                      fmt={fmt}
                      from={sh.start + 0.5}
                      to={Math.min(30, Math.ceil(axis.to) + 2)}
                      onChange={(end) => setShift(o.employee.id, { start: sh.start, end })}
                    />
                    <small className="muted">{formatHours(shiftHours(sh.start, sh.end, settings))} 小時</small>
                  </div>
                ) : (
                  <div className="de-time fixed">
                    <span>
                      {formatTime(sh.start, fmt)}–{formatTime(sh.end, fmt)}
                    </span>
                    <small className="muted">
                      {sh.label}，{fixedHint}
                    </small>
                  </div>
                )}
                <SpanBar axis={axis} shift={sh} fmt={fmt} onChange={sh.proposed && !busy ? (t) => setShift(o.employee.id, t) : undefined} />
                {sh.proposed && (
                  <div className="de-actions">
                    <button
                      type="button"
                      className={`btn small${replacing ? ' primary' : ''}`}
                      aria-pressed={replacing}
                      onClick={() => setPicking(replacing ? null : { mode: 'replace', employeeId: o.employee.id, start: sh.start, end: sh.end })}
                    >
                      <Icon name="swap" size={15} /> 換人
                    </button>
                    <button type="button" className="btn small danger-ghost" onClick={() => setShift(o.employee.id, null)} aria-label={`移除 ${shortName(o.employee)} 的班`}>
                      <Icon name="trash" size={15} /> 移除
                    </button>
                  </div>
                )}
                {mine.length > 0 && (
                  <ul className="de-issues">
                    {mine.map((i, k) => (
                      <li key={k} className={i.level}>
                        {i.message}
                      </li>
                    ))}
                  </ul>
                )}
                {replacing && <Candidates picking={picking} options={options} stats={stats} axis={axis} fmt={fmt} settings={settings} focus={focus} onChoose={choose} onRetime={retime} onCancel={() => setPicking(null)} />}
              </li>
            );
          })}
        </ul>

        {cov.slots.length > 0 &&
          (picking?.mode === 'add' ? (
            <div className="de-add">
              <div className="de-add-head">
                <b>加一個班</b>
                <TimeSelect label="加班開始時間" value={picking.start} fmt={fmt} from={Math.max(0, Math.floor(axis.from) - 2)} to={Math.min(24, picking.end - 0.5)} onChange={(start) => setPicking({ ...picking, start })} />
                <span>–</span>
                <TimeSelect label="加班結束時間" value={picking.end} fmt={fmt} from={picking.start + 0.5} to={Math.min(30, Math.ceil(axis.to) + 2)} onChange={(end) => setPicking({ ...picking, end })} />
              </div>
              <Candidates picking={picking} options={options} stats={stats} axis={axis} fmt={fmt} settings={settings} focus={focus} onChoose={choose} onRetime={retime} onCancel={() => setPicking(null)} />
            </div>
          ) : (
            <button type="button" className="btn small de-add-btn" onClick={() => setPicking({ mode: 'add', ...firstGap(ctx, shifts, replacedIds, date) })}>
              <Icon name="plus" size={15} /> 加一個班
            </button>
          ))}

        {issues.filter((i) => i.employeeId === null && !i.message.includes('需要')).length > 0 && (
          <ul className="warn-list">
            {issues
              .filter((i) => i.employeeId === null && !i.message.includes('需要'))
              .map((i, k) => (
                <li key={k} className={i.level}>
                  {i.message}
                </li>
              ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

function WeekLoad({ o, st }: { o: DayOption; st?: AutoEmployeeStat }) {
  const tip = st?.fairHours != null ? `公平分配約 ${formatHours(st.fairHours)} 小時` : undefined;
  return (
    <small className="muted de-load" title={tip}>
      本週 {formatHours(o.weekHours)}/{o.maxHours} 小時 · {o.weekDays}/{o.maxDays} 天
    </small>
  );
}

type Span = { start: number; end: number };

/**
 * 時間軸：灰底是這天要排人的時段，綠色是可以的時間，框線是要排的班，實心是上班時間。
 * 有 onChange 時可以拖動：拖兩端調整上下班時間，拖中間整段移動（以半小時為單位）。
 * 放開才更新：候選人的順序不會在拖動中跳動，週班表也不會每移一格就存一次檔。
 */
function SpanBar({
  axis,
  shift,
  window,
  target,
  fmt,
  onChange,
}: {
  axis: { from: number; to: number };
  shift?: Span;
  window?: { from: number; to: number } | null;
  target?: Span;
  fmt?: TimeFormat;
  onChange?: (next: Span) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ mode: 'start' | 'end' | 'move'; from: number; t0: Span; last: Span } | null>(null);
  const [draft, setDraft] = useState<Span | null>(null);
  const span = axis.to - axis.from || 1;
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - axis.from) / span) * 100));
  const pos = (a: number, b: number) => {
    const left = pct(a);
    return { left: `${left}%`, width: `${Math.max(1, pct(b) - left)}%` };
  };
  const editable = onChange ? (target ?? shift) : undefined;
  const shownTarget = target && (draft ?? target);
  const shownShift = shift && (draft && !target ? draft : shift);
  const MIN = 1;

  const timeAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return axis.from + ((clientX - r.left) / (r.width || 1)) * span;
  };
  /** 指到的地方要拖哪裡：靠近兩端拖端點，中間整段移動，外面拖最近的端點 */
  const modeAt = (clientX: number, cur: Span) => {
    const t = timeAt(clientX);
    const tol = (14 / (ref.current!.getBoundingClientRect().width || 1)) * span;
    const ds = Math.abs(t - cur.start);
    const de = Math.abs(t - cur.end);
    if (ds <= tol && ds <= de) return 'start';
    if (de <= tol) return 'end';
    if (t > cur.start && t < cur.end) return 'move';
    return t <= cur.start ? 'start' : 'end';
  };
  const snap = (t: number) => Math.round(t * 2) / 2;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  function update(clientX: number) {
    const d = drag.current!;
    const t = timeAt(clientX);
    let { start, end } = d.t0;
    if (d.mode === 'move') {
      const len = end - start;
      start = clamp(start + snap(t - d.from), Math.min(start, axis.from), Math.max(start, axis.to - len));
      end = start + len;
    } else if (d.mode === 'start') start = clamp(snap(t), Math.min(start, axis.from), end - MIN);
    else end = clamp(snap(t), start + MIN, Math.max(end, axis.to));
    if (start === d.last.start && end === d.last.end) return;
    d.last = { start, end };
    setDraft(d.last);
  }
  function finish(commit: boolean) {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (commit && d && (d.last.start !== d.t0.start || d.last.end !== d.t0.end)) onChange!(d.last);
  }

  const shown = draft ?? editable;
  return (
    <div
      ref={ref}
      className={`de-bar${editable ? ' drag' : ''}${draft ? ' dragging' : ''}`}
      aria-hidden="true"
      onPointerDown={
        editable
          ? (e) => {
              if (e.button > 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { mode: modeAt(e.clientX, editable), from: timeAt(e.clientX), t0: editable, last: editable };
              if (drag.current.mode !== 'move') update(e.clientX);
            }
          : undefined
      }
      onPointerMove={
        editable
          ? (e) => {
              if (drag.current) update(e.clientX);
              else {
                const m = modeAt(e.clientX, editable);
                e.currentTarget.style.cursor = m === 'move' ? 'grab' : 'ew-resize';
              }
            }
          : undefined
      }
      onPointerUp={editable ? () => finish(true) : undefined}
      onPointerCancel={editable ? () => finish(false) : undefined}
    >
      {window && <span className="de-window" style={pos(window.from, window.to)} />}
      {shownShift && <span className="de-span" style={pos(shownShift.start, shownShift.end)} />}
      {shownTarget && <span className="de-target" style={pos(shownTarget.start, shownTarget.end)} />}
      {shown && (
        <>
          <span className="de-grip" style={{ left: `${pct(shown.start)}%` }} />
          <span className="de-grip" style={{ left: `${pct(shown.end)}%` }} />
        </>
      )}
      {draft && fmt && (
        <span className="de-drag-time" style={{ left: `${(pct(draft.start) + pct(draft.end)) / 2}%` }}>
          {formatTime(draft.start, fmt)}–{formatTime(draft.end, fmt)}
        </span>
      )}
    </div>
  );
}

function Candidates({
  picking,
  options,
  stats,
  axis,
  fmt,
  settings,
  focus,
  onChoose,
  onRetime,
  onCancel,
}: {
  picking: Picking;
  options: DayOption[];
  stats: Map<number, AutoEmployeeStat>;
  axis: { from: number; to: number };
  fmt: TimeFormat;
  settings: ScheduleContext['settings'];
  focus: number | null;
  onChoose: (o: DayOption, time: { start: number; end: number }) => void;
  /** 拖動時間軸的外框：調整要排的班 */
  onRetime: (time: { start: number; end: number }) => void;
  onCancel: () => void;
}) {
  const target = { start: picking.start, end: picking.end };
  const hours = shiftHours(target.start, target.end, settings);
  const available = options
    .filter((o) => o.status === 'available')
    .map((o) => {
      let fit = fitShift(o.window!, target, settings);
      // 本週剩下的工時不夠整個班時，縮短到剩下的工時（至少要有最短班長）
      const left = o.maxHours - o.weekHours;
      while (shiftHours(fit.start, fit.end, settings) > left + 1e-9 && fit.end - fit.start - 0.5 >= settings.auto.minShiftHours - 1e-9) {
        fit = { start: fit.start, end: fit.end - 0.5, full: false };
      }
      const st = stats.get(o.employee.id);
      // 離公平工時還差多少；正職以最低工時為準
      const gap = (st?.fairHours ?? st?.minHours ?? 0) - o.weekHours;
      return { o, fit, over: shiftHours(fit.start, fit.end, settings) > left + 1e-9, gap };
    })
    // 排序：點進來的那位 → 不會超過工時上限 → 整個班都可以 → 離公平工時差最多
    .sort(
      (a, b) =>
        Number(b.o.employee.id === focus) - Number(a.o.employee.id === focus) ||
        Number(a.over) - Number(b.over) ||
        Number(b.fit.full) - Number(a.fit.full) ||
        b.gap - a.gap,
    );
  const unavailable = options.filter((o) => o.status === 'unavailable');
  // 從格子點進來的人這天不能排：直接說原因
  const focusOff = unavailable.find((o) => o.employee.id === focus);

  return (
    <div className="de-cands" aria-live="polite">
      <div className="de-cands-head">
        <span>
          {picking.mode === 'replace' ? '換成誰？' : '排給誰？'}
          <small className="muted">
            {' '}
            {formatTime(target.start, fmt)}–{formatTime(target.end, fmt)}（{formatHours(hours)} 小時）
          </small>
        </span>
        <button type="button" className="link-btn" onClick={onCancel}>
          取消
        </button>
      </div>
      <div className="de-legend-box">
        <ul className="de-legend" aria-label="時間軸說明">
          <li>
            <i className="lg-target" />
            要排的班 {formatTime(target.start, fmt)}–{formatTime(target.end, fmt)}
          </li>
          <li>
            <i className="lg-window" />
            這個人可以上班的時間
          </li>
          <li>
            <i className="lg-day" />
            這天要排人的時段
          </li>
        </ul>
        <p>綠色蓋滿外框＝整個班都可以；外框裡沒有綠色的部分是他不能上的時間，按「{picking.mode === 'replace' ? '換成' : '排'}」只會排他可以的那段。拖動外框的兩端或中間可以直接調整要排的時段。</p>
      </div>
      {focusOff && (
        <p className="de-focus-off" role="status">
          <b>{shortName(focusOff.employee)}</b> 這天不能排：{focusOff.reason}
        </p>
      )}
      {available.length === 0 ? (
        <p className="hint">這天沒有其他人可以排。可以看看下面不能排的原因。</p>
      ) : (
        <ul className="de-cand-list">
          {available.map(({ o, fit, over }) => (
            <li key={o.employee.id} className={`de-cand${fit.full ? ' full' : ''}${o.employee.id === focus ? ' focus' : ''}`} data-emp={o.employee.id}>
              <div className="de-who">
                <b>{shortName(o.employee)}</b>
                <PreferenceChip value={o.employee.shiftPreference} />
                <WeekLoad o={o} st={stats.get(o.employee.id)} />
              </div>
              <div className="de-cand-time">
                可以 {formatTime(o.window!.from, fmt)}–{formatTime(o.window!.to, fmt)}
                {fit.full ? <span className="chip chip-fit">整個班都可以</span> : <span className="chip chip-part">只能 {formatTime(fit.start, fmt)}–{formatTime(fit.end, fmt)}</span>}
              </div>
              <SpanBar axis={axis} window={o.window} target={target} fmt={fmt} onChange={onRetime} />
              {(o.notes.length > 0 || over) && (
                <ul className="de-notes">
                  {over && <li className="warn">會超過本週最高工時 {o.maxHours} 小時</li>}
                  {o.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
              <button type="button" className="btn small primary de-choose" onClick={() => onChoose(o, fit)}>
                {picking.mode === 'replace' ? '換成' : '排'} {shortName(o.employee)}
                <small>
                  {formatTime(fit.start, fmt)}–{formatTime(fit.end, fmt)}
                </small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unavailable.length > 0 && (
        <details className="de-unavailable" open={!!focusOff || undefined}>
          <summary>不能排的人（{unavailable.length}）</summary>
          <ul>
            {unavailable.map((o) => (
              <li key={o.employee.id} className={o.employee.id === focus ? 'focus' : undefined}>
                <b>{shortName(o.employee)}</b> {o.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
