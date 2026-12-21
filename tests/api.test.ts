import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scheduleRevision } from '../src/shared/autoPreview';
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

  it('未登入不能查看或修改門市，原有門市使用舊密碼', async () => {
    expect((await call('GET', '/stores')).status).toBe(401);
    expect((await call('POST', '/stores/1/employees', { nameZh: '甲' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { name: '我的門市', password: 'nope' })).status).toBe(401);
    const login = await call('POST', '/auth/login', { name: '我的門市', password: 'secret' });
    expect(login.status).toBe(200);
    token = login.data.token;
    expect((await call('GET', '/auth/status', undefined, token)).data).toEqual({ authRequired: true, canEdit: true, compute: 'server' });
  });

  async function createShop(name: string) {
    const res = await call('POST', '/auth/login', { name, password: 'store-secret', adminPassword: 'secret', create: true });
    expect(res.status).toBe(200);
    const list = await call('GET', '/stores', undefined, res.data.token);
    expect(list.data).toHaveLength(1);
    expect(list.data[0].name).toBe(name);
    return { store: list.data[0], token: res.data.token as string };
  }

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

    await call('PUT', '/stores/1/entries', { date: '2026-12-15', employeeId: null, guestName: 'Meteor', type: 'shift', start: 12.5, end: 20.5 }, token);
    const copy = await call('POST', '/stores/1/copy-week', { fromWeekStart: '2026-12-14', toWeekStart: '2026-12-21' }, token);
    expect(copy.data).toEqual({ copied: 2, skipped: 0 });
    const again2 = await call('POST', '/stores/1/copy-week', { fromWeekStart: '2026-12-14', toWeekStart: '2026-12-21' }, token);
    expect(again2.data.skipped).toBe(1);

    const sched = await call('GET', '/stores/1/schedule?from=2026-12-21&to=2026-12-27', undefined, token);
    expect(sched.data.entries.map((e: { date: string }) => e.date).sort()).toEqual(['2026-12-21', '2026-12-22', '2026-12-22']);
  });

  it('週、月設定與每日事項', async () => {
    await call('PUT', '/stores/1/weeks/2026-12-14', { revenueForecast: 200000, dutyManager: 'Orbit' }, token);
    expect((await call('GET', '/stores/1/weeks/2026-12-14', undefined, token)).data).toMatchObject({ revenueForecast: 200000, laborCostTarget: null });
    // 人力成本目標可以手動填，排班時一併帶入
    await call('PUT', '/stores/1/weeks/2026-12-14', { revenueForecast: 200000, laborCostTarget: '45600', dutyManager: 'Orbit' }, token);
    expect((await call('GET', '/stores/1/weeks/2026-12-14', undefined, token)).data.laborCostTarget).toBe(45600);
    expect((await call('GET', '/stores/1/schedule-context/2026-12-14', undefined, token)).data).toMatchObject({ revenue: 200000, laborCost: 45600 });
    expect((await call('PUT', '/stores/1/weeks/2026-12-14', { laborCostTarget: -1 }, token)).status).toBe(400);
    expect((await call('PUT', '/stores/1/weeks/2026-12-14', { laborCostTarget: 'abc' }, token)).status).toBe(400);
    expect((await call('GET', '/stores/1/weeks/2026-12-14', undefined, token)).data.laborCostTarget).toBe(45600);
    await call('PUT', '/stores/1/months/2026-12', { ftHours: 176, ftOffDays: 9 }, token);
    expect((await call('GET', '/stores/1/months/2026-12', undefined, token)).data.ftOffDays).toBe(9);
    await call('PUT', '/stores/1/day-notes/2026-12-14', { tasks: '補星圖卡', earlyDuty: 'Solar' }, token);
    const sched = await call('GET', '/stores/1/schedule?from=2026-12-14&to=2026-12-14', undefined, token);
    expect(sched.data.dayNotes[0]).toMatchObject({ tasks: '補星圖卡', earlyDuty: 'Solar' });
  });

  it('門市設定會檢查營業時間', async () => {
    const store = (await call('GET', '/stores', undefined, token)).data[0];
    const hours = store.settings.businessHours.map(() => ({ open: 22, close: 10, closed: false }));
    const res = await call('PUT', '/stores/1', { name: store.name, settings: { ...store.settings, businessHours: hours } }, token);
    expect(res.status).toBe(400);
  });

  it('一起上班／一起休假的設定會儲存，且不能和「不能排在一起」衝突', async () => {
    const store = (await call('GET', '/stores', undefined, token)).data[0];
    for (const nameZh of ['搭配甲', '搭配乙', '搭配丙']) await call('POST', '/stores/1/employees', { nameZh }, token);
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
    let list = (await call('GET', '/stores/1/availability?from=2026-12-28&to=2027-01-03', undefined, token)).data;
    expect(list.filter((a: { employeeId: number }) => a.employeeId === emp.id)).toHaveLength(2);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, date: '2026-12-28', kind: 'default' }, token);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, dates: ['2026-12-30'], kind: 'window', from: 14, to: null }, token);
    await call('PUT', '/stores/1/availability', { employeeId: emp.id, dates: ['2026-12-29'], kind: 'any' }, token);
    list = (await call('GET', '/stores/1/availability?from=2026-12-28&to=2027-01-03', undefined, token)).data;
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
    const upcoming = (await call('GET', '/stores/1/special-days?from=2027-02-01', undefined, token)).data;
    expect(upcoming.map((d: { date: string; name: string }) => `${d.date} ${d.name}`)).toEqual([
      '2027-02-05 除夕',
      '2027-02-06 春節',
      '2027-02-07 春節',
      '2027-02-08 春節',
    ]);
    expect(upcoming[0]).toMatchObject({ from: null, to: null, minStaff: null });
    expect(upcoming[1]).toMatchObject({ from: 12, to: 20, minStaff: 4, note: '初一到初三' });
    const sched = (await call('GET', '/stores/1/schedule?from=2027-02-01&to=2027-02-07', undefined, token)).data;
    expect(sched.specialDays).toHaveLength(3);
    expect((await call('DELETE', '/stores/1/special-days', { dates: ['2027-02-07', '2027-02-08'] }, token)).status).toBe(204);
    expect((await call('GET', '/stores/1/special-days?from=2027-02-01', undefined, token)).data).toHaveLength(2);
  });

  it('不把錯誤的工時、天數與準備時間寫入資料庫', async () => {
    const store = (await call('GET', '/stores', undefined, token)).data[0];
    const auto = { ...store.settings.auto, openPrep: 0.3 };
    expect((await call('PUT', '/stores/1', { settings: { ...store.settings, auto } }, token)).status).toBe(400);
    expect((await call('GET', '/stores', undefined, token)).data[0]).toEqual(store);
    const badLimits = { nameZh: '新同事', minWeeklyHours: 30, maxWeeklyHours: 28 };
    expect((await call('POST', '/stores/1/employees', badLimits, token)).status).toBe(400);
    expect((await call('POST', '/stores/1/employees', { nameZh: '新同事', maxDaysPerWeek: 3.5 }, token)).status).toBe(400);
    expect((await call('POST', '/stores/1/employees', { nameZh: '新同事', shiftPreference: 'lots' }, token)).status).toBe(400);
    expect((await call('PUT', '/stores/1/months/2027-02', { ftOffDays: 29 }, token)).status).toBe(400);
    expect((await call('PUT', '/stores/1/months/2028-02', { ftOffDays: 29 }, token)).status).toBe(200);
  });

  it('班多／班少：預設一般，可新增、修改，沒送出時保留原設定', async () => {
    const created = (await call('POST', '/stores/1/employees', { nameZh: '排班量' }, token)).data;
    expect(created.shiftPreference).toBe('normal');
    const more = (await call('PUT', '/employees/' + created.id, { ...created, shiftPreference: 'more' }, token)).data;
    expect(more.shiftPreference).toBe('more');
    const { shiftPreference: _omit, ...rest } = more;
    expect((await call('PUT', '/employees/' + created.id, { ...rest, code: 'X1' }, token)).data.shiftPreference).toBe('more');
    const bulk = await call('PUT', '/stores/1/employees', { employees: [{ ...more, shiftPreference: 'less' }] }, token);
    expect(bulk.data.find((e: { id: number }) => e.id === created.id).shiftPreference).toBe('less');
    expect((await call('DELETE', '/employees/' + created.id, undefined, token)).status).toBe(204);
  });

  it('預覽後若原班已修改，拒絕重排且保留原班和支援人員', async () => {
    const weekStart = '2028-05-01';
    const { store, token } = await createShop('測試分店');
    const url = '/stores/' + store.id;
    const employeeId = (await call('POST', url + '/employees', { nameZh: '測試人員' }, token)).data.id;
    const shift = { type: 'shift', date: weekStart, start: 9, end: 17.5 };
    const original = (await call('PUT', url + '/entries', { ...shift, employeeId }, token)).data;
    const guest = (await call('PUT', url + '/entries', { ...shift, guestName: '支援同事' }, token)).data;
    const preview = await call('POST', url + '/auto-schedule', { weekStart, mode: 'replace' }, token);
    expect(preview.data.replacedIds).toEqual([original.id]);
    const updated = await call('PUT', url + '/entries', { ...original, start: 10, note: '臨時調整' }, token);
    expect(updated.status).toBe(200);
    const stale = await call('POST', url + '/auto-schedule/apply', preview.data, token);
    expect(stale.status).toBe(409);
    const day = await call('GET', url + '/schedule?from=' + weekStart + '&to=' + weekStart, undefined, token);
    expect(day.data.entries).toEqual([updated.data, guest]);
  });

  it('自己排：空白班表、保留自己排的班再自動排、單日調整的資料', async () => {
    const weekStart = '2028-06-05';
    const { store: shop, token } = await createShop('自己排分店');
    const url = '/stores/' + shop.id;
    const ids: number[] = [];
    for (const n of ['甲', '乙', '丙', '丁']) ids.push((await call('POST', url + '/employees', { nameZh: n }, token)).data.id);
    const off = (await call('PUT', url + '/entries', { type: 'off_request', date: '2028-06-07', employeeId: ids[3] }, token)).data;

    const blank = await call('POST', url + '/auto-schedule', { weekStart, mode: 'keep', blank: true }, token);
    expect(blank.status).toBe(200);
    expect(blank.data.shifts).toEqual([]);
    expect(blank.data.issues.some((i: { level: string }) => i.level === 'error')).toBe(true);
    expect(blank.data.context.weekStart).toBe(weekStart);

    // 自己排的班：只檢查不排；自動排班時保留
    const mine = { employeeId: ids[0], date: weekStart, start: 10, end: 16 };
    const single = await call('POST', url + '/auto-schedule', {
      weekStart, fixed: [mine], onlyDay: 1, distribution: Array(7).fill('compact'), seed: 7,
    }, token);
    expect(single.data.shifts.length).toBeGreaterThan(1);
    expect(single.data.shifts.filter((x: { date: string }) => x.date !== '2028-06-06')).toEqual([mine]);
    expect((await call('POST', url + '/auto-schedule', { weekStart, onlyDay: 7 }, token)).status).toBe(400);
    expect((await call('POST', url + '/auto-schedule', { weekStart, distribution: ['invalid'] }, token)).status).toBe(400);
    const checked = await call('POST', url + '/auto-schedule', { weekStart, blank: true, fixed: [mine] }, token);
    expect(checked.data.shifts).toEqual([mine]);
    expect(checked.data.employees.find((e: { employeeId: number }) => e.employeeId === ids[0]).hours).toBeGreaterThan(0);
    const filled = await call('POST', url + '/auto-schedule', { weekStart, fixed: [mine], seed: 7 }, token);
    expect(filled.data.shifts[0]).toEqual(mine);
    expect(filled.data.shifts.filter((x: { employeeId: number; date: string }) => x.employeeId === ids[0] && x.date === weekStart)).toHaveLength(1);
    expect(filled.data.shifts.length).toBeGreaterThan(5);

    // 週班表上同一格已經有休假：以週班表為準
    const clash = await call('POST', url + '/auto-schedule', { weekStart, blank: true, fixed: [{ ...mine, employeeId: ids[3], date: off.date }] }, token);
    expect(clash.data.shifts).toEqual([]);

    const bad = (fixed: unknown) => call('POST', url + '/auto-schedule', { weekStart, blank: true, fixed }, token);
    expect((await bad([{ ...mine, date: '2028-06-12' }])).status).toBe(400);
    expect((await bad([{ ...mine, start: 10.1 }])).status).toBe(400);
    expect((await bad([mine, { ...mine, start: 17, end: 21 }])).status).toBe(400);
    expect((await bad('x')).status).toBe(400);

    const applied = await call('POST', url + '/auto-schedule/apply', filled.data, token);
    expect(applied.data.created).toBe(filled.data.shifts.length);

    const ctx = await call('GET', `${url}/schedule-context/${weekStart}`, undefined, token);
    expect(ctx.status).toBe(200);
    expect(ctx.data.weekStart).toBe(weekStart);
    expect(ctx.data.employees.map((e: { id: number }) => e.id)).toEqual(ids);
    expect(ctx.data.entries.filter((e: { type: string }) => e.type === 'shift')).toHaveLength(filled.data.shifts.length);
    expect((await call('GET', `${url}/schedule-context/2028-06-06`, undefined, token)).status).toBe(400);
  });

  it('自動排班：產生建議、套用', async () => {
    for (const n of ['丙', '丁', '戊', '己', '庚']) await call('POST', '/stores/1/employees', { nameZh: n }, token);
    const gen = await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-04', mode: 'keep', seed: 3 }, token);
    expect(gen.status).toBe(200);
    expect(gen.data.shifts.length).toBeGreaterThan(10);
    expect(gen.data.seed).toBe(3);
    expect(gen.data.metrics.scheduledHours).toBe(gen.data.dayHours.reduce((a: number, b: number) => a + b));
    expect(gen.data.metrics.estLaborCost).toBeGreaterThan(0);
    const applied = await call('POST', '/stores/1/auto-schedule/apply', { weekStart: '2027-01-04', shifts: gen.data.shifts, replacedIds: [], revision: gen.data.revision }, token);
    expect(applied.data.created).toBe(gen.data.shifts.length);
    const again = await call('POST', '/stores/1/auto-schedule/apply', { weekStart: '2027-01-04', shifts: gen.data.shifts, replacedIds: [] }, token);
    expect(again.data).toEqual({ created: 0, skipped: gen.data.shifts.length, removed: 0 });

    // 重排：舊的一般班會被取代
    const re = await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-04', mode: 'replace', seed: 4 }, token);
    expect(re.data.replacedIds.length).toBe(gen.data.shifts.length);
    const keep = await call('POST', '/stores/1/auto-schedule/apply', { ...re.data, mode: 'keep' }, token);
    expect(keep.status).toBe(400);
    const noRevision = await call('POST', '/stores/1/auto-schedule/apply', { ...re.data, revision: undefined }, token);
    expect(noRevision.status).toBe(409);
    const applied2 = await call('POST', '/stores/1/auto-schedule/apply', re.data, token);
    expect(applied2.data).toMatchObject({ created: re.data.shifts.length, removed: gen.data.shifts.length });
    const stale = await call('POST', '/stores/1/auto-schedule/apply', re.data, token);
    expect(stale.status).toBe(409);
    expect((await call('POST', '/stores/1/auto-schedule', { weekStart: '2027-01-05' }, token)).status).toBe(400);
  });
  it('大量編輯：一次儲存多位員工，任何一位有錯就全部不改', async () => {
    const { store: shop, token } = await createShop('大量編輯分店');
    const other = await createShop('別的分店');
    const url = `/stores/${shop.id}/employees`;
    const a = (await call('POST', url, { nameZh: '甲', maxDaysPerWeek: 5 }, token)).data;
    const b = (await call('POST', url, { nameEn: 'Bee', skills: ['值班'] }, token)).data;
    const outsider = (await call('POST', `/stores/${other.store.id}/employees`, { nameZh: '外店' }, other.token)).data;

    expect((await call('PUT', url, { employees: [{ id: a.id, nameZh: '甲' }] })).status).toBe(401);

    const bad = await call('PUT', url, { employees: [
      { ...a, maxDaysPerWeek: 4 },
      { ...b, minWeeklyHours: 30, maxWeeklyHours: 20 },
    ] }, token);
    expect(bad.status).toBe(400);
    expect(bad.data.error).toContain('Bee');
    expect((await call('GET', url + '?all=1', undefined, token)).data.find((e: { id: number }) => e.id === a.id).maxDaysPerWeek).toBe(5);

    expect((await call('PUT', url, { employees: [{ ...outsider }] }, token)).status).toBe(404);
    expect((await call('PUT', url, { employees: [] }, token)).status).toBe(400);
    expect((await call('PUT', url, { employees: [a, a] }, token)).status).toBe(400);

    const ok = await call('PUT', url, { employees: [
      { ...a, maxDaysPerWeek: 4, canClose: false },
      { ...b, employmentType: 'FT', skills: ['值班', '清帳'], hourlyWage: 210 },
    ] }, token);
    expect(ok.status).toBe(200);
    const byId = new Map(ok.data.map((e: { id: number }) => [e.id, e]));
    expect(byId.get(a.id)).toMatchObject({ maxDaysPerWeek: 4, canClose: false, sortOrder: a.sortOrder });
    expect(byId.get(b.id)).toMatchObject({ employmentType: 'FT', skills: ['值班', '清帳'], hourlyWage: 210 });
  });

  it('清空本週會檢查版本，只清指定門市與週別，休假需明確選擇', async () => {
    const { store: shop, token } = await createShop('清空測試店');
    const path = `/stores/${shop.id}`;
    const emp = (await call('POST', path + '/employees', { nameZh: '甲' }, token)).data;
    const weekStart = '2027-01-04';
    const read = async () => (await call('GET', path + '/schedule?from=2027-01-04&to=2027-01-10', undefined, token)).data.entries;
    const shift = { type: 'shift', start: 9, end: 17, employeeId: emp.id };
    const guest = { ...shift, employeeId: null, guestName: '支援', date: '2027-01-10' };
    const save = (entry: object) => call('PUT', path + '/entries', entry, token);
    await save({ ...shift, date: weekStart });
    await save({ ...shift, date: '2027-01-05', type: 'off_request' });
    await save(guest);
    await save({ ...shift, date: '2027-01-11' });
    const other = await createShop('保留測試店');
    await call('PUT', `/stores/${other.store.id}/entries`, guest, other.token);
    const url = path + '/clear-week';
    const body = { weekStart, revision: scheduleRevision(await read()) };
    expect((await call('POST', url, body)).status).toBe(401);
    expect((await call('POST', url, { ...body, weekStart: '2027-01-05' }, token)).status).toBe(400);
    await save({ ...shift, date: weekStart, start: 10 });
    expect((await call('POST', url, body, token)).status).toBe(409);
    expect(await read()).toHaveLength(3);
    body.revision = scheduleRevision(await read());
    expect((await call('POST', url, body, token)).data).toEqual({ cleared: 2 });
    const remaining = await read();
    expect(remaining.map((e: { type: string }) => e.type)).toEqual(['off_request']);
    await call('POST', url, { weekStart, revision: scheduleRevision(remaining), includeLeave: true }, token);
    expect(await read()).toEqual([]);
    expect((await call('GET', path + '/schedule?from=2027-01-11&to=2027-01-11', undefined, token)).data.entries).toHaveLength(1);
    expect((await call('GET', `/stores/${other.store.id}/schedule?from=2027-01-10&to=2027-01-10`, undefined, other.token)).data.entries).toHaveLength(1);
  });
  it('每個登入只能操作自己的門市，登出只撤銷該次登入', async () => {
    const other = await createShop('獨立店');
    const path = '/stores/' + other.store.id;
    expect((await call('POST', '/stores', { name: '分店' }, token)).status).toBe(403);
    expect((await call('GET', path + '/employees', undefined, token)).status).toBe(404);
    expect((await call('PUT', path, { name: '改名' }, token)).status).toBe(404);
    const emp = (await call('POST', path + '/employees', { nameZh: '外店' }, other.token)).data;
    expect((await call('PUT', '/employees/' + emp.id, { nameZh: '換名' }, token)).status).toBe(404);
    expect((await call('DELETE', '/employees/' + emp.id, undefined, token)).status).toBe(404);
    expect((await call('POST', '/auth/login', { name: '獨立店', password: 'secret' })).status).toBe(401);
    expect((await call('POST', '/auth/logout', {}, other.token)).status).toBe(204);
    expect((await call('GET', '/stores', undefined, other.token)).status).toBe(401);
    expect((await call('GET', '/stores', undefined, token)).data.map((s: { id: number }) => s.id)).toEqual([1]);
    const again = await call('POST', '/auth/login', { name: '獨立店', password: 'store-secret' });
    expect((await call('GET', path + '/employees', undefined, again.data.token)).data).toEqual([emp]);
  });

  it('舊店可以改成單店密碼，其他裝置的原登入立即失效', async () => {
    const name = '我的門市';
    const old = (await call('POST', '/auth/login', { name, password: 'secret' })).data;
    expect((await call('POST', '/auth/password', { old: 'secret', next: 'new-password' }, token)).status).toBe(204);
    expect((await call('GET', '/stores', undefined, old.token)).status).toBe(401);
    expect((await call('GET', '/stores', undefined, token)).status).toBe(200);
    expect((await call('POST', '/auth/login', { name, password: 'secret' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { name, password: 'new-password' })).status).toBe(200);
  });
});
