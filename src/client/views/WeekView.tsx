import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  coverage,
  entryHours,
  isInStore,
  isWorking,
  laborMetrics,
  scheduleWarnings,
  shortName,
  suggestDuty,
  summarizeDay,
  type CoverageGap,
  type CoverageSlot,
  type ScheduleWarning,
} from '../../shared/calc';
import {
  WEEKDAY_ZH,
  addDays,
  isValidDate,
  isWeekend,
  monthOf,
  shortDate,
  startOfWeek,
  todayLocal,
  weekDates,
  weekdayIndex,
} from '../../shared/dates';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import type { Availability, DayNote, Employee, Entry, MonthMeta, ScheduleData, SpecialDay, StoreSettings, WeekMeta } from '../../shared/types';
import { scheduleRevision } from '../../shared/autoPreview';
import { api } from '../api';
import { useApp } from '../context';
import { navigate, useIsPhone, usePeriodKeys, useSwipe } from '../hooks';
import { XLSX_TYPE, downloadFile } from '../export';
import { buildWeekSheet, weekExcelBytes, weekExcelFileName, type WeekExcelInput } from '../weekExcel';
import { ExcelPreview } from '../components/ExcelPreview';
import { EntryEditor, type EditTarget } from '../components/EntryEditor';
import { isPlain } from '../../shared/autoschedule';
import { WeekDayEditor } from './WeekDayEditor';
import { DayNoteEditor, MetricsPanel } from '../components/WeekPanels';
import { EntryChips, OFF_LABEL, ShiftCell, TimeBar, WarningDot, entryTip, shiftText } from '../components/shift';
import { Empty, Icon, Modal, Segmented } from '../components/ui';
import { SpecialBadge, specialNeedText } from '../components/specialDays';

const emptyNote = (storeId: number, date: string): DayNote => ({
  storeId,
  date,
  keyNote: '',
  breakNote: '',
  tasks: '',
  earlyDuty: '',
  lateDuty: '',
});

