// GENERATED from packages/core/src by `npm run sync-core`. Do not edit here.
/**
 * Goals (GOAL-1): saving up to an amount, or paying a loan or card down to nothing, with an
 * optional date. Progress, what's needed per month, and whether you're on pace.
 *
 * A savings goal counts either an account's balance or money you mark for it (contributions, and
 * spending from it for a fund that refills each year, IDEA-7). A payoff goal counts what's still
 * owed on its loan or card against what was owed when the goal started.
 */
import { addDays, daysBetween, type IsoDate } from './dates.ts';
import { round2 } from './money.ts';

/** 'transfer': clearing a promo balance transfer before its rate ends (a payoff of what's left of it). */
export type GoalKind = 'save' | 'payoff' | 'transfer';
export interface GoalInput {
  kind: GoalKind;
  /** Savings: the amount to reach. Payoff: ignored (the target is $0 owed). */
  target: number;
  targetDate: IsoDate | null;
  startDate: IsoDate;
  /** Savings: what was there when the goal started. Payoff: what was owed then. */
  startValue: number;
  /** Savings: what's there now. Payoff: what's owed now (positive). */
  current: number;
}
export interface GoalProgress {
  /** 0–1. */
  share: number;
  /** Still to save, or still owed. */
  left: number;
  done: boolean;
  /** Per month to finish by the date; null without a date, or once it's done or past. */
  perMonth: number | null;
  /** Where an even pace from the start to the date would have you today; null without a date. */
  expected: number | null;
  /** True on or ahead of an even pace; null without a date. */
  onPace: boolean | null;
  /** How far behind the even pace (in money), 0 when on pace. */
  behind: number;
  monthsLeft: number | null;
}

const DAYS_PER_MONTH = 30.44;

export function goalProgress(g: GoalInput, today: IsoDate): GoalProgress {
  const save = g.kind === 'save';
  // Savings run from startValue up to target; payoff runs from startValue (owed) down to 0.
  const from = save ? g.startValue : g.startValue, to = save ? g.target : 0;
  const span = to - from;
  const now = g.current;
  const left = save ? Math.max(0, g.target - now) : Math.max(0, now);
  const done = save ? now >= g.target - 0.005 : now <= 0.005;
  const share = done ? 1 : span === 0 ? 0 : Math.max(0, Math.min(1, (now - from) / span));
  let perMonth: number | null = null, expected: number | null = null, onPace: boolean | null = null, behind = 0, monthsLeft: number | null = null;
  if (g.targetDate) {
    const total = Math.max(1, daysBetween(g.startDate, g.targetDate));
    const gone = Math.max(0, Math.min(total, daysBetween(g.startDate, today)));
    expected = round2(from + span * (gone / total));
    const daysLeft = daysBetween(today, g.targetDate);
    monthsLeft = Math.max(0, Math.round((daysLeft / DAYS_PER_MONTH) * 10) / 10);
    if (!done && daysLeft > 0) perMonth = round2(left / Math.max(1, daysLeft / DAYS_PER_MONTH));
    const gap = save ? expected - now : now - expected; // positive = behind
    onPace = done || gap <= Math.max(1, Math.abs(span) * 0.01);
    behind = onPace ? 0 : round2(gap);
  }
  return { share, left: round2(left), done, perMonth, expected, onPace, behind, monthsLeft };
}

/**
 * A fund that refills each year (insurance, car repairs, gifts): once its date has passed, the
 * next one is a year later, and so on until it's in the future.
 */
export function nextRefillDate(targetDate: IsoDate, today: IsoDate): IsoDate {
  let d = targetDate;
  for (let i = 0; i < 100 && d < today; i++) d = `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
  return d;
}

/** When a payoff goal with no date would finish at the current pace (months of history: owed then vs now). */
export function payoffDateAtPace(owedThen: number, owedNow: number, monthsBetween: number, today: IsoDate): IsoDate | null {
  const perMonth = (owedThen - owedNow) / Math.max(1, monthsBetween);
  if (perMonth <= 0 || owedNow <= 0) return null;
  return addDays(today, Math.ceil((owedNow / perMonth) * DAYS_PER_MONTH));
}

/** Monthly payments left until `targetDate` (a payment in each month that has started, give or take a few days). */
export const paymentsUntil = (today: IsoDate, targetDate: IsoDate) => Math.max(0, Math.ceil(daysBetween(today, targetDate) / DAYS_PER_MONTH - 0.1));

/** The steady monthly payment that pays off `owed` in `months` payments, with interest at `rate` a month (APR ÷ 12). */
export function payoffNeeded(owed: number, rate: number, months: number): number {
  if (owed <= 0.005) return 0;
  const n = Math.max(1, Math.ceil(months));
  return round2(rate > 0 ? (owed * rate) / (1 - Math.pow(1 + rate, -n)) : owed / n);
}

export interface PayoffPace {
  /** When it's paid off at that amount; null when the payment doesn't cover the interest. */
  payoffDate: IsoDate | null;
  months: number | null;
  /** Interest until then. */
  interest: number;
  /** With a target date: still owed then (0 when it's paid off in time). */
  shortBy: number;
}

/** Paying `perMonth` a month on `owed` at `rate` a month: when it's paid off, the interest, and what's left by `targetDate`. */
export function payoffPace(owed: number, rate: number, perMonth: number, targetDate: IsoDate | null, today: IsoDate): PayoffPace {
  let b = owed, interest = 0, months = 0, left: number | null = null;
  const by = targetDate ? paymentsUntil(today, targetDate) : null;
  while (b > 0.005 && months < 600) {
    if (by != null && months === by) left = b;
    const i = b * rate;
    if (perMonth <= i + 0.005) { months = -1; break; }
    interest += i;
    b = Math.max(0, b + i - perMonth);
    months++;
  }
  if (by != null && left == null && months >= 0 && months <= by) left = 0;
  const date = months < 0 || b > 0.005 ? null : addDays(today, Math.round(months * DAYS_PER_MONTH));
  return { payoffDate: date, months: date ? months : null, interest: round2(interest), shortBy: round2(left ?? (by != null ? b : 0)) };
}
