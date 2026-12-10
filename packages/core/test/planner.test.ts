import { describe, expect, it } from 'vitest';
import { amountMatches, balanceAt, balanceFrom, balanceHistory, buildWeek, detectRecurring, expandPlan, matchDues, occurrences } from '../src/index.ts';

const r = (o: any) => ({ id: 'r1', name: 'Phone', kind: 'bill', amount: -80, estimated: false, frequency: 'monthly', start_date: '2026-01-31',
  end_date: null, account_id: 'chq', category_id: null, match_text: 'ROGERS', active: true, ...o });

describe('schedules', () => {
  it('monthly keeps the day, falling back to the month end', () => {
    expect(occurrences(r({}), '2026-02-01', '2026-04-30')).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
  });
  it('weekly, biweekly, yearly and end dates', () => {
    expect(occurrences(r({ frequency: 'biweekly', start_date: '2026-09-04' }), '2026-09-20', '2026-10-20')).toEqual(['2026-10-02', '2026-10-16']);
    expect(occurrences(r({ frequency: 'weekly', start_date: '2026-09-28', end_date: '2026-10-10' }), '2026-09-01', '2026-12-31')).toEqual(['2026-09-28', '2026-10-05']);
    expect(occurrences(r({ frequency: 'yearly', start_date: '2025-03-15' }), '2026-01-01', '2027-12-31')).toEqual(['2026-03-15', '2027-03-15']);
    expect(occurrences(r({ start_date: '2026-10-15' }), '2026-09-01', '2026-09-30')).toEqual([]);
  });
  it('a card bill keeps each earlier statement’s amount; later ones follow the balance', () => {
    const card = r({ name: 'Visa', amount: -1941.22, start_date: '2026-09-08', amount_until: [{ date: '2026-11-11', amount: -761.23 }, { date: '2026-10-11', amount: -540 }] });
    expect(expandPlan([card], [], '2026-10-01', '2026-12-31').map((p) => [p.date, p.amount])).toEqual([['2026-10-08', -540], ['2026-11-08', -761.23], ['2026-12-08', -1941.22]]);
  });
  it('a card bill already paid keeps its statement amount; later ones follow the balance', () => {
    const card = r({ name: 'Visa', amount: -312.4, start_date: '2026-09-11', amount_until: { date: '2026-10-14', amount: -550.03 } });
    expect(expandPlan([card], [], '2026-10-01', '2026-11-30').map((p) => [p.date, p.amount])).toEqual([['2026-10-11', -550.03], ['2026-11-11', -312.4]]);
  });
});

describe('matching due dates to transactions', () => {
  it('uses account, text, amount tolerance and date window', () => {
    expect([amountMatches(-80, -80.5, false), amountMatches(-80, -90, false), amountMatches(-80, -100, true), amountMatches(-80, 80, true)])
      .toEqual([true, false, true, false]);
    const m = matchDues(
      [{ key: 'a', date: '2026-09-15', amount: -80, accountId: 'chq', matchText: 'ROGERS', estimated: false }],
      [
        { id: 'x', date: '2026-09-15', amount: -80, accountId: 'chq', name: 'BELL', merchant: null },        // wrong payee
        { id: 'y', date: '2026-09-17', amount: -80.2, accountId: 'chq', name: 'ROGERS WIRELESS', merchant: null },
      ]);
    expect([...m]).toEqual([['a', 'y']]);
  });
});

describe('detecting recurring charges', () => {
  it('finds monthly bills and biweekly pay, ignores one-offs', () => {
    const tx = (date: string, amount: number, merchant: string) => ({ date, amount, merchant, name: merchant.toUpperCase(), account_id: 'chq', category_id: null });
    const s = detectRecurring([
      tx('2026-06-15', -80, 'Rogers'), tx('2026-07-15', -80, 'Rogers'), tx('2026-08-14', -80, 'Rogers'), tx('2026-09-15', -80, 'Rogers'),
      tx('2026-08-07', 610, 'DoorDash'), tx('2026-08-21', 540, 'DoorDash'), tx('2026-09-04', 700, 'DoorDash'), tx('2026-09-18', 655, 'DoorDash'),
      tx('2026-09-01', -300, 'Ikea'),
    ], '2026-09-30');
    expect(s.map((x) => [x.name, x.frequency, x.amount, x.estimated, x.start_date])).toEqual([
      ['DoorDash', 'biweekly', 632.5, true, '2026-09-18'],
      ['Rogers', 'monthly', -80, false, '2026-09-15'],
    ]);
  });
});

