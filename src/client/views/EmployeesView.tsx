import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { employeeLimits, MAX_CONSECUTIVE } from '../../shared/autoschedule';
import type { AutoRules, Employee } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { navigate } from '../hooks';
import { Empty, Icon, Modal } from '../components/ui';
import { PositionSelect } from '../components/PositionSelect';
import { PREFERENCE_HINT, PreferenceChip, PreferenceSegmented } from '../components/shiftPreference';
import { employeeInputs } from './employeeInputs';
import { EmployeesBulkEdit } from './EmployeesBulkEdit';

type Draft = Omit<Employee, 'id' | 'storeId' | 'sortOrder'> & { id?: number };

const blank = (position: string): Draft => ({
  code: '',
  nameZh: '',
  nameEn: '',
  hireDate: null,
  position,
  employmentType: 'PT',
  hourlyWage: null,
  active: true,
  skills: [],
  canOpen: true,
  canClose: true,
  minWeeklyHours: null,
  maxWeeklyHours: null,
  maxDaysPerWeek: null,
  shiftPreference: 'normal',
});

export function EmployeesView({ startAdding = false }: { startAdding?: boolean }) {
  const { store, allEmployees, reloadEmployees, reloadStores, canEdit, run } = useApp();
  const rules = store!.settings.auto;
  const [showInactive, setShowInactive] = useState(false);
  const [managing, setManaging] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const list = allEmployees.filter((e) => showInactive || e.active);
  const activeCount = allEmployees.filter((e) => e.active).length;
  const positions = store!.settings.positions;
  const formDraft = startAdding ? blank(positions.at(-1) ?? '') : draft;

  const closeForm = useCallback(() => {
    setDraft(null);
    if (startAdding) navigate('#/employees', true);
  }, [startAdding]);

  async function move(emp: Employee, dir: -1 | 1) {
    // 與畫面上相鄰的那位交換位置（隱藏的停用員工不影響）
    const other = list[list.indexOf(emp) + dir];
    if (!other) return;
    const ids = allEmployees.map((e) => e.id);
    const a = ids.indexOf(emp.id);
    const b = ids.indexOf(other.id);
    [ids[a], ids[b]] = [ids[b], ids[a]];
    await run(() => api.reorderEmployees(store!.id, ids));
    await reloadEmployees();
  }

  async function toggleActive(emp: Employee) {
    await run(() => api.updateEmployee({ ...emp, active: !emp.active }), emp.active ? '已停用，班表上不再顯示' : '已重新啟用');
    await reloadEmployees();
  }

  async function remove(emp: Employee) {
    if (!window.confirm(`確定要刪除 ${emp.nameZh || emp.nameEn}？\n這位員工所有的班表紀錄都會一起刪除，無法復原。\n（如果只是離職，建議用「停用」保留紀錄）`)) return;
    await run(() => api.deleteEmployee(emp.id), '已刪除');
    await run(() => Promise.all([reloadEmployees(), reloadStores()]));
  }

  if (bulk && canEdit) {
    return <EmployeesBulkEdit employees={list} onDone={() => setBulk(false)} />;
  }

  return (
    <div className="page narrow">
      <div className="toolbar">
        <h1 className="period">員工（{activeCount} 人）</h1>
        <div className="action-group">
          {activeCount < allEmployees.length && (
            <label className="check-inline">
              <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
              顯示已停用
            </label>
          )}
          {canEdit && list.length > 1 && !managing && (
            <button className="btn small" onClick={() => setBulk(true)} title="所有人的設定攤開在同一頁，改完一次儲存">
              <Icon name="users" size={15} /> 大量編輯
            </button>
          )}
          {canEdit && (list.length > 0 || managing) && (
            <button className="btn small" onClick={() => setManaging(!managing)} aria-expanded={managing}>
              {managing ? '完成管理' : '管理名單'}
            </button>
          )}
          {canEdit && (
            <button className="btn primary small" onClick={() => setDraft(blank(positions.at(-1) ?? ''))}>
              <Icon name="plus" size={16} /> 新增員工
            </button>
          )}
        </div>
      </div>

      {canEdit && list.length > 0 && (
        <div className="toolbar">
          {managing ? (
            <p className="hint">箭頭可調整班表順序。離職時選「停用」可保留班表紀錄。</p>
          ) : (
            <>
              <p className="hint">預設每天都能上班。有休假或時段限制時，再填「可上班月曆」。</p>
              {activeCount > 0 && (
                <a className="btn small" href="#/auto">
                  <Icon name="spark" size={15} /> 前往自動排班
                </a>
              )}
            </>
          )}
        </div>
      )}
      {list.length === 0 ? (
        <Empty>{canEdit ? '按「新增員工」，只需填寫姓名即可加入。' : '還沒有啟用的員工。'}</Empty>
      ) : (
        <ul className="emp-list">
          {list.map((emp, idx) => (
            <li key={emp.id} className={`card emp-row${emp.active ? '' : ' inactive'}`}>
              <div className="er-main">
                <div className="emp-name">
                  {emp.nameZh || emp.nameEn}
                  {emp.nameZh && emp.nameEn && <span> {emp.nameEn}</span>}
                  <span className="badge">{emp.employmentType === 'FT' ? '正職' : '兼職'}</span>
                  {!emp.active && <span className="badge muted">已停用</span>}
                </div>
                {(managing || !canEdit) && (
                  <div className="emp-sub chip-wrap">
                    {[emp.position, emp.code && `#${emp.code}`, emp.hireDate && `到職 ${emp.hireDate}`, emp.hourlyWage !== null && `時薪 $${emp.hourlyWage}`]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                )}
                <EmployeeRules emp={emp} rules={rules} />
              </div>
              <div className="er-actions">
                {canEdit && managing && (
                  <>
                    <button className="icon-btn" onClick={() => move(emp, -1)} disabled={idx === 0} aria-label="往上移">
                      <Icon name="up" />
                    </button>
                    <button className="icon-btn" onClick={() => move(emp, 1)} disabled={idx === list.length - 1} aria-label="往下移">
                      <Icon name="down" />
                    </button>
                  </>
                )}
                <a className="btn small" href={`#/calendar/${emp.id}`}>
                  <Icon name="month" size={15} /> 可上班月曆
                </a>
                {canEdit && (
                  <button className="btn small" onClick={() => setDraft({ ...emp })}>
                    編輯
                  </button>
                )}
                {canEdit && managing && (
                  <>
                    <button className="btn small" onClick={() => toggleActive(emp)}>
                      {emp.active ? '停用' : '啟用'}
                    </button>
                    <button className="btn small danger-ghost" onClick={() => remove(emp)}>
                      刪除
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {canEdit && formDraft && (
        <EmployeeForm
          draft={formDraft}
          positions={positions}
          onClose={closeForm}
          onSaved={async () => {
            closeForm();
            await reloadEmployees();
          }}
        />
      )}
    </div>
  );
}

function EmployeeRules({ emp, rules }: { emp: Employee; rules: AutoRules }) {
  const lim = employeeLimits(emp, rules);
  return (
    <div className="emp-rules">
      {!lim.maxDays || !lim.maxHours ? (
        <span className="chip chip-no">不自動排班</span>
      ) : (
        <span className="chip">
          每週 {lim.minHours === lim.maxHours ? '' : lim.minHours ? `${lim.minHours}–` : '≤ '}
          {lim.maxHours} 小時 · 最多 {Math.min(lim.maxDays, MAX_CONSECUTIVE)} 天
        </span>
      )}
      {!!lim.maxDays && !!lim.maxHours && <PreferenceChip value={emp.shiftPreference} />}
      {emp.skills.map((s) => (
        <span key={s} className="chip chip-skill chip-wrap">
          {s}
        </span>
      ))}
      {!emp.canOpen && <span className="chip chip-no">不開店</span>}
      {!emp.canClose && <span className="chip chip-no">不收店</span>}
    </div>
  );
}

function NumberField({
  label, value, onChange, placeholder, error, integer,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  error?: string;
  integer?: boolean;
}) {
  const id = useId();
  return (
    <label className="field">
      <span>{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode={integer ? 'numeric' : 'decimal'}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={!!error}
        aria-describedby={error ? id : undefined}
      />
      {error && <small className="error-text" role="alert" id={id}>{error}</small>}
    </label>
  );
}

function AbilityButton({ label, selected, onToggle }: { label: string; selected: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="chip-btn" aria-pressed={selected} onClick={onToggle}>
      <Icon name={selected ? 'check' : 'plus'} size={15} />
      {label}
    </button>
  );
}

function EmployeeForm({ draft, positions, onClose, onSaved }: { draft: Draft; positions: string[]; onClose: () => void; onSaved: () => void }) {
  const { store, run } = useApp();
  const settings = store!.settings;
  const rules = settings.auto;
  const formId = useId();
  const abilitiesId = useId();
  const preferenceId = useId();
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => nameInput.current?.focus(), []);
  // 編輯舊資料時固定欄位，不因清空姓名而切換到另一個名字。
  const primaryName = !draft.nameZh && draft.nameEn ? 'nameEn' : 'nameZh';
  const otherName = primaryName === 'nameEn' ? 'nameZh' : 'nameEn';
  const [d, setD] = useState<Draft>(draft);
  const [positionEdited, setPositionEdited] = useState(false);
  const [wage, setWage] = useState(draft.hourlyWage?.toString() ?? '');
  const [minH, setMinH] = useState(draft.minWeeklyHours?.toString() ?? '');
  const [maxH, setMaxH] = useState(draft.maxWeeklyHours?.toString() ?? '');
  const [maxD, setMaxD] = useState(draft.maxDaysPerWeek?.toString() ?? '');
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const [saving, setSaving] = useState(false);
  const { values, errors, hint } = employeeInputs({ wage, minH, maxH, maxD }, d.employmentType, settings);
  const valid = !!values && Boolean(d.nameZh.trim() || d.nameEn.trim());
  const ft = d.employmentType === 'FT';
  const position = !d.id && !positionEdited && ft && d.position === 'PT時薪人員' && positions.includes('正職人員')
    ? '正職人員'
    : d.position;
  const shifts = d.canOpen
    ? d.canClose ? '可開店、收店' : '可開店，不可收店'
    : d.canClose ? '可收店，不可開店' : '不可開店或收店';

  async function save() {
    if (!valid || saving || !values) return;
    setSaving(true);
    const body = { ...d, position, ...values };
    const ok = d.id
      ? await run(() => api.updateEmployee({ ...body, id: d.id! }), '已儲存')
      : await run(() => api.createEmployee(store!.id, body), '已新增');
    if (ok) onSaved();
    else setSaving(false);
  }

  return (
    <Modal
      title={d.id ? '編輯員工' : '新增員工'}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" type="submit" form={formId} disabled={!valid || saving}>
            {saving ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      <form
        id={formId}
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="field-row">
          <label className="field grow">
            <span>姓名</span>
            <input
              ref={nameInput}
              value={d[primaryName]}
              onChange={(e) => set(primaryName, e.target.value)}
              placeholder="中文或英文"
              maxLength={30}
              required={!d[otherName].trim()}
            />
          </label>
          <label className="field">
            <span>類型</span>
            <select value={d.employmentType} onChange={(e) => set('employmentType', e.target.value as Draft['employmentType'])}>
              <option value="PT">兼職（PT）</option>
              <option value="FT">正職（FT）</option>
            </select>
          </label>
        </div>
        {hint && <div className="hint" aria-live="polite">{hint}{shifts}。</div>}
        <details className="advanced-settings">
          <summary>
            進階設定
            {values ? (
              <small>排班能力、班多／班少、工時、職級、時薪與其他資料</small>
            ) : (
              <small className="error-text" role="alert">{Object.values(errors)[0]}</small>
            )}
          </summary>
          <div className="form">
            <div className="field">
              <span id={abilitiesId}>排班能力（可複選）</span>
              <div className="chip-row employee-abilities" role="group" aria-labelledby={abilitiesId}>
                <AbilityButton label="可以開店" selected={d.canOpen} onToggle={() => set('canOpen', !d.canOpen)} />
                <AbilityButton label="可以收店" selected={d.canClose} onToggle={() => set('canClose', !d.canClose)} />
                {[...new Set([...settings.skills, ...draft.skills])].map((sk) => {
                  const on = d.skills.includes(sk);
                  const label = sk === '可以開店' || sk === '可以收店' ? `${sk}（自訂）` : sk;
                  return (
                    <AbilityButton
                      key={sk}
                      label={settings.skills.includes(sk) ? label : `${label}（門市已移除）`}
                      selected={on}
                      onToggle={() => set('skills', on ? d.skills.filter((x) => x !== sk) : [...d.skills, sk])}
                    />
                  );
                })}
              </div>
              {settings.skills.length === 0 && <small className="hint">可在「設定」新增其他能力項目。</small>}
            </div>
            <div className="field">
              <span id={preferenceId}>自動排班的排班量</span>
              <div role="group" aria-labelledby={preferenceId}>
                <PreferenceSegmented value={d.shiftPreference} onChange={(v) => set('shiftPreference', v)} />
              </div>
              <small className="hint">{PREFERENCE_HINT[d.shiftPreference]}</small>
            </div>
            <div className="hint">工時留白會沿用門市預設，計算時已扣除休息時間。</div>
            <div className="field-row">
              <NumberField label="每週最低工時" value={minH} onChange={setMinH} error={errors.minH} placeholder={`預設 ${ft ? rules.ftMinHours : 0}`} />
              <NumberField label="每週最高工時" value={maxH} onChange={setMaxH} error={errors.maxH} placeholder={`預設 ${ft ? rules.ftMaxHours : rules.ptMaxHours}`} />
              <NumberField label="每週最多天數" value={maxD} onChange={setMaxD} error={errors.maxD} placeholder={`預設 ${rules.maxDaysPerWeek}`} integer />
            </div>
            <h3 className="form-section">員工資料</h3>
            <div className="field-row">
              <label className="field grow">
                <span>{otherName === 'nameEn' ? '英文名' : '中文姓名'}</span>
                <input value={d[otherName]} onChange={(e) => set(otherName, e.target.value)} maxLength={30} />
              </label>
              <label className="field grow">
                <span>員工編號</span>
                <input value={d.code} onChange={(e) => set('code', e.target.value)} maxLength={30} />
              </label>
              <label className="field grow">
                <span>職級</span>
                <PositionSelect
                  value={position}
                  positions={positions}
                  onChange={(v) => {
                    setPositionEdited(true);
                    set('position', v);
                  }}
                />
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>到職日</span>
                <input type="date" value={d.hireDate ?? ''} onChange={(e) => set('hireDate', e.target.value || null)} />
              </label>
              <NumberField label="時薪" value={wage} onChange={setWage} error={errors.wage} placeholder="選填" />
            </div>
          </div>
        </details>
      </form>
    </Modal>
  );
}
