// Money owed (IDEA-9): everyone who owes you or whom you owe, and for each person their history with a running
// balance, their e-Transfer names (transactions with one are suggested as theirs, to add in a tap), and renaming
// (to a name already used, the two become one). Lines are filed from a transaction, or added here.
import { categoryIcon, formatMoney, parseMoney, shortDate, toIsoDate } from '@budget-app/core';
import { DateField } from '@/components/DateField';
import { today } from '@/lib/plan';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Field, Sheet } from '@/components/Forms';
import { SinglePicker } from '@/components/Picker';
import { EmptyState } from '@/components/States';
import { Tile } from '@/components/Tile';
import { TransactionEditor } from '@/components/TransactionEditor';
import { Button, Card, Chip, Fab } from '@/components/ui';
import { Logo } from '@/components/Logo';
import { PICTURE_HINT, pickPicture } from '@/lib/imageUpload';
import { forgetKnown, knownMerchants } from '@/lib/known';
import { customPicture, fillsCircle, merchantLogo, movePicture, savePicture, setPictureFill, useLogoVersion } from '@/lib/logos';
import { fileOwed, undoWriteOff, writeOff, writeOffAccount, loadOwed, loadPeople, personLines, personRecord, renamePerson, savePerson, suggestionsFor, type IouPerson, type Owed, type OwedLine, type Suggestion } from '@/lib/iou';
import { PAGE_MAX, UNDER_BAR } from '@/lib/layout';
import { usePullRefresh } from '@/lib/pullRefresh';
import { supabase } from '@/lib/supabase';
import { useTheme, type Theme } from '@/lib/theme';
import { toast } from '@/lib/toast';

/** A person's picture is kept like a merchant's, under "person:<name>". */
const picKey = (name: string) => `person:${name}`;
const owesText = (b: number) => (Math.abs(b) < 0.01 ? 'settled' : b > 0 ? `owes you ${formatMoney(b)}` : `you owe ${formatMoney(-b)}`);

export default function OwedPage() {
  const t = useTheme();
  const lv = useLogoVersion();
  const params = useLocalSearchParams<{ person?: string }>();
  const [owed, setOwed] = useState<Owed[] | null>(null);
  const [people, setPeople] = useState<IouPerson[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setLoading(true);
    try { const [o, p] = await Promise.all([loadOwed(), loadPeople()]); setOwed(o); setPeople(p); setError(''); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); setOwed([]); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { load(); }, [load]));
  usePullRefresh(load);
  useEffect(() => { if (params.person) setOpen(String(params.person)); }, [params.person]);

  // Everyone: with lines (from loadOwed), and saved people with none yet.
  const rows = useMemo(() => {
    const list = [...(owed ?? [])];
    for (const p of people) if (!list.some((o) => o.person === p.name)) list.push({ person: p.name, balance: 0, count: 0, first: '', last: '', ids: [], writtenOff: 0 });
    return list;
  }, [owed, people]);
  const active = rows.filter((o) => Math.abs(o.balance) >= 0.01), settled = rows.filter((o) => Math.abs(o.balance) < 0.01);
  const toYou = active.filter((o) => o.balance > 0).reduce((s, o) => s + o.balance, 0), fromYou = -active.filter((o) => o.balance < 0).reduce((s, o) => s + o.balance, 0);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}>
        {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
        {owed && !rows.length && !error && (
          <EmptyState icon="people-outline" title="No one yet" text="Add someone, give them the name their e-Transfers come under, and their transactions are suggested for you to add. Or open a transaction and put a name under “Money owed”."
            action="Add a person" onAction={() => setAdding(true)} />
        )}
        {rows.length > 0 && (
          <View style={styles.tiles}>
            <Tile t={t} label="Owed to you" value={formatMoney(toYou)} sub={`${active.filter((o) => o.balance > 0).length} people`} />
            <Tile t={t} label="You owe" value={formatMoney(fromYou)} sub={`${active.filter((o) => o.balance < 0).length} people`} color={fromYou >= 0.01 ? t.danger : undefined} />
            {rows.some((o) => o.writtenOff > 0) && (
              <Tile t={t} label="Written off" value={formatMoney(rows.reduce((x, o) => x + o.writtenOff, 0))} sub="counted as your spending" />
            )}
          </View>
        )}
        {[...active, ...settled].map((o) => (
          <Pressable key={o.person} onPress={() => setOpen(o.person)} style={({ hovered }: any) => hovered && { opacity: 0.8 }}>
            <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Logo uri={customPicture(picKey(o.person), lv)} name={o.person} size={36} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={styles.between}>
                  <Text style={{ color: t.text, fontWeight: '600', flex: 1 }} numberOfLines={1}>{o.person}</Text>
                  <Text style={{ color: o.balance < -0.004 ? t.danger : Math.abs(o.balance) < 0.01 ? t.muted : t.text, fontVariant: ['tabular-nums'] }}>{owesText(o.balance)}</Text>
                </View>
                <Text style={{ color: t.muted, fontSize: 12 }}>{o.count ? `${o.count} ${o.count === 1 ? 'line' : 'lines'} · last ${shortDate(o.last)} ${o.last.slice(0, 4)}` : 'No lines yet'}{o.writtenOff > 0 ? ` · ${formatMoney(o.writtenOff)} written off` : ''}</Text>
              </View>
            </Card>
          </Pressable>
        ))}
      </ScrollView>
      <Fab label="Add a person" onPress={() => setAdding(true)} />
      {open && <PersonSheet t={t} name={open} names={rows.map((r) => r.person)} onRenamed={(n) => { setOpen(n); load(); }} onChanged={load} onClose={() => setOpen(null)} />}
      {adding && <AddPerson t={t} onClose={() => setAdding(false)} onAdded={(n) => { setAdding(false); load(); setOpen(n); }} />}
    </View>
  );
}

