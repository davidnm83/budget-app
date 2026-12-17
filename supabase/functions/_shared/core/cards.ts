// GENERATED from packages/core/src by `npm run sync-core`. Do not edit here.
/**
 * Credit cards: the statement cycle from its closing and due days, how much of the last
 * statement is still to pay, an interest estimate if it isn't paid in full, and utilisation.
 */
import { addDays, daysBetween, parseIso, toIso, type IsoDate } from './dates.ts';
import { round2 } from './money.ts';
import { looksLikePayment, planHeld, planSchedule, type PlanOnCard } from './plans.ts';

function onDay(y: number, m: number, day: number): IsoDate {
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toIso(new Date(Date.UTC(y, m, Math.min(day, last))));
}

/** A closing date on a Saturday or Sunday moved to the Monday after. */
function weekday(iso: IsoDate): IsoDate {
  const d = parseIso(iso), w = d.getUTCDay();
  return w === 6 ? toIso(new Date(d.getTime() + 2 * 86_400_000)) : w === 0 ? toIso(new Date(d.getTime() + 86_400_000)) : iso;
}

/**
 * Last and next statement closing dates around `today`, the one before the last (`prevClose`), and the payment
 * due date for the last statement. `mondays`: the bank closes on the Monday when the day falls on a weekend.
 */
export function cardCycle(today: IsoDate, statementDay: number, dueDay: number, mondays = false) {
  const t = parseIso(today);
  const close = (y: number, m: number) => (mondays ? weekday(onDay(y, m, statementDay)) : onDay(y, m, statementDay));
  let y = t.getUTCFullYear(), m = t.getUTCMonth();
  let lastClose = close(y, m);
  if (lastClose > today) { m -= 1; if (m < 0) { m = 11; y -= 1; } lastClose = close(y, m); }
  const nextClose = close(y, m + 1);
  const prevClose = close(y, m - 1);
  const lc = parseIso(onDay(y, m, statementDay));
  // The due day comes after the close: same month if the day is later, otherwise next month.
  let due = onDay(lc.getUTCFullYear(), lc.getUTCMonth(), dueDay);
  if (due <= lastClose) due = onDay(lc.getUTCFullYear(), lc.getUTCMonth() + 1, dueDay);
  return { lastClose, nextClose, prevClose, due, cycleDays: daysBetween(lastClose, nextClose), daysToDue: daysBetween(today, due) };
}

/**
 * The date a transaction counts on for statements. Some banks put what's dated on the closing day itself on the
 * next statement (`closeDayNext`): those count the day after, and so does a plan set up that day.
 */
export function statementDate(date: IsoDate, statementDay: number, mondays: boolean, closeDayNext: boolean): IsoDate {
  if (!closeDayNext) return date;
  return cardCycle(date, statementDay, 1, mondays).lastClose === date ? toIso(new Date(parseIso(date).getTime() + 86_400_000)) : date;
}

/** The closing date before `close`: the same day a month earlier (a cycle's length back is close enough when the day is short). */
export function prevCloseOf(close: IsoDate, _cycleDays = 30): IsoDate {
  const c = parseIso(close);
  return onDay(c.getUTCFullYear(), c.getUTCMonth() - 1, c.getUTCDate());
}

/** Interest on a balance for some days at an annual rate in percent (simple daily interest). */
export function cardInterest(owed: number, aprPercent: number, days: number): number {
  return round2(Math.max(0, owed) * (aprPercent / 100 / 365) * days);
}

export function utilization(owed: number, limit: number | null | undefined): number | null {
  return limit && limit > 0 ? Math.max(0, owed) / limit : null;
}

export interface CardStatus {
  statementOwed: number;   // what you owed when the last statement closed
  paidSince: number;       // payments since then
  leftToPay: number;       // to pay by the due date: what's left of the statement, and never less than the minimum still due
  /** What's left of the statement itself (its balance less payments since), without the minimum's floor. */
  statementLeft?: number;
  spentThisCycle: number;  // charges since the statement closed
  interestIfUnpaid: number | null; // one cycle of interest on what's left, if APR is known
  /** An estimate of the minimum still to pay: on the whole statement, balance transfers included, less payments since. */
  minimumLeft?: number;
  /** The card's balance as the bank had it when the statement closed (what the statement prints as its new balance). */
  balanceAtClose?: number;
}

/** `owedNow` positive; txns in app sign (charges negative, payments positive). */
/** `deferred`: the part of the balance on payment plans that wasn't billed yet when the statement closed (see plansDeferred); a statement doesn't ask for it. */
export function cardStatus(owedNow: number, txns: { date: IsoDate; amount: number }[], lastClose: IsoDate, cycleDays: number, apr: number | null, deferred = 0): CardStatus {
  const after = txns.filter((t) => t.date > lastClose);
  const paidSince = round2(after.filter((t) => t.amount > 0).reduce((s, t) => s + t.amount, 0));
  const spentThisCycle = round2(-after.filter((t) => t.amount < 0).reduce((s, t) => s + t.amount, 0));
  const statementOwed = round2(Math.max(0, owedNow + paidSince - spentThisCycle - Math.max(0, deferred)));
  const leftToPay = round2(Math.max(0, statementOwed - paidSince));
  return { statementOwed, paidSince, leftToPay, spentThisCycle, interestIfUnpaid: apr ? cardInterest(leftToPay + spentThisCycle / 2, apr, cycleDays) : null };
}

