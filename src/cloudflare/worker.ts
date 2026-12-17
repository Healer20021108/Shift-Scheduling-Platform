/**
 * Cloudflare 免費版：網頁放在 Workers 的靜態檔案。
 * 班表存在每台裝置的瀏覽器裡，不需要密碼就能使用；要在多台裝置同步時，
 * 輸入店名＋密碼，把整份資料存到雲端（每個店名一個 SQLite Durable Object，見 syncAccount.ts）。
 * 改版前所有裝置共用的資料還在 ScheduleStore，只提供一次性的搬移（見 legacy.ts）。
 */
import { DurableObject } from 'cloudflare:workers';
import { normalizeStoreName, storeNameError } from '../shared/syncKey';
import { wrapDoSql } from './doSql';
import { createLegacyExport } from './legacy';
import { createSyncAccount, MAX_SYNC_BYTES, type SyncReply } from './syncAccount';
import type { DurableObjectState, Env } from './types';

const MAX_JSON = 16 * 1024;
const OUTDATED = '系統已改版，請重新整理頁面。';

const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data ?? null), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });

async function readJson(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text();
  if (text.length > MAX_JSON) return json(413, { error: '資料太大' });
  if (!text) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : json(400, { error: '資料格式不正確' });
  } catch {
    return json(400, { error: '資料格式不正確' });
  }
}

/** 改版前的資料：只能用原本的管理者密碼整份匯出 */
export class ScheduleStore extends DurableObject<Env> {
  private legacy: ReturnType<typeof createLegacyExport>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.legacy = createLegacyExport(wrapDoSql(ctx.storage), env.ADMIN_PASSWORD);
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path === '/api/legacy/status') return json(200, { available: this.legacy.available() });
    if (request.method === 'POST' && path === '/api/legacy/export') {
      const body = await readJson(request);
      if (body instanceof Response) return body;
      const r = await this.legacy.exportTables(body.password);
      return json(r.status, r.json);
    }
    // 舊版網頁還開著時呼叫的 API
    return json(410, { error: OUTDATED });
  }
}

/** 一個店名的雲端同步資料 */
export class SyncAccount extends DurableObject<Env> {
  private account: ReturnType<typeof createSyncAccount>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.account = createSyncAccount(wrapDoSql(ctx.storage));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const auth = request.headers.get('Authorization');
    let body: Record<string, unknown> | undefined;
    let bytes: Uint8Array | undefined;
    if (method === 'PUT') {
      const declared = Number(request.headers.get('Content-Length') ?? 0);
      if (declared > MAX_SYNC_BYTES) return json(413, { error: '資料太大，無法上傳' });
      bytes = new Uint8Array(await request.arrayBuffer());
    } else if (method === 'POST') {
      const parsed = await readJson(request);
      if (parsed instanceof Response) return parsed;
      body = parsed;
    }
    const base = request.headers.get('X-Sync-Base-Version');
    const reply: SyncReply = await this.account.handle({
      method,
      path: url.pathname.replace(/^\/api\/sync/, ''),
      storeName: decodeURIComponent(request.headers.get('X-Sync-Store') ?? ''),
      token: auth?.startsWith('Bearer ') ? auth.slice(7) : undefined,
      device: typeof body?.device === 'string' ? body.device : '',
      json: body,
      bytes,
      baseVersion: base === null ? undefined : Number(base),
      encoding: request.headers.get('X-Sync-Encoding') ?? undefined,
    });
    if (reply.bytes) {
      return new Response(reply.bytes as BodyInit, {
        status: reply.status,
        headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', ...reply.headers },
      });
    }
    return json(reply.status, reply.json, reply.headers);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return json(200, { ok: true });
    if (url.pathname.startsWith('/api/sync/')) {
      let name = '';
      try {
        name = decodeURIComponent(request.headers.get('X-Sync-Store') ?? '');
      } catch {
        // 下面會回報店名不正確
      }
      const error = storeNameError(name);
      if (error) return json(400, { error });
      return env.ACCOUNTS.get(env.ACCOUNTS.idFromName(`store:${normalizeStoreName(name)}`)).fetch(request);
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return env.SCHEDULE.get(env.SCHEDULE.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
