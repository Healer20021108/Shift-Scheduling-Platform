import { DatabaseSync } from 'node:sqlite';
import initSqlJs, { type SqlJsStatic } from 'sql.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { wrapDoSql } from '../src/cloudflare/doSql';
import { createLegacyExport } from '../src/cloudflare/legacy';
import { createSyncAccount, MAX_SYNC_BYTES, type SyncRequest } from '../src/cloudflare/syncAccount';
import type { SqlValueIn } from '../src/cloudflare/types';
import { createRepo, initDatabase } from '../src/server/db';
import { seedIfEmpty } from '../src/server/seed';
import { deriveSyncKey, normalizeStoreName, passwordError, storeNameError } from '../src/shared/syncKey';
import type { Employee, Store } from '../src/shared/types';

vi.mock('express', () => import('../src/client/local/express-shim'));
const { buildFromTables, createLocalBackend } = await import('../src/client/local/backend');

/** 模擬 Durable Object 的 SQLite：只接受 ? 參數，BLOB 以 ArrayBuffer 傳入、傳出 */
function fakeStorage() {
  const raw = new DatabaseSync(':memory:');
  const conv = (v: SqlValueIn) => (v instanceof ArrayBuffer ? new Uint8Array(v) : v);
  const sql = {
    exec(q: string, ...args: SqlValueIn[]) {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(q)) throw new Error('交易指令不能直接執行');
      const st = raw.prepare(q);
      const rows = (st.columns().length ? st.all(...(args.map(conv) as (string | number | null)[])) : (st.run(...(args.map(conv) as (string | number | null)[])), [])) as Record<
        string,
        unknown
      >[];
      const out = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? v.slice().buffer : v])));
      return { toArray: () => out as Record<string, string | number | null | ArrayBuffer>[] };
    },
  };
  const transactionSync = <T,>(fn: () => T): T => {
    raw.exec('BEGIN');
    try {
      const r = fn();
      raw.exec('COMMIT');
      return r;
    } catch (err) {
      raw.exec('ROLLBACK');
      throw err;
    }
  };
  return { sql, transactionSync };
}

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs();
});

describe('雲端同步：店名與密碼', () => {
  it('店名不分大小寫、全形半形和多餘空白', () => {
    expect(normalizeStoreName('  Ｙulon  City ')).toBe('yulon city');
    expect(storeNameError('   ')).toBe('請輸入店名');
    expect(storeNameError('x'.repeat(41))).toContain('最多');
    expect(storeNameError('星雲站')).toBeNull();
    expect(passwordError('12345')).toContain('至少');
    expect(passwordError('123456')).toBeNull();
  });

  it('金鑰由店名和密碼算出，伺服器拿不到密碼', async () => {
    const a = await deriveSyncKey('星雲站', 'secret-1');
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain('secret');
    expect(await deriveSyncKey(' 星雲站 ', 'secret-1')).toBe(a);
    expect(await deriveSyncKey('星雲站', 'secret-2')).not.toBe(a);
    // 同一個密碼在不同店名得到不同金鑰
    expect(await deriveSyncKey('星環站', 'secret-1')).not.toBe(a);
  });
});

