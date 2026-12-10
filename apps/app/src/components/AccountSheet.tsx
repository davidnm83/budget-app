// Pop-up for one account, with a page that depends on its type:
//   • Overview — loans: payoff estimate, payments and interest to date; credit cards: statement,
//     what's left to pay by the due date, interest estimate, utilisation; cash: this month's
//     cash flow, the last 6 months, and what the planner has coming up. All: balance history.
//   • Details — display name, sync status, balance, card settings, planner, hide, merge.
//   • Transactions — the latest 100.
// The overview is built from small blocks so they can be reused on custom pages later.
import { openTransactions } from '@/lib/txnLinks';
import { LIST } from '@/lib/layout';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Sheet } from '@/components/Forms';
import { NewTransactionForm } from '@/components/AddForms';
import { toast } from '@/lib/toast';
import { useConfirm } from '@/components/Confirm';
import { TransactionEditor } from '@/components/TransactionEditor';
import { PICTURE_HINT, pickPicture } from '@/lib/imageUpload';
import { bankLogo, customPicture, fillsCircle, savePicture, setPictureFill, useLogoVersion } from '@/lib/logos';
import { Logo } from '@/components/Logo';
import { EmojiField } from '@/components/EmojiPicker';
import { LineChart } from '@/components/Charts';
import { seedTxn } from '@/lib/txnCache';
export { Tile } from '@/components/Tile';
import { Tile } from '@/components/Tile';
import { ModalFrame } from '@/components/ModalFrame';
import {
  accountIcon, addDays, balanceHistory, cardCycle, cardStatement, statedBalance, plansOnStatement, statementCharges, minimumPayment, transfersOnStatement, expandPlan, formatMoney, loanSummary, loanWhatIf, parseMoney, payoffSchedule, monthEnd, monthName,
  monthlyFlow, shortDate, utilization,
  csvReminderOn,
} from '@budget-app/core';
import { router } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bar, Button, Chip, Segmented } from '@/components/ui';
import { mergeAccounts } from '@/lib/mergeAccounts';
import { loadEntries, loadRecurring, loadSnapshots, today } from '@/lib/plan';
import { loadPlans, type CardPlan } from '@/lib/paymentPlans';
import { loadMinimums, onStatementDays, setCloseDayNext, type CardMinimum } from '@/lib/cardMinimums';
import { MinimumCheckSheet, MinimumLine } from '@/components/CardMinimum';
import { PlansCard } from '@/components/PaymentPlans';
import { CardDebtField } from '@/components/CardDebt';
import { supabase } from '@/lib/supabase';
import { useTheme, type Theme } from '@/lib/theme';
import { accountHistory, bankBalance, followsSnapshots, signedBalance, type Account, type Snapshot } from '@/lib/types';
import { loadTransfers, type CardTransfer } from '@/lib/balanceTransfers';
import { afterClose, useBackToClose } from '@/lib/useBackToClose';
import { useTxnSheet } from '@/components/TxnSheet';

const money0 = (n: number) => formatMoney(Math.round(n)).replace(/\.00$/, '');
type Txn = { id?: string; date: string; amount: number; name: string; importId?: string | null };

