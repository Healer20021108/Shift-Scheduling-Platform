import { useEffect, useState } from 'react';
import type { LaborMetrics } from '../../shared/calc';
import { WEEKDAY_ZH, shortDate, weekdayIndex } from '../../shared/dates';
import { formatHours } from '../../shared/time';
import type { DayNote, WeekMeta } from '../../shared/types';
import { api } from '../api';
import { useApp } from '../context';
import { Modal } from './ui';

const money = (n: number | null) => (n === null ? '—' : `$${Math.round(n).toLocaleString('zh-TW')}`);
const num = (n: number | null, digits = 0) => (n === null ? '—' : n.toLocaleString('zh-TW', { maximumFractionDigits: digits }));

/** 金額輸入：'$185,000'、'185000' → 185000；空白 → null；格式不對 → NaN */
export function parseMoney(text: string): number | null {
  const raw = text.trim().replace(/^\$\s*/, '');
  if (raw === '') return null;
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) return NaN;
  return Number(raw.replaceAll(',', ''));
}

/** 預估營業額、人力成本與目標排班時數 */
export function MetricsPanel({ meta, metrics, onSaved }: { meta: WeekMeta; metrics: LaborMetrics; onSaved: (m: WeekMeta) => void }) {
  const { store, canEdit, run } = useApp();
  const s = store!.settings;
  const [revenue, setRevenue] = useState(meta.revenueForecast?.toString() ?? '');
  const [laborCost, setLaborCost] = useState(meta.laborCostTarget?.toString() ?? '');
  const [dutyManager, setDutyManager] = useState(meta.dutyManager);
  const [remarks, setRemarks] = useState(meta.remarks);

  useEffect(() => {
    setRevenue(meta.revenueForecast?.toString() ?? '');
    setLaborCost(meta.laborCostTarget?.toString() ?? '');
    setDutyManager(meta.dutyManager);
    setRemarks(meta.remarks);
  }, [meta]);

  const dirty =
    revenue !== (meta.revenueForecast?.toString() ?? '') ||
    laborCost !== (meta.laborCostTarget?.toString() ?? '') ||
    dutyManager !== meta.dutyManager ||
    remarks !== meta.remarks;

  const value = parseMoney(revenue);
  const invalid = value !== null && !Number.isFinite(value);
  const cost = parseMoney(laborCost);
  const costInvalid = cost !== null && !Number.isFinite(cost);
  /** 沒有手動填時的人力成本目標（依畫面上的營業額即時計算） */
  const autoCost = value !== null && Number.isFinite(value) && value > 0 ? (value * s.laborPctTarget) / 100 : null;
  async function save() {
    if (invalid || costInvalid) return;
    const m = await run(
      () => api.saveWeek({ ...meta, revenueForecast: value, laborCostTarget: cost, dutyManager, remarks }),
      '已儲存',
    );
    if (m) onSaved(m);
  }

  const diff = metrics.diffHours;
  return (
    <section className="card metrics">
      <div className="metrics-inputs">
        <label className="field">
          <span>預估週營業額</span>
          {invalid && <small className="error-text">請輸入有效營業額</small>}
          <input inputMode="numeric" aria-invalid={invalid} value={revenue} onChange={(e) => setRevenue(e.target.value)} placeholder="例如 185000" disabled={!canEdit} />
        </label>
        <label className="field">
          <span>人力成本目標</span>
          {costInvalid && <small className="error-text">請輸入有效金額</small>}
          <input
            inputMode="numeric"
            aria-invalid={costInvalid}
            value={laborCost}
            onChange={(e) => setLaborCost(e.target.value)}
            placeholder={autoCost !== null ? `自動：${money(autoCost)}` : `營業額 × ${s.laborPctTarget}%`}
            title="留空會用預估營業額 × 人力成本目標 % 自動計算；填了就用你填的金額算目標排班時數"
            disabled={!canEdit}
          />
        </label>
        <label className="field">
          <span>值班主管</span>
          <input value={dutyManager} onChange={(e) => setDutyManager(e.target.value)} disabled={!canEdit} />
        </label>
        <label className="field grow">
          <span>本週備註</span>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} disabled={!canEdit} placeholder="例如：交接表、信差袋記得繳回" />
        </label>
        {canEdit && dirty && (
          <button className="btn primary" onClick={save} disabled={invalid || costInvalid}>
            儲存
          </button>
        )}
      </div>
      <dl className="stats">
        <div>
          <dt>人力成本目標</dt>
          {metrics.targetCostManual ? (
            <dd>
              {money(metrics.targetCost)}{' '}
              <small>手動{metrics.revenue !== null && metrics.targetCost !== null ? ` · 營業額 ${num((metrics.targetCost / metrics.revenue) * 100, 1)}%` : ''}</small>
            </dd>
          ) : (
            <dd>
              {s.laborPctTarget}% <small>{money(metrics.targetCost)}</small>
            </dd>
          )}
        </div>
        <div>
          <dt>平均時薪</dt>
          <dd>{money(s.avgWage)}</dd>
        </div>
        <div>
          <dt>目標排班時數</dt>
          <dd>{num(metrics.targetHours)}</dd>
        </div>
        <div>
          <dt>已排時數</dt>
          <dd>{formatHours(metrics.scheduledHours)}</dd>
        </div>
        <div className={diff === null ? '' : diff > 0 ? 'over' : 'under'}>
          <dt>超過 / 不足</dt>
          <dd>{diff === null ? '—' : `${diff > 0 ? '+' : ''}${num(diff, 1)}`}</dd>
        </div>
        <div>
          <dt>目標生產力</dt>
          <dd>
            {num(metrics.targetProductivity)} <small>實際 {num(metrics.scheduledProductivity)}</small>
          </dd>
        </div>
        <div>
          <dt>預估人力成本</dt>
          <dd>
            {money(metrics.estLaborCost)} <small>{metrics.estLaborPct === null ? '' : `${num(metrics.estLaborPct, 1)}%`}</small>
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** 每日：重點事項、休息說明、工作分配、早晚班值班人員 */
export function DayNoteEditor({
  note,
  suggestion,
  onClose,
  onSaved,
}: {
  note: DayNote;
  suggestion: { early: string; late: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { run } = useApp();
  const [n, setN] = useState(note);
  const set = (k: keyof DayNote) => (e: { target: { value: string } }) => setN({ ...n, [k]: e.target.value });

  async function save() {
    const ok = await run(() => api.saveDayNote(n));
    if (ok) onSaved();
  }

  return (
    <Modal
      title={`${shortDate(note.date)}（${WEEKDAY_ZH[weekdayIndex(note.date)]}）每日事項`}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={save}>
            儲存
          </button>
        </>
      }
    >
      <div className="form">
        <div className="field-row">
          <label className="field grow">
            <span>早班值班人員</span>
            <input value={n.earlyDuty} onChange={set('earlyDuty')} placeholder={suggestion.early ? `自動：${suggestion.early}` : ''} />
          </label>
          <label className="field grow">
            <span>晚班值班人員</span>
            <input value={n.lateDuty} onChange={set('lateDuty')} placeholder={suggestion.late ? `自動：${suggestion.late}` : ''} />
          </label>
        </div>
        <p className="hint">留空會依照最早上班、最晚下班且職級最高的人自動帶入。</p>
        <label className="field">
          <span>重點事項</span>
          <textarea rows={2} value={n.keyNote} onChange={set('keyNote')} placeholder="例如：新品上市、盤點" />
        </label>
        <label className="field">
          <span>休息說明</span>
          <input value={n.breakNote} onChange={set('breakNote')} placeholder="例如：Emily 14:00 休" />
        </label>
        <label className="field">
          <span>工作分配</span>
          <textarea rows={2} value={n.tasks} onChange={set('tasks')} placeholder="例如：Emily 訂甜甜圈／備品；Kelly 換錢" />
        </label>
      </div>
    </Modal>
  );
}