/**
 * The card's statement with payment plans in it (option B). The balance when the statement closed
 * is worked back from today's; the part of it that was a plan not yet billed is left out, since a
 * statement doesn't ask for that. The purchase and the bank's plan credit are plan movements: they
 * count as neither spending nor payments, so a $1,800 plan credit no longer looks like a payment.
 */
export function cardStatement(owedNow: number, txns: { id?: string; date: IsoDate; amount: number; name?: string | null; importId?: string | null; transfer?: boolean | null }[], lastClose: IsoDate, cycleDays: number, apr: number | null, plans: PlanOnCard[] = [],
  transfers: { held: number; moves: (string | null | undefined)[] } = { held: 0, moves: [] }, rule: MinimumRule = DEFAULT_MINIMUM, prevCloseAt?: IsoDate,
  /** The statement's balance as you entered it from the bank (a statement check), when there is one for this close. */
  stated?: number | null,
  /** The balance is the app's own (a manual card): the plan charges the app writes are in it. */
  ownBalance = false): CardStatus {
  // `transfers`: the promo balance transfers on this card that were already on it when the statement
  // closed (left out like a plan), and their charges (moved money, not spending).
  const moves = new Set([...plans.flatMap((p) => [p.purchaseTxnId, p.creditTxnId]), ...transfers.moves].filter(Boolean) as string[]);
  const after = txns.filter((t) => t.date > lastClose);
  const atClose = owedNow + after.reduce((s, t) => s + t.amount, 0);
  const held = plans.reduce((s, p) => s + planHeld(p, lastClose), 0) + Math.max(0, transfers.held);
  const prevClose = prevCloseAt ?? prevCloseOf(lastClose, cycleDays);
  // A plan's interest and fees billed with its instalment aren't in the bank's balance yet: the amount due adds them.
  const onPlans = plansOnStatement(plans, prevClose, lastClose, txns);
  // Worked back from today's balance, which is only right once the bank feed has every transaction since the close.
  const worked = round2(Math.max(0, atClose - held + (ownBalance ? 0 : onPlans.unlisted)));
  // The bank's own figure wins. It may be the new balance with plans in it, or the amount due without them: whichever
  // is nearer the worked-back one.
  const statementOwed = stated == null ? worked
    : round2(Math.max(0, [stated, stated - held + onPlans.unlisted].sort((a, b) => Math.abs(a - worked) - Math.abs(b - worked))[0]));
  const real = after.filter((t) => !(t.id && moves.has(t.id)));
  // A credit is a payment when it's a transfer (paid from your own account) or says so (or has no text); any other (a refund,
  // a return) takes away from this cycle's spending instead: banks don't count it toward the statement or its minimum.
  const isPayment = (t: { amount: number; name?: string | null; transfer?: boolean | null }) => isCardPayment(t);
  const paidSince = round2(real.filter(isPayment).reduce((s, t) => s + t.amount, 0));
  const spentThisCycle = round2(real.filter((t) => !isPayment(t)).reduce((s, t) => s - t.amount, 0));
  const statementLeft = round2(Math.max(0, statementOwed - paidSince));
  // The interest and fees on this statement count toward the minimum for banks that add them.
  const charges = rule.plusCharges ? round2(statementCharges(txns, prevClose, lastClose) + onPlans.fees) : 0;
  const billed = rule.plusPlans ? onPlans.instalments : 0;
  const minimumLeft = round2(Math.max(0, minimumPayment(statementOwed + Math.max(0, transfers.held), rule, charges, billed) - paidSince));
  // A statement with nothing new on it (all on a balance transfer or plan) still asks for its minimum.
  const leftToPay = Math.max(statementLeft, minimumLeft);
  return { statementOwed, paidSince, leftToPay, statementLeft, spentThisCycle, minimumLeft, balanceAtClose: round2(Math.max(0, atClose)), interestIfUnpaid: apr ? cardInterest(statementLeft + spentThisCycle / 2, apr, cycleDays) : null };
}

/** Money in and out per month for the last `months` months (oldest first). */
export function monthlyFlow(txns: { date: IsoDate; amount: number }[], today: IsoDate, months: number) {
  const out: { month: IsoDate; in: number; out: number }[] = [];
  const t = parseIso(today);
  for (let k = months - 1; k >= 0; k--) {
    const d = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - k, 1));
    const month = toIso(d);
    const end = toIso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    const rows = txns.filter((x) => x.date >= month && x.date <= end);
    out.push({ month, in: round2(rows.filter((x) => x.amount > 0).reduce((s, x) => s + x.amount, 0)), out: round2(-rows.filter((x) => x.amount < 0).reduce((s, x) => s + x.amount, 0)) });
  }
  return out;
}


// ───────────── balance transfers ─────────────

/** Money moved from one card to another, usually at a low promo rate until `promoEnd`, for a fee. */
export interface BalanceTransfer {
  id: string;
  fromAccountId: string;   // the card paid off
  toAccountId: string;     // the card now carrying it
  amount: number;          // positive
  fee: number;             // positive, charged on the new card
  date: IsoDate;
  promoApr: number | null; // yearly %, while the promo lasts
  promoEnd: IsoDate | null;
  outTxnId?: string | null; inTxnId?: string | null; feeTxnId?: string | null;
  /** What was left of it day by day, as payments were shared out (transferLedger). Without it: the amount, up to what the card owes. */
  history?: TransferLeft[];
}

