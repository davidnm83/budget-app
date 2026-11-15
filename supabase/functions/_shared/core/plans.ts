// GENERATED from packages/core/src by `npm run sync-core`. Do not edit here.
/**
 * Card payment plans: a purchase on a credit card paid off in monthly instalments, with an
 * optional one-time fee and interest on the plan.
 *
 * The bank doesn't list each instalment as a transaction, so the schedule is worked out here:
 * equal monthly payments (the usual loan formula when there is interest), each made of a part
 * that pays down the purchase and a part that is interest.
 */
import { parseIso, toIso, type IsoDate } from './dates.ts';
import { round2 } from './money.ts';

export interface PaymentPlan {
  id: string;
  description: string;
  principal: number;        // the purchase amount put on the plan (positive)
  months: number;
  startDate: IsoDate;       // date of the first instalment
  createdOn?: IsoDate | null; // the day it was set up with the bank (startDate is then the first statement close after it)
  setupFee: number;         // one-time fee, charged with the first instalment
  apr: number;              // yearly interest on the plan, in percent (0 = none)
  monthlyFee?: number;      // a fixed fee charged with every instalment (some cards charge this instead of interest)
  /** The statement lists the plan's interest and monthly fee as charges of their own (false); else they come with each instalment. */
  postCharges?: boolean;
  /** The statement lists the one-time fee as a charge of its own (false); else it comes with the first instalment. */
  postFee?: boolean;
  countFrom?: IsoDate | null; // instalments before this are tracked but not added to the budget
  closedOn?: IsoDate | null;  // paid off early on this date
  /** Changes to single instalments, by number: a different date, what the bank actually billed, the payment that paid it. */
  instalments?: Record<string, InstalmentChange>;
}

export interface InstalmentChange {
  date?: IsoDate;
  /** What the bank billed for it (purchase part + interest + fees), when that differs by a few cents. The last instalment takes up the difference. */
  amount?: number;
  /** The card payment that paid it (a transaction id). */
  paidBy?: string;
  /** Its month's budget: the instalment was added to the category's budget, or you said not to. */
  budget?: 'added' | 'skipped';
}

export interface Instalment {
  n: number;                // 1-based
  date: IsoDate;
  principal: number;        // the part that pays down the purchase
  interest: number;
  fee: number;              // the one-time fee, on the first instalment
  /** The one-time fee is charged on its own on this day (the day the plan was set up), so it isn't in `total`. */
  feeOn?: IsoDate;
  monthlyFee: number;       // the fixed fee charged every month
  total: number;            // what this instalment adds to the card's bill
  balanceAfter: number;     // of the purchase still on the plan
  moved: boolean;           // its date or amount was changed by hand
  paidBy: string | null;    // the card payment linked to it
}

/** The same day each month, falling back to the month's last day (the 31st → the 30th or 28th). */
export function monthsAfter(start: IsoDate, k: number): IsoDate {
  const s = parseIso(start);
  const last = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k + 1, 0)).getUTCDate();
  return toIso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, Math.min(s.getUTCDate(), last))));
}

/**
 * The first statement a plan set up on `setUp` is billed on: the first closing date (the card's statement day) on or
 * after it. Each later instalment is on the same day of the month after, so each lands on its own statement.
 */
export function firstStatementOn(setUp: IsoDate, statementDay: number): IsoDate {
  const s = parseIso(setUp);
  const close = (k: number) => {
    const last = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k + 1, 0)).getUTCDate();
    return toIso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + k, Math.min(statementDay, last))));
  };
  return close(0) >= setUp ? close(0) : close(1);
}

