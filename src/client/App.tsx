import { useLayoutEffect, useState } from 'react';
import { STORE_KEY, useApp } from './context';
import { FirstUseGuide } from './components/FirstUseGuide';
import { useHashRoute, type Route } from './hooks';
import { Icon, Modal } from './components/ui';
import { WeekView } from './views/WeekView';
import { MonthView } from './views/MonthView';
import { EmployeesView } from './views/EmployeesView';
import { SettingsView } from './views/SettingsView';
import { AutoView } from './views/AutoView';
import { AvailabilityView } from './views/AvailabilityView';
import { LocalNotice, SYNC_AVAILABLE, SyncBanner, SyncButton, UpdateBanner } from '@local';

const NAV: { view: Route['view']; href: string; label: string; icon: string }[] = [
  { view: 'week', href: '#/week', label: '週班表', icon: 'week' },
  { view: 'month', href: '#/month', label: '月班表', icon: 'month' },
  { view: 'auto', href: '#/auto', label: '排班', icon: 'plan' },
  { view: 'employees', href: '#/employees', label: '員工', icon: 'users' },
  { view: 'settings', href: '#/settings', label: '設定', icon: 'settings' },
];

const GUIDE_KEY = 'shift.guideSeen';

export function App() {
  const { ready, loadError, stores, store, selectStore, authRequired, canEdit, logout, toasts } = useApp();
  const route = useHashRoute();
  // 員工的可上班月曆屬於「員工」頁
  const navView = route.view === 'calendar' ? 'employees' : route.view;
  const [guideOpen, setGuideOpen] = useState(() =>
    !localStorage.getItem(GUIDE_KEY) && !localStorage.getItem(STORE_KEY) &&
    !(route.view === 'employees' && route.startAdding));
  function closeGuide() {
    localStorage.setItem(GUIDE_KEY, '1');
    setGuideOpen(false);
  }
  const [loginOpen, setLoginOpen] = useState(false);

  // 切換頁面或門市時，從主要操作開始。指定的設定區塊稍後會自行定位。
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [route.view, store?.id]);

  if (!ready) return <div className="splash">載入中…</div>;
  if (loadError || !store) {
    return (
      <div className="splash">
        <p>無法載入資料：{loadError || '沒有門市資料'}</p>
        <button className="btn" onClick={() => window.location.reload()}>
          重新整理
        </button>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="topbar no-print">
        <div className="brand">
          <img src={`${import.meta.env.BASE_URL}icon.svg`} alt="" width={28} height={28} />
          <span className="hide-sm">排班系統</span>
        </div>
        {stores.length > 1 ? (
          <select className="store-select" value={store.id} onChange={(e) => selectStore(Number(e.target.value))} aria-label="選擇門市">
            {stores.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="store-name">{store.name}</span>
        )}
        <nav className="topnav">
          {NAV.map((n) => (
            <a key={n.view} href={n.href} className={navView === n.view ? 'active' : ''}>
              <Icon name={n.icon} size={16} />
              {n.label}
            </a>
          ))}
        </nav>
        <span className="spacer" />
        {SYNC_AVAILABLE && <SyncButton />}
        {authRequired &&
          (canEdit ? (
            <button className="btn small ghost-light" onClick={logout} title="登出管理者">
              <Icon name="unlock" size={16} />
              <span className="hide-sm">管理者</span>
            </button>
          ) : (
            <button className="btn small ghost-light" onClick={() => setLoginOpen(true)}>
              <Icon name="lock" size={16} />
              <span>登入編輯</span>
            </button>
          ))}
      </header>

      <UpdateBanner />
      {SYNC_AVAILABLE && <SyncBanner />}
      <LocalNotice />

      {authRequired && !canEdit && (
        <div className="readonly-bar no-print">目前為檢視模式，登入管理者後才能修改班表。</div>
      )}

      <main key={store.id}>
        {route.view === 'week' && <WeekView date={route.date} openMetrics={route.metrics} />}
        {route.view === 'month' && <MonthView month={route.month} />}
        {route.view === 'auto' && <AutoView date={route.date} />}
        {route.view === 'employees' && <EmployeesView startAdding={route.startAdding} />}
        {route.view === 'calendar' && <AvailabilityView employeeId={route.employeeId} month={route.month} />}
        {route.view === 'settings' && <SettingsView section={route.section} onGuide={() => setGuideOpen(true)} />}
      </main>

      <nav className="bottomnav no-print">
        {NAV.map((n) => (
          <a key={n.view} href={n.href} className={navView === n.view ? 'active' : ''}>
            <Icon name={n.icon} size={22} />
            <span>{n.label}</span>
          </a>
        ))}
      </nav>

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>

      {guideOpen && <FirstUseGuide key={String(canEdit)} canEdit={canEdit} onClose={closeGuide} />}
      {loginOpen && <LoginDialog onClose={() => setLoginOpen(false)} />}
    </div>
  );
}

function LoginDialog({ onClose }: { onClose: () => void }) {
  const { login, notify } = useApp();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await login(password);
      notify('已登入，可以開始編輯');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="管理者登入"
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={submit} disabled={busy || !password}>
            登入
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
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
