-- A card bill can follow the card's balance transfer plan ('transfers'): the amount you chose for its transfers
-- (accounts.transfer_pay, set on the Balance transfers card or the goal), else the app's steady plan; the statement after.
alter table public.recurring drop constraint if exists recurring_card_rule_check;
alter table public.recurring add constraint recurring_card_rule_check check (card_rule in ('statement', 'minimum', 'custom', 'transfers'));
