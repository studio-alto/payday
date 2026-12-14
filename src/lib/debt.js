import { advanceDueDate } from './dates';
import { round2 } from './money';

export const METHODS = [
  { key: 'bola_nieve', label: 'Bola de nieve', hint: 'Prioriza el saldo más pequeño primero' },
  { key: 'avalancha', label: 'Avalancha', hint: 'Prioriza la tasa de interés más alta primero' },
];

const MONTH_LABELS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

// Total abonado (sum of every card's payment history) per month, for the last
// `monthsBack` months ending this month — used to chart the recent payment trend.
export function monthlyPaidTotals(cards, monthsBack = 6, ref = new Date()) {
  const months = Array.from({ length: monthsBack }, (_, i) => {
    const d = new Date(ref.getFullYear(), ref.getMonth() - (monthsBack - 1 - i), 1);
    return { year: d.getFullYear(), month: d.getMonth(), label: MONTH_LABELS_SHORT[d.getMonth()], total: 0 };
  });
  cards.forEach((c) => {
    c.history.forEach((h) => {
      const d = new Date(h.date + 'T00:00:00');
      const bucket = months.find((m) => m.year === d.getFullYear() && m.month === d.getMonth());
      if (bucket) bucket.total += h.amount;
    });
  });
  return months;
}

export function sortDebtsByPriority(cards, method) {
  return [...cards].sort((a, b) => {
    if (method === 'avalancha') return (b.interestRate || 0) - (a.interestRate || 0);
    return a.balance - b.balance;
  });
}

// Where a single debt ranks in the current method's payoff order (1-based), counted
// only among debts that still have a balance — the same order simulatePayoffPlan and
// computeDebtWaterfall actually pay them off in. Returns { rank: null, total } for an
// already-paid-off debt, since it has no place in the queue anymore.
export function debtPriorityRank(cards, method, cardId) {
  const open = cards.filter((c) => c.balance > 0);
  const sorted = sortDebtsByPriority(open, method);
  const idx = sorted.findIndex((c) => c.id === cardId);
  return { rank: idx === -1 ? null : idx + 1, total: open.length };
}

// Waterfall: all of `amount` goes to the top-priority debt until it's paid off,
// then the overflow rolls to the next one — how snowball/avalanche actually work for a lump sum.
export function computeDebtWaterfall(cards, method, amount) {
  const sorted = sortDebtsByPriority(cards, method).filter((c) => c.balance > 0);
  let remaining = amount;
  const allocations = [];
  for (const c of sorted) {
    if (remaining <= 0) break;
    const applied = Math.min(remaining, c.balance);
    if (applied > 0) {
      allocations.push({ cardId: c.id, name: c.name, amount: applied });
      remaining = round2(remaining - applied);
    }
  }
  return { allocations, leftover: remaining };
}

// Same shape as computeDebtWaterfall ({ allocations, leftover }), but for when the person
// picks a specific debt instead of letting the method decide — all of `amount` goes to
// that one card, up to its balance; anything past that stays as leftover (kept as
// disponible, never silently rolled onto another debt like the waterfall would).
export function computeManualDebtAllocation(cards, cardId, amount) {
  const card = cards.find((c) => c.id === cardId && c.balance > 0);
  if (!card || amount <= 0) return { allocations: [], leftover: Math.max(0, amount) };
  const applied = Math.min(amount, card.balance);
  return { allocations: applied > 0 ? [{ cardId: card.id, name: card.name, amount: applied }] : [], leftover: round2(amount - applied) };
}