/** A credit on a card that pays it: a transfer from your own account, or one whose text says it's a payment (or has none). Others are refunds. */
export const isCardPayment = (t: { amount: number; name?: string | null; transfer?: boolean | null }) => t.amount > 0 && (!!t.transfer || !t.name || looksLikePayment(t.name));

/** What was left of a transfer at the end of a day, from that day on (see transferLedger). */
export interface TransferLeft { date: IsoDate; left: number }
/** What was left of a transfer at the end of `date`, or null when that isn't known. */
export function leftOn(history: TransferLeft[] | null | undefined, date: IsoDate): number | null {
  if (!history?.length) return null;
  let out: number | null = null;
  for (const h of history) { if (h.date <= date) out = h.left; else break; }
  return out;
}

/**
 * How a card's payments pay down its balance transfers, the way Canadian banks (TD among them) share them out.
 * Each statement's minimum first pays its interest, fees and plan instalments (`rest`); the rest of the minimum
 * (`core`, the $10 or the percentage) goes to the lowest-rate balance (a promo transfer). What's paid above the
 * minimum goes to the highest-rate balance first: the card's regular balance, then the transfers. Transfers at
 * the same rate are paid in the order their promo ends. A figure from a statement (`leftAmount` on `leftOn`)
 * sets a transfer's balance that day. What's left of the card's balance after its transfers and plans is the
 * regular balance; a transfer never holds more than that leaves room for.
 */
export function transferLedger(o: {
  transfers: (BalanceTransfer & { leftAmount?: number | null; leftOn?: IsoDate | null })[];
  /** The card's transactions (by the dates statements go by), from before the first transfer to today. */
  txns: { id?: string; date: IsoDate; amount: number; name?: string | null; transfer?: boolean | null }[];
  /** Owed on the card now, as the bank's balance has it (positive). */
  owedNow: number;
  /** Plan purchases inside the bank's balance on a date (not the regular balance). */
  heldOn?: (date: IsoDate) => number;
  /** Statement closing dates, oldest first. */
  closes: IsoDate[];
  /** A statement's minimum, split into what pays interest, fees and instalments, and the rest. */
  partsAt?: (close: IsoDate, owedAtClose: number) => { core: number; rest: number };
  /** Plan purchases and credits, and the like: not payments. */
  moves?: Set<string>;
  /**
   * The card's regular (non-promo) balance on average through the cycle that closes on a date, when it can be told (see regularFromInterest).
   * The ledger turns it into the balance at the close (allowing for when the cycle's payments and charges landed); the transfers make up the rest.
   */
  regularAt?: (close: IsoDate) => number | null;
  today: IsoDate;
}): Map<string, TransferLeft[]> {
  const out = new Map<string, TransferLeft[]>();
  const list = o.transfers.filter((t) => t.date <= o.today);
  if (!list.length) return out;
  const own = new Set(list.flatMap((t) => [t.inTxnId, t.outTxnId, t.feeTxnId]).filter(Boolean) as string[]);
  const startOf = (t: BalanceTransfer) => o.txns.find((x) => x.id && x.id === t.inTxnId)?.date ?? t.date;
  const first = list.reduce((m, t) => (startOf(t) < m ? startOf(t) : m), o.today);
  // From the statement before the first transfer: its minimum is what the first payment after goes by.
  const start = o.closes.filter((c) => c <= first).pop() ?? first;
  const txns = o.txns.filter((t) => t.date >= start && t.date <= o.today);
  let owed = o.owedNow + txns.reduce((x, t) => x + t.amount, 0);
  const held = (d: IsoDate) => (o.heldOn ? o.heldOn(d) : 0);
  const seg = new Map<string, number>();
  const sum = () => [...seg.values()].reduce((a, b) => a + b, 0);
  const rate = (t: BalanceTransfer) => t.promoApr ?? 0;
  const ends = (t: BalanceTransfer) => t.promoEnd ?? '9999-12-31';
  const lowFirst = [...list].sort((a, b) => rate(a) - rate(b) || ends(a).localeCompare(ends(b)) || a.date.localeCompare(b.date));
  const highFirst = [...list].sort((a, b) => rate(b) - rate(a) || ends(a).localeCompare(ends(b)) || a.date.localeCompare(b.date));
  const payInto = (order: typeof list, amount: number) => {
    for (const t of order) {
      if (amount <= 0.004) break;
      const has = seg.get(t.id);
      if (has == null || has <= 0) continue;
      const take = Math.min(has, amount);
      seg.set(t.id, round2(has - take)); amount = round2(amount - take);
    }
    return amount;
  };
  let core = 0, rest = 0; // what's left of the last statement's minimum, in its two parts
  const moved: { date: IsoDate; by: number }[] = []; // how each transaction changed the regular balance
  const days = [...new Set([...txns.map((t) => t.date), ...list.map(startOf), ...list.filter((t) => t.leftOn).map((t) => t.leftOn!), ...o.closes.filter((c) => c >= start && c <= o.today)])].sort();
  const closes = new Set(o.closes);
  for (const d of days) {
    for (const t of list) if (startOf(t) === d && !seg.has(t.id)) seg.set(t.id, round2(t.amount + t.fee));
    // Charges first, so a payment the same day finds them.
    for (const x of txns.filter((y) => y.date === d).sort((a, b) => a.amount - b.amount)) {
      const pays = !(x.id && (own.has(x.id) || o.moves?.has(x.id))) && isCardPayment(x);
      const regular = owed - sum() - held(d);
      owed = round2(owed - x.amount);
      if (!pays) { if (!(x.id && (own.has(x.id) || o.moves?.has(x.id)))) moved.push({ date: d, by: owed - sum() - held(d) - regular }); continue; }
      let p = x.amount;
      const toRest = Math.min(p, rest); rest -= toRest; p -= toRest;
      const toCore = Math.min(p, core); core -= toCore; p -= toCore;
      p += payInto(lowFirst, toCore); // nothing on a transfer: it stays with the regular balance
      const toRegular = Math.min(p, Math.max(0, regular - toRest)); p -= toRegular;
      payInto(highFirst, p);
      moved.push({ date: d, by: owed - sum() - held(d) - regular });
    }
    for (const t of list) if (t.leftOn === d && t.leftAmount != null && seg.has(t.id)) seg.set(t.id, round2(Math.max(0, t.leftAmount)));
    // Never more on the transfers than the balance leaves room for (a credit the app can't place, a missed transaction).
    const room = round2(owed - held(d));
    if (sum() > room + 0.004) payInto(highFirst, round2(sum() - Math.max(0, room)));
    // A statement whose interest tells the regular balance: the transfers hold the rest of what's owed (never more than they started at).
    // (A figure typed in from that statement wins.)
    const average = closes.has(d) && o.regularAt && !list.some((t) => t.leftOn === d && t.leftAmount != null) ? o.regularAt(d) : null;
    // From the cycle's average to its closing balance: each change counts for the part of the cycle before it landed
    // (a payment a week before the close lowered the average by only a quarter of itself).
    const prev = o.closes.filter((c) => c < d).pop() ?? addDays(d, -30), span = Math.max(1, daysBetween(prev, d));
    const regular = average == null ? null
      : round2(Math.max(0, average + moved.filter((m) => m.date > prev && m.date <= d).reduce((x, m) => x + (m.by * daysBetween(prev, m.date)) / span, 0)));
    if (regular != null) {
      const target = round2(Math.max(0, owed - held(d) - regular)), have = sum();
      if (have > target + 0.004) payInto(highFirst, round2(have - target));
      else if (have < target - 0.004) {
        let more = round2(target - have);
        for (const t of [...highFirst].reverse()) {
          if (more <= 0.004) break;
          const has = seg.get(t.id); if (has == null) continue;
          const up = Math.min(more, round2(t.amount + t.fee - has));
          if (up > 0) { seg.set(t.id, round2(has + up)); more = round2(more - up); }
        }
      }
    }
    if (closes.has(d)) { const m = o.partsAt ? o.partsAt(d, owed) : { core: 0, rest: 0 }; core = Math.max(0, m.core); rest = Math.max(0, m.rest); }
    for (const [id, left] of seg) {
      const h = out.get(id) ?? [];
      if (!h.length || Math.abs(h[h.length - 1].left - left) > 0.004) h.push({ date: d, left });
      out.set(id, h);
    }
  }
  return out;
}

