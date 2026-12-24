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


-- Transactional Upgrade function. Applied by migration falcon_upgrade_server_transaction.

alter table public.upgrade_attempts
 add column if not exists balance_spent_kopecks bigint not null default 0 check(balance_spent_kopecks>=0),
 add column if not exists input_value_kopecks bigint,
 add column if not exists target_value_kopecks bigint;
create or replace function public.falcon_upgrade_attempt(p_steam_id text,p_inventory_id bigint,p_target_item_id bigint,p_balance_kopecks bigint default 0)
returns table(result text,chance numeric,balance_kopecks bigint,awarded_inventory_id bigint,input_item_name text,target_item_name text,input_value_kopecks bigint,target_value_kopecks bigint,balance_spent_kopecks bigint)
language plpgsql security definer set search_path=''
as $function$
declare v_input record; v_target record; v_balance bigint; v_chance numeric(7,4); v_result text; v_awarded_id bigint;
begin
 if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' then raise exception 'Invalid account'; end if;
 if p_inventory_id is null or p_inventory_id<1 or p_target_item_id is null or p_target_item_id<1 or p_balance_kopecks is null or p_balance_kopecks<0 then raise exception 'Invalid upgrade parameters'; end if;
 select inv.id,inv.item_id,it.name,it.market_price_kopecks into v_input
 from public.inventory inv join public.items it on it.id=inv.item_id
 where inv.id=p_inventory_id and inv.steam_id=p_steam_id and inv.status='available' and it.active
 for update of inv;
 if not found then raise exception 'Предмет уже использован или недоступен'; end if;
 select prof.balance_kopecks into v_balance from public.profiles prof where prof.steam_id=p_steam_id for update;
 if not found then raise exception 'Профиль не найден'; end if;
 if p_balance_kopecks>v_balance then raise exception 'Недостаточно средств на балансе'; end if;
 select it.id,it.name,it.market_price_kopecks into v_target from public.items it where it.id=p_target_item_id and it.active;
 if not found then raise exception 'Целевой предмет недоступен'; end if;
 if v_target.market_price_kopecks<=v_input.market_price_kopecks+p_balance_kopecks then raise exception 'Выбери предмет дороже суммы ставки'; end if;
 v_chance:=round(least(90::numeric,((v_input.market_price_kopecks::numeric+p_balance_kopecks::numeric)/v_target.market_price_kopecks::numeric)*80),4);
 if v_chance<=0 then raise exception 'Шанс апгрейда слишком мал'; end if;
 v_result:=case when pg_catalog.random()*100<v_chance then 'success' else 'failed' end;
 update public.inventory inv set status='consumed' where inv.id=p_inventory_id;
 update public.profiles prof set balance_kopecks=prof.balance_kopecks-p_balance_kopecks where prof.steam_id=p_steam_id returning prof.balance_kopecks into balance_kopecks;
 if p_balance_kopecks>0 then
  insert into public.wallet_transactions(steam_id,amount_kopecks,kind,reference) values(p_steam_id,-p_balance_kopecks,'upgrade_stake','inventory:'||p_inventory_id::text);
 end if;
 if v_result='success' then
  insert into public.inventory(steam_id,item_id,source,status) values(p_steam_id,v_target.id,'upgrade','available') returning id into v_awarded_id;
 else v_awarded_id:=null; end if;
 insert into public.upgrade_attempts(steam_id,input_inventory_id,target_item_id,chance,result,balance_spent_kopecks,input_value_kopecks,target_value_kopecks)
 values(p_steam_id,p_inventory_id,v_target.id,v_chance,v_result,p_balance_kopecks,v_input.market_price_kopecks,v_target.market_price_kopecks);
 result:=v_result; chance:=v_chance; awarded_inventory_id:=v_awarded_id; input_item_name:=v_input.name; target_item_name:=v_target.name;
 input_value_kopecks:=v_input.market_price_kopecks; target_value_kopecks:=v_target.market_price_kopecks; balance_spent_kopecks:=p_balance_kopecks;
 return next;
end;
$function$;
revoke all on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint) from public,anon,authenticated;
grant execute on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint) to service_role;



