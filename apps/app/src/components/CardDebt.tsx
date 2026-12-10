// A card's "Budget paying down debt" setting (lib/cardDebt.ts): the category the debt part of each payment counts under, and from when.
import { categoryIcon, shortDate } from '@budget-app/core';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { DateField } from '@/components/DateField';
import { SinglePicker } from '@/components/Picker';
import { Button } from '@/components/ui';
import { debtCategory, setCardDebt } from '@/lib/cardDebt';
import { today } from '@/lib/plan';
import { supabase } from '@/lib/supabase';
import type { Theme } from '@/lib/theme';
import { toast } from '@/lib/toast';
import type { Account } from '@/lib/types';

const NEW = '__new';

export function CardDebtField({ t, account, input, onChanged }: { t: Theme; account: Account; input: any; onChanged: () => void }) {
  const [cats, setCats] = useState<{ id: string; name: string; icon: string | null; group_name: string | null }[]>([]);
  const [editing, setEditing] = useState(false);
  const [cat, setCat] = useState<string | null>(account.debt_category_id ?? null);
  const [from, setFrom] = useState(account.debt_from ?? `${today().slice(0, 8)}01`);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  // What's saved (the sheet's account can lag behind until it reloads).
  const [saved, setSaved] = useState({ cat: account.debt_category_id ?? null, from: account.debt_from ?? null });
  const loadCats = () => { supabase.from('categories').select('id, name, icon, group_name').eq('kind', 'expense').order('name').then(({ data }) => setCats((data ?? []) as any[])); };
  useEffect(loadCats, [account.id]);
  const name = (id: string | null) => {
    if (id === NEW) return '➕  Credit card debt (new)';
    const c = cats.find((x) => x.id === id);
    return c ? `${categoryIcon(c.name, c.icon)}  ${c.name}` : '';
  };
  const save = async (off = false) => {
    if (!off && !cat) { toast('Choose the category paying down debt counts under.', { error: true }); return; }
    setBusy(true);
    try {
      const id = off ? null : cat === NEW ? await debtCategory() : cat;
      const n = await setCardDebt(account.id, id, from);
      setSaved({ cat: id, from: id ? from : null }); if (id) setCat(id); loadCats();
      toast(off ? 'Payments on this card are no longer split.' : n ? `${n} payment${n === 1 ? '' : 's'} split: look for them in Review.` : 'Saved. No payment since then paid down debt.');
      setEditing(false); onChanged();
    } catch (e) { toast(e instanceof Error ? e.message : String(e), { error: true }); }
    setBusy(false);
  };
  const on = !!saved.cat;
  const missing = !account.statement_day || !account.due_day;
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: t.muted, fontSize: 12 }}>
        A card payment is a transfer: what it pays for (purchases, interest, fees, payment plan instalments) already counted when it was charged.
        With this on, the part of each payment beyond the spending on the statement it paid counts as spending in the category you choose: paying
        down balance transfers or a balance from before. It's added as its own $0.00 entry with two splits, for you to review; the payment stays as it is.
      </Text>
      {on && !editing && (
        <>
          <Text style={{ color: t.text, fontSize: 14 }}>Counts under {name(saved.cat) || 'a category'}, for payments from {shortDate(saved.from ?? from)}.</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title="Change" kind="plain" onPress={() => setEditing(true)} />
            <Button title="Turn off" kind="plain" disabled={busy} onPress={() => save(true)} />
          </View>
        </>
      )}
      {!on && !editing && <Button title="Count paying down debt in the budget" kind="plain" disabled={missing} onPress={() => setEditing(true)} />}
      {missing && !on && <Text style={{ color: t.muted, fontSize: 12 }}>Needs the statement and due days above.</Text>}
      {editing && (
        <>
          <Pressable onPress={() => setPicking(true)} style={[input, { flexDirection: 'row', alignItems: 'center' }]}>
            <Text style={{ color: cat ? t.text : t.muted, flex: 1 }} numberOfLines={1}>{cat ? name(cat) : 'Choose a category'}</Text>
          </Pressable>
          <Text style={{ color: t.text, fontSize: 14 }}>For payments from</Text>
          <DateField value={from} onChange={setFrom} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button title={busy ? 'Saving…' : 'Save'} disabled={busy} onPress={() => save()} />
            <Button title="Cancel" kind="plain" onPress={() => setEditing(false)} />
          </View>
        </>
      )}
      <SinglePicker visible={picking} title="Paying down debt counts as" selected={cat} onClose={() => setPicking(false)}
        items={[...(cats.some((c) => c.name.toLowerCase() === 'credit card debt') ? [] : [{ id: NEW, label: name(NEW) }]),
          ...cats.map((c) => ({ id: c.id, label: name(c.id), group: c.group_name ?? undefined }))]}
        onPick={(id) => { setCat(id); setPicking(false); }} />
    </View>
  );
}
