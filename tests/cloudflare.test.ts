import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { bindArgs, compileNamed, wrapDoSql } from '../src/cloudflare/doSql';
import type { SqlValueIn } from '../src/cloudflare/types';
import { createRepo, initDatabase } from '../src/server/db';
import { seedIfEmpty } from '../src/server/seed';
import { buildAutoPreview } from '../src/shared/autoPreview';
import { addDays, startOfWeek, todayLocal } from '../src/shared/dates';

/** 模擬 Durable Object 的 SQLite：只接受 ? 參數、不能下 BEGIN／COMMIT，交易用 transactionSync */
function fakeStorage() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  const sql = {
    exec(q: string, ...args: SqlValueIn[]) {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(q)) throw new Error('交易指令不能直接執行');
      if (/\$[A-Za-z_]/.test(q)) throw new Error('不支援具名參數');
      const rows = raw.prepare(q).all(...(args as (string | number | null)[])) as Record<string, string | number | null>[];
      return { toArray: () => rows };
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

describe('Cloudflare 免費版：Durable Object 的 SQLite', () => {
  it('$name 參數換成 ? 並依序帶入', () => {
    const c = compileNamed('UPDATE t SET a = $a, b = $b WHERE id = $id AND a = $a');
    expect(c.query).toBe('UPDATE t SET a = ?, b = ? WHERE id = ? AND a = ?');
    expect(bindArgs(c, [{ a: 1, b: true, id: 3n }])).toEqual([1, 1, 3, 1]);
    expect(bindArgs(compileNamed('SELECT ?'), [undefined])).toEqual([null]);
  });

  it('建立資料表、示範資料、讀寫班表', () => {
    const repo = createRepo(initDatabase(wrapDoSql(fakeStorage())));
    seedIfEmpty(repo, true);
    const store = repo.listStores()[0];
    expect(store.name).toBe('星雲站（示範門市）');
    const employees = repo.listEmployees(store.id, true);
    expect(employees.length).toBeGreaterThan(5);
    const e = repo.saveEntry({ storeId: store.id, date: '2030-01-07', employeeId: employees[0].id, guestName: null, type: 'shift', start: 9, end: 17, breakHours: null, tag: '交班', location: '', training: false, note: '' });
    expect(repo.getEntry(e.id)?.tag).toBe('交班');
    const moved = repo.saveEntry({ ...e, start: 10 });
    expect(moved.id).toBe(e.id);
    expect(moved.start).toBe(10);
  });

  it('交易中出錯時全部還原；刪除門市連帶刪除員工與班表', () => {
    const repo = createRepo(initDatabase(wrapDoSql(fakeStorage())));
    seedIfEmpty(repo, true);
    const demo = repo.listStores()[0];
    const store = repo.createStore('雲端', demo.settings);
    expect(() =>
      repo.tx(() => {
        repo.createStore('不會留下', store.settings);
        throw new Error('失敗');
      }),
    ).toThrow('失敗');
    expect(repo.listStores().map((s) => s.name)).toEqual(['星雲站（示範門市）', '雲端']);
    const { id: _id, ...template } = repo.listEmployees(demo.id, true)[0];
    void _id;
    const emp = repo.saveEmployee({ ...template, storeId: store.id, nameZh: '甲' });
    repo.saveEntry({ storeId: store.id, date: '2030-01-07', employeeId: emp.id, guestName: null, type: 'shift', start: 9, end: 17, breakHours: null, tag: '', location: '', training: false, note: '' });
    repo.deleteStore(store.id);
    expect(repo.listEmployees(store.id, true)).toEqual([]);
    expect(repo.listEntries(store.id, '2030-01-01', '2030-01-31')).toEqual([]);
  });

  it('瀏覽器算的預覽和伺服器一樣（同一個 seed）', () => {
    const repo = createRepo(initDatabase(wrapDoSql(fakeStorage())));
    seedIfEmpty(repo, true);
    const s = repo.listStores()[0];
    const weekStart = addDays(startOfWeek(todayLocal()), 14);
    const inputs = {
      weekStart,
      settings: s.settings,
      employees: repo.listEmployees(s.id, true),
      entries: repo.listEntries(s.id, addDays(weekStart, -7), addDays(weekStart, 12)),
      availability: repo.listAvailability(s.id, weekStart, addDays(weekStart, 6)),
      specialDays: repo.listSpecialDays(s.id, weekStart, addDays(weekStart, 6)),
      revenue: null,
    };
    const opts = { storeId: s.id, mode: 'keep' as const, seed: 5, blank: false, fixed: [], timeLimitMs: 300 };
    const a = buildAutoPreview(inputs, opts);
    const b = buildAutoPreview(JSON.parse(JSON.stringify(inputs)), opts);
    expect(a.revision).toBe(b.revision);
    expect(a.shifts.length).toBeGreaterThan(0);
  });
});
