import { WEEKDAY_ZH } from '../../shared/dates';
import { formatTime, type TimeFormat } from '../../shared/time';
import type { BusinessHours } from '../../shared/types';
import { TimeSelect } from './ui';

/** 只有相鄰且時段相同的日子才合併顯示，儲存時仍保留每天的時間。 */
export function describeHours(hours: BusinessHours[], fmt: TimeFormat) {
  const ranges: { first: number; last: number; time: string }[] = [];
  hours.forEach((h, index) => {
    const time = h.closed ? '公休' : `${formatTime(h.open, fmt)}–${formatTime(h.close, fmt)}`;
    const previous = ranges.at(-1);
    if (previous?.time === time) previous.last = index;
    else ranges.push({ first: index, last: index, time });
  });
  return ranges.map(({ first, last, time }) => {
    const day = first === last ? '週' + WEEKDAY_ZH[first]
      : last - first === 6 ? '每天' : `週${WEEKDAY_ZH[first]}至週${WEEKDAY_ZH[last]}`;
    return day + ' ' + time;
  });
}

export function copyHours(hours: BusinessHours[], source: number, end: number) {
  const { open, close } = hours[source];
  return hours.map((h, i) => i > source && i <= end && !h.closed ? { ...h, open, close } : h);
}

export function BusinessHoursEditor({ hours, onChange, fmt, canEdit }: {
  hours: BusinessHours[];
  onChange: (hours: BusinessHours[]) => void;
  fmt: TimeFormat;
  canEdit: boolean;
}) {
  const first = hours.findIndex((h) => !h.closed);
  const update = (index: number, change: Partial<BusinessHours>) =>
    onChange(hours.map((h, i) => i === index ? { ...h, ...change } : h));

  return (
    <details className="advanced-settings store-hours" id="hours">
      <summary>
        營業時間與公休
        <small>{describeHours(hours, fmt).map((range) => <span key={range}>{range}</span>)}</small>
      </summary>
      <div className="hours-grid">
        {canEdit && (
          <div className="btn-row">
            {first >= 0 && hours.filter((h) => !h.closed).length > 1 && (
              <button className="btn small" onClick={() => onChange(copyHours(hours, first, 6))}>
                週{WEEKDAY_ZH[first]}時間套用至所有營業日
              </button>
            )}
            <button className="btn small" disabled={hours[0].closed} onClick={() => onChange(copyHours(hours, 0, 4))}>週一套用至週二～五</button>
            <button className="btn small" disabled={hours[5].closed} onClick={() => onChange(copyHours(hours, 5, 6))}>週六套用至週日</button>
          </div>
        )}
        <p className="hint">套用時間會保留公休。跨日請選 24:00 以後，例如 25:30 是隔天 01:30。</p>
        {hours.map((h, i) => (
          <div key={i} className="hours-row">
            <b>星期{WEEKDAY_ZH[i]}</b>
            <TimeSelect label={`星期${WEEKDAY_ZH[i]}開店`} value={h.open} fmt={fmt} onChange={(open) => update(i, { open })} />
            <span>–</span>
            <TimeSelect label={`星期${WEEKDAY_ZH[i]}打烊`} value={h.close} fmt={fmt} to={30} onChange={(close) => update(i, { close })} />
            <label className="check-inline">
              <input type="checkbox" aria-label={`星期${WEEKDAY_ZH[i]}公休`} checked={h.closed}
                onChange={(e) => update(i, { closed: e.target.checked })} />
              公休
            </label>
          </div>
        ))}
      </div>
    </details>
  );
}
