import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// npm run build        → 一般版本（搭配伺服器），輸出到 dist/client
// npm run build:pages  → 試用版（GitHub Pages，資料存在瀏覽器），輸出到 dist/pages
// npm run build:cf     → Cloudflare 版（資料存在瀏覽器，可用店名＋密碼雲端同步），輸出到 dist/client
export default defineConfig(({ mode }) => {
  const pages = mode === 'pages';
  const local = pages || mode === 'cf';
  return {
    plugins: [react()],
    base: pages ? './' : '/',
    resolve: {
      alias: {
        '@local': here(local ? './src/client/local/index.ts' : './src/client/local/disabled.ts'),
        // 在瀏覽器裡執行 server/routes.ts，用極簡版 Router 取代 express
        ...(local ? { express: here('./src/client/local/express-shim.ts') } : {}),
      },
    },
    worker: { format: 'es' },
    build: { outDir: pages ? 'dist/pages' : 'dist/client', emptyOutDir: true },
    server: {
      host: true,
      port: 5173,
      proxy: local ? undefined : { '/api': 'http://localhost:3000' },
    },
    test: { include: ['tests/**/*.test.ts'] },
  };
}) as never;
