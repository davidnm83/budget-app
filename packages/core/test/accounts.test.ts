import { describe, expect, it } from 'vitest';
import { cardStatement, statementDate, plansBilled, fitMinimumRule, minimumPayment, minimumRuleText, statementCharges, transfersOnStatement, findTransferTxns, radarTransfers, transferProgress, transferLedger, leftOn, regularFromInterest, statementInterest, dueDatesUntil, transferPlan, transferPaceAt, debtPaydown, cardCycle, cardInterest, cardStatus, loanSummary, monthlyFlow, utilization } from '../src/index.ts';

describe('loan payoff', () => {
  const txns = [
    { date: '2026-07-02', amount: 400, name: 'PAYMENT' }, { date: '2026-07-28', amount: -80, name: 'Interest Accrued' },
    { date: '2026-08-02', amount: 400, name: 'PAYMENT' }, { date: '2026-08-28', amount: -78, name: 'Interest Accrued' },
    { date: '2026-09-02', amount: 400, name: 'PAYMENT' }, { date: '2026-09-28', amount: -76, name: 'Interest Accrued' },
  ];
  it('estimates months left from the last 2 months', () => {
    const s = loanSummary(15000, txns, '2026-10-01');
    expect(s.perMonth).toEqual({ payment: 400, interest: 77, principal: 323 });
    expect([s.status, s.monthsLeft, s.payoffDate]).toEqual(['ok', 42, '2030-04-01']);
    expect(s.interestLeft).toBe(1703.42); // 400 × 41.76 months − 15,000
    expect([s.paymentsToDate, s.interestToDate]).toEqual([1200, 234]);
  });
  it('says when it cannot estimate', () => {
    expect(loanSummary(15000, txns.slice(4), '2026-10-01').status).toBe('not-enough-history');
    expect(loanSummary(50000, txns.map((t) => (t.amount < 0 ? { ...t, amount: -450 } : t)), '2026-10-01').status).toBe('payments-dont-cover');
  });
});

describe('credit cards', () => {
  it('works out the cycle around today', () => {
    expect(cardCycle('2026-10-01', 20, 10)).toEqual({ lastClose: '2026-09-20', nextClose: '2026-10-20', prevClose: '2026-08-20', due: '2026-10-10', cycleDays: 30, daysToDue: 9 });
    // A bank that closes on the Monday when the day falls on a weekend: Aug 16 2026 was a Sunday.
    expect(cardCycle('2026-10-06', 16, 13, true)).toMatchObject({ lastClose: '2026-09-16', prevClose: '2026-08-17', nextClose: '2026-10-16' });
    expect(cardCycle('2026-08-16', 16, 13, true).lastClose).toBe('2026-07-16'); // the Sunday itself: August's statement hasn't closed yet
    expect(cardCycle('2026-10-06', 16, 13).prevClose).toBe('2026-08-16');
    expect(cardCycle('2026-10-25', 20, 10).due).toBe('2026-11-10');
    expect(cardCycle('2026-03-01', 31, 25).lastClose).toBe('2026-02-28');
  });
  it('knows what is left on the statement, interest and utilisation', () => {
    const s = cardStatus(500, [{ date: '2026-09-25', amount: -100 }, { date: '2026-09-28', amount: 300 }, { date: '2026-09-10', amount: -50 }], '2026-09-20', 30, 20.99);
    expect([s.statementOwed, s.paidSince, s.leftToPay, s.spentThisCycle]).toEqual([700, 300, 400, 100]);
    expect(s.interestIfUnpaid).toBe(cardInterest(450, 20.99, 30));
    expect(utilization(500, 2000)).toBe(0.25);
    expect(utilization(500, null)).toBeNull();
  });
});

describe('cash flow', () => {
  it('sums money in and out by month', () => {
    expect(monthlyFlow([{ date: '2026-09-03', amount: 100 }, { date: '2026-09-04', amount: -40 }, { date: '2026-10-01', amount: -5 }], '2026-10-01', 2))
      .toEqual([{ month: '2026-09-01', in: 100, out: 40 }, { month: '2026-10-01', in: 0, out: 5 }]);
  });
});

