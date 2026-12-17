/**
 * 雲端同步的店名與密碼。
 * 密碼不會送到伺服器：瀏覽器先用 PBKDF2 把「店名＋密碼」算成一把金鑰，只送金鑰。
 * 伺服器再加上自己的鹽存雜湊，所以資料庫外洩也很難反推出密碼。
 */

export const STORE_NAME_MAX = 40;
export const PASSWORD_MIN = 6;
const ITERATIONS = 210_000;

/** 比對用的店名：全形半形、大小寫、多餘空白都視為相同 */
export function normalizeStoreName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** 店名有問題時回傳原因 */
export function storeNameError(name: string): string | null {
  const n = normalizeStoreName(name);
  if (!n) return '請輸入店名';
  if (n.length > STORE_NAME_MAX) return `店名最多 ${STORE_NAME_MAX} 個字`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) return '店名不能有特殊字元';
  return null;
}

export function passwordError(password: string): string | null {
  if (password.length < PASSWORD_MIN) return `密碼至少 ${PASSWORD_MIN} 個字`;
  if (password.length > 200) return '密碼太長';
  return null;
}

export const toHex = (bytes: ArrayBuffer | Uint8Array) =>
  Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

/** 店名＋密碼 → 送給伺服器的金鑰（64 個十六進位字元） */
export async function deriveSyncKey(storeName: string, password: string): Promise<string> {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`shift-scheduling-sync:v1:${normalizeStoreName(storeName)}`), iterations: ITERATIONS },
    base,
    256,
  );
  return toHex(bits);
}

export const isSyncKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
