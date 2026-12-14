import { describe, it, expect } from 'vitest';
import {
  sortDebtsByPriority,
  computeDebtWaterfall,
  computeManualDebtAllocation,
  simulatePayoffPlan,
  simulateCardPayoff,
  monthlyInterestCost,
  formatMonthsLabel,
  monthlyPaidTotals,
  reverseIncomeEffects,
  applyIncomeEffects,
  addPayment, removePayment } from './debt';

const smallLow = { id: 'small_low', name: 'Chica, interés bajo', balance: 100, interestRate: 5 };
const bigHigh = { id: 'big_high', name: 'Grande, interés alto', balance: 500, interestRate: 30 };

describe('sortDebtsByPriority', () => {
  it('bola_nieve: smallest balance first', () => {
    const sorted = sortDebtsByPriority([bigHigh, smallLow], 'bola_nieve');
    expect(sorted.map((c) => c.id)).toEqual(['small_low', 'big_high']);
  });

  it('avalancha: highest interest rate first', () => {
    const sorted = sortDebtsByPriority([smallLow, bigHigh], 'avalancha');
    expect(sorted.map((c) => c.id)).toEqual(['big_high', 'small_low']);
  });
});

describe('computeManualDebtAllocation', () => {
  const cards = [smallLow, bigHigh];

  it('sends the full amount to the chosen card, ignoring priority order', () => {
    const { allocations, leftover } = computeManualDebtAllocation(cards, 'big_high', 50);
    expect(allocations).toEqual([{ cardId: 'big_high', name: 'Grande, interés alto', amount: 50 }]);
    expect(leftover).toBe(0);
  });

  it('caps at the balance and reports the rest as leftover, without rolling to another card', () => {
    const { allocations, leftover } = computeManualDebtAllocation(cards, 'small_low', 150);
    expect(allocations).toEqual([{ cardId: 'small_low', name: 'Chica, interés bajo', amount: 100 }]);
    expect(leftover).toBe(50);
  });

  it('returns all-leftover for an unknown or already-paid-off card', () => {
    expect(computeManualDebtAllocation(cards, 'missing', 50)).toEqual({ allocations: [], leftover: 50 });
    expect(computeManualDebtAllocation([{ ...smallLow, balance: 0 }], 'small_low', 50)).toEqual({ allocations: [], leftover: 50 });
  });

  it('does nothing with a zero or negative amount', () => {
    expect(computeManualDebtAllocation(cards, 'small_low', 0)).toEqual({ allocations: [], leftover: 0 });
  });
});

describe('computeDebtWaterfall', () => {
  const cards = [smallLow, bigHigh];

  it('a lump sum smaller than the priority debt goes entirely to it', () => {
    const { allocations, leftover } = computeDebtWaterfall(cards, 'bola_nieve', 50);
    expect(allocations).toEqual([{ cardId: 'small_low', name: 'Chica, interés bajo', amount: 50 }]);
    expect(leftover).toBe(0);
  });

  it('overflow rolls from the paid-off priority debt to the next one', () => {
    const { allocations, leftover } = computeDebtWaterfall(cards, 'bola_nieve', 150);
    expect(allocations).toEqual([
      { cardId: 'small_low', name: 'Chica, interés bajo', amount: 100 },
      { cardId: 'big_high', name: 'Grande, interés alto', amount: 50 },
    ]);
    expect(leftover).toBe(0);
  });

  it('keeps cents clean when a payment with cents rolls over', () => {
    const { allocations, leftover } = computeDebtWaterfall(cards, 'bola_nieve', 100.1);
    expect(allocations.map((a) => a.amount)).toEqual([100, 0.1]);
    expect(leftover).toBe(0);
  });

  it('reports leftover when the amount exceeds total debt', () => {
    const { allocations, leftover } = computeDebtWaterfall(cards, 'bola_nieve', 700);
    expect(allocations.reduce((a, x) => a + x.amount, 0)).toBe(600);
    expect(leftover).toBe(100);
  });

  it('avalancha attacks the highest interest rate first, not the smallest balance', () => {
    const { allocations } = computeDebtWaterfall(cards, 'avalancha', 50);
    expect(allocations).toEqual([{ cardId: 'big_high', name: 'Grande, interés alto', amount: 50 }]);
  });

  it('no debt left to pay: empty allocations, full leftover', () => {
    const { allocations, leftover } = computeDebtWaterfall([{ ...smallLow, balance: 0 }], 'bola_nieve', 100);
    expect(allocations).toEqual([]);
    expect(leftover).toBe(100);
  });
});

