-- Real user-to-user transfer by phone number: a profiles table holding each
-- user's own phone, looked up server-side (service role) when someone proposes
-- a transfer by number — never exposed to other users directly via RLS.

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  phone text unique,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users manage their own profile" on public.profiles;
create policy "Users manage their own profile"
  on public.profiles for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Set when a transfer's recipient was resolved to a real Fino account by phone number,
-- so approval can credit their real balance instead of just debiting the sender.
alter table public.pending_actions add column if not exists recipient_user_id uuid references auth.users(id) on delete set null;
