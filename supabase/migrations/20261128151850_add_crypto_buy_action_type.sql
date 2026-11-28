-- Adds "crypto_buy" as a valid pending_action type, for real Solana devnet purchases.
alter table public.pending_actions drop constraint if exists pending_actions_type_check;
alter table public.pending_actions add constraint pending_actions_type_check
  check (type in ('transfer', 'subscription_cancel', 'held_charge', 'crypto_buy'));