/**
 * The regular balance a statement's purchase interest points to: interest is charged daily on it, so
 * interest ÷ (rate ÷ 365 × days) is about what was carried on average through the cycle. Null without
 * interest (the statement before was paid in full, so it can't be told) or without a rate.
 */
export function regularFromInterest(interest: number, apr: number | null | undefined, cycleDays: number): number | null {
  if (!(interest > 0) || !apr || !(cycleDays > 0)) return null;
  return round2(interest / ((apr / 100 / 365) * cycleDays));
}

/** Interest charged on a statement (by name), apart from a payment plan's own and the given transactions (a transfer's). */
export function statementInterest(txns: { id?: string; date: IsoDate; amount: number; name?: string | null; importId?: string | null }[], prevClose: IsoDate, close: IsoDate, leaveOut = new Set<string>()): number {
  return round2(txns.filter((t) => t.date > prevClose && t.date <= close && t.amount < 0 && !t.importId?.startsWith('plan:') && !(t.id && leaveOut.has(t.id))
    && /interest|int[ée]r[êe]t/i.test(t.name ?? '') && !/balance transfer|transfert de solde|cash advance|avance/i.test(t.name ?? ''))
    .reduce((s, t) => s - t.amount, 0));
}

/** A card's payment due dates from today (the next one on or after it) up to and including `until`. */
export function dueDatesUntil(today: IsoDate, statementDay: number, dueDay: number, until: IsoDate, mondays = false): IsoDate[] {
  const out: IsoDate[] = [];
  let c = cardCycle(today, statementDay, dueDay, mondays);
  for (let i = 0; i < 120; i++) {
    if (c.due > until) break;
    if (c.due >= today && !out.includes(c.due)) out.push(c.due);
    c = cardCycle(c.nextClose, statementDay, dueDay, mondays);
  }
  return out;
}