export function WeekView({ date, openMetrics }: { date: string | null; openMetrics?: boolean }) {
  const { store, allEmployees, employees: activeEmployees, canEdit, timeFormat: fmt, run, notify } = useApp();
  const settings = store!.settings;
  const isPhone = useIsPhone();
  const focus = date && isValidDate(date) ? date : todayLocal();
  const weekStart = startOfWeek(focus);
  const dates = useMemo(() => weekDates(weekStart), [weekStart]);

  const [data, setData] = useState<ScheduleData | null>(null);
  const [availability, setAvailability] = useState<Availability[]>([]);
  const [meta, setMeta] = useState<WeekMeta | null>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [noteDate, setNoteDate] = useState<string | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** 一般版面或 Excel 版面（和匯出的檔案一樣） */
  const [layout, setLayout] = useState<'list' | 'excel'>(() => (localStorage.getItem('shift.weekLayout') === 'excel' ? 'excel' : 'list'));
  /** 正職當月工時／休假天數（Excel 表頭用） */
  const [monthMeta, setMonthMeta] = useState<{ storeId: number; month: string; data: MonthMeta | null } | null>(null);
  const [showMetrics, setShowMetrics] = useState(() => openMetrics || localStorage.getItem('shift.showMetrics') === '1');
  const [phoneMode, setPhoneMode] = useState<'day' | 'person'>('day');
  const [selectedDay, setSelectedDay] = useState(focus);
  /** 單日調整（換人）：replace = 直接列出可以換的人 */
  const [dayEdit, setDayEdit] = useState<{ date: string; focus: number | null; replace: boolean } | null>(null);
  const closeDayEdit = useCallback(() => setDayEdit(null), []);
  const reqId = useRef(0);

  useEffect(() => {
    setSelectedDay(dates.includes(focus) ? focus : dates[0]);
  }, [focus, dates]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    const [sched, m, av] = await Promise.all([
      api.schedule(store!.id, addDays(weekStart, -7), addDays(weekStart, 6)),
      api.week(store!.id, weekStart),
      api.availability(store!.id, weekStart, addDays(weekStart, 6)),
    ]);
    if (id !== reqId.current) return;
    setAvailability(av);
    setData(sched);
    setMeta(m);
  }, [store, weekStart]);

  useEffect(() => {
    setClearOpen(false);
    setData(null);
    setDayEdit(null);
    run(load);
  }, [load, run]);

  const view = useMemo(() => {
    if (!data) return null;
    const inWeek = new Set(dates);
    const weekEntries = data.entries.filter((e) => inWeek.has(e.date));
    const byEmp = new Map<string, Entry>();
    const byGuest = new Map<string, Entry>();
    for (const e of weekEntries) {
      if (e.employeeId !== null) byEmp.set(`${e.employeeId}|${e.date}`, e);
      else byGuest.set(`${e.guestName}|${e.date}`, e);
    }
    const withEntries = new Set(weekEntries.map((e) => e.employeeId));
    const rows = allEmployees.filter((e) => e.active || withEntries.has(e.id));
    const guests = [...new Set(weekEntries.filter((e) => e.employeeId === null).map((e) => e.guestName as string))].sort();
    const allGuestNames = [...new Set(data.entries.filter((e) => e.employeeId === null).map((e) => e.guestName as string))];
    const notes = new Map(data.dayNotes.map((n) => [n.date, n]));
    const summaries = dates.map((d) => summarizeDay(d, weekEntries, settings));
    const specialOf = new Map(data.specialDays.map((s) => [s.date, s]));
    const coverages = dates.map((d) => coverage(d, weekdayIndex(d), weekEntries, settings, specialOf.get(d)));
    const duties = dates.map((d) => {
      const auto = suggestDuty(d, weekEntries, rows, settings);
      const n = notes.get(d);
      return {
        early: n?.earlyDuty || auto.early,
        late: n?.lateDuty || auto.late,
        earlyAuto: !n?.earlyDuty && !!auto.early,
        lateAuto: !n?.lateDuty && !!auto.late,
        auto,
      };
    });
    const warnings = scheduleWarnings(dates, data.entries, rows, settings);
    const warnMap = new Map<string, ScheduleWarning[]>();
    for (const w of warnings) {
      const k = `${w.employeeId}|${w.date ?? 'week'}`;
      warnMap.set(k, [...(warnMap.get(k) ?? []), w]);
    }
    const empHours = new Map(
      rows.map((emp) => [emp.id, dates.reduce((sum, d) => sum + entryHours(byEmp.get(`${emp.id}|${d}`) ?? NO_ENTRY, settings), 0)]),
    );
    const metrics = laborMetrics(meta?.revenueForecast ?? null, weekEntries, allEmployees, settings, meta?.laborCostTarget ?? null);
    return { weekEntries, byEmp, byGuest, rows, guests, allGuestNames, notes, specialOf, summaries, coverages, duties, warnings, warnMap, empHours, metrics };
  }, [data, dates, allEmployees, settings, meta]);

  const openCell = (d: string, employee: Employee | null, entry: Entry | undefined) => {
    if (!canEdit) return;
    setEdit({ date: d, employee, entry: entry ?? null });
  };
  const openDay = canEdit && activeEmployees.length ? (d: string) => setDayEdit({ date: d, focus: null, replace: false }) : undefined;

  const excelMonth = monthOf(dates[3]);
  /** 匯出和預覽共用的資料；正職當月工時／休假天數讀不到就用門市預設 */
  const excelInput = (mm: MonthMeta | null): WeekExcelInput | null =>
    view && data
      ? {
          storeName: store!.name,
          settings,
          weekStart,
          employees: view.rows,
          entries: view.weekEntries,
          availability,
          dayNotes: data.dayNotes,
          specialDays: data.specialDays,
          meta,
          ft: { month: excelMonth, hours: mm?.ftHours ?? settings.ftMonthlyHours, offDays: mm?.ftOffDays ?? settings.ftMonthlyOffDays },
          duties: view.duties,
        }
      : null;

  const storeId = store!.id;
  useEffect(() => {
    if (layout !== 'excel' || (monthMeta?.storeId === storeId && monthMeta.month === excelMonth)) return;
    let alive = true;
    api
      .month(storeId, excelMonth)
      .catch(() => null)
      .then((m) => alive && setMonthMeta({ storeId, month: excelMonth, data: m }));
    return () => {
      alive = false;
    };
  }, [layout, storeId, excelMonth, monthMeta]);

  const currentMonthMeta = monthMeta?.storeId === storeId && monthMeta.month === excelMonth ? monthMeta.data : null;
  const excelSheet = useMemo(() => {
    if (layout !== 'excel') return null;
    const input = excelInput(currentMonthMeta);
    return input ? buildWeekSheet(input) : null;
    // excelInput 只用到下面這些值
  }, [layout, view, data, availability, meta, currentMonthMeta, store, settings, weekStart, excelMonth]);

  const toggleLayout = () => {
    const next = layout === 'excel' ? 'list' : 'excel';
    localStorage.setItem('shift.weekLayout', next);
    setLayout(next);
  };

  /** 匯出 Excel：版面和店裡原本的週班表一樣 */
  const exportExcel = async () => {
    if (!view || !data) return;
    setExporting(true);
    try {
      const mm = await api.month(store!.id, excelMonth).catch(() => null);
      const input = excelInput(mm);
      if (!input) return;
      downloadFile(weekExcelFileName(store!.name, weekStart), weekExcelBytes(input), XLSX_TYPE);
    } catch (err) {
      notify(`匯出失敗：${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setExporting(false);
    }
  };

  const isThisWeek = startOfWeek(todayLocal()) === weekStart;
  const goWeek = (offset: number) => navigate(`#/week/${addDays(weekStart, offset * 7)}`);
  usePeriodKeys({ prev: () => goWeek(-1), next: () => goWeek(1), today: () => navigate('#/week') });

  return (
    <div className="page">
      <div className="toolbar">
        <div className="nav-group">
          <button className="icon-btn" onClick={() => goWeek(-1)} aria-label="上一週" title="上一週（←）">
            <Icon name="left" />
          </button>
          <h1 className="period">
            <span className="period-year">{weekStart.slice(0, 5).replace('-', '/')}</span>
            {weekStart.slice(5).replace('-', '/')} – {shortDate(dates[6])}
            <span className="print-only"> · {store!.name} 週班表</span>
          </h1>
          <button className="icon-btn" onClick={() => goWeek(1)} aria-label="下一週" title="下一週（→）">
            <Icon name="right" />
          </button>
          {!isThisWeek && (
            <button className="btn small" onClick={() => navigate('#/week')} title="回到本週（T）">
              本週
            </button>
          )}
        </div>
        <div className="action-group no-print">
          {canEdit && activeEmployees.length > 0 && view && !view.weekEntries.some(isWorking) && (
            <a className="btn small primary" href={`#/auto/${weekStart}`}>
              <Icon name="spark" size={16} /> 自動排這週
            </a>
          )}
          <button
            className={`btn small${showMetrics ? ' active' : ''}`}
            aria-expanded={showMetrics}
            aria-controls={meta && view ? 'week-metrics' : undefined}
            aria-label="人力指標"
            onClick={() => {
              if (openMetrics) navigate(`#/week/${weekStart}`, true);
              localStorage.setItem('shift.showMetrics', showMetrics ? '0' : '1');
              setShowMetrics(!showMetrics);
            }}
          >
            <Icon name="chart" size={16} />
            <span className="hide-sm">人力指標</span>
          </button>
          {canEdit && (
            <button className="btn small" aria-label="複製上週" onClick={() => setCopyOpen(true)}>
              <Icon name="copy" size={16} />
              <span className="hide-sm">複製上週</span>
            </button>
          )}
          {canEdit && (
            <button
              className="btn small danger-ghost"
              aria-label="清空本週"
              title="清空本週"
              disabled={!view?.weekEntries.length}
              onClick={() => setClearOpen(true)}
            >
              <Icon name="trash" size={16} />
              <span className="hide-sm">清空本週</span>
            </button>
          )}
          <button
            className={`btn small${layout === 'excel' ? ' active' : ''}`}
            aria-pressed={layout === 'excel'}
            aria-label="Excel 版面"
            title="切換成和匯出 Excel 一樣的版面，先看看匯出長什麼樣子"
            onClick={toggleLayout}
          >
            <Icon name="sheet" size={16} />
            <span className="hide-sm">Excel 版面</span>
          </button>
          <button className="btn small hide-phone" aria-label="列印" onClick={() => window.print()}>
            <Icon name="print" size={16} />
            <span className="hide-sm">列印</span>
          </button>
          <button
            className="btn small"
            aria-label="匯出 Excel"
            title="匯出 Excel（和店裡的週班表相同格式）"
            onClick={exportExcel}
            disabled={!view || exporting}
          >
            <Icon name="download" size={16} />
            <span className="hide-sm">匯出 Excel</span>
          </button>
        </div>
      </div>

      {meta && view && (
        <div className="no-print" id="week-metrics" hidden={!showMetrics}>
          <MetricsPanel meta={meta} metrics={view.metrics} onSaved={setMeta} />
        </div>
      )}

      {!view ? (
        <div className="loading">載入中…</div>
      ) : view.rows.length === 0 && view.guests.length === 0 ? (
        <Empty>
          {!canEdit ? '目前沒有在職員工。' : allEmployees.length > 0 ? (
            <a href="#/employees">目前沒有在職員工，前往管理員工</a>
          ) : (
            <>
              <p>只要填寫員工姓名，就能開始排班。</p>
              <a className="btn primary" href="#/employees/new">
                <Icon name="plus" size={16} /> 新增員工
              </a>
            </>
          )}
        </Empty>
      ) : layout === 'excel' ? (
        excelSheet ? (
          <ExcelPreview sheet={excelSheet} />
        ) : (
          <div className="loading">載入中…</div>
        )
      ) : isPhone ? (
        <PhoneWeek
          view={view}
          dates={dates}
          settings={settings}
          fmt={fmt}
          canEdit={canEdit}
          selectedDay={selectedDay}
          setSelectedDay={setSelectedDay}
          mode={phoneMode}
          setMode={setPhoneMode}
          openCell={openCell}
          openNote={setNoteDate}
          openDay={openDay}
          goWeek={goWeek}
        />
      ) : (
        <WeekTable
          view={view}
          dates={dates}
          settings={settings}
          fmt={fmt}
          canEdit={canEdit}
          openCell={openCell}
          openNote={setNoteDate}
          openDay={openDay}
          goWeek={goWeek}
        />
      )}

      {view && view.warnings.length > 0 && <WarningSummary warnings={view.warnings} employees={view.rows} />}
      {meta?.remarks && layout !== 'excel' && <p className="print-only remarks">備註：{meta.remarks}</p>}

      {edit && view && (
        <EntryEditor
          target={edit}
          allEntries={data!.entries}
          guestNames={view.allGuestNames}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            run(load);
          }}
          onReplace={
            edit.employee?.active && edit.entry && isPlain(edit.entry)
              ? () => {
                  setEdit(null);
                  setDayEdit({ date: edit.date, focus: edit.employee!.id, replace: true });
                }
              : undefined
          }
        />
      )}
      {dayEdit && (
        <WeekDayEditor
          key={`${dayEdit.focus}|${dayEdit.replace}`}
          weekStart={weekStart}
          dates={dates}
          date={dayEdit.date}
          focus={dayEdit.focus}
          replace={dayEdit.replace}
          onDate={(d) => setDayEdit({ date: d, focus: null, replace: false })}
          onChanged={() => run(load)}
          onClose={closeDayEdit}
        />
      )}
      {noteDate && view && (
        <DayNoteEditor
          note={view.notes.get(noteDate) ?? emptyNote(store!.id, noteDate)}
          suggestion={view.duties[dates.indexOf(noteDate)].auto}
          onClose={() => setNoteDate(null)}
          onSaved={() => {
            setNoteDate(null);
            run(load);
          }}
        />
      )}
      {clearOpen && canEdit && view && (
        <ClearWeekDialog
          weekStart={weekStart}
          entries={view.weekEntries}
          onClose={() => setClearOpen(false)}
          onRefresh={() => run(load)}
        />
      )}
      {copyOpen && (
        <CopyWeekDialog
          weekStart={weekStart}
          hasEntries={!!view?.weekEntries.length}
          onClose={() => setCopyOpen(false)}
          onDone={() => {
            setCopyOpen(false);
            run(load);
          }}
        />
      )}
      {activeEmployees.length > 0 && <Legend />}
    </div>
  );
}

