// Goals (GOAL-1): loads goals with what each one counts (an account's balance, money marked for it,
// or what's still owed on a loan or card) and works out progress with @budget-app/core.
import { addDays, goalProgress, loanSummary, nextRefillDate, paymentsUntil, payoffNeeded, payoffPace, round2, transferProgress, type GoalKind, type GoalProgress, type PayoffPace } from '@budget-app/core';
import { loadTransfers, type CardTransfer } from './balanceTransfers';
import { loadAccounts, today } from './plan';
import { supabase } from './supabase';
import { signedBalance, type Account } from './types';

export interface GoalRow {
  id: string; name: string; icon: string | null; kind: GoalKind; target: number; target_date: string | null; start_date: string;
  start_value: number; account_id: string | null; refills: boolean; sort: number; closed_on: string | null;
  /** A 'transfer' goal: the balance transfer to clear. */
  transfer_id?: string | null;
  /** A payoff goal: what you'll pay a month (unset: what pays it off by the date, with interest). */
  monthly?: number | null;
}
export interface GoalEntry { id: string; goal_id: string; date: string; amount: number; note: string | null }
export interface Goal extends GoalRow {
  /** What the goal counts now: saved (savings) or still owed (payoff). */
  current: number;
  /** The date the pace is measured against (a yearly fund's next one). */
  due: string | null;
  account: Account | null;
  /** A 'transfer' goal's transfer. */
  transfer: CardTransfer | null;
  progress: GoalProgress;
  /** A card's transfers goal: the monthly amount you chose for the card (Balance transfers); a payoff goal: its own. */
  paying?: number | null;
  /** A payoff goal: at what you'll pay (or what's needed), when it's paid off and the interest; and the yearly rate it goes by (percent). */
  payoff?: (PayoffPace & { apr: number | null }) | null;
  entries: GoalEntry[];
}

/** What a payoff goal's account owes now (positive). */
export const owedOn = (a: Account) => Math.max(0, -signedBalance(a));

