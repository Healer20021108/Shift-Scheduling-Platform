import { useState } from 'react';
import { employeeLimits } from '../../shared/autoschedule';
import { WEEKDAY_ZH } from '../../shared/dates';
import type { TimeFormat } from '../../shared/time';
import { ALL_DAY, type AutoRules, type DayAvailability, type Employee } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { AvailabilityInput, availabilityText } from '../components/availability';
import { Empty, Icon, Modal } from '../components/ui';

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
  availability: null,
});

export function EmployeesView() {
  const { store, allEmployees, reloadEmployees, canEdit, run, timeFormat } = useApp();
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
    await reloadEmployees();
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
                  {[emp.position, emp.code && `#${emp.code}`, emp.hireDate && `到職 ${emp.hireDate}`, emp.hourlyWage && `時薪 $${emp.hourlyWage}`]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <EmployeeRules emp={emp} rules={rules} fmt={timeFormat} />
              </div>
              {canEdit && (
                <div className="er-actions">
                  <button className="icon-btn" onClick={() => move(emp, -1)} disabled={idx === 0} aria-label="往上移">
                    <Icon name="up" />
                  </button>
                  <button className="icon-btn" onClick={() => move(emp, 1)} disabled={idx === list.length - 1} aria-label="往下移">
                    <Icon name="down" />
                  </button>
                  <button className="btn small" onClick={() => setDraft({ ...emp })}>
                    編輯
                  </button>
                  <button className="btn small" onClick={() => toggleActive(emp)}>
                    {emp.active ? '停用' : '啟用'}
                  </button>
                  <button className="btn small danger-ghost" onClick={() => remove(emp)}>
                    刪除
                  </button>
                </div>
              )}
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

function EmployeeRules({ emp, rules, fmt }: { emp: Employee; rules: AutoRules; fmt: TimeFormat }) {
  const lim = employeeLimits(emp, rules);
  // 時段相同的日子放在一起，不能上班的日子放最後，例如「一二四五 13.5 後；三六日 不可」
  const groups = new Map<string, string[]>();
  (emp.availability ?? []).forEach((a, d) => {
    if (a.kind === 'any') return;
    const text = availabilityText(a, fmt);
    groups.set(text, [...(groups.get(text) ?? []), WEEKDAY_ZH[d]]);
  });
  const offText = availabilityText({ kind: 'none', from: null, to: null }, fmt);
  const limited = [...groups]
    .sort(([a], [b]) => Number(a === offText) - Number(b === offText))
    .map(([text, days]) => `${days.join('')} ${text}`);
  return (
    <div className="emp-rules">
      <span className="chip">
        每週 {lim.minHours ? `${lim.minHours}–` : '≤ '}
        {lim.maxHours} 小時 · 最多 {lim.maxDays} 天
      </span>
      {emp.skills.map((s) => (
        <span key={s} className="chip chip-skill">
          {s}
        </span>
      ))}
      {!emp.canOpen && <span className="chip chip-no">不開店</span>}
      {!emp.canClose && <span className="chip chip-no">不收店</span>}
      {limited.length > 0 && <span className="chip chip-wrap">可上班：{limited.join('；')}</span>}
    </div>
  );
}

function EmployeeForm({ draft, positions, onClose, onSaved }: { draft: Draft; positions: string[]; onClose: () => void; onSaved: () => void }) {
  const { store, run, timeFormat } = useApp();
  const settings = store!.settings;
  const rules = settings.auto;
  const [d, setD] = useState<Draft>(draft);
  const [wage, setWage] = useState(draft.hourlyWage?.toString() ?? '');
  const [minH, setMinH] = useState(draft.minWeeklyHours?.toString() ?? '');
  const [maxH, setMaxH] = useState(draft.maxWeeklyHours?.toString() ?? '');
  const [maxD, setMaxD] = useState(draft.maxDaysPerWeek?.toString() ?? '');
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const valid = Boolean(d.nameZh.trim() || d.nameEn.trim());
  const ft = d.employmentType === 'FT';
  const week: DayAvailability[] = d.availability ?? Array.from({ length: 7 }, () => ALL_DAY);
  const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));

  const setDay = (i: number, v: DayAvailability) => {
    const next = week.map((x, j) => (j === i ? v : x));
    set('availability', next.every((x) => x.kind === 'any') ? null : next);
  };

  async function save() {
    if (!valid) return;
    const body = {
      ...d,
      hourlyWage: numOrNull(wage),
      minWeeklyHours: numOrNull(minH),
      maxWeeklyHours: numOrNull(maxH),
      maxDaysPerWeek: numOrNull(maxD),
    };
    const ok = d.id
      ? await run(() => api.updateEmployee({ ...body, id: d.id! }), '已儲存')
      : await run(() => api.createEmployee(store!.id, body), '已新增');
    if (ok) onSaved();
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
          <button className="btn primary" onClick={save} disabled={!valid}>
            儲存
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
            <input value={d.nameZh} onChange={(e) => set('nameZh', e.target.value)} autoFocus />
          </label>
          <label className="field grow">
            <span>英文名</span>
            <input value={d.nameEn} onChange={(e) => set('nameEn', e.target.value)} />
          </label>
          <label className="field grow">
            <span>員工編號</span>
            <input value={d.code} onChange={(e) => set('code', e.target.value)} inputMode="numeric" />
          </label>
        </div>
        <div className="field-row">
          <label className="field grow">
            <span>職級</span>
            <input value={d.position} onChange={(e) => set('position', e.target.value)} list="position-list" />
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
          <label className="field">
            <span>時薪</span>
            <input value={wage} onChange={(e) => setWage(e.target.value)} inputMode="decimal" placeholder="選填" />
          </label>
        </div>

        <h3 className="form-section">自動排班</h3>
        <div className="field-row">
          <label className="field">
            <span>每週最低工時</span>
            <input value={minH} onChange={(e) => setMinH(e.target.value)} inputMode="decimal" placeholder={`預設 ${ft ? rules.ftMinHours : 0}`} />
          </label>
          <label className="field">
            <span>每週最高工時</span>
            <input
              value={maxH}
              onChange={(e) => setMaxH(e.target.value)}
              inputMode="decimal"
              placeholder={`預設 ${ft ? rules.ftMaxHours : rules.ptMaxHours}`}
            />
          </label>
          <label className="field">
            <span>每週最多天數</span>
            <input value={maxD} onChange={(e) => setMaxD(e.target.value)} inputMode="numeric" placeholder={`預設 ${rules.maxDaysPerWeek}`} />
          </label>
        </div>
        <div className="field">
          <span>能力</span>
          <div className="chip-row">
            {settings.skills.map((sk) => {
              const on = d.skills.includes(sk);
              return (
                <button
                  type="button"
                  key={sk}
                  className={`chip-btn${on ? ' active' : ''}`}
                  onClick={() => set('skills', on ? d.skills.filter((x) => x !== sk) : [...d.skills, sk])}
                  aria-pressed={on}
                >
                  {on ? '✓ ' : ''}
                  {sk}
                </button>
              );
            })}
            {settings.skills.length === 0 && <span className="hint">可在「設定」新增能力項目</span>}
          </div>
        </div>
        <div className="field-row checks">
          <label className="field check">
            <input type="checkbox" checked={d.canOpen} onChange={(e) => set('canOpen', e.target.checked)} />
            <span>可以開店</span>
          </label>
          <label className="field check">
            <input type="checkbox" checked={d.canClose} onChange={(e) => set('canClose', e.target.checked)} />
            <span>可以收店</span>
          </label>
        </div>

        <div className="field">
          <span>固定可上班時間（每週）</span>
          <div className="avail-week">
            {week.map((av, i) => (
              <div key={i} className="avail-day">
                <b className={i >= 5 ? 'weekend' : ''}>星期{WEEKDAY_ZH[i]}</b>
                <AvailabilityInput value={av} onChange={(v) => setDay(i, v)} fmt={timeFormat} compact />
              </div>
            ))}
          </div>
          <p className="hint">某一週有特別安排（例如考試），可以到「自動排班」頁面調整那一天。</p>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
