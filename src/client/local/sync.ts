/**
 * 雲端同步（Cloudflare 版）：班表平常存在這台裝置的瀏覽器裡，
 * 輸入店名＋密碼後，每次修改都把整份資料存一份到雲端；其他裝置打開或切回來時下載最新的一份。
 * 雲端每次存檔都會加版本號：上傳時版本對不上，代表另一台裝置先改過，交給使用者決定要留哪一份。
 */
import { deriveSyncKey, toHex } from '../../shared/syncKey';
import { accounts, dirtyKey, initAccounts, mounted, type Saved } from './accounts';
import { idbDelete, idbGet, idbSet } from './idb';
import { returnToSchedule } from '../sessions';
import { exportBackup, importBackup, importTables, onLocalChange, prepareStore } from './transport';

const PUSH_DELAY = 1500;
const CHECK_EVERY = 60_000;

export interface SyncMeta {
  name: string;
  version: number;
  updatedAt: number | null;
  size: number;
}

export type SyncStatus =
  | 'off'
  | 'synced'
  | 'pending'
  | 'syncing'
  | 'offline'
  /** 兩台裝置都改過 */
  | 'conflict'
  /** 雲端有其他裝置的新資料 */
  | 'remote-newer'
  /** 登入失效（例如在別台改了密碼） */
  | 'expired'
  | 'error';

export interface SyncState {
  store: string | null;
  status: SyncStatus;
  syncedAt: number | null;
  message: string;
  remote: SyncMeta | null;
}

export class SyncError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

function readSaved(): Saved | null {
  if (!mounted) return null;
  const s = accounts.read(mounted.store);
  return s?.database === mounted.database && s.token === mounted.token ? s : null;
}

function writeSaved(s: Saved) {
  if (readSaved()) accounts.save(s);
}

/** 修改計數：上傳期間又有新的修改時，上傳完仍算有修改 */
const dirtyCount = () => mounted ? Number(localStorage.getItem(dirtyKey(mounted)) ?? 0) : 0;
const isDirty = () => dirtyCount() > 0;
function markDirty() {
  if (mounted) localStorage.setItem(dirtyKey(mounted), String(dirtyCount() + 1));
}
function clearDirty(seen?: number) {
  if (mounted && (seen === undefined || dirtyCount() === seen)) localStorage.removeItem(dirtyKey(mounted));
}

let state: SyncState = { store: null, status: 'off', syncedAt: null, message: '', remote: null };
const listeners = new Set<() => void>();

function set(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

export const syncStore = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  get: () => state,
};

function refreshFromSaved(status?: SyncStatus) {
  const s = readSaved();
  set({ store: s?.store ?? null, syncedAt: s?.syncedAt ?? null, status: s ? (status ?? (isDirty() ? 'pending' : 'synced')) : 'off' });
}

function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/Android/.test(ua)) return 'Android';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Mac/.test(ua)) return 'Mac';
  return '瀏覽器';
}

async function call(
  store: string,
  method: string,
  path: string,
  opts: { token?: string; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } = {},
): Promise<Response> {
  const headers: Record<string, string> = { 'X-Sync-Store': encodeURIComponent(store), ...opts.headers };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.bytes) {
    headers['Content-Type'] = 'application/octet-stream';
    body = opts.bytes as BodyInit;
  }
  let res: Response;
  try {
    res = await fetch(`${import.meta.env.BASE_URL}api/sync${path}`, { method, headers, body, cache: 'no-store', signal: AbortSignal.timeout(12000) });
  } catch {
    throw new SyncError(0, '無法連線到雲端，請檢查網路');
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    throw new SyncError(res.status, typeof data.error === 'string' ? data.error : `雲端發生錯誤（${res.status}）`, data);
  }
  return res;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
}

async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

const gzip = (b: Uint8Array) => (typeof CompressionStream === 'undefined' ? null : transform(b, new CompressionStream('gzip')));

async function gunzip(b: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new SyncError(0, '這個瀏覽器版本太舊，無法下載雲端資料，請更新瀏覽器');
  return transform(b, new DecompressionStream('gzip'));
}

// 一次只做一件同步的事
let chain: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

function handleFailure(err: unknown) {
  if (err instanceof SyncError) {
    if (err.status === 0) return set({ status: 'offline', message: err.message });
    if (err.status === 401) {
      const s = readSaved();
      if (s) writeSaved({ ...s, expired: true });
      return set({ status: 'expired', message: err.message });
    }
    if (err.status === 409) return set({ status: 'conflict', message: err.message, remote: err.data as unknown as SyncMeta });
  }
  set({ status: 'error', message: err instanceof Error ? err.message : String(err) });
}

