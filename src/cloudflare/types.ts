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
  SCHEDULE: DurableObjectNamespace;
  ASSETS: Fetcher;
  /** 管理者密碼（在 Cloudflare 設成 Secret）。沒有設定時只能查看、不能修改 */
  ADMIN_PASSWORD?: string;
  /** 設為 true 時，第一次啟動放示範資料 */
  SEED_DEMO?: string;
}