describe('雲端同步：一個店名的雲端資料', () => {
  const setup = () => {
    let t = Date.UTC(2026, 11, 17);
    const account = createSyncAccount(wrapDoSql(fakeStorage()), () => t);
    const call = (r: Partial<SyncRequest> & { method: string; path: string }) => account.handle({ storeName: '星雲站', ...r });
    return { call, advance: (ms: number) => (t += ms) };
  };
  const key = (n: number) => String(n).repeat(64).slice(0, 64);

  it('建立、登入、上傳、下載；版本對不上時拒絕覆蓋', async () => {
    const { call } = setup();
    expect((await call({ method: 'POST', path: '/login', json: { key: key(1) } })).status).toBe(404);
    const created = await call({ method: 'POST', path: '/create', json: { key: key(1), device: 'iPhone' } });
    expect(created.status).toBe(201);
    const { token, version, name } = created.json as { token: string; version: number; name: string };
    expect(version).toBe(0);
    expect(name).toBe('星雲站');
    expect((await call({ method: 'POST', path: '/create', json: { key: key(2) } })).status).toBe(409);

    // 沒登入不能讀寫
    expect((await call({ method: 'GET', path: '/meta' })).status).toBe(401);
    expect((await call({ method: 'GET', path: '/meta', token: 'f'.repeat(64) })).status).toBe(401);

    // 比一個區塊大的資料，分段存起來
    const bytes = new Uint8Array(1_300_000).map((_, i) => i % 251);
    const put = await call({ method: 'PUT', path: '/data', token, bytes, baseVersion: 0, encoding: 'gzip' });
    expect(put.status).toBe(200);
    expect((put.json as { version: number }).version).toBe(1);

    const got = await call({ method: 'GET', path: '/data', token });
    expect(got.headers).toEqual({ 'X-Sync-Version': '1', 'X-Sync-Encoding': 'gzip' });
    expect(got.bytes).toEqual(bytes);

    // 另一台裝置登入
    const other = await call({ method: 'POST', path: '/login', json: { key: key(1), device: 'Mac' } });
    expect(other.status).toBe(200);
    const token2 = (other.json as { token: string }).token;
    expect((other.json as { version: number; size: number }).size).toBe(bytes.length);

    // 依據舊版本上傳 → 衝突，回傳雲端目前的版本
    const stale = await call({ method: 'PUT', path: '/data', token: token2, bytes: new Uint8Array([1]), baseVersion: 0 });
    expect(stale.status).toBe(409);
    expect((stale.json as { version: number }).version).toBe(1);
    const fresh = await call({ method: 'PUT', path: '/data', token: token2, bytes: new Uint8Array([1, 2]), baseVersion: 1 });
    expect((fresh.json as { version: number }).version).toBe(2);
    const meta = await call({ method: 'GET', path: '/meta', token });
    expect(meta.json).toMatchObject({ version: 2, size: 2 });

    expect((await call({ method: 'PUT', path: '/data', token, bytes: new Uint8Array(MAX_SYNC_BYTES + 1), baseVersion: 2 })).status).toBe(413);
  });

  it('密碼錯太多次要等待；改密碼後其他裝置要重新登入', async () => {
    const { call, advance } = setup();
    const { token } = (await call({ method: 'POST', path: '/create', json: { key: key(1) } })).json as { token: string };
    const other = ((await call({ method: 'POST', path: '/login', json: { key: key(1) } })).json as { token: string }).token;

    for (let i = 0; i < 4; i++) expect((await call({ method: 'POST', path: '/login', json: { key: key(2) } })).status).toBe(401);
    const locked = await call({ method: 'POST', path: '/login', json: { key: key(2) } });
    expect(locked.status).toBe(429);
    expect((locked.json as { error: string }).error).toContain('1 分鐘');
    // 等待期間連正確的密碼也不接受
    expect((await call({ method: 'POST', path: '/login', json: { key: key(1) } })).status).toBe(429);
    advance(61_000);
    expect((await call({ method: 'POST', path: '/login', json: { key: key(1) } })).status).toBe(200);

    // 改密碼要輸入目前的密碼
    expect((await call({ method: 'POST', path: '/password', token, json: { key: key(3), newKey: key(4) } })).status).toBe(401);
    expect((await call({ method: 'POST', path: '/password', token, json: { key: key(1), newKey: key(4) } })).status).toBe(200);
    expect((await call({ method: 'GET', path: '/meta', token })).status).toBe(200);
    expect((await call({ method: 'GET', path: '/meta', token: other })).status).toBe(401);
    expect((await call({ method: 'POST', path: '/login', json: { key: key(1) } })).status).toBe(401);
    expect((await call({ method: 'POST', path: '/login', json: { key: key(4) } })).status).toBe(200);

    // 登出後這個登入就失效
    expect((await call({ method: 'POST', path: '/logout', token })).status).toBe(200);
    expect((await call({ method: 'GET', path: '/meta', token })).status).toBe(401);
  });

  it('很久沒用的登入會失效', async () => {
    const { call, advance } = setup();
    const { token } = (await call({ method: 'POST', path: '/create', json: { key: key(1) } })).json as { token: string };
    advance(170 * 86_400_000);
    expect((await call({ method: 'GET', path: '/meta', token })).status).toBe(200);
    advance(170 * 86_400_000);
    expect((await call({ method: 'GET', path: '/meta', token })).status).toBe(200);
    advance(181 * 86_400_000);
    expect((await call({ method: 'GET', path: '/meta', token })).status).toBe(401);
  });
});

