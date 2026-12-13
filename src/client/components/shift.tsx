import { autoBreak, entryHours, isWorking, shiftSpan, type ScheduleWarning } from '../../shared/calc';
import { WEEKDAY_ZH, shortDate, weekdayIndex } from '../../shared/dates';
import { formatHours, formatTime, type TimeFormat } from '../../shared/time';
import { ENTRY_TYPE_LABEL, type Entry, type StoreSettings } from '../../shared/types';

export const OFF_LABEL: Record<string, { short: string; cls: string }> = {
  off_request: { short: '畫休', cls: 'off-request' },
  off_assigned: { short: '排休', cls: 'off-assigned' },
  leave: { short: '請假', cls: 'off-leave' },
};

/** 時間軸範圍（小時） */
export const AXIS_FROM = 7;
export const AXIS_TO = 24;

export function TimeBar({ start, end, from = AXIS_FROM, to = AXIS_TO }: { start: number; end: number; from?: number; to?: number }) {
  const span = to - from;
  const left = Math.max(0, ((start - from) / span) * 100);
  const width = Math.max(2, ((Math.min(end, to) - Math.max(start, from)) / span) * 100);
  return (
    <div className="timebar" aria-hidden="true">
      <span style={{ left: `${left}%`, width: `${width}%` }} />
    </div>
  );
}

export function EntryChips({ entry }: { entry: Entry }) {
  return (
    <>
      {entry.tag && <span className={`chip tag-${tagClass(entry.tag)}`}>{entry.tag}</span>}
      {entry.location && <span className="chip chip-support">支援·{entry.location}</span>}
      {entry.training && <span className="chip chip-training">訓練</span>}
    </>
  );
}

export function tagClass(tag: string): string {
  if (tag.includes('交班') && tag.includes('清帳')) return 'both';
  if (tag.includes('交班')) return 'handover';
  if (tag.includes('清帳')) return 'cash';
  return 'other';
}

export function shiftText(e: Entry, fmt: TimeFormat, sep = ' – '): string {
  if (isWorking(e)) return `${formatTime(e.start, fmt)}${sep}${formatTime(e.end, fmt)}`;
  return OFF_LABEL[e.type]?.short ?? '';
}

export function WarningDot({ warnings }: { warnings: ScheduleWarning[] }) {
  if (!warnings.length) return null;
  const level = warnings.some((w) => w.level === 'error') ? 'error' : 'warn';
  return (
    <span className={`warn-dot ${level}`} title={warnings.map((w) => w.message).join('\n')} aria-label={warnings.map((w) => w.message).join('；')}>
      !
    </span>
  );
}

/** 週班表的一格 */
export function ShiftCell({
  entry,
  settings,
  fmt,
  warnings,
  compact,
}: {
  entry: Entry | undefined;
  settings: StoreSettings;
  fmt: TimeFormat;
  warnings: ScheduleWarning[];
  compact?: boolean;
}) {
  if (!entry) return <div className="cell-empty" />;
  if (!isWorking(entry)) {
    const off = OFF_LABEL[entry.type];
    return (
      <div className={`cell-off ${off?.cls ?? ''}`}>
        {off?.short}
        {entry.note && <small>{entry.note}</small>}
      </div>
    );
  }
  return (
    <div className={`cell-shift${entry.location ? ' is-support' : ''}${entry.training ? ' is-training' : ''}`}>
      <WarningDot warnings={warnings} />
      <div className="cell-time">
        {formatTime(entry.start, fmt)}
        <wbr />
        <span className="cell-end">
          <span className="dash">–</span>
          {formatTime(entry.end, fmt)}
        </span>
      </div>
      {!compact && <TimeBar start={entry.start as number} end={entry.end as number} />}
      <div className="cell-meta">
        <span className="hours">{formatHours(entryHours(entry, settings))}h</span>
        <EntryChips entry={entry} />
      </div>
    </div>
  );
}

/** 滑鼠停在班表格子上時的說明：時間、工時、休息、標記、備註與提醒 */
export function entryTip(name: string, date: string, entry: Entry | undefined, settings: StoreSettings, fmt: TimeFormat, warnings: ScheduleWarning[] = []): string {
  if (!entry) return '';
  const lines = [`${name} · ${shortDate(date)}（${WEEKDAY_ZH[weekdayIndex(date)]}）`];
  if (isWorking(entry)) {
    const span = shiftSpan(entry);
    const rest = entry.breakHours ?? autoBreak(span, settings);
    lines.push(`${shiftText(entry, fmt)}　工時 ${formatHours(entryHours(entry, settings))}h${rest > 0 ? `（休息 ${formatHours(rest)}h）` : ''}`);
    const extra = [entry.tag, entry.location && `支援 ${entry.location}`, entry.training && '教育訓練'].filter(Boolean).join('、');
    if (extra) lines.push(extra);
  } else lines.push(ENTRY_TYPE_LABEL[entry.type]);
  if (entry.note) lines.push(`備註：${entry.note}`);
  for (const w of warnings) lines.push(`${w.level === 'error' ? '需處理' : '提醒'}：${w.message}`);
  return lines.join('\n');
}
