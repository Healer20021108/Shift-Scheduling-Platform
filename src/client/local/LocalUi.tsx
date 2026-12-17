import { useEffect, useRef, useState, type ReactElement } from 'react';
import { todayLocal } from '../../shared/dates';
import { useApp } from '../context';
import { SYNC_AVAILABLE } from './mode';
import { sync, useSyncedStore } from './syncHooks';
import { exportBackup, importBackup, resetLocalData } from './transport';

const NOTICE_KEY = 'shift.localNotice';

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** 畫面上方的試用版說明（按「知道了」後不再顯示） */
export function LocalNotice(): ReactElement | null {
  const [hidden, setHidden] = useState(() => localStorage.getItem(NOTICE_KEY) === '1');
  if (hidden) return null;
  const iosBrowser = isIos() && !isStandalone();
  return (
    <div className="local-notice no-print" role="note">
      <div>
        {SYNC_AVAILABLE ? (
          <>
            <b>不用登入就能使用</b>　班表存在這台裝置的瀏覽器。要在手機、平板、電腦之間使用同一份班表，按右上角「雲端同步」，輸入店名和密碼。
          </>
        ) : (
          <>
            <b>試用版</b>　可直接<a href="#/auto">試排下週</a>，或到<a href="#/settings">設定</a>新增門市。資料只存在這台裝置的瀏覽器，換裝置或清除資料前請先下載備份。
          </>
        )}
        {iosBrowser && (
          <span className="local-notice-ios">
            iPhone 建議先按「分享 → 加入主畫面」，之後都從主畫面打開（在 Safari 裡輸入的資料不會帶到主畫面）。
          </span>
        )}
      </div>
      <button
        className="btn small"
        onClick={() => {
          localStorage.setItem(NOTICE_KEY, '1');
          setHidden(true);
        }}
      >
        知道了
      </button>
    </div>
  );
}

/** 頁面用的主程式檔名；每次改版檔名都會不同 */
function entryScript(doc: Document): string | null {
  return doc.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
}

/**
 * 網站改版後提示重新整理。
 * 從主畫面打開的 App 沒有重新整理按鈕，所以打開時、切回來時和每 10 分鐘檢查一次。
 */
export function UpdateBanner(): ReactElement | null {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const current = entryScript(document);
    if (!import.meta.env.PROD || !current) return;
    let lastCheck = 0;
    const check = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      try {
        const res = await fetch('./', { cache: 'no-store' });
        if (!res.ok) return;
        const latest = entryScript(new DOMParser().parseFromString(await res.text(), 'text/html'));
        if (latest && latest !== current) setReady(true);
      } catch {
        // 沒網路時不檢查
      }
    };
    void check();
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 10 * 60_000);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, []);
  if (!ready) return null;
  return (
    <div className="local-notice update-notice no-print" role="status">
      <div>
        <b>有新版本</b>：重新整理就會換成最新的系統，資料不會受影響。
      </div>
      <button className="btn small primary" onClick={() => window.location.reload()}>
        重新整理
      </button>
    </div>
  );
}

/** 設定頁：備份、還原、清除 */
export function LocalDataCard(): ReactElement | null {
  const { notify } = useApp();
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    navigator.storage
      ?.persisted?.()
      .then(setPersisted)
      .catch(() => setPersisted(null));
  }, []);

  const download = async () => {
    setBusy(true);
    try {
      const bytes = await exportBackup();
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `shift-backup-${todayLocal()}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      notify('已下載備份檔');
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const synced = useSyncedStore();
  const alsoCloud = synced ? `\n雲端同步中：「${synced}」的雲端資料和其他裝置也會一起換掉。` : '';

  const restore = async (file: File) => {
    if (!window.confirm(`用「${file.name}」還原？這台裝置目前的資料會被取代。${alsoCloud}`)) return;
    setBusy(true);
    try {
      await importBackup(new Uint8Array(await file.arrayBuffer()));
      sync.markChanged();
      window.location.reload();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!window.confirm(`清除這台裝置上的所有排班資料，回到示範資料？建議先下載備份。${alsoCloud}`)) return;
    setBusy(true);
    try {
      await resetLocalData();
      sync.markChanged();
      window.location.reload();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), 'error');
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>資料與備份</h2>
      {SYNC_AVAILABLE ? (
        <p className="hint">
          班表存在這台裝置的瀏覽器裡。開啟雲端同步後，每次修改都會另外存一份到雲端；沒有開啟時，換裝置或清除瀏覽器資料就會不見，請定期下載備份。
        </p>
      ) : (
        <p className="hint">
          這是試用版：班表存在這台裝置的瀏覽器裡，不會上傳到任何伺服器。只要不清除瀏覽器的網站資料，就會一直保留；換裝置或清除資料就會不見，請定期下載備份。
        </p>
      )}
      {persisted !== null && (
        <p className="hint">{persisted ? '✓ 瀏覽器已同意長期保存這個網站的資料。' : '瀏覽器在儲存空間不足時，可能會清除這個網站的資料。加入主畫面後比較不會被清除。'}</p>
      )}
      <div className="btn-row">
        <button className="btn" onClick={download} disabled={busy}>
          下載備份
        </button>
        <button className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
          從備份還原
        </button>
        <button className="btn danger-ghost" onClick={reset} disabled={busy}>
          清除資料，回到示範資料
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".db,.sqlite,application/octet-stream,application/x-sqlite3"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void restore(f);
          }}
        />
      </div>
      <p className="hint">備份檔和正式版（伺服器版）的資料庫格式相同，之後改用正式版時可以直接搬過去。</p>
    </section>
  );
}