export interface TransferPlan {
  /** What to pay each month now (the first step); null when no transfer has an end date or it can't be done. */
  perMonth: number | null;
  /** The payment for each stretch, up to each promo end: the least steady amount that still clears everything in time. Never goes up. */
  steps: { until: IsoDate; perMonth: number; payments: number }[];
  /** Of each payment, about what goes to interest, fees and instalments (on average). */
  charges: number;
  /** Payments until the last promo ends. */
  payments: number;
  /** Each transfer: the payment that clears it at that pace, and how many payments there are before its promo ends. */
  clears: { id: string; on: IsoDate | null; payments: number }[];
}

type PlanInput = {
  transfers: { id: string; left: number; apr: number | null; promoEnd: IsoDate | null }[];
  regular: number; regularApr: number | null;
  /** Payment dates, oldest first (dueDatesUntil). */
  dueDates: IsoDate[];
  extraAt?: (due: IsoDate) => number;
  core: number;
};
type PlanState = { left: Map<string, number>; reg: number; on: Map<string, IsoDate>; charges: number };

/** Pays a card month by month the way it shares out a payment (see transferPlan). */
function cardPayer(o: PlanInput) {
  const list = o.transfers.filter((t) => t.left > 0.004);
  const rate = (t: { apr: number | null }) => t.apr ?? 0;
  const ends = (t: { promoEnd: IsoDate | null }) => t.promoEnd ?? '9999-12-31';
  const low = [...list].sort((a, b) => rate(a) - rate(b) || ends(a).localeCompare(ends(b)));
  const high = [...list].sort((a, b) => rate(b) - rate(a) || ends(a).localeCompare(ends(b)));
  const start = (): PlanState => ({ left: new Map(list.map((t) => [t.id, t.left])), reg: Math.max(0, o.regular), on: new Map(), charges: 0 });
  const pay = (from: PlanState, dates: IsoDate[], amount: number): PlanState => {
    const st: PlanState = { left: new Map(from.left), reg: from.reg, on: new Map(from.on), charges: from.charges };
    const into = (order: typeof list, a: number, d: IsoDate) => {
      for (const t of order) {
        if (a <= 0.004) break;
        const has = st.left.get(t.id)!; if (has <= 0.004) continue;
        const take = Math.min(has, a); st.left.set(t.id, round2(has - take)); a = round2(a - take);
        if (has - take <= 0.004 && !st.on.has(t.id)) st.on.set(t.id, d);
      }
      return a;
    };
    for (const d of dates) {
      const due = round2((o.extraAt ? o.extraAt(d) : 0) + (o.regularApr ? (st.reg * o.regularApr) / 100 / 12 : 0));
      st.charges += due;
      let p = amount - due;
      if (p <= 0) { st.reg = round2(st.reg - p); continue; } // short of the charges: what's unpaid joins the regular balance
      const c = Math.min(p, o.core); p -= c;
      p += into(low, c, d);
      const r = Math.min(p, st.reg); st.reg = round2(st.reg - r); p -= r;
      into(high, p, d);
    }
    return st;
  };
  return { list, start, pay, countBefore: (end: IsoDate | null) => (end ? o.dueDates.filter((d) => d <= end).length : o.dueDates.length) };
}

/**
 * What to pay on a card each month to clear its promo balance transfers in time, paid the way the card shares out a payment
 * (see transferLedger): each payment first covers the statement's interest, fees and instalments (`extraAt`), then the
 * minimum's own part (`core`) goes to the lowest rate (the transfer ending first), and the rest to the regular balance and then
 * the transfers, highest rate first (at the same rate, the one ending first). As steady as it can be: the least amount that,
 * paid every month, clears each transfer by its promo end; once an early deadline that needed more has passed, it can drop. Assumes no
 * new purchases on the card.
 */
export function transferPlan(o: PlanInput): TransferPlan {
  const { list, start, pay, countBefore } = cardPayer(o);
  let state = start();
  const clears = (on: Map<string, IsoDate>) => list.map((t) => ({ id: t.id, on: on.get(t.id) ?? null, payments: countBefore(t.promoEnd) }));
  const average = (st: PlanState) => (o.dueDates.length ? round2(st.charges / o.dueDates.length) : 0);
  // Stretches: the due dates up to each promo end (an end with no due date of its own joins the stretch before it).
  const endsAt = [...new Set(list.filter((t) => t.promoEnd).map((t) => t.promoEnd!))].sort();
  const stretches: { until: IsoDate; dates: IsoDate[]; need: string[] }[] = [];
  let used = 0;
  for (const e of endsAt) {
    const dates = o.dueDates.slice(used).filter((d) => d <= e);
    const need = list.filter((t) => t.promoEnd === e).map((t) => t.id);
    if (dates.length) { stretches.push({ until: e, dates, need }); used += dates.length; }
    else if (stretches.length) { stretches[stretches.length - 1].need.push(...need); stretches[stretches.length - 1].until = e; }
    else return { perMonth: null, steps: [], charges: 0, payments: o.dueDates.length, clears: clears(new Map()) };
  }
  if (!stretches.length) return { perMonth: null, steps: [], charges: average(pay(state, o.dueDates, 0)), payments: o.dueDates.length, clears: clears(new Map()) };
  // Each stretch pays the least steady amount that, kept up to the end, clears every transfer still left by its own promo end.
  // So the amount never goes up: it holds, or drops once a deadline that needed more has passed.
  const steps: TransferPlan['steps'] = [];
  for (let k = 0; k < stretches.length; k++) {
    const rest = stretches.slice(k);
    const ok = (amount: number) => {
      let st = state;
      for (const s of rest) { st = pay(st, s.dates, amount); if (!s.need.every((id) => (st.left.get(id) ?? 0) <= 0.004)) return false; }
      return true;
    };
    let lo = 0, hi = Math.ceil([...state.left.values()].reduce((a, b) => a + b, 0) + state.reg + 10_000);
    if (!ok(hi)) return { perMonth: null, steps, charges: 0, payments: o.dueDates.length, clears: clears(state.on) };
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (ok(mid)) hi = mid; else lo = mid + 1; }
    state = pay(state, stretches[k].dates, hi);
    steps.push({ until: stretches[k].until, perMonth: hi, payments: stretches[k].dates.length });
  }
  // Fold steps within $5 of each other together (keeping the earlier, higher amount: it just clears a little early).
  const merged = steps.reduce<TransferPlan['steps']>((a, x) => { const l = a[a.length - 1]; if (l && l.perMonth - x.perMonth < 5) { l.until = x.until; l.payments += x.payments; } else a.push({ ...x }); return a; }, []);
  return { perMonth: merged[0]?.perMonth ?? null, steps: merged, charges: average(state), payments: used, clears: clears(state.on) };
}

