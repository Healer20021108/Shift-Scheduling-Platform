import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import type { Request } from 'express';
import { normalizeStoreName, passwordError, storeNameError } from '../shared/syncKey';
import { defaultSettings } from '../shared/types';
import type { Repo } from './db';
import { HttpError } from './routes';

const derive = promisify(scrypt);
const digest = (text: string) => createHash('sha256').update(text).digest();
const lifetime = 30 * 86400000;

export function createAuth(db: DatabaseSync, repo: Repo, admin?: string) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS store_logins (
      store_id INTEGER PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
      login TEXT UNIQUE NOT NULL, salt TEXT NOT NULL, verifier BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS store_sessions (
      hash BLOB PRIMARY KEY, store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      expires INTEGER NOT NULL
    );
  `);

  // 舊門市沿用原先的管理密碼。更換管理密碼時，舊門市的工作階段也會失效。
  const sessionHash = (token: string) => digest(JSON.stringify([admin ?? '', token]));
  const tokenOf = (req: Request) => req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  function current(req: Request) {
    const token = tokenOf(req);
    if (!token) return null;
    const row = db.prepare('SELECT store_id FROM store_sessions WHERE hash = ? AND expires > ?').get(sessionHash(token), Date.now());
    return row ? Number(row.store_id) : null;
  }

  function issue(store: { id: number; name: string }) {
    const token = randomBytes(32).toString('hex');
    db.prepare('DELETE FROM store_sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO store_sessions VALUES (?, ?, ?)').run(sessionHash(token), store.id, Date.now() + lifetime);
    return { token, store: store.name };
  }

  const matchesAdmin = (value: unknown) => typeof value === 'string' && timingSafeEqual(digest(value), digest(admin ?? ''));
  const legacy = () => db.prepare('SELECT id, name FROM stores WHERE id NOT IN (SELECT store_id FROM store_logins)').all()
    .map(row => ({ id: Number(row.id), name: String(row.name) }));
  const findLegacy = (login: string) => legacy().filter(s => normalizeStoreName(s.name) === login);

  async function verify(name: string, password: string) {
    const login = normalizeStoreName(name);
    const row = db.prepare('SELECT * FROM store_logins WHERE login = ?').get(login);
    if (row) {
      const key = await derive(password, String(row.salt), 64) as Buffer;
      const store = repo.getStore(Number(row.store_id));
      if (store && timingSafeEqual(key, row.verifier as Uint8Array)) return { store, salt: row.salt };
    } else if (matchesAdmin(password)) {
      const matches = findLegacy(login);
      if (matches.length > 1) throw new HttpError(409, '舊資料中有同名門市，請先由伺服器管理者區分店名');
      if (matches.length) return { store: matches[0], salt: undefined };
    }
    await new Promise(resolve => setTimeout(resolve, 600));
    throw new HttpError(401, '店名或密碼不正確');
  }

  function checkUnchanged(id: number, salt: unknown) {
    if (db.prepare('SELECT salt FROM store_logins WHERE store_id = ?').get(id)?.salt !== salt)
      throw new HttpError(409, '密碼已變更，請重新登入');
  }

  async function login(name: string, password: string, create: boolean, adminPassword: unknown) {
    const login = normalizeStoreName(name);
    const invalid = create ? storeNameError(name) ?? passwordError(password) : (!name || name.length > 50 ? '請輸入店名' : null);
    if (invalid) throw new HttpError(400, invalid);
    if (create) {
      if (admin && !matchesAdmin(adminPassword)) {
        await new Promise(resolve => setTimeout(resolve, 600));
        throw new HttpError(401, '建立門市需要正確的管理密碼');
      }
      const salt = randomBytes(16).toString('hex');
      const verifier = await derive(password, salt, 64) as Buffer;
      return repo.tx(() => {
        if (findLegacy(login).length || db.prepare('SELECT 1 FROM store_logins WHERE login = ?').get(login))
          throw new HttpError(409, '店名已使用，請改用登入或換一個店名');
        const store = repo.createStore(name, defaultSettings());
        db.prepare('INSERT INTO store_logins VALUES (?, ?, ?, ?)').run(store.id, login, salt, verifier);
        return issue(store);
      });
    }

    const { store, salt } = await verify(name, password);
    checkUnchanged(store.id, salt);
    return issue(store);
  }

  async function changePassword(req: Request, old: string, next: string) {
    const id = current(req);
    const store = id && repo.getStore(id);
    if (!store) throw new HttpError(401, '請先登入門市');
    const invalid = passwordError(next);
    if (!old || invalid) throw new HttpError(400, invalid ?? '請輸入目前的密碼');
    const checked = await verify(store.name, old);
    const salt = randomBytes(16).toString('hex');
    const verifier = await derive(next, salt, 64) as Buffer;
    repo.tx(() => {
      if (checked.store.id !== id || current(req) !== id) throw new HttpError(401, '請重新登入');
      checkUnchanged(id, checked.salt);
      db.prepare(`INSERT INTO store_logins VALUES (?, ?, ?, ?)
        ON CONFLICT(store_id) DO UPDATE SET salt = excluded.salt, verifier = excluded.verifier`)
        .run(id, normalizeStoreName(store.name), salt, verifier);
      db.prepare('DELETE FROM store_sessions WHERE store_id = ? AND hash != ?').run(id, sessionHash(tokenOf(req)!));
    });
  }

  return {
    current, login, changePassword,
    options: () => ({ adminRequired: !!admin, publicStores: admin ? [] : legacy().map(s => s.name) }),
    logout(req: Request) {
      const token = tokenOf(req);
      if (token) db.prepare('DELETE FROM store_sessions WHERE hash = ?').run(sessionHash(token));
    },
  };
}