/** 把這台裝置的資料上傳；force = 不管雲端版本，直接覆蓋 */
async function pushNow(force = false): Promise<void> {
  const s = readSaved();
  if (!s) return;
  const seen = dirtyCount();
  const raw = await exportBackup();
  const hash = await sha256(raw);
  if (hash === s.hash && !force) {
    clearDirty(seen);
    refreshFromSaved();
    return;
  }
  set({ status: 'syncing', message: '' });
  const packed = await gzip(raw);
  const base = force ? ((await (await call(s.store, 'GET', '/meta', { token: s.token })).json()) as SyncMeta).version : s.version;
  const res = await call(s.store, 'PUT', '/data', {
    token: s.token,
    bytes: packed ?? raw,
    headers: { 'X-Sync-Base-Version': String(base), 'X-Sync-Encoding': packed ? 'gzip' : 'raw' },
  });
  const meta = (await res.json()) as SyncMeta;
  writeSaved({ ...s, version: meta.version, hash, syncedAt: Date.now() });
  clearDirty(seen);
  refreshFromSaved();
}

async function download(store: string, token: string) {
  const res = await call(store, 'GET', '/data', { token });
  const version = Number(res.headers.get('X-Sync-Version'));
  const body = new Uint8Array(await res.arrayBuffer());
  if (!body.length) throw new Error('雲端尚無班表');
  const raw = res.headers.get('X-Sync-Encoding') === 'gzip' ? await gunzip(body) : body;
  return { raw, version };
}

/** 下載雲端的資料，取代這台裝置的資料 */
async function pullNow(): Promise<void> {
  const s = readSaved();
  if (!s) return;
  set({ status: 'syncing', message: '' });
  const { raw, version } = await download(s.store, s.token);
  await importBackup(raw);
  // 匯入後資料庫會補上新版的欄位，用匯入後的內容當作基準
  const hash = await sha256(await exportBackup());
  writeSaved({ ...s, version, hash, syncedAt: Date.now() });
  clearDirty();
  refreshFromSaved();
}

/** 問雲端有沒有比這台新的資料 */
async function remoteMeta(): Promise<SyncMeta | null> {
  const s = readSaved();
  if (!s) return null;
  const meta = (await (await call(s.store, 'GET', '/meta', { token: s.token })).json()) as SyncMeta;
  return meta;
}

let pushTimer: number | undefined;
function schedulePush() {
  window.clearTimeout(pushTimer);
  pushTimer = window.setTimeout(() => {
    void exclusive(() => pushNow()).catch(handleFailure);
  }, PUSH_DELAY);
}

/** 畫面上有開著的視窗時不自動重新載入，避免打到一半的內容不見 */
const busyOnScreen = () => document.querySelector('.modal-backdrop') !== null;

/**
 * 檢查雲端：這台有修改就上傳；雲端比較新就下載。
 * apply = 下載後重新載入畫面（使用者剛切回來時）；否則只提示。
 */
async function checkRemote(apply: boolean): Promise<void> {
  const s = readSaved();
  if (!s || state.status === 'conflict' || state.status === 'expired') return;
  if (isDirty()) return pushNow();
  const meta = await remoteMeta();
  if (!meta || meta.version === s.version) {
    refreshFromSaved();
    return;
  }
  if (apply && !busyOnScreen()) {
    await pullNow();
    window.location.reload();
    return;
  }
  set({ status: 'remote-newer', remote: meta, message: '' });
}

/** 開啟網頁時：先和雲端對齊，再顯示畫面 */
export async function startSync(): Promise<void> {
  await initAccounts();
  onLocalChange(() => {
    if (!readSaved()) return;
    markDirty();
    if (state.status !== 'conflict' && state.status !== 'expired') {
      set({ status: 'pending' });
      schedulePush();
    }
  });
  const s = readSaved();
  refreshFromSaved(s?.expired ? 'expired' : undefined);
  if (s && !s.expired) {
    try {
      await exclusive(async () => {
        if (!(await idbGet(s.database))) {
          if (isDirty()) throw new Error('找不到尚未上傳的班表，請檢查瀏覽器儲存空間');
          const { raw, version } = await download(s.store, s.token);
          await idbSet(s.database, raw);
          writeSaved({ ...s, version, hash: await sha256(raw) });
          return;
        }
        if (isDirty()) return pushNow();
        const meta = await remoteMeta();
        if (meta && meta.version !== s.version) await pullNow();
        else refreshFromSaved();
      });
    } catch (err) {
      handleFailure(err);
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void exclusive(() => checkRemote(true)).catch(handleFailure);
  });
  window.addEventListener('online', () => void exclusive(() => checkRemote(false)).catch(handleFailure));
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void exclusive(() => checkRemote(false)).catch(handleFailure);
  }, CHECK_EVERY);
}

// 切換時優先送出剛儲存的修改。離線或版本衝突時仍保留原門市的待同步標記。
async function flushCurrent() {
  if (isDirty() && state.status !== 'expired' && state.status !== 'conflict') {
    await pushNow().catch(handleFailure);
  }
}

