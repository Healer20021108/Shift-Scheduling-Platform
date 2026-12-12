import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { wrapSqlJs } from '../src/client/local/sqljs';
import { createRepo, initDatabase, type SqlDatabase } from '../src/server/db';
import { seedIfEmpty } from '../src/server/seed';
import { openDatabase } from '../src/server/sqlite';

function setup(db: SqlDatabase) {
  const repo = createRepo(db);
  seedIfEmpty(repo, true);
  const [store] = repo.listStores();
  const employees = repo.listEmployees(store.id, true);
  const [a, b, c] = employees;
  const last = employees[employees.length - 1];
  const pairs = {
    conflicts: [{ a: last.id, b: a.id }],
    together: [{ a: b.id, b: last.id }, { a: a.id, b: b.id }],
    offTogether: [{ a: c.id, b: last.id }],
  };
  const settings = { ...store.settings, auto: { ...store.settings.auto, ...pairs } };
  repo.updateStore(store.id, store.name, settings);
  return { repo, store, settings, pairs, a, b, last };
}

describe('員工搭配的門市與人員範圍', () => {
  it('新增分店沿用營業規則，但不複製原店員工搭配，儲存設定也不接受外店配對', () => {
    const db = openDatabase(':memory:');
    const { repo, store, settings, pairs } = setup(db);
    const branch = repo.createStore('新門市', settings);
    expect(branch.settings).toEqual(store.settings);
    expect(repo.updateStore(branch.id, branch.name, settings)?.settings).toEqual(store.settings);
    expect(repo.getStore(store.id)?.settings.auto).toMatchObject(pairs);
    db.close();
  });

  it('停用保留搭配，刪除只移除該員工相關的搭配，新員工不繼承舊規則', () => {
    const db = openDatabase(':memory:');
    const { repo, store, settings, pairs, a, b, last } = setup(db);
    repo.saveEmployee({ ...b, active: false });
    expect(repo.updateStore(store.id, store.name, settings)?.settings.auto).toMatchObject(pairs);
    repo.deleteEmployee(last.id);
    repo.saveEmployee({ ...last, id: undefined, nameEn: 'New' });
    repo.saveEmployee({ ...b, active: true });
    expect(repo.getStore(store.id)?.settings.auto).toMatchObject({
      conflicts: [], together: [{ a: a.id, b: b.id }], offTogether: [],
    });
    db.close();
  });

  it('還原舊版備份時先清除失效搭配，保留仍有效的搭配與示範規則', async () => {
    const SQL = await initSqlJs();
    const original = new SQL.Database();
    const { store, a, b, last } = setup(initDatabase(wrapSqlJs(original)));
    // 模擬舊版直接刪除員工，未處理門市設定中的搭配。
    original.run('DELETE FROM employees WHERE id = ?', [last.id]);
    const restored = new SQL.Database(original.export());
    original.close();
    const repo = createRepo(initDatabase(wrapSqlJs(restored)));
    repo.saveEmployee({ ...last, id: undefined, nameEn: 'New' });
    expect(repo.getStore(store.id)?.settings).toEqual({
      ...store.settings, auto: { ...store.settings.auto, together: [{ a: a.id, b: b.id }] },
    });
    restored.close();
  });
});
