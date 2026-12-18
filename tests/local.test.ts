import initSqlJs, { type SqlJsStatic } from 'sql.js';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, startOfWeek, todayLocal } from '../src/shared/dates';
import type { Employee, Entry, Store } from '../src/shared/types';

// 試用版在瀏覽器裡用極簡 Router 取代 express，這裡也一樣
vi.mock('express', () => import('../src/client/local/express-shim'));
// 固定示範週，避免測試日期接近聖誕節或春節時，臨時加派人力改變預期。
vi.mock('../src/shared/dates', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/shared/dates')>(),
  todayLocal: () => '2026-12-10',
}));
const { createLocalBackend } = await import('../src/client/local/backend');

let SQL: SqlJsStatic;
beforeAll(async () => {
  SQL = await initSqlJs();
});

describe('試用版（瀏覽器資料庫）', () => {
  it('第一次開啟有示範資料，API 和伺服器版相同', async () => {
    const b = createLocalBackend(SQL, null);
    const stores = (await b.handle('GET', '/stores')).data as Store[];
    expect(stores[0].name).toBe('星雲站（示範門市）');
    expect(stores[0].settings.auto.openSkill).toBe('訂貨');
    const emps = (await b.handle('GET', '/stores/1/employees')).data as Employee[];
    expect(emps.map((e) => e.nameEn).slice(0, 3)).toEqual(['Orbit', 'Nova', 'Comet']);
    expect((await b.handle('GET', '/auth/status')).data).toEqual({ authRequired: false, canEdit: true, compute: 'server' });
    expect((await b.handle('GET', '/nope')).status).toBe(404);
    // 驗證錯誤一樣回 400 和中文訊息
    const bad = await b.handle('PUT', '/stores/1/entries', { employeeId: emps[0].id, date: 'x', type: 'shift' });
    expect(bad.status).toBe(400);
    expect(typeof (bad.data as { error: string }).error).toBe('string');
  });

  it('自動排班、套用、匯出後再匯入，資料都在', async () => {
    const b = createLocalBackend(SQL, null);
    const weekStart = addDays(startOfWeek(todayLocal()), 7);
    const preview = (await b.handle('POST', '/stores/1/auto-schedule', { weekStart, mode: 'keep', seed: 3 })).data as {
      shifts: unknown[];
      replacedIds: number[];
      revision: string;
      issues: unknown[];
    };
    expect(preview.shifts.length).toBeGreaterThan(20);
    expect(preview.revision).toBeTruthy();
    expect(preview.issues).toEqual([]);
    const applied = await b.handle('POST', '/stores/1/auto-schedule/apply', { weekStart, shifts: preview.shifts, replacedIds: preview.replacedIds, revision: preview.revision });
    expect(applied.status).toBe(200);

    const schedule = async (backend: typeof b) =>
      ((await backend.handle('GET', `/stores/1/schedule?from=${weekStart}&to=${addDays(weekStart, 6)}`)).data as { entries: Entry[] }).entries;
    const before = await schedule(b);
    expect(before.length).toBe(preview.shifts.length);

    const bytes = b.exportBytes();
    // 匯出後還能繼續使用（sql.js 匯出時會重開資料庫）
    const name = await b.handle('PUT', '/stores/1', { name: '我的門市', settings: ((await b.handle('GET', '/stores')).data as Store[])[0].settings });
    expect(name.status).toBe(200);

    const restored = createLocalBackend(SQL, bytes);
    expect((await schedule(restored)).length).toBe(before.length);
    expect(((await restored.handle('GET', '/stores')).data as Store[])[0].name).toBe('星雲站（示範門市）');
  });

  it('匯出後外鍵仍然有效：刪除員工會一起刪掉他的班', async () => {
    const b = createLocalBackend(SQL, null);
    b.exportBytes();
    const thisWeek = startOfWeek(todayLocal());
    const emp = ((await b.handle('GET', '/stores/1/employees')).data as Employee[])[0];
    const count = async () =>
      ((await b.handle('GET', `/stores/1/schedule?from=${thisWeek}&to=${addDays(thisWeek, 6)}`)).data as { entries: Entry[] }).entries.filter(
        (e) => e.employeeId === emp.id,
      ).length;
    expect(await count()).toBeGreaterThan(0);
    expect((await b.handle('DELETE', `/employees/${emp.id}`)).status).toBeLessThan(300);
    expect(await count()).toBe(0);
  });

  it('不是排班系統的檔案不能還原', () => {
    const b = createLocalBackend(SQL, null);
    expect(() => b.replace(new Uint8Array([1, 2, 3, 4]))).toThrow('這不是排班系統的備份檔');
    const other = new SQL.Database();
    other.exec('CREATE TABLE notes (id INTEGER)');
    expect(() => b.replace(other.export())).toThrow('這不是排班系統的備份檔');
  });
});