export function statusLine(a: Account): string {
  const ago = (iso: string | null) => {
    if (!iso) return '';
    const h = (Date.now() - new Date(iso).getTime()) / 36e5;
    return h < 1 ? 'just now' : h < 24 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`;
  };
  const parts = [a.kind === 'plaid' ? `Synced ${ago(a.balance_updated_at)}`.trim() : a.current_balance == null ? 'Manual · no balance yet' : 'Manual · auto balance'];
  if (a.plan_include) parts.push('in planner');
  if (a.is_hidden) parts.push('hidden');
  return parts.join(' · ');
}

export function AccountSheet({ account, accounts, onClose, onChanged }: {
  account: Account | null; accounts: Account[]; onClose: () => void; onChanged: () => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<'overview' | 'details' | 'txns'>('overview');
  const [history, setHistory] = useState<Txn[] | null>(null);
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [list, setList] = useState<{ id: string; date: string; amount: number; display_name: string; category_name: string | null; split_count: number }[]>([]);
  useBackToClose(!!account, onClose);
  const [showTxns, txnSheet] = useTxnSheet();
  const [txnOpen, setTxnOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [bump, setBump] = useState(0); // a transaction was added here: load the list again

  useEffect(() => {
    if (!account) return;
    if (!bump) { setTab('overview'); setHistory(null); setList([]); setSnaps([]); }
    if (followsSnapshots(account)) loadSnapshots([account.id], addDays(today(), -371)).then((m) => setSnaps(m.get(account.id) ?? []));
    (async () => {
      // Loans: all history (payments and interest to date). Others: the past year.
      const from = new Date(); from.setFullYear(from.getFullYear() - 1);
      const all: Txn[] = [];
      for (let p = 0; ; p += 1000) {
        // Ids too: a card's statement tells plan and transfer movements apart by them.
        let q = supabase.from('transactions').select('id, date, amount, name, import_id, is_transfer').eq('account_id', account.id).eq('pending', false);
        if (account.type !== 'loan') q = q.gte('date', from.toISOString().slice(0, 10));
        const { data } = await q.order('date', { ascending: false }).range(p, p + 999);
        all.push(...(data ?? []).map((r: any) => ({ id: r.id, date: r.date, amount: Number(r.amount), name: r.name, importId: r.import_id, transfer: !!r.is_transfer })));
        if (!data || data.length < 1000) break;
      }
      setHistory(all);
      const { data } = await supabase.from('transaction_list').select('id, date, amount, display_name, category_name, split_count')
        .eq('account_id', account.id).order('date', { ascending: false }).limit(100);
      setList((data ?? []).map((r: any) => ({ ...r, amount: Number(r.amount) })));
    })();
  }, [account?.id, bump]);
  useEffect(() => setBump(0), [account?.id]);

  if (!account) return null;
  return (
    <ModalFrame onClose={onClose} width={720}>
      <View style={{ flex: 1 }}>
        <View style={[styles.head, { borderColor: t.line }]}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.text, fontSize: 17, fontWeight: '700' }} numberOfLines={1}>{account.name}{account.mask ? ` ••${account.mask}` : ''}</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>{statusLine(account)}</Text>
          </View>
          <Pressable onPress={onClose} hitSlop={10} accessibilityLabel="Close"><Ionicons name="close" size={26} color={t.text} /></Pressable>
        </View>
        <View style={{ padding: 12 }}>
          <Segmented value={tab} onChange={setTab} options={[{ value: 'overview', label: 'Overview' }, { value: 'details', label: 'Details' }, { value: 'txns', label: 'Transactions' }]} />
        </View>
        {tab === 'overview' && (
          <ScrollView contentContainerStyle={styles.page}>
            <View>
              <Text style={{ color: t.muted, fontSize: 12 }}>{account.type === 'credit' || account.type === 'loan' ? 'OWING' : 'BALANCE'}</Text>
              <Text style={{ color: t.text, fontSize: 28, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                {account.current_balance == null ? '—' : formatMoney(Math.abs(signedBalance(account)))}
              </Text>
            </View>
            {history == null ? <Text style={{ color: t.muted }}>Loading…</Text> : (
              <>
                {account.type === 'loan' && <LoanBlock t={t} a={account} txns={history} />}
                {account.type === 'credit' && <CardBlock t={t} a={account} accounts={accounts} txns={history} onSetUp={() => setTab('details')} />}
                {account.type === 'depository' && <CashBlock t={t} a={account} txns={history} onClose={onClose}
                  onMonth={(m) => showTxns({ title: `${account.name} · ${monthName(m)}`, from: m, to: monthEnd(m), accountIds: [account.id] })} />}
                {account.current_balance != null && (history.length > 0 || snaps.length > 0) && (
                  <BalanceChart t={t} owed={account.type === 'loan' || account.type === 'credit'} points={accountHistory(account, history.filter((x) => x.date >= addDays(today(), -371)), today(), 53, 7, snaps).filter((p, _i, all) => !snaps.length || !followsSnapshots(account) || p.date >= snaps[0].date || all.length < 3)}
                    onPick={(from, to) => showTxns({ title: `${account.name} · week of ${shortDate(from)}`, from, to, accountIds: [account.id] })} />
                )}
              </>
            )}
          </ScrollView>
        )}
        {txnSheet}
        {txnOpen && (
          <Sheet title="Transaction" scroll={false} onClose={() => setTxnOpen(null)}>
            <TransactionEditor key={txnOpen} id={txnOpen} onOpen={setTxnOpen} onDone={() => { setTxnOpen(null); onChanged(); }} />
          </Sheet>
        )}
        {adding && <NewTransactionForm accounts={accounts} accountId={account.id} onClose={() => setAdding(false)} onSaved={() => { toast('Added'); setBump((b) => b + 1); onChanged(); }} />}
        {tab === 'details' && <DetailsTab t={t} account={account} accounts={accounts} onChanged={onChanged} onClose={onClose} />}
        {tab === 'txns' && (
          <FlatList {...LIST}
            data={list}
            keyExtractor={(r) => r.id}
            ListHeaderComponent={<Pressable onPress={() => setAdding(true)} style={{ paddingHorizontal: 16, paddingBottom: 8 }} hitSlop={6}><Text style={{ color: t.accent }}>+ Add a transaction</Text></Pressable>}
            ListFooterComponent={list.length >= 100 ? <Button title="See all in Transactions" kind="plain" style={{ margin: 16 }} onPress={() => { onClose(); afterClose(() => openTransactions({ account: account.id })); }} /> : null}
            renderItem={({ item }) => (
              <Pressable onPress={() => { seedTxn(item); setTxnOpen(item.id); }}
                style={[styles.txn, { borderColor: t.line, backgroundColor: t.card }]}>
                <Text style={{ color: t.muted, width: 52, fontSize: 13 }}>{shortDate(item.date)}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: t.text }} numberOfLines={1}>{item.display_name}</Text>
                  <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>{item.split_count ? `✂️ Split · ${item.split_count} parts` : item.category_name ?? 'Uncategorised'}</Text>
                </View>
                <Text style={{ color: item.amount > 0 ? t.positive : t.text, fontVariant: ['tabular-nums'] }}>{formatMoney(item.amount)}</Text>
              </Pressable>
            )}
          />
        )}
      </View>
    </ModalFrame>
  );
}

// ───────────────────────── overview blocks ─────────────────────────

const Section = ({ t, title, children }: { t: Theme; title: string; children: React.ReactNode }) => (
  <View style={{ gap: 6 }}>
    <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 }}>{title.toUpperCase()}</Text>
    {children}
  </View>
);

/** Loans (LOAN-2, LOAN-3): payoff estimate from the last 2 months, plus totals to date. */
export function LoanBlock({ t, a, txns }: { t: Theme; a: Account; txns: Txn[] }) {
  const owed = Math.abs(signedBalance(a));
  const s = loanSummary(owed, txns, today());
  // LOAN-5: an extra amount on top of every monthly payment. LOAN-4: both paths drawn down to 0.
  const [extraText, setExtraText] = useState('');
  const extra = Math.max(0, parseMoney(extraText) || 0);
  const now = today();
  const what = loanWhatIf(s, extra, now);
  const rate = s.status === 'ok' && s.perMonth ? s.perMonth.interest / s.owed : 0;
  const base = s.status === 'ok' && s.perMonth ? payoffSchedule(s.owed, s.perMonth.payment, rate) : [];
  const faster = what && s.perMonth ? payoffSchedule(s.owed, s.perMonth.payment + extra, rate) : [];
  const ahead = (i: number) => { const d = new Date(Date.UTC(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 1 + i, 1)); return d.toLocaleDateString('en', { month: 'short', year: '2-digit', timeZone: 'UTC' }); };
  const years = s.monthsLeft != null ? `${Math.floor(s.monthsLeft / 12)}y ${s.monthsLeft % 12}m` : '';
  return (
    <>
      <Section t={t} title="Payoff estimate">
        {s.status === 'ok' && (
          <View style={styles.tiles}>
            <Tile t={t} label="Paid off" value={monthName(s.payoffDate!.slice(0, 7) + '-01')} sub={`${s.monthsLeft} months (${years})`} />
            <Tile t={t} label="Interest still to pay" value={money0(s.interestLeft!)} sub="at the current pace" />
          </View>
        )}
        {s.status === 'paid-off' && <Text style={{ color: t.text }}>Paid off.</Text>}
        {s.status === 'not-enough-history' && <Text style={{ color: t.muted }}>Not enough data yet: the estimate needs 2 months of payments and interest on this account.</Text>}
        {s.status === 'payments-dont-cover' && <Text style={{ color: t.danger }}>Recent payments don't cover the interest, so the balance isn't going down.</Text>}
        {s.perMonth && (
          <View style={styles.tiles}>
            <Tile t={t} label="Payment / month" value={money0(s.perMonth.payment)} />
            <Tile t={t} label="Interest / month" value={money0(s.perMonth.interest)} />
            <Tile t={t} label="Principal / month" value={money0(s.perMonth.principal)} />
          </View>
        )}
        <Text style={{ color: t.muted, fontSize: 12 }}>Averages of the last 2 months. Months left = −ln(1 − rB/P) ÷ ln(1 + r), with B owed, P payment, r monthly interest ÷ balance.</Text>
      </Section>
      {base.length > 1 && (
        <Section t={t} title="Payoff projection">
          <LineChart t={t} height={120} labels={base.map((_, i) => (i === 0 ? 'Now' : ahead(i)))} format={money0}
            series={what ? [{ name: 'Current pace', values: base }, { name: `With ${money0(extra)} extra`, values: faster }] : [{ name: 'Owed', values: base }]} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text style={{ color: t.text, flex: 1 }}>What if you paid extra each month?</Text>
            <TextInput value={extraText} onChangeText={setExtraText} placeholder="0" placeholderTextColor={t.muted} keyboardType="numbers-and-punctuation"
              style={[styles.input, { color: t.text, borderColor: t.line, width: 96, textAlign: 'right' }]} />
          </View>
          {what && (
            <View style={styles.tiles}>
              <Tile t={t} label="Paid off" value={monthName(what.payoffDate.slice(0, 7) + '-01')} sub={what.monthsSaved ? `${what.monthsSaved} ${what.monthsSaved === 1 ? 'month' : 'months'} sooner` : 'same month'} color={t.accent} />
              <Tile t={t} label="Interest saved" value={money0(what.interestSaved)} sub={`${money0(what.interestLeft)} still to pay`} color={t.accent} />
            </View>
          )}
          <Text style={{ color: t.muted, fontSize: 12 }}>Assumes the same payment and interest rate as the last 2 months, every month until it's paid.</Text>
        </Section>
      )}
      <Section t={t} title={`To date${s.since ? ` (since ${shortDate(s.since)} ${s.since.slice(0, 4)})` : ''}`}>
        <View style={styles.tiles}>
          <Tile t={t} label="Payments" value={money0(s.paymentsToDate)} />
          <Tile t={t} label="Interest" value={money0(s.interestToDate)} />
          <Tile t={t} label="Principal paid" value={money0(s.paymentsToDate - s.interestToDate)} />
        </View>
      </Section>
    </>
  );
}

/** Credit cards: statement and due date, interest estimate, utilisation. */
export function CardBlock({ t, a, accounts, txns, onSetUp }: { t: Theme; a: Account; accounts?: Account[]; txns: Txn[]; onSetUp: () => void }) {
  // Owed in all (utilisation and the header); the statement is worked out from the bank's own balance.
  const owed = Math.max(0, -signedBalance(a));
  const bankOwed = Math.max(0, -bankBalance(a));
  const u = utilization(owed, a.credit_limit);
  const set = a.statement_day && a.due_day;
  const [minimum, setMinimum] = useState<CardMinimum>({ rule: null, checks: [] });
  const cycle = set ? cardCycle(today(), a.statement_day!, a.due_day!, !!minimum.mondays) : null;
  const [plans, setPlans] = useState<CardPlan[]>([]);
  const [plansAgain, setPlansAgain] = useState(0);
  const [transfers, setTransfers] = useState<CardTransfer[]>([]);
  const [checking, setChecking] = useState(false);
  const loadMinimum = () => loadMinimums().then((m) => setMinimum(m.get(a.id) ?? { rule: null, checks: [] }));
  useEffect(() => {
    loadMinimum();
    loadPlans().then((ps) => setPlans(ps.filter((p) => p.accountId === a.id))).catch(() => {});
    loadTransfers().then((l) => setTransfers(l.filter((x) => x.toAccountId === a.id && !x.closedOn))).catch(() => {});
  }, [a.id]);
  useEffect(() => { if (plansAgain) loadPlans().then((ps) => setPlans(ps.filter((p) => p.accountId === a.id))).catch(() => {}); }, [plansAgain]);
  const tr = cycle ? transfersOnStatement(transfers, owed, cycle.lastClose, today()) : null;
  // With the dates statements go by (a bank may put the closing day's purchases on the next statement).
  const view = onStatementDays(a.statement_day, minimum, txns, plans);
  const statementWith = (v: typeof view, stated = statedBalance(minimum.checks, cycle!.lastClose)) => cardStatement(bankOwed, v.txns, cycle!.lastClose, cycle!.cycleDays, a.apr ?? null, v.plans, tr!, minimum.rule ?? undefined, cycle!.prevClose, stated, a.kind === 'manual');
  const st = cycle ? statementWith(view) : null;
  // Worked out both ways (without a figure entered), to tell from a statement you check which way this bank does it.
  const worked = cycle ? statementWith(view, null) : null;
  const other = cycle ? statementWith(onStatementDays(a.statement_day, minimum, txns, plans, !minimum.closeDayNext), null) : null;
  // What the left-to-pay is made of: payment plan instalments billed on this statement, and an estimate of
  // the minimum (on the whole statement, balance transfers included), less what's been paid since.
  const prevClose = cycle ? cycle.prevClose : null;
  // The instalments as the bank bills them (a plan's one-time fee is a charge of its own, with the interest and fees).
  const billed = cycle ? plansOnStatement(view.plans, prevClose!, cycle.lastClose, view.txns) : null;
  const onPlans = billed?.instalments ?? 0;
  const minLeft = st?.minimumLeft ?? 0;
  const offBalance = a.off_balance ?? 0;
  return (
    <>
      <Section t={t} title="Utilisation">
        {u == null ? <Text style={{ color: t.muted }}>Add the card's limit in Details to see how much of it you're using.</Text> : (
          <>
            <View style={styles.between}>
              <Text style={{ color: u > 0.7 ? t.danger : t.text, fontWeight: '700' }}>{Math.round(u * 100)}% used{u > 0.7 ? ' · high' : u > 0.3 ? ' · above 30%' : ''}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{money0(owed)} of {money0(a.credit_limit!)} · {money0(a.credit_limit! - owed)} available</Text>
            </View>
            <Bar value={owed} max={a.credit_limit!} color={u > 0.7 ? t.danger : u > 0.3 ? t.series2 : t.accent} />
            <Text style={{ color: t.muted, fontSize: 12 }}>Under 30% is generally better for your credit score.</Text>
          </>
        )}
      </Section>
      {offBalance > 0.005 && <Text style={{ color: t.muted, fontSize: 13 }}>Owed in all, with {formatMoney(offBalance)} still to come on payment plans the bank shows apart from its balance of {formatMoney(-bankBalance(a))}.</Text>}
      <Section t={t} title="Statement">
        {!cycle || !st ? (
          <Pressable onPress={onSetUp}><Text style={{ color: t.accent }}>Set the statement closing day, due day and interest rate in Details to see what's due and what interest would cost.</Text></Pressable>
        ) : (
          <>
            <View style={styles.tiles}>
              <Tile t={t} label="Left to pay" value={formatMoney(st.leftToPay)} warn={st.leftToPay > 0 && cycle.daysToDue <= 3} lines={3}
                sub={st.leftToPay > 0
                  ? [`by ${shortDate(cycle.due)} (${cycle.daysToDue < 0 ? `${-cycle.daysToDue}d ago` : `in ${cycle.daysToDue}d`})`,
                      onPlans > 0.005 ? `incl. ${formatMoney(onPlans)} on payment plans` : '',
                      // All of the statement is on a promo balance transfer (or a plan): only the minimum is due.
                      (st.statementLeft ?? st.leftToPay) > 0.005 ? `minimum ≈ ${formatMoney(minLeft)}` : 'the minimum; the rest is on a balance transfer'].filter(Boolean).join('\n')
                  : 'statement paid'} />
              <Tile t={t} label="Last statement" value={formatMoney(st.statementOwed)} sub={`closed ${shortDate(cycle.lastClose)} · paid ${money0(st.paidSince)}${statedBalance(minimum.checks, cycle.lastClose) != null ? ' · as entered' : ''}`} />
              <Tile t={t} label="This cycle" value={formatMoney(st.spentThisCycle)} sub={`closes ${shortDate(cycle.nextClose)}`} />
            </View>
            {st.interestIfUnpaid != null ? (
              <Text style={{ color: (st.statementLeft ?? 0) > 0 ? t.text : t.muted, fontSize: 13 }}>
                {(st.statementLeft ?? 0) > 0
                  ? <>If the {formatMoney(st.statementLeft!)} isn't paid by {shortDate(cycle.due)}, expect about <Text style={{ fontWeight: '700' }}>{formatMoney(st.interestIfUnpaid)}</Text> interest next statement (at {a.apr}%).</>
                  : `Nothing owing from the last statement, so no interest so far this cycle.`}
              </Text>
            ) : <Pressable onPress={onSetUp}><Text style={{ color: t.accent, fontSize: 13 }}>Add the interest rate in Details for an interest estimate.</Text></Pressable>}
            <Text style={{ color: t.muted, fontSize: 12 }}>Estimate: daily interest on what's left plus about half of this cycle's spending, for one cycle. Your statement is the final word.</Text>
            <MinimumLine t={t} had={minimum} onCheck={() => setChecking(true)} />
            {checking && <MinimumCheckSheet t={t} accountId={a.id} had={minimum} onClose={() => setChecking(false)} onSaved={loadMinimum}
              initial={{ close: cycle.lastClose, balance: st.balanceAtClose ?? st.statementOwed + (tr?.held ?? 0), charges: statementCharges(view.txns, prevClose!, cycle.lastClose) + (billed?.fees ?? 0), plans: billed?.instalments ?? 0 }}
              closeDay={{ on: !!minimum.closeDayNext, statementDay: a.statement_day!, now: worked ? [worked.balanceAtClose, worked.statementOwed] : [], other: other ? [other.balanceAtClose, other.statementOwed] : [] }} />}
          </>
        )}
      </Section>
      {accounts && <PlansCard t={t} plans={plans} accounts={accounts} accountId={a.id} view={{ sort: 'next' }} onChanged={() => setPlansAgain((n) => n + 1)} />}
    </>
  );
}

/** Cash accounts: cash flow and what the planner has coming up. */
function CashBlock({ t, a, txns, onClose, onMonth }: { t: Theme; a: Account; txns: Txn[]; onClose: () => void; onMonth: (month: string) => void }) {
  const now = today();
  const flow = monthlyFlow(txns, now, 6);
  const thisMonth = flow[flow.length - 1];
  const max = Math.max(1, ...flow.flatMap((f) => [f.in, f.out]));
  const [coming, setComing] = useState<{ date: string; description: string; amount: number; balance: number }[] | null>(null);
  useEffect(() => {
    (async () => {
      const end = addDays(now, 30);
      const [rec, ent] = await Promise.all([loadRecurring(), loadEntries(addDays(now, -31), addDays(end, 31))]);
      let bal = signedBalance(a);
      setComing(expandPlan(rec, ent, addDays(now, 1), end).filter((p) => p.accountId === a.id)
        .map((p) => { bal += p.amount; return { date: p.date, description: p.description, amount: p.amount, balance: bal }; }));
    })();
  }, [a.id]);
  const lowest = coming?.length ? coming.reduce((m, c) => (c.balance < m.balance ? c : m)) : null;
  return (
    <>
      <Section t={t} title={`Cash flow · ${monthName(thisMonth.month)}`}>
        <View style={styles.tiles}>
          <Tile t={t} label="In" value={money0(thisMonth.in)} />
          <Tile t={t} label="Out" value={money0(thisMonth.out)} />
          <Tile t={t} label="Net" value={`${thisMonth.in - thisMonth.out < 0 ? '−' : '+'}${money0(Math.abs(thisMonth.in - thisMonth.out))}`} warn={thisMonth.in - thisMonth.out < 0} />
        </View>
        <View style={[styles.between, { justifyContent: 'flex-start', gap: 12 }]}>
          <Legend t={t} color={t.series1} label="In" /><Legend t={t} color={t.series2} label="Out" />
        </View>
        {flow.map((f) => (
          <Pressable key={f.month} onPress={() => onMonth(f.month)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text style={{ color: t.muted, width: 32, fontSize: 12 }}>{monthName(f.month, false).slice(0, 3)}</Text>
            <View style={{ flex: 1, gap: 2 }}>
              <Bar value={f.in} max={max} color={t.series1} height={5} />
              <Bar value={f.out} max={max} color={t.series2} height={5} />
            </View>
            <Text style={{ color: f.in - f.out < 0 ? t.danger : t.muted, width: 64, textAlign: 'right', fontSize: 12, fontVariant: ['tabular-nums'] }}>
              {f.in - f.out < 0 ? '−' : '+'}{money0(Math.abs(f.in - f.out))}
            </Text>
          </Pressable>
        ))}
      </Section>
      <Section t={t} title="Coming up (next 30 days)">
        {coming == null ? <Text style={{ color: t.muted }}>Loading…</Text> : !coming.length ? (
          <Text style={{ color: t.muted }}>Nothing planned from this account. Add bills under Bills & income, or plan entries in the Planner.</Text>
        ) : (
          <>
            {lowest && (
              <Text style={{ color: lowest.balance < Number(a.plan_buffer ?? 0) ? t.danger : t.text, fontSize: 13 }}>
                Lowest point: {formatMoney(lowest.balance)} on {shortDate(lowest.date)}{lowest.balance < Number(a.plan_buffer ?? 0) ? ` (below your ${money0(Number(a.plan_buffer))} buffer)` : ''}
              </Text>
            )}
            {coming.slice(0, 8).map((c, i) => (
              <View key={i} style={[styles.between, { paddingVertical: 2 }]}>
                <Text style={{ color: t.muted, width: 48, fontSize: 12 }}>{shortDate(c.date)}</Text>
                <Text style={{ color: t.text, flex: 1, fontSize: 13 }} numberOfLines={1}>{c.description}</Text>
                <Text style={{ color: c.amount > 0 ? t.positive : t.text, fontSize: 13, fontVariant: ['tabular-nums'] }}>{formatMoney(c.amount)}</Text>
                <Text style={{ color: c.balance < 0 ? t.danger : t.muted, width: 80, textAlign: 'right', fontSize: 12, fontVariant: ['tabular-nums'] }}>{formatMoney(c.balance)}</Text>
              </View>
            ))}
            <Pressable onPress={() => { onClose(); afterClose(() => router.navigate('/planner')); }}><Text style={{ color: t.accent, fontSize: 13 }}>Open the Planner</Text></Pressable>
          </>
        )}
      </Section>
    </>
  );
}

const Legend = ({ t, color, label }: { t: Theme; color: string; label: string }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
    <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: color }} /><Text style={{ color: t.muted, fontSize: 12 }}>{label}</Text>
  </View>
);

// ───────────────────────── details ─────────────────────────
function DetailsTab({ t, account, accounts, onChanged, onClose }: { t: Theme; account: Account; accounts: Account[]; onChanged: () => void; onClose: () => void }) {
  const [name, setName] = useState(account.name);
  const [balance, setBalance] = useState('');
  const [card, setCard] = useState({
    credit_limit: account.credit_limit != null ? String(account.credit_limit) : '',
    statement_day: account.statement_day ? String(account.statement_day) : '',
    due_day: account.due_day ? String(account.due_day) : '',
    apr: account.apr != null ? String(account.apr) : '',
  });
  const [mergeTarget, setMergeTarget] = useState<string | null>(null);
  const [confirm, confirmUi] = useConfirm();
  // A manual account and everything in it. (What else pointed at it is removed or cleared by the database.)
  const askDelete = async () => {
    const { count } = await supabase.from('transactions').select('id', { count: 'exact', head: true }).eq('account_id', account.id);
    confirm({
      title: `Delete ${account.name}?`, action: 'Delete',
      message: count ? `The account and its ${count} transaction${count === 1 ? '' : 's'} are deleted, with their splits and payment plans. Receipts attached to them go back to the inbox.` : 'The account is deleted. It has no transactions.',
      run: async () => {
        setBusy(true);
        const { error } = await supabase.from('accounts').delete().eq('id', account.id);
        setBusy(false);
        if (error) { setMsg(error.message); return; }
        toast(`${account.name} deleted`);
        onClose(); onChanged();
      },
    });
  };
  // Some banks (TD) close on the Monday when the closing day falls on a weekend; read with the card's minimum rule.
  const [mondays, setMondays] = useState(false);
  const [closeNext, setCloseNext] = useState(false);
  useEffect(() => { if (account.type === 'credit') loadMinimums().then((m) => { setMondays(!!m.get(account.id)?.mondays); setCloseNext(!!m.get(account.id)?.closeDayNext); }); }, [account.id]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [payMatch, setPayMatch] = useState(account.loan_payment_match ?? '');
  const [payFrom, setPayFrom] = useState<string | null>(account.loan_paying_account_id ?? null);
  const [icon, setIcon] = useState(account.icon ?? '');
  const [picError, setPicError] = useState('');
  const lv = useLogoVersion();
  const owed = account.type === 'credit' || account.type === 'loan';
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];

  // `key` names the button that saved, so it can show "Saved ✓" for a moment.
  const [flash, setFlash] = useState<string | null>(null);
  const done = (key: string) => { setFlash(key); setTimeout(() => setFlash((f) => (f === key ? null : f)), 2500); };
  const save = async (patch: Record<string, unknown>, note = 'Saved.', key = 'other') => {
    const { error } = await supabase.from('accounts').update(patch).eq('id', account.id);
    setMsg(error ? error.message : note);
    if (!error) { done(key); onChanged(); }
  };
  const label = (key: string, title: string) => (flash === key ? 'Saved ✓' : title);
  const saveBalance = async () => {
    const v = Number(balance.replace(/[$,\s]/g, ''));
    if (!balance.trim() || isNaN(v)) return;
    const { error } = await supabase.rpc('set_balance_today', { p_account: account.id, p_balance: owed ? -Math.abs(v) : v });
    setMsg(error ? error.message : 'Balance updated.'); setBalance('');
    if (!error) { done('balance'); onChanged(); }
  };
  const saveCard = () => {
    const num = (s: string) => (s.trim() ? Number(s.replace(/[$,%\s]/g, '')) : null);
    const day = (s: string) => { const n = num(s); return n && n >= 1 && n <= 31 ? Math.round(n) : null; };
    save({ credit_limit: num(card.credit_limit), statement_day: day(card.statement_day), due_day: day(card.due_day), apr: num(card.apr) }, 'Card details saved.', 'card');
  };
  const merge = async () => {
    if (!mergeTarget) return;
    setBusy(true);
    try {
      const r = await mergeAccounts(account.id, mergeTarget);
      setMsg(`Merged: ${r.linked} matched, ${r.split} rebuilt as splits, ${r.moved} older moved over.`);
      onChanged(); onClose();
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Field t={t} label="Icon and display name">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <EmojiField value={icon} onChange={setIcon} placeholder={accountIcon(account.type, null)} />
          <TextInput value={name} onChangeText={setName} style={[input, { flex: 1 }]} />
          <Button title={label('name', 'Save')} kind="plain" disabled={flash !== 'name' && (!name.trim() || (name === account.name && icon === (account.icon ?? '')))} onPress={() => save({ name: name.trim(), icon: icon || null }, 'Saved.', 'name')} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 }}>
          <Logo size={40} name={account.name} uri={customPicture(`account:${account.id}`, lv) ?? (account.icon ? null : bankLogo(account.name, lv))} emoji={accountIcon(account.type, account.icon)} />
          <Button kind="plain" title={customPicture(`account:${account.id}`, lv) ? 'Replace picture' : 'Upload a picture'} style={{ flex: 1 }}
            onPress={async () => { try { const img = await pickPicture(); if (img) await savePicture(`account:${account.id}`, img); } catch (e) { setPicError(e instanceof Error ? e.message : String(e)); } }} />
          {!!customPicture(`account:${account.id}`, lv) && <Button kind="danger" title="Remove" onPress={() => savePicture(`account:${account.id}`, null).catch(() => {})} />}
        </View>
        {!!customPicture(`account:${account.id}`, lv) && (
            <Pressable onPress={() => setPictureFill(`account:${account.id}`, !fillsCircle(customPicture(`account:${account.id}`, lv)!, lv)).catch(() => {})} accessibilityRole="checkbox" accessibilityState={{ checked: fillsCircle(customPicture(`account:${account.id}`, lv)!, lv) }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 }}>
              <Ionicons name={fillsCircle(customPicture(`account:${account.id}`, lv)!, lv) ? 'checkbox' : 'square-outline'} size={22} color={fillsCircle(customPicture(`account:${account.id}`, lv)!, lv) ? t.accent : t.muted} />
              <Text style={{ color: t.text }}>Fill the circle</Text>
              <Text style={{ color: t.muted, fontSize: 12, flex: 1 }} numberOfLines={1}>off shows the whole picture</Text>
            </Pressable>
          )}
        <Text style={{ color: picError ? t.danger : t.muted, fontSize: 12 }}>{picError || `A picture replaces the emoji. ${PICTURE_HINT}`}</Text>
        {!!account.official_name && account.official_name !== account.name && <Text style={{ color: t.muted, fontSize: 12 }}>The bank calls it {account.official_name}</Text>}
      </Field>

      <Field t={t} label="Status">
        <Text style={{ color: t.text }}>{statusLine(account)}</Text>
        {account.balance_updated_at && <Text style={{ color: t.muted, fontSize: 12 }}>Balance as of {new Date(account.balance_updated_at).toLocaleString()}</Text>}
      </Field>

      {account.kind === 'manual' && (
        <Field t={t} label={owed ? 'Amount owing today' : 'Balance today'}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TextInput value={balance} onChangeText={setBalance} keyboardType="decimal-pad" placeholder={account.current_balance == null ? '' : String(Math.abs(Number(account.current_balance)))}
              placeholderTextColor={t.muted} onSubmitEditing={saveBalance} style={[input, { flex: 1 }]} />
            <Button title={label('balance', 'Update')} kind="plain" disabled={flash !== 'balance' && !balance.trim()} onPress={saveBalance} />
          </View>
          <Text style={{ color: t.muted, fontSize: 12 }}>After this, new transactions keep the balance current on their own.</Text>
        </Field>
      )}

      {account.type === 'loan' && (
        <Field t={t} label="Payments and interest">
          <Text style={{ color: t.muted, fontSize: 12 }}>
            Payments to this loan are copied from the account that pays it: debits whose description contains the text below.
            {account.kind === 'plaid' ? ' Interest is logged when the bank’s balance drops after a payment.' : ' (Interest is logged automatically for connected loans only.)'}
          </Text>
          <TextInput value={payMatch} onChangeText={setPayMatch} autoCapitalize="characters" placeholder="e.g. TD ON-LINE LOANS" placeholderTextColor={t.muted} style={input} />
          <View style={styles.chips}>
            <Chip label="Any account" on={!payFrom} onPress={() => setPayFrom(null)} />
            {accounts.filter((a) => a.type === 'depository').map((a) => <Chip key={a.id} label={a.name} on={payFrom === a.id} onPress={() => setPayFrom(a.id)} />)}
          </View>
          <Button title={label('loan', 'Save')} kind="plain" onPress={() => save({ loan_payment_match: payMatch.trim() || null, loan_paying_account_id: payFrom }, 'Saved. Payments are copied on the next sync.', 'loan')} />
          {account.loan_last_balance_date && (
            <Text style={{ color: t.muted, fontSize: 12 }}>Interest last worked out on {shortDate(account.loan_last_balance_date)} at {formatMoney(Number(account.loan_last_balance))} owing.</Text>
          )}
        </Field>
      )}

      {account.type === 'credit' && (
        <Field t={t} label="Card details">
          <View style={styles.grid}>
            <Small t={t} label="Credit limit $" value={card.credit_limit} onChange={(v) => setCard({ ...card, credit_limit: v })} />
            <Small t={t} label="Interest rate %" value={card.apr} onChange={(v) => setCard({ ...card, apr: v })} />
            <Small t={t} label="Statement closes on day" value={card.statement_day} onChange={(v) => setCard({ ...card, statement_day: v })} />
            <Small t={t} label="Payment due on day" value={card.due_day} onChange={(v) => setCard({ ...card, due_day: v })} />
          </View>
          <View style={styles.between}>
            <Text style={{ color: t.text, flex: 1, fontSize: 14 }}>When that day is a Saturday or Sunday, the statement closes on the Monday</Text>
            <Switch value={mondays} onValueChange={(v) => { setMondays(v); save({ close_weekend_monday: v }, v ? 'Weekend closes move to the Monday.' : 'Statements close on the day itself.', 'weekend'); }} accessibilityLabel="Weekend closes move to the Monday" />
          </View>
          <View style={styles.between}>
            <Text style={{ color: t.text, flex: 1, fontSize: 14 }}>Purchases dated on the closing day go on the next statement</Text>
            <Switch value={closeNext} accessibilityLabel="Purchases on the closing day go on the next statement" onValueChange={async (v) => {
              setCloseNext(v);
              try {
                await setCloseDayNext(account.id, account.statement_day, mondays, v);
                toast(v ? 'The closing day’s purchases now go on the next statement.' : 'The closing day’s purchases now go on that day’s statement.');
                onChanged();
              } catch (e) { setCloseNext(!v); toast(e instanceof Error ? e.message : String(e), { error: true }); }
            }} />
          </View>
          <Text style={{ color: t.muted, fontSize: 12 }}>Some banks (MBNA, for one) put what's dated on the closing day on the next statement. Checking a statement against the bank sets this for you when it explains the difference.</Text>
          <Button title={label('card', 'Save card details')} kind="plain" onPress={saveCard} />
          <Text style={{ color: t.muted, fontSize: 12 }}>The limit fills in from the bank when it reports one. Days are days of the month (e.g. 20 and 10).</Text>
        </Field>
      )}

      {account.type === 'credit' && (
        <Field t={t} label="Budget paying down debt">
          <CardDebtField t={t} account={account} input={input} onChanged={onChanged} />
        </Field>
      )}

      {account.type === 'depository' && (
        <Field t={t} label="Weekly planner">
          <View style={styles.between}>
            <Text style={{ color: t.text, flex: 1 }}>Plan bills from this account</Text>
            <Switch value={!!account.plan_include} onValueChange={(v) => save({ plan_include: v })} />
          </View>
          {account.plan_include && (
            <View style={styles.between}>
              <Text style={{ color: t.text, flex: 1 }}>Warn below</Text>
              <TextInput defaultValue={String(account.plan_buffer ?? 0)} keyboardType="decimal-pad"
                onEndEditing={(e) => save({ plan_buffer: Number(e.nativeEvent.text) || 0 })}
                onBlur={(e: any) => { const v = Number(e?.target?.value); if (!isNaN(v)) save({ plan_buffer: v }); }}
                style={[input, { width: 100, textAlign: 'right' }]} />
            </View>
          )}
        </Field>
      )}

      {(account.kind === 'manual' || account.type === 'depository' || account.type === 'credit' || account.csv_reminder) && (
        <Field t={t} label="Import reminder">
          <View style={styles.between}>
            <Text style={{ color: t.text, flex: 1 }}>
              {account.kind === 'manual' ? 'Remind me to import a CSV at each bank sync time' : "Remind me to import a CSV when this account's sync fails"}
            </Text>
            <Switch value={csvReminderOn(account.type, account.csv_reminder)} onValueChange={(v) => save({ csv_reminder: v }, v ? 'Reminders on.' : 'Reminders off.')} />
          </View>
        </Field>
      )}

      <Field t={t} label="Visibility">
        <View style={styles.between}>
          <Text style={{ color: t.text, flex: 1 }}>Hide this account (history stays in reports)</Text>
          <Switch value={account.is_hidden} onValueChange={(v) => save({ is_hidden: v }, v ? 'Hidden.' : 'Shown.')} />
        </View>
      </Field>

      {account.kind === 'manual' && accounts.some((a) => a.kind === 'plaid') && (
        <Field t={t} label="Merge into a connected account">
          <Text style={{ color: t.muted, fontSize: 12 }}>For when this card or account is now linked to the bank. Matching transactions are combined, older ones move over.</Text>
          <View style={styles.chips}>
            {accounts.filter((a) => a.kind === 'plaid').sort((a, b) => Number(b.type === account.type) - Number(a.type === account.type)).map((a) => (
              <Chip key={a.id} label={`${a.name}${a.mask ? ` ••${a.mask}` : ''}`} on={mergeTarget === a.id} onPress={() => setMergeTarget(mergeTarget === a.id ? null : a.id)} />
            ))}
          </View>
          {mergeTarget && <Button kind="danger" busy={busy} onPress={merge} title={`Merge into ${accounts.find((a) => a.id === mergeTarget)?.name} (can't be undone)`} />}
        </Field>
      )}
      <Field t={t} label="Delete">
        {account.kind === 'manual' ? (
          <>
            <Text style={{ color: t.muted, fontSize: 12 }}>Removes the account and every transaction in it (an import into the wrong account, or one you no longer want). Bills and plans that used it stay, without an account.</Text>
            <Button title="Delete this account" kind="danger" busy={busy} onPress={askDelete} />
          </>
        ) : (
          <Text style={{ color: t.muted, fontSize: 12 }}>This account comes from the bank, so it would come back at the next sync. Hide it instead, or remove the bank in Settings → Banks (once every account there is closed).</Text>
        )}
      </Field>
      {!!msg && <Text style={{ color: t.muted }}>{msg}</Text>}
      {confirmUi}
    </ScrollView>
  );
}

