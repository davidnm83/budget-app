// Widgets for Home and the Budget tab (NAV-2 groundwork, VIEW-2/4/6/8/9). Each one loads its own
// data, so a screen only pays for the widgets it shows. Which ones show, and in what order, is
// kept per user (user_prefs) and changed with the WidgetPicker.
import Ionicons from '@expo/vector-icons/Ionicons';
export { Tile, Tile as Mini } from '@/components/Tile';
import { Tile as Mini } from '@/components/Tile';
import {
  RADAR_CHECKS, RADAR_LIMITS, type RadarSettings,
  addDays, addMonths, balanceHistory, categoryIcon, loanSummary, formatMoney, monthEnd, shortDate, weekStart, type Month,
} from '@budget-app/core';
import { router } from 'expo-router';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { BalanceChart } from '@/components/AccountSheet';
import { compact, MonthGrid, type DayCell } from '@/components/MonthGrid';
import { loadOwed } from '@/lib/iou';
import { PLAN_SORTS, PlansCard, type PlanView } from '@/components/PaymentPlans';
import { TransfersCard } from '@/components/BalanceTransfers';
import { CreditScoreCard } from '@/components/CreditScore';
import { loadPlans } from '@/lib/paymentPlans';
import { loadTransfers } from '@/lib/balanceTransfers';
import { loadPayLaterStatus } from '@/lib/payLater';
import { PayLaterRow, payLaterTotals } from '@/components/PayLater';
import { Skeleton } from '@/components/Columns';
import { Field, Sheet, useChanged } from '@/components/Forms';
import { DateField } from '@/components/DateField';
import { MultiPicker } from '@/components/Picker';
import { loadTxnsFor } from '@/lib/accountTxns';
import { supabase } from '@/lib/supabase';
import { useTxnSheet } from '@/components/TxnSheet';
import { Bar, Button, Chip, LIFT, Segmented } from '@/components/ui';
import { loadAccounts, today } from '@/lib/plan';
import { loadPrefs, savePrefs } from '@/lib/prefs';
import { loadCategories, loadCategoryMonths, loadMonthSummaries, thisMonth, type Category } from '@/lib/reports';
import { PRESS, RISE } from '@/lib/motion';
import { useWide } from '@/lib/layout';
import { useTheme, type Theme } from '@/lib/theme';
import { accountGroup, byAccountGroup, signedBalance, type Account } from '@/lib/types';
import { loadWatch, type Watched } from '@/lib/watch';
import { dismissRadar, loadRadar, restoreRadar } from '@/lib/radar';
import { loadGoals } from '@/lib/goals';
import { GoalCard } from '@/components/GoalCard';
import { toast } from '@/lib/toast';
import { BarChart, Donut, FlowChart, LineChart, plotChrome, type PieLabels } from '@/components/Charts';
import { cfgCategories, loadChart, NO_ACCOUNTS, pickAccounts, SOURCES, SPLITS, SPLIT_LABEL, VIEW_LABEL, type ChartCfg, type ChartData, type ChartView, type Source, type SplitBy } from '@/lib/widgetData';

const money0 = (n: number) => formatMoney(Math.round(n)).replace(/\.00$/, '');

export interface WidgetDef { key: string; title: string; about: string; home: boolean; budget: boolean; config?: 'spend' | 'chart' | 'text';
  /** Has a chart or a list, so it can be short, medium or tall. */
  sizable?: boolean;
  /** Numbers, a list or a note: as tall as its content unless a size is chosen, then that size, scrolling inside. */
  fits?: boolean }

/** A placed widget is its key, or `key::{json settings}` for the ones with settings of their own (VIEW-15). */
export interface WidgetCfg extends ChartCfg { title?: string; chart?: Chart;
  /** Text widgets: the note itself, and whether it sits in a card or straight on the page. */
  text?: string; plain?: boolean;
  /** Chart widgets: false hides the numbers above a bar or line chart. */
  numbers?: boolean;
  /** Pie: how the slices are named (see PieLabels). `legend: false` is the older way of saying 'none'. */
  labels?: PieLabels; legend?: boolean;
  /** Chart widgets: what to show and how. */
  view?: ChartView;
  /** Layout: width on wide screens, and chart height. */
  w?: 'half' | 'full'; h?: 's' | 'm' | 'l';
  /** Radar: checks switched off and thresholds changed. */
  radar?: RadarSettings;
  /** Payment plans: order, headings per card, which cards. */
  plans?: PlanView }
/** How a Category spending widget draws: monthly bars, a pie of the categories, or a ranked list. */
export type Chart = 'bars' | 'pie' | 'list';
/**
 * Widgets that used to be their own thing and are now a chart with settings. A layout saved with
 * the old name keeps working: it is read as the matching chart (and saved that way when edited).
 */
const LEGACY: Record<string, WidgetCfg> = {
  nwtypes: { source: 'networth', by: 'type', view: 'list', months: 6, title: 'Net worth by type' },
  avgspend: { source: 'spending', view: 'tiles', months: 3, title: 'Average spending' },
  groups: { source: 'spending', by: 'group', view: 'list', months: 1, title: 'Spending by group' },
  credit: { source: 'carddebt', view: 'tiles', months: 6, title: 'Credit cards' },
  account: { source: 'balance', view: 'line', months: 12, payoff: true },
  creditscore: { source: 'creditscore', view: 'line', months: 12, title: 'Credit score' },
  tags: { source: 'tags', view: 'list', months: 24, title: 'Tag totals' },
  calendar: { source: 'bills', view: 'calendar', title: 'Bills calendar', h: 'l' },
  networth: { source: 'networth', view: 'tiles', months: 1, title: 'Net worth' },
  cash: { source: 'cash', view: 'tiles', title: 'Cash position' },
  runway: { source: 'cash', view: 'tiles', title: 'Cash runway' },
};
export function parseEntry(e: string): [string, WidgetCfg] {
  const i = e.indexOf('::');
  const key = i < 0 ? e : e.slice(0, i);
  let cfg: WidgetCfg = {};
  if (i >= 0) { try { cfg = JSON.parse(e.slice(i + 2)); } catch { cfg = {}; } }
  return LEGACY[key] ? ['chart', { ...LEGACY[key], ...cfg }] : [key, cfg];
}
/** The widget an entry belongs to ('spend' is the older name for a spending chart). */
export const keyOf = (e: string) => { const k = parseEntry(e)[0]; return k === 'spend' ? 'chart' : k; };
export const makeEntry = (key: string, cfg: WidgetCfg) => `${key}::${JSON.stringify(cfg)}`;
export const WIDGETS: WidgetDef[] = [
  { key: 'radar', title: 'Radar', about: 'What needs attention: a balance about to dip, a late or changed bill, a budget running over, unusual spending', home: true, budget: false, fits: true },
  { key: 'review', title: 'To review', about: 'New transactions waiting to be checked', home: true, budget: false, fits: true },
  { key: 'week', title: 'This week', about: 'Cash now, projected end of week, what’s next', home: true, budget: false, fits: true },
  { key: 'budget', title: 'Budget pace', about: 'This month’s spending against an even pace', home: true, budget: false, fits: true },
  { key: 'watch', title: 'Spending watch', about: 'Your watch-list categories against their average', home: true, budget: true, sizable: true },
  { key: 'text', title: 'Text', about: 'A heading and a note of your own: what a page is for, a reminder, a goal', home: true, budget: true, config: 'text', fits: true },
  { key: 'chart', title: 'Chart', about: 'Spending, money in and out, net worth, card debt or an account, for the accounts and categories you choose', home: true, budget: true, config: 'chart', sizable: true },
  { key: 'owed', title: 'Money owed', about: 'What each person owes you, or you owe them, from transactions marked with their name', home: true, budget: true, fits: true },
  { key: 'plans', title: 'Payment plans', about: 'Purchases paid off in monthly instalments on a card, with their progress', home: true, budget: true },
  { key: 'paylater', title: 'Pay later', about: 'Affirm, Klarna, PayPal and other pay later plans: what’s owed and the next payments', home: true, budget: true },
  { key: 'transfers', title: 'Balance transfers', about: 'Money moved between cards at a promo rate, and what to pay to clear it in time', home: true, budget: true },
  { key: 'scorelog', title: 'Credit score log', about: 'Log a score and see the latest from each bureau (a Credit score chart shows the trend)', home: true, budget: true },
  { key: 'goals', title: 'Goals', about: 'Your goals with their progress and whether they’re on pace', home: true, budget: true, fits: true },
];
export const DEFAULT_HOME = ['radar', 'review', 'week', 'budget', 'networth'];
export const DEFAULT_BUDGET: string[] = [];