describe('搬移改版前的雲端資料', () => {
  const legacyDb = () => {
    const db = initDatabase(wrapDoSql(fakeStorage()));
    seedIfEmpty(createRepo(db), true);
    return db;
  };

  it('要有管理者密碼才能匯出', async () => {
    expect(createLegacyExport(legacyDb(), undefined).available()).toBe(false);
    const empty = initDatabase(wrapDoSql(fakeStorage()));
    seedIfEmpty(createRepo(empty), false);
    expect(createLegacyExport(empty, 'pw').available()).toBe(false);

    let t = 0;
    const legacy = createLegacyExport(legacyDb(), 'old-password', () => t);
    expect(legacy.available()).toBe(true);
    expect((await legacy.exportTables('nope')).status).toBe(401);
    expect((await legacy.exportTables(undefined)).status).toBe(401);
    for (let i = 0; i < 2; i++) await legacy.exportTables('nope');
    await legacy.exportTables('nope');
    expect((await legacy.exportTables('nope')).status).toBe(429);
    expect((await legacy.exportTables('old-password')).status).toBe(429);
    t += 61_000;
    const ok = await legacy.exportTables('old-password');
    expect(ok.status).toBe(200);
    const tables = (ok.json as { tables: Record<string, unknown[]> }).tables;
    expect(Object.keys(tables)).toContain('employees');
    expect(Object.keys(tables)).not.toContain('legacy_login');
  });

  it('匯出的資料表在瀏覽器裡建成一樣的資料庫', async () => {
    const src = legacyDb();
    const repo = createRepo(src);
    const store = repo.listStores()[0];
    const before = repo.listEmployees(store.id, true);
    const { tables } = (await createLegacyExport(src, 'pw').exportTables('pw')).json as { tables: Record<string, Record<string, unknown>[]> };
    // 不認得的資料表、欄位略過
    tables.unknown_table = [{ a: 1 }];
    tables.employees = tables.employees.map((e) => ({ ...e, extra_column: 'x' }));

    const b = createLocalBackend(SQL, buildFromTables(SQL, tables));
    const stores = (await b.handle('GET', '/stores')).data as Store[];
    expect(stores.map((s) => s.name)).toEqual(repo.listStores().map((s) => s.name));
    const emps = (await b.handle('GET', `/stores/${store.id}/employees?all=1`)).data as Employee[];
    expect(emps).toEqual(before);
    const copy = new SQL.Database(b.exportBytes());
    for (const t of ['entries', 'availability', 'day_notes', 'special_days', 'week_meta']) {
      expect(copy.exec(`SELECT COUNT(*) FROM ${t}`)[0].values[0][0]).toBe(tables[t].length);
    }
    expect(tables.entries.length).toBeGreaterThan(10);

    expect(() => buildFromTables(SQL, { employees: [] })).toThrow('沒有門市資料');
  });
});

describe('一個雲端登入只對應一間門市', () => {
  it('新門市從空白開始，舊版多店備份只複製選擇的門市，來源保持不變', async () => {
    const { singleStore } = await import('../src/client/local/backend');
    const original = createLocalBackend(SQL, singleStore(SQL, '東店'));
    expect((await original.handle('GET', '/stores/1/employees')).data).toEqual([]);
    await original.handle('POST', '/stores/1/employees', { nameZh: '甲' });
    await original.handle('POST', '/stores', { name: '西店' });
    await original.handle('POST', '/stores/2/employees', { nameZh: '乙' });
    const bytes = original.exportBytes();
    expect(() => singleStore(SQL, '新店', bytes)).toThrow('選擇');
    const extracted = singleStore(SQL, '新店', bytes, 2);
    const raw = new SQL.Database(extracted);
    expect(raw.exec('SELECT name FROM stores')[0].values).toEqual([['新店']]);
    expect(raw.exec('SELECT name_zh FROM employees')[0].values).toEqual([['乙']]);
    raw.close();
    expect((await original.handle('GET', '/stores')).data).toHaveLength(2);
    expect((await original.handle('GET', '/stores/1/employees')).data).toHaveLength(1);
  });
});
