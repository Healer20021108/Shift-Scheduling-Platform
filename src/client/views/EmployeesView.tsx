import { useState } from 'react';
import type { Employee } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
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
});

export function EmployeesView() {
  const { store, allEmployees, reloadEmployees, canEdit, run } = useApp();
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
                  {emp.nameZh}
                  {emp.nameEn && <span> {emp.nameEn}</span>}
                  {emp.employmentType === 'FT' && <span className="badge">正職</span>}
                  {!emp.active && <span className="badge muted">已停用</span>}
                </div>
                <div className="emp-sub">
                  {[emp.position, emp.code && `#${emp.code}`, emp.hireDate && `到職 ${emp.hireDate}`, emp.hourlyWage && `時薪 $${emp.hourlyWage}`]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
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

function EmployeeForm({ draft, positions, onClose, onSaved }: { draft: Draft; positions: string[]; onClose: () => void; onSaved: () => void }) {
  const { store, run } = useApp();
  const [d, setD] = useState<Draft>(draft);
  const [wage, setWage] = useState(draft.hourlyWage?.toString() ?? '');
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD({ ...d, [k]: v });
  const valid = Boolean(d.nameZh.trim() || d.nameEn.trim());

  async function save() {
    if (!valid) return;
    const body = { ...d, hourlyWage: wage.trim() === '' ? null : Number(wage) };
    const ok = d.id
      ? await run(() => api.updateEmployee({ ...body, id: d.id! }), '已儲存')
      : await run(() => api.createEmployee(store!.id, body), '已新增');
    if (ok) onSaved();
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
        </div>
        <div className="field-row">
          <label className="field grow">
            <span>員工編號</span>
            <input value={d.code} onChange={(e) => set('code', e.target.value)} inputMode="numeric" />
          </label>
          <label className="field grow">
            <span>到職日</span>
            <input type="date" value={d.hireDate ?? ''} onChange={(e) => set('hireDate', e.target.value || null)} />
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
            <span>時薪</span>
            <input value={wage} onChange={(e) => setWage(e.target.value)} inputMode="decimal" placeholder="選填" />
          </label>
        </div>
        <p className="hint">時薪用來估算人力成本；沒填會以門市設定的平均時薪計算。</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