const NO_ENTRY: Entry = {
  id: 0,
  storeId: 0,
  date: '',
  employeeId: null,
  guestName: null,
  type: 'off_assigned',
  start: null,
  end: null,
  breakHours: null,
  tag: '',
  location: '',
  training: false,
  note: '',
};

interface WeekViewData {
  weekEntries: Entry[];
  byEmp: Map<string, Entry>;
  byGuest: Map<string, Entry>;
  rows: Employee[];
  guests: string[];
  notes: Map<string, DayNote>;
  specialOf: Map<string, SpecialDay>;
  summaries: ReturnType<typeof summarizeDay>[];
  coverages: ReturnType<typeof coverage>[];
  duties: { early: string; late: string; earlyAuto: boolean; lateAuto: boolean }[];
  warnMap: Map<string, ScheduleWarning[]>;
  empHours: Map<number, number>;
  metrics: ReturnType<typeof laborMetrics>;
}

interface SubProps {
  view: WeekViewData;
  dates: string[];
  settings: StoreSettings;
  fmt: TimeFormat;
  canEdit: boolean;
  openCell: (date: string, emp: Employee | null, entry: Entry | undefined) => void;
  openNote: (date: string) => void;
  /** 單日調整（換人、改時間）；不能編輯時沒有 */
  openDay?: (date: string) => void;
  goWeek: (offset: number) => void;
}

