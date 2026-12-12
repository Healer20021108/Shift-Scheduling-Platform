import { useId, useState } from 'react';
import { employeeLimits, MAX_CONSECUTIVE } from '../../shared/autoschedule';
import type { AutoRules, Employee } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { Empty, Icon, Modal } from '../components/ui';
import { employeeInputs } from './employeeInputs';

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
});

export function EmployeesView() {
  const { store, allEmployees, reloadEmployees, reloadStores, canEdit, run } = useApp();
  const rules = store!.settings.auto;
  const [showInactive, setShowInactive] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const list = allEmployees.filter((e) => showInactive || e.active);
  const positions = store!.settings.positions;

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

  return (
    <div className="page narrow">
      <div className="toolbar">
        <h1 className="period">員工（{allEmployees.filter((e) => e.active).length} 人）</h1>
        <div className="action-group">
          <label className="check-inline">
            <input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} />
            顯示已停用
          </label>
          {canEdit && (
            <button className="btn primary small" onClick={() => setDraft(blank(positions[positions.length - 1] ?? ''))}>
              <Icon name="plus" size={16} /> 新增員工
            </button>
          )}
        </div>
      </div>

      {list.length === 0 ? (
        <Empty>{canEdit ? '還沒有員工，按「新增員工」開始。' : '還沒有員工。'}</Empty>
      ) : (
        <ul className="emp-list">
          {list.map((emp, idx) => (
            <li key={emp.id} className={`card emp-row${emp.active ? '' : ' inactive'}`}>
              <div className="er-main">
                <div className="emp-name">
                  {emp.nameZh || emp.nameEn}
                  {emp.nameZh && emp.nameEn && <span> {emp.nameEn}</span>}
                  {emp.employmentType === 'FT' && <span className="badge">正職</span>}
                  {!emp.active && <span className="badge muted">已停用</span>}
                </div>
                <div className="emp-sub">
                  {[emp.position, emp.code && `#${emp.code}`, emp.hireDate && `到職 ${emp.hireDate}`, emp.hourlyWage !== null && `時薪 $${emp.hourlyWage}`]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <EmployeeRules emp={emp} rules={rules} />
              </div>
              <div className="er-actions">
                {canEdit && (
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
                  <>
                    <button className="btn small" onClick={() => setDraft({ ...emp })}>
                      編輯
                    </button>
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
      <p className="hint">班表上的員工順序與這裡相同，可用箭頭調整。</p>

      {draft && (
        <EmployeeForm
          draft={draft}
          positions={positions}
          onClose={() => setDraft(null)}
          onSaved={async () => {
            setDraft(null);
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
      {emp.skills.map((s) => (
        <span key={s} className="chip chip-skill">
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
  const abilitiesId = useId();
  const [d, setD] = useState<Draft>(draft);
  const [wage, setWage] = useState(draft.hourlyWage?.toString() ?? '');
  const [minH, setMinH] = useState(draft.minWeeklyHours?.toString() ?? '');
  const [maxH, setMaxH] = useState(draft.maxWeeklyHours?.toString() ?? '');
  const [maxD, setMaxD] = useState(draft.maxDaysPerWeek?.toString() ?? '');
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const [saving, setSaving] = useState(false);
  const { values, errors, hint } = employeeInputs({ wage, minH, maxH, maxD }, d.employmentType, settings);
  const valid = !!values && Boolean(d.nameZh.trim() || d.nameEn.trim());
  const ft = d.employmentType === 'FT';

  async function save() {
    if (!valid || saving || !values) return;
    setSaving(true);
    const body = { ...d, ...values };
    const ok = d.id
      ? await run(() => api.updateEmployee({ ...body, id: d.id! }), '已儲存')
      : await run(() => api.createEmployee(store!.id, body), '已新增');
    if (ok) onSaved();
    else setSaving(false);
  }

  return (
    <Modal
      wide
      title={d.id ? '編輯員工' : '新增員工'}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={!valid || saving}>
            {saving ? '儲存中…' : '儲存'}
          </button>
        </>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <div className="field-row">
          <label className="field grow">
            <span>中文姓名</span>
            <input value={d.nameZh} onChange={(e) => set('nameZh', e.target.value)} maxLength={30} autoFocus />
          </label>
          <label className="field grow">
            <span>英文名</span>
            <input value={d.nameEn} onChange={(e) => set('nameEn', e.target.value)} maxLength={30} />
          </label>
          <label className="field grow">
            <span>員工編號</span>
            <input value={d.code} onChange={(e) => set('code', e.target.value)} maxLength={30} />
          </label>
        </div>
        <div className="field-row">
          <label className="field grow">
            <span>職級</span>
            <input value={d.position} onChange={(e) => set('position', e.target.value)} list="position-list" maxLength={30} />
            <datalist id="position-list">
              {positions.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
          <label className="field">
            <span>類型</span>
            <select value={d.employmentType} onChange={(e) => set('employmentType', e.target.value as Draft['employmentType'])}>
              <option value="PT">兼職（PT）</option>
              <option value="FT">正職（FT）</option>
            </select>
          </label>
          <label className="field">
            <span>到職日</span>
            <input type="date" value={d.hireDate ?? ''} onChange={(e) => set('hireDate', e.target.value || null)} />
          </label>
          <NumberField label="時薪" value={wage} onChange={setWage} error={errors.wage} placeholder="選填" />
        </div>

        <h3 className="form-section">自動排班</h3>
        <p className="hint">留白沿用門市預設，填入數字可單獨設定。每週工時已扣除休息時間。</p>
        <div className="field-row">
          <NumberField label="每週最低工時" value={minH} onChange={setMinH} error={errors.minH} placeholder={`預設 ${ft ? rules.ftMinHours : 0}`} />
          <NumberField label="每週最高工時" value={maxH} onChange={setMaxH} error={errors.maxH} placeholder={`預設 ${ft ? rules.ftMaxHours : rules.ptMaxHours}`} />
          <NumberField label="每週最多天數" value={maxD} onChange={setMaxD} error={errors.maxD} placeholder={`預設 ${rules.maxDaysPerWeek}`} integer />
        </div>
        {hint && <p className="hint" aria-live="polite">{hint}</p>}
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

        <p className="hint">
          每天可以上班的時間請在員工列表按「可上班月曆」填寫，可以提前填好幾週後的。
        </p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
