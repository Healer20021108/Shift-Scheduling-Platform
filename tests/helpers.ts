import type { Employee, Entry } from '../src/shared/types';

let nextId = 1;

export function makeEmployee(id: number, over: Partial<Employee> = {}): Employee {
  return {
    id,
    storeId: 1,
    code: String(id),
    nameZh: `員工${id}`,
    nameEn: `E${id}`,
    hireDate: '2024-01-01',
    position: 'PT時薪人員',
    employmentType: 'PT',
    hourlyWage: 200,
    active: true,
    sortOrder: id,
    skills: [],
    canOpen: true,
    canClose: true,
    minWeeklyHours: null,
    maxWeeklyHours: null,
    maxDaysPerWeek: null,
    shiftPreference: 'normal',
    ...over,
  };
}

export function makeShift(employeeId: number | null, date: string, start: number, end: number, extra: Partial<Entry> = {}): Entry {
  return {
    id: nextId++,
    storeId: 1,
    date,
    employeeId,
    guestName: employeeId === null ? '支援' : null,
    type: 'shift',
    start,
    end,
    breakHours: null,
    tag: '',
    location: '',
    training: false,
    note: '',
    ...extra,
  };
}

export function makeOff(employeeId: number, date: string, type: Entry['type'] = 'off_request'): Entry {
  return { ...makeShift(employeeId, date, 0, 0), type, start: null, end: null };
}
