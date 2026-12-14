/**
 * Cloudflare 免費版：網頁放在 Workers 的靜態檔案，資料存在一個 Durable Object 的 SQLite 裡。
 * 所有裝置連到同一個網址、同一份資料，所以會同步。
 * API 和正式版共用 server/routes.ts 與 server/db.ts；express 在打包時換成極簡的 Router（見 wrangler.toml）。
 */
import { DurableObject } from 'cloudflare:workers';
import { createAuth } from '../server/auth';
import { createRepo, initDatabase } from '../server/db';
import { createRoutes, HttpError } from '../server/routes';
import { seedIfEmpty } from '../server/seed';
import { ShimResponse, type ShimRouter } from '../client/local/express-shim';
import { wrapDoSql } from './doSql';
import type { DurableObjectState, Env } from './types';

const MAX_BODY = 200 * 1024;
const NO_PASSWORD = '尚未設定管理者密碼，目前只能查看、不能修改。請到 Cloudflare 的 Worker 設定加上 ADMIN_PASSWORD。';

const json = (status: number, data: unknown) =>
  new Response(status === 204 ? null : JSON.stringify(data ?? null), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

/** 整間公司的班表資料：只有一個實體，所有請求依序處理，不會互相覆蓋 */
export class ScheduleStore extends DurableObject<Env> {
  private router: ShimRouter;
  private locked: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const repo = createRepo(initDatabase(wrapDoSql(ctx.storage)));
    seedIfEmpty(repo, env.SEED_DEMO === 'true');
    this.locked = !env.ADMIN_PASSWORD;
    // 免費版每次請求的 CPU 時間很短，自動排班由瀏覽器計算
    this.router = createRoutes(repo, createAuth(env.ADMIN_PASSWORD), { serverCompute: false }) as unknown as ShimRouter;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '') || '/';
    const method = request.method.toUpperCase();

    // 沒有設定密碼時不開放修改，避免任何拿到網址的人都能改班表
    if (this.locked) {
      if (method === 'GET' && path === '/auth/status') return json(200, { authRequired: true, canEdit: false, compute: 'client' });
      if (method !== 'GET') return json(403, { error: NO_PASSWORD });
    }

    let body: unknown;
    if (method !== 'GET' && method !== 'HEAD') {
      const text = await request.text();
      if (text.length > MAX_BODY) return json(413, { error: '資料太大' });
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          return json(400, { error: '資料格式不正確' });
        }
      }
    }

    const req = {
      method,
      path,
      params: {},
      query: Object.fromEntries(url.searchParams),
      body,
      headers: { authorization: request.headers.get('Authorization') ?? undefined },
    };
    const res = new ShimResponse();
    try {
      const handled = await this.router.handle(req, res);
      if (!handled) return json(404, { error: '找不到此 API' });
      return json(res.statusCode, res.body);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message });
      console.error(err);
      return json(500, { error: '伺服器發生錯誤' });
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api/health') return json(200, { ok: true });
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return env.SCHEDULE.get(env.SCHEDULE.idFromName('main')).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
