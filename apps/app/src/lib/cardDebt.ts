// Budgeting a card's debt. A card payment is a transfer, so it never counts as spending: what it pays for was
// counted when it was charged (purchases, interest, fees, payment plan instalments). Paying down older debt
// (balance transfers, a balance carried from before) was never counted anywhere. With a debt category set on
// the card (accounts.debt_category_id), each payment's part beyond its statement's spending (debtPaydown) is
// written, like a payment plan instalment, as a $0.00 transaction on the card with two splits: that part as
// spending under the debt category, and the same back under the payment's transfer category. The payment and
// its other side stay as they are. Rows carry import_id "debt:<payment id>" and come in unreviewed.
import * as core from '@budget-app/core';
import { addDays, cardCycle, debtPaydownDetail, formatMoney, isCardPayment, shortDate, statementDate } from '@budget-app/core';
import { isOffline } from './offline';
import { today } from './plan';
import { supabase } from './supabase';

const fail = (e: { message: string } | null | undefined) => { if (e) throw new Error(e.message); };
const PAYMENT_CATEGORY = 'Credit card payment';
/** Credits that move money around on the card rather than pay it. */
const NOT_PAYMENTS = new Set(['payment plan', 'balance transfer', 'money owed']);
const GENERATED = /^(plan|paylater|writeoff|debt):/;

/** The transfer category the balancing half goes under: the payment's own when it is a transfer one, else "Credit card payment". */
async function paymentCategory(cats: { id: string; name: string; kind: string }[]): Promise<string> {
  const have = cats.find((c) => c.name.toLowerCase() === PAYMENT_CATEGORY.toLowerCase() && c.kind === 'transfer');
  if (have) return have.id;
  const made = await supabase.from('categories').insert({ name: PAYMENT_CATEGORY, group_name: 'Transfers', kind: 'transfer', sort: 101 }).select('id').single();
  fail(made.error);
  return made.data!.id;
}

/** The expense category "Credit card debt", made if there isn't one. */
export async function debtCategory(): Promise<string> {
  const { data, error } = await supabase.from('categories').select('id').eq('name', 'Credit card debt').maybeSingle();
  fail(error);
  if (data) return data.id;
  const made = await supabase.from('categories').insert({ name: 'Credit card debt', group_name: 'Debt', kind: 'expense' }).select('id').single();
  fail(made.error);
  return made.data!.id;
}

/** Turns it on (or changes it) for a card, or off with null; then writes what's due. Returns how many payments were split. */
export async function setCardDebt(accountId: string, categoryId: string | null, from: string | null): Promise<number> {
  fail((await supabase.from('accounts').update({ debt_category_id: categoryId, debt_from: categoryId ? from : null }).eq('id', accountId)).error);
  return syncDebt();
}

/**
 * Writes (or corrects) the debt part of each card payment on cards with a debt category, and removes what no
 * longer applies. Safe to call often. Returns how many rows were added or rewritten.
 */
