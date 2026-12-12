import { describe, expect, it } from 'vitest';
import { preparePairs } from '../src/client/components/employeePairs';
import { defaultAutoRules } from '../src/shared/types';

describe('儲存設定時納入員工搭配', () => {
  const ab = { a: 1, b: 2 };
  const ba = { a: 2, b: 1 };
  const cd = { a: 3, b: 4 };

  it('直接儲存三種規則的選擇，保留原清單和其他設定', () => {
    const rules = { ...defaultAutoRules(), together: [ab], openPrep: 0.5 };
    const conflict = { a: 1, b: 4 };
    const { auto, errors } = preparePairs(rules, { conflicts: conflict, together: cd, offTogether: cd });
    expect(errors).toEqual({});
    expect(auto).toEqual({ ...rules, conflicts: [conflict], together: [ab, cd], offTogether: [cd] });
    expect(rules.together).toEqual([ab]);
  });

  it('按再加一組後，最後一組可隨其他類別直接儲存', () => {
    const rules = { ...defaultAutoRules(), openPrep: 0.5 };
    const first = preparePairs(rules, { together: ab });
    expect(first.auto.together).toEqual([ab]);
    const { auto, errors } = preparePairs(first.auto, { together: cd, conflicts: { a: 1, b: 4 }, offTogether: ab });
    expect(errors).toEqual({});
    expect(auto).toEqual({ ...rules, together: [ab, cd], conflicts: [{ a: 1, b: 4 }], offTogether: [ab] });
    expect(rules.together).toEqual([]);
    expect(first.auto.together).toEqual([ab]);
  });

  it('重選同一組或將兩位員工反向選取都只保留一筆', () => {
    const rules = { ...defaultAutoRules(), together: [ab], conflicts: [cd] };
    const { auto, errors } = preparePairs(rules, { together: ba, conflicts: cd });
    expect(errors).toEqual({});
    expect(auto).toEqual(rules);
  });

  it('只選一位或同一人時提示，清除選擇後可儲存其他設定', () => {
    const rules = defaultAutoRules();
    for (const draft of [{ a: 1 }, { b: 2 }, { a: 1, b: 1 }]) {
      const result = preparePairs(rules, { offTogether: draft });
      expect(result.errors.offTogether).toContain('要一起休假');
      expect(result.auto.offTogether).toEqual([]);
    }
    expect(preparePairs(rules, { offTogether: {} }).errors).toEqual({});
  });

  it('既有規則和待儲存的規則都能攔下反向衝突', () => {
    const rules = defaultAutoRules();
    expect(preparePairs({ ...rules, conflicts: [ab] }, { together: ba }).errors.together).toContain('不能同時');
    expect(preparePairs({ ...rules, together: [ba] }, { conflicts: ab }).errors.conflicts).toContain('不能同時');
    const { errors } = preparePairs(rules, { conflicts: ab, together: ba });
    expect(errors.together).toContain('不能同時');
    expect(errors.conflicts).toContain('不能同時');
  });
});
