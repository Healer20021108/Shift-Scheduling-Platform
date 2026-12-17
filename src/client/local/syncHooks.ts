import { useSyncExternalStore } from 'react';
import { sync, syncStore } from './sync';

export { sync };

/** 這台裝置正在同步的店名（沒有同步時是 null） */
export const useSyncedStore = (): string | null => useSyncExternalStore(syncStore.subscribe, () => syncStore.get().store);