const Field = ({ t, label, children }: { t: Theme; label: string; children: React.ReactNode }) => (
  <View style={{ gap: 6 }}>
    <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</Text>
    {children}
  </View>
);

const Small = ({ t, label, value, onChange }: { t: Theme; label: string; value: string; onChange: (v: string) => void }) => (
  <View style={{ flexBasis: '47%', flexGrow: 1, gap: 4 }}>
    <Text style={{ color: t.muted, fontSize: 12 }}>{label}</Text>
    <TextInput value={value} onChangeText={onChange} keyboardType="decimal-pad" style={[styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }]} />
  </View>
);

/** Weekly balance as a line. Hover or tap reads out a week; with `onPick`, a second tap opens that week's transactions. */
export function BalanceChart({ t, points, title, onPick, height = 110, owed }: { owed?: boolean; height?: number; t: Theme; points: { date: string; balance: number }[]; title?: string; onPick?: (from: string, to: string) => void }) {
  if (!points.length) return null;
  // Debts are drawn as the amount owed, so paying one down makes the line go down.
  const val = (b: number) => (owed ? -b : b);
  const last = points[points.length - 1];
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.between}>
        <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 }}>{title ?? (owed ? 'OWED, PAST YEAR' : 'BALANCE, PAST YEAR')}</Text>
        <Text style={{ color: t.text, fontSize: 12, fontVariant: ['tabular-nums'] }}>now {formatMoney(val(last.balance))}</Text>
      </View>
      <LineChart t={t} height={height} labels={points.map((p) => shortDate(p.date))} series={[{ name: owed ? 'Owed' : 'Balance', values: points.map((p) => val(p.balance)) }]} format={money0}
        onPick={onPick ? (i) => onPick(i > 0 ? addDays(points[i - 1].date, 1) : addDays(points[i].date, -6), points[i].date) : undefined} />
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  page: { paddingHorizontal: 16, paddingBottom: 40, gap: 16 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { flexGrow: 1, flexBasis: '30%', minWidth: 90, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 6 },
  chart: { flex: 1, height: 100, flexDirection: 'row', alignItems: 'flex-end', borderBottomWidth: 1 },
  txn: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
});

