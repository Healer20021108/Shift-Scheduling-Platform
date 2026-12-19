import { expect, it } from 'vitest';
import { createRepo } from '../src/server/db';
import { seedIfEmpty } from '../src/server/seed';
import { openDatabase } from '../src/server/sqlite';

it('已有門市就不寫入示範資料，即使門市仍沿用舊示範名稱', () => {
  const db = openDatabase(':memory:');
  try {
    const repo = createRepo(db);
    seedIfEmpty(repo, false);
    const [store] = repo.listStores();
    repo.updateStore(store.id, '示範門市', store.settings);
    const changes = db.prepare('SELECT total_changes() AS count');
    const before = changes.get();
    seedIfEmpty(repo, true);
    expect(changes.get()).toEqual(before);

    repo.saveEntry({
      storeId: store.id, date: '2030-01-07', employeeId: null, guestName: '測試夥伴',
      type: 'shift', start: 9, end: 15, breakHours: null, tag: '', location: '', training: false, note: '',
    });
    const afterEdit = changes.get();
    seedIfEmpty(repo, true);
    expect(changes.get()).toEqual(afterEdit);
  } finally {
    db.close();
  }
});
