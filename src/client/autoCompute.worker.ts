/// <reference lib="webworker" />
import { buildAutoPreview, type AutoPreviewOptions } from '../shared/autoPreview';
import type { ScheduleContext } from '../shared/dayEdit';

/** 在背景執行緒算自動排班，畫面不會卡住 */
self.onmessage = (e: MessageEvent<{ id: number; inputs: ScheduleContext; opts: AutoPreviewOptions }>) => {
  const { id, inputs, opts } = e.data;
  try {
    self.postMessage({ id, result: buildAutoPreview(inputs, opts) });
  } catch (err) {
    self.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
