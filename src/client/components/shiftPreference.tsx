import { SHIFT_PREFERENCE_LABEL, type ShiftPreference } from '../../shared/types';
import { Segmented } from './ui';

/** 排列順序：班少 → 一般 → 班多 */
export const PREFERENCE_ORDER: ShiftPreference[] = ['less', 'normal', 'more'];

export const PREFERENCE_HINT: Record<ShiftPreference, string> = {
  normal: '依給的班（可上班時間）按比例公平分配：給得多的人排得多，不是每個人一樣多。',
  more: '分配比例是一般的 2 倍；正職會優先加班。',
  less: '分配比例是一般的一半；正職盡量不加班。',
};

export function PreferenceSegmented({ value, onChange, small }: { value: ShiftPreference; onChange: (v: ShiftPreference) => void; small?: boolean }) {
  return (
    <Segmented
      small={small}
      value={value}
      onChange={onChange}
      options={PREFERENCE_ORDER.map((p) => ({ value: p, label: SHIFT_PREFERENCE_LABEL[p] }))}
    />
  );
}

/** 清單上的標籤；一般不顯示 */
export function PreferenceChip({ value }: { value: ShiftPreference }) {
  if (value === 'normal') return null;
  return <span className={`chip chip-pref-${value}`}>{SHIFT_PREFERENCE_LABEL[value]}</span>;
}
