// Balance transfers between cards: loading and saving them, and linking their transactions (the
// credit on the old card, the charge and fee on the new one) once the banks list them. The two sides
// become a transfer pair under "Balance transfer", so they count as neither spending nor income;
// the fee stays a charge.
import { addDays, cardCycle, daysBetween, dueDatesUntil, planSchedule, transferPaceAt, transferPlan, type TransferPace, type TransferPlan, findTransferTxns, leftOn, minimumPayment, planHeld, plansOnStatement, regularFromInterest, round2, statementCharges, statementInterest, transferLedger, type BalanceTransfer } from '@budget-app/core';
import { isOffline } from './offline';
import { supabase } from './supabase';

export interface CardTransfer extends BalanceTransfer {
  closedOn: string | null;
  /** What was left of it on a statement, as the bank shows it (the end of `leftOn`): payments are shared out from there. */
  leftAmount?: number | null; leftOn?: string | null;
  /** The card's regular balance now as the app works it out, and the statement interest it was last set from (the same on each of a card's transfers). */
  regular?: { now: number; close: string | null; interest: number; /** The regular balance on average through that statement's cycle. */ atClose: number | null };
  /** The one monthly payment that clears the card's transfers in time (the same on each of a card's transfers), and the due day it goes by. */
  plan?: TransferPlan & { dueDay: number; /** At the amount you chose for the card (accounts.transfer_pay), if any. */ chosen: TransferPace | null };
}
export type TransferInput = Omit<CardTransfer, 'id'>;
const CATEGORY = 'Balance transfer';

const fromRow = (r: any): CardTransfer => ({
  id: r.id, fromAccountId: r.from_account_id, toAccountId: r.to_account_id, amount: Number(r.amount), fee: Number(r.fee ?? 0), date: r.date,
  promoApr: r.promo_apr == null ? null : Number(r.promo_apr), promoEnd: r.promo_end, outTxnId: r.out_transaction_id, inTxnId: r.in_transaction_id,
  feeTxnId: r.fee_transaction_id, closedOn: r.closed_on, leftAmount: r.left_amount == null ? null : Number(r.left_amount), leftOn: r.left_on ?? null,
});
const toRow = (t: Partial<TransferInput>) => ({
  ...(t.fromAccountId !== undefined ? { from_account_id: t.fromAccountId } : {}), ...(t.toAccountId !== undefined ? { to_account_id: t.toAccountId } : {}),
  ...(t.amount !== undefined ? { amount: t.amount } : {}), ...(t.fee !== undefined ? { fee: t.fee } : {}), ...(t.date !== undefined ? { date: t.date } : {}),
  ...(t.promoApr !== undefined ? { promo_apr: t.promoApr } : {}), ...(t.promoEnd !== undefined ? { promo_end: t.promoEnd } : {}),
  ...(t.outTxnId !== undefined ? { out_transaction_id: t.outTxnId } : {}), ...(t.inTxnId !== undefined ? { in_transaction_id: t.inTxnId } : {}),
  ...(t.feeTxnId !== undefined ? { fee_transaction_id: t.feeTxnId } : {}), ...(t.closedOn !== undefined ? { closed_on: t.closedOn } : {}),
  ...(t.leftAmount !== undefined ? { left_amount: t.leftAmount } : {}), ...(t.leftOn !== undefined ? { left_on: t.leftOn } : {}),
});
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

/** All transfers, each with what's left of it as the card's payments were shared out; none (quietly) before the migration has run. */
export async function loadTransfers(): Promise<CardTransfer[]> {
  const { data, error } = await supabase.from('balance_transfers').select('*').order('date', { ascending: false });
  if (error) return [];
  const list = (data ?? []).map(fromRow);
  await withHistory(list).catch(() => undefined);
  return list;
}

/**
 * Works out how each card's payments paid down its transfers (transferLedger): the statement minimum's
 * interest, fees and instalments first, the rest of the minimum to the lowest rate, anything above it to the
 * highest rate (the card's regular balance, then the transfers). Sets `history` on each open transfer.
 */
