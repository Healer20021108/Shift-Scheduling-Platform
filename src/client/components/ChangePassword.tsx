import { useEffect, useState } from 'react';
import { useApp } from '../context';
import { passwordError } from '../../shared/syncKey';
import { api } from '../api';

export function ServerPassword({ name }: { name: string }) {
  const [changing, setChanging] = useState(false);
  const [isPublic, setPublic] = useState(false);
  useEffect(() => {
    void api.options().then(opts => setPublic(opts.publicStores.includes(name))).catch(() => {});
  }, [name]);
  if (isPublic) return <p className="hint">這間門市未設密碼，任何能連線的人都能查看與編輯。請使用「切換門市」建立有密碼的獨立門市。</p>;
  return changing ? <ChangePassword change={api.changePassword} onDone={() => setChanging(false)} />
    : <button type="button" className="btn small" onClick={() => setChanging(true)}>更改門市密碼</button>;
}

export function ChangePassword({ onDone, change }: { onDone: () => void; change: (old: string, next: string) => Promise<void> }) {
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
      await change(old, next);
      notify('已更改密碼，其他裝置要用新密碼重新登入');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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