/** At an amount you choose each month: when each transfer clears, and what would still be on it when its promo rate ends. */
export interface TransferPace {
  amount: number;
  transfers: { id: string; on: IsoDate | null; leftAtEnd: number; interestAfter: number }[];
  /** Every transfer clears before its promo ends. */
  inTime: boolean;
}
export function transferPaceAt(o: PlanInput, amount: number, laterRate: number | null): TransferPace {
  const { list, start, pay } = cardPayer(o);
  const s0 = start();
  // Past the last due date, keep paying the same, to see when the rest would go (two more years at most).
  const extra: IsoDate[] = [];
  const last = o.dueDates[o.dueDates.length - 1];
  if (last) for (let i = 1; i <= 24; i++) { const d = new Date(Date.UTC(Number(last.slice(0, 4)), Number(last.slice(5, 7)) - 1 + i, Number(last.slice(8, 10)))); extra.push(d.toISOString().slice(0, 10)); }
  const full = pay(s0, [...o.dueDates, ...extra], amount);
  const out = list.map((t) => {
    const before = t.promoEnd ? o.dueDates.filter((d) => d <= t.promoEnd!) : o.dueDates;
    const atEnd = round2(pay(s0, before, amount).left.get(t.id) ?? 0);
    return { id: t.id, on: full.on.get(t.id) ?? null, leftAtEnd: atEnd, interestAfter: laterRate ? round2((atEnd * laterRate) / 100 / 12) : 0 };
  });
  return { amount, transfers: out, inTime: out.every((x) => x.leftAtEnd <= 0.004) };
}

export interface TransferProgress {
  /** Still on the new card from it: what that card owes, up to the amount moved and its fee. */
  remaining: number;
  daysLeft: number | null;
  monthsLeft: number | null;
  /** A month, to clear it before the promo rate ends. */
  perMonth: number | null;
  ended: boolean;
}

/**
 * What of these transfers to a card a statement closing on `lastClose` leaves out: the ones made by
 * then whose promo rate hadn't ended, at what's left of them. Plus their charges, which aren't spending.
 */
export function transfersOnStatement(list: BalanceTransfer[], owedOnTo: number, lastClose: IsoDate, today: IsoDate): { held: number; moves: (string | null | undefined)[] } {
  const held = list.filter((t) => t.date <= lastClose && (!t.promoEnd || t.promoEnd > lastClose))
    .reduce((s, t) => s + (leftOn(t.history, lastClose) ?? transferProgress(t, owedOnTo, today).remaining), 0);
  return { held: round2(Math.min(held, owedOnTo)), moves: list.map((t) => t.inTxnId) };
}

export function transferProgress(t: BalanceTransfer, owedOnTo: number, today: IsoDate): TransferProgress {
  const remaining = round2(Math.max(0, Math.min(owedOnTo, leftOn(t.history, today) ?? t.amount + t.fee)));
  if (!t.promoEnd) return { remaining, daysLeft: null, monthsLeft: null, perMonth: null, ended: false };
  const daysLeft = daysBetween(today, t.promoEnd);
  const monthsLeft = daysLeft <= 0 ? 0 : Math.max(1, Math.ceil(daysLeft / 30.44));
  return { remaining, daysLeft, monthsLeft, perMonth: monthsLeft ? round2(remaining / monthsLeft) : null, ended: daysLeft < 0 };
}

/**
 * The transactions of a balance transfer, among both cards' rows: the credit on the old card and the
 * charge on the new one for the amount (within 5 days of its date), and the fee on the new card
 * (within a month). Each null when not found yet.
 */
