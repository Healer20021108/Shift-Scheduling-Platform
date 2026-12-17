/** Cloudflare Workers 用到的型別（只寫這個專案用到的部分，不必另外安裝型別套件） */

export type SqlValueIn = string | number | null | ArrayBuffer | Uint8Array;

export interface SqlStorage {
  exec(query: string, ...bindings: SqlValueIn[]): { toArray(): Record<string, string | number | null | ArrayBuffer>[] };
}

export interface DurableObjectState {
  storage: { sql: SqlStorage; transactionSync<T>(fn: () => T): T };
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStub;
}

export interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  /** 改版前所有裝置共用的資料（只剩搬移用） */
  SCHEDULE: DurableObjectNamespace;
  /** 雲端同步：每個店名一個 */
  ACCOUNTS: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** 改版前的管理者密碼：搬移舊版資料時要輸入 */
  ADMIN_PASSWORD?: string;
}
