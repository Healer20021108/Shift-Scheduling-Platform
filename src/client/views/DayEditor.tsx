import { useEffect, useMemo, useRef, useState } from 'react';
import type { AutoEmployeeStat, ProposedShift } from '../../shared/autoschedule';
import { coverage, shortName } from '../../shared/calc';
import { WEEKDAY_ZH, shortDate, weekdayIndex } from '../../shared/dates';
import { dayOptions, firstGap, fitShift, projectEntries, shiftHours, type DayOption } from '../../shared/dayEdit';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import type { AutoPreview } from '../api';
import { PreferenceChip } from '../components/shiftPreference';
import { Icon, Modal, TimeSelect } from '../components/ui';
import './DayEditor.css';

/** replace：換掉某人的班；add：加一個班 */
type Picking = { mode: 'replace'; employeeId: number; start: number; end: number } | { mode: 'add'; start: number; end: number };

/**
 * 自動排班預覽的單日調整：改某人的上班時間、換人、移除或加一個班。
 * 每次修改都會立刻重新檢查整週（人力缺口、工時、休息間隔），換人時即時列出其他人可以的時間。
 */
export function DayEditor({
  preview,
  dates,
  date,
  focus,
  fmt,
  edited,
  onDate,
  onChange,
  onReset,
  onClose,
}: {
  preview: AutoPreview;
  dates: string[];
  date: string;
  /** 從預覽表點進來的員工 */
  focus: number | null;
  fmt: TimeFormat;
  /** 這天手動調整過 */
  edited: boolean;
  onDate: (date: string) => void;
  onChange: (shifts: ProposedShift[]) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const ctx = preview.context;
  const { settings } = ctx;
  const { shifts, replacedIds } = preview;
  const [picking, setPicking] = useState<Picking | null>(null);
  const di = dates.indexOf(date);
  const special = ctx.specialDays.find((s) => s.date === date);

  const options = useMemo(() => dayOptions(ctx, shifts, replacedIds, date), [ctx, shifts, replacedIds, date]);
  const cov = useMemo(
    () => coverage(date, weekdayIndex(date), projectEntries(ctx, shifts, replacedIds), settings, special),
    [ctx, shifts, replacedIds, date, settings, special],
  );
  const stats = useMemo(() => new Map(preview.employees.map((s) => [s.employeeId, s])), [preview.employees]);
  const issues = preview.issues.filter((i) => i.date === date);
  const working = options.filter((o) => o.status === 'working').sort((a, b) => a.shift!.start - b.shift!.start);
  const axis = cov.slots.length ? { from: cov.slots[0].time, to: cov.end } : { from: 7, to: 24 };

  // 換天或班表改變時收起換人清單；點進來的員工若這天沒班，直接打開「加一個班」
  const focusHandled = useRef(false);
  useEffect(() => {
    setPicking(null);
  }, [date]);
  useEffect(() => {
    if (focusHandled.current || focus === null) return;
    focusHandled.current = true;
    const mine = options.find((o) => o.employee.id === focus);
    if (mine && mine.status !== 'working') setPicking({ mode: 'add', ...firstGap(ctx, shifts, replacedIds, date) });
    window.setTimeout(() => document.querySelector(`[data-emp="${focus}"]`)?.scrollIntoView({ block: 'nearest' }), 50);
  }, [focus, options, ctx, shifts, replacedIds, date]);

  const others = shifts.filter((s) => s.date !== date);
  const today = shifts.filter((s) => s.date === date);
  function setShift(employeeId: number, next: { start: number; end: number } | null) {
    const kept = today.filter((s) => s.employeeId !== employeeId);
    onChange([...others, ...kept, ...(next ? [{ employeeId, date, ...next }] : [])]);
  }
  function choose(o: DayOption, time: { start: number; end: number }) {
    if (!picking) return;
    const kept = today.filter((s) => picking.mode === 'add' || s.employeeId !== picking.employeeId);
    onChange([...others, ...kept, { employeeId: o.employee.id, date, ...time }]);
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
          {edited && (
            <button className="btn" onClick={onReset}>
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
            const errs = preview.issues.some((i) => i.date === d && i.level === 'error');
            return (
              <button
                key={d}
                type="button"
                role="tab"
                aria-selected={d === date}
                className={`${d === date ? 'active' : ''}${errs ? ' has-error' : ''}${preview.editedDays?.includes(d) ? ' edited' : ''}`}
                onClick={() => onDate(d)}
                title={errs ? '這天有需要處理的問題' : undefined}
              >
                <span>{WEEKDAY_ZH[k]}</span>
                <small>{shortDate(d)}</small>
              </button>
            );
          })}
        </div>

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

        <h3 className="de-h">這天的班（{working.length} 人）</h3>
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
                    <small className="muted">{sh.label}，請到週班表修改</small>
                  </div>
                )}
                <SpanBar axis={axis} shift={sh} />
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
                {replacing && <Candidates picking={picking} options={options} stats={stats} axis={axis} fmt={fmt} settings={settings} focus={focus} onChoose={choose} onCancel={() => setPicking(null)} />}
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
              <Candidates picking={picking} options={options} stats={stats} axis={axis} fmt={fmt} settings={settings} focus={focus} onChoose={choose} onCancel={() => setPicking(null)} />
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

/** 時間軸：灰底是這天的營業時段，綠色是可以的時間，框線是要排的班 */
function SpanBar({
  axis,
  shift,
  window,
  target,
}: {
  axis: { from: number; to: number };
  shift?: { start: number; end: number };
  window?: { from: number; to: number } | null;
  target?: { start: number; end: number };
}) {
  const span = axis.to - axis.from || 1;
  const pos = (a: number, b: number) => {
    const left = Math.min(100, Math.max(0, ((a - axis.from) / span) * 100));
    const right = Math.min(100, Math.max(0, ((b - axis.from) / span) * 100));
    return { left: `${left}%`, width: `${Math.max(1, right - left)}%` };
  };
  return (
    <div className="de-bar" aria-hidden="true">
      {window && <span className="de-window" style={pos(window.from, window.to)} />}
      {shift && <span className="de-span" style={pos(shift.start, shift.end)} />}
      {target && <span className="de-target" style={pos(target.start, target.end)} />}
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
  onCancel,
}: {
  picking: Picking;
  options: DayOption[];
  stats: Map<number, AutoEmployeeStat>;
  axis: { from: number; to: number };
  fmt: TimeFormat;
  settings: AutoPreview['context']['settings'];
  focus: number | null;
  onChoose: (o: DayOption, time: { start: number; end: number }) => void;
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

  return (
    <div className="de-cands" aria-live="polite">
      <div className="de-cands-head">
        <span>
          {picking.mode === 'replace' ? '換成誰？' : '排給誰？'}
          <small className="muted">
            {' '}
            {formatTime(target.start, fmt)}–{formatTime(target.end, fmt)}（{formatHours(hours)} 小時）· 綠色是每個人可以的時間
          </small>
        </span>
        <button type="button" className="link-btn" onClick={onCancel}>
          取消
        </button>
      </div>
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
              <SpanBar axis={axis} window={o.window} target={target} />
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
        <details className="de-unavailable">
          <summary>不能排的人（{unavailable.length}）</summary>
          <ul>
            {unavailable.map((o) => (
              <li key={o.employee.id}>
                <b>{shortName(o.employee)}</b> {o.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
