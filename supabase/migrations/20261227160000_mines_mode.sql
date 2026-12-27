-- FALCON CASE Mines mode: server-authoritative 5x5 game, 1-24 mines.
create table if not exists public.mines_games (
 id uuid primary key default gen_random_uuid(),
 steam_id text not null references public.profiles(steam_id),
 mine_count smallint not null check (mine_count between 1 and 24),
 mine_tiles smallint[] not null,
 revealed_tiles smallint[] not null default '{}',
 safe_reveals smallint not null default 0,
 stake_kind text not null check (stake_kind in ('balance','skin')),
 stake_inventory_id bigint references public.inventory(id),
 stake_value_kopecks bigint not null check (stake_value_kopecks >= 1000),
 status text not null default 'active' check (status in ('active','lost','cashed_out')),
 payout_inventory_id bigint references public.inventory(id),
 payout_value_kopecks bigint,
 created_at timestamptz not null default now(),
 finished_at timestamptz
);
create index if not exists mines_games_user_recent on public.mines_games(steam_id,created_at desc);
create unique index if not exists mines_games_one_active_per_user on public.mines_games(steam_id) where status='active';
alter table public.mines_games enable row level security;

create or replace function public.falcon_mines_multiplier(p_mines integer,p_safe integer)
returns numeric language plpgsql immutable set search_path='' as $$
declare p numeric:=1; i integer;
begin
 if p_mines<1 or p_mines>24 or p_safe<0 or p_safe>25-p_mines then raise exception 'Invalid mines configuration'; end if;
 for i in 0..p_safe-1 loop p:=p*((25-p_mines-i)::numeric/(25-i)::numeric); end loop;
 return round(0.99/p,4);
end; $$;

create or replace function public.falcon_mines_start(p_steam_id text,p_mines integer,p_stake_kind text,p_inventory_id bigint,p_balance_kopecks bigint)
returns table(game_id uuid,stake_value_kopecks bigint,balance_kopecks bigint)
language plpgsql security definer set search_path='' as $$
declare v_value bigint; v_balance bigint; v_tiles smallint[];
begin
 if p_steam_id !~ '^[0-9]{17}$' or p_mines<1 or p_mines>24 then raise exception 'Invalid game settings'; end if;
 if p_stake_kind='balance' then
  if p_inventory_id is not null or p_balance_kopecks is null or p_balance_kopecks<1000 then raise exception 'Минимальная ставка — 10 ₽'; end if;
  select prof.balance_kopecks into v_balance from public.profiles as prof where prof.steam_id=p_steam_id for update;
  if not found or v_balance<p_balance_kopecks then raise exception 'Недостаточно средств';
  end if;
  v_value:=p_balance_kopecks;
  update public.profiles as prof set balance_kopecks=prof.balance_kopecks-p_balance_kopecks where prof.steam_id=p_steam_id returning prof.balance_kopecks into balance_kopecks;
  insert into public.wallet_transactions(steam_id,amount_kopecks,kind,reference) values(p_steam_id,-v_value,'mines_stake','mines:new');
 elsif p_stake_kind='skin' then
  if p_inventory_id is null or coalesce(p_balance_kopecks,0)<>0 then raise exception 'Выбери один скин для ставки'; end if;
  select it.market_price_kopecks into v_value from public.inventory inv join public.items it on it.id=inv.item_id
  where inv.id=p_inventory_id and inv.steam_id=p_steam_id and inv.status='available' and it.active and it.skinsflow_game='cs2' and it.skinsflow_item_id is not null for update of inv;
  if not found then raise exception 'Скин недоступен'; end if;
  if v_value<1000 then raise exception 'Минимальная ставка — 10 ₽'; end if;
  update public.inventory set status='consumed' where id=p_inventory_id and steam_id=p_steam_id and status='available';
  if not found then raise exception 'Скин уже использован'; end if;
  select prof.balance_kopecks into v_balance from public.profiles as prof where prof.steam_id=p_steam_id;
 else raise exception 'Invalid stake kind'; end if;
 select array_agg(tile::smallint order by random()) into v_tiles from generate_series(0,24) tile;
 insert into public.mines_games(steam_id,mine_count,mine_tiles,stake_kind,stake_inventory_id,stake_value_kopecks)
 values(p_steam_id,p_mines,v_tiles[1:p_mines],p_stake_kind,p_inventory_id,v_value) returning id into game_id;
 stake_value_kopecks:=v_value;
 if p_stake_kind='skin' then select prof.balance_kopecks into balance_kopecks from public.profiles as prof where prof.steam_id=p_steam_id; end if;
 return next;
