/**
 * 瀏覽器試用版的「伺服器」：和正式版用同一份 API（server/routes.ts）、
 * 同一份資料庫程式（server/db.ts），只是 SQLite 換成 sql.js、資料存在瀏覽器裡。
 */
import type { Database, SqlJsStatic, SqlValue } from 'sql.js';
import { createRepo, initDatabase } from '../../server/db';
import { createRoutes, HttpError } from '../../server/routes';
import { defaultSettings } from '../../shared/types';
import { seedIfEmpty } from '../../server/seed';
import { ShimResponse, type ShimRouter } from './express-shim';
import { wrapSqlJs } from './sqljs';

export interface LocalResponse {
  status: number;
  data: unknown;
}

export interface LocalBackend {
  handle(method: string, path: string, body?: unknown): Promise<LocalResponse>;
  /** 整個資料庫（SQLite 檔案格式，和伺服器版的 schedule.db 相同） */
  exportBytes(): Uint8Array;
  /** 換成另一份資料庫；null = 重新建立示範資料 */
  replace(bytes: Uint8Array | null): void;
  /** 換成用各資料表的內容建立的資料庫（搬移改版前的雲端資料） */
  importTables(tables: Record<string, Record<string, unknown>[]>): void;
}

export class InvalidBackupError extends Error {}

export function createLocalBackend(SQL: SqlJsStatic, bytes: Uint8Array | null): LocalBackend {
  let raw: Database | null = null;
  let router: ShimRouter | null = null;

  function open(data: Uint8Array | null) {
    let next: Database;
    try {
      next = data ? new SQL.Database(data) : new SQL.Database();
      if (data) {
        const t = next.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('stores', 'employees', 'entries')");
        if ((t[0]?.values.length ?? 0) < 3) throw new Error('missing tables');
      }
    } catch {
      throw new InvalidBackupError('這不是排班系統的備份檔');
    }
    const db = initDatabase(wrapSqlJs(next));
    const repo = createRepo(db);
    seedIfEmpty(repo, true);
    raw?.close();
    raw = next;
    router = createRoutes(repo, null) as unknown as ShimRouter;
  }

  open(bytes);

  return {
    async handle(method, path, body) {
      const url = new URL(path, 'http://local');
      const req = {
        method,
        path: url.pathname,
        params: {},
        query: Object.fromEntries(url.searchParams),
        body: body === undefined ? undefined : JSON.parse(JSON.stringify(body)),
        headers: {},
      };
      const res = new ShimResponse();
      try {
        const handled = await (router as ShimRouter).handle(req, res);
        if (!handled) return { status: 404, data: { error: '找不到此 API' } };
        return { status: res.statusCode, data: res.body };
      } catch (err) {
        if (err instanceof HttpError) return { status: err.status, data: { error: err.message } };
        console.error(err);
        return { status: 500, data: { error: `發生錯誤：${err instanceof Error ? err.message : String(err)}` } };
      }
    },
    exportBytes() {
      const db = raw as Database;
      const out = db.export();
      // sql.js 匯出時會重新開啟資料庫，連線設定要重設
      db.exec('PRAGMA foreign_keys = ON;');
      return out;
    },
    replace(data) {
      open(data);
    },
    importTables(tables) {
      open(buildFromTables(SQL, tables));
    },
  };
}

const cell = (v: unknown): SqlValue => (v === undefined || v === null ? null : typeof v === 'boolean' ? (v ? 1 : 0) : (v as SqlValue));

/** 用各資料表的資料列建立一份新的資料庫。現在的資料庫沒有的資料表和欄位會略過 */
export function buildFromTables(SQL: SqlJsStatic, tables: Record<string, Record<string, unknown>[]>): Uint8Array {
  const db = new SQL.Database();
  try {
    initDatabase(wrapSqlJs(db));
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec('BEGIN;');
    for (const [name, rows] of Object.entries(tables)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !Array.isArray(rows)) continue;
      const cols = new Set((db.exec(`PRAGMA table_info("${name}")`)[0]?.values ?? []).map((v) => String(v[1])));
      if (cols.size === 0) continue;
      db.exec(`DELETE FROM "${name}";`);
      for (const row of rows) {
        const keys = Object.keys(row ?? {}).filter((k) => cols.has(k));
        if (keys.length === 0) continue;
        db.run(
          `INSERT INTO "${name}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
          keys.map((k) => cell(row[k])),
        );
      }
    }
    db.exec('COMMIT;');
    db.exec('PRAGMA foreign_keys = ON;');
    if (db.exec('SELECT COUNT(*) FROM stores')[0]?.values[0]?.[0] === 0) throw new InvalidBackupError('沒有門市資料');
    return db.export();
  } finally {
    db.close();
  }
}

/** 用獨立連線建立空店或抽出舊備份中的單一門市，不修改來源資料。 */
export function singleStore(SQL: SqlJsStatic, name: string, bytes?: Uint8Array, storeId?: number) {
  const raw = new SQL.Database(bytes);
  try {
    if (bytes && !raw.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stores'").length) {
      throw new InvalidBackupError('這不是排班系統的備份檔');
    }
    // 伺服器備份可能含登入資料，不應複製到雲端門市。
    raw.exec('DROP TABLE IF EXISTS store_sessions; DROP TABLE IF EXISTS store_logins;');
    const repo = createRepo(initDatabase(wrapSqlJs(raw)));
    if (!bytes) repo.createStore(name, defaultSettings());
    const stores = repo.listStores();
    const keep = storeId === undefined && stores.length === 1 ? stores[0] : stores.find(s => s.id === storeId);
    if (!keep) throw new InvalidBackupError('請先選擇要搬移的門市');
    for (const s of stores) if (s.id !== keep.id) repo.deleteStore(s.id);
    repo.updateStore(keep.id, name, keep.settings);
    raw.exec('VACUUM');
    return raw.export();
  } finally {
    raw.close();
  }
}