describe('simulatePayoffPlan', () => {
  it('no debt: pays off immediately, no simulation needed', () => {
    const plan = simulatePayoffPlan([{ ...smallLow, balance: 0 }], 'bola_nieve', 0);
    expect(plan).toEqual({ monthsToPayoff: 0, stuck: false, stuckInfo: null, surplus: 0, perCard: [] });
  });

  it('a minimum payment that exactly covers the balance pays it off in one month', () => {
    const plan = simulatePayoffPlan([{ id: 'a', name: 'A', balance: 1000, interestRate: 0, minPayment: 1000 }], 'bola_nieve', 0);
    expect(plan.monthsToPayoff).toBe(1);
    expect(plan.perCard).toEqual([{ id: 'a', name: 'A', payoffMonth: 1 }]);
  });

  it('no interest, fixed minimum payment: months = balance / minPayment', () => {
    const plan = simulatePayoffPlan([{ id: 'a', name: 'A', balance: 1000, interestRate: 0, minPayment: 100 }], 'bola_nieve', 0);
    expect(plan.monthsToPayoff).toBe(10);
    expect(plan.stuck).toBe(false);
  });

  it('an extra monthly payment shortens the payoff time', () => {
    const plan = simulatePayoffPlan([{ id: 'a', name: 'A', balance: 1000, interestRate: 0, minPayment: 100 }], 'bola_nieve', 100);
    expect(plan.monthsToPayoff).toBe(5);
  });

  it('gets stuck when the minimum payment never covers the interest', () => {
    const plan = simulatePayoffPlan([{ id: 'a', name: 'A', balance: 1000, interestRate: 1000, minPayment: 1 }], 'bola_nieve', 0);
    expect(plan.stuck).toBe(true);
    expect(plan.monthsToPayoff).toBeNull();
    expect(plan.stuckInfo.worstCards).toEqual(['A']);
    expect(plan.stuckInfo.gap).toBeGreaterThan(0);
  });

  it('bola_nieve pays off the smaller debt first even if the extra could clear the bigger one faster', () => {
    const cards = [
      { id: 'small', name: 'Small', balance: 100, interestRate: 0, minPayment: 0 },
      { id: 'big', name: 'Big', balance: 1000, interestRate: 0, minPayment: 0 },
    ];
    const plan = simulatePayoffPlan(cards, 'bola_nieve', 100);
    const small = plan.perCard.find((c) => c.id === 'small');
    const big = plan.perCard.find((c) => c.id === 'big');
    expect(small.payoffMonth).toBeLessThan(big.payoffMonth);
  });

  it('rolls the minimum of a paid-off debt onto the next one (the actual snowball)', () => {
    const cards = [
      { id: 'a', name: 'A', balance: 100, interestRate: 0, minPayment: 100 },
      { id: 'b', name: 'B', balance: 300, interestRate: 0, minPayment: 100 },
    ];
    const plan = simulatePayoffPlan(cards, 'bola_nieve', 0);
    // Month 1: A cleared (100) and B down to 200. Month 2: B's 100 + A's freed 100 clears it.
    expect(plan.perCard.find((c) => c.id === 'a').payoffMonth).toBe(1);
    expect(plan.perCard.find((c) => c.id === 'b').payoffMonth).toBe(2);
    expect(plan.monthsToPayoff).toBe(2);
  });

  it('the unused part of a final-month minimum also flows to the other debts that same month', () => {
    const cards = [
      { id: 'a', name: 'A', balance: 30, interestRate: 0, minPayment: 100 },
      { id: 'b', name: 'B', balance: 170, interestRate: 0, minPayment: 100 },
    ];
    const plan = simulatePayoffPlan(cards, 'bola_nieve', 0);
    // A only needs 30 of its 100; the other 70 plus B's own 100 clears B (170) the same month.
    expect(plan.monthsToPayoff).toBe(1);
  });

  it('reports how much of an oversized extra payment is left unapplied once every debt clears', () => {
    const cards = [{ id: 'a', name: 'A', balance: 1000, interestRate: 0, minPayment: 0 }];
    const plan = simulatePayoffPlan(cards, 'bola_nieve', 1000000);
    expect(plan.stuck).toBe(false);
    expect(plan.monthsToPayoff).toBe(1);
    expect(plan.surplus).toBe(999000);
  });
});