/** `after` renders outside the pressable card (pop-ups opened from inside it, so their taps don't reach the card). */
const HOVER: any = { transform: [{ translateY: -2 }], boxShadow: '0 6px 18px rgba(0,0,0,0.10), 0 1px 3px rgba(0,0,0,0.06)' };

/**
 * The height chosen for a widget whose content has no chart to stretch (numbers, a list, a note):
 * undefined = as tall as its content; otherwise its body is that size and scrolls when there's more.
 */
export const FitHeight = createContext<WidgetCfg['h'] | undefined>(undefined);
/** A fixed-height body that scrolls, for FitHeight. */
/** `head` (figures, a warning) stays put; only what's under it scrolls. */
function Scrolled({ h, head, children }: { h?: WidgetCfg['h']; head?: ReactNode; children: ReactNode }) {
  if (!h) return <>{head}{children}</>;
  if (!head) return <ScrollView style={{ height: BODY[h], flexGrow: 0 }} contentContainerStyle={{ gap: 10 }} nestedScrollEnabled showsVerticalScrollIndicator>{children}</ScrollView>;
  return (
    <View style={{ height: BODY[h], gap: 10 }}>
      {head}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 10 }} nestedScrollEnabled showsVerticalScrollIndicator>{children}</ScrollView>
    </View>
  );
}

/** A title you gave a widget in its settings; the card shows it in place of its own. */
export const TitleOverride = createContext<string | undefined>(undefined);

export function CardShell({ t, title: own, link, onPress, children, after, head }: { t: Theme; title: string; link?: string; onPress?: () => void; children: ReactNode; after?: ReactNode; head?: ReactNode }) {
  const title = useContext(TitleOverride) ?? own;
  const h = useContext(FitHeight);
  return (
    <>
    <Pressable onPress={onPress} style={({ pressed, hovered }: any) => [styles.card, LIFT, RISE, PRESS, { backgroundColor: t.card, borderColor: t.line }, hovered && onPress ? HOVER : null, pressed && onPress ? { transform: [{ scale: 0.985 }] } : null]}>
      <View style={styles.between}>
        <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', letterSpacing: 0.5 }}>{title.toUpperCase()}</Text>
        {link && <Text style={{ color: t.accent, fontSize: 12 }}>{link} ›</Text>}
      </View>
      <Scrolled h={h} head={head}>{children}</Scrolled>
    </Pressable>
    {after}
    </>
  );
}


/** Loads once per mount; shows a quiet placeholder while loading and the error if it fails. */
function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []): { data: T | null; error: string } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { let live = true; fn().then((d) => live && setData(d)).catch((e) => live && setError(e instanceof Error ? e.message : String(e))); return () => { live = false; }; }, deps);
  return { data, error };
}

/** One of the self-loading widgets by key (the four Home cards are drawn by Home itself). */
/** `anchor`: the month the page is showing; widgets that can follow it do (charts, bills calendar, spending by group). */
export function Widget(props: { k: string; refresh?: number; anchor?: Month; range?: { from: string; to: string } }) {
  const [k, cfg] = parseEntry(props.k);
  // Charts and accounts use their title themselves; for the rest it replaces the card's heading.
  const own = k === 'chart' || k === 'spend' || k === 'text';
  return <TitleOverride.Provider value={own ? undefined : cfg.title || undefined}><WidgetBody {...props} /></TitleOverride.Provider>;
}

function WidgetBody({ k: entry, refresh = 0, anchor, range }: { k: string; refresh?: number; anchor?: Month; range?: { from: string; to: string } }) {
  const t = useTheme();
  const [k, cfg] = parseEntry(entry);
  switch (k) {
    case 'spend': return <ChartWidget t={t} refresh={refresh} cfg={{ source: 'spending', ...cfg }} anchor={anchor} range={range} />; // the older name for a spending chart
    case 'chart': return <ChartWidget t={t} refresh={refresh} cfg={cfg} anchor={anchor} range={range} />;
    case 'text': return <TextNote t={t} cfg={cfg} />;
    case 'goals': return <GoalsMini t={t} refresh={refresh} />;
    case 'owed': return <OwedCard t={t} refresh={refresh} />;
    case 'radar': return <Radar t={t} refresh={refresh} settings={cfg.radar} />;
    case 'plans': return <PlansWidget t={t} refresh={refresh} view={cfg.plans} />;
    case 'paylater': return <PayLaterWidget t={t} refresh={refresh} />;
    case 'transfers': return <TransfersWidget t={t} refresh={refresh} />;
    case 'scorelog': return <CreditScoreCard refresh={refresh} />;
    case 'watch': return <WatchMini t={t} refresh={refresh} h={cfg.h} />;
    default: return null;
  }
}

/**
 * Heights. A widget that can be Short, Medium or Tall has a body (everything under its title) of
 * exactly this height, whatever it draws: bars, a line, a pie, a list, a table or numbers, with or
 * without the figures on top. So two widgets set to the same size are the same height, and
 * changing what a widget shows never changes how tall it is. What's inside fits itself to the
 * space: a chart's plot takes what is left, a list shows the rows there is room for.
 */
export const BODY = { s: 150, m: 250, l: 370 } as const;
const GAP = 10;

/** The fixed-height body of a sizable widget. */
function Sized({ h, children }: { h?: WidgetCfg['h']; children: ReactNode }) {
  return <View style={{ height: BODY[h ?? 'm'], gap: GAP, overflow: 'hidden' }}>{children}</View>;
}
/** The part of a sized body that takes whatever height the fixed parts leave, and tells its content how much that is. */
function Fill({ children }: { children: (height: number, width: number) => ReactNode }) {
  const [box, setBox] = useState<{ h: number; w: number } | null>(null);
  return (
    <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', gap: GAP }} onLayout={(e) => { const { height, width } = e.nativeEvent.layout; setBox((b) => (b && Math.abs(b.h - height) < 1 && Math.abs(b.w - width) < 1 ? b : { h: height, w: width })); }}>
      {box ? children(box.h, box.w) : null}
    </View>
  );
}
/** How many rows of `rowHeight` (with the usual gap between) fit in `height`; never fewer than one. */
const fit = (height: number, rowHeight: number, gap: number = GAP) => Math.max(1, Math.floor((height + gap) / (rowHeight + gap)));

