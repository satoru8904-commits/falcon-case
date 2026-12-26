alter table public.upgrade_attempts
  add column if not exists input_inventory_ids bigint[] not null default '{}'::bigint[];

create or replace function public.falcon_upgrade_attempt(
  p_steam_id text,
  p_inventory_ids bigint[],
  p_target_item_id bigint,
  p_balance_kopecks bigint,
  p_request_id uuid
)
returns table(
  result text, chance numeric, roll_number integer, balance_kopecks bigint,
  awarded_inventory_id bigint, input_item_name text, target_item_name text,
  input_value_kopecks bigint, target_value_kopecks bigint, balance_spent_kopecks bigint
)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_input record;
  v_target record;
  v_balance bigint;
  v_input_value bigint := 0;
  v_input_name text := 'Только баланс';
  v_first_id bigint := null;
  v_selected_count integer := 0;
  v_updated_count integer := 0;
  v_chance numeric(7,2);
  v_result text;
  v_roll integer;
  v_awarded_id bigint;
begin
  if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' or p_request_id is null then raise exception 'Invalid request'; end if;
  if p_target_item_id is null or p_target_item_id < 1 or p_balance_kopecks is null or p_balance_kopecks < 0 then raise exception 'Invalid upgrade parameters'; end if;
  if p_inventory_ids is null then p_inventory_ids := '{}'::bigint[]; end if;
  if cardinality(p_inventory_ids) > 100 then raise exception 'Можно выбрать не более 100 предметов'; end if;
  if cardinality(p_inventory_ids) <> (select count(distinct x) from unnest(p_inventory_ids) as x) then raise exception 'Повторяющиеся предметы в выборе'; end if;

  for v_input in
    select inv.id, it.name, it.market_price_kopecks
    from public.inventory inv join public.items it on it.id = inv.item_id
    where inv.id = any(p_inventory_ids) and inv.steam_id = p_steam_id and inv.status = 'available'
      and it.active and it.skinsflow_game = 'cs2' and it.skinsflow_item_id is not null
    order by inv.id for update of inv
  loop
    v_selected_count := v_selected_count + 1;
    v_input_value := v_input_value + v_input.market_price_kopecks;
    if v_first_id is null then v_first_id := v_input.id; end if;
    if v_selected_count = 1 then v_input_name := v_input.name; else v_input_name := v_input_name || ' + ' || v_input.name; end if;
  end loop;
  if v_selected_count <> cardinality(p_inventory_ids) then raise exception 'Один или несколько предметов уже использованы, недоступны или не являются реальными скинами CS2'; end if;
  if v_input_value + p_balance_kopecks < 1000 then raise exception 'Минимальная ставка для апгрейда — 10 ₽'; end if;

  select prof.balance_kopecks into v_balance from public.profiles prof where prof.steam_id = p_steam_id for update;
  if not found then raise exception 'Профиль не найден'; end if;
  if p_balance_kopecks > v_balance then raise exception 'Недостаточно средств на балансе'; end if;

  select it.id, it.name, it.market_price_kopecks into v_target from public.items it
  where it.id = p_target_item_id and it.active and it.skinsflow_game = 'cs2' and it.skinsflow_item_id is not null;
  if not found then raise exception 'Целевой предмет недоступен или не является реальным скином CS2'; end if;
  if v_target.market_price_kopecks <= v_input_value + p_balance_kopecks then raise exception 'Выбери предмет дороже суммы ставки'; end if;

  v_chance := round(least(75::numeric, ((v_input_value::numeric + p_balance_kopecks::numeric) / v_target.market_price_kopecks::numeric) * 90), 2);
  if v_chance <= 0 then raise exception 'Шанс апгрейда слишком мал'; end if;
  v_roll := 1 + floor(pg_catalog.random() * 10000)::integer;
  v_result := case when v_roll <= round(v_chance * 100)::integer then 'success' else 'failed' end;

  update public.inventory inv set status = 'consumed'
  where inv.id = any(p_inventory_ids) and inv.steam_id = p_steam_id and inv.status = 'available';
  get diagnostics v_updated_count = row_count;
  if v_updated_count <> v_selected_count then raise exception 'Не удалось атомарно списать выбранные предметы'; end if;

  update public.profiles prof set balance_kopecks = prof.balance_kopecks - p_balance_kopecks
  where prof.steam_id = p_steam_id returning prof.balance_kopecks into balance_kopecks;
  if p_balance_kopecks > 0 then
    insert into public.wallet_transactions(steam_id, amount_kopecks, kind, reference)
    values(p_steam_id, -p_balance_kopecks, 'upgrade_stake', 'upgrade:' || p_request_id::text);
  end if;
  if v_result = 'success' then
    insert into public.inventory(steam_id, item_id, source, status)
    values(p_steam_id, v_target.id, 'upgrade', 'available') returning id into v_awarded_id;
  else v_awarded_id := null;
  end if;

  insert into public.upgrade_attempts(
    steam_id, input_inventory_id, input_inventory_ids, target_item_id, chance, result,
    balance_spent_kopecks, input_value_kopecks, target_value_kopecks, request_id, roll_number
  ) values(
    p_steam_id, v_first_id, p_inventory_ids, v_target.id, v_chance, v_result,
    p_balance_kopecks, v_input_value, v_target.market_price_kopecks, p_request_id, v_roll
  );

  result := v_result; chance := v_chance; roll_number := v_roll; awarded_inventory_id := v_awarded_id;
  input_item_name := v_input_name; target_item_name := v_target.name;
  input_value_kopecks := v_input_value; target_value_kopecks := v_target.market_price_kopecks;
  balance_spent_kopecks := p_balance_kopecks;
  return next;
end;
$function$;

revoke all on function public.falcon_upgrade_attempt(text, bigint[], bigint, bigint, uuid) from public, anon, authenticated;
grant execute on function public.falcon_upgrade_attempt(text, bigint[], bigint, bigint, uuid) to service_role;