describe('balance transfers', () => {
  const bt = { id: 'b', fromAccountId: 'old', toAccountId: 'new', amount: 3000, fee: 90, date: '2026-09-01', promoApr: 0, promoEnd: '2027-03-01' };
  it('what is left and a month to clear it before the promo ends', () => {
    const p = transferProgress(bt, 3500, '2026-10-06');
    expect(p.remaining).toBe(3090); // the card also has $410 of new spending, which isn't the transfer
    expect(p.monthsLeft).toBe(5);
    expect(p.perMonth).toBe(618);
    expect(transferProgress(bt, 1200, '2026-10-06').remaining).toBe(1200);
    expect(transferProgress(bt, 1200, '2027-03-05').ended).toBe(true);
  });
  it('finds its transactions on both cards', () => {
    const rows = [
      { id: 'x', account_id: 'old', date: '2026-09-02', amount: 3000 },
      { id: 'y', account_id: 'new', date: '2026-09-01', amount: -3000 },
      { id: 'z', account_id: 'new', date: '2026-09-20', amount: -90 },
      { id: 'w', account_id: 'new', date: '2026-09-03', amount: -45 },
    ];
    const f = findTransferTxns(bt, rows);
    expect([f.out?.id, f.into?.id, f.fee?.id]).toEqual(['x', 'y', 'z']);
  });
  it('Radar: promo ending soon, or ended', () => {
    expect(radarTransfers([{ id: 'b', to: 'Visa', remaining: 1200, promoEnd: '2026-11-15', daysLeft: 40, perMonth: 600 }])[0].severity).toBe('heads');
    expect(radarTransfers([{ id: 'b', to: 'Visa', remaining: 1200, promoEnd: '2026-10-01', daysLeft: -5, perMonth: null }])[0].severity).toBe('act');
    expect(radarTransfers([{ id: 'b', to: 'Visa', remaining: 0, promoEnd: '2026-11-15', daysLeft: 40, perMonth: 0 }])).toEqual([]);
  });
});

describe('statements with a balance transfer', () => {
  it('a promo transfer already on the card is left out of the amount due; its charge is not spending', () => {
    const bt = { id: 'b', fromAccountId: 'old', toAccountId: 'new', amount: 3000, fee: 90, date: '2026-09-01', promoApr: 0, promoEnd: '2027-03-01', inTxnId: 'in' };
    // Closed Sep 20 owing $3,090 + $400 of purchases; $100 spent since.
    const txns = [{ id: 'in', date: '2026-09-01', amount: -3000 }, { id: 'f', date: '2026-09-02', amount: -90 }, { id: 'p', date: '2026-09-10', amount: -400 }, { id: 'q', date: '2026-09-25', amount: -100 }];
    const tr = transfersOnStatement([bt], 3590, '2026-09-20', '2026-10-06');
    expect(tr.held).toBe(3090);
    const s = cardStatement(3590, txns, '2026-09-20', 30, null, [], tr);
    expect([s.statementOwed, s.leftToPay, s.spentThisCycle]).toEqual([400, 400, 100]);
    expect(s.minimumLeft).toBe(104.7); // 3% of the whole statement, $3,490 with the transfer
    // All of it on the transfer: the minimum is still to pay, nothing beyond it.
    const only = cardStatement(3090, txns.slice(0, 2), '2026-09-20', 30, null, [], transfersOnStatement([bt], 3090, '2026-09-20', '2026-10-06'));
    expect([only.statementLeft, only.minimumLeft, only.leftToPay]).toEqual([0, 92.7, 92.7]);
    // Made this cycle: not on the statement yet, and not counted as spending either.
    const late = { ...bt, date: '2026-09-25', inTxnId: 'in2' };
    const s2 = cardStatement(3590, [{ id: 'in2', date: '2026-09-25', amount: -3000 }], '2026-09-20', 30, null, [], transfersOnStatement([late], 3590, '2026-09-20', '2026-10-06'));
    expect([s2.statementOwed, s2.spentThisCycle]).toEqual([590, 0]);
  });
});

