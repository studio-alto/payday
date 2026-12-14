import { describe, it, expect } from 'vitest';
import { buildReminderPlan } from './push';

const data = {
  user: { currency: 'COP' },
  incomes: [{ id: 'a', name: 'Cliente X', amount: 650000, date: '2026-12-20', estado: 'proyectado' }],
  expenses: [{ id: 'e', name: 'Internet', amount: 85000, dueDay: 16, history: [] }],
  cards: [],
};

const at = (month, day) => new Date(2026, month - 1, day, 9).getTime();

describe('buildReminderPlan', () => {
  const plan = buildReminderPlan(data, new Date(2026, 11, 14, 8));

  it('rings at 9:00 the day before and the day of a due date, and the day of an income', () => {
    expect(plan.times.slice(0, 3)).toEqual([at(12, 15), at(12, 16), at(12, 20)]);
    expect(plan.byTime[at(12, 15)]).toEqual(['Mañana · Vence: Internet · $85.000']);
    expect(plan.byTime[at(12, 16)]).toEqual(['Hoy · Vence: Internet · $85.000']);
    expect(plan.byTime[at(12, 20)]).toEqual(['Hoy · Te llega: Cliente X · $650.000']);
  });

  it('keeps the text of a time that just passed but does not send that time again', () => {
    const later = buildReminderPlan(data, new Date(2026, 11, 16, 10));
    expect(later.times).not.toContain(at(12, 16));
    expect(later.byTime[at(12, 16)]).toEqual(['Hoy · Vence: Internet · $85.000']);
  });

  it('has nothing to send for empty data', () => {
    expect(buildReminderPlan({}, new Date(2026, 11, 14))).toEqual({ times: [], byTime: {} });
  });
});
