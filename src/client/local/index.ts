/**
 * 試用版（GitHub Pages）：沒有伺服器，資料存在瀏覽器裡。
 * 只有 `npm run build:pages` 會用到這個檔案；一般版本會換成 disabled.ts。
 */
export const LOCAL_MODE: boolean = true;
export { localRequest } from './transport';
export { LocalDataCard, LocalNotice, UpdateBanner } from './LocalUi';

export function startLocalMode() {
  // 請瀏覽器盡量不要自動清除這個網站的資料
  navigator.storage?.persist?.().catch(() => {});
  // 離線也能打開
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}
