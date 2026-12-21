import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context';
import { Icon, Modal } from '../components/ui';
import { ChangePassword } from '../components/ChangePassword';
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

/** 顯示目前門市的同步狀態 */
export function SyncButton(): ReactElement | null {
  const st = useSyncState();
  const [open, setOpen] = useState(false);
  if (!st.store) return null;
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
        <b>改版前的雲端班表還保留著</b>：第一次使用請到「設定 → 資料與備份」用原本的管理者密碼搬到這台裝置；已經搬過的話，按「切換門市」登入。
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

function SyncDialog({ onClose }: { onClose: () => void }) {
  const st = useSyncState();
  return <SyncStatusDialog st={st} onClose={onClose} />;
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

  return (
    <Modal
      title="雲端同步"
      onClose={onClose}
      footer={
        <>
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
          <ChangePassword change={sync.changePassword} onDone={() => setChanging(false)} />
        ) : (
          <button type="button" className="link-btn" onClick={() => setChanging(true)}>
            更改密碼
          </button>
        )}
      </div>
    </Modal>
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
        <p className="hint">按「切換門市 → 建立門市」並勾選複製本機資料，即可將目前這家店的班表存到雲端。</p>
      )}
      {st.store && <button className="btn" onClick={() => setOpen(true)}>
        <Icon name="cloud" size={16} /> 同步設定
      </button>}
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
        改版前所有裝置共用的班表還保留在雲端。輸入原本的管理者密碼，就能把它搬到這台裝置；搬好後再按「切換門市 → 建立門市」，勾選複製本機資料，其他裝置登入同一個店名即可。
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