// 七天共用刻度，讓同一高度的虛線都代表相同人數。
function coverageScale(coverages: { slots: CoverageSlot[] }[]) {
  const peak = Math.max(4, ...coverages.flatMap(({ slots }) => slots.map((s) => s.count)));
  const height = Math.max(56, peak * 13);
  return { peak, height };
}

function CoverageGuides({ peak, labels }: { peak: number; labels?: boolean }) {
  return [1, 2, 3].map((count) => (
    <div key={count} className={labels ? 'coverage-label' : 'coverage-guide'} style={{ bottom: `${count / peak * 100}%` }}>
      {labels && `${count}人`}
    </div>
  ));
}

function CoverageMini({ slots, fmt, gaps, scale }: {
  slots: CoverageSlot[];
  fmt: TimeFormat;
  gaps: CoverageGap[];
  scale: ReturnType<typeof coverageScale>;
}) {
  if (!slots.length) return <span className="muted">公休</span>;
  const title = gaps.length
    ? `人力不足：${gaps.map((g) => `${formatTime(g.from, fmt)}–${formatTime(g.to, fmt)}（${g.minCount} 人，需要 ${g.need} 人）`).join('、')}`
    : '每個時段人力都足夠';
  return (
    <div className="coverage-mini week-coverage" title={title} aria-label={title} style={{ height: scale.height }}>
      <CoverageGuides peak={scale.peak} />
      {slots.map((s) => (
        <span key={s.time} className={s.count < s.need ? 'low' : ''} title={`${formatTime(s.time, fmt)} · ${s.count} 人（需要 ${s.need} 人）`}
          style={{ height: s.count ? `${s.count / scale.peak * 100}%` : s.need ? 3 : 0 }} />
      ))}
    </div>
  );
}