-- Balance-only Upgrade: p_inventory_id may be NULL when a positive balance stake is supplied.
create or replace function public.falcon_upgrade_attempt(p_steam_id text,p_inventory_id bigint,p_target_item_id bigint,p_balance_kopecks bigint default 0)
returns table(result text,chance numeric,balance_kopecks bigint,awarded_inventory_id bigint,input_item_name text,target_item_name text,input_value_kopecks bigint,target_value_kopecks bigint,balance_spent_kopecks bigint)
language plpgsql security definer set search_path=''
as $function$
declare v_input record; v_target record; v_balance bigint; v_input_value bigint:=0; v_input_name text:='Только баланс'; v_chance numeric(7,4); v_result text; v_awarded_id bigint;
begin
 if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' then raise exception 'Invalid account'; end if;
 if (p_inventory_id is not null and p_inventory_id<1) or p_target_item_id is null or p_target_item_id<1 or p_balance_kopecks is null or p_balance_kopecks<0 then raise exception 'Invalid upgrade parameters'; end if;
 if p_inventory_id is not null then
  select inv.id,inv.item_id,it.name,it.market_price_kopecks into v_input from public.inventory inv join public.items it on it.id=inv.item_id
  where inv.id=p_inventory_id and inv.steam_id=p_steam_id and inv.status='available' and it.active for update of inv;
  if not found then raise exception 'Предмет уже использован или недоступен'; end if;
  v_input_value:=v_input.market_price_kopecks;v_input_name:=v_input.name;
 elsif p_balance_kopecks=0 then raise exception 'Добавь баланс или выбери предмет'; end if;
 select prof.balance_kopecks into v_balance from public.profiles prof where prof.steam_id=p_steam_id for update;
 if not found then raise exception 'Профиль не найден'; end if;
 if p_balance_kopecks>v_balance then raise exception 'Недостаточно средств на балансе'; end if;
 select it.id,it.name,it.market_price_kopecks into v_target from public.items it where it.id=p_target_item_id and it.active;
 if not found then raise exception 'Целевой предмет недоступен'; end if;
 if v_target.market_price_kopecks<=v_input_value+p_balance_kopecks then raise exception 'Выбери предмет дороже суммы ставки'; end if;
 v_chance:=round(least(90::numeric,((v_input_value::numeric+p_balance_kopecks::numeric)/v_target.market_price_kopecks::numeric)*80),4);
 if v_chance<=0 then raise exception 'Шанс апгрейда слишком мал'; end if;
 v_result:=case when pg_catalog.random()*100<v_chance then 'success' else 'failed' end;
 if p_inventory_id is not null then update public.inventory inv set status='consumed' where inv.id=p_inventory_id; end if;
 update public.profiles prof set balance_kopecks=prof.balance_kopecks-p_balance_kopecks where prof.steam_id=p_steam_id returning prof.balance_kopecks into balance_kopecks;
 if p_balance_kopecks>0 then insert into public.wallet_transactions(steam_id,amount_kopecks,kind,reference) values(p_steam_id,-p_balance_kopecks,'upgrade_stake',coalesce('inventory:'||p_inventory_id::text,'balance-only')); end if;
 if v_result='success' then insert into public.inventory(steam_id,item_id,source,status) values(p_steam_id,v_target.id,'upgrade','available') returning id into v_awarded_id; else v_awarded_id:=null; end if;
 insert into public.upgrade_attempts(steam_id,input_inventory_id,target_item_id,chance,result,balance_spent_kopecks,input_value_kopecks,target_value_kopecks) values(p_steam_id,p_inventory_id,v_target.id,v_chance,v_result,p_balance_kopecks,v_input_value,v_target.market_price_kopecks);
 result:=v_result;chance:=v_chance;awarded_inventory_id:=v_awarded_id;input_item_name:=v_input_name;target_item_name:=v_target.name;input_value_kopecks:=v_input_value;target_value_kopecks:=v_target.market_price_kopecks;balance_spent_kopecks:=p_balance_kopecks;return next;
end;$function$;
revoke all on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint) from public,anon,authenticated;
grant execute on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint) to service_role;



