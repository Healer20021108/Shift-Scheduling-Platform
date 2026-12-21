/**
 * 在背景執行的試用版資料庫：讀寫 sql.js，並在每次修改後存進 IndexedDB。
 * 放在 Web Worker 裡，自動排班計算時畫面不會卡住。
 */
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { createLocalBackend, singleStore, type LocalBackend } from './backend';
import { idbGet, idbSet } from './idb';
import type { WorkerReply, WorkerRequest } from './protocol';

const KEY = self.name || 'database';
const cloud = KEY.startsWith('cloud:');
const sql = initSqlJs({ locateFile: () => wasmUrl });
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(msg: WorkerReply): void;
};

// 同一支手機開了好幾個分頁時，其他分頁存檔後這裡要重新讀取，避免互相覆蓋
const channel = new BroadcastChannel('shift-scheduling-db:' + KEY);
let stale = false;
channel.onmessage = () => {
  stale = true;
};

async function save(b: LocalBackend) {
  await idbSet(KEY, b.exportBytes());
  channel.postMessage('changed');
}

const ready: Promise<LocalBackend> = (async () => {
  const SQL = await sql;
  const stored = await idbGet<Uint8Array>(KEY);
  if (cloud && !stored) throw new Error('無法讀取門市，請重新登入');
  let backend: LocalBackend;
  try {
    backend = createLocalBackend(SQL, stored ?? null);
  } catch (err) {
    if (cloud) throw err;
    // 存的資料壞掉了：先另外保留一份，再從示範資料開始
    if (stored) await idbSet(`${KEY}-damaged-${Date.now()}`, stored);
    console.error(err);
    backend = createLocalBackend(SQL, null);
  }
  if (!stored) await save(backend);
  return backend;
})();

async function current(): Promise<LocalBackend> {
  const b = await ready;
  if (stale) {
    stale = false;
    const bytes = await idbGet<Uint8Array>(KEY);
    if (bytes) b.replace(bytes);
  }
  return b;
}

async function process(msg: WorkerRequest): Promise<WorkerReply> {
  if (msg.kind === 'prepare') {
    const bytes = msg.storeId ? (await current()).exportBytes() : msg.bytes;
    return { id: msg.id, ok: true, result: singleStore(await sql, msg.name, bytes, msg.storeId) };
  }
  const b = await current();
  if (cloud && (msg.kind === 'reset' || msg.kind === 'importTables' ||
    (msg.kind === 'request' && msg.method === 'POST' && msg.path === '/stores'))) {
    throw new Error('每個登入只能使用一間門市');
  }
  switch (msg.kind) {
    case 'request': {
      const result = await b.handle(msg.method, msg.path, msg.body);
      if (msg.method !== 'GET' && result.status < 400) await save(b);
      return { id: msg.id, ok: true, result };
    }
    case 'export':
      return { id: msg.id, ok: true, result: b.exportBytes() };
    case 'import':
      b.replace(msg.bytes);
      await save(b);
      return { id: msg.id, ok: true, result: null };
    case 'importTables':
      b.importTables(msg.tables);
      await save(b);
      return { id: msg.id, ok: true, result: null };
    case 'reset':
      b.replace(null);
      await save(b);
      return { id: msg.id, ok: true, result: null };
  }
}

// 一次處理一個，存檔完成才處理下一個
let queue: Promise<unknown> = Promise.resolve();
scope.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    let reply: WorkerReply;
    try {
      reply = await process(msg);
    } catch (err) {
      reply = { id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    scope.postMessage(reply);
  });
};
