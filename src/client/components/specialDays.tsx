import { useCallback, useEffect, useMemo, useState } from 'react';
import { WEEKDAY_ZH, addDays, diffDays, isValidDate, shortDate, todayLocal, weekdayIndex } from '../../shared/dates';
import { formatTime, type TimeFormat } from '../../shared/time';
import type { SpecialDay } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { Icon, Modal, Segmented, TimeSelect } from './ui';

/** 「14:00–22:00 至少 4 人」「整天至少 3 人」；只是標記時回傳空字串 */
export function specialNeedText(sp: SpecialDay, fmt: TimeFormat): string {
  if (sp.minStaff === null) return '';
  if (sp.from === null && sp.to === null) return `整天至少 ${sp.minStaff} 人`;
  const from = sp.from === null ? '開店' : formatTime(sp.from, fmt);
  const to = sp.to === null ? '打烊' : formatTime(sp.to, fmt);
  return `${from}–${to} 至少 ${sp.minStaff} 人`;
}

export function specialTitle(sp: SpecialDay, fmt: TimeFormat): string {
  return [sp.name, specialNeedText(sp, fmt), sp.note].filter(Boolean).join(' · ');
}

/** 日期旁的特殊日小標籤；有設定人力時用橘色 */
export function SpecialBadge({ sp, fmt }: { sp: SpecialDay | undefined; fmt: TimeFormat }) {
  if (!sp) return null;
  return (
    <span className={`special-badge${sp.minStaff !== null ? ' need' : ''}`} title={specialTitle(sp, fmt)}>
      {sp.name}
    </span>
  );
}

const dayLabel = (d: string) => `${shortDate(d)}（${WEEKDAY_ZH[weekdayIndex(d)]}）`;

export function dateRangeLabel(dates: string[]): string {
  if (dates.length === 1) return dayLabel(dates[0]);
  return `${dayLabel(dates[0])} – ${dayLabel(dates[dates.length - 1])}`;
}

interface SpecialGroup {
  dates: string[];
  first: SpecialDay;
}

/** 連續幾天、設定相同的特殊日併成一筆（例如春節三天） */
function groupSpecialDays(list: SpecialDay[]): SpecialGroup[] {
  const groups: SpecialGroup[] = [];
  for (const sp of list) {
    const last = groups[groups.length - 1];
    const f = last?.first;
    if (
      last &&
      diffDays(last.dates[last.dates.length - 1], sp.date) === 1 &&
      f.name === sp.name &&
      f.from === sp.from &&
      f.to === sp.to &&
      f.minStaff === sp.minStaff &&
      f.note === sp.note
    ) {
      last.dates.push(sp.date);
    } else {
      groups.push({ dates: [sp.date], first: sp });
    }
  }
  return groups;
}

function untilText(today: string, date: string): string {
  const n = diffDays(today, date);
  if (n <= 0) return '今天';
  if (n === 1) return '明天';
  return `還有 ${n} 天`;
}

