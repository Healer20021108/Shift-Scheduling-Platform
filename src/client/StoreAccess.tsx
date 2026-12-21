import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cloudAccess, LOCAL_MODE, SYNC_AVAILABLE, SyncBanner } from '@local';
import { api, serverAccounts, serverSession } from './api';
import { useApp } from './context';
import { Modal, Segmented } from './components/ui';
import { passwordError, storeNameError } from '../shared/syncKey';
import type { Store } from '../shared/types';

export const storeLogin = SYNC_AVAILABLE || !LOCAL_MODE;
export const currentName = () => SYNC_AVAILABLE ? cloudAccess.current() : serverSession?.store;

export function StoreGate({ children }: { children: ReactNode }) {
  if (!storeLogin) return children;
  if (SYNC_AVAILABLE) return <CloudGate>{children}</CloudGate>;
  return serverSession ? children : <Welcome />;
}

function CloudGate({ children }: { children: ReactNode }) {
  const { subscribe, get } = cloudAccess.state;
  const state = useSyncExternalStore(subscribe, get);
  if (state.status === 'expired') return <Welcome expired />;
  return currentName() || cloudAccess.guest() ? children : <Welcome />;
}

function Welcome({ expired = false }: { expired?: boolean }) {
  return (
    <div className="store-welcome">
      <section className="store-panel">
        <div className="store-brand">
          <img src={import.meta.env.BASE_URL + 'icon.svg'} width={40} height={40} alt="" />
          排班系統
        </div>
        <h1>{expired ? '請重新登入門市' : '門市登入'}</h1>
        <StoreForm expired={expired} />
      </section>
    </div>
  );
}

function confirmLogout(name: string) {
  return window.confirm('登出「' + name + '」？其他門市仍會保持登入。');
}

const logout = () => SYNC_AVAILABLE ? cloudAccess.logout() : api.logout();

export function StoreMenu({ source }: { source?: Store }) {
  const { notify } = useApp();
  const current = currentName();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button className="btn small ghost-light" disabled={busy} onClick={() => setOpen(true)}>切換門市</button>
      {current && !open && <button className="btn small ghost-light" disabled={busy} title={'登出「' + current + '」'}
        onClick={async () => {
          if (!confirmLogout(current)) return;
          setBusy(true);
          try {
            await logout();
          } catch (err) {
            notify(err instanceof Error ? err.message : String(err), 'error');
            setBusy(false);
          }
        }}>登出</button>}
      {open && createPortal(
        <Modal title="切換門市" onClose={() => !busy && setOpen(false)}>
          <StoreForm source={source} onBusy={setBusy} />
        </Modal>, document.body)}
    </>
  );
}

