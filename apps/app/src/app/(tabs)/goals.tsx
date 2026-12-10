// Goals (GOAL-1): saving up to an amount (from an account's balance or money you mark for it) or
// paying a loan or card down to nothing (or clearing a balance transfer), each with an optional date. A fund that refills each year
// (IDEA-7: insurance, car repairs, gifts) is a savings goal whose date moves on a year once it passes.
import { formatMoney, parseMoney, shortDate, toIsoDate, transferProgress } from '@budget-app/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { EmojiField } from '@/components/EmojiPicker';
import { DateField } from '@/components/DateField';
import { Field, Sheet, useChanged } from '@/components/Forms';
import { EmptyState, PageSkeleton } from '@/components/States';
import { GoalCard } from '@/components/GoalCard';
import { Bar, Button, Card, Chip, Fab, Segmented } from '@/components/ui';
import { useFocusLoad } from '@/lib/focusLoad';
import { PageBoard } from '@/components/PageBoard';
import { loadTransfers, setTransferPay, type CardTransfer } from '@/lib/balanceTransfers';
import { addGoalEntry, loadGoals, owedOn, type Goal } from '@/lib/goals';
import { PAGE_MAX, UNDER_BAR } from '@/lib/layout';
import { today } from '@/lib/plan';
import { usePullRefresh } from '@/lib/pullRefresh';
import { supabase } from '@/lib/supabase';
import { useTheme, type Theme } from '@/lib/theme';
import { deleteWithUndo, toast } from '@/lib/toast';
import { signedBalance, type Account } from '@/lib/types';

const money0 = (n: number) => formatMoney(Math.round(n)).replace(/\.00$/, '');

export default function Goals() {
  const t = useTheme();
  const [goals, setGoals] = useState<Goal[] | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Partial<Goal> | null>(null);
  const [moving, setMoving] = useState<{ goal: Goal; dir: 1 | -1 } | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    setRefresh((r) => r + 1);
    try { const r = await loadGoals(); setGoals(r.goals); setAccounts(r.accounts); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setGoals([]); }
  }, []);
  useFocusLoad(load);
  usePullRefresh(load);

  const open = (goals ?? []).filter((g) => !g.closed_on);
  const done = (goals ?? []).filter((g) => g.closed_on);
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={styles.page}>
        {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
        {goals == null ? <PageSkeleton tiles={0} cards={3} /> : !open.length && !done.length ? (
          <EmptyState icon="flag-outline" title="No goals yet"
            text="Save up for something, build a fund that refills each year (insurance, car repairs, gifts), set a date to pay off a loan or card, or clear a balance transfer before its promo rate ends."
            action="New goal" onAction={() => setEditing({})} />
        ) : null}
        {open.map((g) => <GoalCard key={g.id} t={t} g={g} onPress={() => setEditing(g)} onMove={(dir) => setMoving({ goal: g, dir })} />)}
        {done.length > 0 && (
          <Pressable onPress={() => setShowDone(!showDone)} hitSlop={6}>
            <Text style={{ color: t.muted, fontWeight: '600', marginTop: 8 }}>{showDone ? '▾' : '▸'} Done ({done.length})</Text>
          </Pressable>
        )}
        {showDone && done.map((g) => <GoalCard key={g.id} t={t} g={g} onPress={() => setEditing(g)} />)}
        {/* Widgets of your own under the goals (a savings account's chart, money owed…); none to start with. */}
        {goals != null && <PageBoard page="goals" refresh={refresh} defaults={[]} blocks={[]} quiet />}
      </ScrollView>
      <Fab label="New goal" onPress={() => setEditing({})} />
      {editing && <GoalSheet initial={editing} accounts={accounts} onClose={() => setEditing(null)} onSaved={load} />}
      {moving && <MoneySheet goal={moving.goal} dir={moving.dir} onClose={() => setMoving(null)} onSaved={load} />}
    </View>
  );
}