/** 設定頁：節日與特殊日 */
export function SpecialDaysCard() {
  const { store, canEdit, run, timeFormat: fmt } = useApp();
  const [list, setList] = useState<SpecialDay[] | null>(null);
  const [editing, setEditing] = useState<SpecialGroup | 'new' | null>(null);
  const today = todayLocal();

  const load = useCallback(async () => setList(await api.specialDays(store!.id, today)), [store, today]);
  useEffect(() => {
    run(load);
  }, [load, run]);

  const groups = useMemo(() => groupSpecialDays(list ?? []), [list]);

  async function remove(g: SpecialGroup) {
    if (!window.confirm(`刪除「${g.first.name}」（${dateRangeLabel(g.dates)}）？`)) return;
    const ok = await run(async () => {
      await api.deleteSpecialDays(store!.id, g.dates);
      return true;
    }, '已刪除');
    if (ok) await run(load);
  }

  return (
    <section className="card" id="special-days">
      <h2>節日與特殊日</h2>
      <p className="hint">
        過年過節、活動這類可能比較忙的日子，可以先記下來並設定那天至少要幾個人。自動排班會照這個人數排，週班表、月班表和員工的可上班月曆上也會標出來。
      </p>
      {list === null ? (
        <p className="hint">載入中…</p>
      ) : groups.length === 0 ? (
        <p className="hint">還沒有設定接下來的特殊日。</p>
      ) : (
        <ul className="special-list">
          {groups.map((g) => {
            const need = specialNeedText(g.first, fmt);
            return (
              <li key={g.dates[0]}>
                <div className="sl-date">
                  <b>{dateRangeLabel(g.dates)}</b>
                  <small>{untilText(today, g.dates[0])}</small>
                </div>
                <div className="sl-main">
                  <span className={`special-badge${g.first.minStaff !== null ? ' need' : ''}`}>{g.first.name}</span>
                  <span className={need ? 'sl-need' : 'muted'}>{need || '只標記，不加人力'}</span>
                  {g.first.note && <small className="muted">{g.first.note}</small>}
                </div>
                {canEdit && (
                  <div className="sl-actions">
                    <button className="btn small" onClick={() => setEditing(g)}>
                      編輯
                    </button>
                    <button className="btn small danger-ghost" onClick={() => remove(g)}>
                      刪除
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canEdit && (
        <div>
          <button className="btn small" onClick={() => setEditing('new')}>
            <Icon name="plus" size={16} /> 新增特殊日
          </button>
        </div>
      )}
      {editing && (
        <SpecialDayEditor
          group={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await run(load);
          }}
        />
      )}
    </section>
  );
}

const NAME_SUGGESTIONS = ['除夕', '春節', '元宵節', '情人節', '清明連假', '母親節', '端午節', '中秋節', '雙十連假', '聖誕夜', '聖誕節', '跨年夜', '元旦', '週年慶'];

function SpecialDayEditor({ group, onClose, onSaved }: { group: SpecialGroup | null; onClose: () => void; onSaved: () => void }) {
  const { store, run, timeFormat: fmt } = useApp();
  const settings = store!.settings;
  const first = group?.first;
  const [start, setStart] = useState(group?.dates[0] ?? todayLocal());
  const [end, setEnd] = useState(group && group.dates.length > 1 ? group.dates[group.dates.length - 1] : '');
  const [name, setName] = useState(first?.name ?? '');
  const [need, setNeed] = useState<'staff' | 'mark'>(first && first.minStaff === null ? 'mark' : 'staff');
  const [whole, setWhole] = useState<'all' | 'part'>(first && (first.from !== null || first.to !== null) ? 'part' : 'all');
  const bh = settings.businessHours[weekdayIndex(isValidDate(start) ? start : todayLocal())];
  const [from, setFrom] = useState<number>(first?.from ?? bh.open);
  const [to, setTo] = useState<number>(first?.to ?? bh.close);
  const [min, setMin] = useState(String(first?.minStaff ?? Math.max(settings.minStaff + 1, 3)));
  const [note, setNote] = useState(first?.note ?? '');

  const last = end && isValidDate(end) ? end : start;
  const span = isValidDate(start) && isValidDate(last) ? diffDays(start, last) : -1;
  const minNum = Number(min);
  const error = !isValidDate(start)
    ? '請選擇日期'
    : span < 0
      ? '結束日期要在開始日期之後'
      : span > 30
        ? '一次最多設定 31 天'
        : !name.trim()
          ? '請輸入名稱'
          : need === 'staff' && (!Number.isInteger(minNum) || minNum < 1 || minNum > 50)
            ? '人數請填 1～50'
            : need === 'staff' && whole === 'part' && to <= from
              ? '時段的結束時間要晚於開始時間'
              : '';

  async function save() {
    if (error) return;
    const dates = Array.from({ length: span + 1 }, (_, i) => addDays(start, i));
    const removed = (group?.dates ?? []).filter((d) => !dates.includes(d));
    const ok = await run(async () => {
      if (removed.length) await api.deleteSpecialDays(store!.id, removed);
      return api.saveSpecialDays(store!.id, {
        dates,
        name: name.trim(),
        from: need === 'staff' && whole === 'part' ? from : null,
        to: need === 'staff' && whole === 'part' ? to : null,
        minStaff: need === 'staff' ? minNum : null,
        note: note.trim(),
      });
    }, '已儲存');
    if (ok) onSaved();
  }

  return (
    <Modal
      title={group ? '編輯特殊日' : '新增特殊日'}
      onClose={onClose}
      footer={
        <>
          {error && <span className="hint">{error}</span>}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={Boolean(error)}>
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
            <span>日期</span>
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </label>
          <label className="field grow">
            <span>到（連續幾天才要填）</span>
            <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
          </label>
        </div>
        <label className="field">
          <span>名稱</span>
          <input value={name} onChange={(e) => setName(e.target.value)} list="special-names" placeholder="例如：除夕、週年慶" maxLength={20} />
          <datalist id="special-names">
            {NAME_SUGGESTIONS.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </label>
        <div className="field">
          <span>人力</span>
          <Segmented
            small
            value={need}
            onChange={setNeed}
            options={[
              { value: 'staff', label: '需要多一點人力' },
              { value: 'mark', label: '只標記' },
            ]}
          />
        </div>
        {need === 'staff' && (
          <div className="field-row special-need">
            <div className="field">
              <span>時段</span>
              <Segmented
                small
                value={whole}
                onChange={setWhole}
                options={[
                  { value: 'all', label: '整天' },
                  { value: 'part', label: '指定時段' },
                ]}
              />
            </div>
            {whole === 'part' && (
              <div className="field">
                <span>從／到</span>
                <span className="avail-range">
                  <TimeSelect label="從" value={from} fmt={fmt} to={30} step={0.25} onChange={setFrom} />
                  <span>到</span>
                  <TimeSelect label="到" value={to} fmt={fmt} to={30} step={0.25} onChange={setTo} />
                </span>
              </div>
            )}
            <label className="field">
              <span>至少幾人</span>
              <input value={min} onChange={(e) => setMin(e.target.value)} inputMode="numeric" className="input-narrow" />
            </label>
          </div>
        )}
        <label className="field">
          <span>備註（選填）</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：禮盒取貨、可能提早打烊" maxLength={200} />
        </label>
        <p className="hint">平常的人力需求在「自動排班規則」設定；這裡的人數只在這幾天、這個時段取代平常的最低人數（取較高的那個）。</p>
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
