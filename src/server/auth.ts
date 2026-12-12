import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const TOKEN_DAYS = 30;

function sha256(s: string): Buffer {
  return createHash('sha256').update(s).digest();
}

/**
 * 管理者密碼由環境變數 ADMIN_PASSWORD 設定。
 * 沒有設定時任何人都能編輯（適合只在自己電腦上試用）；有設定時，查看免登入、修改需登入。
 */
export function createAuth(password: string | undefined) {
  const enabled = Boolean(password);
  const key = sha256(`shift-scheduling:${password ?? ''}`);

  const sign = (payload: string) => createHmac('sha256', key).update(payload).digest('base64url');

  function issueToken(): string {
    const payload = Buffer.from(JSON.stringify({ exp: Date.now() + TOKEN_DAYS * 86400000 })).toString('base64url');
    return `${payload}.${sign(payload)}`;
  }

  function verifyToken(token: string | undefined): boolean {
    if (!token) return false;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return false;
    const expected = Buffer.from(sign(payload));
    const actual = Buffer.from(sig);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false;
    try {
      const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
      return typeof exp === 'number' && exp > Date.now();
    } catch {
      return false;
    }
  }

  function checkPassword(input: unknown): boolean {
    if (!enabled || typeof input !== 'string') return false;
    return timingSafeEqual(sha256(input), sha256(password as string));
  }

  function tokenFrom(req: Request): string | undefined {
    const h = req.headers.authorization;
    return h?.startsWith('Bearer ') ? h.slice(7) : undefined;
  }

  function canEdit(req: Request): boolean {
    return !enabled || verifyToken(tokenFrom(req));
  }

  function requireEditor(req: Request, res: Response, next: NextFunction) {
    if (req.method === 'GET' || req.path.startsWith('/auth/')) return next();
    if (canEdit(req)) return next();
    res.status(401).json({ error: '請先以管理者身分登入才能修改班表' });
  }

  return { enabled, issueToken, checkPassword, canEdit, requireEditor };
}
