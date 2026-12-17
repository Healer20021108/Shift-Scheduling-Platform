import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context';
import { Icon, Modal, Segmented } from '../components/ui';
import { passwordError, storeNameError } from '../../shared/syncKey';
import { legacy, sync, syncStore, type SyncState } from './sync';

export const useSyncState = (): SyncState => useSyncExternalStore(syncStore.subscribe, syncStore.get);

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function timeAgo(t: number | null, now = Date.now()): string {
  if (!t) return '尚未同步';
  const min = Math.floor((now - t) / 60_000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return new Date(now).toDateString() === d.toDateString() ? `今天 ${time}` : `${d.getMonth() + 1}/${d.getDate()} ${time}`;
}

const STATUS_TEXT: Record<SyncState['status'], string> = {
  off: '雲端同步',
  synced: '已同步',
  pending: '等待同步',
  syncing: '同步中…',
  offline: '離線，稍後同步',
  conflict: '需要選擇資料',
  'remote-newer': '有新資料',
  expired: '需要重新登入',
  error: '同步失敗',
};

/** 畫面右上角：沒有同步時是「雲端同步」，同步後顯示狀態 */
export function SyncButton(): ReactElement {
  const st = useSyncState();
  const [open, setOpen] = useState(false);
  const warn = st.status === 'conflict' || st.status === 'expired' || st.status === 'error';
  return (
    <>
      <button
        className={`btn small ghost-light sync-btn${warn ? ' warn' : ''}`}
        onClick={() => setOpen(true)}
        title={st.store ? `雲端同步：${st.store}` : '在多台裝置同步班表'}
        data-status={st.status}
      >
        <Icon name="cloud" size={16} />
        <span className={st.status === 'synced' ? 'hide-sm' : undefined}>{STATUS_TEXT[st.status]}</span>
      </button>
      {/* 放在頁面最外層，才不會被頂端列或手機底部的選單蓋住 */}
      {open && createPortal(<SyncDialog onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

/** 需要使用者處理的狀況：兩台都改過、其他裝置有新資料、登入失效 */
export function SyncBanner(): ReactElement | null {
  const st = useSyncState();
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [relogin, setRelogin] = useState(false);
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (st.status === 'conflict') {
    return (
      <div className="local-notice sync-notice warn no-print" role="alert">
        <div>
          <b>這台裝置和其他裝置都改了班表</b>：要留哪一份？另一份的修改會被取代。
        </div>
        <div className="btn-row">
          <button
            className="btn small"
            disabled={busy}
            onClick={() => window.confirm('改用雲端的資料？這台裝置最近還沒上傳的修改會不見。') && act(() => sync.resolve('theirs'))}
          >
            改用雲端的
          </button>
          <button
            className="btn small primary"
            disabled={busy}
            onClick={() => window.confirm('用這台裝置的資料覆蓋雲端？其他裝置剛才的修改會不見。') && act(() => sync.resolve('mine'), '已用這台裝置的資料更新雲端')}
          >
            用這台的
          </button>
        </div>
      </div>
    );
  }
  if (st.status === 'remote-newer') {
    return (
      <div className="local-notice sync-notice no-print" role="status">
        <div>
          <b>其他裝置更新了班表</b>：載入後就會看到最新的內容。
        </div>
        <button className="btn small primary" disabled={busy} onClick={() => act(() => sync.loadRemote())}>
          載入最新
        </button>
      </div>
    );
  }
  if (st.status === 'off') return <LegacyNotice />;
  if (st.status === 'expired') {
    return (
      <div className="local-notice sync-notice warn no-print" role="alert">
        <div>
          <b>雲端同步需要重新登入</b>：可能在其他裝置改了密碼。這段時間的修改會先存在這台裝置，重新登入後再上傳。
        </div>
        <button className="btn small primary" onClick={() => setRelogin(true)}>
          重新登入
        </button>
        {relogin && createPortal(<ReloginDialog store={st.store ?? ''} onClose={() => setRelogin(false)} />, document.body)}
      </div>
    );
  }
  return null;
}

const LEGACY_NOTICE_KEY = 'shift.legacyNotice';

/** 還沒同步的裝置：提醒改版前的雲端班表還在 */
function LegacyNotice(): ReactElement | null {
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (localStorage.getItem(LEGACY_NOTICE_KEY) === '1') return;
    let alive = true;
    void legacy.available().then((v) => alive && setShow(v));
    return () => {
      alive = false;
    };
  }, []);
  if (!show) return null;
  return (
    <div className="local-notice sync-notice no-print" role="note">
      <div>
        <b>改版前的雲端班表還保留著</b>：第一次使用請到「設定 → 資料與備份」用原本的管理者密碼搬到這台裝置；已經搬過的話，按右上角「雲端同步」登入。
      </div>
      <div className="btn-row">
        <a className="btn small primary" href="#/settings/data">前往搬移</a>
        <button
          className="btn small"
          onClick={() => {
            localStorage.setItem(LEGACY_NOTICE_KEY, '1');
            setShow(false);
          }}
        >
          不再顯示
        </button>
      </div>
    </div>
  );
}

function ReloginDialog({ store, onClose }: { store: string; onClose: () => void }) {
  const { notify } = useApp();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      await sync.relogin(password);
      notify('已重新登入雲端同步');
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="重新登入雲端同步"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy || !password} onClick={submit}>{busy ? '登入中…' : '登入'}</button>
        </>
      }
    >
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="hint">店名：<b>{store}</b></p>
        <label className="field">
          <span>密碼</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="current-password" />
        </label>
        {error && <p className="error-text">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

/** 開始同步（登入或建立），或已同步時看狀態 */
export function SyncDialog({ onClose }: { onClose: () => void }): ReactElement {
  const st = useSyncState();
  return st.store ? <SyncStatusDialog st={st} onClose={onClose} /> : <SyncStartDialog onClose={onClose} />;
}

function SyncStartDialog({ onClose }: { onClose: () => void }) {
  const { notify } = useApp();
  const [mode, setMode] = useState<'login' | 'create'>('login');
  const [store, setStore] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const problem =
    storeNameError(store) ?? (mode === 'create' ? (passwordError(password) ?? (confirm && confirm !== password ? '兩次輸入的密碼不一樣' : null)) : null);
  const ready = !problem && password && (mode === 'login' || confirm === password);

  const submit = async () => {
    if (!ready) {
      setError(problem ?? (mode === 'create' && !confirm ? '請再輸入一次密碼' : '請輸入密碼'));
      return;
    }
    if (mode === 'login' && !confirmed) {
      if (!window.confirm(`登入「${store.trim()}」後，這台裝置目前的班表會換成雲端的資料。要繼續嗎？`)) return;
      setConfirmed(true);
    }
    setBusy(true);
    setError('');
    try {
      if (mode === 'create') {
        await sync.create(store, password);
        notify('已建立雲端同步，其他裝置用同一組店名和密碼登入就能同步');
        onClose();
      } else {
        const r = await sync.login(store, password);
        if (r === 'downloaded') {
          window.location.reload();
          return;
        }
        notify('已登入，這台裝置的資料已存到雲端');
        onClose();
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="雲端同步"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy} onClick={submit}>
            {busy ? '處理中…' : mode === 'login' ? '登入並下載' : '建立並上傳'}
          </button>
        </>
      }
    >
      <form className="form sync-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <p className="hint">不登入也能直接使用，資料存在這台裝置。想在手機、平板、電腦之間使用同一份班表時，用店名和密碼把資料存到雲端。</p>
        <Segmented
          value={mode}
          onChange={(m) => {
            setMode(m);
            setError('');
          }}
          options={[
            { value: 'login', label: '登入已有的店' },
            { value: 'create', label: '第一次建立' },
          ]}
        />
        <label className="field">
          <span>店名</span>
          <input value={store} onChange={(e) => setStore(e.target.value)} autoFocus autoComplete="username" placeholder="例如：裕隆城" maxLength={40} />
        </label>
        <label className="field">
          <span>密碼</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'create' ? 'new-password' : 'current-password'} />
        </label>
        {mode === 'create' && (
          <label className="field">
            <span>再輸入一次密碼</span>
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </label>
        )}
        <p className="hint">
          {mode === 'login'
            ? '會下載雲端的班表，取代這台裝置目前的資料。'
            : '會把這台裝置目前的班表存到雲端。密碼至少 6 個字，忘記密碼無法找回，請記好。'}
        </p>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}

function SyncStatusDialog({ st, onClose }: { st: SyncState; onClose: () => void }) {
  const { notify } = useApp();
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);

  const syncNow = async () => {
    setBusy(true);
    try {
      await sync.syncNow();
      notify('已同步');
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    const pending = sync.pendingChanges();
    const msg = pending
      ? '這台裝置還有修改沒上傳到雲端，停止同步後就不會上傳。確定要停止嗎？'
      : '這台裝置停止雲端同步？班表會留在這台裝置，之後可以再登入。';
    if (!window.confirm(msg)) return;
    await sync.signOut();
    notify('這台裝置已停止雲端同步');
    onClose();
  };

  return (
    <Modal
      title="雲端同步"
      onClose={onClose}
      footer={
        <>
          <button className="btn danger-ghost" onClick={signOut} disabled={busy}>停止同步</button>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>關閉</button>
          <button className="btn primary" onClick={syncNow} disabled={busy || st.status === 'conflict' || st.status === 'expired'}>
            {busy ? '同步中…' : '立即同步'}
          </button>
        </>
      }
    >
      <div className="form">
        <dl className="sync-facts">
          <dt>店名</dt>
          <dd><b>{st.store}</b></dd>
          <dt>狀態</dt>
          <dd>{STATUS_TEXT[st.status]}{st.message && st.status !== 'synced' ? `：${st.message}` : ''}</dd>
          <dt>上次同步</dt>
          <dd>{timeAgo(st.syncedAt)}</dd>
        </dl>
        <p className="hint">在這台裝置的修改會自動存到雲端。其他裝置打開網頁或切回來時，會自動載入最新的班表。</p>
        {changing ? (
          <ChangePassword onDone={() => setChanging(false)} />
        ) : (
          <button type="button" className="link-btn" onClick={() => setChanging(true)}>
            更改密碼
          </button>
        )}
      </div>
    </Modal>
  );
}

function ChangePassword({ onDone }: { onDone: () => void }) {
  const { notify } = useApp();
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const problem = (!old ? '請輸入目前的密碼' : null) ?? passwordError(next) ?? (confirm !== next ? '兩次輸入的新密碼不一樣' : null);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await sync.changePassword(old, next);
      notify('已更改密碼，其他裝置要用新密碼重新登入');
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset className="plain sync-password">
      <legend>更改密碼</legend>
      <label className="field">
        <span>目前的密碼</span>
        <input type="password" value={old} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" />
      </label>
      <label className="field">
        <span>新密碼</span>
        <input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>再輸入一次新密碼</span>
        <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
      </label>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="btn-row">
        <button type="button" className="btn small" onClick={onDone} disabled={busy}>取消</button>
        <button type="button" className="btn small primary" onClick={submit} disabled={busy}>{busy ? '更改中…' : '更改密碼'}</button>
      </div>
    </fieldset>
  );
}

/** 設定頁：雲端同步的狀態 */
export function SyncCard(): ReactElement {
  const st = useSyncState();
  const [open, setOpen] = useState(false);
  return (
    <section className="card">
      <h2>雲端同步</h2>
      {st.store ? (
        <p className="hint">
          這台裝置已和「<b>{st.store}</b>」同步（{STATUS_TEXT[st.status]}，上次同步：{timeAgo(st.syncedAt)}）。修改會自動存到雲端。
        </p>
      ) : (
        <p className="hint">目前資料只在這台裝置。輸入店名和密碼，就能把班表存到雲端，在其他裝置登入同一個店名就會同步。</p>
      )}
      <button className="btn" onClick={() => setOpen(true)}>
        <Icon name="cloud" size={16} /> {st.store ? '同步設定' : '開始雲端同步'}
      </button>
      {open && <SyncDialog onClose={() => setOpen(false)} />}
    </section>
  );
}

/** 設定頁：改版前的雲端資料還在時，可以搬到這台裝置 */
export function LegacyCard(): ReactElement | null {
  const { notify } = useApp();
  const [available, setAvailable] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void legacy.available().then((v) => alive && setAvailable(v));
    return () => {
      alive = false;
    };
  }, []);
  if (!available) return null;
  const submit = async () => {
    if (!window.confirm('把改版前的雲端班表搬到這台裝置？這台裝置目前的資料會被取代。')) return;
    setBusy(true);
    setError('');
    try {
      await legacy.importToThisDevice(password);
      notify('已搬到這台裝置');
      window.location.reload();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <h2>搬移改版前的雲端資料</h2>
      <p className="hint">
        改版前所有裝置共用的班表還保留在雲端。輸入原本的管理者密碼，就能把它搬到這台裝置；搬好後再按「開始雲端同步」，用店名和新密碼存到雲端，其他裝置登入同一個店名即可。
      </p>
      <form className="inline-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <label className="field">
          <span>原本的管理者密碼</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <button className="btn" type="submit" disabled={busy || !password}>{busy ? '搬移中…' : '搬到這台裝置'}</button>
      </form>
      {error && <p className="error-text" role="alert">{error}</p>}
    </section>
  );
}