/** Any chart widget: a source of data drawn as bars, a line, a pie, a ranked list, a table or plain numbers. */
function ChartWidget({ t, refresh, cfg, anchor, range }: { t: Theme; refresh: number; cfg: WidgetCfg; anchor?: Month; range?: { from: string; to: string } }) {
  const [showTxns, txnSheet] = useTxnSheet();
  const wide = useWide(); // phones have room for two figures above a chart, wide screens for three
  const source: Source = cfg.source ?? 'spending';
  const allowed = SOURCES[source].views;
  const want: ChartView = cfg.view ?? cfg.chart ?? allowed[0];
  const view = allowed.includes(want) ? want : allowed[0];
  const { data, error } = useLoad(() => loadChart(cfg, anchor, range), [refresh, JSON.stringify(cfg), anchor, range?.from, range?.to]);
  // The highlighted point on the chart: the numbers above it follow it.
  const [sel, setSel] = useState<number | null>(null);
  const title = cfg.title || cfg.group || data?.title || SOURCES[source].title;
  if (!data) return <CardShell t={t} title={title}><Sized h={cfg.h}>{error ? <Text style={{ color: t.danger }}>{error}</Text> : <Skeleton color={t.track} />}</Sized></CardShell>;
  const open = (i: number) => { const q = data.drill?.(i); if (q) showTxns({ title: `${title} · ${data.labels[i]}`, ...q }); };
  const openPart = (b: ChartData['breakdown'][number]) => (b.query ? () => showTxns({ title: `${b.label} · ${data.period}`, from: data.from, to: data.to, ...b.query }) : undefined);
  const fmt = data.percent ? (v: number) => `${Math.round(v)}%` : data.plain ? (v: number) => String(Math.round(v)) : money0;
  const tone = data.outline ? (data.outline.good ? t.accent : t.series2) : undefined;
  const legend = !data.stacked || data.series.length <= 4;
  const period = <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16 }} numberOfLines={1}>{data.period}</Text>;
  // Figures only, with no size chosen: the card is as tall as the figures (like the widgets these replaced).
  if (view === 'tiles' && !cfg.h) {
    return (
      <CardShell t={t} after={txnSheet} title={title}>
        {data.empty ? <Text style={{ color: t.muted }}>{data.empty}</Text> : <View style={styles.tiles}>{data.tiles.map((x) => <Mini key={x.label} t={t} label={x.label} value={x.value} sub={x.sub} />)}</View>}
        {source !== 'cash' && period}
      </CardShell>
    );
  }
  return (
    <CardShell t={t} after={txnSheet} title={title}>
      <Sized h={cfg.h}>
        {data.empty ? <Text style={{ color: t.muted }}>{data.empty}</Text>
          : view === 'tiles' ? <><Fill>{() => <View style={styles.tiles}>{data.tiles.map((x) => <Mini key={x.label} t={t} label={x.label} value={x.value} sub={x.sub} />)}</View>}</Fill>{period}</>
          : view === 'flow' && data.flow ? (
            <Fill>{(h, w) => <FlowChart t={t} format={fmt} width={w} height={h}
              inputs={data.flow!.inputs.map((n) => ({ ...n, onPress: n.query ? () => showTxns({ title: `${n.label} · ${data.period}`, from: data.from, to: data.to, ...n.query }) : undefined }))}
              outputs={data.flow!.outputs.map((n) => ({ ...n, onPress: n.query ? () => showTxns({ title: `${n.label} · ${data.period}`, from: data.from, to: data.to, ...n.query }) : undefined }))} />}</Fill>
          ) : view === 'calendar' && data.calendar ? (
            <>
              {cfg.h === 'l' && cfg.numbers !== false && <View style={[styles.tiles, { flexWrap: 'nowrap' }]}>{data.tiles.slice(0, wide ? 3 : 2).map((x) => <Mini key={x.label} t={t} label={x.label} value={x.value} sub={x.sub} />)}</View>}
              <Fill>{(h) => <CalendarChart t={t} cal={data.calendar!} height={h} onDay={data.drillDay ? (d) => showTxns({ title: `${title} · ${shortDate(d)}`, ...data.drillDay!(d) }) : undefined} />}</Fill>
              {period}
            </>
          ) : view === 'pie' ? (
            <Fill>{(h, w) => <Donut t={t} slices={data.breakdown.map((b) => ({ label: b.label, value: b.value, onPress: openPart(b) }))} format={fmt} note={data.period}
              width={w} height={h} labels={cfg.labels ?? (cfg.legend === false ? 'none' : 'auto')} />}</Fill>
          ) : view === 'list' ? (
            <>
              <Fill>{(h) => (data.breakdown.length ? data.breakdown.slice(0, fit(h, 25)).map((b) => (
                <Pressable key={b.label} style={{ gap: 3, height: 25 }} onPress={openPart(b)} disabled={!b.query}>
                  <View style={styles.between}>
                    <Text style={{ color: t.text, fontSize: 13, lineHeight: 17, flex: 1 }} numberOfLines={1}>{b.label}</Text>
                    <Text style={{ color: t.text, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'] }}>{fmt(b.value)}</Text>
                  </View>
                  <Bar value={Math.abs(b.value)} max={Math.max(...data.breakdown.map((x) => Math.abs(x.value)))} color={b.value < 0 ? t.series2 : t.series[0]} height={5} />
                </Pressable>
              )) : <Text style={{ color: t.muted }}>Nothing to show {data.period}.</Text>)}</Fill>
              {period}
            </>
          ) : view === 'table' ? (
            <Fill>{(h) => (
              <View>
                <View style={[styles.trow, { borderColor: t.line }]}>
                  <Text style={{ color: t.muted, fontSize: 12, flex: 1 }}> </Text>
                  {data.series.map((x) => <Text key={x.name} style={[styles.tcell, { color: t.muted, fontSize: 12 }]} numberOfLines={1}>{x.name}</Text>)}
                </View>
                {data.labels.map((l, i) => ({ l, i })).slice(-Math.max(1, fit(h, 30, 0) - 1)).reverse().map(({ l, i }) => (
                  <Pressable key={i} onPress={() => open(i)} style={[styles.trow, { borderColor: t.line, height: 30 }]}>
                    <Text style={{ color: t.text, fontSize: 13, flex: 1 }} numberOfLines={1}>{l}</Text>
                    {data.series.map((x) => <Text key={x.name} style={[styles.tcell, { color: t.text, fontSize: 13 }]} numberOfLines={1}>{fmt(x.values[i] ?? 0)}</Text>)}
                  </Pressable>
                ))}
              </View>
            )}</Fill>
          ) : (
            <>
              {!!data.note && <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16 }} numberOfLines={1}>{data.note}</Text>}
              {cfg.h !== 's' && cfg.numbers !== false && <View style={[styles.tiles, { flexWrap: 'nowrap' }]}>{(sel != null && data.tilesAt && sel < data.labels.length ? data.tilesAt(sel) : data.tiles).slice(0, wide ? 3 : 2).map((x) => <Mini key={x.label} t={t} label={x.label} value={x.value} sub={x.sub} />)}</View>}
              <Fill>{(h) => {
                const plot = Math.max(48, Math.floor(h - plotChrome(data.series.length, legend)));
                return view === 'line'
                  ? <LineChart t={t} labels={data.labels} series={data.series} height={plot} format={fmt} refLine={data.refLine} onPick={data.drill ? open : undefined} onSel={setSel} />
                  : <BarChart t={t} labels={data.labels} series={data.series} height={plot} format={fmt} refLine={data.refLine} onPick={data.drill ? open : undefined} onSel={setSel}
                      stacked={data.stacked} legend={legend}
                      barColor={data.outline && !data.stacked ? (i) => (i === data.outline!.i ? tone : undefined) : undefined}
                      outline={data.outline ? { i: data.outline.i, value: data.outline.value, color: tone! } : undefined} />;
              }}</Fill>
            </>
          )}
      </Sized>
    </CardShell>
  );
}