function WeekTable({ view, dates, settings, fmt, canEdit, openCell, openNote, openDay, goWeek }: SubProps) {
  const today = todayLocal();
  const scale = coverageScale(view.coverages);
  // 平板上整週放得下時，左右滑動換週；表格需要左右捲動時則照常捲動
  const wrapRef = useRef<HTMLDivElement>(null);
  useSwipe(wrapRef, { prev: () => goWeek(-1), next: () => goWeek(1) });
  const noteRow = (label: string, get: (n: DayNote | undefined) => string) => (
    <tr className="note-row">
      <th className="sticky-col">{label}</th>
      {dates.map((d) => (
        <td key={d}>
          <button className="cell-btn note-btn" disabled={!canEdit} onClick={() => openNote(d)}>
            {get(view.notes.get(d)) || (canEdit ? <span className="add-hint">＋</span> : '')}
          </button>
        </td>
      ))}
      <td />
    </tr>
  );

  return (
    <div className="table-wrap freeze" ref={wrapRef}>
      <table className="week-table hover-grid">
        <thead>
          <tr>
            <th className="sticky-col corner">員工</th>
            {dates.map((d) => (
              <th key={d} className={`${isWeekend(d) ? 'weekend' : ''}${d === today ? ' today' : ''}`}>
                {openDay ? (
                  <button type="button" className="th-edit" onClick={() => openDay(d)} title="單日調整：換人、改時間或加一個班">
                    <div className="th-day">{WEEKDAY_ZH[weekdayIndex(d)]}</div>
                    <div className="th-date">{shortDate(d)}</div>
                  </button>
                ) : (
                  <>
                    <div className="th-day">{WEEKDAY_ZH[weekdayIndex(d)]}</div>
                    <div className="th-date">{shortDate(d)}</div>
                  </>
                )}
                <SpecialBadge sp={view.specialOf.get(d)} fmt={fmt} />
              </th>
            ))}
            <th className="total-col">工時</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((emp) => {
            const weekWarn = view.warnMap.get(`${emp.id}|week`) ?? [];
            return (
              <tr key={emp.id} className={emp.active ? '' : 'inactive'}>
                <th className="sticky-col emp-cell">
                  <div className="emp-name">
                    {emp.nameZh || emp.nameEn}
                    {emp.nameZh && emp.nameEn && <span> {emp.nameEn}</span>}
                  </div>
                  <div className="emp-sub">
                    {emp.position}
                    {emp.employmentType === 'FT' && <span className="badge">正職</span>}
                    {!emp.active && <span className="badge muted">已停用</span>}
                  </div>
                </th>
                {dates.map((d) => {
                  const entry = view.byEmp.get(`${emp.id}|${d}`);
                  const warns = view.warnMap.get(`${emp.id}|${d}`) ?? [];
                  return (
                    <td key={d} className={entry ? `has-${entry.type}` : ''}>
                      <button
                        className="cell-btn"
                        disabled={!canEdit}
                        onClick={() => openCell(d, emp, entry)}
                        aria-label={`${shortName(emp)} ${shortDate(d)} ${entry ? shiftText(entry, fmt) : '未排班'}`}
                        title={entryTip(shortName(emp), d, entry, settings, fmt, warns) || undefined}
                      >
                        <ShiftCell entry={entry} settings={settings} fmt={fmt} warnings={warns} />
                      </button>
                    </td>
                  );
                })}
                <td className="total-col">
                  {formatHours(view.empHours.get(emp.id) ?? 0)}
                  <WarningDot warnings={weekWarn} />
                </td>
              </tr>
            );
          })}
          {(view.guests.length > 0 || canEdit) && (
            <tr className="section-row">
              <th className="sticky-col">
                支援人員
                {canEdit && (
                  <button className="link-btn no-print" onClick={() => openCell(dates[0], null, undefined)}>
                    ＋新增
                  </button>
                )}
              </th>
              <td colSpan={8} />
            </tr>
          )}
          {view.guests.map((g) => {
            let total = 0;
            return (
              <tr key={g} className="guest-row">
                <th className="sticky-col emp-cell">
                  <div className="emp-name">{g}</div>
                  <div className="emp-sub">外店支援</div>
                </th>
                {dates.map((d) => {
                  const entry = view.byGuest.get(`${g}|${d}`);
                  total += entry ? entryHours(entry, settings) : 0;
                  return (
                    <td key={d}>
                      <button
                        className="cell-btn"
                        disabled={!canEdit}
                        onClick={() => openCell(d, null, entry ?? guestStub(g, d))}
                        title={entryTip(g, d, entry, settings, fmt) || undefined}
                      >
                        <ShiftCell entry={entry} settings={settings} fmt={fmt} warnings={[]} />
                      </button>
                    </td>
                  );
                })}
                <td className="total-col">{formatHours(total)}</td>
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
            <td className="total-col" />
          </tr>
          <tr className="strong">
            <th className="sticky-col">每日工時</th>
            {view.summaries.map((s) => (
              <td key={s.date}>
                {formatHours(s.scheduledHours)}
                {(s.trainingHours > 0 || s.supportOutHours > 0) && (
                  <div className="sub-figures">
                    {s.trainingHours > 0 && <span>訓練 {formatHours(s.trainingHours)}</span>}
                    {s.supportOutHours > 0 && <span>含外派 {formatHours(s.supportOutHours)}</span>}
                  </div>
                )}
              </td>
            ))}
            <td className="total-col">{formatHours(view.metrics.scheduledHours)}</td>
          </tr>
          <tr className="no-print">
            <th className="sticky-col" title="含開收店及外援，不含外派與教育訓練">
              <div className="coverage-scale" style={{ height: scale.height }}>
                人力分布
                <CoverageGuides peak={scale.peak} labels />
              </div>
            </th>
            {view.coverages.map((c, i) => (
              <td key={dates[i]}>
                <CoverageMini scale={scale} slots={c.slots} gaps={c.gaps} fmt={fmt} />
              </td>
            ))}
            <td className="total-col" />
          </tr>
          <tr>
            <th className="sticky-col">早班值班</th>
            {view.duties.map((d, i) => (
              <td key={dates[i]}>
                <button className={`cell-btn note-btn${d.earlyAuto ? ' auto' : ''}`} disabled={!canEdit} onClick={() => openNote(dates[i])}>
                  {d.early}
                </button>
              </td>
            ))}
            <td className="total-col" />
          </tr>
          <tr>
            <th className="sticky-col">晚班值班</th>
            {view.duties.map((d, i) => (
              <td key={dates[i]}>
                <button className={`cell-btn note-btn${d.lateAuto ? ' auto' : ''}`} disabled={!canEdit} onClick={() => openNote(dates[i])}>
                  {d.late}
                </button>
              </td>
            ))}
            <td className="total-col" />
          </tr>
          {noteRow('重點事項', (n) => n?.keyNote ?? '')}
          {noteRow('休息說明', (n) => n?.breakNote ?? '')}
          {noteRow('工作分配', (n) => n?.tasks ?? '')}
        </tfoot>
      </table>
    </div>
  );
}

function guestStub(guestName: string, date: string): Entry {
  return { ...NO_ENTRY, id: 0, date, guestName, type: 'shift' };
}

function PhoneWeek({
  view,
  dates,
  settings,
  fmt,
  canEdit,
  openCell,
  openNote,
  openDay,
  selectedDay,
  setSelectedDay,
  mode,
  setMode,
  goWeek,
}: SubProps & {
  selectedDay: string;
  setSelectedDay: (d: string) => void;
  mode: 'day' | 'person';
  setMode: (m: 'day' | 'person') => void;
}) {
  const today = todayLocal();
  const i = Math.max(0, dates.indexOf(selectedDay));
  const day = dates[i];
  const summary = view.summaries[i];
  const duty = view.duties[i];
  const cov = view.coverages[i];
  const scale = coverageScale(view.coverages);
  const note = view.notes.get(day);
  const bh = settings.businessHours[weekdayIndex(day)];
  const axisFrom = Math.min(7, Math.floor(bh?.open ?? 7) - 1);

  const dayEntries = view.weekEntries.filter((e) => e.date === day);
  const working = dayEntries
    .filter((e) => isWorking(e))
    .sort((a, b) => (a.start as number) - (b.start as number) || (a.end as number) - (b.end as number));
  const empById = new Map(view.rows.map((e) => [e.id, e]));
  const off = dayEntries.filter((e) => !isWorking(e) && e.employeeId !== null);
  const scheduled = new Set(dayEntries.map((e) => e.employeeId));
  const unscheduled = view.rows.filter((e) => e.active && !scheduled.has(e.id));

  // 左右滑動：「依日期」換一天（週頭週尾接到上／下一週），「依人員」換一週
  const rootRef = useRef<HTMLDivElement>(null);
  const goDay = (offset: number) => {
    const target = addDays(day, offset);
    if (dates.includes(target)) setSelectedDay(target);
    else navigate(`#/week/${target}`);
  };
  useSwipe(
    rootRef,
    mode === 'day' ? { prev: () => goDay(-1), next: () => goDay(1) } : { prev: () => goWeek(-1), next: () => goWeek(1) },
  );

  return (
    <div className="phone-week" ref={rootRef}>
      <Segmented
        value={mode}
        onChange={setMode}
        options={[
          { value: 'day', label: '依日期' },
          { value: 'person', label: '依人員' },
        ]}
      />

      {mode === 'day' ? (
        <>
          <div className="day-strip" role="tablist">
            {dates.map((d, di) => (
              <button
                key={d}
                role="tab"
                aria-selected={d === day}
                className={`${d === day ? 'active' : ''}${isWeekend(d) ? ' weekend' : ''}${d === today ? ' today' : ''}`}
                onClick={() => setSelectedDay(d)}
              >
                <span className="wd">{WEEKDAY_ZH[di]}</span>
                <span className="dn">{Number(d.slice(8))}</span>
                <span className="hc">{view.summaries[di].headcount}人</span>
                {view.specialOf.get(d)?.minStaff ? <i className="special-dot" aria-label="特殊日" /> : null}
              </button>
            ))}
          </div>

          <section className="card day-card">
            {view.specialOf.get(day) && (
              <p className="day-special">
                <SpecialBadge sp={view.specialOf.get(day)} fmt={fmt} />
                {specialNeedText(view.specialOf.get(day)!, fmt)}
                {view.specialOf.get(day)!.note && <small className="muted"> · {view.specialOf.get(day)!.note}</small>}
              </p>
            )}
            <div className="day-stats">
              <div>
                <b>{summary.headcount}</b>
                <span>在店人數</span>
              </div>
              <div>
                <b>{formatHours(summary.scheduledHours)}</b>
                <span>工時</span>
              </div>
              <div>
                <b>{duty.early || '—'}</b>
                <span>早班值班</span>
              </div>
              <div>
                <b>{duty.late || '—'}</b>
                <span>晚班值班</span>
              </div>
            </div>
            {cov.slots.length > 0 && (
              <div className="coverage-big">
                <div className="coverage-scale" style={{ height: scale.height }}>
                  <CoverageGuides peak={scale.peak} labels />
                </div>
                <CoverageMini scale={scale} slots={cov.slots} gaps={cov.gaps} fmt={fmt} />
                <div className="coverage-axis">
                  <span>{formatTime(cov.slots[0].time, fmt)}</span>
                  <span>含開收店，不含外派與訓練</span>
                  <span>{formatTime(cov.end, fmt)}</span>
                </div>
                {cov.gaps.length > 0 && (
                  <p className="gap-text">
                    人力不足：{cov.gaps.map((g) => `${formatTime(g.from, fmt)}–${formatTime(g.to, fmt)}（${g.minCount}/${g.need} 人）`).join('、')}
                  </p>
                )}
              </div>
            )}
            {(note?.keyNote || note?.breakNote || note?.tasks) && (
              <dl className="day-notes">
                {note?.keyNote && (
                  <>
                    <dt>重點事項</dt>
                    <dd>{note.keyNote}</dd>
                  </>
                )}
                {note?.breakNote && (
                  <>
                    <dt>休息說明</dt>
                    <dd>{note.breakNote}</dd>
                  </>
                )}
                {note?.tasks && (
                  <>
                    <dt>工作分配</dt>
                    <dd>{note.tasks}</dd>
                  </>
                )}
              </dl>
            )}
            {canEdit && (
              <div className="day-card-actions">
                {openDay && cov.slots.length > 0 && (
                  <button className="btn small" onClick={() => openDay(day)}>
                    <Icon name="swap" size={15} /> 換人／調整這天
                  </button>
                )}
                <button className="link-btn" onClick={() => openNote(day)}>
                  編輯每日事項
                </button>
              </div>
            )}
          </section>

          <ul className="shift-list">
            {working.length === 0 && <li className="muted center">這天還沒有人上班</li>}
            {working.map((e) => {
              const emp = e.employeeId !== null ? empById.get(e.employeeId) : undefined;
              const warns = e.employeeId !== null ? (view.warnMap.get(`${e.employeeId}|${day}`) ?? []) : [];
              return (
                <li key={e.id}>
                  <button className="shift-item" disabled={!canEdit} onClick={() => openCell(day, emp ?? null, e)}>
                    <div className="si-head">
                      <span className="si-name">
                        {emp ? shortName(emp) : e.guestName}
                        {emp?.nameEn && emp.nameZh && <small> {emp.nameZh}</small>}
                        {!emp && <span className="chip chip-support">支援</span>}
                      </span>
                      <span className="si-time">
                        {shiftText(e, fmt)}
                        <small>{formatHours(entryHours(e, settings))}h</small>
                      </span>
                      <WarningDot warnings={warns} />
                    </div>
                    <TimeBar start={e.start as number} end={e.end as number} from={axisFrom} />
                    {(e.tag || e.location || e.training || e.note || !isInStore(e)) && (
                      <div className="si-meta">
                        <EntryChips entry={e} />
                        {e.note && <span className="muted">{e.note}</span>}
                      </div>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          {off.length > 0 && (
            <div className="off-groups">
              {(['off_request', 'off_assigned', 'leave'] as const).map((t) => {
                const list = off.filter((e) => e.type === t);
                if (!list.length) return null;
                return (
                  <div key={t} className="off-group">
                    <span className={`chip ${OFF_LABEL[t].cls}`}>{OFF_LABEL[t].short}</span>
                    {list.map((e) => {
                      const emp = empById.get(e.employeeId as number);
                      return (
                        <button key={e.id} className="name-btn" disabled={!canEdit} onClick={() => openCell(day, emp ?? null, e)}>
                          {emp ? shortName(emp) : ''}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}

          {canEdit && (
            <div className="unscheduled">
              {unscheduled.length > 0 && <h3>尚未排班</h3>}
              <div className="chip-row">
                {unscheduled.map((emp) => (
                  <button key={emp.id} className="chip-btn" onClick={() => openCell(day, emp, undefined)}>
                    ＋ {shortName(emp)}
                  </button>
                ))}
                <button className="chip-btn" onClick={() => openCell(day, null, undefined)}>
                  ＋ 支援人員
                </button>
              </div>
            </div>
          )}
        </>
      ) : (
        <ul className="person-list">
          {view.rows.map((emp) => (
            <li key={emp.id} className="card person-card">
              <div className="pc-head">
                <span className="si-name">
                  {shortName(emp)}
                  {emp.nameEn && emp.nameZh && <small> {emp.nameZh}</small>}
                </span>
                <span className="muted">{emp.position}</span>
                <span className="pc-hours">
                  {formatHours(view.empHours.get(emp.id) ?? 0)}h
                  <WarningDot warnings={view.warnMap.get(`${emp.id}|week`) ?? []} />
                </span>
              </div>
              <div className="pc-days">
                {dates.map((d, di) => {
                  const entry = view.byEmp.get(`${emp.id}|${d}`);
                  const warns = view.warnMap.get(`${emp.id}|${d}`) ?? [];
                  return (
                    <button
                      key={d}
                      className={`pc-day${entry ? ` has-${entry.type}` : ''}${isWeekend(d) ? ' weekend' : ''}`}
                      disabled={!canEdit}
                      onClick={() => openCell(d, emp, entry)}
                    >
                      <span className="wd">{WEEKDAY_ZH[di]}</span>
                      {entry && isWorking(entry) ? (
                        <>
                          <span className="t">{formatTime(entry.start, fmt)}</span>
                          <span className="t">{formatTime(entry.end, fmt)}</span>
                        </>
                      ) : (
                        <span className="t off">{entry ? OFF_LABEL[entry.type]?.short : ''}</span>
                      )}
                      {warns.length > 0 && <span className={`pc-warn ${warns.some((w) => w.level === 'error') ? 'error' : 'warn'}`} />}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function WarningSummary({ warnings, employees }: { warnings: ScheduleWarning[]; employees: Employee[] }) {
  const [open, setOpen] = useState(false);
  const empById = new Map(employees.map((e) => [e.id, e]));
  const errors = warnings.filter((w) => w.level === 'error').length;
  return (
    <section className={`card warn-summary no-print ${errors ? 'has-error' : ''}`}>
      <button className="warn-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name="alert" size={16} />
        排班提醒 {warnings.length} 項{errors ? `（其中 ${errors} 項需要處理）` : ''}
        <Icon name={open ? 'up' : 'down'} size={16} />
      </button>
      {open && (
        <ul className="warn-list">
          {warnings.map((w, i) => {
            const emp = empById.get(w.employeeId);
            return (
              <li key={i} className={w.level}>
                <b>{emp ? shortName(emp) : ''}</b> {w.date ? `${shortDate(w.date)}（${WEEKDAY_ZH[weekdayIndex(w.date)]}）` : '本週'}：{w.message}
              </li>
            );
          })}
          <li className="muted">提醒依勞基法常見規定計算，實際請以公司規定與主管機關解釋為準。</li>
        </ul>
      )}
    </section>
  );
}

function ClearWeekDialog({ weekStart, entries, onClose, onRefresh }: {
  weekStart: string;
  entries: Entry[];
  onClose: () => void;
  onRefresh: () => void;
}) {
  const { store, run, notify } = useApp();
  const [busy, setBusy] = useState(false);
  const shifts = entries.filter((e) => e.type === 'shift').length;
  const leave = entries.length - shifts;
  const [includeLeave, setIncludeLeave] = useState(false);
  const count = includeLeave ? entries.length : shifts;

  async function clear() {
    setBusy(true);
    const result = await run(() => api.clearWeek(store!.id, weekStart, scheduleRevision(entries), includeLeave));
    onClose();
    onRefresh();
    if (result) notify(`已清空 ${result.cleared} 筆班表紀錄`);
  }

  return (
    <Modal
      title="清空本週班表"
      onClose={() => { if (!busy) onClose(); }}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" disabled={busy} onClick={onClose}>取消</button>
          <button className="btn danger" disabled={busy || !count} onClick={clear}>
            {busy ? '清空中…' : `清空 ${count} 筆`}
          </button>
        </>
      }
    >
      <p><strong>{store!.name}</strong> · {weekStart} 至 {addDays(weekStart, 6)}</p>
      <p>本週有 {shifts} 筆班次，包含支援、外派及教育訓練。</p>
      {leave > 0 && (
        <label className="check-inline">
          <input type="checkbox" checked={includeLeave} disabled={busy} onChange={(e) => setIncludeLeave(e.target.checked)} />
          一併清空 {leave} 筆畫休、排休及請假
        </label>
      )}
      <p className="hint">清空後無法復原。每日事項、可上班時間和人力指標設定會保留。</p>
    </Modal>
  );
}

function CopyWeekDialog({
  weekStart,
  hasEntries,
  onClose,
  onDone,
}: {
  weekStart: string;
  hasEntries: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { store, run, notify } = useApp();
  const [busy, setBusy] = useState(false);
  const from = addDays(weekStart, -7);
  async function copy(overwrite: boolean) {
    setBusy(true);
    const r = await run(() => api.copyWeek(store!.id, from, weekStart, overwrite));
    setBusy(false);
    if (r) {
      onDone();
      notify(`已複製 ${r.copied} 筆${r.skipped ? `，略過 ${r.skipped} 筆已排好的格子` : ''}`);
    }
  }

  return (
    <Modal
      title="複製上週班表"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          {hasEntries && (
            <button className="btn danger" onClick={() => copy(true)} disabled={busy}>
              清空本週後複製
            </button>
          )}
          <button className="btn primary" onClick={() => copy(false)} disabled={busy}>
            {hasEntries ? '只填入空白格' : '複製'}
          </button>
        </>
      }
    >
      <p>
        把 {shortDate(from)}–{shortDate(addDays(from, 6))} 的班表複製到 {shortDate(weekStart)}–{shortDate(addDays(weekStart, 6))}。
      </p>
      {hasEntries && <p className="hint">本週已經有排班。「只填入空白格」不會改動已排好的格子。</p>}
    </Modal>
  );
}

function Legend() {
  return (
    <div className="legend no-print">
      <span>
        <i className="lg off-request" />
        夥伴畫休
      </span>
      <span>
        <i className="lg off-assigned" />
        門市排休
      </span>
      <span>
        <i className="lg off-leave" />
        請假
      </span>
      <span>
        <i className="lg support" />
        外店支援
      </span>
      <span>
        <i className="lg training" />
        教育訓練
      </span>
      <span>
        <span className="warn-dot warn static">!</span>提醒
      </span>
      <span>
        <span className="warn-dot error static">!</span>需處理
      </span>
    </div>
  );
}
