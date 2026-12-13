import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { SHIFT_PREFERENCE_LABEL, type Employee, type EmploymentType, type ShiftPreference, type StoreSettings } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { useIsPhone, useLeaveGuard } from '../hooks';
import { Icon } from '../components/ui';
import { PositionSelect } from '../components/PositionSelect';
import { PREFERENCE_ORDER, PreferenceSegmented } from '../components/shiftPreference';
import './EmployeesBulkEdit.css';
import {
  FIELD_LABEL,
  applyBatch,
  changedFields,
  checkRow,
  toRow,
  type BatchAction,
  type BulkField,
  type BulkRow,
  type RowErrors,
} from './employeeBulk';

interface RowState {
  row: BulkRow;
  changed: BulkField[];
  errors: RowErrors;
  payload: ReturnType<typeof checkRow>['payload'];
}

const displayName = (r: BulkRow) => r.nameZh.trim() || r.nameEn.trim() || '（未命名）';
/** 和單人編輯一樣：只有英文名的人，主要名字是英文名 */
const primaryNameField = (e: Employee): 'nameZh' | 'nameEn' => (!e.nameZh && e.nameEn ? 'nameEn' : 'nameZh');

/**
 * 員工大量編輯：所有人的設定攤開在同一個畫面，改完一次儲存。
 * 電腦、平板用表格；手機每人一張卡片。勾選多人可以一次套用相同設定。
 */
export function EmployeesBulkEdit({ employees, onDone }: { employees: Employee[]; onDone: () => void }) {
  const { store, run, notify, reloadEmployees } = useApp();
  const settings = store!.settings;
  const isPhone = useIsPhone();
  const originals = useMemo(() => new Map(employees.map((e) => [e.id, toRow(e)])), [employees]);
  const [rows, setRows] = useState<BulkRow[]>(() => employees.map(toRow));
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const [saving, setSaving] = useState(false);

  const states: RowState[] = useMemo(
    () =>
      rows.map((row) => {
        const original = originals.get(row.id) ?? row;
        return { row, changed: changedFields(row, original), ...checkRow(row, settings) };
      }),
    [rows, originals, settings],
  );
  const changed = states.filter((s) => s.changed.length > 0);
  const problems = states.filter((s) => Object.keys(s.errors).length > 0);
  const dirty = changed.length > 0;
  useLeaveGuard(dirty && !saving, `有 ${changed.length} 位員工的修改尚未儲存，確定要離開？`);

  const skills = useMemo(() => [...new Set([...settings.skills, ...rows.flatMap((r) => r.skills)])], [settings.skills, rows]);
  const update = (id: number, patch: Partial<BulkRow>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const togglePick = (id: number) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));

  async function save() {
    if (!dirty || problems.length || saving) return;
    setSaving(true);
    const payload = changed.map((s) => s.payload!);
    const ok = await run(() => api.updateEmployees(store!.id, payload), `已儲存 ${payload.length} 位員工`);
    if (ok) {
      await reloadEmployees();
      onDone();
    } else setSaving(false);
  }

  function leave() {
    if (dirty && !window.confirm(`有 ${changed.length} 位員工的修改尚未儲存，確定放棄？`)) return;
    onDone();
  }

  function applyToPicked(action: BatchAction) {
    setRows((rs) => applyBatch(rs, picked, action));
    notify(`已套用到 ${picked.size} 人，確認後按「儲存」`);
  }

  const firstProblem = problems[0];
  const status = saving
    ? '儲存中…'
    : problems.length
      ? `${problems.length} 人有欄位需要修正`
      : dirty
        ? `已修改 ${changed.length} 人，尚未儲存`
        : '直接修改，最後一次儲存';

  const fieldProps = { settings, skills, update };

  return (
    <div className="page bulk-page">
      <div className="bulk-bar no-print">
        <button className="btn small" onClick={leave} disabled={saving}>
          <Icon name="left" size={15} /> 返回
        </button>
        <h1>
          大量編輯 <small>{rows.length} 人</small>
        </h1>
        <span role="status" className={`bulk-status${problems.length ? ' error-text' : dirty ? ' pending' : ''}`}>
          {status}
        </span>
        {dirty && (
          <button
            className="btn small"
            disabled={saving}
            onClick={() => window.confirm('放棄所有修改，回到原本的設定？') && setRows(employees.map(toRow))}
          >
            復原
          </button>
        )}
        <button className="btn small primary" disabled={!dirty || problems.length > 0 || saving} onClick={save}>
          {saving ? '儲存中…' : dirty ? `儲存 ${changed.length} 人` : '儲存'}
        </button>
        {firstProblem && (
          <p className="bulk-error error-text">
            {displayName(firstProblem.row)}：{Object.values(firstProblem.errors)[0]}
            {problems.length > 1 && `（另有 ${problems.length - 1} 人）`}
          </p>
        )}
      </div>

      <section className={`card bulk-batch${picked.size ? ' active' : ''}`} aria-label="批次套用">
        <label className="check-inline">
          <input
            type="checkbox"
            checked={allPicked}
            ref={(el) => {
              if (el) el.indeterminate = picked.size > 0 && !allPicked;
            }}
            onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))}
          />
          全選
        </label>
        <span className="bulk-picked">{picked.size ? `已選 ${picked.size} 人` : '勾選員工，可一次套用相同設定'}</span>
        <BatchApply skills={skills} positions={settings.positions} disabled={!picked.size} onApply={applyToPicked} />
        {picked.size > 0 && (
          <button className="link-btn" onClick={() => setPicked(new Set())}>
            取消勾選
          </button>
        )}
      </section>

      <p className="hint">
        工時與天數留白會沿用門市預設（正職 {settings.auto.ftMinHours}–{settings.auto.ftMaxHours} 小時、兼職最多 {settings.auto.ptMaxHours} 小時、每週最多{' '}
        {settings.auto.maxDaysPerWeek} 天），填 0 可暫停自動排班。有修改的欄位會標成黃色。
      </p>

      {isPhone ? (
        <ul className="bulk-cards">
          {states.map((s) => (
            <BulkCard key={s.row.id} state={s} picked={picked.has(s.row.id)} onPick={() => togglePick(s.row.id)} {...fieldProps} />
          ))}
        </ul>
      ) : (
        <BulkTable states={states} picked={picked} onPick={togglePick} {...fieldProps} />
      )}
    </div>
  );
}

