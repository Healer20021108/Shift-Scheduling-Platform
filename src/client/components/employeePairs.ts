import type { AutoRules, EmployeePair } from '../../shared/types';

export const pairFields = [
  { key: 'conflicts', title: '不能排在一起', verb: '不排在同一時段', hint: '同一天的上班時間不會重疊。' },
  { key: 'together', title: '要一起上班', verb: '一起上班', hint: '同一天上班，短班的時段完全落在長班內，適合帶新人或一起通勤。' },
  { key: 'offTogether', title: '要一起休假', verb: '一起休假', hint: '上班天數多的人休假時，另一人也休。上班時段不限。' },
] as const;

export type PairKind = (typeof pairFields)[number]['key'];
export type PairDrafts = Partial<Record<PairKind, Partial<EmployeePair>>>;

export const samePair = (p: EmployeePair, { a, b }: Partial<EmployeePair>) =>
  (p.a === a && p.b === b) || (p.a === b && p.b === a);

/** 儲存設定與再加一組共用同一份檢查結果，保留清單和當前選擇直到儲存成功。 */
export function preparePairs(rules: AutoRules, drafts: PairDrafts) {
  const auto = { ...rules };
  const errors: Partial<Record<PairKind, string>> = {};
  for (const { key, title } of pairFields) {
    const { a, b } = drafts[key] ?? {};
    if (!a && !b) continue;
    if (!a || !b || a === b) {
      errors[key] = `「${title}」請選兩位不同的員工，或清除選擇。`;
      continue;
    }
    if (rules[key].some((pair) => samePair(pair, { a, b }))) continue;
    if (rules[key].length >= 100) {
      errors[key] = `「${title}」最多可設定 100 組。`;
      continue;
    }
    auto[key] = [...rules[key], { a, b }];
  }

  // 同時檢查清單與尚未按「再加一組」的兩個選擇，包含反向選取。
  for (const key of ['conflicts', 'together'] as const) {
    const { a, b } = drafts[key] ?? {};
    const opposite = key === 'conflicts' ? auto.together : auto.conflicts;
    if (a && b && opposite.some((pair) => samePair(pair, { a, b }))) {
      errors[key] = '同一組員工不能同時設定「不能排在一起」和「要一起上班」。';
    }
  }
  return { auto, drafts, errors };
}