export function findTransferTxns<T extends { id: string; account_id: string; date: IsoDate; amount: number }>(t: BalanceTransfer, txns: T[], taken: Set<string> = new Set()) {
  const near = (r: T, days: number) => Math.abs(daysBetween(t.date, r.date)) <= days && !taken.has(r.id);
  const same = (a: number, b: number) => Math.abs(a - b) <= 0.01;
  const out = txns.find((r) => r.account_id === t.fromAccountId && same(r.amount, t.amount) && near(r, 5)) ?? null;
  const into = txns.find((r) => r.account_id === t.toAccountId && same(r.amount, -t.amount) && near(r, 5)) ?? null;
  const fee = t.fee > 0 ? txns.find((r) => r.account_id === t.toAccountId && same(r.amount, -t.fee) && near(r, 35) && r.id !== into?.id) ?? null : null;
  return { out, into, fee };
}

/**
 * How a card's minimum payment is worked out. Banks use a few shapes: a fixed amount plus the statement's
 * interest and fees ($10 + interest), a share of the balance with a floor (3%, at least $10), or a share
 * plus interest and fees. Some round up to the dollar. Cards with payment plans usually add the instalments
 * billed on the statement on top ($10 + interest and fees + the instalment). Never more than the balance.
 */
export interface MinimumRule {
  base: 'fixed' | 'percent';
  /** Dollars for 'fixed', percent of the balance for 'percent'. */
  amount: number;
  /** The interest and fees charged on the statement are added. */
  plusCharges: boolean;
  /** Never less than this (unless the balance is smaller). */
  floor: number;
  round: 'cent' | 'dollar';
  /** The payment plan instalments billed on the statement are added (after the floor). */
  plusPlans?: boolean;
}
/** The estimate used until a card's own rule is known. */
export const DEFAULT_MINIMUM: MinimumRule = { base: 'percent', amount: 3, plusCharges: false, floor: 10, round: 'cent' };

/**
 * A statement's minimum payment. `charges`: the interest and fees billed on that statement; `plans`: the
 * payment plan instalments billed on it (the purchase part; a plan's own interest and fees are charges).
 */
export function minimumPayment(balance: number, rule: MinimumRule = DEFAULT_MINIMUM, charges = 0, plans = 0): number {
  if (balance <= 0) return 0;
  const core = rule.base === 'fixed' ? rule.amount : (balance * rule.amount) / 100;
  let m = Math.max(rule.floor, core + (rule.plusCharges ? Math.max(0, charges) : 0)) + (rule.plusPlans ? Math.max(0, plans) : 0);
  m = rule.round === 'dollar' ? Math.ceil(round2(m)) : round2(m);
  return round2(Math.min(balance, m));
}

/** A rule in words: "$10 + interest and fees", "3% of the balance, at least $10". */
export function minimumRuleText(r: MinimumRule): string {
  const core = r.base === 'fixed' ? `$${r.amount}` : `${r.amount}% of the balance`;
  return `${core}${r.plusCharges ? ' + interest and fees' : ''}${r.plusPlans ? ' + payment plan instalments' : ''}${r.floor > 0 && !(r.base === 'fixed' && r.floor <= r.amount) ? `, at least $${r.floor}` : ''}${r.round === 'dollar' ? ', rounded up to the dollar' : ''}`;
}

/** A statement checked against the bank: its balance, the interest and fees on it, and the minimum the bank asked for. */
export interface MinimumCheck { close: IsoDate; balance: number; charges: number; minimum: number; /** Payment plan instalments billed on it. */ plans?: number }

/** The rules that give the bank's minimum on every check (to the cent), simplest first. */
export function fitMinimumRule(checks: MinimumCheck[]): MinimumRule[] {
  if (!checks.length) return [];
  const out: MinimumRule[] = [];
  const add = (r: MinimumRule) => { if (checks.every((c) => Math.abs(minimumPayment(c.balance, r, c.charges, c.plans ?? 0) - c.minimum) < 0.005)) out.push(r); };
  // Instalments are only worth trying when a check has some; then the rules with them come first.
  const withPlans = checks.some((c) => (c.plans ?? 0) > 0) ? [true, false] : [false];
  for (const plusPlans of withPlans) for (const round of ['cent', 'dollar'] as const) {
    for (const amount of [10, 15, 20, 25]) add({ base: 'fixed', amount, plusCharges: true, floor: amount, round, ...(plusPlans ? { plusPlans } : {}) });
    for (const plusCharges of [false, true]) for (const amount of [1, 1.25, 1.5, 2, 2.2, 2.5, 3, 3.5, 4, 5]) for (const floor of [10, 15, 20, 25, 0]) add({ base: 'percent', amount, plusCharges, floor, round, ...(plusPlans ? { plusPlans } : {}) });
  }
  return out;
}

/**
 * What a statement (dated after `prevClose`, up to `close`) bills for payment plans, the way the bank bills it:
 *  • instalments: the purchase part, with the plan's interest and monthly fee unless the statement lists those as
 *    charges of their own (the plan's `postCharges` off; then `statementCharges` reads them);
 *  • fees: one-time plan fees charged in the period that the statement doesn't list as a charge of their own (`postFee`;
 *    a charge of the same amount from the bank near it means it did). Charged on the set-up day when there is one;
 *  • unlisted: the part of these not in the bank's balance when it closed: the plan's interest, which accrues month by
 *    month and is billed with the instalment, on a plan the bank keeps in its balance. The amount due has it on top of
 *    the balance less the plan still to come. (Plan fees are in the balance already: in the plan's amount, or listed.)
 */
