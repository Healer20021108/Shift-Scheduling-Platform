import { describe, expect, it } from 'vitest';
import { applyBatch, changedFields, checkRow, toRow } from '../src/client/views/employeeBulk';
import { defaultSettings } from '../src/shared/types';
import { makeEmployee } from './helpers';

const settings = defaultSettings();

describe('員工大量編輯', () => {
  it('只把真的有改的欄位算成修改，數字 40 和 40.0 視為相同', () => {
    const original = toRow(makeEmployee(1, { maxWeeklyHours: 40, skills: ['值班', '清帳'] }));
    expect(changedFields({ ...original, maxH: '40.0', skills: ['清帳', '值班'], nameZh: ' 員工1 ' }, original)).toEqual([]);
    expect(changedFields({ ...original, maxH: '', canOpen: false }, original)).toEqual(['canOpen', 'maxH']);
  });

  it('檢查姓名、工時與到職日，通過時產生要送出的資料', () => {
    const row = toRow(makeEmployee(2));
    expect(checkRow({ ...row, nameZh: '', nameEn: ' ' }, settings).errors.nameZh).toBe('請輸入中文或英文姓名');
    expect(checkRow({ ...row, minH: '30', maxH: '20' }, settings).errors.minH).toBe('最低工時不可高於最高工時');
    expect(checkRow({ ...row, maxD: '8' }, settings).payload).toBeNull();
    expect(checkRow({ ...row, hireDate: '2026-02-30' }, settings).errors.hireDate).toBeTruthy();
    const { payload } = checkRow({ ...row, nameEn: ' Halo ', maxH: '24', maxD: '', wage: '205', hireDate: '' }, settings);
    expect(payload).toMatchObject({ id: 2, nameEn: 'Halo', maxWeeklyHours: 24, maxDaysPerWeek: null, hourlyWage: 205, hireDate: null });
  });

  it('批次套用只改勾選的人，能力可以加上或移除', () => {
    const rows = [1, 2, 3].map((id) => toRow(makeEmployee(id, { skills: id === 2 ? ['值班'] : [] })));
    const picked = new Set([1, 2]);
    const days = applyBatch(rows, picked, { field: 'maxD', value: '4' });
    expect(days.map((r) => r.maxD)).toEqual(['4', '4', '']);
    const added = applyBatch(rows, picked, { field: 'addSkill', value: '值班' });
    expect(added.map((r) => r.skills)).toEqual([['值班'], ['值班'], []]);
    const removed = applyBatch(added, new Set([2, 3]), { field: 'removeSkill', value: '值班' });
    expect(removed.map((r) => r.skills)).toEqual([['值班'], [], []]);
    expect(applyBatch(rows, picked, { field: 'canClose', value: false }).map((r) => r.canClose)).toEqual([false, false, true]);
    expect(applyBatch(rows, picked, { field: 'employmentType', value: 'FT' })[2]).toBe(rows[2]);
    const more = applyBatch(rows, picked, { field: 'shiftPreference', value: 'more' });
    expect(more.map((r) => r.shiftPreference)).toEqual(['more', 'more', 'normal']);
    expect(changedFields(more[0], rows[0])).toEqual(['shiftPreference']);
    expect(checkRow(more[0], settings).payload).toMatchObject({ shiftPreference: 'more' });
  });
});
