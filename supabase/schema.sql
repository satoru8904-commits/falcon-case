-- FALCON CASE initial Supabase schema
-- Run in Supabase SQL Editor. This creates profiles and a transaction ledger.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  balance_kopecks bigint not null default 0 check (balance_kopecks >= 0),
  created_at timestamptz not null default now()
);
create table if not exists public.wallet_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount_kopecks bigint not null check (amount_kopecks <> 0),
  reason text not null,
  reference text,
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
alter table public.wallet_ledger enable row level security;
create policy "Users can read own profile" on public.profiles for select using (auth.uid() = id);
create policy "Users can read own ledger" on public.wallet_ledger for select using (auth.uid() = user_id);
-- No client-side insert/update policies: balance changes must be made by trusted server code only.
create or replace function public.create_profile_for_new_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles(id,email) values(new.id,new.email)
  on conflict (id) do update set email=excluded.email;
  return new;
end;
$$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
for each row execute procedure public.create_profile_for_new_user();
-- IMPORTANT: Do not add a client-callable balance credit or upgrade RPC.
-- Implement deposits, item ownership, and upgrade RNG in trusted server-side functions only.