// Simulates paying off all debts month by month: interest accrues, minimum payments
// keep every open card current, and `extraMonthly` rolls down the priority order
// (paying off the top debt first, then spilling onto the next one). This is the actual
// snowball/avalanche mechanic: once a debt is paid off, the minimum you were paying on
// it (plus whatever part of it wasn't needed in its final month) joins the extra and
// keeps going down the priority order, so the monthly amount put toward debt never
// shrinks. Same waterfall as above, repeated over time instead of for a single lump sum.
export function simulatePayoffPlan(cards, method, extraMonthly) {
  const MAX_MONTHS = 360;
  const working = cards
    .filter((c) => c.balance > 0)
    .map((c) => ({
      id: c.id,
      name: c.name,
      balance: c.balance,
      minPayment: c.minPayment || 0,
      interestRate: c.interestRate || 0,
      monthlyRate: c.interestRate > 0 ? Math.pow(1 + c.interestRate / 100, 1 / 12) - 1 : 0,
      payoffMonth: null,
    }));

  if (working.length === 0) {
    return { monthsToPayoff: 0, stuck: false, stuckInfo: null, surplus: 0, perCard: [] };
  }

  // Snapshot of this month's interest vs. minimum payments, at today's balances —
  // used to explain *why* the plan is stuck, in numbers the user recognizes right now
  // (not the ballooned balances 30 years into a simulation that never converges).
  const initialInterest = working.map((c) => ({
    id: c.id,
    name: c.name,
    monthlyInterest: c.balance * c.monthlyRate,
    minPayment: c.minPayment,
  }));

  let month = 0;
  // Minimums of cards already paid off in earlier months — they stop being paid to that
  // card, so they join the pool that flows to the remaining ones.
  let freedMinimums = 0;
  // Money left over after rolling through every open card this month — 0 in every
  // month but the last one (it's fully absorbed while debts remain), so whatever
  // value survives the loop is the leftover from the month everything got paid off.
  let leftoverExtra = 0;
  while (working.some((c) => c.balance > 0.01) && month < MAX_MONTHS) {
    month++;
    working.forEach((c) => {
      if (c.balance > 0) c.balance += c.balance * c.monthlyRate;
    });
    let pool = extraMonthly + freedMinimums;
    working.forEach((c) => {
      if (c.balance <= 0) return;
      const paid = Math.min(c.minPayment, c.balance);
      c.balance -= paid;
      pool += c.minPayment - paid;
    });
    const open = working
      .filter((c) => c.balance > 0.01)
      .sort((a, b) => (method === 'avalancha' ? b.interestRate - a.interestRate : a.balance - b.balance));
    for (const c of open) {
      if (pool <= 0) break;
      const pay = Math.min(pool, c.balance);
      c.balance -= pay;
      pool -= pay;
    }
    leftoverExtra = pool;
    working.forEach((c) => {
      if (c.balance <= 0.01 && c.payoffMonth === null) {
        c.payoffMonth = month;
        freedMinimums += c.minPayment;
      }
    });
  }

  const stuck = working.some((c) => c.balance > 0.01);
  let stuckInfo = null;
  if (stuck) {
    const totalMonthlyInterest = initialInterest.reduce((a, c) => a + c.monthlyInterest, 0);
    const totalMinPayments = initialInterest.reduce((a, c) => a + c.minPayment, 0);
    const gap = Math.max(0, Math.round(totalMonthlyInterest - totalMinPayments - extraMonthly));
    const worstCards = initialInterest.filter((c) => c.monthlyInterest > c.minPayment).map((c) => c.name);
    stuckInfo = {
      totalMonthlyInterest: Math.round(totalMonthlyInterest),
      totalMinPayments: Math.round(totalMinPayments),
      gap,
      worstCards,
    };
  }

  return {
    monthsToPayoff: stuck ? null : month,
    stuck,
    stuckInfo,
    surplus: stuck ? 0 : Math.round(leftoverExtra),
    perCard: [...working].sort((a, b) => (a.payoffMonth ?? Infinity) - (b.payoffMonth ?? Infinity)).map((c) => ({ id: c.id, name: c.name, payoffMonth: c.payoffMonth })),
  };
}

// Interest accruing on the balance right now, per month, at the card's rate — a concrete
// "carrying this debt costs you about $X every month" figure, independent of any plan.
export function monthlyInterestCost(card) {
  if (!(card.balance > 0) || !(card.interestRate > 0)) return 0;
  const monthlyRate = Math.pow(1 + card.interestRate / 100, 1 / 12) - 1;
  return Math.round(card.balance * monthlyRate);
}

// Simulates one card being paid off in isolation — same monthly-compounding mechanics as
// simulatePayoffPlan (interest accrues, then the minimum payment, then any extra), but
// tracks how much of everything paid ends up being interest instead of just the payoff month.
export function simulateCardPayoff(card, extraMonthly = 0) {
  if (!(card.balance > 0)) return { monthsToPayoff: 0, totalInterest: 0, stuck: false, surplus: 0 };
  const MAX_MONTHS = 360;
  const monthlyRate = card.interestRate > 0 ? Math.pow(1 + card.interestRate / 100, 1 / 12) - 1 : 0;
  let balance = card.balance;
  let month = 0;
  let totalInterest = 0;
  // How much of `extraMonthly` wasn't needed once the balance hit 0 — 0 every month
  // but the last, so its final value is what's left over the month the debt clears.
  let leftoverExtra = 0;
  while (balance > 0.01 && month < MAX_MONTHS) {
    month++;
    const interest = balance * monthlyRate;
    balance += interest;
    totalInterest += interest;
    balance -= Math.min(card.minPayment || 0, balance);
    const extraApplied = Math.min(extraMonthly, balance);
    leftoverExtra = extraMonthly - extraApplied;
    balance -= extraApplied;
  }
  const stuck = balance > 0.01;
  return { monthsToPayoff: stuck ? null : month, totalInterest: Math.round(totalInterest), stuck, surplus: stuck ? 0 : Math.round(leftoverExtra) };
}

