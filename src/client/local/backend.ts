/**
 * 瀏覽器試用版的「伺服器」：和正式版用同一份 API（server/routes.ts）、
 * 同一份資料庫程式（server/db.ts），只是 SQLite 換成 sql.js、資料存在瀏覽器裡。
 */
import type { Database, SqlJsStatic } from 'sql.js';
import { createRepo, initDatabase } from '../../server/db';
import { createRoutes, HttpError } from '../../server/routes';
import { seedIfEmpty } from '../../server/seed';
import { ShimResponse, type ShimRouter } from './express-shim';
import { wrapSqlJs } from './sqljs';

type Auth = Parameters<typeof createRoutes>[1];

/** 試用版只有自己一個人用，不需要登入 */
const openAuth = {
  enabled: false,
  issueToken: () => '',
  checkPassword: () => false,
  canEdit: () => true,
  requireEditor: (_req: unknown, _res: unknown, next: () => void) => next(),
} as unknown as Auth;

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
    router = createRoutes(repo, openAuth) as unknown as ShimRouter;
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
  };
}
