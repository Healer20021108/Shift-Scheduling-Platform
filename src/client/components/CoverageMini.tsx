import type { CoverageGap, CoverageSlot } from '../../shared/calc';
import { formatTime, type TimeFormat } from '../../shared/time';

// 七天共用刻度，讓同一高度的虛線都代表相同人數。
export function coverageScale(coverages: { slots: CoverageSlot[] }[]) {
  const peak = Math.max(4, ...coverages.flatMap(({ slots }) => slots.map((s) => s.count)));
  const height = Math.max(56, peak * 13);
  return { peak, height };
}

export function CoverageGuides({ peak, labels }: { peak: number; labels?: boolean }) {
  return [1, 2, 3].map((count) => (
    <div key={count} className={labels ? 'coverage-label' : 'coverage-guide'} style={{ bottom: `${count / peak * 100}%` }}>
      {labels && `${count}人`}
    </div>
  ));
}

export function CoverageMini({ slots, fmt, gaps, scale }: {
  slots: CoverageSlot[];
  fmt: TimeFormat;
  gaps: CoverageGap[];
  scale: ReturnType<typeof coverageScale>;
}) {
  if (!slots.length) return <span className="muted">公休</span>;
  const title = gaps.length
    ? `人力不足：${gaps.map((g) => `${formatTime(g.from, fmt)}–${formatTime(g.to, fmt)}（${g.minCount} 人，需要 ${g.need} 人）`).join('、')}`
    : '每個時段人力都足夠';
  return (
    <div className="coverage-mini week-coverage" title={title} aria-label={title} style={{ height: scale.height }}>
      <CoverageGuides peak={scale.peak} />
      {slots.map((s) => (
        <span key={s.time} className={s.count < s.need ? 'low' : ''} title={`${formatTime(s.time, fmt)} · ${s.count} 人（需要 ${s.need} 人）`}
          style={{ height: s.count ? `${s.count / scale.peak * 100}%` : s.need ? 3 : 0 }} />
      ))}
    </div>
  );
}
