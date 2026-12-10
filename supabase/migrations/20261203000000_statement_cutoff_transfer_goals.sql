-- Some banks (MBNA, for one) put what's dated on the closing day itself on the next statement.
alter table public.accounts add column if not exists close_day_next boolean not null default false;

-- What's left of a balance transfer as a statement shows it (by interest rate), and that statement's closing date.
-- Payments are shared out from there; without it, from the day of the transfer.
alter table public.balance_transfers add column if not exists left_amount numeric(14,2) check (left_amount >= 0);
alter table public.balance_transfers add column if not exists left_on date;

-- A goal to clear a balance transfer before its promo rate ends.
alter table public.goals add column if not exists transfer_id uuid references public.balance_transfers(id) on delete set null;
alter table public.goals drop constraint if exists goals_kind_check;
alter table public.goals add constraint goals_kind_check check (kind in ('save', 'payoff', 'transfer'));

-- account_balances has every column of accounts: made again with the new one (see 20261124000000).
drop view if exists public.account_balances;
create view public.account_balances with (security_invoker = true) as
select
  a.*,
  case
    when a.kind = 'manual' and a.start_balance is not null then
      (case when a.type in ('credit', 'loan') then -1 else 1 end) * (a.start_balance + coalesce(s.total, 0))
    else a.current_balance
  end as balance,
  case when a.kind = 'manual' and a.start_balance is not null then s.last_change else a.balance_updated_at end as balance_as_of
from public.accounts a
left join lateral (
  select sum(t.amount) as total, max(t.updated_at) as last_change
  from public.transactions t where t.account_id = a.id
) s on true;
grant select on public.account_balances to authenticated, service_role;
