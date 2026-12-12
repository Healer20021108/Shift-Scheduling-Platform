export type TimeFormat = 'decimal' | 'clock';

/** 9.5 → '9.5'（decimal）或 '09:30'（clock） */
export function formatTime(h: number | null | undefined, fmt: TimeFormat = 'decimal'): string {
  if (h === null || h === undefined || Number.isNaN(h)) return '';
  if (fmt === 'decimal') return formatHours(h);
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatHours(h: number): string {
  // 保留 15 分鐘的精度，同時維持整點與半點原本的一位小數格式。
  return h.toFixed(2).replace(/0$/, '');
}

/** 以 30 分鐘為單位的時間選項 */
export function timeOptions(from = 0, to = 24, step = 0.5): number[] {
  const out: number[] = [];
  for (let h = from; h <= to + 1e-9; h += step) out.push(Math.round(h * 100) / 100);
  return out;
}

export function roundHalf(h: number): number {
  return Math.round(h * 2) / 2;
}