async function withHistory(list: CardTransfer[]): Promise<void> {
  const now = new Date().toISOString().slice(0, 10);
  const open = list.filter((t) => !t.closedOn && t.date <= now);
  const cards = [...new Set(open.map((t) => t.toAccountId))];
  if (!cards.length) return;
  const from = addDays(open.reduce((m, t) => (t.date < m ? t.date : m), now), -40);
  const [{ data: accts }, { data: rows }] = await Promise.all([
    supabase.from('account_balances').select('*').in('id', cards),
    supabase.from('transactions').select('id, account_id, date, amount, name, import_id, is_transfer').in('account_id', cards).gte('date', from).eq('pending', false).limit(5000),
  ]);
  const { loadMinimums, onStatementDays } = await import('./cardMinimums');
  const minimums = await loadMinimums().catch(() => new Map<string, import('./cardMinimums').CardMinimum>());
  const plans = await import('./paymentPlans').then((m) => m.loadPlans()).catch(() => []);
  for (const a of (accts ?? []) as any[]) {
    const mine = open.filter((t) => t.toAccountId === a.id);
    const m = minimums.get(a.id);
    const v = onStatementDays(a.statement_day, m, ((rows ?? []) as any[]).filter((r) => r.account_id === a.id)
      .map((r) => ({ id: r.id as string, date: r.date as string, amount: Number(r.amount), name: r.name as string | null, importId: r.import_id as string | null, transfer: !!r.is_transfer })),
      plans.filter((p) => p.accountId === a.id));
    const heldOn = (d: string) => v.plans.reduce((s, p) => s + planHeld(p, d), 0);
    const closes: string[] = [];
    if (a.statement_day && a.due_day) {
      for (let c = cardCycle(now, a.statement_day, a.due_day, !!m?.mondays); c.lastClose >= from; c = cardCycle(c.prevClose, a.statement_day, a.due_day, !!m?.mondays)) closes.unshift(c.lastClose);
    }
    const prevOf = (close: string) => cardCycle(close, a.statement_day, a.due_day, !!m?.mondays).prevClose;
    const rule = m?.rule ?? undefined;
    // Each statement's purchase interest tells the regular balance at its close (with the card's rate).
    const own = new Set(mine.flatMap((t) => [t.inTxnId, t.outTxnId, t.feeTxnId]).filter(Boolean) as string[]);
    let last: { close: string; interest: number; atClose: number } | null = null;
    const regularAt = (close: string) => {
      const prev = prevOf(close);
      const interest = statementInterest(v.txns, prev, close, own);
      const r = regularFromInterest(interest, a.apr == null ? null : Number(a.apr), daysBetween(prev, close));
      if (r != null) last = { close, interest, atClose: r };
      return r;
    };
    const ledger = transferLedger({
      transfers: mine, txns: v.txns, owedNow: Math.max(0, Number(a.balance ?? 0)), heldOn, closes, today: now,
      moves: new Set(v.plans.flatMap((p) => [p.purchaseTxnId, p.creditTxnId]).filter(Boolean) as string[]),
      regularAt: a.statement_day && a.due_day ? regularAt : undefined,
      partsAt: (close, owed) => {
        const prev = prevOf(close);
        const charges = statementCharges(v.txns, prev, close);
        const billed = plansOnStatement(v.plans, prev, close, v.txns);
        const minimum = minimumPayment(round2(owed - heldOn(close)), rule, charges + billed.fees, billed.instalments);
        // What the minimum pays first: interest and fees (and instalments) where the card's rule adds them on.
        const rest = Math.min(minimum, (rule?.plusCharges ? charges + billed.fees : 0) + (rule?.plusPlans ? billed.instalments : 0));
        return { core: round2(minimum - rest), rest: round2(rest) };
      },
    });
    const owedNow = Math.max(0, Number(a.balance ?? 0));
    const onTransfers = mine.reduce((s, t) => s + (leftOn(ledger.get(t.id), now) ?? 0), 0);
    const seen = last as { close: string; interest: number; atClose: number } | null;
    const regular = { now: round2(Math.max(0, owedNow - heldOn(now) - onTransfers)), close: seen?.close ?? null, interest: seen?.interest ?? 0, atClose: seen?.atClose ?? null };
    // One payment a month, on each due date until the last promo ends, that clears them all in time.
    let plan: CardTransfer['plan'];
    const lastEnd = mine.reduce((x, t) => (t.promoEnd && t.promoEnd > x ? t.promoEnd : x), '');
    if (a.statement_day && a.due_day && lastEnd) {
      const dueDates = dueDatesUntil(now, a.statement_day, a.due_day, lastEnd, !!m?.mondays);
      const active = v.plans.filter((p: any) => !p.closedOn);
      // A payment covers the instalments billed on the statement before it (about a month's worth).
      const extraAt = (due: string) => active.reduce((s2, p) => s2 + planSchedule(p).filter((x) => x.date > addDays(due, -31) && x.date <= due && x.date > now)
        .reduce((s3, x) => s3 + x.principal + (p.postCharges === false ? 0 : x.interest + x.monthlyFee), 0), 0);
      const core = !rule || rule.base === 'percent' ? Math.max(rule?.floor ?? 10, (owedNow * (rule?.amount ?? 3)) / 100) : rule.amount;
      const input = {
        transfers: mine.map((t) => ({ id: t.id, left: leftOn(ledger.get(t.id), now) ?? t.amount + t.fee, apr: t.promoApr, promoEnd: t.promoEnd })),
        regular: regular.now, regularApr: a.apr == null ? null : Number(a.apr), dueDates, extraAt, core,
      };
      const chosen = a.transfer_pay != null ? transferPaceAt(input, Number(a.transfer_pay), a.apr == null ? null : Number(a.apr)) : null;
      plan = { ...transferPlan(input), dueDay: a.due_day, chosen };
    }
    for (const t of mine) { t.history = ledger.get(t.id); t.regular = regular; t.plan = plan; }
  }
}

