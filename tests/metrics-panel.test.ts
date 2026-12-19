import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MetricsPanel, parseMoney } from '../src/client/components/WeekPanels';
import { laborMetrics } from '../src/shared/calc';
import { defaultSettings, type WeekMeta } from '../src/shared/types';

vi.mock('../src/client/context', () => ({
  useApp: () => ({ store: { id: 1, name: '門市', settings: defaultSettings() }, canEdit: true, run: async () => undefined }),
}));

const meta = (laborCostTarget: number | null): WeekMeta => ({
  storeId: 1, weekStart: '2026-12-14', revenueForecast: 200000, laborCostTarget, dutyManager: '', remarks: '',
});
const render = (m: WeekMeta) =>
  renderToStaticMarkup(
    createElement(MetricsPanel, {
      meta: m,
      metrics: laborMetrics(m.revenueForecast, [], [], defaultSettings(), m.laborCostTarget),
      onSaved: () => {},
    }),
  );

describe('人力指標：人力成本目標可以手動填', () => {
  it('沒填時顯示自動算出的金額，填了就標示手動和占營業額幾 %', () => {
    const auto = render(meta(null));
    expect(auto).toContain('人力成本目標');
    expect(auto).toContain('placeholder="自動：$36,000"');
    expect(auto).toContain('18%');
    const manual = render(meta(45600));
    expect(manual).toContain('value="45600"');
    expect(manual).toContain('$45,600');
    expect(manual).toContain('手動 · 營業額 22.8%');
  });

  it('金額可以加 $ 和千分位', () => {
    expect(parseMoney(' $45,600 ')).toBe(45600);
    expect(parseMoney('200000')).toBe(200000);
    expect(parseMoney('')).toBeNull();
    expect(parseMoney('12,34')).toBeNaN();
    expect(parseMoney('-5')).toBeNaN();
  });
});
