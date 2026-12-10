import { describe, expect, it } from 'vitest';
import { mergeReads, searchWords,
  addDays, loanWhatIf, matchChanged, matchDues, payoffAt, payoffSchedule, computeLoanInterest, dedupeAgainstExisting, fromPlaidAmount, hourIn, learnMerchantRules,
  guessMerchant, merchantFor, normalizeDescription, parseBankCsv, parseMoney, suggestCategory, todayIn, toIsoDate, weekStart,
} from '../src/index.ts';

describe('money', () => {
  it('flips Plaid sign', () => {
    expect(fromPlaidAmount(12.5)).toBe(-12.5);
    expect(fromPlaidAmount(-202)).toBe(202);
  });
  it('parses formatted amounts', () => {
    expect(parseMoney('-$1,234.56')).toBe(-1234.56);
    expect(parseMoney('(12.00)')).toBe(-12);
    expect(parseMoney('')).toBeNaN();
  });
});

describe('dates', () => {
  it('does day math without time-zone drift', () => {
    expect(addDays('2026-09-01', -1)).toBe('2026-08-31');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('finds the Monday of a week', () => {
    expect(weekStart('2026-09-30')).toBe('2026-09-28'); // Wednesday
    expect(weekStart('2026-10-04')).toBe('2026-09-28'); // Sunday
  });
  it('reads common bank date formats', () => {
    expect(toIsoDate('09/27/2026')).toBe('2026-09-27');
    expect(toIsoDate('2026/9/2')).toBe('2026-09-02');
    expect(toIsoDate('hello')).toBe('');
    expect(toIsoDate('20 Sep 2026')).toBe('2026-09-20');
    expect(toIsoDate('03 Sep 2026')).toBe('2026-09-03');
    expect(toIsoDate('Sep 3, 2026')).toBe('2026-09-03');
    expect(toIsoDate('20 Foo 2026')).toBe('');
  });
  it('knows the local hour and day for the 5 AM sync', () => {
    const t = new Date('2026-09-30T09:15:00Z'); // 5:15 AM in Toronto (EDT)
    expect(hourIn('America/Toronto', t)).toBe(5);
    expect(todayIn('America/Toronto', new Date('2026-10-01T02:00:00Z'))).toBe('2026-09-30');
    const winter = new Date('2026-12-01T10:05:00Z'); // 5:05 AM EST
    expect(hourIn('America/Toronto', winter)).toBe(5);
  });
});

describe('merchants', () => {
  const rules = [{ match: 'RCSS', merchant: 'Superstore' }, { match: 'E-TRANSFER JANE DOE', merchant: 'Jane Doe' }];
  it('normalises bank descriptions', () => {
    expect(normalizeDescription('RCSS 1077 TORONTO, ON')).toBe('RCSS');
    expect(normalizeDescription('Point of Sale - Interac RETAIL PURCHASE 000001001802 WALMART STORE #')).toBe('WALMART STORE');
  });
  it('maps descriptions to merchants', () => {
    expect(merchantFor(rules, 'RETAIL PURCHASE 001001001514 RCSS 1077')).toBe('Superstore');
    expect(merchantFor(rules, 'Internet Banking E-TRANSFER 0112 JANE DOE')).toBe('Jane Doe');
    expect(merchantFor(rules, 'NETFLIX.COM')).toBe('');
  });
  it('learns the most-used merchant per description', () => {
    const learned = learnMerchantRules([
      { name: 'DOLLARAMA # 231', merchant: 'Dollarama' },
      { name: 'DOLLARAMA #1429', merchant: 'Dollarama' },
      { name: 'DOLLARAMA # 99', merchant: 'Dolarama typo' },
    ]);
    expect(learned).toEqual([{ match: 'DOLLARAMA', merchant: 'Dollarama' }]);
  });
});

describe('categorize', () => {
  const t = { name: 'RETAIL PURCHASE RCSS 1077', merchant: 'Superstore', amount: -45, accountId: 'chq' };
  it('prefers rules, then learned, then Plaid', () => {
    const rules = [{ matchText: 'superstore', categoryId: 'groceries' }];
    expect(suggestCategory(t, rules, {})).toEqual({ categoryId: 'groceries', source: 'rule' });
    expect(suggestCategory(t, [], { superstore: 'food' })).toEqual({ categoryId: 'food', source: 'learned' });
    expect(suggestCategory({ ...t, merchant: '', plaidCategory: 'FOOD_AND_DRINK_GROCERIES' }, [], {}, { FOOD_AND_DRINK_GROCERIES: 'g' }))
      .toEqual({ categoryId: 'g', source: 'plaid' });
    expect(suggestCategory({ ...t, merchant: 'X' }, [], {})).toEqual({ categoryId: null, source: null });
  });
  it('respects account and amount limits, longest match wins', () => {
    const rules = [
      { matchText: 'RCSS', categoryId: 'groceries' },
      { matchText: 'RCSS', categoryId: 'big-shop', minAmount: 100 },
      { matchText: 'Superstore', categoryId: 'other-account', accountId: 'visa' },
    ];
    expect(suggestCategory(t, rules, {}).categoryId).toBe('groceries');
    expect(suggestCategory({ ...t, amount: -150 }, rules, {}).categoryId).toBe('groceries'); // same length: first stays
    expect(suggestCategory({ ...t, accountId: 'visa' }, rules, {}).categoryId).toBe('other-account');
  });
});

describe('guessMerchant', () => {
  it('turns card descriptions into readable names', () => {
    expect(guessMerchant('DOLLARAMA # 370         TORONTO')).toBe('Dollarama');
    expect(guessMerchant('AMZN MKTP CA*5R5OD9R21  866-216-1072')).toBe('Amzn Mktp CA');
    expect(guessMerchant('70018 CHAMPS CANADA     TORONTO')).toBe('Champs Canada');
    expect(guessMerchant('PRESTO MOBI/SKQJTJHVZC  TORONTO')).toBe('Presto Mobi');
    expect(guessMerchant('PAYMENT RECEIVED - THANK YOU')).toBe('Payment Received - Thank You');
  });
});

describe('csv import', () => {
  const rogers = [
    'Date,Posted Date,Reference Number,Activity Type,Activity Status,Card Number,Merchant Category Description,Merchant Name,Merchant City,Merchant State or Province,Merchant Country Code,Merchant Postal Code,Amount,Rewards,Name on Card',
    '2026-09-01,2026-09-02,"1",TRANS,APPROVED,****0000,Movies,CINEMA CLUB,TORONTO,ON,CAN,X,$12.42,,A PERSON',
    '2026-09-02,2026-09-03,"2",TRANS,APPROVED,****0000,,PAYMENT THANK YOU,,,,,-$400.00,,A PERSON',
    '2026-09-03,2026-09-03,"3",TRANS,PENDING,****0000,,COFFEE,,,,,$4.00,,A PERSON',
  ].join('\n');
  const pcf = '"Description","Type","Card Holder Name","Date","Time","Amount"\n"GROCER 12","PURCHASE","A","09/27/2026","08:13 PM","-55.69"\n"Payment","PAYMENT","A","09/23/2026","04:00 AM","205.00"\n';
  it('reads Rogers (purchases flipped, pending skipped)', () => {
    const p = parseBankCsv(rogers);
    expect(p.format).toBe('rogers');
    expect(p.rows.map((r) => r.amount)).toEqual([-12.42, 400]);
    expect(p.skipped).toBe(1);
  });
  it('reads PC Financial (already signed, month-first dates)', () => {
    const p = parseBankCsv(pcf);
    expect(p.format).toBe('pcf');
    expect(p.rows[0]).toEqual({ date: '2026-09-27', name: 'GROCER 12', amount: -55.69 });
  });
  it('reads headerless debit/credit files and generic headers', () => {
    expect(parseBankCsv('2026-09-02,SHOP,25.95,\n2026-09-03,PAY,,150.00\n').rows.map((r) => r.amount)).toEqual([-25.95, 150]);
    expect(parseBankCsv('Transaction Date,Description,Amount\n2026-01-05,Thing,-3.50\n').rows[0].amount).toBe(-3.5);
    expect(() => parseBankCsv('a,b\n1,2')).toThrow(/Could not find/);
  });
  it('reads American Express exports (charges positive in the file)', () => {
    const amex = 'Date,Date Processed,Description,Amount\n' +
      '20 Sep 2026,20 Sep 2026,INTEREST,6.63\n' +
      '19 Sep 2026,19 Sep 2026,SAMPLE STORE            555-000-0000,-21.46\n' +
      '10 Sep 2026,12 Sep 2026,PAYMENT RECEIVED - THANK YOU,-100.00\n';
    const p = parseBankCsv(amex);
    expect(p.format).toBe('amex');
    expect(p.rows.map((r) => [r.date, r.amount])).toEqual([['2026-09-20', -6.63], ['2026-09-19', 21.46], ['2026-09-10', 100]]);
  });
  it('reads Mint exports (debit is money out) and keeps category, merchant, notes and labels', () => {
    const mint = '"Date","Description","Original Description","Amount","Transaction Type","Category","Account Name","Labels","Notes"\n' +
      '"1/11/2024","Corner Shop","CORNER SHOP #12 TORONTO","4.50","debit","Groceries","Sample Card","trip","for the party"\n' +
      '"1/10/2024","PAYMENT RECEIVED","PAYMENT RECEIVED","120.00","credit","Credit Card Payment","Sample Card","",""\n' +
      '"1/09/2024","Odd","ODD","1.00","pending","Other","Sample Card","",""\n';
    const p = parseBankCsv(mint);
    expect(p.format).toBe('mint');
    expect(p.skipped).toBe(1);
    expect(p.rows).toEqual([
      { date: '2024-01-11', name: 'CORNER SHOP #12 TORONTO', amount: -4.5, merchant: 'Corner Shop', category: 'Groceries', notes: 'for the party', tags: ['trip'] },
      { date: '2024-01-10', name: 'PAYMENT RECEIVED', amount: 120, merchant: 'PAYMENT RECEIVED', category: 'Credit Card Payment' },
    ]);
  });
  it('reads budgeting-app exports (signed amounts, transfer flag, dates with times, a lost date heading)', () => {
    const app = 'date,description,amount,currencyCode,account,transactionCategory,transactionCategoryGroup,merchant,isTransfer,notes,tags,,\n' +
      '2024-02-05T08:00:00.000Z,SAMPLE GROCER 22,-26.82,CAD,Card,Groceries,,Sample Grocer,,,,,\n' +
      '2024-02-04,PAYMENT - THANK YOU,10.78,CAD,Card,Credit Card Payment,,,Yes,,,,\n';
    const p = parseBankCsv(app);
    expect(p.format).toBe('budgetapp');
    expect(p.rows).toEqual([
      { date: '2024-02-05', name: 'SAMPLE GROCER 22', amount: -26.82, category: 'Groceries', merchant: 'Sample Grocer' },
      { date: '2024-02-04', name: 'PAYMENT - THANK YOU', amount: 10.78, category: 'Credit Card Payment', transfer: true },
    ]);
    const noDate = ',description,amount,currencyCode,,transactionCategory,transactionCategoryGroup,merchant,isTransfer,notes,tags\n2023-12-03,Interest Paid,0.01,CAD,Chequing,Interest Income,Income,,,,\n';
    expect(parseBankCsv(noDate).rows).toEqual([{ date: '2023-12-03', name: 'Interest Paid', amount: 0.01, category: 'Interest Income' }]);
  });
  it('skips rows already present, allowing a few days of date drift', () => {
    const rows = [
      { date: '2026-08-31', name: 'Payment', amount: 202 },     // sheet has it on 09-01
      { date: '2026-09-01', name: 'Gas', amount: -86.57 },      // sheet has it on 08-31
      { date: '2026-09-05', name: 'Shop', amount: -6.28 },
      { date: '2026-09-05', name: 'Shop', amount: -6.28 },      // two identical purchases, one already there
    ];
    const existing = [{ date: '2026-09-01', amount: 202 }, { date: '2026-08-31', amount: -86.57 }, { date: '2026-09-05', amount: -6.28 }];
    const { add, duplicates } = dedupeAgainstExisting(rows, existing);
    expect(duplicates).toHaveLength(3);
    expect(add).toEqual([{ date: '2026-09-05', name: 'Shop', amount: -6.28 }]);
  });
});

describe('loans', () => {
  it('logs interest only when the numbers make sense', () => {
    expect(computeLoanInterest(10360, 10000, 400)).toEqual({ status: 'interest', interest: 40 });
    expect(computeLoanInterest(10000, 10000, 200).status).toBe('waiting-balance');
    expect(computeLoanInterest(10000, 9820, 400).status).toBe('not-caught-up');
    expect(computeLoanInterest(10000, 9500, 200).status).toBe('mismatch');
    expect(computeLoanInterest(10000, 10000, 0).status).toBe('waiting-payment');
  });
});

import { isTransferCategory, plaidCategoryNames, plaidCategoryToName } from '../src/index.ts';
describe('plaid category mapping', () => {
  it('maps detailed codes, then shorter prefixes', () => {
    expect(plaidCategoryToName('FOOD_AND_DRINK_GROCERIES', 'FOOD_AND_DRINK')).toBe('Groceries');
    expect(plaidCategoryNames('FOOD_AND_DRINK_FAST_FOOD', 'FOOD_AND_DRINK')).toEqual(['Fast food', 'Restaurants']);
    expect(plaidCategoryNames('GENERAL_MERCHANDISE_ELECTRONICS', 'GENERAL_MERCHANDISE')).toEqual(['Accessories', 'Shopping', 'General goods']);
    expect(plaidCategoryToName('INCOME_WAGES', 'INCOME')).toBe('Paycheck');
    expect(plaidCategoryToName(null, 'TRAVEL')).toBeNull();
    expect(isTransferCategory('LOAN_PAYMENTS', 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT')).toBe(true);
  });
});

describe('loan what-if and projection (LOAN-4, LOAN-5)', () => {
  it('pays off sooner and saves interest with an extra payment', () => {
    const base = payoffAt(10000, 300, 0.005, '2026-10-01')!;
    expect(base.monthsLeft).toBe(37);
    const sched = payoffSchedule(10000, 300, 0.005);
    expect([sched[0], sched[sched.length - 1], sched.length - 1]).toEqual([10000, 0, 37]);
    const s = { owed: 10000, perMonth: { payment: 300, interest: 50, principal: 250 }, monthsLeft: base.monthsLeft, interestLeft: base.interestLeft, status: 'ok' } as any;
    const w = loanWhatIf(s, 100, '2026-10-01')!;
    expect(w.monthsLeft).toBe(27);
    expect(w.monthsSaved).toBe(10);
    expect(w.interestSaved).toBeGreaterThan(200);
    expect(loanWhatIf(s, 0, '2026-10-01')).toBeNull();
    expect(payoffAt(10000, 40, 0.005, '2026-10-01')).toBeNull(); // doesn't cover the interest
  });
});

describe('bills whose amount changed (BIL-7)', () => {
  it('finds the payment for an unmatched bill by its match text', () => {
    const dues = [
      { key: 'ins', date: '2026-10-20', amount: -162, accountId: 'a', matchText: 'Shield Auto', estimated: false },
      { key: 'gym', date: '2026-10-16', amount: -48, accountId: 'a', matchText: null, estimated: false },
    ];
    const txns = [
      { id: 't1', date: '2026-10-21', amount: -189.5, accountId: 'a', name: 'SHIELD AUTO INSURANCE', merchant: null },
      { id: 't2', date: '2026-10-16', amount: -70, accountId: 'a', name: 'SOMETHING ELSE', merchant: null },
      { id: 't3', date: '2026-10-20', amount: 189.5, accountId: 'a', name: 'SHIELD AUTO REFUND', merchant: null },
    ];
    const matched = matchDues(dues, txns);
    expect(matched.size).toBe(0);
    expect([...matchChanged(dues, txns, matched)]).toEqual([['ins', 't1']]);
  });
});

import { csvReminderOn, lastSyncTime, syncDue } from '../src/index.ts';
describe('scheduled sync', () => {
  it('runs at 5 AM by default and on the chosen rhythm otherwise', () => {
    expect([4, 5, 6].map((h) => syncDue(h, null))).toEqual([false, true, false]);
    expect([5, 11, 17, 23, 12].map((h) => syncDue(h, 6))).toEqual([true, true, true, true, false]);
    expect([5, 17, 16].map((h) => syncDue(h, 12))).toEqual([true, true, false]);
    expect([2, 5, 8, 9].map((h) => syncDue(h, 3))).toEqual([true, true, true, false]);
    expect([0, 13].map((h) => syncDue(h, 1))).toEqual([true, true]);
    expect([5, 13].map((h) => syncDue(h, 0))).toEqual([false, false]);
    expect(syncDue(5, 7)).toBe(true);   // a value the app doesn't offer falls back to once a day
    expect(syncDue(12, 7)).toBe(false);
  });
});

describe('import reminders', () => {
  const at = (d: string) => new Date(d); // local time
  const hhmm = (x: Date | null) => x && `${x.getDate()} ${String(x.getHours()).padStart(2, '0')}:${String(x.getMinutes()).padStart(2, '0')}`;
  it('finds the latest scheduled sync time', () => {
    expect(hhmm(lastSyncTime(at('2026-10-03T09:30:00'), null))).toBe('3 05:00');
    expect(hhmm(lastSyncTime(at('2026-10-03T04:59:00'), 24))).toBe('2 05:00');   // before 5 AM: yesterday's
    expect(hhmm(lastSyncTime(at('2026-10-03T16:59:00'), 12))).toBe('3 05:00');
    expect(hhmm(lastSyncTime(at('2026-10-03T17:00:00'), 12))).toBe('3 17:00');
    expect(hhmm(lastSyncTime(at('2026-10-03T02:10:00'), 6))).toBe('2 23:00');
    expect(hhmm(lastSyncTime(at('2026-10-03T13:45:00'), 1))).toBe('3 13:00');
    expect(lastSyncTime(at('2026-10-03T13:45:00'), 0)).toBeNull();               // only by hand: no reminders
    expect(hhmm(lastSyncTime(at('2026-10-03T13:45:00'), 7))).toBe('3 05:00');    // unknown value: once a day
  });
  it('reminds for cash and cards unless told otherwise', () => {
    expect([csvReminderOn('depository', null), csvReminderOn('credit', undefined), csvReminderOn('loan', null), csvReminderOn('investment', null)]).toEqual([true, true, false, false]);
    expect([csvReminderOn('credit', false), csvReminderOn('loan', true)]).toEqual([false, true]);
  });
});

import { backupsToDelete, biggestChanges, goalProgress, nextRefillDate, payoffDateAtPace, payoffNeeded, payoffPace, radarGoals, radarSubscriptions, receiptMatches } from '../src/index.ts';
describe('goals', () => {
  it('measures a savings goal against an even pace', () => {
    // $0 → $1,200 over Jan–Dec; on Jul 1 an even pace is about $595.
    const g = goalProgress({ kind: 'save', target: 1200, targetDate: '2026-12-31', startDate: '2026-01-01', startValue: 0, current: 400 }, '2026-07-01');
    expect(g.share).toBeCloseTo(1 / 3, 2);
    expect(g.left).toBe(800);
    expect(g.onPace).toBe(false);
    expect(g.behind).toBeGreaterThan(190);
    expect(g.perMonth).toBeCloseTo(800 / (183 / 30.44), 0);
    expect(goalProgress({ kind: 'save', target: 1200, targetDate: '2026-12-31', startDate: '2026-01-01', startValue: 0, current: 700 }, '2026-07-01').onPace).toBe(true);
    expect(goalProgress({ kind: 'save', target: 1200, targetDate: null, startDate: '2026-01-01', startValue: 0, current: 1250 }, '2026-07-01')).toMatchObject({ done: true, share: 1, onPace: null, perMonth: null });
  });
  it('measures a payoff goal from what was owed', () => {
    const g = goalProgress({ kind: 'payoff', target: 0, targetDate: '2027-01-01', startDate: '2026-01-01', startValue: 10000, current: 4000 }, '2026-07-02');
    expect(g.share).toBeCloseTo(0.6, 5);
    expect(g.left).toBe(4000);
    expect(g.onPace).toBe(true);
    const late = goalProgress({ kind: 'payoff', target: 0, targetDate: '2027-01-01', startDate: '2026-01-01', startValue: 10000, current: 8000 }, '2026-07-02');
    expect(late.onPace).toBe(false);
    expect(late.behind).toBeCloseTo(3000, -2);
  });
  it('rolls a yearly fund to its next date and estimates a payoff at the current pace', () => {
    expect(nextRefillDate('2025-03-15', '2026-10-04')).toBe('2027-03-15');
    expect(nextRefillDate('2026-12-01', '2026-10-04')).toBe('2026-12-01');
    expect(payoffDateAtPace(5000, 4000, 2, '2026-10-01')).toBe('2027-06-02'); // $500 a month: 8 months
    expect(payoffDateAtPace(4000, 4000, 2, '2026-10-01')).toBeNull();
  });
  it('makes a Radar card only when well behind', () => {
    expect(radarGoals([{ id: 'g', name: 'Trip', behind: 10, perMonth: 50, kind: 'save' }])).toEqual([]);
    expect(radarGoals([{ id: 'g', name: 'Trip', behind: 120, perMonth: 150, kind: 'save' }])[0]).toMatchObject({ id: 'goal:g:2', check: 'goals' });
  });
});

describe('receipts', () => {
  const t = (id: string, date: string, amount: number, name: string) => ({ id, date, amount, name, merchant: null });
  const txns = [t('a', '2026-10-02', -42.1, 'LOBLAWS #123'), t('b', '2026-10-03', -42.1, 'SHELL'), t('c', '2026-10-04', -61.5, 'PIZZA PIZZA'), t('d', '2026-09-20', -42.1, 'LOBLAWS')];
  it('suggests same-amount transactions within the posting window, the same store first', () => {
    const m = receiptMatches({ id: 'r', amount: 42.1, date: '2026-10-01', merchant: 'Loblaws' }, txns);
    expect(m.map((x) => x.txnId)).toEqual(['a', 'b']);
    expect(m[0]).toMatchObject({ sure: true, why: 'Same store and amount' });
  });
  it('allows a tip at the same store, skips taken ones, and matches by store without an amount', () => {
    expect(receiptMatches({ id: 'r', amount: 52, date: '2026-10-03', merchant: 'Pizza Pizza' }, txns)[0]).toMatchObject({ txnId: 'c', sure: false });
    expect(receiptMatches({ id: 'r', amount: 42.1, date: '2026-10-01', merchant: null }, txns, new Set(['a'])).map((x) => x.txnId)).toEqual(['b']);
    expect(receiptMatches({ id: 'r', amount: null, date: '2026-10-01', merchant: 'Loblaws' }, txns).map((x) => x.txnId)).toEqual(['a']);
  });
});

describe('monthly review, subscriptions and backups', () => {
  it('lists the biggest changes by dollars', () => {
    const cats = [{ id: 'g', name: 'Groceries' }, { id: 'r', name: 'Restaurants' }, { id: 'x', name: 'Gas' }];
    const r = biggestChanges(cats, new Map([['g', 500], ['r', 90], ['x', 160]]), new Map([['g', 420], ['r', 300], ['x', 150]]));
    expect(r.map((c) => [c.name, c.change])).toEqual([['Restaurants', -210], ['Groceries', 80]]);
  });
  const c = (id: string, date: string, amount: number, name: string) => ({ id, date, amount, name, merchant: null, account_id: 'card' });
  it('spots a price rise, a double charge and a new subscription', () => {
    const cards = radarSubscriptions([
      c('1', '2026-06-05', -11.99, 'SPOTIFY'), c('2', '2026-07-05', -11.99, 'SPOTIFY'), c('3', '2026-08-05', -11.99, 'SPOTIFY'), c('4', '2026-09-05', -12.99, 'SPOTIFY'),
      c('5', '2026-07-10', -9.99, 'NETFLIX'), c('6', '2026-08-10', -9.99, 'NETFLIX'), c('7', '2026-09-10', -9.99, 'NETFLIX'), c('8', '2026-09-14', -9.99, 'NETFLIX'),
      c('9', '2026-08-20', -4.99, 'ICLOUD STORAGE'), c('10', '2026-09-20', -4.99, 'ICLOUD STORAGE'),
      c('11', '2026-09-01', -54.2, 'LOBLAWS'), c('12', '2026-09-08', -61.0, 'LOBLAWS'),
    ], '2026-10-01');
    const kinds = cards.map((x) => x.id.split(':').slice(0, 2).join(':')).sort();
    expect(kinds).toEqual(['sub-dup:netflix', 'sub-new:icloud storage', 'sub-up:spotify']);
    expect(cards.find((x) => x.id.startsWith('sub-up'))!.title).toBe('SPOTIFY went up to $12.99');
  });
  it('keeps a week of nightly backups and the first of each month', () => {
    const dates = ['2026-07-01', '2026-07-02', '2026-08-01', '2026-08-15', '2026-09-01', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'];
    expect(backupsToDelete(dates, '2026-10-04')).toEqual(['2026-07-02', '2026-08-15', '2026-09-26', '2026-09-27']);
    expect(backupsToDelete(dates, '2026-10-04', 7, 2)).toEqual(['2026-07-01', '2026-07-02', '2026-08-01', '2026-08-15', '2026-09-26', '2026-09-27']);
  });
});

describe('search words', () => {
  it('splits a search into words, dropping what PostgREST cannot take', () => {
    expect(searchWords('Petro-Stop #147')).toEqual(['petro', 'stop', '147']);
    expect(searchWords('  work   expenses ')).toEqual(['work', 'expenses']);
    expect(searchWords('12.50')).toEqual(['12.50']);
    expect(searchWords('a, (b) "c"')).toEqual(['a', 'b', 'c']);
  });
});

describe('transactions read from overlapping screenshots', () => {
  const r = (date: string, name: string, amount: number) => ({ date, name, amount });
  it('counts a row two screenshots both show once, but keeps alike rows within one', () => {
    const one = [r('2026-11-02', 'Cafe', -4.5), r('2026-11-02', 'Cafe', -4.5), r('2026-11-03', 'Grocer', -60)];
    const two = [r('2026-11-03', 'GROCER', -60), r('2026-11-04', 'Gas', -40), r('2026-11-02', 'Cafe', -4.5)];
    expect(mergeReads([one, two]).map((x) => `${x.date} ${x.name} ${x.amount}`)).toEqual([
      '2026-11-02 Cafe -4.5', '2026-11-02 Cafe -4.5', '2026-11-03 Grocer -60', '2026-11-04 Gas -40']);
    // A third coffee only the second screenshot shows is new.
    expect(mergeReads([[r('2026-11-02', 'Cafe', -4.5)], [r('2026-11-02', 'Cafe', -4.5), r('2026-11-02', 'Cafe', -4.5)]])).toHaveLength(2);
  });
});


describe('payoff goals with interest', () => {
  it('the steady payment that clears a balance in so many months, with and without interest', () => {
    expect(payoffNeeded(1200, 0, 12)).toBe(100);
    // $2,000 at 19.99% a year over 12 months: about $185.25.
    expect(payoffNeeded(2000, 0.1999 / 12, 12)).toBeCloseTo(185.25, 0);
  });
  it('paying a set amount: when it is paid off, the interest, and what is left by the date', () => {
    const p = payoffPace(2000, 0.1999 / 12, 185.26, '2027-12-15', '2026-12-15');
    expect(p.months).toBe(12);
    expect(p.shortBy).toBe(0);
    expect(p.interest).toBeGreaterThan(200);
    const slow = payoffPace(2000, 0.1999 / 12, 100, '2027-12-15', '2026-12-15');
    expect(slow.months).toBeGreaterThan(20);
    expect(slow.shortBy).toBeGreaterThan(900);
    expect(payoffPace(2000, 0.02, 30, null, '2026-12-15').payoffDate).toBeNull(); // doesn't cover the interest
  });
});