export function plansOnStatement(plans: PlanOnCard[], prevClose: IsoDate, close: IsoDate, txns: { id?: string; date: IsoDate; amount: number; importId?: string | null }[] = []) {
  let instalments = 0, fees = 0, unlisted = 0;
  const paidOn = new Map(txns.filter((t) => t.id).map((t) => [t.id!, t.date]));
  for (const p of plans) {
    const inBalance = !(p.creditDate && p.creditDate <= close) && !(p.purchaseDate && p.purchaseDate > close);
    const s = planSchedule(p);
    for (const x of s.filter((y) => y.date > prevClose && y.date <= close)) {
      // Paid ahead, by a payment made before this statement closed: it isn't asked for again.
      const paidAhead = !!x.paidBy && (paidOn.get(x.paidBy) ?? '9999') <= close;
      if (!paidAhead) instalments += x.principal + (p.postCharges === false ? 0 : x.interest + x.monthlyFee);
      if (inBalance && p.postCharges !== false) unlisted += x.interest;
    }
    // The one-time fee: on the day it's charged (the set-up day, when known), else with the first instalment.
    const first = s[0];
    const feeDay = first?.feeOn ?? first?.date;
    if (first && first.fee > 0 && p.postFee !== false && feeDay > prevClose && feeDay <= close) {
      const from = toIso(new Date(parseIso(feeDay).getTime() - 40 * 86_400_000));
      const listed = txns.some((t) => !t.importId?.startsWith('plan:') && t.amount < 0 && Math.abs(-t.amount - first.fee) <= 0.05 && t.date >= from && t.date <= close);
      if (!listed) fees += first.fee;
    }
  }
  return { instalments: round2(instalments), fees: round2(fees), unlisted: round2(unlisted) };
}

/** The payment plan instalments billed on a statement, as the statement shows them (see plansOnStatement). */
export function plansBilled(plans: PlanOnCard[], prevClose: IsoDate, close: IsoDate): number {
  return plansOnStatement(plans, prevClose, close).instalments;
}

/** Interest and fees billed on a statement: the card's charges between the two closing dates that say so (not a payment plan's own). */
export function statementCharges(txns: { date: IsoDate; amount: number; name?: string | null; importId?: string | null }[], prevClose: IsoDate, close: IsoDate): number {
  // A payment plan's own interest and fees (written by the app, import_id "plan:…") are part of its instalment.
  return round2(txns.filter((t) => t.date > prevClose && t.date <= close && t.amount < 0 && !t.importId?.startsWith('plan:') && /interest|int[ée]r[êe]t|\bfee\b|\bfees\b|frais|charge annuelle|annual/i.test(t.name ?? ''))
    .reduce((s, t) => s - t.amount, 0));
}

/** The balance from a statement check for the statement that closed on `lastClose` (a few days either way), if any. */
export function statedBalance(checks: { close: IsoDate; balance: number }[] | null | undefined, lastClose: IsoDate): number | null {
  const c = (checks ?? []).find((x) => Math.abs(daysBetween(x.close, lastClose)) <= 3);
  return c ? c.balance : null;
}

/**
 * How much of each card payment paid down debt, as opposed to spending already counted in the budget.
 * A payment pays the statement before it (the latest close before its date). It first covers that statement's
 * spending (purchases, interest, fees, payment plan instalments, less refunds: `spending` lines, negative = spent),
 * plus anything earlier statements left unpaid; the rest of it paid down older debt (balance transfers, a balance
 * carried from before). Only payments on or after `from` are returned, by id.
 */
export function debtPaydown(o: {
  payments: { id: string; date: IsoDate; amount: number }[];
  spending: { date: IsoDate; amount: number }[];
  closes: IsoDate[];
  from: IsoDate;
}): Map<string, number> {
  return new Map([...debtPaydownDetail(o)].map(([id, d]) => [id, d.debt]));
}

/** debtPaydown with how each payment was worked out: the statement it paid, and how much of it covered spending. */
export function debtPaydownDetail(o: Parameters<typeof debtPaydown>[0]): Map<string, { debt: number; covered: number; close: IsoDate; prevClose: IsoDate | null }> {
  const out = new Map<string, { debt: number; covered: number; close: IsoDate; prevClose: IsoDate | null }>();
  const closes = [...new Set(o.closes)].sort();
  const pays = o.payments.filter((p) => p.amount > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const first = pays.find((p) => p.date >= o.from);
  if (!first) return out;
  // The statement the first counted payment pays; what came before it is taken as settled.
  let k = closes.reduce((x, c, i) => (c < first.date ? i : x), -1);
  if (k < 0) return out;
  let owed = 0;
  for (; k < closes.length; k++) {
    const prev = k > 0 ? closes[k - 1] : '0000-00-00', close = closes[k], next = closes[k + 1] ?? '9999-12-31';
    owed = Math.max(0, owed - o.spending.filter((s) => s.date > prev && s.date <= close).reduce((x, s) => x + s.amount, 0));
    for (const p of pays.filter((x) => x.date > close && x.date <= next)) {
      const covers = Math.min(p.amount, owed);
      owed = round2(owed - covers);
      if (p.date >= o.from) out.set(p.id, { debt: round2(p.amount - covers), covered: round2(covers), close, prevClose: k > 0 ? closes[k - 1] : null });
    }
  }
  return out;
}