function AddPerson({ t, onClose, onAdded }: { t: Theme; onClose: () => void; onAdded: (name: string) => void }) {
  const [name, setName] = useState('');
  const [match, setMatch] = useState('');
  const [error, setError] = useState('');
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];
  const save = async () => {
    if (!name.trim()) { setError('Give them a name.'); return; }
    try {
      const p = await personRecord(name.trim());
      if (match.trim()) await savePerson(p, { matches: [...new Set([...p.matches, match.trim()])] });
      forgetKnown(); onAdded(p.name);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  return (
    <Sheet title="Add a person" dirty={!!name.trim()} onClose={onClose} footer={<Button title="Add" onPress={save} />}>
      <Field t={t} label="Name"><TextInput value={name} onChangeText={setName} placeholder="e.g. Sam" placeholderTextColor={t.muted} style={input} autoFocus /></Field>
      <Field t={t} label="Their e-Transfer name (optional)" hint="As it shows on your bank's transactions, e.g. SAM LEE. Their transactions are then suggested for you to add.">
        <TextInput value={match} onChangeText={setMatch} placeholder="As the bank shows it" placeholderTextColor={t.muted} style={input} autoCapitalize="characters" />
      </Field>
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
    </Sheet>
  );
}

function PersonSheet({ t, name, names, onRenamed, onChanged, onClose }: { t: Theme; name: string; names: string[]; onRenamed: (name: string) => void; onChanged: () => void; onClose: () => void }) {
  const [person, setPerson] = useState<IouPerson | null>(null);
  const [lines, setLines] = useState<OwedLine[] | null>(null);
  const [sugg, setSugg] = useState<Suggestion[]>([]);
  const [newName, setNewName] = useState(name);
  const [match, setMatch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [recent, setRecent] = useState<{ id: string; label: string; detail: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];
  const lv = useLogoVersion();
  const [merchants, setMerchants] = useState<{ id: string; label: string; icon: React.ReactNode }[] | null>(null);
  const pic = customPicture(picKey(name), lv);
  // Merchants with a picture (yours or their site's), to use one for this person.
  const openMerchants = async () => {
    const names = await knownMerchants();
    setMerchants(names.map((m) => ({ m, uri: merchantLogo(m, lv) })).filter((x) => !!x.uri).slice(0, 400)
      .map((x) => ({ id: x.m, label: x.m, icon: <Logo uri={x.uri} name={x.m} size={24} /> })));
  };

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const p = await personRecord(name);
        const [l, s] = await Promise.all([personLines(name), suggestionsFor(p)]);
        if (live) { setPerson(p); setLines(l); setSugg(s); setError(''); }
      } catch (e) { if (live) { setError(e instanceof Error ? e.message : String(e)); setLines([]); } }
    })();
    return () => { live = false; };
  }, [name, again]);
  const reload = () => { setAgain((n) => n + 1); onChanged(); };

  const run = async (what: () => Promise<void>, done?: string) => {
    setBusy(true); setError('');
    try { await what(); if (done) toast(done); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  const rename = () => run(async () => {
    const to = newName.trim();
    if (!to || to === name) return;
    await renamePerson(name, to); await movePicture(picKey(name), picKey(to)).catch(() => {}); forgetKnown(); onRenamed(to);
  }, names.includes(newName.trim()) && newName.trim() !== name ? `Merged into ${newName.trim()}` : 'Renamed');
  const setMatches = (m: string[]) => run(async () => { await savePerson(person!, { matches: m }); reload(); });
  const add = (id: string) => run(async () => { await fileOwed(id, name); reload(); }, 'Added');
  const notTheirs = (id: string) => run(async () => { await savePerson(person!, { ignored: [...person!.ignored, id] }); reload(); });
  const openPicker = async () => {
    setPicking(true);
    const { data } = await supabase.from('transaction_list').select('id, date, amount, display_name, account_name, category_name, split_count').eq('pending', false).order('date', { ascending: false }).limit(400);
    setRecent(((data ?? []) as any[]).filter((r) => !(r.split_count > 0) && r.category_name !== 'Money owed')
      .map((r) => ({ id: r.id, label: `${shortDate(r.date)} · ${r.display_name}`, detail: `${formatMoney(Number(r.amount))}${r.account_name ? ` · ${r.account_name}` : ''}` })));
  };

  // Text their lines came in under (money in): likely e-Transfer names to add.
  const seen = useMemo(() => [...new Set((lines ?? []).filter((l) => l.amount > 0 && !l.split).map((l) => l.text.trim()).filter(Boolean))]
    .filter((x) => !person?.matches.some((m) => x.toLowerCase().includes(m.toLowerCase()))).slice(0, 6), [lines, person]);
  const balance = lines?.length ? lines[lines.length - 1].balance : 0;
  const writtenOff = (lines ?? []).filter((l) => l.writeOff).reduce((x, l) => x + l.amount, 0);
  const [writing, setWriting] = useState(false);
  const undo = (id: string) => run(async () => { await undoWriteOff(id); reload(); }, 'Write-off undone');

  return (
    <Sheet title={name} dirty={newName.trim() !== name || !!match.trim()} onClose={onClose}>
      <Text style={{ color: balance < -0.004 ? t.danger : t.text, fontSize: 20, fontWeight: '700' }}>{name} {owesText(balance)}</Text>
      {writtenOff > 0 && <Text style={{ color: t.muted }}>{formatMoney(writtenOff)} written off (counted as your spending)</Text>}
      {balance > 0.004 && <Button title="Won't be paid back" kind="plain" disabled={busy} onPress={() => setWriting(true)} />}
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}

      {sugg.length > 0 && (
        <Field t={t} label={`Might be ${name}'s`} hint="Transactions with one of their e-Transfer names. Add puts all of it under Money owed with them.">
          {sugg.slice(0, 20).map((s) => (
            <View key={s.id} style={[styles.line, { borderColor: t.line }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text }} numberOfLines={1}>{s.text}</Text>
                <Text style={{ color: t.muted, fontSize: 12 }}>{shortDate(s.date)} {s.date.slice(0, 4)}{s.account ? ` · ${s.account}` : ''}</Text>
              </View>
              <Text style={{ color: s.amount > 0 ? t.positive : t.text, fontVariant: ['tabular-nums'] }}>{formatMoney(s.amount)}</Text>
              <Chip label="Add" on onPress={() => add(s.id)} />
              <Chip label="Not theirs" onPress={() => notTheirs(s.id)} />
            </View>
          ))}
        </Field>
      )}

      <Field t={t} label="History" hint="Money you paid for them or lent them adds to what they owe; money they paid back takes away.">
        {lines == null ? <Text style={{ color: t.muted }}>Loading…</Text> : !lines.length ? <Text style={{ color: t.muted }}>No lines yet.</Text>
          : [...lines].reverse().map((l, i) => (
            <Pressable key={`${l.txnId}${i}`} onPress={() => setEditing(l.txnId)} style={({ hovered }: any) => [styles.line, { borderColor: t.line }, hovered && { opacity: 0.75 }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.text }} numberOfLines={1}>{l.writeOff ? 'Written off' : l.text}{l.split ? ' (their part)' : ''}</Text>
                <Text style={{ color: t.muted, fontSize: 12 }}>{shortDate(l.date)} {l.date.slice(0, 4)} · then {owesText(l.balance)}</Text>
              </View>
              <Text style={{ color: l.writeOff ? t.muted : l.owed < 0 ? t.positive : t.text, fontVariant: ['tabular-nums'] }}>{l.owed > 0 ? '+' : ''}{formatMoney(l.owed)}</Text>
              {l.writeOff && <Chip label="Undo" onPress={() => undo(l.txnId)} />}
            </Pressable>
          ))}
        <Button title="Add a transaction" kind="plain" disabled={busy} onPress={openPicker} />
      </Field>

      <Field t={t} label="Their e-Transfer names" hint="As your bank shows them (e.g. SAM LEE). Transactions with one are suggested above.">
        <View style={styles.chips}>
          {(person?.matches ?? []).map((m) => <Chip key={m} label={`${m}  ✕`} on onPress={() => setMatches(person!.matches.filter((x) => x !== m))} />)}
          {seen.map((x) => <Chip key={x} label={`+ ${x}`} onPress={() => setMatches([...(person?.matches ?? []), x])} />)}
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TextInput value={match} onChangeText={setMatch} placeholder="Add a name" placeholderTextColor={t.muted} style={[input, { flex: 1 }]} autoCapitalize="characters" />
          <Button title="Add" kind="plain" disabled={!match.trim() || !person} onPress={() => { setMatches([...new Set([...(person?.matches ?? []), match.trim()])]); setMatch(''); }} />
        </View>
      </Field>

      <Field t={t} label="Picture" hint={PICTURE_HINT}>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
          <Logo uri={pic} name={name} size={44} />
          <Button kind="plain" title={pic ? 'Replace' : 'Upload'} style={{ flex: 1 }}
            onPress={() => run(async () => { const img = await pickPicture(); if (img) await savePicture(picKey(name), img); })} />
          <Button kind="plain" title="Merchant's" style={{ flex: 1 }} onPress={openMerchants} />
          {!!pic && <Button kind="danger" title="Remove" onPress={() => run(() => savePicture(picKey(name), null))} />}
        </View>
        {!!pic && pic.startsWith('data:') && (
          <Pressable onPress={() => run(() => setPictureFill(picKey(name), !fillsCircle(pic, lv)))} style={{ paddingTop: 6 }}>
            <Text style={{ color: t.accent, fontSize: 13 }}>{fillsCircle(pic, lv) ? 'Fit it inside the circle' : 'Fill the circle'}</Text>
          </Pressable>
        )}
      </Field>

      <Field t={t} label="Name" hint="Changes it on every line. Give it a name someone else already has and the two become one.">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TextInput value={newName} onChangeText={setNewName} style={[input, { flex: 1 }]} accessibilityLabel="Name" />
          <Button title="Rename" kind="plain" disabled={busy || !newName.trim() || newName.trim() === name} onPress={rename} />
        </View>
      </Field>

      {writing && <WriteOffSheet t={t} person={name} owed={balance} onClose={() => setWriting(false)} onDone={() => { setWriting(false); reload(); }} />}
      <SinglePicker visible={!!merchants} title="Use a merchant's picture" placeholder="Search merchants" items={merchants ?? []} selected={null}
        onClose={() => setMerchants(null)} onPick={(m) => { setMerchants(null); const uri = merchantLogo(m, lv); if (uri) run(() => savePicture(picKey(name), uri)); }} />
      <SinglePicker visible={picking} title={`Add to ${name}`} placeholder="Search transactions" items={recent} selected={null}
        onClose={() => setPicking(false)} onPick={(id) => { setPicking(false); add(id); }} />
      {editing && (
        <Sheet title="Transaction" scroll={false} onClose={() => setEditing(null)}>
          <TransactionEditor key={editing} id={editing} onOpen={setEditing} onDone={() => { setEditing(null); reload(); }} />
        </Sheet>
      )}
    </Sheet>
  );
}

