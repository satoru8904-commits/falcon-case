-- Mines payouts must never exceed the calculated win value.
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
 where active and skinsflow_game='cs2' and skinsflow_item_id is not null
   and market_price_kopecks between floor(v_payout*0.85) and v_payout
 order by market_price_kopecks desc, id limit 1;
 if not found then raise exception 'Нет подходящего скина не дороже суммы выигрыша'; end if;
 insert into public.inventory(steam_id,item_id,source,status) values(p_steam_id,v_item.id,'mines','available') returning id into v_award;
 update public.mines_games set status='cashed_out',payout_inventory_id=v_award,payout_value_kopecks=v_payout,finished_at=now() where id=g.id;
 select prof.balance_kopecks into balance_kopecks from public.profiles as prof where prof.steam_id=p_steam_id;
 game_status:='cashed_out';safe_reveals:=g.safe_reveals;multiplier:=v_mult;payout_value_kopecks:=v_payout;awarded_inventory_id:=v_award;item_name:=v_item.name;item_image_url:=v_item.image_url;item_value_kopecks:=v_item.market_price_kopecks;
 return next;
end; $$;
revoke all on function public.falcon_mines_cashout(text,uuid) from public,anon,authenticated;
grant execute on function public.falcon_mines_cashout(text,uuid) to service_role;