describe('card minimum payments', () => {
  it('works out the common shapes', () => {
    expect(minimumPayment(1000)).toBe(30);
    expect(minimumPayment(200)).toBe(10);
    expect(minimumPayment(6)).toBe(6);
    expect(minimumPayment(1405.89, { base: 'fixed', amount: 10, plusCharges: true, floor: 10, round: 'cent' }, 25.9)).toBe(35.9);
    expect(minimumPayment(1307.32, { base: 'percent', amount: 2.5, plusCharges: false, floor: 10, round: 'dollar' })).toBe(33);
  });
  it('finds the rule that gives the bank’s minimum', () => {
    const fits = fitMinimumRule([{ close: '2026-09-20', balance: 1405.89, charges: 25.9, minimum: 35.9 }]);
    expect(minimumRuleText(fits[0])).toBe('$10 + interest and fees');
    // A statement with no interest can't tell "$10 + interest" from "1% at least $10"; a second one can.
    const two = fitMinimumRule([{ close: '2026-08-20', balance: 624.94, charges: 0, minimum: 10 }, { close: '2026-09-20', balance: 900, charges: 12.5, minimum: 22.5 }]);
    expect(two.map(minimumRuleText)).toEqual(['$10 + interest and fees']);
    expect(fitMinimumRule([{ close: '2026-09-20', balance: 1000, charges: 0, minimum: 7.77 }])).toEqual([]);
  });
  it('adds up the interest and fees billed on a statement', () => {
    const t = [{ date: '2026-09-20', amount: -25.9, name: 'PURCHASE INTEREST' }, { date: '2026-09-10', amount: -40, name: 'Grocer' }, { date: '2026-08-20', amount: -3, name: 'Interest' }, { date: '2026-09-05', amount: -120, name: 'Annual fee' }];
    expect(statementCharges(t, '2026-08-20', '2026-09-20')).toBe(145.9);
  });
});

describe('card minimums with payment plans', () => {
  it('finds "$10 + interest and fees + the instalment" from four statements', () => {
    // Made-up figures shaped like a card with a payment plan, a balance transfer fee and some interest.
    const checks = [
      { close: '2026-06-16', balance: 1200, charges: 0, plans: 200, minimum: 210 },
      { close: '2026-07-16', balance: 3400, charges: 52.5, plans: 200, minimum: 262.5 },
      { close: '2026-08-16', balance: 3300, charges: 21.4, plans: 200, minimum: 231.4 },
      { close: '2026-09-16', balance: 3100, charges: 44.1, plans: 199.98, minimum: 254.08 },
    ];
    expect(fitMinimumRule(checks).map(minimumRuleText)[0]).toBe('$10 + interest and fees + payment plan instalments');
    expect(minimumPayment(3100, { base: 'fixed', amount: 10, plusCharges: true, floor: 10, round: 'cent', plusPlans: true }, 44.1, 199.98)).toBe(254.08);
  });
  it('tries other shares of the balance', () => {
    expect(minimumRuleText(fitMinimumRule([{ close: '2026-09-24', balance: 500, charges: 0, minimum: 11 }, { close: '2026-08-24', balance: 900, charges: 0, minimum: 19.8 }])[0])).toBe('2.2% of the balance, at least $10');
  });
});

describe('statement charges and plans', () => {
  it('leaves a payment plan’s own fee out of the charges and in its instalment', () => {
    const t = [{ date: '2026-09-01', amount: -9.31, name: 'INTEREST' }, { date: '2026-09-02', amount: -35, name: 'BALANCE TRANSFER FEE' }, { date: '2026-09-10', amount: -8.5, name: 'Phone · plan fee', importId: 'plan:p:fee:3' }];
    expect(statementCharges(t, '2026-08-17', '2026-09-16')).toBe(44.31);
    const plan = { id: 'p', description: 'Phone', principal: 1000, months: 5, startDate: '2026-07-10', setupFee: 0, apr: 0, monthlyFee: 8.5 };
    expect(plansBilled([plan], '2026-08-17', '2026-09-16')).toBe(208.5);
  });
});

