// Money owed (IDEA-9). The part someone owes you is filed under the "Money owed" transfer category, so the
// budget and spending leave it out, with the person on that line: the transaction itself when all of it is
// owed, or one of its splits. What they owe is the line turned around: money you paid for them or lent them
// (money out) is owed to you; money they paid back (money in) counts against it.
import { round2 } from '@budget-app/core';
import { supabase } from './supabase';

export const OWED_CATEGORY = 'Money owed';

export interface Owed { person: string; balance: number; count: number; first: string; last: string; ids: string[]; /** Written off (not expected back; counted as your spending). */ writtenOff: number }

/** A write-off is a $0.00 transaction (import_id "writeoff:…") with two parts: the amount as spending in a category you pick, and the same amount back under Money owed with the person. */
export const isWriteOff = (importId: string | null | undefined) => !!importId?.startsWith('writeoff:');

/** The "Money owed" category, made the first time it's needed. */
export async function owedCategory(): Promise<string> {
  const { data, error } = await supabase.from('categories').select('id').eq('name', OWED_CATEGORY).maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data.id;
  const made = await supabase.from('categories').insert({ name: OWED_CATEGORY, group_name: 'Transfers', kind: 'transfer', sort: 103 }).select('id').single();
  if (made.error) throw new Error(made.error.message);
  return made.data!.id;
}

/** Everyone with money owed, biggest first; settled people (balance 0) last. None before the migration. */
export async function loadOwed(): Promise<Owed[]> {
  const { data: cat } = await supabase.from('categories').select('id').eq('name', OWED_CATEGORY).maybeSingle();
  if (!cat) return [];
  const rows: { id: string; date: string; person: string; amount: number; off?: boolean }[] = [];
  for (let p = 0; p < 10; p++) {
    const { data, error } = await supabase.from('transactions').select('id, date, iou_person, amount').eq('category_id', cat.id).not('iou_person', 'is', null).order('date').range(p * 1000, p * 1000 + 999);
    if (error) return [];
    rows.push(...((data ?? []) as any[]).map((r) => ({ id: r.id, date: r.date, person: r.iou_person, amount: Number(r.amount) })));
    if (!data || data.length < 1000) break;
  }
  for (let p = 0; p < 10; p++) {
    const { data, error } = await supabase.from('transaction_splits').select('transaction_id, iou_person, amount, transactions(date, import_id)').eq('category_id', cat.id).not('iou_person', 'is', null).order('id').range(p * 1000, p * 1000 + 999);
    if (error) return [];
    rows.push(...((data ?? []) as any[]).map((r) => ({ id: r.transaction_id, date: r.transactions?.date ?? '', person: r.iou_person, amount: Number(r.amount), off: isWriteOff(r.transactions?.import_id) })));
    if (!data || data.length < 1000) break;
  }
  const by = new Map<string, Owed>();
  for (const r of rows) {
    const o = by.get(r.person) ?? { person: r.person, balance: 0, count: 0, first: r.date, last: r.date, ids: [], writtenOff: 0 };
    o.balance = round2(o.balance - r.amount);
    if (r.off) o.writtenOff = round2(o.writtenOff + r.amount); o.count++; o.last = r.date > o.last ? r.date : o.last; o.first = r.date && r.date < o.first ? r.date : o.first; o.ids.push(r.id);
    by.set(r.person, o);
  }
  return [...by.values()].sort((a, b) => (Math.abs(b.balance) >= 0.01 ? 1 : 0) - (Math.abs(a.balance) >= 0.01 ? 1 : 0) || Math.abs(b.balance) - Math.abs(a.balance));
}

/** A person with money owed: their e-Transfer names (to suggest their transactions) and suggestions turned down. */
export interface IouPerson { id: string; name: string; matches: string[]; ignored: string[] }
const personOf = (r: any): IouPerson => ({ id: r.id, name: r.name, matches: r.matches ?? [], ignored: r.ignored ?? [] });

/** Everyone saved as a person; none (quietly) before the migration has run. */
export async function loadPeople(): Promise<IouPerson[]> {
  const { data, error } = await supabase.from('iou_people').select('id, name, matches, ignored').order('name');
  if (error) return [];
  return ((data ?? []) as any[]).map(personOf);
}

/** The person's record, made the first time it's needed. */
export async function personRecord(name: string): Promise<IouPerson> {
  const { data, error } = await supabase.from('iou_people').select('id, name, matches, ignored').eq('name', name).maybeSingle();
  if (error) throw new Error(/iou_people/.test(error.message) ? 'This needs the newest database update (supabase db push --remote).' : error.message);
  if (data) return personOf(data);
  const made = await supabase.from('iou_people').insert({ name }).select('id, name, matches, ignored').single();
  if (made.error) throw new Error(made.error.message);
  return personOf(made.data);
}

export async function savePerson(p: IouPerson, change: Partial<Pick<IouPerson, 'matches' | 'ignored'>>): Promise<void> {
  const { error } = await supabase.from('iou_people').update(change).eq('id', p.id);
  if (error) throw new Error(error.message);
}

/** Renames a person on every line; to a name already in use, the two become one. */
export async function renamePerson(from: string, to: string): Promise<void> {
  const { error } = await supabase.rpc('rename_iou_person', { old_name: from, new_name: to.trim() });
  if (error) throw new Error(/rename_iou_person/.test(error.message) ? 'This needs the newest database update (supabase db push --remote).' : error.message);
}