interface FieldProps {
  settings: StoreSettings;
  skills: string[];
  update: (id: number, patch: Partial<BulkRow>) => void;
}

/** 依類型顯示門市預設，留白時使用 */
function hourPlaceholders(row: BulkRow, settings: FieldProps['settings']) {
  const r = settings.auto;
  const ft = row.employmentType === 'FT';
  return {
    minH: `預設 ${ft ? r.ftMinHours : 0}`,
    maxH: `預設 ${ft ? r.ftMaxHours : r.ptMaxHours}`,
    maxD: `預設 ${r.maxDaysPerWeek}`,
  };
}

function TextInput({
  row,
  field,
  state,
  update,
  placeholder,
  inputMode,
  type,
  label,
}: {
  row: BulkRow;
  field: 'nameZh' | 'nameEn' | 'code' | 'hireDate' | 'wage' | 'minH' | 'maxH' | 'maxD';
  state: RowState;
  update: FieldProps['update'];
  placeholder?: string;
  inputMode?: 'numeric' | 'decimal';
  type?: 'date';
  label?: string;
}) {
  const error = state.errors[field];
  return (
    <input
      className={`bf-${field}${state.changed.includes(field) ? ' is-changed' : ''}`}
      type={type}
      value={row[field]}
      onChange={(e) => update(row.id, { [field]: e.target.value })}
      placeholder={placeholder}
      inputMode={inputMode}
      maxLength={type ? undefined : 30}
      aria-label={label ?? `${displayName(row)} ${FIELD_LABEL[field]}`}
      aria-invalid={!!error}
      title={error}
    />
  );
}

