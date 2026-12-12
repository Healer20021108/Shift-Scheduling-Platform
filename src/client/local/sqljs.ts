import type { BindParams, Database, SqlValue as SqlJsValue } from 'sql.js';
import type { SqlDatabase, SqlStatement } from '../../server/db';

const norm = (v: unknown): SqlJsValue => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v as SqlJsValue;
};

/** node:sqlite 接受 { name: 值 } 對應 $name；sql.js 要寫成 { $name: 值 } */
function bindParams(params: unknown[]): BindParams {
  const first = params[0];
  if (params.length === 1 && first !== null && typeof first === 'object' && !(first instanceof Uint8Array)) {
    const out: Record<string, SqlJsValue> = {};
    for (const [k, v] of Object.entries(first)) out[/^[$:@]/.test(k) ? k : `$${k}`] = norm(v);
    return out;
  }
  return params.map(norm);
}

/** 把 sql.js 的資料庫包成和 node:sqlite 一樣的用法（只包 db.ts 用到的部分） */
export function wrapSqlJs(db: Database): SqlDatabase {
  const rows = (sql: string, params: unknown[], limit = Infinity) => {
    const st = db.prepare(sql);
    try {
      st.bind(bindParams(params));
      const out: Record<string, SqlJsValue>[] = [];
      while (out.length < limit && st.step()) out.push(st.getAsObject());
      return out;
    } finally {
      st.free();
    }
  };
  const prepare = (sql: string) =>
    ({
      all: (...p: unknown[]) => rows(sql, p),
      get: (...p: unknown[]) => rows(sql, p, 1)[0],
      run: (...p: unknown[]) => {
        db.run(sql, bindParams(p));
        const r = db.exec('SELECT last_insert_rowid()');
        return { lastInsertRowid: Number(r[0]?.values[0]?.[0] ?? 0) };
      },
    }) as SqlStatement;
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    prepare,
  };
}