end; $$;

create or replace function public.falcon_mines_reveal(p_steam_id text,p_game_id uuid,p_tile integer)
returns table(game_status text,safe_reveals integer,multiplier numeric,hit_mine boolean,mine_tiles smallint[])
language plpgsql security definer set search_path='' as $$
declare g public.mines_games%rowtype; v_hit boolean;
begin
 if p_tile<0 or p_tile>24 then raise exception 'Invalid tile'; end if;
 select * into g from public.mines_games where id=p_game_id and steam_id=p_steam_id for update;
 if not found or g.status<>'active' then raise exception 'Игра уже завершена'; end if;
 if p_tile=any(g.revealed_tiles) then raise exception 'Клетка уже открыта'; end if;
 v_hit:=p_tile=any(g.mine_tiles);
 if v_hit then
  update public.mines_games as mg set revealed_tiles=array_append(mg.revealed_tiles,p_tile::smallint),status='lost',finished_at=now() where mg.id=g.id;
  game_status:='lost';safe_reveals:=g.safe_reveals;multiplier:=public.falcon_mines_multiplier(g.mine_count,g.safe_reveals);hit_mine:=true;mine_tiles:=g.mine_tiles;
 else
  update public.mines_games as mg set revealed_tiles=array_append(mg.revealed_tiles,p_tile::smallint),safe_reveals=mg.safe_reveals+1 where mg.id=g.id returning mg.* into g;
  game_status:='active';safe_reveals:=g.safe_reveals;multiplier:=public.falcon_mines_multiplier(g.mine_count,g.safe_reveals);hit_mine:=false;mine_tiles:='{}'::smallint[];
  -- Keep the game active until cashout so the final safe tile can still be paid out.
 end if;
 return next;
end; $$;

create or replace function public.falcon_mines_cashout(p_steam_id text,p_game_id uuid)
returns table(game_status text,safe_reveals integer,multiplier numeric,payout_value_kopecks bigint,awarded_inventory_id bigint,item_name text,item_image_url text,item_value_kopecks bigint,balance_kopecks bigint)
language plpgsql security definer set search_path='' as $$
declare g public.mines_games%rowtype; v_mult numeric; v_payout bigint; v_item record; v_award bigint;
begin
 select * into g from public.mines_games where id=p_game_id and steam_id=p_steam_id for update;
 if not found or g.status<>'active' or g.safe_reveals<1 then raise exception 'Нечего забирать'; end if;
 v_mult:=public.falcon_mines_multiplier(g.mine_count,g.safe_reveals);
 v_payout:=floor(g.stake_value_kopecks*v_mult)::bigint;
 select id,name,image_url,market_price_kopecks into v_item from public.items
 where active and skinsflow_game='cs2' and skinsflow_item_id is not null and market_price_kopecks between floor(v_payout*0.85) and ceil(v_payout*1.15)
 order by abs(market_price_kopecks-v_payout),market_price_kopecks desc limit 1;
 if not found then raise exception 'Нет подходящего скина для выплаты'; end if;
 insert into public.inventory(steam_id,item_id,source,status) values(p_steam_id,v_item.id,'mines','available') returning id into v_award;
 update public.mines_games set status='cashed_out',payout_inventory_id=v_award,payout_value_kopecks=v_payout,finished_at=now() where id=g.id;
 select prof.balance_kopecks into balance_kopecks from public.profiles as prof where prof.steam_id=p_steam_id;
 game_status:='cashed_out';safe_reveals:=g.safe_reveals;multiplier:=v_mult;payout_value_kopecks:=v_payout;awarded_inventory_id:=v_award;item_name:=v_item.name;item_image_url:=v_item.image_url;item_value_kopecks:=v_item.market_price_kopecks;
 return next;
end; $$;

revoke all on function public.falcon_mines_multiplier(integer,integer) from public,anon,authenticated;
revoke all on function public.falcon_mines_start(text,integer,text,bigint,bigint) from public,anon,authenticated;
revoke all on function public.falcon_mines_reveal(text,uuid,integer) from public,anon,authenticated;
revoke all on function public.falcon_mines_cashout(text,uuid) from public,anon,authenticated;
grant execute on function public.falcon_mines_start(text,integer,text,bigint,bigint) to service_role;
grant execute on function public.falcon_mines_reveal(text,uuid,integer) to service_role;
grant execute on function public.falcon_mines_cashout(text,uuid) to service_role;
