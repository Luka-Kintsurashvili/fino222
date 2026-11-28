-- Hack Days Georgia 2026: agentic money actions.
-- Every money-moving action is proposed here first and only takes effect on
-- an explicit approve from the UI (never from the chat/LLM path).

create table if not exists public.pending_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (type in ('transfer', 'subscription_cancel', 'held_charge')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  amount numeric,
  merchant text,
  recipient_name text,
  reason text,
  from_account_id uuid references public.bank_accounts(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '10 minutes'),
  resolved_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.pending_actions enable row level security;

drop policy if exists "Users manage their own pending actions" on public.pending_actions;
create policy "Users manage their own pending actions"
  on public.pending_actions for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.merchant_blocklist (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  merchant text not null,
  created_at timestamptz not null default now(),
  unique (user_id, merchant)
);

alter table public.merchant_blocklist enable row level security;

drop policy if exists "Users manage their own merchant blocklist" on public.merchant_blocklist;
create policy "Users manage their own merchant blocklist"
  on public.merchant_blocklist for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