export function formatMonthsLabel(months) {
  if (months === 0) return 'Ya no tienes deudas';
  const years = Math.floor(months / 12);
  const rem = months % 12;
  const y = years > 0 ? `${years} ${years === 1 ? 'año' : 'años'}` : '';
  const m = rem > 0 ? `${rem} ${rem === 1 ? 'mes' : 'meses'}` : '';
  return [y, m].filter(Boolean).join(' y ');
}

// Undoes what applyIncomeEffects did for this income: gives the ahorro back
// off its goal, and gives each debt allocation back onto its card's balance.
export function reverseIncomeEffects(income, goals, cards) {
  const { ahorro, goalId, debtAllocations } = income.distribution;
  let newGoals = goals;
  let newCards = cards;

  if (goalId && ahorro) {
    newGoals = goals.map((g) =>
      g.id === goalId
        ? { ...g, current: round2(g.current - ahorro), history: (g.history || []).filter((h) => h.incomeId !== income.id) }
        : g,
    );
  }
  if (debtAllocations && debtAllocations.length) {
    newCards = cards.map((c) => {
      const alloc = debtAllocations.find((a) => a.cardId === c.id);
      if (!alloc) return c;
      return { ...c, balance: round2(c.balance + alloc.amount), history: c.history.filter((h) => h.incomeId !== income.id) };
    });
  }
  return { goals: newGoals, cards: newCards };
}

// Adds the ahorro amount onto its chosen goal, and runs the debt waterfall against
// `cards`, applying each allocation as a tagged payment. Returns the debtAllocations
// actually applied so the caller can store them on the income for a future reversal.
export function applyIncomeEffects(income, goals, cards, debtMethod) {
  const { ahorro, tarjeta, goalId, tarjetaCardId } = income.distribution;

  const newGoals =
    goalId && ahorro > 0
      ? goals.map((g) =>
          g.id === goalId
            ? { ...g, current: round2(g.current + ahorro), history: [...(g.history || []), { date: income.date, amount: ahorro, incomeId: income.id }] }
            : g,
        )
      : goals;

  // A person can either let the method (bola de nieve/avalancha) decide, or pick one
  // debt by hand — same allocation shape either way, so everything downstream (history
  // tagging, reversal, totals) doesn't need to know which one produced it.
  const { allocations } = tarjetaCardId
    ? computeManualDebtAllocation(cards, tarjetaCardId, tarjeta)
    : computeDebtWaterfall(cards, debtMethod, tarjeta);
  const newCards = cards.map((c) => {
    const alloc = allocations.find((a) => a.cardId === c.id);
    if (!alloc) return c;
    return {
      ...c,
      balance: round2(Math.max(0, c.balance - alloc.amount)),
      history: [...c.history, { date: income.date, amount: alloc.amount, note: `Automático · ${income.name || 'Ingreso'}`, incomeId: income.id }],
    };
  });

  return { goals: newGoals, cards: newCards, debtAllocations: allocations.map(({ cardId, amount }) => ({ cardId, amount })) };
}

// A payment made by hand moves the debt's due date forward. It remembers where the date
// was and where it went, so deleting it can put it back.
export function addPayment(card, entry) {
  const dueAfter = advanceDueDate(card.nextPayment, entry.date);
  return {
    ...card,
    balance: round2(Math.max(0, card.balance - entry.amount)),
    nextPayment: dueAfter,
    history: [...card.history, { ...entry, dueBefore: card.nextPayment, dueAfter }],
  };
}

// The date only moves back if it's still where this payment left it: a later payment or a
// date changed by hand takes precedence.
export function removePayment(card, index) {
  const entry = card.history[index];
  const movedTheDate = entry.dueAfter && card.nextPayment === entry.dueAfter;
  return {
    ...card,
    balance: round2(card.balance + entry.amount),
    nextPayment: movedTheDate ? entry.dueBefore : card.nextPayment,
    history: card.history.filter((_, i) => i !== index),
  };
}
