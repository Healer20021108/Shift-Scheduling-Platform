import { useEffect, useState } from 'react';
import { settingsError } from '../../shared/settings';
import { SettingNumber } from '../components/SettingNumber';
import { DemandSummary } from '../components/DemandSummary';
import { WEEKDAY_ZH } from '../../shared/dates';
import type { Store, StoreSettings } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { Icon, Segmented, TimeSelect } from '../components/ui';
import { preparePairs, type PairDrafts } from '../components/employeePairs';
import { AutoRulesEditor } from '../components/AutoRulesEditor';
import { SpecialDaysCard } from '../components/specialDays';
import { LocalDataCard } from '@local';

const lines = (s: string) =>
  s
    .split(/[\n,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);

export function SettingsView() {
  const { store, stores, canEdit, authRequired, run, replaceStore, reloadStores, selectStore, timeFormat, setTimeFormat, logout, allEmployees, employees, notify } = useApp();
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
  const error = settingsError(settings) ?? pairError;
  const dirty = !!pairError || name !== store!.name || JSON.stringify(settings) !== JSON.stringify(store!.settings);
  const [saving, setSaving] = useState(false);

  function copyHours(source: number, end: number) {
    const h = s.businessHours[source];
    set('businessHours', s.businessHours.map((x, i) =>
      i > source && i <= end && !x.closed ? { ...x, open: h.open, close: h.close } : x,
    ));
  }

  async function save() {
    if (error) return notify(error, 'error');
    if (saving) return;
    setSaving(true);
    const next: Store = { ...store!, name: name.trim() || store!.name, settings };
    const saved = await run(() => api.updateStore(next), '設定已儲存');
    setSaving(false);
    if (saved) replaceStore(saved);
  }

  async function addStore() {
    if (error) return notify(error, 'error');
    const n = window.prompt(dirty
      ? '新門市名稱（會複製目前填寫的設定，原門市未儲存的變更將不保留）'
      : '新門市名稱（會複製門市設定，不複製員工或搭配）');
    if (!n?.trim()) return;
    const created = await run(() => api.createStore(n.trim(), settings), '已新增門市');
    if (created) {
      await reloadStores();
      selectStore(created.id);
    }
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
        {canEdit && dirty && <small className="muted">尚未儲存</small>}
        {canEdit && (
          <button className="btn primary" disabled={saving || !!error} onClick={save}>
            儲存設定
          </button>
        )}
        {error && <span className="settings-error" role="alert">{error}</span>}
      </div>

      <LocalDataCard />

      <section className="card">
        <h2>門市</h2>
        <div className="field-row">
          <label className="field grow">
            <span>門市名稱</span>
            <input maxLength={50} value={name} onChange={(e) => setName(e.target.value)} disabled={!canEdit} />
          </label>
        </div>
        {canEdit && (
          <div className="btn-row">
            <button className="btn small" onClick={addStore}>
              <Icon name="plus" size={16} /> 新增其他門市
            </button>
            {stores.length > 1 && (
              <button className="btn small danger-ghost" onClick={removeStore}>
                刪除此門市
              </button>
            )}
          </div>
        )}
      </section>

      <fieldset className="plain" disabled={!canEdit || saving}>
      <section className="card">
        <h2>營業時間</h2>
        <p className="hint">跨日請選 24:00 以後，例如 25:30 代表隔天 01:30。複製時間會保留公休。</p>
        {canEdit && <div className="btn-row">
          <button className="btn small" disabled={s.businessHours[0].closed} onClick={() => copyHours(0, 4)}>週一時間套用至週二～五</button>
          <button className="btn small" disabled={s.businessHours[5].closed} onClick={() => copyHours(5, 6)}>週六時間套用至週日</button>
        </div>}
        <div className="hours-grid">
          {s.businessHours.map((h, i) => (
            <div key={i} className="hours-row">
              <b>星期{WEEKDAY_ZH[i]}</b>
              <TimeSelect
                label={`星期${WEEKDAY_ZH[i]}開店`}
                value={h.open}
                fmt={timeFormat}
                onChange={(v) => set('businessHours', s.businessHours.map((x, j) => (j === i ? { ...x, open: v } : x)))}
              />
              <span>–</span>
              <TimeSelect
                label={`星期${WEEKDAY_ZH[i]}打烊`}
                value={h.close}
                fmt={timeFormat}
                to={30}
                onChange={(v) => set('businessHours', s.businessHours.map((x, j) => (j === i ? { ...x, close: v } : x)))}
              />
              <label className="check-inline">
                <input
                  type="checkbox"
                  checked={h.closed}
                  onChange={(e) => set('businessHours', s.businessHours.map((x, j) => (j === i ? { ...x, closed: e.target.checked } : x)))}
                  disabled={!canEdit}
                />
                公休
              </label>
            </div>
          ))}
        </div>
        <label className="field inline">
          <span>每個時段最少人力</span>
          {numInput('minStaff')}
          <small className="muted">人（低於此數會在「人力分布」標紅）</small>
        </label>
      </section>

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

      <h2 className="settings-group" id="auto-rules">
        自動排班規則
      </h2>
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

      <SpecialDaysCard />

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

      {authRequired && canEdit && (
        <section className="card">
          <h2>帳號</h2>
          <button className="btn" onClick={logout}>
            登出管理者
          </button>
        </section>
      )}

      {canEdit && (
        <div className="btn-row end">
          <button className="btn primary" disabled={saving || !!error} onClick={save}>
            儲存設定
          </button>
        </div>
      )}
    </div>
  );
}