describe('weekly planner', () => {
  const planned = expandPlan(
    [r({ start_date: '2026-09-15', frequency: 'monthly', name: 'Rogers', amount: -80 }),
     r({ id: 'pay', name: 'Paycheque', kind: 'income', amount: 600, estimated: true, frequency: 'biweekly', start_date: '2026-09-04', match_text: 'DOORDASH' })],
    [{ id: 'e1', date: '2026-09-16', description: 'Move to savings', amount: -100, account_id: 'chq', to_account_id: 'sav', category_id: null,
       recurring_id: null, occurrence_date: null, skipped: false, matched_transaction_id: null }],
    '2026-09-14', '2026-09-20');
  it('expands schedules and one-offs, transfers on both accounts', () => {
    expect(planned.map((p) => [p.date, p.description, p.amount, p.accountId])).toEqual([
      ['2026-09-15', 'Rogers', -80, 'chq'], ['2026-09-16', 'Move to savings', -100, 'chq'],
      ['2026-09-16', 'Move to savings', 100, 'sav'], ['2026-09-18', 'Paycheque', 600, 'chq'],
    ]);
  });
  it('plans a bill some days before its due date when asked', () => {
    const early = expandPlan([r({ start_date: '2026-09-15', frequency: 'monthly', name: 'Visa', amount: -200, lead_days: 3 })], [], '2026-09-01', '2026-10-31');
    expect(early.map((p) => [p.date, p.occurrenceDate])).toEqual([['2026-09-12', '2026-09-15'], ['2026-10-12', '2026-10-15']]);
  });
  it('builds the week: actual replaces planned, unplanned counts, warning names the cause', () => {
    const w = buildWeek({
      weekStart: '2026-09-14', today: '2026-09-17',
      accounts: [{ id: 'chq', name: 'Chequing', startBalance: 150, buffer: 50 }],
      planned,
      actuals: [
        { id: 't1', date: '2026-09-15', amount: -80, accountId: 'chq', name: 'ROGERS', merchant: 'Rogers' },
        { id: 't2', date: '2026-09-15', amount: -25, accountId: 'chq', name: 'COFFEE', merchant: null },
      ],
    });
    const flat = w.days.flatMap((d) => d.rows.map((x) => [x.date, x.description, x.kind, x.counted, x.overdue, x.balanceAfter]));
    expect(flat).toEqual([
      ['2026-09-15', 'COFFEE', 'actual', -25, false, 125],
      ['2026-09-15', 'Rogers', 'planned', -80, false, 45],
      ['2026-09-16', 'Move to savings', 'planned', -100, true, -55],
      ['2026-09-18', 'Paycheque', 'planned', 600, false, 545],
    ]);
    expect(w.warnings).toEqual([]); // the dips on the 15th and 16th are already in the past on the 17th
    // From today on only: run the same week as if it were still the 15th.
    const early = buildWeek({ weekStart: '2026-09-14', today: '2026-09-15', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 150, buffer: 50 }], planned,
      actuals: [{ id: 't1', date: '2026-09-15', amount: -80, accountId: 'chq', name: 'ROGERS', merchant: 'Rogers' }, { id: 't2', date: '2026-09-15', amount: -25, accountId: 'chq', name: 'COFFEE', merchant: null }] });
    expect(early.warnings).toEqual([{ accountId: 'chq', date: '2026-09-15', balance: 45, buffer: 50, cause: 'Rogers' }]);
    expect(w.summary).toMatchObject({ plannedIn: 600, plannedOut: 180, actualOut: 105, unplannedOut: 25, overdue: 1 });
  });
  it('builds a whole month the same way when given its length', () => {
    const m = buildWeek({ weekStart: '2026-09-01', days: 30, today: '2026-09-17', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 150, buffer: 50 }], planned, actuals: [] });
    expect(m.days.length).toBe(30);
    expect(m.days[29].date).toBe('2026-09-30');
    expect(m.endBalance).toBe(150 - 80 - 100 + 600);
  });
  it('works out past balances', () => {
    const tx = [{ date: '2026-09-28', amount: -20 }, { date: '2026-09-30', amount: 100 }];
    expect(balanceAt(500, tx, '2026-09-29')).toBe(400);
    expect(balanceHistory(500, tx, '2026-09-30', 3, 1)).toEqual([
      { date: '2026-09-28', balance: 400 }, { date: '2026-09-29', balance: 400 }, { date: '2026-09-30', balance: 500 },
    ]);
  });
});