describe('monthlyInterestCost', () => {
  it('is 0 with no balance', () => {
    expect(monthlyInterestCost({ balance: 0, interestRate: 24 })).toBe(0);
  });

  it('is 0 with no interest rate', () => {
    expect(monthlyInterestCost({ balance: 1000000, interestRate: 0 })).toBe(0);
  });

  it('computes the monthly interest on the current balance from the E.A. rate', () => {
    const card = { balance: 1000000, interestRate: 24 };
    const expected = Math.round(1000000 * (Math.pow(1.24, 1 / 12) - 1));
    expect(monthlyInterestCost(card)).toBe(expected);
  });
});

describe('simulateCardPayoff', () => {
  it('is instantly paid off with no balance', () => {
    expect(simulateCardPayoff({ balance: 0, interestRate: 20, minPayment: 100 })).toEqual({ monthsToPayoff: 0, totalInterest: 0, stuck: false, surplus: 0 });
  });

  it('with no interest, total interest is 0 and months = balance / minPayment', () => {
    const result = simulateCardPayoff({ balance: 1000, interestRate: 0, minPayment: 100 });
    expect(result).toEqual({ monthsToPayoff: 10, totalInterest: 0, stuck: false, surplus: 0 });
  });

  it('accrues interest when a rate is set, taking at least as long as with no interest', () => {
    const noInterest = simulateCardPayoff({ balance: 1000, interestRate: 0, minPayment: 100 });
    const withInterest = simulateCardPayoff({ balance: 1000, interestRate: 30, minPayment: 100 });
    expect(withInterest.totalInterest).toBeGreaterThan(0);
    expect(withInterest.monthsToPayoff).toBeGreaterThanOrEqual(noInterest.monthsToPayoff);
  });

  it('gets stuck when the minimum payment never covers the accruing interest', () => {
    const result = simulateCardPayoff({ balance: 1000, interestRate: 1000, minPayment: 1 });
    expect(result.stuck).toBe(true);
    expect(result.monthsToPayoff).toBeNull();
  });

  it('extra monthly payments reduce total interest paid and time to pay off', () => {
    const base = simulateCardPayoff({ balance: 1000, interestRate: 30, minPayment: 100 }, 0);
    const withExtra = simulateCardPayoff({ balance: 1000, interestRate: 30, minPayment: 100 }, 200);
    expect(withExtra.totalInterest).toBeLessThan(base.totalInterest);
    expect(withExtra.monthsToPayoff).toBeLessThan(base.monthsToPayoff);
  });

  it('reports how much of an oversized extra payment goes unused once the balance clears', () => {
    const result = simulateCardPayoff({ balance: 1000, interestRate: 0, minPayment: 0 }, 1000000);
    expect(result.stuck).toBe(false);
    expect(result.monthsToPayoff).toBe(1);
    expect(result.surplus).toBe(999000);
  });

  it('surplus is 0 when the extra payment is exactly what is needed', () => {
    const result = simulateCardPayoff({ balance: 1000, interestRate: 0, minPayment: 0 }, 1000);
    expect(result.surplus).toBe(0);
  });
});

