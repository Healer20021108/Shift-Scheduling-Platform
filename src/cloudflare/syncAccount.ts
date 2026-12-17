/**
 * 雲端同步的一個店名：存密碼的雜湊、登入的裝置，和整份班表資料庫（瀏覽器上傳的備份檔）。
 * 每個店名是一個 Durable Object，請求依序處理；版本號用來發現兩台裝置同時修改。
 */
import type { SqlDatabase } from '../server/db';
import { isSyncKey, STORE_NAME_MAX, toHex } from '../shared/syncKey';

export const MAX_SYNC_BYTES = 10 * 1024 * 1024;
const CHUNK = 512 * 1024;
const DAY = 86_400_000;
/** 超過這麼久沒用的登入會失效 */
const TOKEN_IDLE_DAYS = 180;
const MAX_TOKENS = 50;
/** 連續輸錯這麼多次後開始要等待 */
const FREE_TRIES = 5;

export interface SyncRequest {
  method: string;
  /** /login、/create、/meta、/data、/password、/logout */
  path: string;
  /** 使用者輸入的店名（顯示用） */
  storeName: string;
  token?: string;
  device?: string;
  json?: Record<string, unknown>;
  bytes?: Uint8Array;
  baseVersion?: number;
  encoding?: string;
}

export interface SyncReply {
  status: number;
  json?: unknown;
  bytes?: Uint8Array;
  headers?: Record<string, string>;
}