/** Every instalment of a plan. Paid off early: the instalments before that date, then one final payment of what was left. */
export function planSchedule(p: PaymentPlan): Instalment[] {
  const n = Math.max(1, Math.round(p.months));
  const r = p.apr > 0 ? p.apr / 100 / 12 : 0;
  const payment = r ? (p.principal * r) / (1 - (1 + r) ** -n) : p.principal / n;
  // Banks round the payment up to the next cent (the last one is a little less), then take the month's interest out of it.
  const billedPayment = Math.ceil(payment * 100 - 1e-6) / 100;
  const out: Instalment[] = [];
  const monthlyFee = round2(Math.max(0, p.monthlyFee ?? 0));
  let balance = p.principal;
  for (let i = 0; i < n; i++) {
    const ch = p.instalments?.[String(i + 1)] ?? {};
    const date = ch.date ?? monthsAfter(p.startDate, i);
    if (p.closedOn && date > p.closedOn) {
      // What was left when it was paid off, as one last instalment on that date.
      if (balance > 0.005) out.push({ n: out.length + 1, date: p.closedOn, principal: round2(balance), interest: 0, fee: 0, monthlyFee: 0, total: round2(balance), balanceAfter: 0, moved: false, paidBy: null });
      return out;
    }
    const interest = round2(balance * r);
    const fee = i === 0 ? round2(p.setupFee) : 0;
    // With a set-up date, the bank charges the one-time fee (or interest) that day, apart from the first instalment.
    const feeOn = fee > 0 && p.createdOn ? p.createdOn : undefined;
    const inTotal = feeOn ? 0 : fee;
    const last = i === n - 1;
    // A billed amount set by hand: the purchase part is what's left after interest and fees; the last instalment evens it out.
    const billed = !last && ch.amount != null && isFinite(ch.amount) ? Math.min(balance, Math.max(0, round2(ch.amount - interest - inTotal - monthlyFee))) : null;
    const principal = last ? round2(balance) : billed ?? Math.min(balance, round2(billedPayment - interest));
    balance = round2(balance - principal);
    out.push({ n: i + 1, date, principal, interest, fee, ...(feeOn ? { feeOn } : {}), monthlyFee, total: round2(principal + interest + inTotal + monthlyFee), balanceAfter: balance,
      moved: !!ch.date || billed != null, paidBy: ch.paidBy ?? null });
  }
  return out;
}

export interface PlanProgress {
  count: number; done: number;            // instalments in all, and dated on or before today
  monthly: number;                        // a usual instalment (purchase part + interest + monthly fee), without the one-time fee
  paid: number; left: number;             // of the purchase
  costPaid: number; costLeft: number;     // fee and interest so far, and still to come
  next: Instalment | null;
  endDate: IsoDate;
  finished: boolean;
}

export function planProgress(p: PaymentPlan, today: IsoDate): PlanProgress {
  const s = planSchedule(p);
  // Paid: dated today or earlier, or linked to the payment that paid it (early).
  const past = s.filter((x) => x.date <= today || x.paidBy), future = s.filter((x) => !(x.date <= today || x.paidBy));
  const sum = (xs: Instalment[], f: (x: Instalment) => number) => round2(xs.reduce((a, x) => a + f(x), 0));
  const usual = s.find((x) => x.n === Math.min(2, s.length)) ?? s[0];
  return {
    count: s.length, done: past.length, monthly: round2(usual.principal + usual.interest + usual.monthlyFee),
    paid: sum(past, (x) => x.principal), left: sum(future, (x) => x.principal),
    costPaid: sum(past, (x) => x.interest + x.fee + x.monthlyFee), costLeft: sum(future, (x) => x.interest + x.fee + x.monthlyFee),
    next: future[0] ?? null, endDate: s[s.length - 1].date, finished: !future.length,
  };
}

/**
 * How much of a card's balance is on plans and not yet billed as of `date`: the purchase amounts
 * of instalments still to come. A statement asks for the rest of the balance plus the instalments
 * that have come due, so this is what to leave out of "left to pay".
 */
export function plansDeferred(plans: PaymentPlan[], date: IsoDate): number {
  return round2(plans.reduce((s, p) => s + planSchedule(p).filter((x) => x.date > date).reduce((a, x) => a + x.principal, 0), 0));
}

/**
 * Where a plan's money sits on the card, for statements and what's owed (option B).
 *  • purchaseDate: when the purchase hit the card (none: a plan against the balance, there all along).
 *  • creditDate: when the bank moved it off the balance with a credit ("INSTALLMENT PLAN FOR $…"),
 *    if it does that. From then on each instalment comes as its own charge, and the rest of the plan
 *    is owed but not in the bank's balance.
 * `purchaseTxnId`/`creditTxnId`: those two transactions, which are plan movements, not spending or payments.
 */
export interface PlanOnCard extends PaymentPlan { purchaseDate?: IsoDate | null; purchaseTxnId?: string | null; creditTxnId?: string | null; creditDate?: IsoDate | null }

/** The purchase on the plan not billed by `date` (instalments after it). */
export const planUnbilled = (p: PaymentPlan, date: IsoDate) => round2(planSchedule(p).filter((x) => x.date > date).reduce((a, x) => a + x.principal, 0));

/** How much of the plan is inside the bank's balance on `date`: the unbilled part, between the purchase and the bank's plan credit. */
export function planHeld(p: PlanOnCard, date: IsoDate): number {
  if (p.purchaseDate && p.purchaseDate > date) return 0;
  if (p.creditDate && p.creditDate <= date) return 0;
  return planUnbilled(p, date);
}

