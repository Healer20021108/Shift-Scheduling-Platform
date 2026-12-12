import { formatTime, timeOptions, type TimeFormat } from '../../shared/time';
import type { AvailabilityKind, DayAvailability } from '../../shared/types';
import { Segmented } from './ui';

export function availabilityText(av: DayAvailability, fmt: TimeFormat): string {
  if (av.kind === 'none') return '不可';
  if (av.kind === 'any') return '可';
  if (av.from !== null && av.to !== null) return `${formatTime(av.from, fmt)}–${formatTime(av.to, fmt)}`;
  if (av.from !== null) return `${formatTime(av.from, fmt)} 後`;
  if (av.to !== null) return `${formatTime(av.to, fmt)} 前`;
  return '可';
}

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
      {timeOptions(5, 24).map((h) => (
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
}: {
  value: DayAvailability;
  onChange: (v: DayAvailability) => void;
  fmt: TimeFormat;
  compact?: boolean;
}) {
  const setKind = (kind: AvailabilityKind) =>
    onChange(kind === 'window' ? { kind, from: value.from ?? 17, to: value.to } : { kind, from: null, to: null });
  return (
    <div className={`avail-input${compact ? ' compact' : ''}`}>
      <Segmented
        small
        value={value.kind}
        onChange={setKind}
        options={[
          { value: 'any', label: '全天可' },
          { value: 'none', label: '不可' },
          { value: 'window', label: '指定時段' },
        ]}
      />
      {value.kind === 'window' && (
        <span className="avail-range">
          <OptionalTime label="從" value={value.from} fmt={fmt} onChange={(from) => onChange({ ...value, from })} />
          <span>到</span>
          <OptionalTime label="到" value={value.to} fmt={fmt} onChange={(to) => onChange({ ...value, to })} />
        </span>
      )}
    </div>
  );
}