/** Money owed (IDEA-9): each person's balance; tap one for the transactions behind it. */
function OwedCard({ t, refresh }: { t: Theme; refresh: number }) {
  const { data } = useLoad(loadOwed, [refresh]);
  if (!data) return <CardShell t={t} title="Money owed"><Skeleton color={t.track} /></CardShell>;
  const open = data.filter((o) => Math.abs(o.balance) >= 0.01), settled = data.length - open.length;
  const toYou = open.filter((o) => o.balance > 0).reduce((s, o) => s + o.balance, 0), fromYou = -open.filter((o) => o.balance < 0).reduce((s, o) => s + o.balance, 0);
  return (
    <CardShell t={t} title="Money owed" head={open.length ? (
      <View style={styles.tiles}>
        <Mini t={t} label="Owed to you" value={money0(toYou)} />
        {fromYou >= 0.01 && <Mini t={t} label="You owe" value={money0(fromYou)} color={t.danger} />}
      </View>
    ) : undefined}>
      {!data.length ? <Text style={{ color: t.muted, fontSize: 13 }}>Open a transaction and put a name under “Money owed”: money you paid or lent counts as owed to you, money paid back counts against it.</Text> : (
        <>
          {open.map((o) => (
            <Pressable key={o.person} onPress={() => router.navigate({ pathname: '/owed', params: { person: o.person } })} style={({ hovered }: any) => [styles.between, hovered && { opacity: 0.7 }]}>
              <Text style={{ color: t.text, flex: 1 }} numberOfLines={1}>{o.person}</Text>
              <Text style={{ color: o.balance > 0 ? t.text : t.danger, fontVariant: ['tabular-nums'] }}>{o.balance > 0 ? `owes you ${formatMoney(o.balance)}` : `you owe ${formatMoney(-o.balance)}`}</Text>
            </Pressable>
          ))}
          {!open.length && <Text style={{ color: t.muted, fontSize: 13 }}>All settled.</Text>}
          {settled > 0 && <Text style={{ color: t.muted, fontSize: 12 }}>{settled} settled</Text>}
          <Pressable onPress={() => router.navigate('/owed')} hitSlop={6}><Text style={{ color: t.accent, fontWeight: '600', fontSize: 13 }}>Everyone and their history</Text></Pressable>
        </>
      )}
    </CardShell>
  );
}

/** The Calendar view: each day's money out and in, shaded by how big it is, and the balance when there is one. */
function CalendarChart({ t, cal, height, onDay }: { t: Theme; cal: NonNullable<ChartData['calendar']>; height: number; onDay?: (date: string) => void }) {
  const now = today();
  const weeks = Math.ceil(((new Date(cal.month + 'T00:00:00Z').getUTCDay() + 6) % 7 + Number(monthEnd(cal.month).slice(8, 10))) / 7);
  const cell = Math.max(24, Math.floor((height - 16) / weeks) - 2);
  const max = Math.max(1, ...Object.values(cal.days).map((x) => (cal.heat === 'in' ? x.in : x.out)));
  const cells: Record<string, DayCell> = {};
  for (const [d, x] of Object.entries(cal.days)) {
    const lines = [...(x.out >= 0.5 ? [{ text: compact(-x.out), color: t.danger }] : []), ...(x.in >= 0.5 ? [{ text: `+${compact(x.in)}`, color: t.positive }] : [])];
    // Room for the day's number, two amounts and the balance from about 62px; below that the balance goes first, then the second amount.
    const shown = lines.slice(0, cell >= 46 ? 2 : 1);
    cells[d] = {
      lines: shown,
      foot: x.balance != null && (cell >= 62 || (cell >= 50 && shown.length < 2)) && (lines.length || d === now) ? { text: compact(x.balance), color: x.balance < 0 ? t.danger : t.muted } : undefined,
      dot: x.late ? t.danger : undefined,
      shade: cal.heat && (cal.heat === 'in' ? x.in : x.out) >= 0.5 ? { color: cal.heat === 'in' ? t.positive : t.danger, level: (cal.heat === 'in' ? x.in : x.out) / max } : undefined,
    };
  }
  return <MonthGrid t={t} month={cal.month} today={now} cells={cells} onPress={onDay} height={cell} />;
}

const monthShort = (m: string) => new Date(m + 'T00:00:00Z').toLocaleDateString('en-CA', { month: 'short', timeZone: 'UTC' });

const isCash = (a: Account) => a.type === 'depository' && !a.is_hidden;
const owed = (a: Account) => Math.max(0, -signedBalance(a));

