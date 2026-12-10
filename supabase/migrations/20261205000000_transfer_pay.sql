-- What you plan to pay each month toward a card's balance transfers (unset: the app's own steady amount).
alter table public.accounts add column if not exists transfer_pay numeric(14,2) check (transfer_pay > 0);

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