function PositionCell({ state, positions, update }: { state: RowState; positions: string[]; update: FieldProps['update'] }) {
  const { row } = state;
  return (
    <PositionSelect
      className={`bf-position${state.changed.includes('position') ? ' is-changed' : ''}`}
      value={row.position}
      positions={positions}
      onChange={(position) => update(row.id, { position })}
      ariaLabel={`${displayName(row)} 職級`}
    />
  );
}

function PreferenceSelect({ state, update }: { state: RowState; update: FieldProps['update'] }) {
  const { row } = state;
  return (
    <select
      className={`bf-pref${state.changed.includes('shiftPreference') ? ' is-changed' : ''}`}
      value={row.shiftPreference}
      onChange={(e) => update(row.id, { shiftPreference: e.target.value as ShiftPreference })}
      aria-label={`${displayName(row)} 排班量`}
    >
      {PREFERENCE_ORDER.map((p) => (
        <option key={p} value={p}>
          {SHIFT_PREFERENCE_LABEL[p]}
        </option>
      ))}
    </select>
  );
}

function TypeSelect({ state, update, label }: { state: RowState; update: FieldProps['update']; label?: string }) {
  const { row } = state;
  return (
    <select
      className={state.changed.includes('employmentType') ? 'is-changed' : undefined}
      value={row.employmentType}
      onChange={(e) => update(row.id, { employmentType: e.target.value as EmploymentType })}
      aria-label={label ?? `${displayName(row)} 類型`}
    >
      <option value="PT">兼職</option>
      <option value="FT">正職</option>
    </select>
  );
}

const hasSkill = (r: BulkRow, sk: string) => r.skills.includes(sk);
const toggleSkill = (r: BulkRow, sk: string) => (hasSkill(r, sk) ? r.skills.filter((s) => s !== sk) : [...r.skills, sk]);
const skillChanged = (state: RowState, original: string[] | undefined, sk: string) =>
  state.changed.includes('skills') && original !== undefined && original.includes(sk) !== hasSkill(state.row, sk);