/** What needs attention right now, most urgent first. Each line opens the page behind it; × hides it until the facts change. */
function Radar({ t, refresh, settings }: { t: Theme; refresh: number; settings?: RadarSettings }) {
  const [again, setAgain] = useState(0);
  const [all, setAll] = useState(false);
  const { data, error } = useLoad(() => loadRadar(settings), [refresh, again, JSON.stringify(settings ?? {})]);
  if (error) return <CardShell t={t} title="Radar"><Text style={{ color: t.muted, fontSize: 13 }}>{error}</Text></CardShell>;
  if (!data) return <CardShell t={t} title="Radar"><Skeleton color={t.track} /></CardShell>;
  const LOOK = { act: { icon: 'alert-circle', color: t.danger }, heads: { icon: 'warning', color: t.series2 }, info: { icon: 'information-circle', color: t.muted } } as const;
  const shown = all ? data.cards : data.cards.slice(0, 4);
  const hide = async (id: string) => {
    try { await dismissRadar(id, data.ids); setAgain((n) => n + 1); }
    catch (e) { toast(e instanceof Error ? e.message : String(e), { error: true }); }
  };
  const bringBack = async () => { try { await restoreRadar(); setAgain((n) => n + 1); } catch (e) { toast(e instanceof Error ? e.message : String(e), { error: true }); } };
  return (
    <CardShell t={t} title="Radar">
      {!data.cards.length && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Ionicons name="checkmark-circle" size={20} color={t.accent} />
          <Text style={{ color: t.text, fontSize: 15 }}>Nothing needs attention</Text>
        </View>
      )}
      {shown.map((c, i) => (
        <Pressable key={c.id} onPress={() => router.navigate(c.href as any)} accessibilityRole="link"
          style={({ pressed, hovered }: any) => [{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingTop: i ? 10 : 0, borderTopWidth: i ? StyleSheet.hairlineWidth : 0, borderColor: t.line }, (pressed || hovered) && { opacity: 0.75 }]}>
          <Ionicons name={LOOK[c.severity].icon} size={18} color={LOOK[c.severity].color} style={{ marginTop: 1 }} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{c.title}</Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>{c.text}</Text>
          </View>
          <Pressable onPress={(e: any) => { e?.stopPropagation?.(); hide(c.id); }} hitSlop={10} accessibilityLabel={`Dismiss: ${c.title}`}><Ionicons name="close" size={16} color={t.muted} /></Pressable>
        </Pressable>
      ))}
      {(data.cards.length > 4 || data.hidden > 0) && (
        <View style={styles.between}>
          {data.cards.length > 4 ? <Pressable onPress={() => setAll(!all)} hitSlop={8}><Text style={{ color: t.accent, fontSize: 12 }}>{all ? 'Show fewer' : `${data.cards.length - 4} more`}</Text></Pressable> : <View />}
          {data.hidden > 0 && <Pressable onPress={bringBack} hitSlop={8}><Text style={{ color: t.muted, fontSize: 12 }}>{data.hidden} dismissed · show again</Text></Pressable>}
        </View>
      )}
    </CardShell>
  );
}

/** Card payment plans, as on the Credit cards page. */
function PlansWidget({ t, refresh, view }: { t: Theme; refresh: number; view?: PlanView }) {
  const [again, setAgain] = useState(0);
  const { data } = useLoad(() => Promise.all([loadPlans(), loadAccounts()]), [refresh, again]);
  if (!data) return <CardShell t={t} title="Payment plans"><Skeleton color={t.track} /></CardShell>;
  return <PlansCard t={t} plans={data[0]} accounts={data[1]} view={view} onChanged={() => setAgain((n) => n + 1)} />;
}
/** Pay later plans: what's owed, the next payment, each open plan's progress. Tap through to the Pay later page. */
function PayLaterWidget({ t, refresh }: { t: Theme; refresh: number }) {
  const { data } = useLoad(() => loadPayLaterStatus(), [refresh]);
  if (!data) return <CardShell t={t} title="Pay later"><Skeleton color={t.track} /></CardShell>;
  const tot = payLaterTotals(data, today());
  const open = data.filter((r) => !r.status.done);
  return (
    <CardShell t={t} title="Pay later">
      <Pressable onPress={() => router.navigate('/paylater')} accessibilityRole="button" style={{ gap: 6 }}>
        {!open.length ? <Text style={{ color: t.muted }}>{data.length ? 'Every plan is paid off. 🎉' : 'No pay later plans. Add one on the Pay later page.'}</Text> : (
          <>
            <Text style={{ color: t.text, fontSize: 20, fontWeight: '700' }}>{formatMoney(tot.owing)} <Text style={{ color: t.muted, fontSize: 13, fontWeight: '400' }}>owing on {open.length} plan{open.length === 1 ? '' : 's'}</Text></Text>
            {tot.next && <Text style={{ color: tot.missed ? t.danger : t.muted, fontSize: 13 }}>{tot.missed ? `${tot.missed} payment${tot.missed === 1 ? '' : 's'} missed · ` : ''}Next {formatMoney(tot.next.amount)} on {shortDate(tot.next.date)} ({tot.next.plan.provider})</Text>}
            {open.slice(0, 4).map((r) => <PayLaterRow key={r.plan.id} t={t} plan={r.plan} status={r.status} onPress={() => router.navigate('/paylater')} />)}
          </>
        )}
      </Pressable>
    </CardShell>
  );
}
/** Balance transfers between cards, as on the Credit cards page. */
function TransfersWidget({ t, refresh }: { t: Theme; refresh: number }) {
  const [again, setAgain] = useState(0);
  const { data } = useLoad(() => Promise.all([loadTransfers(), loadAccounts()]), [refresh, again]);
  if (!data) return <CardShell t={t} title="Balance transfers"><Skeleton color={t.track} /></CardShell>;
  return <TransfersCard t={t} transfers={data[0]} accounts={data[1]} onChanged={() => setAgain((n) => n + 1)} />;
}

/** Your own words on a page. Lines starting with "- " become a list; a blank line starts a new paragraph. */
function TextNote({ t, cfg }: { t: Theme; cfg: WidgetCfg }) {
  const h = useContext(FitHeight);
  const lines = (cfg.text ?? '').split('\n');
  const body = (
    <View style={{ gap: 4 }}>
      {!!cfg.title && <Text style={{ color: t.text, fontSize: cfg.plain ? 18 : 15, fontWeight: '700' }}>{cfg.title}</Text>}
      {!cfg.title && !cfg.text?.trim() && <Text style={{ color: t.muted }}>Empty note. Use Edit layout, then the gear, to write it.</Text>}
      {lines.map((l, i) => (l.trim() === '' ? <View key={i} style={{ height: 6 }} />
        : /^\s*[-•]\s+/.test(l) ? <View key={i} style={{ flexDirection: 'row', gap: 8 }}><Text style={{ color: t.muted, fontSize: 14, lineHeight: 20 }}>•</Text><Text style={{ color: t.text, fontSize: 14, lineHeight: 20, flex: 1 }}>{l.replace(/^\s*[-•]\s+/, '')}</Text></View>
        : <Text key={i} style={{ color: t.text, fontSize: 14, lineHeight: 20 }}>{l}</Text>))}
    </View>
  );
  return cfg.plain ? <View style={{ paddingHorizontal: 4, paddingVertical: 6 }}><Scrolled h={h}>{body}</Scrolled></View> : <View style={[styles.card, LIFT, { backgroundColor: t.card, borderColor: t.line }]}><Scrolled h={h}>{body}</Scrolled></View>;
}

