import { useState } from 'react';

/** 保留編輯中的「0.」及空白，交由共用的設定檢查決定能否儲存。 */
export function SettingNumber({ value, onChange, integer, label, disabled }: {
  value: number;
  onChange: (value: number) => void;
  integer?: boolean;
  label?: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<{ text: string; parsed: number } | null>(null);
  const editing = draft !== null && Object.is(draft.parsed, value);
  return (
    <input
      aria-label={label}
      inputMode={integer ? 'numeric' : 'decimal'}
      value={editing ? draft.text : Number.isFinite(value) ? String(value) : ''}
      disabled={disabled}
      aria-invalid={!Number.isFinite(value) || value < 0 || (integer && !Number.isInteger(value))}
      onChange={(e) => {
        const text = e.target.value;
        const trimmed = text.trim();
        const parsed = /^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) ? Number(trimmed) : NaN;
        setDraft({ text, parsed });
        onChange(parsed);
      }}
      onBlur={() => { if (Number.isFinite(value)) setDraft(null); }}
    />
  );
}