describe('past balances from the bank\'s saved balances', () => {
  // Today (Dec 10) the bank says 700. A deposit of 300 on Nov 20 is in the app but never happened at the bank.
  const tx = [{ date: '2026-11-05', amount: -50 }, { date: '2026-11-20', amount: 300 }, { date: '2026-12-02', amount: -100 }];
  const snaps = [{ date: '2026-11-01', balance: 850 }, { date: '2026-11-30', balance: 800 }];
  it('works back from today when nothing was saved', () => {
    expect(balanceFrom(700, '2026-12-10', tx, [], '2026-11-02')).toBe(550);
  });
  it('uses the saved balance closest to the day before', () => {
    // The wrong deposit drags everything before it down when worked back from today; the saved balances don't.
    expect(balanceAt(700, tx, '2026-11-02')).toBe(550);
    expect(balanceFrom(700, '2026-12-10', tx, snaps, '2026-11-02')).toBe(850);
    // Nov 10: forward from Nov 1 through the -50.
    expect(balanceAt(700, tx, '2026-11-10')).toBe(500);
    expect(balanceFrom(700, '2026-12-10', tx, snaps, '2026-11-10')).toBe(800);
    // Nov 25: back from Nov 30.
    expect(balanceFrom(700, '2026-12-10', tx, snaps, '2026-11-25')).toBe(800);
  });
  it('leaves out saved balances from the cut-off on, and prefers today when it is closer', () => {
    expect(balanceFrom(700, '2026-12-10', tx, snaps, '2026-11-25', '2026-11-30')).toBe(balanceFrom(700, '2026-12-10', tx, [snaps[0]], '2026-11-25'));
    expect(balanceFrom(700, '2026-12-10', tx, snaps, '2026-12-09')).toBe(700);
  });
});

describe('leaving a planned entry unmatched', () => {
  it('a transaction that would match it stays unplanned, and the entry is still to come', () => {
    const item = { key: 'e:1', date: '2026-10-10', description: 'Money from Dad', amount: 200, accountId: 'chq', categoryId: null, estimated: false,
      matchText: null, recurringId: null, occurrenceDate: null, entryId: '1', transfer: false, matchedTxnId: null };
    const txn = { id: 't1', date: '2026-10-09', amount: 200, accountId: 'chq', name: 'E-TRANSFER', merchant: null };
    const run = (noMatch: boolean) => buildWeek({ weekStart: '2026-10-05', today: '2026-10-08', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 100, buffer: 0 }],
      planned: [{ ...item, ...(noMatch ? { noMatch: true } : {}) }], actuals: [txn] }).days.flatMap((d) => d.rows);
    expect(run(false).map((r) => [r.kind, r.txn?.id ?? null])).toEqual([['planned', 't1']]);
    expect(run(true).map((r) => [r.kind, r.txn?.id ?? null]).sort()).toEqual([['actual', 't1'], ['planned', null]]);
  });
});

describe('a planned entry paid in the next week', () => {
  // Planned Saturday Oct 10, paid Tuesday Oct 13.
  const item = { key: 'r:visa:2026-10-10', date: '2026-10-10', description: 'Visa payment', amount: -300, accountId: 'chq', categoryId: null, estimated: false,
    matchText: null, recurringId: 'visa', occurrenceDate: '2026-10-10', entryId: null, transfer: false, matchedTxnId: null };
  const txn = { id: 't1', date: '2026-10-13', amount: -300, accountId: 'chq', name: 'TD BANK', merchant: null };
  const week = (weekStart: string, start: number, manual: boolean) => buildWeek({ weekStart, today: '2026-10-14', accounts: [{ id: 'chq', name: 'Chequing', startBalance: start, buffer: 0 }],
    planned: [{ ...item, ...(manual ? { matchedTxnId: 't1' } : {}) }], nearby: [{ ...item, ...(manual ? { matchedTxnId: 't1' } : {}) }], actuals: [txn] });
  for (const manual of [false, true]) {
    it(`the payment is not unplanned in the later week, and each week counts it once (${manual ? 'matched by hand' : 'matched automatically'})`, () => {
      const last = week('2026-10-04', 1000, manual), next = week('2026-10-11', 1000, manual);
      const row = last.days.flatMap((d) => d.rows)[0];
      expect([row.txn?.id, row.counted, row.paidOn]).toEqual(['t1', 0, '2026-10-13']);
      expect(last.endBalance).toBe(1000); // the money left after the week
      const paid = next.days.flatMap((d) => d.rows);
      expect(paid.map((r) => [r.kind, r.counted, r.pays?.description])).toEqual([['actual', -300, 'Visa payment']]);
      expect(next.summary.unplannedOut).toBe(0);
      expect(next.endBalance).toBe(700);
    });
  }
});