interface AccountRow {
  name: string;
  salt: string;
  verifier: string;
  version: number;
  updated_at: number | null;
  size: number;
  encoding: string;
  fails: number;
  locked_until: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL,
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER,
  size INTEGER NOT NULL DEFAULT 0,
  encoding TEXT NOT NULL DEFAULT 'raw',
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS chunks (seq INTEGER PRIMARY KEY, data BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY,
  device TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used INTEGER NOT NULL
);
`;

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

function randomHex(bytes: number): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** 長度相同的字串比較，花的時間和內容無關 */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const asBytes = (v: unknown): Uint8Array => (v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer));

const ok = (json: unknown, status = 200): SyncReply => ({ status, json });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): SyncReply => ({ status, json: { error, ...extra } });

export function createSyncAccount(db: SqlDatabase, now: () => number = Date.now) {
  db.exec(SCHEMA);

  const tx = <T,>(fn: () => T): T => {
    if (db.transaction) return db.transaction(fn);
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  const account = () => {
    const r = db.prepare('SELECT * FROM account WHERE id = 1').get() as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      name: String(r.name),
      salt: String(r.salt),
      verifier: String(r.verifier),
      version: Number(r.version),
      updated_at: r.updated_at === null ? null : Number(r.updated_at),
      size: Number(r.size),
      encoding: String(r.encoding),
      fails: Number(r.fails),
      locked_until: Number(r.locked_until),
    } satisfies AccountRow;
  };

  const meta = (a: AccountRow) => ({ name: a.name, version: a.version, updatedAt: a.updated_at, size: a.size });

  async function issueToken(device: string): Promise<string> {
    const token = randomHex(32);
    const hash = await sha256Hex(token);
    const t = now();
    tx(() => {
      db.prepare('DELETE FROM tokens WHERE last_used < ?').run(t - TOKEN_IDLE_DAYS * DAY);
      db.prepare('INSERT INTO tokens (hash, device, created_at, last_used) VALUES (?, ?, ?, ?)').run(hash, device.slice(0, 80), t, t);
      // 登入的裝置太多時，最久沒用的先登出
      db.prepare('DELETE FROM tokens WHERE hash NOT IN (SELECT hash FROM tokens ORDER BY last_used DESC LIMIT ?)').run(MAX_TOKENS);
    });
    return token;
  }

  /** 檢查登入；成功時回傳登入的雜湊 */
  async function checkToken(token: string | undefined): Promise<string | null> {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const hash = await sha256Hex(token);
    const row = db.prepare('SELECT last_used FROM tokens WHERE hash = ?').get(hash) as { last_used: number } | undefined;
    if (!row || Number(row.last_used) < now() - TOKEN_IDLE_DAYS * DAY) return null;
    // 每小時最多記一次，避免每個請求都寫入
    if (Number(row.last_used) < now() - 3_600_000) db.prepare('UPDATE tokens SET last_used = ? WHERE hash = ?').run(now(), hash);
    return hash;
  }

  const waitText = (until: number) => `密碼輸入錯誤太多次，請 ${Math.max(1, Math.ceil((until - now()) / 60_000))} 分鐘後再試`;

  /** 核對金鑰；輸錯太多次時暫停一段時間（每多錯一次加倍，最多一小時） */
  async function checkKey(a: AccountRow, key: unknown): Promise<SyncReply | null> {
    if (a.locked_until > now()) return fail(429, waitText(a.locked_until));
    if (!isSyncKey(key)) return fail(400, '資料格式不正確');
    const good = sameText(await sha256Hex(`${a.salt}:${key}`), a.verifier);
    if (good) {
      if (a.fails) db.prepare('UPDATE account SET fails = 0, locked_until = 0 WHERE id = 1').run();
      return null;
    }
    const fails = a.fails + 1;
    const lockedUntil = fails >= FREE_TRIES ? now() + Math.min(60, 2 ** (fails - FREE_TRIES)) * 60_000 : 0;
    db.prepare('UPDATE account SET fails = ?, locked_until = ? WHERE id = 1').run(fails, lockedUntil);
    return lockedUntil ? fail(429, waitText(lockedUntil)) : fail(401, '店名或密碼不正確');
  }

  async function handle(req: SyncRequest): Promise<SyncReply> {
    const { method, path } = req;
    const a = account();
    const device = typeof req.device === 'string' ? req.device : '';

    if (method === 'POST' && path === '/create') {
      if (a) return fail(409, '這個店名已經有人使用，請換一個店名，或改用「登入」');
      const name = req.storeName.trim().slice(0, STORE_NAME_MAX);
      const key = req.json?.key;
      if (!name || !isSyncKey(key)) return fail(400, '資料格式不正確');
      const salt = randomHex(16);
      const verifier = await sha256Hex(`${salt}:${key}`);
      // 等待計算時可能有另一個請求先建立了
      if (account()) return fail(409, '這個店名已經有人使用，請換一個店名，或改用「登入」');
      db.prepare('INSERT INTO account (id, name, salt, verifier, created_at) VALUES (1, ?, ?, ?, ?)').run(name, salt, verifier, now());
      const token = await issueToken(device);
      return ok({ token, ...meta(account() as AccountRow) }, 201);
    }

    if (method === 'POST' && path === '/login') {
      if (!a) return fail(404, '找不到這個店名的雲端資料。第一次使用請選「建立」');
      const bad = await checkKey(a, req.json?.key);
      if (bad) return bad;
      const token = await issueToken(device);
      return ok({ token, ...meta(account() as AccountRow) });
    }

    // 以下都要先登入
    if (!a) return fail(401, '雲端資料已不存在，請重新登入');
    const session = await checkToken(req.token);
    if (!session) return fail(401, '登入已失效，請重新輸入店名和密碼');

    if (method === 'GET' && path === '/meta') return ok(meta(a));

    if (method === 'GET' && path === '/data') {
      const parts = db.prepare('SELECT data FROM chunks ORDER BY seq').all() as { data: unknown }[];
      const out = new Uint8Array(parts.reduce((n, p) => n + asBytes(p.data).length, 0));
      let at = 0;
      for (const p of parts) {
        const b = asBytes(p.data);
        out.set(b, at);
        at += b.length;
      }
      return { status: 200, bytes: out, headers: { 'X-Sync-Version': String(a.version), 'X-Sync-Encoding': a.encoding } };
    }

    if (method === 'PUT' && path === '/data') {
      const bytes = req.bytes;
      if (!bytes || bytes.length === 0) return fail(400, '沒有資料');
      if (bytes.length > MAX_SYNC_BYTES) return fail(413, '資料太大，無法上傳');
      const encoding = req.encoding === 'gzip' ? 'gzip' : 'raw';
      // 上傳時依據的版本和雲端不同：另一台裝置已經先改過
      if (req.baseVersion !== a.version) return fail(409, '其他裝置已經更新了雲端資料', meta(a));
      const t = now();
      tx(() => {
        db.prepare('DELETE FROM chunks').run();
        for (let i = 0, seq = 0; i < bytes.length; i += CHUNK, seq++) {
          db.prepare('INSERT INTO chunks (seq, data) VALUES (?, ?)').run(seq, bytes.subarray(i, i + CHUNK));
        }
        db.prepare('UPDATE account SET version = version + 1, updated_at = ?, size = ?, encoding = ? WHERE id = 1').run(t, bytes.length, encoding);
      });
      return ok(meta(account() as AccountRow));
    }

    if (method === 'POST' && path === '/password') {
      const bad = await checkKey(a, req.json?.key);
      if (bad) return bad;
      const next = req.json?.newKey;
      if (!isSyncKey(next)) return fail(400, '資料格式不正確');
      const salt = randomHex(16);
      const verifier = await sha256Hex(`${salt}:${next}`);
      // 改密碼後，其他裝置都要用新密碼重新登入
      tx(() => {
        db.prepare('UPDATE account SET salt = ?, verifier = ? WHERE id = 1').run(salt, verifier);
        db.prepare('DELETE FROM tokens WHERE hash != ?').run(session);
      });
      return ok({ ok: true });
    }

    if (method === 'POST' && path === '/logout') {
      db.prepare('DELETE FROM tokens WHERE hash = ?').run(session);
      return ok({ ok: true });
    }

    return fail(404, '找不到此 API');
  }

  return { handle };
}