/** A line of a person's money owed: a transaction all of which is theirs, or their part of a split. `owed` is what it adds to what they owe you. */
export interface OwedLine { txnId: string; date: string; text: string; amount: number; owed: number; split: boolean; balance: number; writeOff: boolean }

/** A person's lines, oldest first, with what they owed after each (a running balance). */
export async function personLines(name: string): Promise<OwedLine[]> {
  const text = (t: any) => (t?.merchant || t?.name || '') as string;
  const [whole, parts] = await Promise.all([
    supabase.from('transactions').select('id, date, amount, merchant, name').eq('iou_person', name).eq('pending', false).limit(2000),
    supabase.from('transaction_splits').select('transaction_id, amount, transactions(date, merchant, name, pending, import_id)').eq('iou_person', name).limit(2000),
  ]);
  if (whole.error) throw new Error(whole.error.message);
  const lines = [
    ...((whole.data ?? []) as any[]).map((t) => ({ txnId: t.id, date: t.date, text: text(t), amount: Number(t.amount), split: false, writeOff: false })),
    ...((parts.data ?? []) as any[]).filter((p) => p.transactions && !p.transactions.pending)
      .map((p) => ({ txnId: p.transaction_id, date: p.transactions.date, text: text(p.transactions), amount: Number(p.amount), split: !isWriteOff(p.transactions.import_id), writeOff: isWriteOff(p.transactions.import_id) })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  let balance = 0;
  return lines.map((l) => { balance = round2(balance - l.amount); return { ...l, owed: round2(-l.amount), balance }; });
}

/** A transaction that may be theirs: its text has one of their e-Transfer names, and it isn't money owed or split yet. */
export interface Suggestion { id: string; date: string; text: string; amount: number; account: string | null }

export async function suggestionsFor(p: IouPerson, days = 400): Promise<Suggestion[]> {
  const words = p.matches.map((m) => m.trim()).filter(Boolean);
  if (!words.length) return [];
  const pat = (w: string) => `*${w.replace(/[*,()"\\]/g, ' ').trim()}*`;
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase.from('transaction_list').select('id, date, amount, display_name, name, account_name, category_name, split_count')
    .or(words.flatMap((w) => [`name.ilike.${pat(w)}`, `display_name.ilike.${pat(w)}`]).join(',')).eq('pending', false).gte('date', since).order('date', { ascending: false }).limit(300);
  if (error) throw new Error(error.message);
  const ignored = new Set(p.ignored);
  return ((data ?? []) as any[])
    .filter((r) => !ignored.has(r.id) && !(r.split_count > 0) && r.category_name !== OWED_CATEGORY)
    .map((r) => ({ id: r.id, date: r.date, text: r.display_name || r.name, amount: Number(r.amount), account: r.account_name ?? null }));
}

/** Files all of a transaction as money owed with the person (money out: owed to you; money in: paid back). */
export async function fileOwed(txnId: string, person: string): Promise<void> {
  const cat = await owedCategory();
  const { error } = await supabase.from('transactions').update({ category_id: cat, category_source: 'manual', is_transfer: true, iou_person: person }).eq('id', txnId);
  if (error) throw new Error(error.message);
}

/**
 * Writes off what someone owes you (not expected back): a $0.00 transaction on `accountId` with the amount as spending
 * under `categoryId` and the same back under Money owed with the person, so their balance drops and your budget shows it.
 */
export async function writeOff(person: string, amount: number, categoryId: string, date: string, accountId: string, note?: string): Promise<void> {
  if (!(amount > 0)) throw new Error('Enter the amount to write off.');
  const owed = await owedCategory();
  const a = round2(amount);
  const t = await supabase.from('transactions').insert({
    account_id: accountId, date, amount: 0, name: `Written off · ${person}`, merchant: person, category_id: null, category_source: 'manual',
    reviewed: true, reviewed_at: new Date().toISOString(), notes: note?.trim() || null, import_id: `writeoff:${crypto.randomUUID()}`,
  }).select('id').single();
  if (t.error) throw new Error(t.error.message);
  const parts = await supabase.from('transaction_splits').insert([
    { transaction_id: t.data!.id, category_id: categoryId, amount: -a, notes: `Written off: ${person}` },
    { transaction_id: t.data!.id, category_id: owed, amount: a, iou_person: person },
  ]);
  if (parts.error) { await supabase.from('transactions').delete().eq('id', t.data!.id); throw new Error(parts.error.message); }
}

/** Undoes a write-off: its transaction (and both parts) go. */
export async function undoWriteOff(txnId: string): Promise<void> {
  const { error } = await supabase.from('transactions').delete().eq('id', txnId).like('import_id', 'writeoff:%');
  if (error) throw new Error(error.message);
}

/** The account a person's write-off sits on ($0.00, so its balance doesn't change): the one their latest line is on, else your first everyday account. */
export async function writeOffAccount(person: string): Promise<string | null> {
  const { data } = await supabase.from('transactions').select('account_id').eq('iou_person', person).order('date', { ascending: false }).limit(1);
  if (data?.[0]?.account_id) return data[0].account_id;
  const s = await supabase.from('transaction_splits').select('transactions(account_id, date)').eq('iou_person', person).limit(50);
  const fromSplit = ((s.data ?? []) as any[]).map((r) => r.transactions).filter(Boolean).sort((x, y) => y.date.localeCompare(x.date))[0]?.account_id;
  if (fromSplit) return fromSplit;
  const acc = await supabase.from('accounts').select('id, type').eq('is_hidden', false).order('created_at').limit(50);
  const list = (acc.data ?? []) as any[];
  return (list.find((x) => x.type === 'depository') ?? list[0])?.id ?? null;
}
