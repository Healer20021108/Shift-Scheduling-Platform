import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessions } from '../src/client/sessions';

describe('切換登入門市', () => {
  beforeEach(() => {
    const values: Record<string, string> = {};
    vi.stubGlobal('localStorage', Object.assign(values, {
      getItem: (key: string) => values[key] ?? null,
      setItem: (key: string, value: string) => { values[key] = value; },
      removeItem: (key: string) => { delete values[key]; },
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('以標準化店名記住各店，重新開啟、切換和單店登出不影響其他店', () => {
    const stores = sessions('cloud');
    const east = { store: '東店 A', token: 'one' };
    const west = { store: '西店', token: 'two' };
    stores.save(east);
    stores.select(east.store);
    stores.save(west);
    expect(stores.active()).toEqual(east);
    stores.select(west.store);
    expect(sessions('cloud').active()).toEqual(west);
    expect(stores.read('東店  ａ')).toEqual(east);
    expect(sessions('server').list()).toEqual([]);
    stores.forget(west);
    expect(stores.active()).toBeNull();
    expect(stores.list()).toEqual([east]);
    stores.select(east.store);
    expect(stores.active()).toEqual(east);
  });

  it('舊分頁登出不會清掉重新登入的憑證', () => {
    const stores = sessions('server');
    const old = { store: '門市', token: 'old' };
    stores.save(old);
    stores.select(old.store);
    stores.save({ ...old, token: 'new' });
    stores.forget(old);
    expect(stores.active()?.token).toBe('new');
  });
});
