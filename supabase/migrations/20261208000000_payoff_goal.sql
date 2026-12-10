-- Payoff goals: what you'll pay a month (unset: the amount that pays it off by the date, with interest),
-- and a bill that follows the goal in the planner.
alter table public.goals add column if not exists monthly numeric(14,2) check (monthly > 0);
alter table public.recurring add column if not exists goal_id uuid references public.goals(id) on delete set null;
