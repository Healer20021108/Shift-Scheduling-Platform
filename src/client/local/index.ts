/**
 * 資料存在瀏覽器裡的版本：
 * - 試用版（GitHub Pages，`npm run build:pages`）：沒有伺服器，資料只在這台裝置。
 * - Cloudflare 版（`npm run build:cf`）：一樣不需要密碼就能用，另外可以用店名＋密碼雲端同步。
 * 伺服器版（`npm run build`）會換成 disabled.ts。
 */
import { SYNC_AVAILABLE } from './mode';
import { startSync } from './sync';

export const LOCAL_MODE: boolean = true;
export { SYNC_AVAILABLE };
export { localRequest } from './transport';
export { LocalDataCard, LocalNotice, UpdateBanner } from './LocalUi';
export { LegacyCard, SyncBanner, SyncButton, SyncCard } from './SyncUi';

/** 開啟網頁時的準備；有雲端同步時先和雲端對齊（最多等幾秒，沒網路就先用這台的資料） */
export function startLocalMode(): Promise<void> {
  // 請瀏覽器盡量不要自動清除這個網站的資料
  navigator.storage?.persist?.().catch(() => {});
  // 離線也能打開
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  }
  if (!SYNC_AVAILABLE) return Promise.resolve();
  return Promise.race([startSync(), new Promise<void>((resolve) => setTimeout(resolve, 6000))]);
}
