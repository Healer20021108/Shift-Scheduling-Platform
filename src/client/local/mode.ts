/** 有雲端可以同步（Cloudflare 版，`npm run build:cf`）；試用版（GitHub Pages）沒有 */
export const SYNC_AVAILABLE: boolean = import.meta.env.MODE === 'cf';
