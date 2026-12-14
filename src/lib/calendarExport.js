import { addMonthsISO, daysInMonth, isoOffset, isSameMonth } from './dates';
import { fmt } from './format';

// Reminders for the phone's own calendar app, as a plain .ics file: no account, no
// permissions, nothing leaves the device except through whatever the person picks in
// the share sheet. It's a snapshot of what's coming (re-exporting updates it — every
// event has a stable UID, so calendars replace instead of duplicating).
const MONTHS_AHEAD = 3;

const ymd = (iso) => iso.replace(/-/g, '');

// iCalendar TEXT escaping: backslash, semicolon, comma and newlines.
function escapeText(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

// Content lines are limited to 75 octets; longer ones continue on the next line after a
// single space. Counts UTF-8 bytes (accents, "·") and never splits a character.
function fold(line) {
  const encoder = new TextEncoder();
  const parts = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    const limit = parts.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      parts.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.map((p, i) => (i === 0 ? p : ` ${p}`)).join('\r\n');
}

// The due day of month `offset` months from `now`, clamped to that month's length
// (a 31st becomes the 28th/30th instead of rolling into the next month).
function monthlyDate(dueDay, offset, now) {
  const ref = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const day = Math.min(Math.max(1, Number(dueDay) || 1), daysInMonth(ref));
  return `${ref.getFullYear()}-${String(ref.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Everything worth a reminder, as { uid, date, summary, alarms }:
//   - incomes still "por recibir" (a heads-up the day they're due)
//   - each fixed expense's next few due dates
//   - each open debt's next payment, repeated monthly
export function buildCalendarEvents(data, now = new Date()) {
  const currency = data.user?.currency || 'COP';
  const today = isoOffset(0, now);
  const events = [];

  (data.incomes || []).forEach((i) => {
    if (i.estado === 'proyectado' && i.date >= today) {
      events.push({
        uid: `payday-ingreso-${i.id}-${i.date}`,
        date: i.date,
        summary: `Te llega: ${i.name || 'Ingreso'} · ${fmt(i.amount, currency)}`,
        alarms: ['PT9H'],
      });
    }
  });

  (data.expenses || [])
    .filter((e) => !e.archived)
    .forEach((e) => {
      const paidThisMonth = (e.history || []).some((h) => isSameMonth(h.date, now));
      let added = 0;
      for (let k = 0; added < MONTHS_AHEAD && k <= MONTHS_AHEAD; k++) {
        const date = monthlyDate(e.dueDay, k, now);
        if (date < today) continue;
        if (k === 0 && paidThisMonth) continue;
        added++;
        events.push({
          uid: `payday-gasto-${e.id}-${date}`,
          date,
          summary: `Vence: ${e.name} · ${fmt(e.amount, currency)}`,
          alarms: ['-PT15H', 'PT9H'],
        });
      }
    });

  (data.cards || [])
    .filter((c) => !c.archived && c.balance > 0 && c.nextPayment)
    .forEach((c) => {
      const first = new Date(`${c.nextPayment}T00:00:00`);
      if (Number.isNaN(first.getTime())) return;
      for (let k = 0; k < MONTHS_AHEAD; k++) {
        const date = addMonthsISO(k, first);
        if (date < today) continue;
        events.push({
          uid: `payday-deuda-${c.id}-${date}`,
          date,
          summary: c.minPayment ? `Pago de deuda: ${c.name} · ${fmt(c.minPayment, currency)}` : `Pago de deuda: ${c.name}`,
          alarms: ['-PT15H', 'PT9H'],
        });
      }
    });

  return events.sort((a, b) => a.date.localeCompare(b.date) || a.summary.localeCompare(b.summary));
}

// All-day events (DTEND is the day after, as the spec wants). Each alarm is measured
// from midnight starting the event day: -PT15H = 9:00 the day before, PT9H = 9:00 that day.
export function buildIcs(events, now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Studio Alto//Payday//ES', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Payday'];

  events.forEach((ev) => {
    const next = isoOffset(1, new Date(`${ev.date}T00:00:00`));
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.uid}@paydaypwa.com`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${ymd(ev.date)}`,
      `DTEND;VALUE=DATE:${ymd(next)}`,
      `SUMMARY:${escapeText(ev.summary)}`,
      'TRANSP:TRANSPARENT',
    );
    ev.alarms.forEach((trigger) => {
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(ev.summary)}`, `TRIGGER:${trigger}`, 'END:VALARM');
    });
    lines.push('END:VEVENT');
  });

  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

function downloadIcs(blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'payday-recordatorios.ics';
  a.click();
  URL.revokeObjectURL(url);
}

// Same two-step as the JSON backup (lib/backup.js): hand the file to the native share
// sheet where the phone offers it (so it can go straight to the Calendar app), and
// fall back to a plain download otherwise. Returns how many reminders were exported,
// or 0 (nothing downloaded) when there's nothing upcoming.
export async function exportCalendarReminders(data, now = new Date()) {
  const events = buildCalendarEvents(data, now);
  if (events.length === 0) return { count: 0 };

  const ics = buildIcs(events, now);
  const file = new File([ics], 'payday-recordatorios.ics', { type: 'text/calendar' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Recordatorios de Payday' });
      return { count: events.length, method: 'shared' };
    } catch {
      // cancelled or failed — fall back to a plain download below
    }
  }
  downloadIcs(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  return { count: events.length, method: 'downloaded' };
}
