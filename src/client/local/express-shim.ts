/**
 * 瀏覽器試用版用的極簡 Express Router：只實作 server/routes.ts 用到的部分，
 * 讓同一份 API 程式碼可以在瀏覽器裡執行（打包時以 alias 取代 express）。
 */

export interface ShimRequest {
  method: string;
  path: string;
  params: Record<string, string>;
  query: Record<string, string>;
  body: unknown;
  headers: Record<string, string | undefined>;
}

export class ShimResponse {
  statusCode = 200;
  body: unknown = null;
  sent = false;

  status(code: number) {
    this.statusCode = code;
    return this;
  }

  json(data: unknown) {
    // 和真的伺服器一樣經過 JSON，避免把內部物件直接交出去
    this.body = data === undefined ? null : JSON.parse(JSON.stringify(data));
    this.sent = true;
    return this;
  }

  end() {
    this.sent = true;
    return this;
  }

  setHeader() {
    return this;
  }
}

type Handler = (req: ShimRequest, res: ShimResponse, next: () => void) => unknown;

interface Layer {
  method: string | null;
  match: ((path: string) => Record<string, string> | null) | null;
  fn: Handler;
}

function compile(pattern: string) {
  const keys: string[] = [];
  const source = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/:([A-Za-z_]\w*)/g, (_, k: string) => {
    keys.push(k);
    return '/([^/]+)';
  });
  const re = new RegExp(`^${source}/?$`);
  return (path: string) => {
    const m = re.exec(path);
    if (!m) return null;
    return Object.fromEntries(keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
  };
}

export interface ShimRouter {
  use(fn: Handler): ShimRouter;
  get(path: string, fn: Handler): ShimRouter;
  post(path: string, fn: Handler): ShimRouter;
  put(path: string, fn: Handler): ShimRouter;
  delete(path: string, fn: Handler): ShimRouter;
  /** 依序執行符合的 middleware 與路由；沒有路由處理時回傳 false */
  handle(req: ShimRequest, res: ShimResponse): Promise<boolean>;
}

export function Router(): ShimRouter {
  const layers: Layer[] = [];
  const route = (method: string) => (path: string, fn: Handler) => {
    layers.push({ method, match: compile(path), fn });
    return router;
  };
  const router: ShimRouter = {
    use(fn) {
      layers.push({ method: null, match: null, fn });
      return router;
    },
    get: route('GET'),
    post: route('POST'),
    put: route('PUT'),
    delete: route('DELETE'),
    async handle(req, res) {
      for (const layer of layers) {
        if (layer.method && layer.method !== req.method) continue;
        if (layer.match) {
          const params = layer.match(req.path);
          if (!params) continue;
          req.params = params;
        }
        let next = false;
        await layer.fn(req, res, () => {
          next = true;
        });
        if (res.sent || !next) return true;
      }
      return false;
    },
  };
  return router;
}

export default { Router };