function MoneySheet({ goal, dir, onClose, onSaved }: { goal: Goal; dir: 1 | -1; onClose: () => void; onSaved: () => void }) {
  const t = useTheme();
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];
  const save = async () => {
    const a = parseMoney(amount);
    if (isNaN(a) || a <= 0) { setError('Enter an amount.'); return; }
    try { await addGoalEntry(goal.id, dir * Math.abs(a), note.trim() || null); toast(dir > 0 ? `${money0(a)} added` : `${money0(a)} spent from ${goal.name}`); onSaved(); onClose(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Sheet title={dir > 0 ? `Add to ${goal.name}` : `Spend from ${goal.name}`} fit dirty={!!amount} onClose={onClose} footer={<Button title="Save" onPress={save} />}>
      <Text style={{ color: t.muted, fontSize: 13 }}>
        {dir > 0 ? 'Money you set aside for this goal. It stays in your accounts; this keeps count of what is meant for it.' : 'What you paid for out of this fund, so it shows what’s left until it refills.'}
      </Text>
      <Field t={t} label="Amount"><TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={t.muted} style={input} autoFocus /></Field>
      <Field t={t} label="Note (optional)"><TextInput value={note} onChangeText={setNote} placeholder={dir > 0 ? 'e.g. September' : 'e.g. Brake pads'} placeholderTextColor={t.muted} style={input} /></Field>
      {goal.entries.length > 0 && (
        <Field t={t} label="Recent">
          {goal.entries.slice(0, 6).map((e) => (
            <View key={e.id} style={styles.between}>
              <Text style={{ color: t.muted, fontSize: 13 }}>{shortDate(e.date)}{e.note ? ` · ${e.note}` : ''}</Text>
              <Text style={{ color: e.amount < 0 ? t.text : t.positive, fontSize: 13, fontVariant: ['tabular-nums'] }}>{e.amount > 0 ? '+' : ''}{formatMoney(e.amount)}</Text>
            </View>
          ))}
        </Field>
      )}
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
    </Sheet>
  );
}

function GoalSheet({ initial, accounts, onClose, onSaved }: { initial: Partial<Goal>; accounts: Account[]; onClose: () => void; onSaved: () => void }) {
  const t = useTheme();
  const [kind, setKind] = useState<'save' | 'payoff' | 'transfer'>(initial.kind ?? 'save');
  // A transfer's id, or "card:<id>" for all of a card's transfers.
  const [transferId, setTransferId] = useState<string | null>(initial.transfer_id ?? (initial.kind === 'transfer' && initial.account_id ? `card:${initial.account_id}` : null));
  const [transfers, setTransfers] = useState<CardTransfer[] | null>(null);
  useEffect(() => { if (kind === 'transfer' && !transfers) loadTransfers().then(setTransfers).catch(() => setTransfers([])); }, [kind, transfers]);
  const [name, setName] = useState(initial.name ?? '');
  const [icon, setIcon] = useState(initial.icon ?? '');
  const [target, setTarget] = useState(initial.target ? String(initial.target) : '');
  const [date, setDate] = useState(initial.target_date ?? '');
  const [accountId, setAccountId] = useState<string | null>(initial.account_id ?? null);
  const [refills, setRefills] = useState(!!initial.refills);
  const [error, setError] = useState('');
  // All of a card's transfers: the monthly amount you'll pay (accounts.transfer_pay), the same setting as on the Balance transfers card.
  const cardId = transferId?.startsWith('card:') ? transferId.slice(5) : null;
  const cardPlan = cardId ? (transfers ?? []).find((x) => x.toAccountId === cardId && x.plan)?.plan : undefined;
  const [pay, setPay] = useState<string | null>(null);
  const payText = pay ?? (cardPlan?.chosen ? String(cardPlan.chosen.amount) : '');
  // The card's payment bills in the planner, and whether they follow this plan (card_rule 'transfers').
  const [bills, setBills] = useState<{ id: string; name: string; card_rule: string | null }[] | null>(null);
  const [follow, setFollow] = useState<boolean | null>(null);
  useEffect(() => {
    if (!cardId) { setBills(null); return; }
    supabase.from('recurring').select('id, name, card_rule').eq('card_account_id', cardId).eq('kind', 'bill').then(({ data }) => setBills((data ?? []) as any[]));
  }, [cardId]);
  const follows = follow ?? (!!bills?.length && bills.every((x) => x.card_rule === 'transfers'));
  // When the goal started, and what was saved or owed then (worked out from the account's transactions when left empty).
  const [startDate, setStartDate] = useState(initial.start_date ?? today());
  const [startText, setStartText] = useState(initial.id && initial.start_value ? String(initial.start_value) : '');
  // A payoff: what you'll pay a month, and the bill in the planner that follows the goal (recurring.goal_id).
  const [monthly, setMonthly] = useState(initial.monthly != null ? String(initial.monthly) : '');
  const [payBills, setPayBills] = useState<{ id: string; name: string; card_account_id: string | null; goal_id: string | null }[] | null>(null);
  const [billId, setBillId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (kind !== 'payoff' || payBills) return;
    supabase.from('recurring').select('id, name, card_account_id, goal_id').eq('kind', 'bill').eq('active', true).order('name').then(({ data }) => setPayBills((data ?? []) as any[]));
  }, [kind, payBills]);
  const linked = billId !== undefined ? billId : payBills?.find((b) => initial.id && b.goal_id === initial.id)?.id ?? null;
  const changed = useChanged([kind, name, icon, target, date, accountId, refills, transferId, pay, follow, startDate, startText, monthly, billId]);
  /** What an account held (or owed, for a loan or card) at the end of a day: today's balance less what came after. */
  const balanceThen = async (a: Account, day: string, owed: boolean) => {
    const { data } = await supabase.from('transactions').select('amount').eq('account_id', a.id).gt('date', day).eq('pending', false).limit(10000);
    const after = ((data ?? []) as any[]).reduce((x, r) => x + Number(r.amount), 0);
    const signed = signedBalance(a) - after;
    return Math.round(Math.max(0, owed ? -signed : signed) * 100) / 100;
  };
  const fillStart = async (day: string, acctId = accountId) => {
    const a = accounts.find((x) => x.id === acctId);
    if (!a || kind === 'transfer' || (kind === 'save' && refills)) return;
    setStartText(String(day >= today() ? (kind === 'payoff' ? owedOn(a) : Math.max(0, signedBalance(a))) : await balanceThen(a, day, kind === 'payoff')));
  };
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];
  const visible = accounts.filter((a) => !a.is_hidden);
  const savings = visible.filter((a) => a.type === 'depository' || a.type === 'investment');
  const debts = visible.filter((a) => a.type === 'loan' || a.type === 'credit');
  const exists = !!initial.id;

  const save = async () => {
    const d = date.trim() ? toIsoDate(date) : null;
    if (!name.trim() && kind !== 'transfer') { setError('Give the goal a name.'); return; }
    if (date.trim() && !d) { setError('That date isn’t a date.'); return; }
    if (refills && !d) { setError('A fund that refills each year needs the date it’s for.'); return; }
    const start = toIsoDate(startDate);
    if (!start) { setError('Enter the day the goal started.'); return; }
    const typed = startText.trim() ? parseMoney(startText) : null;
    if (typed != null && (isNaN(typed) || typed < 0)) { setError('The starting amount isn’t an amount.'); return; }
    let row: Record<string, unknown>;
    if (kind === 'save') {
      const a = parseMoney(target);
      if (isNaN(a) || a <= 0) { setError('Enter the amount to save.'); return; }
      const acct = visible.find((x) => x.id === accountId);
      // Counting an account: progress starts from its balance today (only when the goal is new or the account changed).
      const startValue = acct && (!exists || initial.account_id !== accountId) ? Math.max(0, signedBalance(acct)) : exists ? initial.start_value ?? 0 : 0;
      row = { kind, name: name.trim(), icon: icon || null, target: a, target_date: d, account_id: acct?.id ?? null, refills, start_value: refills ? 0 : acct && typed != null ? typed : startValue, start_date: start };
    } else if (kind === 'transfer') {
      const card = transferId?.startsWith('card:') ? transferId.slice(5) : null;
      if (card) {
        // All of a card's transfers: from what they all started at (with fees) down to nothing, by the last promo end.
        const all = (transfers ?? []).filter((x) => x.toAccountId === card && !x.closedOn);
        if (!all.length) { setError('That card has no open balance transfers.'); return; }
        row = { kind, name: name.trim() || `${accounts.find((a) => a.id === card)?.name ?? 'Card'} transfers cleared`, icon: icon || null, target: 0, target_date: d, account_id: card, transfer_id: null, refills: false,
          start_value: all.reduce((x, y) => x + y.amount + y.fee, 0), start_date: start };
        if (pay != null) {
          const v = pay.trim() ? parseMoney(pay) : null;
          if (v != null && !(v > 0)) { setError('Enter what you’ll pay a month, like 400, or leave it empty for the app’s amount.'); return; }
          try { await setTransferPay(card, v); } catch (e) { setError(e instanceof Error ? e.message : String(e)); return; }
        }
        if (follow != null && bills?.length) {
          const { error } = await supabase.from('recurring').update({ card_rule: follow ? 'transfers' : 'statement' }).in('id', bills.map((x) => x.id));
          if (error) { setError(/check constraint/.test(error.message) ? 'This needs the newest database update (supabase db push).' : error.message); return; }
        }
        const { error } = exists ? await supabase.from('goals').update(row).eq('id', initial.id!) : await supabase.from('goals').insert(row);
        if (error) setError(error.message); else { toast('Saved'); onSaved(); onClose(); }
        return;
      }
      const bt = (transfers ?? []).find((x) => x.id === transferId);
      if (!bt) { setError('Pick the balance transfer to clear.'); return; }
      // Progress runs from the whole transfer (with its fee) down to nothing; the date is when its promo rate ends.
      row = { kind, name: name.trim(), icon: icon || null, target: 0, target_date: d, account_id: bt.toAccountId, transfer_id: bt.id, refills: false, start_value: bt.amount + bt.fee, start_date: start };
    } else {
      const acct = debts.find((x) => x.id === accountId);
      if (!acct) { setError('Pick the loan or card to pay off.'); return; }
      const startValue = typed ?? (!exists || initial.account_id !== accountId ? owedOn(acct) : initial.start_value ?? owedOn(acct));
      const m = monthly.trim() ? parseMoney(monthly) : null;
      if (m != null && !(m > 0)) { setError('Enter what you’ll pay a month, like 300, or leave it empty.'); return; }
      row = { kind, name: name.trim(), icon: icon || null, target: 0, target_date: d, account_id: acct.id, refills: false, start_value: startValue, start_date: start, monthly: m };
    }
    const res = exists ? await supabase.from('goals').update(row).eq('id', initial.id!).select('id').single() : await supabase.from('goals').insert(row).select('id').single();
    if (res.error) { setError(/goals|monthly/.test(res.error.message) ? 'Goals need the newest database update (supabase db push).' : res.error.message); return; }
    // The planner's payment for a payoff: the chosen bill follows the goal; any other that did stops.
    if (kind === 'payoff' && billId !== undefined) {
      const id = res.data.id as string;
      const off = await supabase.from('recurring').update({ goal_id: null }).eq('goal_id', id);
      const on = billId ? await supabase.from('recurring').update({ goal_id: id }).eq('id', billId) : { error: null };
      if (off.error || on.error) { setError((off.error ?? on.error)!.message); return; }
    }
    toast('Saved'); onSaved(); onClose();
  };
  const close = async (on: boolean) => {
    const { error } = await supabase.from('goals').update({ closed_on: on ? today() : null }).eq('id', initial.id!);
    if (error) setError(error.message); else { toast(on ? 'Marked done' : 'Reopened'); onSaved(); onClose(); }
  };
  const remove = async () => {
    const err = await deleteWithUndo('goals', initial.id!, 'Goal deleted', { table: 'goal_entries', key: 'goal_id' });
    if (err) setError(err); else { onSaved(); onClose(); }
  };

  return (
    <Sheet title={exists ? 'Edit goal' : 'New goal'} dirty={changed} onClose={onClose}
      footer={<View style={{ flexDirection: 'row', gap: 8 }}>
        {exists && <Button title="Delete" kind="danger" onPress={remove} />}
        {exists && <Button title={initial.closed_on ? 'Reopen' : 'Done'} kind="plain" onPress={() => close(!initial.closed_on)} />}
        <Button title="Save" onPress={save} style={{ flex: 1 }} />
      </View>}>
      <Segmented value={kind} onChange={(k) => { setKind(k); setAccountId(null); setStartText(''); }} options={[{ value: 'save', label: 'Save up' }, { value: 'payoff', label: 'Pay off' }, { value: 'transfer', label: 'Clear a transfer' }]} />
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-end' }}>
        <Field t={t} label="Icon"><EmojiField value={icon} onChange={setIcon} placeholder={kind === 'save' ? '🎯' : '🏁'} /></Field>
        <View style={{ flex: 1 }}><Field t={t} label="Name"><TextInput value={name} onChangeText={setName} placeholder={kind === 'save' ? 'e.g. Emergency fund' : 'e.g. Car loan gone'} placeholderTextColor={t.muted} style={input} /></Field></View>
      </View>
      {kind === 'save' ? (
        <>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}><Field t={t} label="Amount"><TextInput value={target} onChangeText={setTarget} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={t.muted} style={input} /></Field></View>
            <View style={{ flex: 1 }}><Field t={t} label={refills ? 'Needed by' : 'By (optional)'}><DateField value={date} onChange={setDate} /></Field></View>
          </View>
          <Field t={t} label="What counts" hint={accountId ? 'Progress is that account’s balance, measured from what’s in it today.' : 'Progress is the money you mark for it with Add money; it stays in your accounts.'}>
            <View style={styles.chips}>
              <Chip label="Money I set aside" on={!accountId} onPress={() => { setAccountId(null); setStartText(''); }} />
              {savings.map((a) => <Chip key={a.id} label={a.name} on={accountId === a.id} onPress={() => { setAccountId(a.id); setRefills(false); fillStart(toIsoDate(startDate) ?? today(), a.id); }} />)}
            </View>
          </Field>
          {!accountId && (
            <View style={styles.between}>
              <Text style={{ color: t.text, flex: 1 }}>A fund that refills each year (insurance, repairs, gifts)</Text>
              <Switch value={refills} onValueChange={setRefills} />
            </View>
          )}
        </>
      ) : kind === 'transfer' ? (
        <>
          <Field t={t} label="Balance transfer" hint="Best: all of a card's transfers, since the card pays them off one after another. What's left follows how the card shares out your payments, and the monthly amount is the same as on the Balance transfers card.">
            {transfers == null ? <Text style={{ color: t.muted }}>Loading…</Text> : transfers.filter((x) => !x.closedOn).length ? (
              <View style={styles.chips}>{[...new Set(transfers.filter((x) => !x.closedOn).map((x) => x.toAccountId))].map((cid) => {
                const all = transfers.filter((x) => x.toAccountId === cid && !x.closedOn), card = accounts.find((a) => a.id === cid);
                const left = all.reduce((x, y) => x + transferProgress(y, card ? owedOn(card) : Infinity, today()).remaining, 0);
                const end = all.reduce((x, y) => (y.promoEnd && y.promoEnd > x ? y.promoEnd : x), '');
                return <Chip key={`card:${cid}`} label={`All of ${card?.name ?? 'a card'}'s transfers · ${money0(left)} left`} on={transferId === `card:${cid}`}
                  onPress={() => { setTransferId(`card:${cid}`); if (end) setDate(end); if (!name.trim()) setName(`${card?.name ?? 'Card'} transfers cleared`); }} />;
              })}{transfers.filter((x) => !x.closedOn).map((x) => {
                const from = accounts.find((a) => a.id === x.fromAccountId)?.name ?? 'A card', to = accounts.find((a) => a.id === x.toAccountId);
                const left = transferProgress(x, to ? owedOn(to) : Infinity, today()).remaining;
                return <Chip key={x.id} label={`${from} → ${to?.name ?? 'a card'} · ${money0(left)} left`} on={transferId === x.id}
                  onPress={() => { setTransferId(x.id); if (x.promoEnd) setDate(x.promoEnd); if (!name.trim()) setName(`${from} transfer cleared`); }} />;
              })}</View>
            ) : <Text style={{ color: t.muted }}>No balance transfers yet. Add one under Balance transfers on the Credit cards page.</Text>}
          </Field>
          <Field t={t} label="Cleared by" hint="When its promo rate ends; anything left after that is charged the card's usual rate.">
            <DateField value={date} onChange={setDate} />
          </Field>
          {cardId && (
            <Field t={t} label="I'll pay a month (optional)"
              hint={`${cardPlan?.perMonth != null ? `The app's steady amount to clear them all in time: ${money0(cardPlan.perMonth)} a month${cardPlan.steps?.length > 1 ? ' to start' : ''}. ` : ''}Leave empty to go by the app's amount. The same setting as on the Balance transfers card; the goal's pace follows it.`}>
              <TextInput value={payText} onChangeText={setPay} keyboardType="decimal-pad" placeholder={cardPlan?.perMonth != null ? String(Math.round(cardPlan.perMonth)) : 'e.g. 400'}
                placeholderTextColor={t.muted} style={input} />
            </Field>
          )}
          {cardId && bills && (bills.length ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text }}>The planner's payment follows this plan</Text>
                <Text style={{ color: t.muted, fontSize: 12 }}>{bills.map((x) => x.name).join(', ')}: your monthly amount above, else the app's, until the last promo ends. Off: the statement balance.</Text>
              </View>
              <Switch value={follows} onValueChange={setFollow} accessibilityLabel="The planner's payment follows this plan" />
            </View>
          ) : <Text style={{ color: t.muted, fontSize: 12 }}>To plan this card's payment, add a bill that pays it (Bills → +, under “Credit card payment?” pick the card) and choose Transfer plan.</Text>)}
        </>
      ) : (
        <>
          <Field t={t} label="Loan or card">
            {debts.length ? <View style={styles.chips}>{debts.map((a) => <Chip key={a.id} label={`${a.name} · ${money0(owedOn(a))}`} on={accountId === a.id} onPress={() => { setAccountId(a.id); fillStart(toIsoDate(startDate) ?? today(), a.id); }} />)}</View>
              : <Text style={{ color: t.muted }}>No loans or cards yet.</Text>}
          </Field>
          <Field t={t} label="Paid off by (optional)" hint="Progress is what’s been paid off since the goal started. The monthly amount it needs includes interest at the card's or loan's rate.">
            <DateField value={date} onChange={setDate} />
          </Field>
          <Field t={t} label="I'll pay a month (optional)" hint="The goal shows when that pays it off and the interest until then, and whether it makes the date. Empty: the amount that pays it off by the date.">
            <TextInput value={monthly} onChangeText={setMonthly} keyboardType="decimal-pad" placeholder={initial.kind === 'payoff' && initial.progress?.perMonth != null && initial.monthly == null ? String(Math.round(initial.progress.perMonth)) : 'e.g. 300'}
              placeholderTextColor={t.muted} style={input} />
          </Field>
          <Field t={t} label="Planner payment" hint="The bill that pays it follows the goal in the planner: your amount above, else what's needed by the date.">
            {payBills == null ? <Text style={{ color: t.muted }}>Loading…</Text> : payBills.length ? (
              <View style={styles.chips}>
                <Chip label="None" on={!linked} onPress={() => setBillId(null)} />
                {[...payBills].sort((a, b) => Number(b.card_account_id === accountId) - Number(a.card_account_id === accountId)).map((b) => (
                  <Chip key={b.id} label={b.name} on={linked === b.id} onPress={() => setBillId(b.id)} />
                ))}
              </View>
            ) : <Text style={{ color: t.muted }}>No bills yet. Add the payment under Bills, then choose it here.</Text>}
          </Field>
        </>
      )}
      <Field t={t} label="Started on" hint={kind === 'transfer' ? 'Pace is measured from this day to the date above.' : kind === 'save' && !accountId ? 'Pace is measured from this day.' : 'Pace is measured from this day. Changing it works out what was there then from the account’s transactions; type over it if the bank shows otherwise.'}>
        <DateField value={startDate} onChange={(v) => { setStartDate(v); const iso = toIsoDate(v); if (iso) fillStart(iso); }} />
      </Field>
      {(kind === 'payoff' || (kind === 'save' && !!accountId && !refills)) && (
        <Field t={t} label={kind === 'payoff' ? 'Owed when it started' : 'In the account when it started'}>
          <TextInput value={startText} onChangeText={setStartText} keyboardType="decimal-pad" placeholder="What it was then (today's balance if empty)" placeholderTextColor={t.muted} style={input} />
        </Field>
      )}
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12, paddingBottom: UNDER_BAR + 60, width: '100%', maxWidth: PAGE_MAX, alignSelf: 'center' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15 },
});
