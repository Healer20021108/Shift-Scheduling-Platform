/**
 * 資料存在瀏覽器裡的版本：
 * - 試用版（GitHub Pages，`npm run build:pages`）：沒有伺服器，資料只在這台裝置。
 * - Cloudflare 版（`npm run build:cf`）：以店名＋密碼登入，另有獨立的本機試用資料。
 * 伺服器版（`npm run build`）會換成 disabled.ts。
 */
import { SYNC_AVAILABLE } from './mode';
import { accounts, guest, mounted } from './accounts';
import { startSync, sync, syncStore } from './sync';
import { prepareStore } from './transport';
import { returnToSchedule } from '../sessions';

export const LOCAL_MODE: boolean = true;
export { SYNC_AVAILABLE };
export { localRequest } from './transport';
export { LocalDataCard, LocalNotice, UpdateBanner } from './LocalUi';
export { LegacyCard, SyncBanner, SyncButton, SyncCard } from './SyncUi';

/** 開啟網頁時的準備；有雲端同步時先和雲端對齊 */
export function startLocalMode(): Promise<void> {
  // 請瀏覽器盡量不要自動清除這個網站的資料
  navigator.storage?.persist?.().catch(() => {});
  // 離線也能打開
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  }
  if (!SYNC_AVAILABLE) return Promise.resolve();
  return startSync();
}

export const cloudAccess = {
  current: () => mounted?.store,
  guest,
  remembered: () => accounts.list().filter(s => !s.expired).map(s => s.store),
  useGuest() {
    accounts.select('');
    returnToSchedule();
  },
  login: sync.login,
  switchTo: sync.switchTo,
  logout: sync.signOut,
  state: syncStore,
  extract: (name: string, id: number) => prepareStore(name, undefined, id),
  async keepOnly(id: number) {
    if (!mounted) throw new Error('請先登入');
    await sync.keepOnly(id);
    window.location.reload();
  },
};