/** Owed on plans the bank has moved off the balance: add it to the balance for what's owed in total. */
export function plansOffBalance(plans: PlanOnCard[], date: IsoDate): number {
  return round2(plans.reduce((s, p) => s + (p.creditDate && p.creditDate <= date ? planUnbilled(p, date) : 0), 0));
}

/**
 * The bank's plan credit for a plan, among a card's transactions: money in close to the plan's amount
 * (within 1%), from a few days before the purchase to the first instalment, preferring one whose text
 * says it's a plan. Null when there's none.
 */
export function findPlanCredit<T extends { id: string; date: IsoDate; amount: number; name: string }>(p: PlanOnCard, txns: T[], taken: Set<string> = new Set()): T | null {
  const from = p.purchaseDate ?? monthsAfter(p.startDate, -2);
  const near = (t: T) => t.amount > 0 && Math.abs(t.amount - p.principal) <= Math.max(0.01, p.principal * 0.01) && t.date >= from && t.date <= p.startDate && !taken.has(t.id) && t.id !== p.purchaseTxnId;
  const list = txns.filter(near);
  const named = list.find((t) => PLAN_WORDS.test(t.name));
  if (named) return named;
  // Without the plan in its name, only a credit of exactly the plan's amount, and never a payment you made to the card.
  const exact = list.filter((t) => Math.abs(t.amount - p.principal) < 0.005 && !looksLikePayment(t.name));
  return exact.length === 1 ? exact[0] : null;
}

const PLAN_WORDS = /instal+ment|plan|equal pay|pay over time/i;
/** A payment made to the card ("PAYMENT THANK YOU", "Payment"), not a plan credit from the bank, unless it names the plan. */
export const looksLikePayment = (name: string) => /payment|paiement|thank you|merci|pymt/i.test(name) && !PLAN_WORDS.test(name);

/** Instalments of these plans dated in a range (for the planner and the bills calendar). */
export function instalmentsBetween<T extends PaymentPlan>(plans: T[], from: IsoDate, to: IsoDate): { plan: T; inst: Instalment; count: number }[] {
  return plans.flatMap((plan) => { const s = planSchedule(plan); return s.filter((x) => x.date >= from && x.date <= to).map((inst) => ({ plan, inst, count: s.length })); })
    .sort((a, b) => a.inst.date.localeCompare(b.inst.date));
}

export interface PlanDuplicate<T> { plan: PaymentPlan; txn: T; n: number | null; why: string }
/**
 * Transactions entered by hand that do the same job as a plan's own entries: typed in before the plan was
 * set up, for one of its instalments (the same amount, within 1%, within a few days) or for the plan itself (its
 * description, near its start). The plan's own entries (import_id "plan:…") and the purchase and credit
 * it is linked to are never listed.
 */
export function findPlanDuplicates<T extends { id: string; accountId: string; date: IsoDate; amount: number; name: string; importId?: string | null }>(
  plans: (PlanOnCard & { accountId: string })[], manual: T[],
): PlanDuplicate<T>[] {
  const out: PlanDuplicate<T>[] = [];
  const seen = new Set<string>();
  const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  const days = (a: IsoDate, b: IsoDate) => Math.abs(parseIso(a).getTime() - parseIso(b).getTime()) / 864e5;
  for (const p of plans) {
    const mine = new Set([p.purchaseTxnId, p.creditTxnId].filter(Boolean) as string[]);
    const name = words(p.description);
    const sched = planSchedule(p);
    for (const t of manual) {
      if (seen.has(t.id) || mine.has(t.id) || t.accountId !== p.accountId || t.importId?.startsWith('plan:')) continue;
      const inst = sched.find((x) => days(x.date, t.date) <= 5 && Math.abs(Math.abs(t.amount) - x.total) <= Math.max(0.5, x.total * 0.01));
      const named = name.length > 0 && name.some((w) => words(t.name).includes(w)) && t.date >= monthsAfter(p.startDate, -2) && t.date <= (sched[sched.length - 1]?.date ?? p.startDate);
      if (!inst && !named) continue;
      seen.add(t.id);
      out.push({ plan: p, txn: t, n: inst?.n ?? null, why: inst ? `the same as instalment ${inst.n} (${inst.date}) of` : 'named like' });
    }
  }
  return out.sort((a, b) => a.txn.date.localeCompare(b.txn.date));
}