function StoreForm({ source, expired, onBusy }: { source?: Store; expired?: boolean; onBusy?: (v: boolean) => void }) {
  const current = currentName();
  const [mode, setMode] = useState<'login' | 'create'>('login');
  const [store, setStore] = useState(expired ? current ?? '' : '');
  const [password, setPassword] = useState('');
  const [admin, setAdmin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [copy, setCopy] = useState(false);
  const [options, setOptions] = useState<{ adminRequired: boolean; publicStores: string[] }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<string[]>([]);
  const remembered = (SYNC_AVAILABLE ? cloudAccess.remembered() : serverAccounts.list().map(s => s.store))
    .filter(name => name !== current && !invalid.includes(name));
  const create = mode === 'create';
  const guest = SYNC_AVAILABLE && cloudAccess.guest();

  useEffect(() => {
    if (!LOCAL_MODE) void api.options().then(setOptions).catch(err => setError(err.message));
  }, []);

  async function run(action: () => Promise<void>, target?: string) {
    if (busy) return;
    setBusy(true);
    onBusy?.(true);
    setError('');
    try {
      await action();
    } catch (err) {
      if (target && (err as { status?: number })?.status === 401) {
        setInvalid([...invalid, target]);
        setStore(target);
        setMode('login');
        setPassword('');
      }
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
      onBusy?.(false);
    }
  }

  function submit() {
    const problem = (!create && !LOCAL_MODE && store.trim() ? null : storeNameError(store)) ?? (!password ? '請輸入密碼' : null)
      ?? (create ? passwordError(password) ?? (password !== confirm ? '兩次密碼不一致' : null) : null);
    if (problem) return setError(problem);
    void run(() => SYNC_AVAILABLE
      ? cloudAccess.login(store.trim(), password, create, guest && copy ? source?.id : undefined)
      : api.login(store.trim(), password, create, admin));
  }

  return (
    <form className="form store-form" onSubmit={e => { e.preventDefault(); submit(); }}>
      {current && <div className="store-current">
        <div><small>{expired ? '登入已失效' : '目前門市'}</small><strong>{current}</strong></div>
        <button type="button" className="btn small danger-ghost" disabled={busy}
          onClick={() => { if (confirmLogout(current)) void run(logout); }}>
          登出此店
        </button>
      </div>}
      {remembered.length > 0 && <div className="store-list">
        <b>快速切換</b>
        {remembered.map(name => <button key={name} className="btn" type="button" disabled={busy}
          onClick={() => run(() => SYNC_AVAILABLE ? cloudAccess.switchTo(name) : api.switchTo(name), name)}>
          <span>{name}</span><small>進入 ›</small>
        </button>)}
      </div>}
      <Segmented value={mode} options={[
        { value: 'login', label: !expired && (current || guest) ? '登入其他門市' : '登入門市' },
        { value: 'create', label: '建立門市' },
      ]} onChange={next => {
        setMode(next);
        setError('');
        setPassword('');
        setConfirm('');
        setAdmin('');
        setCopy(false);
      }} />
      <label className="field"><span>店名</span>
        <input autoComplete="username" maxLength={create ? 40 : 50} value={store} onChange={e => setStore(e.target.value)} />
      </label>
      <label className="field"><span>{create ? '設定門市密碼（至少 6 個字）' : '門市密碼'}</span>
        <input type="password" autoComplete={create ? 'new-password' : 'current-password'} value={password} onChange={e => setPassword(e.target.value)} />
      </label>
      {!create && options?.adminRequired && <small className="muted">舊門市首次登入請使用原本的管理密碼。</small>}
      {create && <>
        <label className="field"><span>確認門市密碼</span>
          <input type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} />
        </label>
        {options?.adminRequired && <label className="field"><span>伺服器管理密碼（僅建立時需要）</span>
          <input type="password" autoComplete="off" value={admin} onChange={e => setAdmin(e.target.value)} />
        </label>}
        {guest && source && <label className="check-inline">
          <input type="checkbox" checked={copy} onChange={e => setCopy(e.target.checked)} />
          複製本機「{source.name}」的設定、員工與班表
        </label>}
        {!copy && <small>新門市會從空白班表開始，員工和設定各自獨立。</small>}
      </>}
      {error && <div className="error-text" role="alert">{error}</div>}
      <button className="btn primary" disabled={busy || (create && !LOCAL_MODE && !options)}>
        {busy ? '處理中…' : create ? '建立並登入' : '登入'}
      </button>
      <small className="muted">這台裝置會記住已登入的門市。使用共用裝置時，請逐店登出。</small>
      {SYNC_AVAILABLE && !guest && <button type="button" className="link-btn" disabled={busy}
        onClick={cloudAccess.useGuest}>開啟本機資料／試用示範門市</button>}
      {options?.publicStores.filter(name => name !== current && !remembered.includes(name)).map(name =>
        <button type="button" className="link-btn" disabled={busy} key={name} onClick={() => run(() => api.login(name, ''))}>
          開啟公開門市 · {name}
        </button>)}
    </form>
  );
}

/** 舊版可在同一個登入下建立多間門市。保留原始資料直到使用者明確選擇。 */
export function SplitStores({ stores }: { stores: Store[] }) {
  const [saved, setSaved] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const account = currentName()!;
  async function act(store: Store, keep: boolean) {
    setBusy(true);
    try {
      if (keep) {
        if (window.confirm('「' + account + '」將只保留「' + store.name + '」。其他門市會從此帳號移除，請先確認各店備份已下載。'))
          await cloudAccess.keepOnly(store.id);
      } else {
        const bytes = await cloudAccess.extract(store.name, store.id);
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([bytes as BlobPart]));
        link.download = store.name + '-' + store.id + '.db';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        setSaved(list => [...list, store.id]);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return <div className="store-welcome"><section className="store-panel form">
    <h1>分開管理各門市</h1>
    <p>舊帳號「{account}」有多家店。請先逐店下載備份，再選一家留在這個帳號。其他店請分別建立門市，到「設定 → 資料與備份」還原對應檔案。</p>
    <SyncBanner />
    {stores.map(s => <div key={s.id}>
      <b>{s.name}</b>
      <div className="btn-row">
        <button className="btn" disabled={busy} onClick={() => act(s, false)}>{saved.includes(s.id) ? '再次下載' : '下載備份'}</button>
        <button className="btn primary" disabled={busy || !stores.every(x => saved.includes(x.id))} onClick={() => act(s, true)}>保留此店</button>
      </div>
    </div>)}
    {error && <p role="alert">{error}</p>}
    <div className="store-brand"><StoreMenu /></div>
  </section></div>;
}
