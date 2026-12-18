import { autoSchedule, isPlain, type Distribution, type AutoScheduleResult, type ProposedShift } from './autoschedule';
import { previewTotals, proposedEntry, type PreviewTotals, type ScheduleContext } from './dayEdit';

/** 供預覽比對資料是否異動，使用在 Node、瀏覽器與 Cloudflare 都可同步計算的 FNV-1a。 */
export function scheduleRevision(data: unknown): string {
  const json = JSON.stringify(data);
  let hash = 2166136261;
  for (let i = 0; i < json.length; i++) hash = Math.imul(hash ^ json.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

export interface AutoPreviewOptions {
  distribution?: Distribution[];
  onlyDay?: number;
  storeId: number;
  mode: 'keep' | 'replace';
  seed: number;
  /** 不自動排，只檢查（空白草稿） */
  blank: boolean;
  /** 使用者自己排的班（已檢查過格式），自動排班時保留 */
  fixed: ProposedShift[];
  timeLimitMs?: number;
}

export type AutoPreviewResult = AutoScheduleResult &
  PreviewTotals & { seed: number; mode: 'keep' | 'replace'; weekStart: string; revision: string; context: ScheduleContext };

/**
 * 產生班表預覽：伺服器版在伺服器上算；Cloudflare 免費版每次請求的 CPU 時間很短，改在瀏覽器裡算。
 * inputs 是 schedule-context 回傳的資料（含停用的員工）。
 */
export function buildAutoPreview(inputs: ScheduleContext, opts: AutoPreviewOptions): AutoPreviewResult {
  const { mode, seed, blank, storeId } = opts;
  // 草稿期間週班表上同一格已經有班或休假：以週班表為準，草稿的班拿掉
  const taken = new Set(
    inputs.entries.filter((e) => e.employeeId !== null && !(mode === 'replace' && isPlain(e))).map((e) => `${e.employeeId}|${e.date}`),
  );
  const fixed = opts.fixed.filter((sh) => !taken.has(`${sh.employeeId}|${sh.date}`));
  const revision = scheduleRevision(inputs);
  const result = autoSchedule({
    ...inputs,
    entries: [...inputs.entries, ...fixed.map((sh, k) => proposedEntry(sh, -(k + 1), storeId))],
    employees: inputs.employees.filter((e) => e.active),
    mode,
    seed,
    timeLimitMs: opts.timeLimitMs ?? 1500,
    distribution: opts.distribution,
    onlyDay: opts.onlyDay,
    evaluateOnly: blank,
  });
  const shifts = [...fixed, ...result.shifts];
  const totals = previewTotals(inputs, shifts, result.replacedIds);
  // context：前端單日調整時，用同一份資料即時檢查，不必再問伺服器
  return { ...result, shifts, ...totals, seed, mode, weekStart: inputs.weekStart, revision, context: inputs };
}
