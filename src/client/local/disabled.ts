/** 一般版本（有伺服器）用這個檔案取代 index.ts，不會把試用版的程式打包進去 */
import type * as Local from './index';

export const LOCAL_MODE: typeof Local.LOCAL_MODE = false;
export const localRequest: typeof Local.localRequest = () => Promise.reject(new Error('試用版未啟用'));
export const startLocalMode: typeof Local.startLocalMode = () => {};
export const LocalNotice: typeof Local.LocalNotice = () => null;
export const LocalDataCard: typeof Local.LocalDataCard = () => null;
export const UpdateBanner: typeof Local.UpdateBanner = () => null;