export const sync = {
  // 先準備好新門市的獨立資料庫才切換。舊分頁、舊計時器永遠不會讀到別家店的憑證。
  login: (store: string, password: string, create: boolean, sourceId?: number) =>
    exclusive(async () => {
      await flushCurrent();
      const key = await deriveSyncKey(store, password);
      const initial = create ? await prepareStore(store, undefined, sourceId) : null;
      const r = await (await call(store, 'POST', create ? '/create' : '/login', { json: { key, device: deviceName() } })).json() as SyncMeta & { token: string };
      const previous = accounts.read(r.name);
      if (previous && await idbGet(previous.database)) {
        // 重新登入只更新憑證，未上傳的修改留給版本檢查處理。
        accounts.save({ ...previous, token: r.token, expired: false });
      } else {
        const database = 'cloud:' + crypto.randomUUID();
        let raw: Uint8Array;
        let version: number;
        if (r.size) {
          ({ raw, version } = await download(r.name, r.token));
        } else {
          raw = initial ?? await prepareStore(r.name);
          const packed = await gzip(raw);
          const res = await call(r.name, 'PUT', '/data', {
            token: r.token, bytes: packed ?? raw,
            headers: { 'X-Sync-Base-Version': String(r.version), 'X-Sync-Encoding': packed ? 'gzip' : 'raw' },
          });
          version = (await res.json() as SyncMeta).version;
        }
        await idbSet(database, raw);
        accounts.save({ store: r.name, token: r.token, database, version, hash: await sha256(raw), syncedAt: Date.now() });
      }
      accounts.select(r.name);
      returnToSchedule();
    }),

  switchTo: (name: string) => exclusive(async () => {
    await flushCurrent();
    const target = accounts.read(name);
    if (!target || target.expired) throw new SyncError(401, '請重新登入這間門市');
    try {
      await call(name, 'GET', '/meta', { token: target.token });
    } catch (err) {
      if (err instanceof SyncError && err.status === 401 && accounts.read(name)?.token === target.token) {
        accounts.save({ ...target, expired: true });
      }
      if (!(err instanceof SyncError && err.status === 0 && await idbGet(target.database))) throw err;
    }
    accounts.select(name);
    returnToSchedule();
  }),

  syncNow: () =>
    exclusive(async () => {
      if (isDirty()) return pushNow();
      const s = readSaved();
      const meta = await remoteMeta();
      if (s && meta && meta.version !== s.version) {
        await pullNow();
        window.location.reload();
      }
    }).catch((err) => {
      handleFailure(err);
      throw err;
    }),

  /** 載入其他裝置的新資料 */
  loadRemote: () =>
    exclusive(async () => {
      await pullNow();
      window.location.reload();
    }).catch((err) => {
      handleFailure(err);
      throw err;
    }),

  /** 兩台都改過時：mine = 用這台的覆蓋雲端；theirs = 改用雲端的 */
  resolve: (keep: 'mine' | 'theirs') =>
    exclusive(async () => {
      if (keep === 'mine') return pushNow(true);
      await pullNow();
      window.location.reload();
    }).catch((err) => {
      handleFailure(err);
      throw err;
    }),

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const s = readSaved();
    if (!s) return;
    const [key, newKey] = await Promise.all([deriveSyncKey(s.store, oldPassword), deriveSyncKey(s.store, newPassword)]);
    await call(s.store, 'POST', '/password', { token: s.token, json: { key, newKey } });
  },

  signOut: () => exclusive(async () => {
    const s = readSaved();
    await flushCurrent();
    if (s) {
      if (isDirty()) throw new Error('還有修改未上傳，請先完成同步再登出。也可以切換門市，保留未上傳的修改。');
      window.clearTimeout(pushTimer);
      accounts.forget(s);
      await idbDelete(s.database);
      await call(s.store, 'POST', '/logout', { token: s.token, json: {} }).catch(() => {});
    } else accounts.select(null);
    returnToSchedule();
  }),

  keepOnly: (id: number) => exclusive(async () => {
    const s = readSaved();
    if (!s || state.status === 'conflict' || state.status === 'remote-newer') throw new Error('請先完成同步再分開門市');
    await importBackup(await prepareStore(s.store, undefined, id));
    markDirty();
  }),

  async restore(bytes: Uint8Array) {
    const s = readSaved();
    await importBackup(s ? await prepareStore(s.store, bytes) : bytes);
    sync.markChanged();
  },

  /** 還原備份或回到示範資料之後：下次打開時上傳 */
  markChanged() {
    if (readSaved()) markDirty();
  },
};

/** 改版前的雲端資料 */
export const legacy = {
  async available(): Promise<boolean> {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}api/legacy/status`, { cache: 'no-store' });
      if (!res.ok) return false;
      return Boolean(((await res.json()) as { available?: boolean }).available);
    } catch {
      return false;
    }
  },

  /** 用原本的管理者密碼把整份資料搬到這台裝置 */
  async importToThisDevice(password: string): Promise<void> {
    let res: Response;
    try {
      res = await fetch(`${import.meta.env.BASE_URL}api/legacy/export`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        cache: 'no-store',
      });
    } catch {
      throw new SyncError(0, '無法連線到雲端，請檢查網路');
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string; tables?: Record<string, Record<string, unknown>[]> };
    if (!res.ok || !data.tables) throw new SyncError(res.status, data.error ?? `發生錯誤（${res.status}）`);
    await importTables(data.tables);
    sync.markChanged();
  },
};
