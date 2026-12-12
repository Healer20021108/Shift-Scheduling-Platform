import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';

const here = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const dataDir = resolve(process.env.DATA_DIR ?? 'data');
const adminPassword = process.env.ADMIN_PASSWORD || undefined;

const { app } = createApp({
  dbPath: join(dataDir, 'schedule.db'),
  adminPassword,
  seedDemo: process.env.SEED_DEMO !== 'false',
  // 打包後 server 位於 dist/server，前端位於 dist/client
  clientDir: resolve(here, '../client'),
});

app.listen(port, '0.0.0.0', () => {
  console.log(`排班系統已啟動：http://localhost:${port}`);
  console.log(`資料庫位置：${join(dataDir, 'schedule.db')}`);
  if (!adminPassword) console.warn('⚠ 尚未設定 ADMIN_PASSWORD，任何能連上的人都能修改班表。');
});
