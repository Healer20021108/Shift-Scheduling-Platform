import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app';

let server: Server;
let base = '';

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  const { app } = createApp({ dbPath: ':memory:', adminPassword: 'secret', seedDemo: false });
  server = app.listen(0);
  await new Promise((ok) => server.once('listening', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

describe('API', () => {
  let token = '';

  it('健康檢查', async () => {
    expect(await call('GET', '/health')).toEqual({ status: 200, data: { ok: true } });
  });

  it('未登入可以看、不能改', async () => {
    expect((await call('GET', '/stores')).status).toBe(200);
    expect((await call('POST', '/stores/1/employees', { nameZh: '甲' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { password: 'nope' })).status).toBe(401);
    const login = await call('POST', '/auth/login', { password: 'secret' });
    expect(login.status).toBe(200);
    token = login.data.token;
    expect((await call('GET', '/auth/status', undefined, token)).data).toEqual({ authRequired: true, canEdit: true });
  });

  it('排班、同一天覆寫、檢查時間、複製週', async () => {
    const emp = (await call('POST', '/stores/1/employees', { nameZh: '甲', nameEn: 'A', employmentType: 'FT' }, token)).data;
    expect(emp.employmentType).toBe('FT');

    const bad = await call('PUT', '/stores/1/entries', { date: '2026-12-14', employeeId: emp.id, type: 'shift', start: 18, end: 9 }, token);
    expect(bad.status).toBe(400);

    const first = await call('PUT', '/stores/1/entries', { date: '2026-12-14', employeeId: emp.id, type: 'shift', start: 9, end: 17.5, tag: '交班' }, token);
    expect(first.status).toBe(200);
    const again = await call('PUT', '/stores/1/entries', { date: '2026-12-14', employeeId: emp.id, type: 'off_request', start: 9, end: 17.5 }, token);
    expect(again.data.id).toBe(first.data.id);
    expect(again.data.start).toBeNull();
    expect(again.data.tag).toBe('');

    await call('PUT', '/stores/1/entries', { date: '2026-12-15', employeeId: null, guestName: 'Andy', type: 'shift', start: 12.5, end: 20.5 }, token);
    const copy = await call('POST', '/stores/1/copy-week', { fromWeekStart: '2026-12-14', toWeekStart: '2026-12-21' }, token);
    expect(copy.data).toEqual({ copied: 2, skipped: 0 });
    const again2 = await call('POST', '/stores/1/copy-week', { fromWeekStart: '2026-12-14', toWeekStart: '2026-12-21' }, token);
    expect(again2.data.skipped).toBe(1);

    const sched = await call('GET', '/stores/1/schedule?from=2026-12-21&to=2026-12-27');
    expect(sched.data.entries.map((e: { date: string }) => e.date).sort()).toEqual(['2026-12-21', '2026-12-22', '2026-12-22']);
  });

  it('週、月設定與每日事項', async () => {
    await call('PUT', '/stores/1/weeks/2026-12-14', { revenueForecast: 185000, dutyManager: 'Akemi' }, token);
    expect((await call('GET', '/stores/1/weeks/2026-12-14')).data.revenueForecast).toBe(185000);
    await call('PUT', '/stores/1/months/2026-12', { ftHours: 176, ftOffDays: 9 }, token);
    expect((await call('GET', '/stores/1/months/2026-12')).data.ftOffDays).toBe(9);
    await call('PUT', '/stores/1/day-notes/2026-12-14', { tasks: '訂甜甜圈', earlyDuty: 'Mibo' }, token);
    const sched = await call('GET', '/stores/1/schedule?from=2026-12-14&to=2026-12-14');
    expect(sched.data.dayNotes[0]).toMatchObject({ tasks: '訂甜甜圈', earlyDuty: 'Mibo' });
  });

  it('門市設定會檢查營業時間', async () => {
    const store = (await call('GET', '/stores')).data[0];
    const hours = store.settings.businessHours.map(() => ({ open: 22, close: 10, closed: false }));
    const res = await call('PUT', '/stores/1', { name: store.name, settings: { ...store.settings, businessHours: hours } }, token);
    expect(res.status).toBe(400);
  });

  it('一起上班／一起休假的設定會儲存，且不能和「不能排在一起」衝突', async () => {
    const store = (await call('GET', '/stores')).data[0];
    const auto = { ...store.settings.auto, together: [{ a: 1, b: 2 }, { a: 2, b: 1 }], offTogether: [{ a: 3, b: 4 }] };
    const ok = await call('PUT', '/stores/1', { name: store.name, settings: { ...store.settings, auto } }, token);
    expect(ok.status).toBe(200);
    expect(ok.data.settings.auto.together).toEqual([{ a: 1, b: 2 }]);
    expect(ok.data.settings.auto.offTogether).toEqual([{ a: 3, b: 4 }]);

    const bad = await call('PUT', '/stores/1', { name: store.name, settings: { ...store.settings, auto: { ...auto, conflicts: [{ a: 2, b: 1 }] } } }, token);
    expect(bad.status).toBe(400);
    expect(bad.data.error).toContain('要一起上班');
  });

  it('可上班時間：設定、改回全天可以', async () => {
    const emp = (await call('POST', '/stores/1/employees', { nameZh: '乙' }, token)).data;
    const bad = await call('PUT', '/stores/1/availability', { employeeId: emp.id, date: '2026-12-28', kind: 'window', from: 18, to: 10 }, token);
    expect(bad.status).toBe(400);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, dates: ['2026-12-28', '2026-12-29'], kind: 'none' }, token);
    let list = (await call('GET', '/stores/1/availability?from=2026-12-28&to=2027-01-03')).data;
    expect(list.filter((a: { employeeId: number }) => a.employeeId === emp.id)).toHaveLength(2);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, date: '2026-12-28', kind: 'default' }, token);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, dates: ['2026-12-30'], kind: 'window', from: 14, to: null }, token);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, dates: ['2026-12-29'], kind: 'any' }, token);
    list = (await call('GET', '/stores/1/availability?from=2026-12-28&to=2027-01-03')).data;
    expect(list.filter((a: { employeeId: number }) => a.employeeId === emp.id)).toEqual([
      { storeId: 1, employeeId: emp.id, date: '2026-12-30', kind: 'window', from: 14, to: null },
    ]);
  });

  it('特殊日：新增多天、查詢、刪除，班表資料也會帶出來', async () => {
    const days = ['2027-02-06', '2027-02-07', '2027-02-08'];
    expect((await call('PUT', '/stores/1/special-days', { dates: days, name: '春節', from: 12, to: 20, minStaff: 4 })).status).toBe(401);
    const bad = await call('PUT', '/stores/1/special-days', { dates: days, name: '', minStaff: 4 }, token);
    expect(bad.status).toBe(400);
    expect((await call('PUT', '/stores/1/special-days', { dates: days, name: '春節', from: 20, to: 12 }, token)).status).toBe(400);
    const saved = await call('PUT', '/stores/1/special-days', { dates: days, name: '春節', from: 12, to: 20, minStaff: 4, note: '初一到初三' }, token);
    expect(saved.data).toHaveLength(3);
    await call('PUT', '/stores/1/special-days', { date: '2027-02-05', name: '除夕' }, token);
    const upcoming = (await call('GET', '/stores/1/special-days?from=2027-02-01')).data;
    expect(upcoming.map((d: { date: string; name: string }) => `${d.date} ${d.name}`)).toEqual([
      '2027-02-05 除夕',
      '2027-02-06 春節',
      '2027-02-07 春節',
      '2027-02-08 春節',
    ]);
    expect(upcoming[0]).toMatchObject({ from: null, to: null, minStaff: null });
    expect(upcoming[1]).toMatchObject({ from: 12, to: 20, minStaff: 4, note: '初一到初三' });
    const sched = (await call('GET', '/stores/1/schedule?from=2027-02-01&to=2027-02-07')).data;
    expect(sched.specialDays).toHaveLength(3);
    expect((await call('DELETE', '/stores/1/special-days', { dates: ['2027-02-07', '2027-02-08'] }, token)).status).toBe(204);
    expect((await call('GET', '/stores/1/special-days?from=2027-02-01')).data).toHaveLength(2);
  });

  it('自動排班：產生建議、套用', async () => {
    for (const n of ['丙', '丁', '戊', '己', '庚']) await call('POST', '/stores/1/employees', { nameZh: n }, token);
    const gen = await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-04', mode: 'keep', seed: 3 }, token);
    expect(gen.status).toBe(200);
    expect(gen.data.shifts.length).toBeGreaterThan(10);
    expect(gen.data.seed).toBe(3);
    const applied = await call('POST', '/stores/1/auto-schedule/apply', { weekStart: '2027-01-04', shifts: gen.data.shifts, replacedIds: [] }, token);
    expect(applied.data.created).toBe(gen.data.shifts.length);
    const again = await call('POST', '/stores/1/auto-schedule/apply', { weekStart: '2027-01-04', shifts: gen.data.shifts, replacedIds: [] }, token);
    expect(again.data).toEqual({ created: 0, skipped: gen.data.shifts.length, removed: 0 });

    // 重排：舊的一般班會被取代
    const re = await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-04', mode: 'replace', seed: 4 }, token);
    expect(re.data.replacedIds.length).toBe(gen.data.shifts.length);
    const applied2 = await call('POST', '/stores/1/auto-schedule/apply', { weekStart: '2027-01-04', shifts: re.data.shifts, replacedIds: re.data.replacedIds }, token);
    expect(applied2.data).toMatchObject({ created: re.data.shifts.length, removed: gen.data.shifts.length });
    expect((await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-05' }, token)).status).toBe(400);
  });
});