describe('an amount the bank counted that no planned entry explains', () => {
  // −$169 in today's balance (Oct 20), not listed; the balance last matched the transactions on Oct 19.
  const gap = [{ key: 'gap:chq', date: '2026-10-19', amount: -169, accountId: 'chq', loose: true }];
  const week = (weekStart: string, start: number) => buildWeek({ weekStart, today: '2026-10-20', accounts: [{ id: 'chq', name: 'Chequing', startBalance: start, buffer: 0 }],
    planned: [], actuals: [], unlisted: { chq: -169 }, unlistedKeys: [], unlistedAll: gap });
  it('a past week before it keeps it out (its start is worked back from a balance that has it)', () => {
    const v = week('2026-10-12', 31); // the balance, less nothing listed since, still has the −169 in it
    expect([v.startBalance, v.endBalance, v.days.flatMap((d) => d.rows).length]).toEqual([200, 200, 0]);
  });
  it('the week it happened shows it on its day, and ends at the bank balance', () => {
    const v = week('2026-10-19', 31);
    expect(v.startBalance).toBe(200);
    const row = v.days[0].rows[0];
    expect([row.date, row.counted, row.unlisted, row.item]).toEqual(['2026-10-19', -169, true, null]);
    expect(v.days[1].endBalance).toBe(31);
  });
});

describe('planned entries the bank has counted but not listed', () => {
  const item = (key: string, date: string, amount: number) => ({ key, date, description: key, amount, accountId: 'chq', categoryId: null, estimated: false,
    matchText: null, recurringId: null, occurrenceDate: null, entryId: key, transfer: false, matchedTxnId: null });
  const planned = [item('card', '2026-10-08', -400), item('in', '2026-10-07', 25), item('fee', '2026-10-07', -15), item('rent', '2026-10-09', -900)];
  const week = (unlisted?: Record<string, number>) => buildWeek({ weekStart: '2026-10-05', today: '2026-10-08', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 1200, buffer: 0 }], planned, actuals: [], unlisted });
  it('entries that add up to the unlisted amount count as done, not twice', () => {
    const w = week({ chq: -390 });
    const rows = w.days.flatMap((d) => d.rows);
    expect(rows.filter((r) => r.unlisted).map((r) => r.key).sort()).toEqual(['card', 'fee', 'in']);
    expect(rows.find((r) => r.key === 'fee')!.overdue).toBe(false);
    expect(w.summary.overdue).toBe(0);
    expect(w.endBalance).toBe(300); // only rent still to come
  });
  it('they move the balance on their own day, not at the start of the week', () => {
    const w = week({ chq: -390 });
    expect(w.startBalance).toBe(1590);
    expect(w.days.map((d) => d.endBalance)).toEqual([1590, 1590, 1600, 1200, 300, 300, 300]);
    expect(w.unlistedFound.map((u) => u.key).sort()).toEqual(['card', 'fee', 'in']);
  });
  it('entries marked done by hand count as done, and the rest of the gap is still matched', () => {
    // The bank's gap also holds $23.40 of other spending, so card + in + fee no longer add up on their own.
    const marked = planned.map((p) => (p.key === 'card' ? { ...p, bankDone: true } : p));
    const w = buildWeek({ weekStart: '2026-10-05', today: '2026-10-08', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 1200, buffer: 0 }], planned: marked, actuals: [], unlisted: { chq: -413.4 } });
    expect(w.unlistedFound.map((u) => u.key)).toEqual(['card']);
    const w2 = buildWeek({ weekStart: '2026-10-05', today: '2026-10-08', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 1200, buffer: 0 }], planned: marked, actuals: [], unlisted: { chq: -390 } });
    expect(w2.unlistedFound.map((u) => u.key).sort()).toEqual(['card', 'fee', 'in']);
  });
  it('a past week starts without an entry the bank did after it (worked back from a balance that has it)', () => {
    const dad = { key: 'dad', date: '2026-10-12', description: 'Money from Dad', amount: 257, accountId: 'chq', categoryId: null, estimated: false,
      matchText: null, recurringId: null, occurrenceDate: null, entryId: 'dad', transfer: false, matchedTxnId: null, bankDone: true };
    const last = buildWeek({ weekStart: '2026-10-05', today: '2026-10-13', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 570.22, buffer: 0 }],
      planned: [], actuals: [], unlistedKeys: ['dad'], unlistedAll: [{ date: dad.date, amount: 257, accountId: 'chq' }] });
    expect([last.startBalance, last.endBalance]).toEqual([313.22, 313.22]);
    const now = buildWeek({ weekStart: '2026-10-12', today: '2026-10-13', accounts: [{ id: 'chq', name: 'Chequing', startBalance: 570.22, buffer: 0 }],
      planned: [dad], actuals: [], unlistedKeys: ['dad'], unlistedAll: [{ date: dad.date, amount: 257, accountId: 'chq' }] });
    expect([now.startBalance, now.endBalance]).toEqual([313.22, 570.22]);
  });
  it('nothing is assumed when the amounts do not add up exactly', () => {
    const w = week({ chq: -391 });
    expect(w.days.flatMap((d) => d.rows).some((r) => r.unlisted)).toBe(false);
    expect(w.endBalance).toBe(-90);
  });
});
