import { sessions } from '../sessions';
import { idbDelete, idbGet, idbSet } from './idb';
import { SYNC_AVAILABLE } from './mode';

export interface Saved {
  store: string;
  token: string;
  database: string;
  expired?: boolean;
  version: number;
  hash: string;
  syncedAt: number | null;
}

export const accounts = sessions<Saved>('cloud');
export const dirtyKey = (s: Saved) => 'shift.dirty.' + s.database;
export let mounted: Saved | null = null;
export const guest = () => SYNC_AVAILABLE && accounts.selected() === '';
export const databaseKey = () => mounted?.database ?? 'database';

export async function initAccounts() {
  // 原本只有一份資料庫。先複製到原帳號專屬的位置，完成後才清掉共用位置。
  const old = localStorage.getItem('shift.sync');
  if (old) {
    const saved = JSON.parse(old) as Saved;
    if (!saved.store || !saved.token) throw new Error('舊登入資料無法讀取');
    const database = 'cloud:legacy';
    const data = await idbGet<Uint8Array>('database');
    if (data) await idbSet(database, data);
    const entry = { ...saved, database };
    accounts.save(entry);
    const dirty = localStorage.getItem('shift.sync.dirty');
    if (dirty) localStorage.setItem(dirtyKey(entry), dirty);
    accounts.select(saved.store);
    await idbDelete('database');
    localStorage.removeItem('shift.sync.dirty');
    localStorage.removeItem('shift.sync');
  }
  mounted = accounts.active();
  accounts.watch();
}