describe('a bank that puts the closing day\'s purchases on the next statement', () => {
  it('counts them the day after', () => {
    expect(statementDate('2026-11-23', 23, false, true)).toBe('2026-11-24');
    expect(statementDate('2026-11-22', 23, false, true)).toBe('2026-11-22');
    expect(statementDate('2026-11-23', 23, false, false)).toBe('2026-11-23');
  });
  it('leaves them off the statement that closed that day', () => {
    // Owed $700 today. On the closing day (Nov 23) a $53.69 purchase, refunded on the 25th, and a $40 one.
    const txns = [{ date: '2026-11-10', amount: -100 }, { date: '2026-11-23', amount: -53.69 }, { date: '2026-11-23', amount: -40 }, { date: '2026-11-25', amount: 53.69 }];
    const as = (next: boolean) => txns.map((t) => ({ ...t, date: statementDate(t.date, 23, false, next) }));
    expect(cardStatement(700, as(false), '2026-11-23', 30, null).statementOwed).toBe(753.69);
    expect(cardStatement(700, as(true), '2026-11-23', 30, null).statementOwed).toBe(660);
  });
});

describe('sharing card payments among balance transfers', () => {
  // A card owing 1000 of its own takes two 0% transfers. Statements close on the 15th; the minimum is $10 + interest and fees.
  const transfers = [
    { id: 'a', fromAccountId: 'x', toAccountId: 'card', amount: 1700, fee: 0, date: '2026-07-16', promoApr: 0, promoEnd: '2027-07-16', inTxnId: 'a-in' },
    { id: 'b', fromAccountId: 'y', toAccountId: 'card', amount: 1000, fee: 0, date: '2026-08-03', promoApr: 0, promoEnd: '2027-08-03', inTxnId: 'b-in' },
  ];
  const txns = [
    { id: 'a-in', date: '2026-07-16', amount: -1700, name: 'BALANCE TRANSFER' },
    { id: 'p1', date: '2026-07-20', amount: 500, name: 'PAYMENT - THANK YOU' },
    { id: 'b-in', date: '2026-08-03', amount: -1000, name: 'BALANCE TRANSFER' },
    { id: 'p2', date: '2026-08-20', amount: 800, name: 'PAYMENT - THANK YOU' },
  ];
  const closes = ['2026-07-15', '2026-08-15'];
  const partsAt = () => ({ core: 10, rest: 0 });

  it('puts the minimum on the lowest rate, and the rest on the regular balance first', () => {
    const h = transferLedger({ transfers, txns, owedNow: 2400, closes, partsAt, today: '2026-08-31' });
    // July: $10 to A, $490 to the card's own 1000. August: $10 to A, the card's last 510, then 280 to A (its promo ends first).
    expect(leftOn(h.get('a'), '2026-07-31')).toBe(1690);
    expect(leftOn(h.get('a'), '2026-08-31')).toBe(1400);
    expect(leftOn(h.get('b'), '2026-08-31')).toBe(1000);
    expect(transferProgress({ ...transfers[0], history: h.get('a') }, 2400, '2026-08-31').remaining).toBe(1400);
  });

  it('pays the statement interest and fees before any of it reaches a transfer', () => {
    const h = transferLedger({ transfers: [transfers[0]], txns: [txns[0], { id: 'i', date: '2026-08-10', amount: -30, name: 'INTEREST CHARGES' }, { id: 'p', date: '2026-08-20', amount: 1100, name: 'PAYMENT' }],
      owedNow: 1630, closes, partsAt: () => ({ core: 10, rest: 30 }), today: '2026-08-31' });
    // 30 for the interest, 10 to the transfer, the card's own 1000, then 60 more on the transfer.
    expect(leftOn(h.get('a'), '2026-08-31')).toBe(1630);
  });

  it('starts from what a statement says is left, and never holds more than the card owes', () => {
    const h = transferLedger({ transfers: [{ ...transfers[1], leftAmount: 900, leftOn: '2026-08-15' }, transfers[0]], txns, owedNow: 2400, closes, partsAt, today: '2026-08-31' });
    expect(leftOn(h.get('b'), '2026-08-31')).toBe(900);
    const low = transferLedger({ transfers, txns, owedNow: 2000, closes, partsAt, today: '2026-08-31' });
    expect((leftOn(low.get('a'), '2026-08-31') ?? 0) + (leftOn(low.get('b'), '2026-08-31') ?? 0)).toBeLessThanOrEqual(2000);
  });

  it('leaves a transfer the way it was without its history', () => {
    expect(transferProgress(transfers[0], 5000, '2026-08-31').remaining).toBe(1700);
  });
});