function BulkTable({
  states,
  picked,
  onPick,
  settings,
  skills,
  update,
}: FieldProps & { states: RowState[]; picked: Set<number>; onPick: (id: number) => void }) {
  const { allEmployees } = useApp();
  const originalSkills = new Map(allEmployees.map((e) => [e.id, e.skills]));
  // 第一欄編輯每個人原本使用的名字（只有英文名的人就是英文名），第二欄是另一個名字
  const primary = new Map(allEmployees.map((e) => [e.id, primaryNameField(e)]));
  const others = new Set(states.map((s) => (primary.get(s.row.id) === 'nameEn' ? 'nameZh' : 'nameEn')));
  const otherNameHeader = others.size === 1 ? FIELD_LABEL[[...others][0]] : '另一個名字';
  return (
    <div className="table-wrap freeze bulk-table-wrap">
      <table className="bulk-table hover-grid">
        <thead>
          <tr className="bulk-groups">
            <th colSpan={4} className="sticky-col corner">
              員工
            </th>
            <th colSpan={2 + skills.length}>排班能力</th>
            <th colSpan={4}>每週工時與排班量</th>
            <th colSpan={4}>其他資料</th>
          </tr>
          <tr>
            <th className="sticky-col corner bulk-pick-col">
              <span className="sr-only">勾選</span>
            </th>
            <th className="sticky-col corner bulk-name-col">姓名</th>
            <th>{otherNameHeader}</th>
            <th>類型</th>
            <th>開店</th>
            <th>收店</th>
            {skills.map((sk) => (
              <th key={sk} title={settings.skills.includes(sk) ? undefined : '門市已移除這項能力'}>
                {sk}
                {!settings.skills.includes(sk) && <small className="muted">（已移除）</small>}
              </th>
            ))}
            <th>最低工時</th>
            <th>最高工時</th>
            <th>最多天數</th>
            <th title="一般：依給的班按比例公平分配；班多 2 倍、班少一半">排班量</th>
            <th>職級</th>
            <th>時薪</th>
            <th>員工編號</th>
            <th>到職日</th>
          </tr>
        </thead>
        <tbody>
          {states.map((s) => {
            const { row } = s;
            const ph = hourPlaceholders(row, settings);
            const name = displayName(row);
            const first = primary.get(row.id) ?? 'nameZh';
            const second = first === 'nameEn' ? 'nameZh' : 'nameEn';
            const check = (key: string, on: boolean, isChanged: boolean, onToggle: () => void, label: string) => (
              <td key={key} className={`bulk-check${isChanged ? ' changed' : ''}`}>
                <label>
                  <input type="checkbox" checked={on} onChange={onToggle} aria-label={`${name} ${label}`} />
                </label>
              </td>
            );
            const cell = (field: BulkField, node: ReactNode) => (
              <td className={`${s.changed.includes(field) ? 'changed' : ''}${s.errors[field] ? ' invalid' : ''}`}>{node}</td>
            );
            return (
              <tr key={row.id} className={`${picked.has(row.id) ? 'picked' : ''}${s.changed.length ? ' row-changed' : ''}`}>
                <td className="sticky-col bulk-pick-col bulk-check">
                  <label>
                    <input type="checkbox" checked={picked.has(row.id)} onChange={() => onPick(row.id)} aria-label={`勾選 ${name}`} />
                  </label>
                </td>
                <td className={`sticky-col bulk-name-col${s.changed.includes(first) ? ' changed' : ''}${s.errors.nameZh ? ' invalid' : ''}`}>
                  <TextInput row={row} field={first} state={s} update={update} placeholder={row[second] || FIELD_LABEL[first]} />
                </td>
                {cell(second, <TextInput row={row} field={second} state={s} update={update} placeholder={FIELD_LABEL[second]} />)}
                {cell('employmentType', <TypeSelect state={s} update={update} />)}
                {check('open', row.canOpen, s.changed.includes('canOpen'), () => update(row.id, { canOpen: !row.canOpen }), '可以開店')}
                {check('close', row.canClose, s.changed.includes('canClose'), () => update(row.id, { canClose: !row.canClose }), '可以收店')}
                {skills.map((sk) =>
                  check(
                    `sk-${sk}`,
                    hasSkill(row, sk),
                    skillChanged(s, originalSkills.get(row.id), sk),
                    () => update(row.id, { skills: toggleSkill(row, sk) }),
                    sk,
                  ),
                )}
                {cell('minH', <TextInput row={row} field="minH" state={s} update={update} placeholder={ph.minH} inputMode="decimal" />)}
                {cell('maxH', <TextInput row={row} field="maxH" state={s} update={update} placeholder={ph.maxH} inputMode="decimal" />)}
                {cell('maxD', <TextInput row={row} field="maxD" state={s} update={update} placeholder={ph.maxD} inputMode="numeric" />)}
                {cell('shiftPreference', <PreferenceSelect state={s} update={update} />)}
                {cell('position', <PositionCell state={s} positions={settings.positions} update={update} />)}
                {cell('wage', <TextInput row={row} field="wage" state={s} update={update} placeholder="選填" inputMode="decimal" />)}
                {cell('code', <TextInput row={row} field="code" state={s} update={update} />)}
                {cell('hireDate', <TextInput row={row} field="hireDate" state={s} update={update} type="date" />)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BulkCard({
  state,
  picked,
  onPick,
  settings,
  skills,
  update,
}: FieldProps & { state: RowState; picked: boolean; onPick: () => void }) {
  const { allEmployees } = useApp();
  const { row } = state;
  const ph = hourPlaceholders(row, settings);
  const name = displayName(row);
  const original = allEmployees.find((e) => e.id === row.id)?.skills;
  const otherFields: BulkField[] = ['nameZh', 'nameEn', 'position', 'wage', 'code', 'hireDate'];
  const otherChanged = otherFields.some((f) => state.changed.includes(f));
  const otherError = otherFields.map((f) => state.errors[f]).find(Boolean);
  const label = (field: BulkField, node: ReactNode) => (
    <label className={`field${state.changed.includes(field) ? ' changed' : ''}`}>
      <span>{FIELD_LABEL[field]}</span>
      {node}
      {state.errors[field] && <small className="error-text">{state.errors[field]}</small>}
    </label>
  );
  const chip = (key: string, text: string, on: boolean, isChanged: boolean, onToggle: () => void) => (
    <button key={key} type="button" className={`chip-btn${isChanged ? ' is-changed' : ''}`} aria-pressed={on} onClick={onToggle}>
      <Icon name={on ? 'check' : 'plus'} size={15} />
      {text}
    </button>
  );
  return (
    <li className={`card bulk-card${picked ? ' picked' : ''}${state.changed.length ? ' row-changed' : ''}`}>
      <div className="bc-head">
        <label className="bc-pick">
          <input type="checkbox" checked={picked} onChange={onPick} aria-label={`勾選 ${name}`} />
          <b>{name}</b>
          {row.nameZh && row.nameEn && <span className="muted"> {row.nameEn}</span>}
        </label>
        {state.changed.length > 0 && <span className="badge">已修改</span>}
        <div className="bc-type">{<TypeSelect state={state} update={update} label={`${name} 類型`} />}</div>
      </div>
      <div className="chip-row employee-abilities">
        {chip('open', '可以開店', row.canOpen, state.changed.includes('canOpen'), () => update(row.id, { canOpen: !row.canOpen }))}
        {chip('close', '可以收店', row.canClose, state.changed.includes('canClose'), () => update(row.id, { canClose: !row.canClose }))}
        {skills.map((sk) =>
          chip(`sk-${sk}`, sk, hasSkill(row, sk), skillChanged(state, original, sk), () => update(row.id, { skills: toggleSkill(row, sk) })),
        )}
      </div>
      <div className="bc-hours">
        {label('minH', <TextInput row={row} field="minH" state={state} update={update} placeholder={ph.minH} inputMode="decimal" />)}
        {label('maxH', <TextInput row={row} field="maxH" state={state} update={update} placeholder={ph.maxH} inputMode="decimal" />)}
        {label('maxD', <TextInput row={row} field="maxD" state={state} update={update} placeholder={ph.maxD} inputMode="numeric" />)}
      </div>
      <div className={`bc-pref${state.changed.includes('shiftPreference') ? ' changed' : ''}`} role="group" aria-label={`${name} 排班量`}>
        <span>排班量</span>
        <PreferenceSegmented small value={row.shiftPreference} onChange={(shiftPreference) => update(row.id, { shiftPreference })} />
      </div>
      <details className="advanced-settings" open={!!otherError || undefined}>
        <summary>
          姓名與其他資料
          {otherError ? <small className="error-text">{otherError}</small> : otherChanged ? <small>已修改</small> : null}
        </summary>
        <div className="bc-other">
          {label('nameZh', <TextInput row={row} field="nameZh" state={state} update={update} />)}
          {label('nameEn', <TextInput row={row} field="nameEn" state={state} update={update} />)}
          {label('position', <PositionCell state={state} positions={settings.positions} update={update} />)}
          {label('wage', <TextInput row={row} field="wage" state={state} update={update} placeholder="選填" inputMode="decimal" />)}
          {label('code', <TextInput row={row} field="code" state={state} update={update} />)}
          {label('hireDate', <TextInput row={row} field="hireDate" state={state} update={update} type="date" />)}
        </div>
      </details>
    </li>
  );
}

type BatchField = BatchAction['field'];
const BATCH_FIELDS: { value: BatchField; label: string }[] = [
  { value: 'employmentType', label: '類型' },
  { value: 'canOpen', label: '可以開店' },
  { value: 'canClose', label: '可以收店' },
  { value: 'addSkill', label: '加上能力' },
  { value: 'removeSkill', label: '移除能力' },
  { value: 'minH', label: '每週最低工時' },
  { value: 'maxH', label: '每週最高工時' },
  { value: 'maxD', label: '每週最多天數' },
  { value: 'shiftPreference', label: '班多／班少' },
  { value: 'position', label: '職級' },
  { value: 'wage', label: '時薪' },
];

function BatchApply({
  skills,
  positions,
  disabled,
  onApply,
}: {
  skills: string[];
  positions: string[];
  disabled: boolean;
  onApply: (a: BatchAction) => void;
}) {
  const id = useId();
  const [field, setField] = useState<BatchField>('maxD');
  const [text, setText] = useState('');
  const [flag, setFlag] = useState('yes');
  const [type, setType] = useState<EmploymentType>('PT');
  const [pref, setPref] = useState<ShiftPreference>('more');
  const [skill, setSkill] = useState(skills[0] ?? '');
  useEffect(() => {
    if (!skills.includes(skill)) setSkill(skills[0] ?? '');
  }, [skills, skill]);
  // 換成「職級」時預設選第一個職級，其他欄位清空
  useEffect(() => setText(field === 'position' ? (positions[0] ?? '') : ''), [field, positions]);

  const numeric = field === 'minH' || field === 'maxH' || field === 'maxD' || field === 'wage';
  const textError =
    numeric && text.trim() && !/^(?:\d+\.?\d*|\.\d+)$/.test(text.trim())
      ? '請填數字'
      : field === 'maxD' && text.trim() && !/^[0-7]$/.test(text.trim())
        ? '請填 0～7'
        : '';
  const noSkill = (field === 'addSkill' || field === 'removeSkill') && !skill;

  function apply() {
    if (disabled || textError || noSkill) return;
    if (field === 'employmentType') onApply({ field, value: type });
    else if (field === 'shiftPreference') onApply({ field, value: pref });
    else if (field === 'canOpen' || field === 'canClose') onApply({ field, value: flag === 'yes' });
    else if (field === 'addSkill' || field === 'removeSkill') onApply({ field, value: skill });
    else onApply({ field, value: text.trim() });
  }

  return (
    <form
      className="bulk-apply"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <label htmlFor={`${id}-field`} className="sr-only">
        要套用的設定
      </label>
      <select id={`${id}-field`} value={field} onChange={(e) => setField(e.target.value as BatchField)}>
        {BATCH_FIELDS.map((f) => (
          <option key={f.value} value={f.value} disabled={(f.value === 'addSkill' || f.value === 'removeSkill') && !skills.length}>
            {f.label}
          </option>
        ))}
      </select>
      <span className="bulk-apply-sep">{field === 'addSkill' || field === 'removeSkill' ? '：' : '設為'}</span>
      {field === 'employmentType' ? (
        <select value={type} onChange={(e) => setType(e.target.value as EmploymentType)} aria-label="類型">
          <option value="PT">兼職</option>
          <option value="FT">正職</option>
        </select>
      ) : field === 'shiftPreference' ? (
        <select value={pref} onChange={(e) => setPref(e.target.value as ShiftPreference)} aria-label="排班量">
          {PREFERENCE_ORDER.map((p) => (
            <option key={p} value={p}>
              {SHIFT_PREFERENCE_LABEL[p]}
            </option>
          ))}
        </select>
      ) : field === 'canOpen' || field === 'canClose' ? (
        <select value={flag} onChange={(e) => setFlag(e.target.value)} aria-label="可以或不可以">
          <option value="yes">可以</option>
          <option value="no">不可以</option>
        </select>
      ) : field === 'addSkill' || field === 'removeSkill' ? (
        <select value={skill} onChange={(e) => setSkill(e.target.value)} aria-label="能力">
          {skills.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      ) : field === 'position' ? (
        <PositionSelect value={text} positions={positions} onChange={setText} ariaLabel="職級" allowEmpty />
      ) : (
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          inputMode={numeric ? (field === 'maxD' ? 'numeric' : 'decimal') : undefined}
          placeholder={field === 'wage' ? '留空 = 不填' : '留空 = 門市預設'}
          aria-label="要套用的值"
          aria-invalid={!!textError}
          title={textError || undefined}
        />
      )}
      <button className="btn small primary" type="submit" disabled={disabled || !!textError || noSkill}>
        套用到已選
      </button>
    </form>
  );
}