describe('formatMonthsLabel', () => {
  it.each([
    [0, 'Ya no tienes deudas'],
    [1, '1 mes'],
    [5, '5 meses'],
    [12, '1 año'],
    [14, '1 año y 2 meses'],
    [24, '2 años'],
  ])('formatMonthsLabel(%i) -> %s', (months, expected) => {
    expect(formatMonthsLabel(months)).toBe(expected);
  });
});

describe('monthlyPaidTotals', () => {
  it('buckets payment history by month within the window and ignores dates outside it', () => {
    const cards = [
      {
        history: [
          { date: '2026-05-01', amount: 999 }, // outside the 3-month window below
          { date: '2026-07-15', amount: 100 },
          { date: '2026-08-01', amount: 50 },
        ],
      },
    ];
    const result = monthlyPaidTotals(cards, 3, new Date(2026, 7, 27));
    expect(result.map((m) => m.total)).toEqual([0, 100, 50]);
    expect(result.map((m) => m.label)).toEqual(['Jun', 'Jul', 'Ago']);
  });
});

describe('applyIncomeEffects / reverseIncomeEffects round-trip', () => {
  it('reversing an applied income restores goals and cards to their original state', () => {
    const goals = [{ id: 'g1', current: 0, target: 1000 }];
    const cards = [{ id: 'c1', name: 'Tarjeta', balance: 500, interestRate: 0, minPayment: 0, history: [] }];
    const income = {
      id: 'i1',
      name: 'Test',
      date: '2026-08-01',
      distribution: { ahorro: 100, tarjeta: 200, goalId: 'g1' },
    };

    const applied = applyIncomeEffects(income, goals, cards, 'bola_nieve');
    expect(applied.goals[0].current).toBe(100);
    expect(applied.goals[0].history).toEqual([{ date: '2026-08-01', amount: 100, incomeId: 'i1' }]);
    expect(applied.cards[0].balance).toBe(300);
    expect(applied.cards[0].history).toHaveLength(1);

    const appliedIncome = { ...income, distribution: { ...income.distribution, debtAllocations: applied.debtAllocations } };
    const reversed = reverseIncomeEffects(appliedIncome, applied.goals, applied.cards);

    expect(reversed.goals[0].current).toBe(0);
    expect(reversed.goals[0].history).toEqual([]);
    expect(reversed.cards[0].balance).toBe(500);
    expect(reversed.cards[0].history).toEqual([]);
  });
});

describe('addPayment / removePayment', () => {
  const card = { id: 'c1', balance: 900000, nextPayment: '2026-12-20', history: [] };
  const pay = (c, amount) => addPayment(c, { date: '2026-12-14', amount });

  it('moves the due date forward and puts it back when the payment is deleted', () => {
    const paid = pay(card, 100000.5);
    expect(paid.balance).toBe(799999.5);
    expect(paid.nextPayment).toBe('2027-01-20');
    const undone = removePayment(paid, 0);
    expect(undone.balance).toBe(900000);
    expect(undone.nextPayment).toBe('2026-12-20');
    expect(undone.history).toEqual([]);
  });

  it('steps back one payment at a time, newest first', () => {
    const twice = pay(pay(card, 100000), 100000);
    expect(removePayment(twice, 0).nextPayment).toBe(twice.nextPayment);
    const once = removePayment(twice, 1);
    expect(once.nextPayment).toBe('2027-01-20');
    expect(removePayment(once, 0).nextPayment).toBe('2026-12-20');
  });

  it('leaves a date changed by hand, and payments saved before this, as they are', () => {
    const edited = { ...pay(card, 100000), nextPayment: '2027-02-05' };
    expect(removePayment(edited, 0).nextPayment).toBe('2027-02-05');
    const old = { ...card, history: [{ date: '2026-11-20', amount: 50000 }] };
    expect(removePayment(old, 0).nextPayment).toBe('2026-12-20');
  });
});
