import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createAuth } from './auth';
import { createRepo } from './db';
import { openDatabase } from './sqlite';
import { createRoutes, HttpError } from './routes';
import { seedIfEmpty } from './seed';

export interface AppOptions {
  dbPath: string;
  adminPassword?: string;
  seedDemo?: boolean;
  clientDir?: string;
}

export function createApp(opts: AppOptions) {
  const db = openDatabase(opts.dbPath);
  const repo = createRepo(db);
  seedIfEmpty(repo, opts.seedDemo ?? true);
  const auth = createAuth(db, repo, opts.adminPassword);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '200kb' }));
  // 給雲端主機檢查網站是否正常
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api', createRoutes(repo, auth));
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '找不到此 API' });
  });

  if (opts.clientDir && existsSync(opts.clientDir)) {
    const indexHtml = join(opts.clientDir, 'index.html');
    app.use(express.static(opts.clientDir, { index: false, maxAge: '1h' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(indexHtml);
    });
  }

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    void next;
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof SyntaxError) return res.status(400).json({ error: '資料格式不正確' });
    console.error(err);
    res.status(500).json({ error: '伺服器發生錯誤' });
  });

  return { app, db, repo };
}