// IDEA-14: each tag as a project total. Transfers between your accounts are left out.
function WatchMini({ t, refresh, h }: { t: Theme; refresh: number; h?: WidgetCfg['h'] }) {
  const { data } = useLoad(() => loadWatch(today()), [refresh]);
  const [showTxns, txnSheet] = useTxnSheet();
  const m = thisMonth();
  const list: Watched[] = data ? [...data.list].sort((a, b) => (b.projected - b.avg3) - (a.projected - a.avg3)) : [];
  return (
    <CardShell t={t} after={txnSheet} title="Spending watch" link="Watch list" onPress={() => router.push('/reports?tab=watch' as any)}>
      <Sized h={h}>
      {!data ? <Skeleton color={t.track} /> : !list.length ? <Text style={{ color: t.muted }}>Pick categories on the watch list.</Text> : <Fill>{(room) => list.slice(0, fit(room, 18)).map((w) => {
        const up = w.projected > w.avg3;
        return (
          <Pressable key={w.category.id} style={[styles.row, { height: 18 }]} onPress={() => showTxns({ title: `${w.category.name} · this month`, from: m, to: monthEnd(m), categoryIds: [w.category.id], noTransfers: true })}>
            <Text style={{ color: t.text, flex: 1, fontSize: 13 }} numberOfLines={1}>{w.category.name}</Text>
            <Text style={{ color: t.muted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{money0(w.thisMonth)} → {money0(w.projected)}</Text>
            <Text style={{ color: up ? t.series2 : t.accent, fontSize: 12, fontWeight: '700', width: 64, textAlign: 'right' }}>{up ? '▲' : '▼'} {money0(Math.abs(w.projected - w.avg3))}</Text>
          </Pressable>
        );
      })}</Fill>}
      <Text style={{ color: t.muted, fontSize: 12, lineHeight: 16 }} numberOfLines={2}>This month so far → where it’s heading, vs the 3-month average.</Text>
      </Sized>
    </CardShell>
  );
}

export function entryLabel(e: string): string {
  const [k, c] = parseEntry(e);
  const w = WIDGETS.find((x) => x.key === keyOf(e));
  if (!w) return k;
  if (!w.config) return c.title ? `${c.title} (${w.title})` : w.title;
  if (w.config === 'text') return `Text: ${c.title || (c.text ?? '').split('\n')[0].slice(0, 30) || 'empty'}`;
  const src = SOURCES[c.source ?? 'spending'];
  const view = c.view ?? c.chart ?? src.views[0];
  return `${c.title || c.group || src.title} · ${VIEW_LABEL[view].toLowerCase()}`;
}

/** Ready-made charts: each fills in the settings below, which can then be changed. */
export const PRESETS: { name: string; cfg: WidgetCfg }[] = [
  { name: 'Spending', cfg: { source: 'spending', view: 'bars', months: 6 } },
  { name: 'Net worth (numbers)', cfg: { source: 'networth', view: 'tiles', months: 1, title: 'Net worth' } },
  { name: 'Cash position and runway', cfg: { source: 'cash', view: 'tiles', title: 'Cash' } },
  { name: 'Spending by category', cfg: { source: 'spending', view: 'pie', months: 1 } },
  { name: 'Spending by group', cfg: { source: 'spending', by: 'group', view: 'list', months: 1 } },
  { name: 'Spending by day', cfg: { source: 'spending', view: 'calendar', months: 1, h: 'l' } },
  { name: 'Bills calendar', cfg: { source: 'bills', view: 'calendar', months: 1, h: 'l' } },
  { name: 'Average spending', cfg: { source: 'spending', view: 'tiles', months: 3 } },
  { name: 'Money in and out', cfg: { source: 'cashflow', view: 'bars', months: 12 } },
  { name: 'Net worth', cfg: { source: 'networth', view: 'line', months: 12 } },
  { name: 'Net worth by type', cfg: { source: 'networth', by: 'type', view: 'list', months: 6 } },
  { name: 'Credit cards', cfg: { source: 'carddebt', view: 'tiles', months: 6 } },
  { name: 'Account balance', cfg: { source: 'balance', view: 'line', months: 12 } },
  { name: 'Watch a category', cfg: { source: 'spending', view: 'bars', months: 6, pace: true } },
  { name: 'Spending, stacked by category', cfg: { source: 'spending', view: 'bars', months: 6, stack: true } },
  { name: 'This period vs the one before', cfg: { source: 'spending', view: 'bars', months: 6, compare: true } },
  { name: 'Income', cfg: { source: 'income', view: 'bars', months: 12 } },
  { name: 'Savings rate', cfg: { source: 'savings', view: 'bars', months: 12 } },
  { name: 'Card utilisation', cfg: { source: 'utilization', view: 'line', months: 12 } },
  { name: 'Credit score', cfg: { source: 'creditscore', view: 'line', months: 12 } },
  { name: 'Tag totals', cfg: { source: 'tags', view: 'list', months: 24 } },
];

/** Settings for one widget. Charts: what to show, for which accounts and categories, and how it's drawn. */
export function WidgetSettings({ kind, cfg, onDone, onClose, widget }: { kind: 'spend' | 'chart' | 'basic' | 'text'; widget?: string; cfg: WidgetCfg; onDone: (c: WidgetCfg) => void; onClose: () => void }) {
  const t = useTheme();
  const chart = kind === 'chart' || kind === 'spend';
  const def = WIDGETS.find((w) => w.key === widget);
  const [watch, setWatch] = useState<string[] | null>(null);
  const [pickWatch, setPickWatch] = useState(false);
  useEffect(() => { if (widget === 'watch') loadPrefs().then((p) => setWatch(p.watch_categories ?? [])).catch(() => setWatch([])); }, [widget]);
  const [title, setTitle] = useState(cfg.title ?? '');
  const [months, setMonths] = useState(cfg.months ?? 6);
  // Custom: the chart's own dates instead of a period.
  const [custom, setCustom] = useState(!!cfg.from);
  const [from, setFrom] = useState(cfg.from ?? addDays(today(), -13));
  const [to, setTo] = useState(cfg.to ?? '');
  const [source, setSource] = useState<Source>(cfg.source ?? 'spending');
  const [view, setView] = useState<ChartView>(cfg.view ?? cfg.chart ?? 'bars');
  const [ids, setIds] = useState<string[] | null>(cfg.categoryIds ?? null);
  const [accs, setAccs] = useState<string[] | null>(cfg.accountIds ?? null);
  const [by, setBy] = useState<SplitBy | undefined>(cfg.by);
  const [avgLine, setAvgLine] = useState(!!cfg.avg);
  const [numbers, setNumbers] = useState(cfg.numbers !== false);
  const [labels, setLabels] = useState<PieLabels>(cfg.labels ?? (cfg.legend === false ? 'none' : 'auto'));
  const [payoff, setPayoff] = useState(cfg.payoff !== false);
  const [stack, setStack] = useState(!!cfg.stack);
  const [compare, setCompare] = useState(!!cfg.compare);
  const [pace, setPace] = useState(!!cfg.pace);
  const [text, setText] = useState(cfg.text ?? '');
  const [plain, setPlain] = useState(!!cfg.plain);
  const [radar, setRadar] = useState<RadarSettings>(cfg.radar ?? {});
  const [planView, setPlanView] = useState<PlanView>(cfg.plans ?? {});
  const [pickPlanCards, setPickPlanCards] = useState(false);
  const changed = useChanged([title, months, custom, from, to, source, view, ids, accs, by, avgLine, numbers, labels, payoff, stack, compare, pace, text, plain, radar, planView]);
  const radarNum = (k: 'unusualPct' | 'unusualMin' | 'cardPct' | 'runwayDays', v: string) => setRadar((r) => { const n = Number(v); const { [k]: _old, ...rest } = r; return v.trim() && isFinite(n) && n >= 0 ? { ...rest, [k]: n } : rest; });
  const [pick, setPick] = useState(false);
  const [pickAcc, setPickAcc] = useState(false);
  const { data } = useLoad(async () => {
    const [cats, accounts] = await Promise.all([loadCategories(), loadAccounts()]);
    return { cats: cats.filter((c) => c.kind !== 'transfer' && !c.hidden), accounts: accounts.filter((a) => !a.is_hidden) };
  });
  // A template's group or names, or an older single-account setting, become a real selection the first time it's opened here.
  const selected = ids ?? (data ? cfgCategories(cfg, data.cats).map((c) => c.id) : []);
  const pool = data ? (source === 'carddebt' ? data.accounts.filter((a) => a.type === 'credit') : data.accounts) : [];
  const chosen = (accs ?? (data ? pickAccounts(cfg, data.accounts).map((a) => a.id) : [])).filter((id) => pool.some((a) => a.id === id));
  const views = SOURCES[source].views;
  const shown = views.includes(view) ? view : views[0];
  const splits = (SPLITS[source] ?? []);
  const split = by && splits.includes(by) ? by : splits[0];
  const drawn = shown === 'bars' || shown === 'line';
  const catSource = source === 'spending' || source === 'income';
  const canStack = drawn && catSource;
  const canCompare = drawn && source !== 'cashflow';
  const canPace = shown === 'bars' && source === 'spending' && months > 1;
  const oneLoan = source === 'balance' && chosen.length === 1 && pool.find((a) => a.id === chosen[0])?.type === 'loan';
  const preset = (p: typeof PRESETS[number]) => {
    setSource(p.cfg.source!); setView(p.cfg.view!); setMonths(p.cfg.months ?? 6); setBy(p.cfg.by); setAvgLine(false);
    setStack(!!p.cfg.stack); setCompare(!!p.cfg.compare); setPace(!!p.cfg.pace);
    if (!p.cfg.pace) setIds([]);
    if (!title.trim() || PRESETS.some((x) => x.name === title.trim())) setTitle(p.name);
  };
  const input = { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 9, fontSize: 15, color: t.text, borderColor: t.line, backgroundColor: t.card };
  const keep = { w: cfg.w, h: cfg.h };
  const done = () => onDone(kind === 'basic'
    ? { ...keep, title: title.trim() || undefined, ...(widget === 'radar' && (radar.off?.length || Object.keys(radar).some((k) => k !== 'off')) ? { radar: { ...radar, off: radar.off?.length ? radar.off : undefined } } : {}),
      ...(widget === 'plans' && (planView.sort && planView.sort !== 'next' || planView.byCard || planView.cards?.length) ? { plans: { ...(planView.sort && planView.sort !== 'next' ? { sort: planView.sort } : {}), ...(planView.byCard ? { byCard: true } : {}), ...(planView.cards?.length ? { cards: planView.cards } : {}) } } : {}) }
    : kind === 'text' ? { ...keep, title: title.trim() || undefined, text: text.trim() || undefined, ...(plain ? { plain: true } : {}) }
    : {
      ...keep, title: title.trim() || undefined, source, view: shown, months,
      from: custom && from ? from : undefined, to: custom && from && to ? to : undefined,
      ...(catSource && selected.length ? { categoryIds: selected } : {}),
      ...(canStack && stack ? { stack: true } : {}),
      ...(canCompare && compare && !(canStack && stack) ? { compare: true } : {}),
      ...(canPace && pace ? { pace: true } : {}),
      ...(chosen.length ? { accountIds: chosen } : {}),
      ...(splits.length > 1 && split !== splits[0] ? { by: split } : {}),
      ...(avgLine && drawn ? { avg: true } : {}),
      ...(numbers ? {} : { numbers: false }),
      ...(shown === 'pie' && labels !== 'auto' ? { labels } : {}),
      ...(oneLoan && !payoff ? { payoff: false } : {}),
    });
  const chips = { flexDirection: 'row', flexWrap: 'wrap', gap: 6 } as const;
  const toggle = (label: string, value: boolean, set: (v: boolean) => void) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Text style={{ color: t.text, flex: 1 }}>{label}</Text>
      <Switch value={value} onValueChange={set} />
    </View>
  );
  return (
    <Sheet title={kind === 'basic' ? def?.title ?? 'Widget' : kind === 'text' ? 'Text' : 'Chart'} dirty={changed} onClose={onClose} footer={<Button title="Done" onPress={done} />}>
      {kind === 'text' ? (
        <>
          <Field t={t} label="Text" hint="Start a line with a dash for a list. Leave a line empty for a new paragraph.">
            <TextInput value={text} onChangeText={setText} multiline placeholder="Write anything: what this page is for, a goal, a reminder" placeholderTextColor={t.muted} style={[input, { minHeight: 120, textAlignVertical: 'top' }]} />
          </Field>
          {toggle('No card behind it (sits on the page like a heading)', plain, setPlain)}
        </>
      ) : chart ? (
        <>
          <Field t={t} label="Start from" hint="A ready-made chart. Everything below can still be changed.">
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              {PRESETS.map((p) => <Chip key={p.name} label={p.name} on={false} onPress={() => preset(p)} />)}
            </ScrollView>
          </Field>
          <Field t={t} label="Show" hint={SOURCES[source].about}>
            <View style={chips}>
              {(Object.keys(SOURCES) as Source[]).map((k) => <Chip key={k} label={SOURCES[k].title} on={source === k} onPress={() => setSource(k)} />)}
            </View>
          </Field>
          <Field t={t} label="As">
            <View style={chips}>
              {views.map((v) => <Chip key={v} label={VIEW_LABEL[v]} on={shown === v} onPress={() => setView(v)} />)}
            </View>
          </Field>
          <Field t={t} label="Over">
            <View style={chips}>
              {[0, -1, 1, 3, 6, 12, 24].map((m) => <Chip key={m} label={m === 0 ? 'This week' : m === -1 ? 'Last week' : m === 1 ? 'This month' : `${m} months`} on={!custom && months === m} onPress={() => { setMonths(m); setCustom(false); }} />)}
              <Chip label="Custom" on={custom} onPress={() => setCustom(true)} />
            </View>
            {custom && (
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                <View style={{ flex: 1 }}><DateField value={from} onChange={setFrom} /></View>
                <View style={{ flex: 1 }}><DateField value={to} onChange={setTo} placeholder="Today" /></View>
              </View>
            )}
          </Field>
          {!NO_ACCOUNTS.includes(source) && <Field t={t} label="Accounts" hint={chosen.length ? pool.filter((a) => chosen.includes(a.id)).map((a) => a.name).join(' · ') : source === 'balance' ? 'Choose one account, or several to add together.' : source === 'carddebt' ? 'All cards. Choose cards to narrow it.' : 'All accounts. Choose accounts to narrow it.'}>
            <Button kind="plain" title={chosen.length ? `${chosen.length} chosen · change` : 'Choose accounts'} onPress={() => setPickAcc(true)} />
          </Field>}
          {catSource && (
            <Field t={t} label="Categories" hint={selected.length ? data?.cats.filter((c) => selected.includes(c.id)).map((c) => c.name).join(' · ') : source === 'income' ? 'All income. Choose categories to narrow it.' : 'All spending. Choose categories to narrow it.'}>
              <Button kind="plain" title={selected.length ? `${selected.length} chosen · change` : 'Choose categories'} onPress={() => setPick(true)} />
            </Field>
          )}
          {splits.length > 1 && (shown === 'pie' || shown === 'list' || (canStack && stack)) && (
            <Field t={t} label="Split by">
              <View style={chips}>{splits.map((b) => <Chip key={b} label={SPLIT_LABEL[b]} on={split === b} onPress={() => setBy(b)} />)}</View>
            </Field>
          )}
          {canStack && toggle(`One colour per ${SPLIT_LABEL[split ?? 'category'].toLowerCase()}`, stack, setStack)}
          {canPace && toggle('Where this month is heading, against the 3-month average', pace, setPace)}
          {canCompare && !(canStack && stack) && toggle('Compare with the period before', compare, setCompare)}
          {drawn && toggle('Numbers above the chart', numbers, setNumbers)}
          {shown === 'pie' && (
            <Field t={t} label="Slice names" hint={labels === 'auto' ? 'Around the pie where the card is wide enough, otherwise a separate legend: each phone or computer gets what fits.' : labels === 'none' ? 'Tap a slice for its name and amount.' : undefined}>
              <View style={chips}>{([['auto', 'Automatic'], ['around', 'Around the pie'], ['list', 'Separate legend'], ['none', 'None']] as [PieLabels, string][]).map(([k, l]) => <Chip key={k} label={l} on={labels === k} onPress={() => setLabels(k)} />)}</View>
            </Field>
          )}
          {drawn && source !== 'cashflow' && !(canPace && pace) && toggle('Dashed line at the average', avgLine, setAvgLine)}
          {oneLoan && toggle('Loan payoff date and interest', payoff, setPayoff)}
          {data && <MultiPicker visible={pick} title="Categories" onClose={() => setPick(false)} selected={selected} onChange={setIds}
            items={data.cats.map((c) => ({ id: c.id, label: `${categoryIcon(c.name, c.icon)}  ${c.name}`, group: c.group }))} />}
          {data && <MultiPicker visible={pickAcc} title="Accounts" onClose={() => setPickAcc(false)} selected={chosen} onChange={setAccs}
            items={byAccountGroup(pool).map((a) => ({ id: a.id, label: `${a.name}${a.mask ? ` ••${a.mask}` : ''}`, group: accountGroup(a.type) }))} />}
        </>
      ) : (
        <>
          {!!def && <Text style={{ color: t.muted, fontSize: 13 }}>{def.about}.</Text>}
          {widget === 'radar' && (
            <>
              <Field t={t} label="What to watch for">
                {RADAR_CHECKS.map((c) => (
                  <View key={c.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 4 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: t.text }}>{c.label}</Text>
                      <Text style={{ color: t.muted, fontSize: 12 }}>{c.about}</Text>
                    </View>
                    <Switch value={!(radar.off ?? []).includes(c.key)} onValueChange={(v) => setRadar((r) => ({ ...r, off: v ? (r.off ?? []).filter((x) => x !== c.key) : [...(r.off ?? []), c.key] }))} />
                  </View>
                ))}
              </Field>
              <Field t={t} label="When to speak up" hint="Leave a box empty to use the usual value shown in grey.">
                {([['unusualPct', 'Unusual spending: % above the average', String(50)], ['unusualMin', 'Unusual spending: at least this much above', String(RADAR_LIMITS.unusualMin)],
                  ['cardPct', 'Card use: % of the limit', String(RADAR_LIMITS.cardPct)], ['runwayDays', 'Cash runway: fewer days than', String(RADAR_LIMITS.runwayDays)]] as const).map(([k, label, usual]) => (
                  <View key={k} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 3 }}>
                    <Text style={{ color: t.text, flex: 1 }}>{label}</Text>
                    <TextInput defaultValue={radar[k] != null ? String(radar[k]) : ''} onChangeText={(v) => radarNum(k, v)} keyboardType="decimal-pad" placeholder={usual} placeholderTextColor={t.muted} accessibilityLabel={label}
                      style={[input, { width: 84, textAlign: 'right' }]} />
                  </View>
                ))}
              </Field>
            </>
          )}
          {widget === 'plans' && (
            <>
              <Field t={t} label="Order">
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {PLAN_SORTS.map((o) => <Chip key={o.key} label={o.label} on={(planView.sort ?? 'next') === o.key} onPress={() => setPlanView((v) => ({ ...v, sort: o.key }))} />)}
                </View>
              </Field>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ color: t.text, flex: 1 }}>Under a heading for each card, with its monthly total</Text>
                <Switch value={!!planView.byCard} onValueChange={(v) => setPlanView((x) => ({ ...x, byCard: v }))} accessibilityLabel="Group by card" />
              </View>
              <Field t={t} label="Cards" hint="Leave it on all cards to show every plan.">
                <Button kind="plain" title={planView.cards?.length ? `${planView.cards.length} chosen · change` : 'All cards · choose'} onPress={() => setPickPlanCards(true)} />
              </Field>
              {data && <MultiPicker visible={pickPlanCards} title="Cards" onClose={() => setPickPlanCards(false)} selected={planView.cards ?? []} onChange={(c) => setPlanView((x) => ({ ...x, cards: c }))}
                items={data.accounts.filter((a) => a.type === 'credit').map((a) => ({ id: a.id, label: `${a.name}${a.mask ? ` ••${a.mask}` : ''}`, group: 'Credit cards' }))} />}
            </>
          )}
          {widget === 'watch' && (
            <Field t={t} label="Watched categories" hint="The same list as the Spending watch page; changing it here changes it everywhere.">
              <Button kind="plain" title={watch?.length ? `${watch.length} chosen · change` : 'Choose categories'} onPress={() => setPickWatch(true)} />
              {data && watch && <MultiPicker visible={pickWatch} title="Watch list" onClose={() => setPickWatch(false)} selected={watch}
                onChange={(ids) => { setWatch(ids); savePrefs({ watch_categories: ids }).catch(() => {}); }}
                items={data.cats.filter((c) => c.kind === 'expense').map((c) => ({ id: c.id, label: `${categoryIcon(c.name, c.icon)}  ${c.name}`, group: c.group }))} />}
            </Field>
          )}
        </>
      )}
      <Field t={t} label={kind === 'text' ? 'Heading (optional)' : 'Title (optional)'}><TextInput value={title} onChangeText={setTitle} placeholder={kind === 'basic' ? def?.title ?? '' : kind === 'text' ? '' : SOURCES[source].title} placeholderTextColor={t.muted} style={input} /></Field>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 14, gap: 10, flexGrow: 1 },
  trow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  tcell: { width: 84, textAlign: 'right', fontVariant: ['tabular-nums'] },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  mini: { flex: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  bars: { height: 96, flexDirection: 'row', gap: 4 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 10, padding: 10 },
});

/** Goals (GOAL-1): the open ones, those behind pace first. */
function GoalsMini({ t, refresh }: { t: Theme; refresh: number }) {
  const { data, error } = useLoad(() => loadGoals(), [refresh]);
  const open = (data?.goals ?? []).filter((g) => !g.closed_on).sort((a, b) => Number(b.progress.onPace === false) - Number(a.progress.onPace === false));
  return (
    <CardShell t={t} title="Goals" link="Goals" onPress={() => router.navigate('/goals' as any)}>
      {!!error && <Text style={{ color: t.danger }}>{error}</Text>}
      {!data && !error ? <Skeleton color={t.track} /> : !open.length ? <Text style={{ color: t.muted }}>No goals yet. Add one on the Goals page.</Text>
        : open.map((g) => <GoalCard key={g.id} t={t} g={g} compact />)}
    </CardShell>
  );
}
