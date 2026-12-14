import { beforeEach, describe, expect, it } from 'vitest';
import { computePeriodSavings } from '../pages/Savings';
import {
  getPeriodIncome,
  getTotalDedicated,
  potsToCreateForPeriod,
  scopeExtraIncomeToOwnPeriods,
  useStore,
} from '../store';
import type { Category, IncomeEntry, PayPeriod, Pot } from '../types';

const memory = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memory.set(k, v);
    },
    removeItem: (k: string) => {
      memory.delete(k);
    },
    clear: () => memory.clear(),
  },
  configurable: true,
});

const period: PayPeriod = {
  id: 'pp-b',
  start: '2026-09-21',
  end: '2026-10-18',
};

describe('extra income pots', () => {
  beforeEach(() => {
    memory.clear();
    useStore.getState().clearAll();
    const s = useStore.getState();
    if (!s.periods.some((p) => p.id === period.id)) {
      useStore.setState({
        periods: [...s.periods, period].sort((a, b) => a.start.localeCompare(b.start)),
        selectedPeriodId: period.id,
      });
    } else {
      useStore.setState({ selectedPeriodId: period.id });
    }
  });

  it('bumps income and dedicated equally when adding extra income', () => {
    const pid = useStore.getState().selectedPeriodId;
    useStore.getState().setIncomeLump(pid, 4000);
    const beforeIncome = getPeriodIncome(
      pid,
      useStore.getState().periodMetas,
      useStore.getState().incomeEntries,
    );
    const beforeDedicated = getTotalDedicated(
      useStore.getState().categories,
      useStore.getState().pots,
      pid,
    );

    useStore.getState().addExtraIncome({
      label: 'Tax refund',
      amount: 500,
      periodId: pid,
      date: period.start,
    });

    const after = useStore.getState();
    const income = getPeriodIncome(pid, after.periodMetas, after.incomeEntries);
    const dedicated = getTotalDedicated(after.categories, after.pots, pid);
    expect(income - beforeIncome).toBe(500);
    expect(dedicated - beforeDedicated).toBe(500);
    expect(income - dedicated).toBe(beforeIncome - beforeDedicated);

    const pot = after.pots.find(
      (p) => p.periodId === pid && p.name.toLowerCase() === 'tax refund',
    );
    expect(pot?.openingAmount).toBe(500);
    expect(after.incomeEntries.some((e) => e.kind === 'extra' && e.potId === pot?.id)).toBe(true);
  });

  it('accumulates the same label into one pot', () => {
    const pid = useStore.getState().selectedPeriodId;
    useStore.getState().addExtraIncome({ label: 'Per diem', amount: 100, periodId: pid });
    useStore.getState().addExtraIncome({ label: 'per diem', amount: 50, periodId: pid });
    const pots = useStore
      .getState()
      .pots.filter((p) => p.periodId === pid && p.name.toLowerCase() === 'per diem');
    expect(pots).toHaveLength(1);
    expect(pots[0].openingAmount).toBe(150);
  });

  it('counts extra-income pot remaining in savings fund', () => {
    const pid = useStore.getState().selectedPeriodId;
    const periods = useStore.getState().periods;
    const p = periods.find((x) => x.id === pid)!;
    useStore.getState().addExtraIncome({
      label: 'Tax refund',
      amount: 500,
      periodId: pid,
      date: p.start,
    });
    useStore.getState().ensurePeriodPots(pid);
    const state = useStore.getState();
    const savings = computePeriodSavings(p, state.pots, state.expenses, state.incomeEntries);
    expect(savings.savingsFundRemaining).toBeGreaterThanOrEqual(500);
    expect(savings.leftoverPots.some((x) => /tax refund/i.test(x.name))).toBe(false);
  });

  it('deleting extra income shrinks or removes the pot', () => {
    const pid = useStore.getState().selectedPeriodId;
    const id = useStore.getState().addExtraIncome({
      label: 'Company check',
      amount: 200,
      periodId: pid,
    });
    expect(id).toBeTruthy();
    useStore.getState().deleteIncomeEntry(id);
    const after = useStore.getState();
    expect(
      after.pots.some((p) => p.periodId === pid && /company check/i.test(p.name)),
    ).toBe(false);
    expect(after.incomeEntries.some((e) => e.id === id)).toBe(false);
  });

  it('deleting one of two entries leaves the remainder on the pot', () => {
    const pid = useStore.getState().selectedPeriodId;
    const a = useStore.getState().addExtraIncome({
      label: 'Per diem',
      amount: 100,
      periodId: pid,
    });
    useStore.getState().addExtraIncome({ label: 'Per diem', amount: 40, periodId: pid });
    useStore.getState().deleteIncomeEntry(a);
    const pot = useStore
      .getState()
      .pots.find((p) => p.periodId === pid && p.name.toLowerCase() === 'per diem');
    expect(pot?.openingAmount).toBe(40);
  });

  it('does not auto-create extra-income pots in other periods', () => {
    const pid = useStore.getState().selectedPeriodId;
    useStore.getState().addExtraIncome({
      label: 'Tax refund',
      amount: 500,
      periodId: pid,
    });
    const state = useStore.getState();
    const cat = state.categories.find((c) => /tax refund/i.test(c.name));
    expect(cat?.extraIncomeOnly).toBe(true);
    const otherId = state.periods.find((p) => p.id !== pid)?.id ?? 'pp-a';
    expect(potsToCreateForPeriod(state.categories, state.pots, otherId, state.periods)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ name: expect.stringMatching(/tax refund/i) })]),
    );
    useStore.getState().ensurePeriodPots(otherId);
    expect(
      useStore.getState().pots.some((p) => p.periodId === otherId && /tax refund/i.test(p.name)),
    ).toBe(false);
  });

  it('scopeExtraIncomeToOwnPeriods drops pots carried into other periods', () => {
    const categories: Category[] = [
      { id: 'c1', name: 'Tax refund', budgetsByPeriod: {}, extraIncomeOnly: true },
      { id: 'c2', name: 'Food', budgetsByPeriod: {} },
    ];
    const pots: Pot[] = [
      { id: 'p1', name: 'Tax refund', openingAmount: 500, periodId: 'pp-b', createdAt: 't' },
      { id: 'p2', name: 'Tax refund', openingAmount: 500, periodId: 'pp-c', createdAt: 't' },
      { id: 'p3', name: 'Food', openingAmount: 400, periodId: 'pp-c', createdAt: 't' },
    ];
    const income: IncomeEntry[] = [
      {
        id: 'i1',
        amount: 500,
        label: 'Tax refund',
        date: '2026-09-21',
        periodId: 'pp-b',
        kind: 'extra',
        potId: 'p1',
      },
    ];
    const scoped = scopeExtraIncomeToOwnPeriods(categories, pots, income);
    expect(scoped.pots.map((p) => p.id)).toEqual(['p1', 'p3']);
  });
});
