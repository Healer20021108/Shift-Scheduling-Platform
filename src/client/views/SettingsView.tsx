import { useEffect, useState } from 'react';
import { settingsIssue } from '../../shared/settings';
import { ServerPassword } from '../components/ChangePassword';
import { SettingNumber } from '../components/SettingNumber';
import { DemandSummary } from '../components/DemandSummary';
import { BusinessHoursEditor } from '../components/BusinessHoursEditor';
import { navigate } from '../hooks';
import type { Store, StoreSettings } from '../../shared/types';
import { currentName, storeLogin } from '../StoreAccess';
import { api } from '../api';
import { useApp } from '../context';
import { Icon, Modal, Segmented, TimeSelect } from '../components/ui';
import { preparePairs, type PairDrafts } from '../components/employeePairs';
import { AutoRulesEditor } from '../components/AutoRulesEditor';
import { SpecialDaysCard } from '../components/specialDays';
import { LegacyCard, LocalDataCard, LOCAL_MODE, SYNC_AVAILABLE, SyncCard } from '@local';

const lines = (s: string) =>
  s
    .split(/[\n,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);

function reveal(section: string) {
  const target = document.getElementById(section);
  if (!target) return;
  const panel = target.closest('details');
  if (panel) panel.open = true;
  const invalid = target.querySelector<HTMLElement>('[aria-invalid="true"]');
  const focus = invalid ?? target.querySelector<HTMLElement>('summary, input, select');
  focus?.focus({ preventScroll: true });
  (invalid ?? target).scrollIntoView({ block: invalid ? 'center' : 'start' });
}

export function SettingsView({ section, onGuide }: { onGuide: () => void; section?: 'auto-rules' | 'special-days' | 'data' }) {
  const { store, stores, canEdit, run, replaceStore, reloadStores, selectStore, timeFormat, setTimeFormat, allEmployees, employees, notify } = useApp();
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (section) reveal(section);
  }, [section]);

  const [name, setName] = useState(store!.name);
  const [s, setS] = useState<StoreSettings>(store!.settings);
  const [pairDrafts, setPairDrafts] = useState<PairDrafts>({});
  const [tagsText, setTagsText] = useState(store!.settings.tags.join('\n'));
  const [posText, setPosText] = useState(store!.settings.positions.join('\n'));
  const [skillText, setSkillText] = useState(store!.settings.skills.join('\n'));

  useEffect(() => {
    setName(store!.name);
    setS(store!.settings);
    setPairDrafts({});
    setTagsText(store!.settings.tags.join('\n'));
    setPosText(store!.settings.positions.join('\n'));
    setSkillText(store!.settings.skills.join('\n'));
  }, [store]);

  const set = <K extends keyof StoreSettings>(k: K, v: StoreSettings[K]) => setS({ ...s, [k]: v });
  const numInput = (k: 'laborPctTarget' | 'avgWage' | 'minStaff' | 'ftMonthlyHours' | 'ftMonthlyOffDays' | 'breakThreshold' | 'breakLength') => (
    <SettingNumber value={s[k]} onChange={(v) => set(k, v)} integer={k === 'minStaff' || k === 'ftMonthlyOffDays'} />
  );

  const pairs = preparePairs(s.auto, pairDrafts);
  const settings = { ...s, auto: pairs.auto, tags: lines(tagsText), positions: lines(posText), skills: lines(skillText) };
  const pairError = Object.values(pairs.errors)[0];
  const issue = settingsIssue(settings);
  const error = issue?.message ?? pairError;
  const dirty = !!pairError || name !== store!.name || JSON.stringify(settings) !== JSON.stringify(store!.settings);
  const [saving, setSaving] = useState(false);

  async function save(continueTo?: string) {
    if (error) return notify(error, 'error');
    if (saving) return;
    if (dirty || !continueTo) {
      setSaving(true);
      const next: Store = { ...store!, name: name.trim() || store!.name, settings };
      const saved = await run(() => api.updateStore(next), '設定已儲存');
      setSaving(false);
      if (!saved) return;
      replaceStore(saved);
    }
    if (continueTo) navigate(continueTo);
  }

  async function addStore(newName: string, copy: boolean) {
    if (saving) return;
    setSaving(true);
    await run(async () => {
      const created = await api.createStore(newName, copy ? settings : undefined);
      setAdding(false);
      await reloadStores();
      if (section) navigate('#/settings', true);
      selectStore(created.id);
    }, '已新增門市');
    setSaving(false);
  }

  async function removeStore() {
    if (!window.confirm(`確定要刪除「${store!.name}」？\n此門市的員工與所有班表都會一起刪除，無法復原。`)) return;
    const ok = await run(() => api.deleteStore(store!.id).then(() => true), '已刪除門市');
    if (ok) await reloadStores();
  }

  return (
    <div className="page narrow settings">
      <div className="toolbar settings-save">
        <h1 className="period">設定</h1>
        <button type="button" className="btn small" onClick={onGuide}>新手導覽</button>
        {canEdit && dirty && <small className="muted">尚未儲存</small>}
        {canEdit && (
          <button className="btn primary" disabled={saving || !!error} onClick={() => save()}>
            儲存設定
          </button>
        )}
        {error && (
          <div className="settings-error" role="alert">
            {error}
            <button className="btn small" onClick={() => reveal(issue?.section ?? 'employee-pairs')}>前往修正</button>
          </div>
        )}
      </div>

      <fieldset className="plain" disabled={!canEdit || saving}>
        <section className="card store-basics" id="basic">
          <div className="toolbar">
            <h2>門市基本設定</h2>
            {!LOCAL_MODE && currentName() && <ServerPassword name={store!.name} />}
            {canEdit && !storeLogin && (
              <button className="btn small" onClick={() => setAdding(true)}>
                <Icon name="plus" size={15} /> 新增門市
              </button>
            )}
          </div>
          <div className="store-fields">
            <label className="field">
              <span>門市名稱{currentName() && '（固定）'}</span>
              <input readOnly={!!currentName()} maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="field">
              <span>每時段最少人數</span>
              {numInput('minStaff')}
            </label>
          </div>
          <BusinessHoursEditor hours={s.businessHours} onChange={(hours) => set('businessHours', hours)} fmt={timeFormat} canEdit={canEdit} />
          {canEdit && (
            <div className="toolbar">
              <p className="hint">{employees.length ? `已有 ${employees.length} 位員工，可直接試排。` : '只需姓名即可加入員工。'}</p>
              <button className="btn" disabled={!!error} onClick={() => save(employees.length ? '#/auto' : '#/employees/new')}>
                {dirty ? '儲存並' : ''}{employees.length ? '前往排班' : '新增員工'} <Icon name="right" size={16} />
              </button>
            </div>
          )}
        </section>
      </fieldset>

      <h2 className="settings-group">進階設定</h2>
      <div className="settings-list">
        <details className="advanced-settings" id="auto-rules">
          <summary>自動排班規則<small>開收店、尖峰人力、工時上限、員工搭配</small></summary>
          <fieldset className="plain" disabled={!canEdit || saving}>
            <AutoRulesEditor
              rules={s.auto}
              onChange={(auto) => set('auto', auto)}
              pairs={pairs}
              onDraftChange={(key, value) => setPairDrafts((current) => ({ ...current, [key]: value }))}
              skills={settings.skills}
              closed={s.businessHours.map((h) => h.closed)}
              employees={allEmployees}
              fmt={timeFormat}
            />
            {!error && <DemandSummary settings={settings} employees={employees} fmt={timeFormat} />}
          </fieldset>
        </details>
        <details className="advanced-settings" id="special-days">
          <summary>節日與特殊日<small>節日標記、活動期間加派人手</small></summary>
          <SpecialDaysCard />
        </details>
        <details className="advanced-settings" id="costs">
          <summary>工時與成本<small>休息時間、正職月工時與休假、時薪</small></summary>
          <fieldset className="plain" disabled={!canEdit || saving}>
            <section className="card">
              <h2>人力成本</h2>
              <div className="field-row">
                <label className="field">
                  <span>人力成本目標（%）</span>
                  {numInput('laborPctTarget')}
                </label>
                <label className="field">
                  <span>平均時薪</span>
                  {numInput('avgWage')}
                </label>
              </div>
              <p className="hint">目標排班時數 = 預估週營業額 × 人力成本目標 ÷ 平均時薪；生產力 = 營業額 ÷ 工時。</p>
            </section>

            <section className="card">
              <h2>工時規則</h2>
              <p className="hint">等於門檻時不扣休息。0.25 小時是 15 分鐘，0.5 小時是 30 分鐘。</p>
              <div className="field-row">
                <label className="field">
                  <span>班別超過幾小時扣休息</span>
                  {numInput('breakThreshold')}
                </label>
                <label className="field">
                  <span>休息時數</span>
                  {numInput('breakLength')}
                </label>
              </div>
              <div className="field-row">
                <label className="field">
                  <span>正職每月工時（預設）</span>
                  {numInput('ftMonthlyHours')}
                </label>
                <label className="field">
                  <span>正職每月休假天數（預設）</span>
                  {numInput('ftMonthlyOffDays')}
                </label>
              </div>
            </section>
          </fieldset>
        </details>
        <details className="advanced-settings" id="templates">
          <summary>班別與能力<small>常用班別、標記、職級、能力項目</small></summary>
          <fieldset className="plain" disabled={!canEdit || saving}>
            <section className="card">
              <h2>常用班別</h2>
              <div className="template-list">
                {s.templates.map((t, i) => (
                  <div key={i} className="template-row">
                    <input
                      value={t.name}
                      maxLength={20}
                      aria-label="班別名稱"
                      onChange={(e) => set('templates', s.templates.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                      disabled={!canEdit}
                    />
                    <TimeSelect
                      label="上班" step={0.25}
                      value={t.start}
                      fmt={timeFormat}
                      onChange={(v) => set('templates', s.templates.map((x, j) => (j === i ? { ...x, start: v } : x)))}
                    />
                    <span>–</span>
                    <TimeSelect
                      label="下班" step={0.25}
                      value={t.end}
                      fmt={timeFormat}
                      to={30}
                      onChange={(v) => set('templates', s.templates.map((x, j) => (j === i ? { ...x, end: v } : x)))}
                    />
                    {canEdit && (
                      <button className="icon-btn" onClick={() => set('templates', s.templates.filter((_, j) => j !== i))} aria-label="刪除班別">
                        <Icon name="close" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {canEdit && (
                <button className="btn small" onClick={() => set('templates', [...s.templates, { name: '新班別', start: 10, end: 18.5 }])}>
                  <Icon name="plus" size={16} /> 新增班別
                </button>
              )}
            </section>

            <section className="card three-col">
              <label className="field">
                <span>班別標記（一行一個）</span>
                <textarea rows={6} value={tagsText} onChange={(e) => setTagsText(e.target.value)} disabled={!canEdit} />
              </label>
              <label className="field">
                <span>職級（一行一個，越上面越資深）</span>
                <textarea rows={6} value={posText} onChange={(e) => setPosText(e.target.value)} disabled={!canEdit} />
              </label>
              <label className="field">
                <span>能力項目（一行一個，例如 值班、清帳）</span>
                <textarea rows={6} value={skillText} onChange={(e) => setSkillText(e.target.value)} disabled={!canEdit} />
              </label>
            </section>
          </fieldset>
        </details>
        <details className="advanced-settings">
          <summary>顯示與管理<small>時間格式{canEdit && stores.length > 1 && '、刪除門市'}</small></summary>
          <section className="card">
            <h2>顯示</h2>
            <div className="field inline">
              <span>時間格式</span>
              <Segmented
                small
                value={timeFormat}
                onChange={setTimeFormat}
                options={[
                  { value: 'decimal', label: '9.5 / 17.5' },
                  { value: 'clock', label: '09:30 / 17:30' },
                ]}
              />
            </div>
            <p className="hint">只影響這台裝置的顯示方式。</p>
          </section>
          {canEdit && stores.length > 1 && (
            <section className="card">
              <h2>門市管理</h2>
              <button className="btn small danger-ghost" disabled={saving} onClick={removeStore}>刪除此門市</button>
            </section>
          )}
        </details>
        {LOCAL_MODE && (
          <details className="advanced-settings" id="data" open={SYNC_AVAILABLE || undefined}>
            <summary>資料與備份<small>{SYNC_AVAILABLE ? '雲端同步、' : ''}下載備份、還原或清除本機資料</small></summary>
            {SYNC_AVAILABLE && <SyncCard />}
            {SYNC_AVAILABLE && !currentName() && <LegacyCard />}
            <LocalDataCard />
          </details>
        )}
      </div>

      {canEdit && dirty && (
        <div className="btn-row end">
          <button className="btn primary" disabled={saving || !!error} onClick={() => save()}>儲存設定</button>
        </div>
      )}
      {canEdit && adding && (
        <NewStoreModal dirty={dirty} busy={saving} invalid={!!error} onClose={() => setAdding(false)} onCreate={addStore} />
      )}
    </div>
  );
}

function NewStoreModal({ dirty, busy, invalid, onClose, onCreate }: {
  dirty: boolean;
  busy: boolean;
  invalid: boolean;
  onClose: () => void;
  onCreate: (name: string, copy: boolean) => void;
}) {
  const [name, setName] = useState('');
  const [copy, setCopy] = useState(false);
  const disabled = busy || !name.trim() || (copy && invalid);
  return (
    <Modal title="新增門市" onClose={onClose}>
      <form className="form" onSubmit={(e) => { e.preventDefault(); if (!disabled) onCreate(name.trim(), copy); }}>
        <label className="field">
          <span>新門市名稱</span>
          <input maxLength={50} value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label className="check-inline">
          <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
          複製目前門市的設定
        </label>
        <p className="hint">{copy ? '只複製門市設定，不複製員工、搭配或班表。' : '新門市會使用系統預設值，之後都能調整。'}</p>
        {dirty && <p className="error-text">建立後會切換到新門市，目前門市尚未儲存的變更會遺失。</p>}
        {copy && invalid && <p className="error-text">複製前請先修正目前的設定。</p>}
        <div className="btn-row end">
          <button type="button" className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={disabled}>建立門市</button>
        </div>
      </form>
    </Modal>
  );
}
