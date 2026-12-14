import { describe, it, expect } from 'vitest';
import { buildCalendarEvents, buildIcs } from './calendarExport';

const now = new Date(2026, 10, 3); // 3 Nov 2026

const base = {
  user: { currency: 'COP' },
  incomes: [
    { id: 'a', name: 'Cliente X', amount: 650000, date: '2026-11-06', estado: 'proyectado' },
    { id: 'b', name: 'Ya recibido', amount: 100, date: '2026-11-05', estado: 'confirmado' },
    { id: 'c', name: 'Pasado', amount: 100, date: '2026-10-01', estado: 'proyectado' },
  ],
  expenses: [
    { id: 'e1', name: 'Internet', amount: 85990.5, dueDay: 15, history: [] },
    { id: 'e2', name: 'Netflix', amount: 40000, dueDay: 20, history: [{ date: '2026-11-02', amount: 40000 }] },
    { id: 'e3', name: 'Viejo', amount: 1, dueDay: 10, archived: true, history: [] },
    { id: 'e4', name: 'Seguro', amount: 90000, dueDay: 31, history: [] },
  ],
  cards: [
    { id: 'k1', name: 'Nu', balance: 1000, minPayment: 180000, nextPayment: '2026-11-08', history: [] },
    { id: 'k2', name: 'Pagada', balance: 0, minPayment: 1, nextPayment: '2026-11-09', history: [] },
  ],
};

describe('buildCalendarEvents', () => {
  const events = buildCalendarEvents(base, now);
  const titles = events.map((e) => e.summary);

  it('includes upcoming incomes, fixed expenses and open debts, soonest first', () => {
    expect(events[0].date <= events[events.length - 1].date).toBe(true);
    expect(titles).toContain('Te llega: Cliente X · $650.000');
    expect(titles).toContain('Vence: Internet · $85.990,50');
    expect(titles).toContain('Pago de deuda: Nu · $180.000');
  });

  it('skips confirmed/past incomes, archived expenses, paid-off debts', () => {
    const joined = titles.join('|');
    expect(joined).not.toMatch(/Ya recibido|Pasado|Viejo|Pagada/);
  });

  it('skips an expense already paid this month, and still gives three upcoming due dates', () => {
    const netflix = events.filter((e) => e.summary.startsWith('Vence: Netflix'));
    expect(netflix.map((e) => e.date)).toEqual(['2026-12-20', '2027-01-20', '2027-02-20']);
  });

  it('repeats monthly and clamps a 31st to the last day of shorter months', () => {
    const seguro = events.filter((e) => e.summary.startsWith('Vence: Seguro')).map((e) => e.date);
    expect(seguro).toEqual(['2026-11-30', '2026-12-31', '2027-01-31']);
    const nu = events.filter((e) => e.summary.startsWith('Pago de deuda: Nu')).map((e) => e.date);
    expect(nu).toEqual(['2026-11-08', '2026-12-08', '2027-01-08']);
  });

  it('gives every event a stable, unique id so re-importing replaces instead of duplicating', () => {
    const again = buildCalendarEvents(base, now);
    expect(again.map((e) => e.uid)).toEqual(events.map((e) => e.uid));
    expect(new Set(events.map((e) => e.uid)).size).toBe(events.length);
  });

  it('copes with empty data', () => {
    expect(buildCalendarEvents({}, now)).toEqual([]);
  });
});

describe('buildIcs', () => {
  const ics = buildIcs([{ uid: 'payday-x-1', date: '2026-11-30', summary: 'Vence: Café, té; "x" · $1.000', alarms: ['-PT15H', 'PT9H'] }], now);

  it('is a well-formed all-day calendar with CRLF line endings', () => {
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('DTSTART;VALUE=DATE:20261130');
    expect(ics).toContain('DTEND;VALUE=DATE:20261201');
    expect(ics).toContain('UID:payday-x-1@paydaypwa.com');
    expect(ics).toContain('TRIGGER:-PT15H');
    expect(ics).toContain('TRIGGER:PT9H');
    expect(ics.replace(/\r\n/g, '').includes('\n')).toBe(false);
  });

  it('escapes commas and semicolons in text', () => {
    expect(ics).toContain('SUMMARY:Vence: Café\\, té\\; "x" · $1.000');
  });

  it('folds lines longer than 75 bytes without splitting characters', () => {
    const long = buildIcs([{ uid: 'u', date: '2026-11-30', summary: 'Pago de deuda: ' + 'ñandú '.repeat(30), alarms: [] }], now);
    const encoder = new TextEncoder();
    long.split('\r\n').forEach((line) => expect(encoder.encode(line).length).toBeLessThanOrEqual(75));
    expect(long.replace(/\r\n /g, '')).toContain('ñandú ñandú');
  });
});