describe('a refund on a card', () => {
  it('takes away from the cycle\'s spending, and doesn\'t pay the statement', () => {
    const txns = [
      { id: 'c', date: '2026-11-25', amount: -120, name: 'HARDWARE DEPOT' },
      { id: 'r', date: '2026-11-28', amount: 54, name: 'ONLINE MARKETPLACE' },
      { id: 'p', date: '2026-12-01', amount: 100, name: 'PAYMENT - THANK YOU' },
    ];
    // Owed 466 now: 500 on the statement + 120 − 54 − 100.
    const st = cardStatement(466, txns, '2026-11-23', 30, null);
    expect(st.statementOwed).toBe(500);
    expect(st.paidSince).toBe(100);
    expect(st.spentThisCycle).toBe(66);
    expect(st.statementLeft).toBe(400);
  });
});

describe('the regular balance from a statement\'s interest', () => {
  it('works back from the interest and the rate', () => {
    expect(regularFromInterest(9.15, 20.99, 30)).toBeCloseTo(530.4, 0);
    expect(regularFromInterest(0, 20.99, 30)).toBeNull();
    expect(regularFromInterest(9.15, null, 30)).toBeNull();
    expect(statementInterest([{ date: '2026-11-20', amount: -9.15, name: 'PURCHASE INTEREST' }, { date: '2026-11-20', amount: -6.78, name: 'PLAN FEE' },
      { date: '2026-11-20', amount: -2, name: 'INTEREST', importId: 'plan:x:1' }], '2026-10-20', '2026-11-20')).toBe(9.15);
  });

  it('leaves the transfers what the card owes past it', () => {
    // A card owing 1000 of its own takes a 1700 transfer; payments of 500 and 300. The August statement's interest says 600 is still regular.
    const t = { id: 'a', fromAccountId: 'x', toAccountId: 'card', amount: 1700, fee: 0, date: '2026-07-16', promoApr: 0, promoEnd: '2027-07-16', inTxnId: 'a-in' };
    const txns = [
      { id: 'a-in', date: '2026-07-16', amount: -1700, name: 'BALANCE TRANSFER' },
      { id: 'p1', date: '2026-07-20', amount: 500, name: 'PAYMENT' },
      { id: 'p2', date: '2026-08-20', amount: 300, name: 'PAYMENT' },
    ];
    const base = { transfers: [t], txns, owedNow: 1900, closes: ['2026-07-15', '2026-08-15'], partsAt: () => ({ core: 10, rest: 0 }), today: '2026-08-31' };
    // Without it: the payments all go to the regular balance (but the $10s).
    expect(leftOn(transferLedger(base).get('a'), '2026-08-31')).toBe(1680);
    // With it: 600 regular on average through the cycle to Aug 15. The Jul 20 payment ($490 of it to the regular balance) came 5 days
    // into the 31, so it lowered the average by only 5/31 of itself: about 521 regular at the close, and the rest of 2200 on the transfer.
    const h = transferLedger({ ...base, regularAt: (c) => (c === '2026-08-15' ? 600 : null) });
    expect(leftOn(h.get('a'), '2026-08-15')).toBeCloseTo(1679.03, 1);
    expect(leftOn(h.get('a'), '2026-08-31')).toBeCloseTo(1669.03, 1);
  });

  it('a payment late in the cycle barely moves the interest, but it still came off the balance', () => {
    // 1000 at 0% and 500 of purchases. $8.53 of interest at 21.99% over 30 days: about 472 regular on average. A $300 payment
    // 7 days before the close lowered that average by only 70; at the close the regular balance is about 472 - 230 + 8.53.
    const t = { id: 'a', fromAccountId: 'x', toAccountId: 'card', amount: 1000, fee: 0, date: '2026-10-20', promoApr: 0, promoEnd: '2027-10-20', inTxnId: 'a-in' };
    const txns = [
      { id: 'a-in', date: '2026-10-20', amount: -1000, name: 'BALANCE TRANSFER' },
      { id: 'b', date: '2026-10-25', amount: -500, name: 'SHOP' },
      { id: 'p', date: '2026-12-09', amount: 300, name: 'PAYMENT' },
      { id: 'i', date: '2026-12-16', amount: -8.53, name: 'PURCHASE INTEREST' },
    ];
    const avg = regularFromInterest(8.53, 21.99, 30)!;
    const h = transferLedger({ transfers: [t], txns, owedNow: 1208.53, closes: ['2026-10-16', '2026-11-16', '2026-12-16'], today: '2026-12-17',
      regularAt: (c) => (c === '2026-12-16' ? avg : null) });
    const regularAtClose = avg - 300 * (23 / 30) + 8.53;
    expect(leftOn(h.get('a'), '2026-12-16')).toBeCloseTo(1208.53 - regularAtClose, 0);
  });
});

