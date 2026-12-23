-- FALCON CASE database schema. Run in Supabase SQL Editor.
create table if not exists public.profiles (
 steam_id text primary key check (steam_id ~ '^[0-9]{17}$'),
 display_name text,
 email text,
 balance_kopecks bigint not null default 0 check(balance_kopecks>=0),
 created_at timestamptz not null default now()
);
create table if not exists public.items (
 id bigint generated always as identity primary key,
 name text not null,
 image_url text,
 market_price_kopecks bigint not null check(market_price_kopecks>=0),
 active boolean not null default true
);
create table if not exists public.inventory (
 id bigint generated always as identity primary key,
 steam_id text not null references public.profiles(steam_id),
 item_id bigint not null references public.items(id),
 source text not null,
 status text not null default 'available' check(status in('available','locked','withdrawn','consumed')),
 created_at timestamptz not null default now()
);
create table if not exists public.wallet_transactions (
 id bigint generated always as identity primary key,
 steam_id text not null references public.profiles(steam_id),
 amount_kopecks bigint not null check(amount_kopecks<>0),
 kind text not null,
 reference text,
 created_at timestamptz not null default now()
);
create table if not exists public.upgrade_attempts (
 id bigint generated always as identity primary key,
 steam_id text not null references public.profiles(steam_id),
 input_inventory_id bigint references public.inventory(id),
 target_item_id bigint references public.items(id),
 chance numeric(7,4) not null check(chance between 0 and 100),
 result text not null check(result in('success','failed')),
 created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
alter table public.items enable row level security;
alter table public.inventory enable row level security;
alter table public.wallet_transactions enable row level security;
alter table public.upgrade_attempts enable row level security;
-- No anon/authenticated policies: access only through trusted server functions.