/** "Won't be paid back": how much, the spending category it counts under, and the date. */
function WriteOffSheet({ t, person, owed, onClose, onDone }: { t: Theme; person: string; owed: number; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState(owed.toFixed(2));
  const [date, setDate] = useState(today());
  const [note, setNote] = useState('');
  const [cats, setCats] = useState<{ id: string; name: string; icon: string | null; group_name: string | null }[]>([]);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = [styles.input, { color: t.text, borderColor: t.line, backgroundColor: t.card }];
  useEffect(() => {
    supabase.from('categories').select('id, name, icon, group_name, kind').eq('kind', 'expense').order('sort').then(({ data }) => {
      const list = (data ?? []) as any[];
      setCats(list);
      setCategoryId((c) => c ?? list.find((x) => /gift/i.test(x.name))?.id ?? null);
    });
  }, []);
  const cat = cats.find((c) => c.id === categoryId);
  const save = async () => {
    const a = parseMoney(amount), d = toIsoDate(date);
    if (!(a > 0)) { setError('Enter the amount.'); return; }
    if (a > owed + 0.004) { setError(`${person} owes you ${formatMoney(owed)}; write off that or less.`); return; }
    if (!categoryId) { setError('Choose the category it counts under.'); return; }
    if (!d) { setError('That date isn’t a date.'); return; }
    setBusy(true); setError('');
    try {
      const acct = await writeOffAccount(person);
      if (!acct) throw new Error('Add an account first.');
      await writeOff(person, a, categoryId, d, acct, note);
      toast('Written off'); onDone();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Sheet title="Won't be paid back" dirty onClose={onClose} footer={<Button title="Write off" onPress={save} busy={busy} />}>
      <Text style={{ color: t.muted }}>It comes off what {person} owes and counts as your spending in the category you choose, on the date below. You can undo it from their history.</Text>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}><Field t={t} label="Amount"><TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={input} /></Field></View>
        <View style={{ flex: 1 }}><Field t={t} label="Date"><DateField value={date} onChange={setDate} /></Field></View>
      </View>
      <Field t={t} label="Counts as">
        <Pressable onPress={() => setPicking(true)} style={[input, { flexDirection: 'row', alignItems: 'center' }]}>
          <Text style={{ color: cat ? t.text : t.muted, flex: 1 }} numberOfLines={1}>{cat ? `${categoryIcon(cat.name, cat.icon)}  ${cat.name}` : 'Choose a category'}</Text>
        </Pressable>
      </Field>
      <Field t={t} label="Note (optional)"><TextInput value={note} onChangeText={setNote} placeholder="e.g. Birthday" placeholderTextColor={t.muted} style={input} /></Field>
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
      <SinglePicker visible={picking} title="Counts as" selected={categoryId} onClose={() => setPicking(false)}
        items={cats.map((c) => ({ id: c.id, label: `${categoryIcon(c.name, c.icon)}  ${c.name}`, group: c.group_name ?? undefined }))}
        onPick={(id) => { setCategoryId(id); setPicking(false); }} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 10, paddingBottom: UNDER_BAR + 60, width: '100%', maxWidth: PAGE_MAX, alignSelf: 'center' },
  tiles: { flexDirection: 'row', gap: 10 },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15 },
});
