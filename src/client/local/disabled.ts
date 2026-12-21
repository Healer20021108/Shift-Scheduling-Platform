/** 一般版本（有伺服器）用這個檔案取代 index.ts，不會把瀏覽器資料庫的程式打包進去 */
import type * as Local from './index';

export const LOCAL_MODE: typeof Local.LOCAL_MODE = false;
export const SYNC_AVAILABLE: typeof Local.SYNC_AVAILABLE = false;
export const localRequest: typeof Local.localRequest = () => Promise.reject(new Error('試用版未啟用'));
export const startLocalMode: typeof Local.startLocalMode = () => Promise.resolve();
export const LocalNotice: typeof Local.LocalNotice = () => null;
export const LocalDataCard: typeof Local.LocalDataCard = () => null;
export const UpdateBanner: typeof Local.UpdateBanner = () => null;
export const SyncButton: typeof Local.SyncButton = () => null as never;
export const SyncBanner: typeof Local.SyncBanner = () => null;
export const SyncCard: typeof Local.SyncCard = () => null as never;
export const LegacyCard: typeof Local.LegacyCard = () => null;
export const cloudAccess = null as unknown as typeof Local.cloudAccess;
