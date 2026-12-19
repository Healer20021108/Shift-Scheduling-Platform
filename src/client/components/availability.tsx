import { isWorking } from '../../shared/calc';
import { formatTime, timeOptions, type TimeFormat } from '../../shared/time';
import type { AvailabilityKind, DayAvailability, Entry } from '../../shared/types';
import { Segmented } from './ui';

/** 先容許點按時的輕微移動，只有橫向位移較大才開始選取。 */
export function calendarGesture(dx: number, dy: number): 'pending' | 'select' | 'scroll' {
  if (Math.hypot(dx, dy) < 8) return 'pending';
  return Math.abs(dx) > Math.abs(dy) ? 'select' : 'scroll';
}

/** 拖曳以起點決定整段加入或移除，區間外維持原來的選取。 */
export function dragSelection(dates: string[], selected: string[], anchor: string, end: string): string[] {
  const [from, to] = anchor < end ? [anchor, end] : [end, anchor];
  const add = !selected.includes(anchor);
  return dates.filter((d) => (d >= from && d <= to ? add : selected.includes(d)));
}

export function availabilityText(av: DayAvailability, fmt: TimeFormat): string {
  if (av.kind === 'none') return '不可';
  if (av.kind === 'any') return '可';
  if (av.from !== null && av.to !== null) return `${formatTime(av.from, fmt)}–${formatTime(av.to, fmt)}`;
  if (av.from !== null) return `${formatTime(av.from, fmt)} 後`;
  if (av.to !== null) return `${formatTime(av.to, fmt)} 前`;
  return '可';
}

/** 混合選取時不代入第一天的時段，避免意外覆蓋其他日期。 */
export function commonAvailability(values: DayAvailability[]): DayAvailability | null {
  const first = values[0];
  return first && values.every((v) => v.kind === first.kind && v.from === first.from && v.to === first.to) ? first : null;
}

export function conflictsWithShift(value: DayAvailability, entry?: Entry) {
  if (!entry || !isWorking(entry)) return false;
  if (value.kind !== 'window') return value.kind === 'none';
  return (value.from !== null && entry.start! < value.from) || (value.to !== null && entry.end! > value.to);
}

export function invalidWindow(value: DayAvailability) {
  return value.kind === 'window' && (value.to ?? 30) <= (value.from ?? 0);
}

function windowHint(value: DayAvailability, fmt: TimeFormat, minShiftHours?: number) {
  if (value.from === null && value.to === null) return '兩端不限視為全天可。';
  const from = value.from === null ? null : Math.ceil(value.from * 2) / 2;
  const to = value.to === null ? null : Math.floor(value.to * 2) / 2;
  if (from !== null && from > 24) return '自動排班最晚從 24 點開始，凌晨開始的班請選隔天。';
  if ((to ?? 30) <= (from ?? 0)) return '指定時段內沒有完整的半小時，自動排班無法安排。';
  if (minShiftHours && (to ?? 30) - (from ?? 0) < minShiftHours) {
    return `可排時段不足最短班 ${minShiftHours} 小時，自動排班無法安排。`;
  }
  if (from !== value.from || to !== value.to) {
    return `自動排班以半小時為單位，可排範圍為 ${availabilityText({ ...value, from, to }, fmt)}。`;
  }
  return '自動排班以半小時為單位。';
}

const times = timeOptions(0, 30, 0.25);

function OptionalTime({
  value,
  onChange,
  fmt,
  label,
}: {
  value: number | null;
  onChange: (v: number | null) => void;
  fmt: TimeFormat;
  label: string;
}) {
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
      <option value="">不限</option>
      {value !== null && !times.includes(value) && <option value={value}>{formatTime(value, fmt)}</option>}
      {times.map((h) => (
        <option key={h} value={h}>
          {formatTime(h, fmt)}
        </option>
      ))}
    </select>
  );
}

/** 一天的可上班時間：全天可 / 不可 / 指定時段 */
export function AvailabilityInput({
  value,
  onChange,
  fmt,
  compact,
  minShiftHours,
}: {
  value: DayAvailability | null;
  onChange: (v: DayAvailability) => void;
  fmt: TimeFormat;
  compact?: boolean;
  minShiftHours?: number;
}) {
  const setKind = (kind: AvailabilityKind | '') => {
    if (!kind) return;
    if (kind === value?.kind) return onChange(value);
    onChange({ kind, from: kind === 'window' ? 17 : null, to: null });
  };
  return (
    <div className={`avail-input${compact ? ' compact' : ''}`}>
      <Segmented
        small
        value={value?.kind ?? ''}
        onChange={setKind}
        options={[
          { value: 'any', label: '全天可' },
          { value: 'none', label: '不可' },
          { value: 'window', label: '指定時段' },
        ]}
      />
      {value?.kind === 'window' && (
        <>
          <span className="avail-range">
            <OptionalTime label="從" value={value.from} fmt={fmt} onChange={(from) => onChange({ ...value, from })} />
            <span>到</span>
            <OptionalTime label="到" value={value.to} fmt={fmt} onChange={(to) => onChange({ ...value, to })} />
          </span>
          {invalidWindow(value) ? (
            <span className="error-text" role="alert">結束要晚於開始，跨日請選 24 點以後。</span>
          ) : (
            <span className="hint">
              {formatTime(24.5, fmt)} 是隔天 00:30。{windowHint(value, fmt, minShiftHours)}
            </span>
          )}
        </>
      )}
    </div>
  );
}
