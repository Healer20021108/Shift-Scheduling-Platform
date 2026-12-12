import { useState } from 'react';
import { WEEKDAY_ZH } from '../../shared/dates';
import type { TimeFormat } from '../../shared/time';
import type { AutoRules, Employee, EmployeePair } from '../../shared/types';
import { Icon, TimeSelect } from './ui';

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/** 設定頁：自動排班規則 */
export function AutoRulesEditor({
  rules,
  onChange,
  skills,
  employees,
  fmt,
}: {
  rules: AutoRules;
  onChange: (r: AutoRules) => void;
  skills: string[];
  employees: Employee[];
  fmt: TimeFormat;
}) {
  const set = <K extends keyof AutoRules>(k: K, v: AutoRules[K]) => onChange({ ...rules, [k]: v });
  const num = (k: 'openPrep' | 'closeAfter' | 'minShiftHours' | 'maxShiftHours' | 'maxDaysPerWeek' | 'ftMinHours' | 'ftMaxHours' | 'ptMaxHours') => (
    <input inputMode="decimal" value={String(rules[k])} onChange={(e) => set(k, Number(e.target.value) || 0)} aria-label={k} />
  );
  const skillSelect = (k: 'openSkill' | 'closeSkill' | 'leadSkill', label: string) => (
    <select value={rules[k]} onChange={(e) => set(k, e.target.value)} aria-label={label}>
      <option value="">不限</option>
      {[...new Set([...skills, rules[k]].filter(Boolean))].map((sk) => (
        <option key={sk} value={sk}>
          {sk}
        </option>
      ))}
    </select>
  );
  const counts = (k: 'openCount' | 'closeCount') => (
    <div className="day-counts">
      {ALL_DAYS.map((d) => (
        <label key={d}>
          <span className={d >= 5 ? 'weekend' : ''}>{WEEKDAY_ZH[d]}</span>
          <input
            inputMode="numeric"
            value={String(rules[k][d])}
            onChange={(e) => set(k, rules[k].map((v, i) => (i === d ? Math.max(0, Math.round(Number(e.target.value) || 0)) : v)))}
            aria-label={`星期${WEEKDAY_ZH[d]}`}
          />
        </label>
      ))}
    </div>
  );

  const nameOf = (id: number) => {
    const e = employees.find((x) => x.id === id);
    return e ? e.nameEn || e.nameZh : '（已刪除）';
  };

  return (
    <>
      <section className="card">
        <h2>開店與收店</h2>
        <div className="rule-block">
          <div className="rule-line">
            <b>開店</b>
            <span>開店前</span>
            {num('openPrep')}
            <span>小時到店，需要人數：</span>
          </div>
          {counts('openCount')}
          <div className="rule-line">
            <span>開店人員中至少一位具備</span>
            {skillSelect('openSkill', '開店需要的能力')}
          </div>
        </div>
        <div className="rule-block">
          <div className="rule-line">
            <b>收店</b>
            <span>打烊後再留</span>
            {num('closeAfter')}
            <span>小時，需要人數：</span>
          </div>
          {counts('closeCount')}
          <div className="rule-line">
            <span>收店人員中至少一位具備</span>
            {skillSelect('closeSkill', '收店需要的能力')}
          </div>
        </div>
        <p className="hint">員工可以在「員工」頁設定「不能開店／不能收店」。</p>
      </section>

      <section className="card">
        <h2>各時段人力</h2>
        <div className="rule-line">
          <span>營業時間內每個時段都要有一位具備</span>
          {skillSelect('leadSkill', '值班能力')}
          <span>的人</span>
        </div>
        <p className="hint">基本人力請在上方「每個時段最少人力」設定；下面可以加上需要更多人的尖峰時段。</p>
        <div className="peak-list">
          {rules.peaks.map((p, i) => (
            <div key={i} className="peak-row">
              <div className="day-toggles">
                {ALL_DAYS.map((d) => (
                  <button
                    type="button"
                    key={d}
                    className={`day-toggle${p.days.includes(d) ? ' active' : ''}${d >= 5 ? ' weekend' : ''}`}
                    aria-pressed={p.days.includes(d)}
                    onClick={() =>
                      set(
                        'peaks',
                        rules.peaks.map((x, j) =>
                          j === i ? { ...x, days: x.days.includes(d) ? x.days.filter((y) => y !== d) : [...x.days, d].sort() } : x,
                        ),
                      )
                    }
                  >
                    {WEEKDAY_ZH[d]}
                  </button>
                ))}
              </div>
              <span className="peak-time">
                <TimeSelect label="開始" value={p.from} fmt={fmt} onChange={(v) => set('peaks', rules.peaks.map((x, j) => (j === i ? { ...x, from: v } : x)))} />
                <span>–</span>
                <TimeSelect label="結束" value={p.to} fmt={fmt} to={26} onChange={(v) => set('peaks', rules.peaks.map((x, j) => (j === i ? { ...x, to: v } : x)))} />
              </span>
              <span className="peak-min">
                至少
                <input
                  inputMode="numeric"
                  value={String(p.min)}
                  aria-label="人數"
                  onChange={(e) => set('peaks', rules.peaks.map((x, j) => (j === i ? { ...x, min: Math.max(0, Math.round(Number(e.target.value) || 0)) } : x)))}
                />
                人
              </span>
              <button type="button" className="icon-btn" aria-label="刪除尖峰時段" onClick={() => set('peaks', rules.peaks.filter((_, j) => j !== i))}>
                <Icon name="close" />
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="btn small" onClick={() => set('peaks', [...rules.peaks, { days: [...ALL_DAYS], from: 11.5, to: 14, min: 3 }])}>
          <Icon name="plus" size={16} /> 新增尖峰時段
        </button>
      </section>

      <section className="card">
        <h2>班別與工時上限</h2>
        <div className="field-row">
          <label className="field">
            <span>每個班最短（小時）</span>
            {num('minShiftHours')}
          </label>
          <label className="field">
            <span>每個班最長（含休息）</span>
            {num('maxShiftHours')}
          </label>
          <label className="field">
            <span>每週最多上班天數</span>
            {num('maxDaysPerWeek')}
          </label>
        </div>
        <div className="field-row">
          <label className="field">
            <span>正職每週最低工時</span>
            {num('ftMinHours')}
          </label>
          <label className="field">
            <span>正職每週最高工時</span>
            {num('ftMaxHours')}
          </label>
          <label className="field">
            <span>兼職每週最高工時</span>
            {num('ptMaxHours')}
          </label>
        </div>
        <p className="hint">這些是預設值，每位員工可以在「員工」頁個別調整。兩班間隔至少 11 小時、不連續上班超過 6 天會自動遵守。</p>
      </section>

      <section className="card">
        <h2>員工搭配</h2>
        <PairList
          title="不能排在一起"
          hint="同一天的上班時間不會重疊。"
          pairs={rules.conflicts}
          onChange={(v) => set('conflicts', v)}
          employees={employees}
          nameOf={nameOf}
          verb="不排在同一時段"
          clash={{ pairs: rules.together, message: '這兩人已設定「要一起上班」' }}
        />
        <PairList
          title="要一起上班"
          hint="同一天上班，而且上班時間重疊（時數少的人整個班都在另一人的班內），例如帶新人、一起通勤。"
          pairs={rules.together}
          onChange={(v) => set('together', v)}
          employees={employees}
          nameOf={nameOf}
          verb="一起上班"
          clash={{ pairs: rules.conflicts, message: '這兩人已設定「不能排在一起」' }}
        />
        <PairList
          title="要一起休假"
          hint="休假日對齊：上班天數多的人休假那天，另一人也休。上班時段不限。"
          pairs={rules.offTogether}
          onChange={(v) => set('offTogether', v)}
          employees={employees}
          nameOf={nameOf}
          verb="一起休假"
        />
        <p className="hint">「不能排在一起」一定會遵守；「一起上班」「一起休假」會盡量做到，做不到時會在預覽列出。</p>
      </section>
    </>
  );
}

const samePair = (p: EmployeePair, a: number, b: number) => (p.a === a && p.b === b) || (p.a === b && p.b === a);

function PairList({
  title,
  hint,
  pairs,
  onChange,
  employees,
  nameOf,
  verb,
  clash,
}: {
  title: string;
  hint: string;
  pairs: EmployeePair[];
  onChange: (v: EmployeePair[]) => void;
  employees: Employee[];
  nameOf: (id: number) => string;
  verb: string;
  clash?: { pairs: EmployeePair[]; message: string };
}) {
  const [a, setA] = useState<number | ''>('');
  const [b, setB] = useState<number | ''>('');
  const [error, setError] = useState('');
  const option = (e: Employee) => (
    <option key={e.id} value={e.id}>
      {e.nameEn || e.nameZh}
    </option>
  );
  const add = () => {
    if (a === '' || b === '' || a === b) return;
    if (clash?.pairs.some((p) => samePair(p, a, b))) {
      setError(clash.message);
      return;
    }
    if (!pairs.some((p) => samePair(p, a, b))) onChange([...pairs, { a, b }]);
    setA('');
    setB('');
    setError('');
  };
  return (
    <div className="pair-block">
      <h3>{title}</h3>
      <p className="hint">{hint}</p>
      {pairs.length > 0 && (
        <ul className="conflict-list">
          {pairs.map((c, i) => (
            <li key={`${c.a}-${c.b}`}>
              <span>
                <b>{nameOf(c.a)}</b> 和 <b>{nameOf(c.b)}</b> {verb}
              </span>
              <button type="button" className="icon-btn" aria-label="刪除" onClick={() => onChange(pairs.filter((_, j) => j !== i))}>
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="conflict-add">
        <select value={a} onChange={(e) => (setA(e.target.value ? Number(e.target.value) : ''), setError(''))} aria-label={`${title}：員工 A`}>
          <option value="">選擇員工</option>
          {employees.map(option)}
        </select>
        <span>和</span>
        <select value={b} onChange={(e) => (setB(e.target.value ? Number(e.target.value) : ''), setError(''))} aria-label={`${title}：員工 B`}>
          <option value="">選擇員工</option>
          {employees.filter((e) => e.id !== a).map(option)}
        </select>
        <button type="button" className="btn small" disabled={a === '' || b === '' || a === b} onClick={add}>
          <Icon name="plus" size={16} /> 加入
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
