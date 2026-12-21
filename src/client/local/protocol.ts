import type { LocalResponse } from './backend';

export type WorkerRequest =
  | { id: number; kind: 'request'; method: string; path: string; body?: unknown }
  | { id: number; kind: 'export' }
  | { id: number; kind: 'prepare'; name: string; bytes?: Uint8Array; storeId?: number }
  | { id: number; kind: 'import'; bytes: Uint8Array }
  | { id: number; kind: 'reset' }
  | { id: number; kind: 'importTables'; tables: Record<string, Record<string, unknown>[]> };

export type WorkerReply = { id: number; ok: true; result: LocalResponse | Uint8Array | null } | { id: number; ok: false; error: string };

export type WorkerRequestInput = WorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
