import type { AutoPreviewOptions, AutoPreviewResult } from '../shared/autoPreview';
import { buildAutoPreview } from '../shared/autoPreview';
import type { ScheduleContext } from '../shared/dayEdit';

let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, { ok: (r: AutoPreviewResult) => void; fail: (e: Error) => void }>();

function getWorker(): Worker | null {
  if (worker || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker(new URL('./autoCompute.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; result?: AutoPreviewResult; error?: string }>) => {
      const p = pending.get(e.data.id);
      pending.delete(e.data.id);
      if (e.data.error !== undefined) p?.fail(new Error(e.data.error));
      else p?.ok(e.data.result!);
    };
    worker.onerror = () => {
      for (const p of pending.values()) p.fail(new Error('自動排班計算失敗'));
      pending.clear();
      worker = null;
    };
  } catch {
    worker = null;
  }
  return worker;
}

/** 在瀏覽器裡產生班表預覽（Cloudflare 免費版用）；不支援背景執行緒時直接在畫面執行緒算 */
export function computeAutoPreview(inputs: ScheduleContext, opts: AutoPreviewOptions): Promise<AutoPreviewResult> {
  const w = getWorker();
  if (!w) return Promise.resolve().then(() => buildAutoPreview(inputs, opts));
  const id = ++nextId;
  return new Promise((ok, fail) => {
    pending.set(id, { ok, fail });
    w.postMessage({ id, inputs, opts });
  });
}