describe('a payment without the word "payment"', () => {
  it('counts when it is a transfer from your own account', () => {
    const txns = [{ id: 'p', date: '2026-12-01', amount: 300, name: 'ONLINE BANKING TRANSFER', transfer: true }, { id: 'r', date: '2026-12-02', amount: 54, name: 'ONLINE MARKETPLACE' }];
    const st = cardStatement(146, txns, '2026-11-16', 30, null);
    expect(st.paidSince).toBe(300);
    expect(st.spentThisCycle).toBe(-54);
  });
});

describe('one monthly payment for a card\'s transfers', () => {
  it('never steps up, even when a later deadline holds more', () => {
    // Little ends first, most ends last with no payment between the two last ends: the old plan saved early and jumped at the end.
    const dueDates = dueDatesUntil('2026-12-10', 16, 13, '2027-10-19');
    const plan = transferPlan({ transfers: [
      { id: 'jul', left: 957, apr: 0, promoEnd: '2027-07-16' }, { id: 'aug', left: 1000, apr: 0, promoEnd: '2027-08-03' },
      { id: 'oct1', left: 1449, apr: 0, promoEnd: '2027-10-19' }, { id: 'oct2', left: 1335, apr: 0, promoEnd: '2027-10-19' },
    ], regular: 200, regularApr: 21.99, dueDates, extraAt: () => 20, core: 10 });
    for (let i = 1; i < plan.steps.length; i++) expect(plan.steps[i].perMonth).toBeLessThanOrEqual(plan.steps[i - 1].perMonth);
    // About (4741 + 200) / 11 + 20.
    expect(plan.perMonth!).toBeLessThan(520);
    expect(plan.clears.every((c) => c.on != null)).toBe(true);
  });

  it('counts the due dates before each promo ends', () => {
    // Due the 13th; Dec 10 to Oct 19 2027: Dec 13 … Oct 13 = 11 payments.
    expect(dueDatesUntil('2026-12-10', 16, 13, '2027-10-19')).toHaveLength(11);
    expect(dueDatesUntil('2026-12-10', 16, 13, '2027-10-19')[0]).toBe('2026-12-13');
  });

  it('finds the payment that clears every transfer in time, paid the way the card shares it out', () => {
    const dueDates = dueDatesUntil('2026-12-10', 16, 13, '2027-10-19');
    const plan = transferPlan({
      transfers: [
        { id: 'early', left: 900, apr: 0, promoEnd: '2027-07-16' },
        { id: 'late', left: 1100, apr: 0, promoEnd: '2027-10-19' },
      ],
      regular: 200, regularApr: 21.99, dueDates, extraAt: () => 20, core: 10,
    });
    // Until July: the regular 200 and the first transfer's 900 over its 8 payments (plus the charges); then what's left over 3.
    expect(plan.perMonth).toBeGreaterThanOrEqual(Math.ceil(1100 / 8));
    // Steady: 2200 over 11 payments is 200; the early one's 900 (after the 200 regular) fits in 8 payments at that, so one amount does it all.
    expect(plan.steps.length).toBe(1);
    expect(plan.steps[0].until).toBe('2027-10-19');
    expect(plan.clears.find((c) => c.id === 'early')!.on! <= '2027-07-16').toBe(true);
    expect(plan.clears.find((c) => c.id === 'late')!.on! <= '2027-10-19').toBe(true);
    expect(plan.clears.find((c) => c.id === 'early')!.payments).toBe(8);
    // Fewer payments to do it in: more each month.
    const sooner = transferPlan({ transfers: [{ id: 'early', left: 900, apr: 0, promoEnd: '2027-04-16' }, { id: 'late', left: 1100, apr: 0, promoEnd: '2027-10-19' }],
      regular: 200, regularApr: 21.99, dueDates, extraAt: () => 20, core: 10 });
    expect(sooner.perMonth!).toBeGreaterThan(plan.perMonth!);
    // In steps: more until the April end, then less for the rest.
    expect(sooner.steps.length).toBe(2);
    expect(sooner.steps[0].until).toBe('2027-04-16');
    expect(sooner.steps[1].perMonth).toBeLessThan(sooner.steps[0].perMonth);
    expect(sooner.steps[0].payments + sooner.steps[1].payments).toBe(11);
    expect(plan.charges).toBeGreaterThanOrEqual(20);
  });
});

