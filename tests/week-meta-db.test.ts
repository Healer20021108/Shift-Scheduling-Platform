import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createRepo, initDatabase } from '../src/server/db';

describe('舊版資料庫升級', () => {
  it('週設定補上人力成本目標欄位，原本的資料保留', () => {
    const db = new DatabaseSync(':memory:');
    // 加入人力成本目標以前的資料表
    db.exec(`CREATE TABLE week_meta (
      store_id INTEGER NOT NULL,
      week_start TEXT NOT NULL,
      revenue_forecast REAL,
      duty_manager TEXT NOT NULL DEFAULT '',
      remarks TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (store_id, week_start)
    )`);
    db.exec(`INSERT INTO week_meta VALUES (1, '2026-12-14', 185000, 'Emily', '備註')`);
    const repo = createRepo(initDatabase(db));
    expect(repo.getWeekMeta(1, '2026-12-14')).toEqual({
      storeId: 1,
      weekStart: '2026-12-14',
      revenueForecast: 185000,
      laborCostTarget: null,
      dutyManager: 'Emily',
      remarks: '備註',
    });
    repo.saveWeekMeta({ ...repo.getWeekMeta(1, '2026-12-14'), laborCostTarget: 46986 });
    expect(repo.getWeekMeta(1, '2026-12-14')).toMatchObject({ revenueForecast: 185000, laborCostTarget: 46986 });
    // 再開一次不會重複加欄位
    expect(() => initDatabase(db)).not.toThrow();
  });
});
