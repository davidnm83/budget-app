// Data for Bills and the Planner: recurring bills/income, one-off planned entries, the
// accounts the plan covers, and posted transactions to match against.
import {
  addDays, addMonths, balanceAt, balanceFrom, buildWeek, monthEnd, monthOf, cardCycle, cardStatement, statedBalance, minimumPayment, planHeld, planUnbilled, transfersOnStatement, expandPlan, round2, todayIn, weekStart as mondayOf,
  type PlanEntry, type PlannedItem, type PostedTxn, type Recurring, type Unlisted, type WeekView,
} from '@budget-app/core';
import { supabase } from './supabase';
import { offBalanceAt, signedBalance, type Account } from './types';

/** Today's date on this device (its own time zone). Read from the clock directly: it's called for every row and heading. */
/** The local calendar day of a timestamp. */
const localDay = (ts: string) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

async function fetchAll<T>(make: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export async function loadRecurring(): Promise<Recurring[]> {
  const { data, error } = await supabase.from('recurring').select('*').order('name');
  if (error) throw new Error(error.message);
  return resolveGoalBills(await resolveCardBills((data ?? []).map((r: any) => ({ ...r, amount: Number(r.amount) }))));
}

/**
 * A bill that follows a payoff goal (recurring.goal_id): what you'll pay a month on the goal, else what pays it off by its
 * date (with interest). Once the goal is done or closed, the bill goes back to its own amount.
 */
async function resolveGoalBills(list: Recurring[]): Promise<Recurring[]> {
  if (!list.some((r: any) => r.goal_id)) return list;
  const { goals } = await import('./goals').then((m) => m.loadGoals()).catch(() => ({ goals: [] as import('./goals').Goal[] }));
  return list.map((r: any) => {
    const g = r.goal_id ? goals.find((x) => x.id === r.goal_id) : null;
    const amount = g && g.kind === 'payoff' && !g.closed_on && !g.progress.done ? g.paying ?? g.progress.perMonth : null;
    return amount ? { ...r, amount: -amount, estimated: true } : r;
  });
}

/**
 * Credit card bills (BIL-3): the amount follows the card instead of a fixed number.
 *   statement — what's left on the last statement (or, once that's paid, what you owe now)
 *   minimum   — the card's own minimum rule (Credit cards → the card → Check against a statement), else 3%, at least $10
 *   custom    — the amount you entered
 */
async function resolveCardBills(list: (Recurring & { card_account_id?: string | null; card_rule?: string | null })[]): Promise<Recurring[]> {
  const cards = [...new Set(list.filter((r) => r.card_account_id && r.card_rule && r.card_rule !== 'custom').map((r) => r.card_account_id!))];
  if (!cards.length) return list;
  const now = today();
  const [{ data: accts }, { data: txns }] = await Promise.all([
    supabase.from('account_balances').select('id, kind, type, balance, statement_day, due_day').in('id', cards),
    supabase.from('transactions').select('id, account_id, date, amount, name, import_id, is_transfer').in('account_id', cards).gte('date', addDays(now, -120)).eq('pending', false),
  ]);
  const { loadMinimums, onStatementDays } = await import('./cardMinimums');
  const minimums = await loadMinimums().catch(() => new Map<string, import('./cardMinimums').CardMinimum>());
  const ruleOf = (id: string) => minimums.get(id)?.rule ?? undefined;
  // Payment plans on these cards: what isn't billed yet is left out of the amount to pay.
  const plans = await import('./paymentPlans').then((m) => m.loadPlans()).catch(() => []);
  const transfers = await import('./balanceTransfers').then((m) => m.loadTransfers()).catch(() => []);
  const due = new Map<string, number>();
  const mins = new Map<string, number>(); // the statement's minimum still to pay, interest and fees included where the card's rule adds them
  // A statement already paid: its due date and what it asked for (in full, and its minimum), for the bill that paid it.
  const paid = new Map<string, { due: string; full: number; minimum: number }[]>();
  for (const a of (accts ?? []) as any[]) {
    const owed = Math.max(0, Number(a.balance ?? 0)); // cards: amount owing is positive in balance
    const mine = plans.filter((p) => p.accountId === a.id);
    // With nothing left on the statement (or no statement dates), it's what's owed now, less the payment
    // plan instalments not billed yet: those come due on later statements, not this payment.
    // Promo balance transfers on the card are paid off on their own schedule, like plans.
    const bts = transfers.filter((x) => x.toAccountId === a.id && !x.closedOn);
    let amount = Math.max(0, owed - mine.reduce((s, p) => s + planHeld(p, now), 0) - transfersOnStatement(bts, owed, now, now).held);
    if (a.statement_day && a.due_day) {
      const c = cardCycle(now, a.statement_day, a.due_day, !!minimums.get(a.id)?.mondays);
      // With the dates statements go by (a bank may put the closing day's purchases on the next statement).
      const v = onStatementDays(a.statement_day, minimums.get(a.id), (txns ?? []).filter((x: any) => x.account_id === a.id).map((x: any) => ({ id: x.id, date: x.date, amount: Number(x.amount), name: x.name, importId: x.import_id, transfer: !!x.is_transfer })), mine);
      const statementAt = (cy: ReturnType<typeof cardCycle>) => cardStatement(owed, v.txns, cy.lastClose, cy.cycleDays, null, v.plans,
        transfersOnStatement(bts, owed, cy.lastClose, now), ruleOf(a.id), cy.prevClose, statedBalance(minimums.get(a.id)?.checks, cy.lastClose), a.kind === 'manual');
      const st = statementAt(c);
      // The two statements before: each month's payment keeps what its own statement asked for.
      const before: { due: string; full: number; minimum: number }[] = [];
      for (let cy = c, k = 0; k < 2; k++) {
        cy = cardCycle(cy.prevClose, a.statement_day, a.due_day, !!minimums.get(a.id)?.mondays);
        const old = statementAt(cy);
        if (old.statementOwed > 0) before.push({ due: cy.due, full: old.statementOwed, minimum: minimumPayment(old.statementOwed, ruleOf(a.id)) });
      }
      paid.set(a.id, before);
      // A statement that's all on a balance transfer still asks for its minimum.
      if (st.leftToPay > 0 || st.minimumLeft) amount = Math.max(st.leftToPay, st.minimumLeft ?? 0);
      if (st.leftToPay > 0 || st.minimumLeft) mins.set(a.id, st.minimumLeft ?? 0);
      else if (st.statementOwed > 0) before.push({ due: c.due, full: st.statementOwed, minimum: minimumPayment(st.statementOwed, ruleOf(a.id)) });
    }
    due.set(a.id, round2(amount));
  }
  return list.map((r) => {
    if (!r.card_account_id || !r.card_rule || r.card_rule === 'custom' || !due.has(r.card_account_id)) return r;
    const full = due.get(r.card_account_id)!;
    // The card's balance transfer plan: your monthly amount, else the steady plan's steps, until the last promo ends; then the statement.
    const plan = r.card_rule === 'transfers' ? transfers.find((x) => x.toAccountId === r.card_account_id && !x.closedOn && x.plan)?.plan : undefined;
    if (plan && (plan.chosen || plan.steps.length)) {
      // A stepped plan's earlier stretches go by date; the bill's own amount is the last stretch's (and stays so after it).
      const steps = plan.chosen ? [] : plan.steps.slice(0, -1).map((x) => ({ date: x.until, amount: -x.perMonth }));
      const last = plan.chosen ? plan.chosen.amount : plan.steps[plan.steps.length - 1].perMonth;
      // Statements already due keep what they asked for; from the next due date on, the plan.
      const until = [...(paid.get(r.card_account_id) ?? []).filter((p) => p.due < now).map((p) => ({ date: addDays(p.due, 3), amount: -p.full })), ...steps];
      return { ...r, amount: -last, estimated: true, amount_until: until.length ? until : null };
    }
    const amount = r.card_rule === 'minimum' ? mins.get(r.card_account_id) ?? minimumPayment(full, minimums.get(r.card_account_id)?.rule ?? undefined) : full;
    // Occurrences for earlier statements (and the last one, once paid) keep what each asked for; later ones follow the balance.
    const until = (paid.get(r.card_account_id) ?? []).map((p) => ({ date: addDays(p.due, 3), amount: -(r.card_rule === 'minimum' ? p.minimum : p.full) }));
    return { ...r, amount: -amount, estimated: true, amount_until: until.length ? until : null };
  });
}

export async function loadEntries(from: string, to: string): Promise<PlanEntry[]> {
  // One-offs dated in the range, plus changes to recurring dates that fall in it (moved or not).
  const { data, error } = await supabase.from('plan_entries').select('*')
    .or(`and(date.gte.${from},date.lte.${to}),and(occurrence_date.gte.${from},occurrence_date.lte.${to})`);
  if (error) throw new Error(error.message);
  return (data ?? []).map((e: any) => ({ ...e, amount: Number(e.amount) }));
}

export async function loadPosted(accountIds: string[], from: string, to: string): Promise<PostedTxn[]> {
  if (!accountIds.length) return [];
  const rows = await fetchAll<any>((a, b) => supabase.from('transaction_list').select('id, date, amount, account_id, name, display_name')
    .in('account_id', accountIds).gte('date', from).lte('date', to).eq('pending', false).order('id').range(a, b));
  return rows.map((r) => ({ id: r.id, date: r.date, amount: Number(r.amount), accountId: r.account_id, name: r.name, merchant: r.display_name }));
}

export async function loadAccounts(): Promise<Account[]> {
  const { data, error } = await supabase.from('account_balances').select('*').eq('is_hidden', false).order('name');
  if (error) throw new Error(error.message);
  return withOffBalance((data ?? []).map((a: any) => ({ ...a, current_balance: a.balance, balance_updated_at: a.balance_as_of, plan_buffer: Number(a.plan_buffer ?? 0) })));
}

/**
 * Cards: add what's still owed on payment plans the bank has moved off the balance, so every "owed"
 * (card lists, utilisation, net worth, charts) is the whole debt. Statements use the bank's balance.
 */
export async function withOffBalance(list: Account[]): Promise<Account[]> {
  if (!list.some((a) => a.type === 'credit')) return list;
  const plans = await import('./paymentPlans').then((m) => m.loadPlans()).catch(() => []);
  const now = today();
  return list.map((a) => {
    if (a.type !== 'credit') return a;
    const off = plans.filter((p) => p.accountId === a.id && p.creditDate);
    return off.length ? { ...a, off_plans: off, off_balance: off.reduce((s, p) => s + (p.creditDate! <= now ? planUnbilled(p, now) : 0), 0) } : a;
  });
}

/** Per account, what the bank has counted in its balance but not listed yet (the sync's balance_gap). */
export const unlistedOf = (accounts: Account[]): Record<string, number> =>
  Object.fromEntries(accounts.map((a) => [a.id, Number((a as any).balance_gap ?? 0)] as const).filter(([, g]) => Math.abs(g) >= 0.01));

type Snaps = Map<string, { date: string; balance: number }[]>;
/** An account's saved daily balances, signed like signedBalance (a card's off-balance plans taken off as they stood that day). */
const snapsOf = (a: Account, snaps: Snaps) => (snaps.get(a.id) ?? []).map((x) => a.type === 'credit' ? { date: x.date, balance: round2(x.balance - offBalanceAt(a, x.date)) } : x);

/**
 * The planned entries the bank has done without listing them yet, worked out once so every view agrees, and
 * a balance on a day that leaves out the ones from that day on (they hadn't happened yet).
 */
function unlistedNow(plan: (from: string, to: string) => PlannedItem[], posted: PostedTxn[], planAccounts: Account[], now: string, snaps: Snaps, before: string) {
  const unlisted = unlistedOf(planAccounts);
  const matched = Object.keys(unlisted).length ? buildWeek({
    weekStart: addDays(now, -10), days: 12, today: now, planned: plan(addDays(now, -10), addDays(now, 1)), actuals: posted, unlisted,
    accounts: planAccounts.map((a) => ({ id: a.id, name: a.name, startBalance: 0, buffer: 0 })),
  }).unlistedFound : [];
  // What no planned entry explains: it happened after the balance last matched the transactions (the sync's anchor),
  // so that day on (never before the 10 days the sync waits for it to be listed).
  const found: Unlisted[] = [...matched];
  for (const a of planAccounts) {
    const gap = unlisted[a.id] ?? 0;
    const rest = round2(gap - matched.filter((u) => u.accountId === a.id).reduce((x, u) => x + u.amount, 0));
    if (Math.abs(rest) < 0.01 || Math.sign(rest) !== Math.sign(gap) || Math.abs(rest) > Math.abs(gap)) continue;
    const at = (a as any).balance_anchor_at as string | null;
    const day = at ? localDay(at) : now;
    found.push({ key: `gap:${a.id}`, date: day > now ? now : day < addDays(now, -10) ? addDays(now, -10) : day, amount: rest, accountId: a.id, loose: true });
  }
  /**
   * What the bank held at the start of `d`: from the nearest balance the bank reported (a saved daily one before
   * `before`, else today's), less or plus the listed transactions and these entries in between.
   */
  const moves = (a: Account) => [...posted.filter((t) => t.accountId === a.id), ...found.filter((u) => u.accountId === a.id)].filter((t) => t.date <= now);
  const startOf = (a: Account, d: string) => balanceFrom(signedBalance(a), now, moves(a), snapsOf(a, snaps), d, before);
  /** The same, with this period's unlisted entries left in, as worked back from today's balance (what buildWeek starts from). */
  const balanceOn = (d: string, useSnaps = true) => Object.fromEntries(planAccounts.map((a) => [a.id, useSnaps
    ? round2(startOf(a, d) + found.filter((u) => u.accountId === a.id && u.date >= d && u.date <= now).reduce((x, u) => x + u.amount, 0))
    : balanceAt(signedBalance(a), posted.filter((t) => t.accountId === a.id && t.date <= now), d)]));
  return { unlisted, keys: matched.map((u) => u.key), found, startOf, balanceOn };
}

export interface PlannerData {
  view: WeekView; accounts: Account[]; recurring: Recurring[]; entries: PlanEntry[];
  ahead: { week: string; end: number; warning: WeekView['warnings'][number] | null }[];
  /** The week strip: 8 weeks back (how they really ended), this week and 7 ahead (projected). */
  strip: { week: string; end: number; warning: WeekView['warnings'][number] | null; past: boolean }[];
  /** The real end-of-day balance of the shown accounts, for each day of the week up to today. */
  actual: Record<string, number>;
}

/**
 * One week of the plan. Start balances: for this week and past weeks, today's balance minus
 * everything posted since the week began (PLN-2); for future weeks, the projected end of the
 * week before, carried forward week by week.
 */
export async function loadWeek(week: string, only: string | null): Promise<PlannerData> {
  const now = today();
  const thisWeek = mondayOf(now);
  const all = await loadAccounts();
  const planAccounts = all.filter((a) => a.plan_include);
  const ids = planAccounts.map((a) => a.id);
  // From 8 weeks back (the strip shows how past weeks really ended) to 8 weeks ahead, or the open week if further.
  const back = addDays(thisWeek, -56), aheadEnd = addDays(thisWeek, 49);
  const from = week < back ? week : back;
  const to = addDays(week > aheadEnd ? week : aheadEnd, 6);
  const [recurring, entries, posted, snaps] = await Promise.all([
    loadRecurring(), loadEntries(addDays(from, -31), addDays(to, 31)), loadPosted(ids, addDays(from, -4), addDays(to > now ? to : now, 4)),
    loadSnapshots(ids, addDays(from, -31)),
  ]);
  // Planned items for a week: bills, income and one-offs.
  const plannedFor = (w: string, from = w) => expandPlan(recurring, entries, from, addDays(w, 6));
  // A week either side, for payments made a few days off their week.
  const nearbyFor = (w: string, end = addDays(w, 6)) => expandPlan(recurring, entries, addDays(w, -7), addDays(end, 7));

  const shown = only ? planAccounts.filter((a) => a.id === only) : planAccounts;
  const shownIds = new Set(shown.map((a) => a.id));
  // Past weeks from the balances the bank reported back then; this week from today's.
  const { unlisted, keys: unlistedKeys, found: unlistedAll, startOf, balanceOn } = unlistedNow((a, b) => expandPlan(recurring, entries, a, b), posted, planAccounts, now, snaps, thisWeek);
  const accountsFor = (bal: Record<string, number>) => planAccounts.map((a) => ({ id: a.id, name: a.name, startBalance: bal[a.id], buffer: Number(a.plan_buffer ?? 0) }));

  // Roll forward from this week: each week starts at the projected end of the one before.
  // Along the way, the 4-week look-ahead (PLN-11): this week and the next 3.
  const starts = new Map<string, Record<string, number>>();
  const ahead: PlannerData['ahead'] = [];
  let roll = balanceOn(thisWeek);
  const strip: PlannerData['strip'] = [];
  const total = (bal: Record<string, number>) => Math.round(shown.reduce((s2, a) => s2 + bal[a.id], 0) * 100) / 100;
  for (let w = back; w < thisWeek; w = addDays(w, 7)) strip.push({ week: w, end: round2(shown.reduce((x, a) => x + startOf(a, addDays(w, 7)), 0)), warning: null, past: true });
  const last = week > aheadEnd ? week : aheadEnd;
  for (let w = thisWeek; w <= last; w = addDays(w, 7)) {
    starts.set(w, roll);
    const v = buildWeek({ weekStart: w, today: now, planned: plannedFor(w, w === thisWeek ? addDays(now, -10) : w), actuals: posted, nearby: nearbyFor(w), accounts: accountsFor(roll), unlisted, unlistedKeys, unlistedAll });
    if (w <= aheadEnd) strip.push({ week: w, end: total(v.endBalanceByAccount), warning: v.warnings.find((x) => shownIds.has(x.accountId)) ?? null, past: false });
    if (ahead.length < 4) {
      ahead.push({ week: w, end: Math.round(shown.reduce((s2, a) => s2 + v.endBalanceByAccount[a.id], 0) * 100) / 100, warning: v.warnings.find((x) => shownIds.has(x.accountId)) ?? null });
    }
    roll = v.endBalanceByAccount;
  }
  // Past weeks start from the real balance back then.
  const start = week < thisWeek ? balanceOn(week) : starts.get(week)!;
  const view = buildWeek({
    weekStart: week, today: now, planned: plannedFor(week, week === thisWeek ? addDays(now, -10) : week), actuals: posted, nearby: nearbyFor(week), unlisted, unlistedKeys, unlistedAll,
    accounts: shown.map((a) => ({ id: a.id, name: a.name, startBalance: start[a.id], buffer: Number(a.plan_buffer ?? 0) })),
  });
  // What the accounts really held at the end of each day so far, to set against the plan's running balance.
  const actual: Record<string, number> = {};
  for (let i = 0; i < 7; i++) {
    const d = addDays(week, i);
    if (d > now) break;
    actual[d] = round2(shown.reduce((s, a) => s + startOf(a, addDays(d, 1)), 0));
  }
  return { view, accounts: all, recurring, entries, ahead, actual, strip };
}

export interface MonthData {
  month: string; view: WeekView; accounts: Account[];
  /** The real end-of-day balance of the shown accounts, for each day of the month up to today. */
  actual: Record<string, number>;
  /** Each month's planned bills and income added up, 6 months back to 12 ahead (the month strip). */
  strip: { month: string; net: number }[];
}
const monthCache = new Map<string, MonthData>();
/** The last month loaded for these settings, to show at once while it loads again. */
export const cachedMonth = (month: string, only: string | null) => monthCache.get(`${month}|${only ?? ''}`) ?? null;

/**
 * One month of the plan, day by day, the same way as a week: bills, income and one-offs matched to what
 * posted, with the running balance. A past or the current month starts from the real balance on its first
 * day; a later one from the projected balance carried forward from the start of this month.
 */
export async function loadMonth(month: string, only: string | null): Promise<MonthData> {
  const now = today();
  const cur = monthOf(now);
  const all = await loadAccounts();
  const planAccounts = all.filter((a) => a.plan_include);
  const ids = planAccounts.map((a) => a.id);
  const first = month < cur ? month : cur, end = monthEnd(month);
  const stripFrom = addMonths(cur, -6), stripTo = monthEnd(addMonths(cur, 12));
  const [recurring, entries, posted, snaps] = await Promise.all([
    loadRecurring(), loadEntries(addDays(first < stripFrom ? first : stripFrom, -31), addDays(end > stripTo ? end : stripTo, 31)),
    ids.length ? loadPosted(ids, addDays(first < addDays(now, -10) ? first : addDays(now, -10), -4), addDays(end > now ? end : now, 4)) : Promise.resolve([] as PostedTxn[]),
    loadSnapshots(ids, addDays(first, -31)),
  ]);
  const shown = only ? planAccounts.filter((a) => a.id === only) : planAccounts;
  const { unlisted, keys: unlistedKeys, found: unlistedAll, startOf, balanceOn } = unlistedNow((a, b) => expandPlan(recurring, entries, a, b), posted, planAccounts, now, snaps, mondayOf(now));
  // This month's plan reaches back 10 days for entries the bank may have done without listing them yet.
  const back10 = addDays(now, -10);
  const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  // A past month from the balance the bank reported back then; this month from today's, so it ends at the bank's balance.
  let start = balanceOn(month < cur ? month : cur, month < cur);
  if (month > cur) {
    // Carry the plan forward from the start of this month to the day before this one.
    const run = buildWeek({ weekStart: cur, days: days(cur, addDays(month, -1)), today: now, planned: expandPlan(recurring, entries, back10 < cur ? back10 : cur, addDays(month, -1)), actuals: posted, nearby: expandPlan(recurring, entries, addDays(cur, -7), addDays(month, 6)), unlisted, unlistedKeys, unlistedAll,
      accounts: planAccounts.map((a) => ({ id: a.id, name: a.name, startBalance: start[a.id], buffer: Number(a.plan_buffer ?? 0) })) });
    start = run.endBalanceByAccount;
  }
  const view = buildWeek({ weekStart: month, days: days(month, end), today: now, planned: expandPlan(recurring, entries, month === cur && back10 < month ? back10 : month, end), actuals: posted, nearby: expandPlan(recurring, entries, addDays(month, -7), addDays(end, 7)), unlisted, unlistedKeys, unlistedAll,
    accounts: shown.map((a) => ({ id: a.id, name: a.name, startBalance: start[a.id], buffer: Number(a.plan_buffer ?? 0) })) });
  const actual: Record<string, number> = {};
  for (let d = month; d <= end && d <= now; d = addDays(d, 1)) {
    actual[d] = round2(shown.reduce((s, a) => s + startOf(a, addDays(d, 1)), 0));
  }
  const strip: MonthData['strip'] = [];
  for (let m = stripFrom; m <= addMonths(cur, 12); m = addMonths(m, 1)) {
    strip.push({ month: m, net: round2(expandPlan(recurring, entries, m, monthEnd(m)).filter((p) => !p.transfer).reduce((x, p) => x + p.amount, 0)) });
  }
  const out = { month, view, accounts: all, actual, strip };
  monthCache.set(`${month}|${only ?? ''}`, out);
  return out;
}

/** Saved daily balances (IDEA-2) for these accounts from a date, by account, oldest first. None before the migration. */
export async function loadSnapshots(accountIds: string[], from: string): Promise<Map<string, { date: string; balance: number }[]>> {
  const out = new Map<string, { date: string; balance: number }[]>();
  if (!accountIds.length) return out;
  const { data, error } = await supabase.from('balance_snapshots').select('account_id, date, balance').in('account_id', accountIds).gte('date', from).order('date').limit(5000);
  if (error) return out;
  for (const r of (data ?? []) as any[]) (out.get(r.account_id) ?? out.set(r.account_id, []).get(r.account_id)!).push({ date: r.date, balance: Number(r.balance) });
  return out;
}