export async function saveTransfer(id: string | null, t: Partial<TransferInput>): Promise<string> {
  const res = id
    ? await supabase.from('balance_transfers').update(toRow(t)).eq('id', id).select('id').single()
    : await supabase.from('balance_transfers').insert(toRow(t)).select('id').single();
  fail(res.error);
  return res.data!.id;
}

export async function deleteTransfer(t: CardTransfer): Promise<void> {
  // Its two sides stop being a pair; they keep the category until you change it.
  for (const id of [t.outTxnId, t.inTxnId].filter(Boolean) as string[]) await supabase.from('transactions').update({ transfer_pair_id: null }).eq('id', id);
  fail((await supabase.from('balance_transfers').delete().eq('id', t.id)).error);
}

/** The transfer category its two sides go under. Made the first time it's needed. */
async function transferCategory(): Promise<string> {
  const { data } = await supabase.from('categories').select('id').eq('name', CATEGORY).maybeSingle();
  if (data) return data.id;
  const ins = await supabase.from('categories').insert({ name: CATEGORY, group_name: 'Transfers', kind: 'transfer', sort: 103 }).select('id').single();
  fail(ins.error);
  return ins.data!.id;
}

/** Files the two sides as a transfer pair under "Balance transfer". */
export async function fileTransferPair(outId: string | null | undefined, inId: string | null | undefined): Promise<void> {
  const cat = await transferCategory();
  for (const [a, b] of [[outId, inId], [inId, outId]] as const) {
    if (!a) continue;
    fail((await supabase.from('transactions').update({ category_id: cat, category_source: 'manual', is_transfer: true, transfer_pair_id: b ?? null }).eq('id', a)).error);
  }
}

/** Links the transactions of transfers that don't have them yet, as the banks list them. Safe to call often. */
export async function linkTransfers(list: CardTransfer[]): Promise<boolean> {
  if (isOffline()) return false;
  const open = list.filter((t) => !t.closedOn && (!t.outTxnId || !t.inTxnId || (t.fee > 0 && !t.feeTxnId)));
  if (!open.length) return false;
  const taken = new Set(list.flatMap((t) => [t.outTxnId, t.inTxnId, t.feeTxnId]).filter(Boolean) as string[]);
  const from = open.reduce((m, t) => (t.date < m ? t.date : m), '9999-12-31');
  const { data } = await supabase.from('transactions').select('id, account_id, date, amount')
    .in('account_id', [...new Set(open.flatMap((t) => [t.fromAccountId, t.toAccountId]))]).gte('date', addDays(from, -6)).eq('pending', false).limit(3000);
  const rows = ((data ?? []) as any[]).map((r) => ({ ...r, amount: Number(r.amount) }));
  let changed = false;
  for (const t of open) {
    const f = findTransferTxns(t, rows, taken);
    const next = { outTxnId: t.outTxnId ?? f.out?.id ?? null, inTxnId: t.inTxnId ?? f.into?.id ?? null, feeTxnId: t.feeTxnId ?? f.fee?.id ?? null };
    if (next.outTxnId === (t.outTxnId ?? null) && next.inTxnId === (t.inTxnId ?? null) && next.feeTxnId === (t.feeTxnId ?? null)) continue;
    await saveTransfer(t.id, next);
    if (next.outTxnId !== t.outTxnId || next.inTxnId !== t.inTxnId) await fileTransferPair(next.outTxnId, next.inTxnId);
    for (const id of Object.values(next)) if (id) taken.add(id);
    Object.assign(t, next);
    changed = true;
  }
  return changed;
}

/** Sets (or with null, clears) what you plan to pay each month toward a card's balance transfers. */
export async function setTransferPay(accountId: string, amount: number | null): Promise<void> {
  const { error } = await supabase.from('accounts').update({ transfer_pay: amount }).eq('id', accountId);
  if (error) throw new Error(/transfer_pay/.test(error.message) ? 'This needs the newest database update (supabase db push --remote).' : error.message);
}
