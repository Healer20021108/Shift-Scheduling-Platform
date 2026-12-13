import { useCallback, useEffect, useMemo, useState } from 'react';
import { isPlain, type ProposedShift } from '../../shared/autoschedule';
import { reviewPreview, type DayAction, type ScheduleContext } from '../../shared/dayEdit';
import type { Entry, EntryInput } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { DayEditor, type DayEditorData } from './DayEditor';

/**
 * 週班表的單日調整：和排班頁同一個畫面（換人、改時間、移除、加一個班，即時列出當天可以上班的人與時段），
 * 但每個動作都直接存到週班表。外派、教育訓練、休假與支援人員要點格子修改。
 */
export function WeekDayEditor({
  weekStart,
  dates,
  date,
  focus,
  replace,
  onDate,
  onChanged,
  onClose,
}: {
  weekStart: string;
  dates: string[];
  date: string;
  focus: number | null;
  replace: boolean;
  onDate: (date: string) => void;
  /** 存檔後通知週班表重新載入 */
  onChanged: () => void;
  onClose: () => void;
}) {
  const { store, run, timeFormat: fmt } = useApp();
  const [ctx, setCtx] = useState<ScheduleContext | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const c = await run(() => api.scheduleContext(store!.id, weekStart));
    if (c) setCtx(c);
    return !!c;
  }, [run, store, weekStart]);
  useEffect(() => {
    // 載入失敗就關掉（錯誤訊息已經顯示）
    refresh().then((ok) => ok || onClose());
  }, [refresh, onClose]);

  const view = useMemo(() => {
    if (!ctx) return null;
    const active = new Set(ctx.employees.filter((e) => e.active).map((e) => e.id));
    const inWeek = new Set(dates);
    // 可以在這裡調整的：本週在職員工、在本店的一般班
    const editable = ctx.entries.filter((e) => e.employeeId !== null && active.has(e.employeeId) && inWeek.has(e.date) && isPlain(e));
    const shifts: ProposedShift[] = editable.map((e) => ({ employeeId: e.employeeId!, date: e.date, start: e.start!, end: e.end! }));
    const replacedIds = editable.map((e) => e.id);
    const review = reviewPreview(ctx, shifts, replacedIds);
    const data: DayEditorData = { ctx, shifts, replacedIds, issues: review.issues, stats: review.employees };
    return { data, editable };
  }, [ctx, dates]);

  async function onAction(a: DayAction) {
    if (!view || busy) return;
    const entryOf = (employeeId: number) => view.editable.find((e) => e.employeeId === employeeId && e.date === a.date);
    // 時間改了：自訂的休息時間放不下就改回自動計算
    const timed = (e: Entry, start: number, end: number): EntryInput => ({
      ...e,
      start,
      end,
      breakHours: e.breakHours !== null && e.breakHours < end - start ? e.breakHours : null,
    });
    const fresh = (employeeId: number, start: number, end: number): EntryInput => ({
      storeId: store!.id,
      date: a.date,
      employeeId,
      guestName: null,
      type: 'shift',
      start,
      end,
      breakHours: null,
      tag: '',
      location: '',
      training: false,
      note: '',
    });
    setBusy(true);
    await run(async () => {
      if (a.type === 'remove') {
        const e = entryOf(a.employeeId);
        if (e) await api.deleteEntry(store!.id, e.id);
      } else if (a.type === 'time') {
        const e = entryOf(a.employeeId);
        if (e) await api.saveEntry(store!.id, timed(e, a.start, a.end));
      } else if (a.type === 'add') {
        await api.saveEntry(store!.id, fresh(a.employeeId, a.start, a.end));
      } else {
        // 換人：沿用原本那格的班別標記與備註
        const e = entryOf(a.from);
        await api.saveEntry(store!.id, e ? { ...timed(e, a.start, a.end), employeeId: a.employeeId } : fresh(a.employeeId, a.start, a.end));
      }
    });
    await refresh();
    setBusy(false);
    onChanged();
  }

  if (!view) return null;
  return (
    <DayEditor
      data={view.data}
      dates={dates}
      date={date}
      focus={focus}
      replace={replace}
      fmt={fmt}
      edited={false}
      busy={busy}
      hint="修改會直接存到週班表。"
      fixedHint="點週班表的格子修改"
      onDate={onDate}
      onAction={onAction}
      onClose={onClose}
    />
  );
}
