// Each card's own minimum-payment rule (accounts.minimum_rule), worked out from statements checked
// against the bank (accounts.minimum_checks). Cards without one use the app's estimate.
import { addDays, DEFAULT_MINIMUM, firstStatementOn, fitMinimumRule, statementDate, type MinimumCheck, type MinimumRule } from '@budget-app/core';
import { supabase } from './supabase';

export interface CardMinimum {
  rule: MinimumRule | null; checks: MinimumCheck[];
  /** The bank closes on the Monday when the closing day falls on a weekend. */
  mondays?: boolean;
  /** The bank puts what's dated on the closing day on the next statement. */
  closeDayNext?: boolean;
}

/** Every card's rule and checks, by account id. Empty before the migration has run. */
export async function loadMinimums(): Promise<Map<string, CardMinimum>> {
  const out = new Map<string, CardMinimum>();
  // Without the newest migration the weekend column isn't there yet: the rest still loads.
  let res: any = await supabase.from('accounts').select('id, minimum_rule, minimum_checks, close_weekend_monday, close_day_next').eq('type', 'credit');
  if (res.error) res = await supabase.from('accounts').select('id, minimum_rule, minimum_checks, close_weekend_monday').eq('type', 'credit');
  if (res.error) return out;
  for (const r of (res.data ?? []) as any[]) {
    out.set(r.id, { rule: r.minimum_rule ?? null, checks: Array.isArray(r.minimum_checks) ? r.minimum_checks : [], mondays: !!r.close_weekend_monday, closeDayNext: !!r.close_day_next });
  }
  return out;
}
export const ruleFor = (m: Map<string, CardMinimum>, id: string): MinimumRule => m.get(id)?.rule ?? DEFAULT_MINIMUM;

/**
 * Adds a statement checked against the bank (replacing an earlier check of the same statement) and works
 * out the rules that fit them all. Saves the first fit, or the one picked; with none, only the check is kept.
 */
export async function addCheck(accountId: string, had: CardMinimum, check: MinimumCheck, pick?: MinimumRule): Promise<{ fits: MinimumRule[]; saved: MinimumRule | null }> {
  const checks = [...had.checks.filter((c) => c.close !== check.close), check].sort((a, b) => a.close.localeCompare(b.close)).slice(-6);
  let fits = fitMinimumRule(checks);
  // An older check that no longer fits (the bank changed its rule) gives way to the newer ones.
  let kept = checks;
  while (!fits.length && kept.length > 1) { kept = kept.slice(1); fits = fitMinimumRule(kept); }
  const saved = pick ?? fits[0] ?? had.rule ?? null;
  const { error } = await supabase.from('accounts').update({ minimum_checks: kept, minimum_rule: saved }).eq('id', accountId);
  if (error) throw new Error(error.message);
  return { fits, saved };
}

export async function resetMinimum(accountId: string): Promise<void> {
  const { error } = await supabase.from('accounts').update({ minimum_rule: null, minimum_checks: null }).eq('id', accountId);
  if (error) throw new Error(error.message);
}

/**
 * A card's transactions and plans with the dates statements go by: for a bank that puts the closing day's
 * transactions on the next statement, those (and a plan bought that day) count the day after.
 */
export function onStatementDays<T extends { date: string }, P extends { purchaseDate?: string | null; creditDate?: string | null }>(
  statementDay: number | null | undefined, m: CardMinimum | undefined, txns: T[], plans: P[], closeDayNext = !!m?.closeDayNext,
): { txns: T[]; plans: P[] } {
  if (!closeDayNext || !statementDay) return { txns, plans };
  const d = (x: string) => statementDate(x, statementDay, !!m?.mondays, true);
  return {
    txns: txns.map((t) => ({ ...t, date: d(t.date) })),
    plans: plans.map((p) => ({ ...p, purchaseDate: p.purchaseDate ? d(p.purchaseDate) : p.purchaseDate, creditDate: p.creditDate ? d(p.creditDate) : p.creditDate })),
  };
}

/**
 * Switches whether the bank puts the closing day's transactions on the next statement. Plans on the card set up
 * on a closing day start a statement later (or earlier) to match, unless their first instalment was moved by hand.
 */
export async function setCloseDayNext(accountId: string, statementDay: number | null | undefined, mondays: boolean, on: boolean): Promise<void> {
  const { error } = await supabase.from('accounts').update({ close_day_next: on }).eq('id', accountId);
  if (error) throw new Error(error.message);
  if (!statementDay) return;
  const { data } = await supabase.from('payment_plans').select('id, created_on, start_date').eq('account_id', accountId).not('created_on', 'is', null);
  for (const p of (data ?? []) as { id: string; created_on: string; start_date: string }[]) {
    if (statementDate(p.created_on, statementDay, mondays, true) === p.created_on) continue; // not set up on a closing day
    const was = firstStatementOn(on ? p.created_on : addDays(p.created_on, 1), statementDay);
    const now = firstStatementOn(on ? addDays(p.created_on, 1) : p.created_on, statementDay);
    if (p.start_date === was && was !== now) await supabase.from('payment_plans').update({ start_date: now }).eq('id', p.id);
  }
}
