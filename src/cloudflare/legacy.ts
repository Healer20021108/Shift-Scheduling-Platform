/**
 * 舊版雲端資料（改版前所有裝置共用的那一份）。
 * 改版後班表存在各裝置的瀏覽器裡；這裡只提供一次性的搬移：輸入原本的管理者密碼，把整份資料下載到這台裝置。
 */
import type { SqlDatabase } from '../server/db';
import { toHex } from '../shared/syncKey';

export type LegacyTables = Record<string, Record<string, unknown>[]>;

const LOGIN_TABLE = 'legacy_login';
const FREE_TRIES = 5;

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

export function createLegacyExport(db: SqlDatabase, adminPassword: string | undefined, now: () => number = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${LOGIN_TABLE} (id INTEGER PRIMARY KEY CHECK (id = 1), fails INTEGER NOT NULL, locked_until INTEGER NOT NULL)`);

  const tableNames = () =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
      .map((r) => String(r.name))
      .filter((n) => !n.startsWith('sqlite_') && !n.startsWith('_cf_') && n !== LOGIN_TABLE);

  const count = (table: string) => {
    if (!tableNames().includes(table)) return 0;
    return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  };

  /** 舊版有沒有資料可以搬（有設定管理者密碼，而且有員工或班表） */
  function available(): boolean {
    return Boolean(adminPassword) && count('employees') + count('entries') > 0;
  }

  async function exportTables(password: unknown): Promise<{ status: number; json: unknown }> {
    if (!available()) return { status: 404, json: { error: '沒有舊版的雲端資料' } };
    const row = db.prepare(`SELECT fails, locked_until FROM ${LOGIN_TABLE} WHERE id = 1`).get() as { fails: number; locked_until: number } | undefined;
    const fails = Number(row?.fails ?? 0);
    const lockedUntil = Number(row?.locked_until ?? 0);
    const wait = (until: number) => ({ status: 429, json: { error: `密碼輸入錯誤太多次，請 ${Math.max(1, Math.ceil((until - now()) / 60_000))} 分鐘後再試` } });
    if (lockedUntil > now()) return wait(lockedUntil);
    const good = typeof password === 'string' && (await sha256Hex(password)) === (await sha256Hex(adminPassword as string));
    if (!good) {
      const n = fails + 1;
      const until = n >= FREE_TRIES ? now() + Math.min(60, 2 ** (n - FREE_TRIES)) * 60_000 : 0;
      db.prepare(`INSERT OR REPLACE INTO ${LOGIN_TABLE} (id, fails, locked_until) VALUES (1, ?, ?)`).run(n, until);
      return until ? wait(until) : { status: 401, json: { error: '管理者密碼不正確' } };
    }
    if (fails) db.prepare(`DELETE FROM ${LOGIN_TABLE}`).run();
    const tables: LegacyTables = {};
    for (const name of tableNames()) tables[name] = db.prepare(`SELECT * FROM ${name}`).all() as Record<string, unknown>[];
    return { status: 200, json: { tables } };
  }

  return { available, exportTables };
}
