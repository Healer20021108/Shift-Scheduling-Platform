import { databaseKey } from './accounts';
import type { LocalResponse } from './backend';
import type { WorkerReply, WorkerRequestInput } from './protocol';

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: databaseKey() });
  worker.onmessage = (e: MessageEvent<WorkerReply>) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.result);
    else p.reject(new Error(e.data.error));
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || '資料庫無法啟動');
    for (const p of pending.values()) p.reject(err);
    pending.clear();
  };
  return worker;
}

function call<T>(msg: WorkerRequestInput, transfer: Transferable[] = []): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

/** 資料有修改時通知（雲端同步用） */
const changeListeners = new Set<() => void>();
export function onLocalChange(fn: () => void): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

export async function localRequest(method: string, path: string, body?: unknown): Promise<LocalResponse> {
  const r = await call<LocalResponse>({ kind: 'request', method, path, body });
  if (method !== 'GET' && r.status < 400) for (const fn of changeListeners) fn();
  return r;
}
export const exportBackup = () => call<Uint8Array>({ kind: 'export' });
export const importBackup = (bytes: Uint8Array) => call<null>({ kind: 'import', bytes }, [bytes.buffer]);
export const resetLocalData = () => call<null>({ kind: 'reset' });
export const importTables = (tables: Record<string, Record<string, unknown>[]>) => call<null>({ kind: 'importTables', tables });

export const prepareStore = (name: string, bytes?: Uint8Array, storeId?: number) =>
  call<Uint8Array>({ kind: 'prepare', name, bytes, storeId });
