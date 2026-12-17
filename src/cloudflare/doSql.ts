import type { SqlDatabase, SqlStatement } from '../server/db';
import type { SqlStorage, SqlValueIn } from './types';

const norm = (v: unknown): SqlValueIn => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  // Durable Objects 的 BLOB 參數要用 ArrayBuffer
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
  return v as SqlValueIn;
};

interface Compiled {
  query: string;
  /** $name 參數依出現順序的名稱；沒有具名參數時為 null */
  names: string[] | null;
}

/** Durable Objects 只接受 ? 參數：把 $name 換成 ?，記下順序 */
export function compileNamed(sql: string): Compiled {
  const names: string[] = [];
  const query = sql.replace(/\$([A-Za-z_]\w*)/g, (_, name: string) => {
    names.push(name);
    return '?';
  });
  return { query, names: names.length ? names : null };
}

export function bindArgs(c: Compiled, params: unknown[]): SqlValueIn[] {
  if (!c.names) return params.map(norm);
  const obj = (params[0] ?? {}) as Record<string, unknown>;
  return c.names.map((n) => norm(n in obj ? obj[n] : obj[`$${n}`]));
}

/** 交易由 transactionSync 處理；foreign_keys 在 Durable Objects 預設已開啟 */
const SKIP = /^\s*(BEGIN|COMMIT|ROLLBACK|PRAGMA\s+foreign_keys\s*=)/i;

/** 把 Durable Object 的 SQLite 包成和 node:sqlite 一樣的用法（只包 db.ts 用到的部分） */
export function wrapDoSql(storage: { sql: SqlStorage; transactionSync<T>(fn: () => T): T }): SqlDatabase {
  const { sql } = storage;
  const cache = new Map<string, Compiled>();
  const compiled = (q: string) => {
    let c = cache.get(q);
    if (!c) cache.set(q, (c = compileNamed(q)));
    return c;
  };
  const rows = (q: string, params: unknown[]) => {
    const c = compiled(q);
    return sql.exec(c.query, ...bindArgs(c, params)).toArray();
  };
  const prepare = (q: string) =>
    ({
      all: (...p: unknown[]) => rows(q, p),
      get: (...p: unknown[]) => rows(q, p)[0],
      run: (...p: unknown[]) => {
        rows(q, p);
        const r = sql.exec('SELECT last_insert_rowid() AS id').toArray()[0];
        return { lastInsertRowid: Number(r?.id ?? 0) };
      },
    }) as SqlStatement;
  return {
    exec: (q) => {
      const statements = q
        .split(';')
        .map((x) => x.trim())
        .filter((x) => x && !SKIP.test(x));
      for (const st of statements) sql.exec(st);
    },
    prepare,
    transaction: (fn) => storage.transactionSync(fn),
  };
}
