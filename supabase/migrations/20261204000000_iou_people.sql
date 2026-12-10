-- Money owed: the people themselves. Lines still carry the person's name (transactions.iou_person,
-- transaction_splits.iou_person); this keeps each person's e-Transfer names (to suggest their
-- transactions) and the suggestions you turned down.
create table if not exists public.iou_people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null,
  -- Text that their transactions show (an e-Transfer name): a transaction whose name or merchant has it is suggested.
  matches text[] not null default '{}',
  -- Suggested transactions turned down ("Not theirs").
  ignored uuid[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (user_id, name)
);
alter table public.iou_people enable row level security;
create policy "own iou people" on public.iou_people for all
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.iou_people to authenticated, service_role;

-- Everyone already named on a line.
insert into public.iou_people (user_id, name)
select distinct user_id, iou_person from public.transactions where iou_person is not null
union
select distinct user_id, iou_person from public.transaction_splits where iou_person is not null
on conflict do nothing;

-- Renames a person on every line (and their record); to a name already in use, it merges the two.
create or replace function public.rename_iou_person(old_name text, new_name text)
returns void language plpgsql security invoker set search_path = public as $$
declare
  me uuid := auth.uid();
  was public.iou_people;
begin
  new_name := btrim(new_name);
  if new_name = '' or new_name = old_name then return; end if;
  update public.transactions set iou_person = new_name where user_id = me and iou_person = old_name;
  update public.transaction_splits set iou_person = new_name where user_id = me and iou_person = old_name;
  select * into was from public.iou_people where user_id = me and name = old_name;
  if exists (select 1 from public.iou_people where user_id = me and name = new_name) then
    update public.iou_people p set
      matches = array(select distinct x from unnest(p.matches || coalesce(was.matches, '{}')) x),
      ignored = array(select distinct x from unnest(p.ignored || coalesce(was.ignored, '{}')) x)
    where user_id = me and name = new_name;
    delete from public.iou_people where user_id = me and name = old_name;
  elsif was.id is not null then
    update public.iou_people set name = new_name where id = was.id;
  else
    insert into public.iou_people (name) values (new_name);
  end if;
end $$;
revoke all on function public.rename_iou_person(text, text) from public;
grant execute on function public.rename_iou_person(text, text) to authenticated, service_role;