describe('a monthly amount you choose for a card\'s transfers', () => {
  const dueDates = dueDatesUntil('2026-12-10', 16, 13, '2027-10-19');
  const o = { transfers: [{ id: 'jul', left: 957, apr: 0, promoEnd: '2027-07-16' }, { id: 'oct', left: 1449, apr: 0, promoEnd: '2027-10-19' }],
    regular: 200, regularApr: 21.99, dueDates, extraAt: () => 20, core: 10 };
  it('says what would be left when each promo ends', () => {
    const short = transferPaceAt(o, 150, 21.99);
    expect(short.inTime).toBe(false);
    const oct = short.transfers.find((x) => x.id === 'oct')!;
    expect(oct.leftAtEnd).toBeGreaterThan(0);
    expect(oct.interestAfter).toBeCloseTo((oct.leftAtEnd * 21.99) / 1200, 2);
    expect(oct.on! > '2027-10-19').toBe(true); // cleared later, at the regular rate
    const plan = transferPlan(o);
    expect(transferPaceAt(o, plan.perMonth!, 21.99).inTime).toBe(true);
  });
});

describe('debtPaydown', () => {
  const closes = ['2026-10-16', '2026-11-16', '2026-12-16'];
  it('a payment first covers the spending on the statement it pays; the rest paid down debt', () => {
    const spending = [
      { date: '2026-11-03', amount: -9.15 },   // interest
      { date: '2026-11-16', amount: -20.02 },  // a payment plan instalment
      { date: '2026-11-20', amount: -50 },     // next statement's: not this payment's
    ];
    const m = debtPaydown({ payments: [{ id: 'old', date: '2026-11-12', amount: 300 }, { id: 'p', date: '2026-12-12', amount: 458 }], spending, closes, from: '2026-12-01' });
    expect([...m]).toEqual([['p', 428.83]]);
  });
  it('spending a payment did not cover is covered by the next one first; refunds reduce it', () => {
    const spending = [{ date: '2026-10-05', amount: -100 }, { date: '2026-10-08', amount: 30 }, { date: '2026-10-25', amount: -40 }];
    const m = debtPaydown({ payments: [{ id: 'a', date: '2026-11-10', amount: 50 }, { id: 'b', date: '2026-12-10', amount: 200 }], spending, closes, from: '2026-11-01' });
    expect(m.get('a')).toBe(0);
    expect(m.get('b')).toBe(140); // 20 left from October and November's 40 come first
  });
  it('two payments on one statement share its spending in date order', () => {
    const m = debtPaydown({ payments: [{ id: 'a', date: '2026-11-20', amount: 10 }, { id: 'b', date: '2026-12-01', amount: 100 }], spending: [{ date: '2026-11-01', amount: -25 }], closes, from: '2026-11-01' });
    expect([m.get('a'), m.get('b')]).toEqual([0, 85]);
  });
});