-- Idempotent Upgrade RPC.
alter table public.upgrade_attempts add column if not exists request_id uuid;
create unique index if not exists upgrade_attempts_request_id_uidx on public.upgrade_attempts(request_id) where request_id is not null;
create or replace function public.falcon_upgrade_attempt(p_steam_id text,p_inventory_id bigint,p_target_item_id bigint,p_balance_kopecks bigint,p_request_id uuid)
returns table(result text,chance numeric,balance_kopecks bigint,awarded_inventory_id bigint,input_item_name text,target_item_name text,input_value_kopecks bigint,target_value_kopecks bigint,balance_spent_kopecks bigint)
language plpgsql security definer set search_path=''
as $function$
declare v_input record;v_target record;v_balance bigint;v_input_value bigint:=0;v_input_name text:='Только баланс';v_chance numeric(7,4);v_result text;v_awarded_id bigint;
begin
 if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' or p_request_id is null then raise exception 'Invalid request'; end if;
 if (p_inventory_id is not null and p_inventory_id<1) or p_target_item_id is null or p_target_item_id<1 or p_balance_kopecks is null or p_balance_kopecks<0 then raise exception 'Invalid upgrade parameters'; end if;
 if p_inventory_id is not null then
  select inv.id,inv.item_id,it.name,it.market_price_kopecks into v_input from public.inventory inv join public.items it on it.id=inv.item_id where inv.id=p_inventory_id and inv.steam_id=p_steam_id and inv.status='available' and it.active for update of inv;
  if not found then raise exception 'Предмет уже использован или недоступен'; end if;
  v_input_value:=v_input.market_price_kopecks;v_input_name:=v_input.name;
 elsif p_balance_kopecks=0 then raise exception 'Добавь баланс или выбери предмет'; end if;
 select prof.balance_kopecks into v_balance from public.profiles prof where prof.steam_id=p_steam_id for update;
 if not found then raise exception 'Профиль не найден'; end if;
 if p_balance_kopecks>v_balance then raise exception 'Недостаточно средств на балансе'; end if;
 select it.id,it.name,it.market_price_kopecks into v_target from public.items it where it.id=p_target_item_id and it.active;
 if not found then raise exception 'Целевой предмет недоступен'; end if;
 if v_target.market_price_kopecks<=v_input_value+p_balance_kopecks then raise exception 'Выбери предмет дороже суммы ставки'; end if;
 v_chance:=round(least(90::numeric,((v_input_value::numeric+p_balance_kopecks::numeric)/v_target.market_price_kopecks::numeric)*80),4);
 if v_chance<=0 then raise exception 'Шанс апгрейда слишком мал'; end if;
 v_result:=case when pg_catalog.random()*100<v_chance then 'success' else 'failed' end;
 if p_inventory_id is not null then update public.inventory inv set status='consumed' where inv.id=p_inventory_id; end if;
 update public.profiles prof set balance_kopecks=prof.balance_kopecks-p_balance_kopecks where prof.steam_id=p_steam_id returning prof.balance_kopecks into balance_kopecks;
 if p_balance_kopecks>0 then insert into public.wallet_transactions(steam_id,amount_kopecks,kind,reference) values(p_steam_id,-p_balance_kopecks,'upgrade_stake','upgrade:'||p_request_id::text); end if;
 if v_result='success' then insert into public.inventory(steam_id,item_id,source,status) values(p_steam_id,v_target.id,'upgrade','available') returning id into v_awarded_id; else v_awarded_id:=null; end if;
 insert into public.upgrade_attempts(steam_id,input_inventory_id,target_item_id,chance,result,balance_spent_kopecks,input_value_kopecks,target_value_kopecks,request_id) values(p_steam_id,p_inventory_id,v_target.id,v_chance,v_result,p_balance_kopecks,v_input_value,v_target.market_price_kopecks,p_request_id);
 result:=v_result;chance:=v_chance;awarded_inventory_id:=v_awarded_id;input_item_name:=v_input_name;target_item_name:=v_target.name;input_value_kopecks:=v_input_value;target_value_kopecks:=v_target.market_price_kopecks;balance_spent_kopecks:=p_balance_kopecks;return next;
end;$function$;
drop function if exists public.falcon_upgrade_attempt(text,bigint,bigint,bigint);
revoke all on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint,uuid) from public,anon,authenticated;
grant execute on function public.falcon_upgrade_attempt(text,bigint,bigint,bigint,uuid) to service_role;

-- Protected service-role RPC used by the hourly SkinsFlow price refresh.
create or replace function public.refresh_item_market_prices(p_items jsonb, p_usd_to_rub numeric default 82.5556)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_count integer;
begin
  update public.items as i
  set skinsflow_price_usd = x.price_usd,
      market_price_kopecks = round(x.price_usd * p_usd_to_rub * 100)::bigint,
      skinsflow_synced_at = now()
  from jsonb_to_recordset(p_items) as x(name text, price_usd numeric)
  where lower(i.name) = lower(x.name)
    and i.skinsflow_game = 'cs2'
    and i.skinsflow_item_id is not null
    and x.price_usd > 0;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.refresh_item_market_prices(jsonb,numeric) from public, anon, authenticated;
grant execute on function public.refresh_item_market_prices(jsonb,numeric) to service_role;
