import { useMemo, useState } from 'react';
import { autoBreak, entryHours, scheduleWarnings, shiftSpan, staffingDemand } from '../../shared/calc';
import { WEEKDAY_ZH, weekdayIndex, shortDate, addDays } from '../../shared/dates';
import { formatHours, formatTime } from '../../shared/time';
import { ENTRY_TYPE_LABEL, type Employee, type Entry, type EntryInput, type EntryType } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { Icon, Modal, Segmented, TimeSelect } from './ui';
import { tagClass } from './shift';

export interface EditTarget {
  date: string;
  employee: Employee | null;
  entry: Entry | null;
}

const TYPES: EntryType[] = ['shift', 'off_request', 'off_assigned', 'leave'];

/** 新增 / 修改一格班表 */
export function EntryEditor({
  target,
  allEntries,
  onClose,
  onSaved,
  onReplace,
  guestNames = [],
}: {
  target: EditTarget;
  /** 過去用過的支援人員姓名，方便選取 */
  guestNames?: string[];
  /** 用來即時檢查勞基法提醒（應包含前 7 天） */
  allEntries: Entry[];
  onClose: () => void;
  onSaved: () => void;
  /** 換人：打開單日調整，列出這天可以頂替的人 */
  onReplace?: () => void;
}) {
  const { store, stores, timeFormat: fmt, run } = useApp();
  const settings = store!.settings;
  const { date, employee, entry } = target;
  const isGuest = !employee;
  const weekday = weekdayIndex(date);
  const demand = staffingDemand(settings, weekday);

  const [type, setType] = useState<EntryType>(entry?.type ?? 'shift');
  const [start, setStart] = useState<number | null>(entry?.start ?? null);
  const [end, setEnd] = useState<number | null>(entry?.end ?? null);
  const [breakHours, setBreakHours] = useState<number | null>(entry?.breakHours ?? null);
  const [tag, setTag] = useState(entry?.tag ?? '');
  const [location, setLocation] = useState(entry?.location ?? '');
  const [training, setTraining] = useState(entry?.training ?? false);
  const [note, setNote] = useState(entry?.note ?? '');
  const [guestName, setGuestName] = useState(entry?.guestName ?? '');
  const [saving, setSaving] = useState(false);

  const draft: EntryInput = {
    id: entry?.id,
    storeId: store!.id,
    date,
    employeeId: employee?.id ?? null,
    guestName: isGuest ? guestName.trim() : null,
    type,
    start: type === 'shift' ? start : null,
    end: type === 'shift' ? end : null,
    breakHours: type === 'shift' ? breakHours : null,
    tag: type === 'shift' ? tag.trim() : '',
    location: type === 'shift' ? location.trim() : '',
    training: type === 'shift' && training,
    note: note.trim(),
  };
  const span = shiftSpan(draft);
  const breakInvalid = span > 0 && (breakHours ?? autoBreak(span, settings)) >= span;
  const valid = type !== 'shift' || (span > 0 && !breakInvalid);
  const hours = valid ? entryHours(draft, settings) : 0;

  const warnings = useMemo(() => {
    if (!employee || !valid) return [];
    const others = allEntries.filter((e) => !(e.employeeId === employee.id && e.date === date));
    const withDraft = [...others, { ...draft, id: draft.id ?? -1 } as Entry];
    const dates = [date, addDays(date, 1)];
    return scheduleWarnings(dates, withDraft, [employee], settings).filter((w) => w.date !== null);
  }, [employee, valid, allEntries, date, type, start, end, breakHours, settings]);

  const otherStores = stores.filter((s) => s.id !== store!.id).map((s) => s.name);
  const extras = [draft.tag, draft.location && `支援${draft.location}`, draft.training && '教育訓練', draft.note && '已填備註']
    .filter(Boolean)
    .join('、');
  const noteField = (
    <label className="field">
      <span>備註</span>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：14:00 休息、補星圖卡" />
    </label>
  );

  async function save() {
    if (!valid) return;
    if (isGuest && !guestName.trim()) return;
    setSaving(true);
    const ok = await run(() => api.saveEntry(store!.id, draft));
    setSaving(false);
    if (ok) onSaved();
  }

  async function remove() {
    if (!entry) return;
    setSaving(true);
    const ok = await run(() => api.deleteEntry(store!.id, entry.id).then(() => true));
    setSaving(false);
    if (ok) onSaved();
  }

  const title = (
    <>
      {employee ? employee.nameEn || employee.nameZh : '支援人員'}
      <span className="muted">
        {' '}
        · {shortDate(date)}（{WEEKDAY_ZH[weekday]}）
      </span>
    </>
  );

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          {entry && (
            <button className="btn danger-ghost" onClick={remove} disabled={saving}>
              清除
            </button>
          )}
          {onReplace && (
            <button className="btn" onClick={onReplace} disabled={saving} title="列出這天可以頂替的人與時段">
              <Icon name="swap" size={15} /> 換人
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save} disabled={saving || !valid || (isGuest && !guestName.trim())}>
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
        {isGuest ? (
          <label className="field">
            <span>支援人員姓名</span>
            <input value={guestName} onChange={(e) => setGuestName(e.target.value)} placeholder="例如：Halo（星塵站）" autoFocus list="guest-list" />
            <datalist id="guest-list">
              {guestNames.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </label>
        ) : (
          <Segmented value={type} onChange={setType} options={TYPES.map((t) => ({ value: t, label: ENTRY_TYPE_LABEL[t] }))} />
        )}

        {type === 'shift' ? (
          <>
            {settings.templates.length > 0 && (
              <div className="field">
                <span>常用班別</span>
                <div className="chip-row">
                  {settings.templates.map((t) => (
                    <button
                      type="button"
                      key={`${t.name}-${t.start}-${t.end}`}
                      className={`chip-btn${start === t.start && end === t.end ? ' active' : ''}`}
                      onClick={() => {
                        setStart(t.start);
                        setEnd(t.end);
                      }}
                    >
                      <b>{t.name}</b> {formatTime(t.start, fmt)}–{formatTime(t.end, fmt)}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="field-row">
              <label className="field">
                <span>上班</span>
                <TimeSelect label="上班時間" value={start} onChange={setStart} fmt={fmt} step={0.25} from={0} to={24} />
              </label>
              <label className="field">
                <span>下班</span>
                <TimeSelect label="下班時間" value={end} onChange={setEnd} fmt={fmt} step={0.25} from={0.25} to={30} />
              </label>
              <label className="field">
                <span>休息</span>
                <select
                  value={breakHours === null ? 'auto' : String(breakHours)}
                  onChange={(e) => setBreakHours(e.target.value === 'auto' ? null : Number(e.target.value))}
                >
                  <option value="auto">自動（{formatHours(autoBreak(span, settings))}）</option>
                  {Array.from(new Set([0, 0.25, 0.5, 0.75, 1, 1.5, 2, ...(breakHours === null ? [] : [breakHours])])).map((h) => (
                    <option key={h} value={h}>
                      {formatHours(h)} 小時
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className={`calc-line${valid ? '' : ' invalid'}`}>
              {valid ? (
                <>
                  班長 {formatHours(span)} 小時，扣休息後 <b>{formatHours(hours)}</b> 小時
                  {employee?.hireDate && date < employee.hireDate && <span className="error-text"> 尚未到職</span>}
                  {!location && !demand.req.length && <span className="error-text"> 門市公休</span>}
                  {!location && demand.req.length > 0 && (start! < demand.start || end! > demand.end) && (
                    <span className="muted">（排班時段 {formatTime(demand.start, fmt)}–{formatTime(demand.end, fmt)}）</span>
                  )}
                </>
              ) : start !== null && end !== null ? (
                breakInvalid ? '休息時間必須短於班別長度' : '下班時間要晚於上班時間'
              ) : (
                settings.templates.length ? '請選擇上下班時間或常用班別' : '請選擇上下班時間'
              )}
            </div>

            {warnings.length > 0 && (
              <ul className="warn-list">
                {warnings.map((w, i) => (
                  <li key={i} className={w.level}>
                    {w.date !== date ? `${shortDate(w.date!)}：` : ''}
                    {w.message}
                  </li>
                ))}
              </ul>
            )}

            <details className="advanced-settings">
              <summary>
                進階設定
                <small>{extras || (isGuest ? '班別標記、備註' : '班別標記、外店支援、教育訓練、備註')}</small>
              </summary>
              <div className="form">
                <div className="field">
                  <span>班別標記</span>
                  <div className="chip-row">
                    {settings.tags.map((t) => (
                      <button
                        type="button"
                        key={t}
                        className={`chip-btn tag-${tagClass(t)}${tag === t ? ' active' : ''}`}
                        aria-pressed={tag === t}
                        onClick={() => setTag(tag === t ? '' : t)}
                      >
                        {t}
                      </button>
                    ))}
                    <input className="chip-input" value={settings.tags.includes(tag) ? '' : tag} onChange={(e) => setTag(e.target.value)} placeholder="自訂…" aria-label="自訂班別標記" />
                  </div>
                </div>
                {!isGuest && (
                  <div className="field-row">
                    <label className="field grow">
                      <span>到其他門市支援</span>
                      <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="留空 = 在本店" list="store-list" />
                      <datalist id="store-list">
                        {otherStores.map((s) => (
                          <option key={s} value={s} />
                        ))}
                      </datalist>
                    </label>
                    <label className="field check">
                      <input type="checkbox" checked={training} onChange={(e) => setTraining(e.target.checked)} />
                      <span>教育訓練</span>
                    </label>
                  </div>
                )}
                {noteField}
              </div>
            </details>
          </>
        ) : noteField}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