export async function syncDebt(): Promise<number> {
  if (isOffline()) return 0;
  const accts = await supabase.from('accounts').select('id, name, statement_day, due_day, debt_category_id, debt_from, close_weekend_monday').eq('type', 'credit');
  if (accts.error) return 0; // before the migration
  const { data: existing, error } = await supabase.from('transactions').select('id, account_id, import_id, notes, transaction_splits(category_id, amount)').like('import_id', 'debt:%');
  fail(error);
  const rows = (existing ?? []) as any[];
  const on = ((accts.data ?? []) as any[]).filter((a) => a.debt_category_id && a.statement_day && a.due_day);
  // Cards switched off: their rows go.
  const gone = rows.filter((r) => !on.some((a) => a.id === r.account_id)).map((r) => r.id);
  if (gone.length) fail((await supabase.from('transactions').delete().in('id', gone)).error);
  if (!on.length) return 0;
  const { data: catRows } = await supabase.from('categories').select('id, name, kind');
  const cats = (catRows ?? []) as { id: string; name: string; kind: string }[];
  const kindOf = new Map(cats.map((c) => [c.id, c.kind]));
  const moving = new Set(cats.filter((c) => NOT_PAYMENTS.has(c.name.toLowerCase())).map((c) => c.id));
  const [{ data: bts }, { data: plans }] = await Promise.all([
    supabase.from('balance_transfers').select('out_transaction_id, in_transaction_id'),
    supabase.from('payment_plans').select('credit_transaction_id'),
  ]);
  // A balance transfer's charge on the card is debt moved over, never spending, whatever its category.
  const moved = new Set((bts ?? []).map((r: any) => r.in_transaction_id).filter(Boolean));
  const skip = new Set([...(bts ?? []).map((r: any) => r.out_transaction_id), ...(plans ?? []).map((r: any) => r.credit_transaction_id)].filter(Boolean));
  const { loadMinimums } = await import('./cardMinimums');
  const minimums = await loadMinimums().catch(() => new Map());
  const money = typeof (core as any).currency === 'function' ? { currency: (core as any).currency() as string } : {};
  const now = today();
  let changed = 0, balancing: string | null = null;
  for (const a of on) {
    const from: string = a.debt_from ?? now.slice(0, 8) + '01';
    const m = minimums.get(a.id);
    const mondays = !!(m?.mondays ?? a.close_weekend_monday);
    const since = addDays(from, -70);
    const closes: string[] = [];
    for (let c = cardCycle(now, a.statement_day, a.due_day, mondays); c.lastClose >= since; c = cardCycle(c.prevClose, a.statement_day, a.due_day, mondays)) closes.unshift(c.lastClose);
    const [tx, lines] = await Promise.all([
      supabase.from('transactions').select('id, date, amount, name, merchant, is_transfer, import_id, category_id, pending').eq('account_id', a.id).gte('date', since).limit(5000),
      supabase.from('transaction_lines').select('transaction_id, date, amount, kind, merchant').eq('account_id', a.id).gte('date', since).limit(10000),
    ]);
    fail(tx.error); fail(lines.error);
    const txns = (tx.data ?? []) as any[];
    const byId = new Map(txns.map((r) => [r.id, r]));
    // Statement days: some banks put the closing day's charges on the next statement (generated rows keep their day).
    const onStatement = (r: any) => (m?.closeDayNext && !r.import_id?.startsWith('plan:') ? statementDate(r.date, a.statement_day, mondays, true) : r.date);
    const spending = ((lines.data ?? []) as any[]).filter((l) => {
      const r = byId.get(l.transaction_id);
      return l.kind === 'expense' && r && !r.pending && !r.import_id?.startsWith('debt:') && !moved.has(r.id);
    }).map((l) => ({ date: onStatement(byId.get(l.transaction_id)) as string, amount: Number(l.amount), name: (l.merchant as string | null) || 'Unnamed' }));
    const payments = txns.filter((r) => !r.pending && Number(r.amount) > 0 && !skip.has(r.id) && !GENERATED.test(r.import_id ?? '')
      && !(r.category_id && (moving.has(r.category_id) || kindOf.get(r.category_id) !== 'transfer'))
      && isCardPayment({ amount: Number(r.amount), name: r.name, transfer: r.is_transfer }));
    const detail = debtPaydownDetail({ payments: payments.map((p) => ({ id: p.id, date: p.date, amount: Number(p.amount) })), spending, closes, from });
    const debt = new Map([...detail].map(([id, x]) => [id, x.debt]));
    // The note: which statement the payment paid, and the spending on it that came first (largest first), to check it by.
    const noteFor = (p: any) => {
      const x = detail.get(p.id)!;
      const on = spending.filter((l) => (!x.prevClose || l.date > x.prevClose) && l.date <= x.close);
      const by = new Map<string, number>();
      for (const l of on) by.set(l.name, (by.get(l.name) ?? 0) - l.amount);
      const items = [...by].filter(([, v]) => Math.abs(v) >= 0.005).sort((a, b) => b[1] - a[1]);
      const total = items.reduce((t, [, v]) => t + v, 0);
      const list = items.slice(0, 8).map(([n, v]) => `${n} ${formatMoney(v)}`).join('; ') + (items.length > 8 ? `; and ${items.length - 8} more` : '');
      const earlier = x.covered - Math.max(0, total) > 0.004 ? ` It also covered ${formatMoney(x.covered - Math.max(0, total))} left unpaid from earlier statements.` : '';
      return `The ${formatMoney(Number(p.amount))} payment on ${shortDate(p.date)} paid the ${shortDate(x.close)} statement. Its spending came first: ${formatMoney(Math.max(0, total))}${list ? ` (${list})` : ''}.${earlier} The other ${formatMoney(x.debt)} paid down older debt.`;
    };
    const mine = rows.filter((r) => r.account_id === a.id);
    // Rows for payments that are gone, now before the start, or now pay nothing down.
    const stale = mine.filter((r) => !((debt.get(r.import_id.slice(5)) ?? 0) > 0.004)).map((r) => r.id);
    if (stale.length) fail((await supabase.from('transactions').delete().in('id', stale)).error);
    for (const p of payments) {
      const d = debt.get(p.id) ?? 0;
      if (!(d > 0.004)) continue;
      const key = `debt:${p.id}`, have = mine.find((r) => r.import_id === key);
      const payCat = p.category_id && kindOf.get(p.category_id) === 'transfer' ? p.category_id : (balancing ??= await paymentCategory(cats));
      if (have) {
        const parts = (have.transaction_splits ?? []) as any[];
        const same = parts.length === 2 && parts.some((s) => s.category_id === a.debt_category_id && Math.abs(Number(s.amount) + d) < 0.005)
          && parts.some((s) => s.category_id === payCat && Math.abs(Number(s.amount) - d) < 0.005);
        if (same) { if (have.notes !== noteFor(p)) fail((await supabase.from('transactions').update({ notes: noteFor(p) }).eq('id', have.id)).error); continue; }
        fail((await supabase.from('transactions').delete().eq('id', have.id)).error);
      }
      const t = await supabase.from('transactions').insert({
        account_id: a.id, date: p.date, ...money, amount: 0, merchant: a.name, source: 'manual', category_source: 'manual', reviewed: false, import_id: key,
        name: `${a.name} payment · ${formatMoney(d)} paid down debt`,
        notes: noteFor(p),
      }).select('id').single();
      if (t.error) { if (t.error.code === '23505') continue; throw new Error(t.error.message); }
      const parts = await supabase.from('transaction_splits').insert([
        { transaction_id: t.data.id, category_id: a.debt_category_id, amount: -d, notes: 'Paying down the card’s debt' },
        { transaction_id: t.data.id, category_id: payCat, amount: d, notes: 'Balances it: the payment itself stays a transfer' },
      ]);
      if (parts.error) { await supabase.from('transactions').delete().eq('id', t.data.id); throw new Error(parts.error.message); }
      changed++;
    }
  }
  return changed;
}