export async function loadGoals(): Promise<{ goals: Goal[]; accounts: Account[]; transfers: CardTransfer[] }> {
  const [g, e, accounts] = await Promise.all([
    supabase.from('goals').select('*').order('sort').order('created_at'),
    supabase.from('goal_entries').select('id, goal_id, date, amount, note').order('date', { ascending: false }),
    loadAccounts(),
  ]);
  // Balance transfers (worked out from the card's payments) only when a goal follows one.
  const rows = (g.data ?? []) as any[];
  const payoffOn = (type: string) => rows.filter((r) => r.kind === 'payoff' && !r.closed_on && accounts.find((a) => a.id === r.account_id)?.type === type).map((r) => r.account_id as string);
  // Balance transfers (worked out from the card's payments) only when a goal follows one, or a card is being paid off (their promo rates).
  const transfers = rows.some((r) => r.kind === 'transfer') || payoffOn('credit').length ? await loadTransfers() : [];
  // Loans being paid off without a rate: the interest they've been charged lately tells it.
  const loanIds = payoffOn('loan');
  const loanTxns = loanIds.length ? ((await supabase.from('transactions').select('account_id, date, amount, name').in('account_id', loanIds).gte('date', addDays(today(), -100)).eq('pending', false)).data ?? []) as any[] : [];
  if (g.error) throw new Error(/goals/.test(g.error.message) && /exist|schema cache/.test(g.error.message) ? 'Goals need the newest database update (supabase db push).' : g.error.message);
  const entries = ((e.data ?? []) as any[]).map((x) => ({ ...x, amount: Number(x.amount) })) as GoalEntry[];
  const now = today();
  const goals = rows.map((r): Goal => {
    const row: GoalRow = { ...r, target: Number(r.target), start_value: Number(r.start_value) };
    const account = accounts.find((a) => a.id === row.account_id) ?? null;
    const mine = entries.filter((x) => x.goal_id === row.id);
    const marked = mine.reduce((s, x) => s + x.amount, 0);
    const transfer = transfers.find((x) => x.id === row.transfer_id) ?? null;
    // A card's transfers (no transfer_id): all of them still open on it.
    const onCard = row.kind === 'transfer' && !row.transfer_id ? transfers.filter((x) => x.toAccountId === row.account_id && !x.closedOn) : [];
    const leftOf = (x: CardTransfer) => transferProgress(x, account ? owedOn(account) : Infinity, now).remaining;
    // A transfer: what's left of it, as the card's payments were shared out (see transferLedger).
    const current = row.kind === 'transfer' ? (transfer ? leftOf(transfer) : round2(onCard.reduce((s, x) => s + leftOf(x), 0)))
      : row.kind === 'payoff' ? (account ? owedOn(account) : row.start_value) : account ? signedBalance(account) : marked;
    // A yearly fund measures its pace over the year leading to its next date, from empty.
    const due = row.target_date && row.refills ? nextRefillDate(row.target_date, now) : row.target_date;
    const rolled = !!(row.refills && due && row.target_date && due !== row.target_date);
    const startDate = rolled ? `${Number(due!.slice(0, 4)) - 1}${due!.slice(4)}` : row.start_date;
    const startValue = rolled ? 0 : row.start_value;
    const progress = goalProgress({ kind: row.kind, target: row.target, targetDate: due, startDate, startValue, current }, now);
    // A card's transfers: the one monthly payment that clears them all in time (transferPlan), the same figure as the Balance transfers card.
    // One transfer: what's left over the payments due before its promo ends.
    let paying: number | null = null;
    if (row.kind === 'transfer' && !progress.done) {
      const plan = (transfer ?? onCard[0])?.plan;
      if (!transfer && plan?.perMonth != null) progress.perMonth = plan.perMonth;
      // At the amount you chose for the card: that's the monthly figure, and it's on pace only if everything clears in time
      // (behind by what would be left when the promos end).
      if (!transfer && plan?.chosen) {
        progress.perMonth = paying = plan.chosen.amount;
        const short = round2(plan.chosen.transfers.reduce((x, c) => x + c.leftAtEnd, 0));
        progress.onPace = short <= 0.004; progress.behind = short;
      }
      const n = transfer ? plan?.clears.find((c) => c.id === transfer.id)?.payments : null;
      if (transfer && n) progress.perMonth = round2(current / n);
    }
    // Paying off a loan or card: the monthly amount includes interest (a card's own rate; its promo transfers at theirs, kept apart
    // from the regular balance). With what you'll pay set, it's on pace only if that pays it off by the date.
    let payoff: Goal['payoff'] = null;
    if (row.kind === 'payoff' && !progress.done && account) {
      const apr = yearlyRate(account, current, transfers, loanTxns, now);
      const rate = (apr ?? 0) / 1200;
      const n = due ? paymentsUntil(now, due) : 0;
      if (n > 0) progress.perMonth = payoffNeeded(current, rate, n);
      const monthly = r.monthly != null ? Number(r.monthly) : null;
      const at = monthly ?? (n > 0 ? progress.perMonth : null);
      if (at) payoff = { ...payoffPace(current, rate, at, due, now), apr };
      if (monthly) {
        progress.perMonth = paying = monthly;
        if (due && payoff) { progress.onPace = payoff.shortBy <= 0.004; progress.behind = payoff.shortBy; }
      }
    }
    return { ...row, current, due, account, transfer, progress, paying, payoff, entries: mine };
  });
  return { goals, accounts, transfers };
}

/**
 * The yearly rate (percent) a payoff goes by: a card's rate, with its promo balance transfers at their own rates (an average over
 * what's owed); a loan's rate if set, else from the interest it was charged lately. Null when there's nothing to go by.
 */
function yearlyRate(a: Account, owed: number, transfers: CardTransfer[], loanTxns: any[], now: string): number | null {
  if (owed <= 0.005) return null;
  if (a.type === 'credit') {
    if (a.apr == null) return null;
    const promo = transfers.filter((x) => x.toAccountId === a.id && !x.closedOn && (!x.promoEnd || x.promoEnd >= now))
      .map((x) => ({ left: transferProgress(x, owed, now).remaining, apr: x.promoApr ?? 0 }));
    const held = Math.min(owed, promo.reduce((s, x) => s + x.left, 0));
    return round2(((owed - held) * Number(a.apr) + promo.reduce((s, x) => s + x.left * x.apr, 0)) / owed);
  }
  if (a.apr != null) return Number(a.apr);
  if (a.type === 'loan') {
    const s = loanSummary(owed, loanTxns.filter((t) => t.account_id === a.id).map((t) => ({ date: t.date, amount: Number(t.amount), name: t.name ?? '' })), now);
    if (s.perMonth && s.perMonth.interest > 0) return round2((s.perMonth.interest / owed) * 1200);
  }
  return null;
}

export async function addGoalEntry(goalId: string, amount: number, note: string | null, date = today()) {
  const { error } = await supabase.from('goal_entries').insert({ goal_id: goalId, amount, note, date });
  if (error) throw new Error(error.message);
}
