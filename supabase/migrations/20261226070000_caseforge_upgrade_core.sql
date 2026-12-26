-- CaseForge-derived provably-fair Upgrade core, adapted to FALCON's schema.
-- Required attribution and license: licenses/CASEFORGE-UPGRADE-NOTICE.txt
-- This migration is additive: legacy RPC overloads remain available for rollback.

create table if not exists public.upgrade_fairness_seeds (
  steam_id text primary key references public.profiles(steam_id) on delete cascade,
  server_seed text not null,
  server_seed_hash text not null,
  client_seed text not null,
  nonce bigint not null default 0 check (nonce >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.upgrade_attempts
  add column if not exists win_threshold integer,
  add column if not exists server_seed_hash text,
  add column if not exists client_seed text,
  add column if not exists nonce bigint,
  add column if not exists awarded_inventory_id bigint,
  add column if not exists input_item_name text;

create or replace function public.falcon_upgrade_attempt_caseforge(
  p_steam_id text,
  p_inventory_ids bigint[],
  p_target_item_id bigint,
  p_balance_kopecks bigint,
  p_request_id uuid
)
returns table(
  result text,
  chance numeric,
  roll_number integer,
  balance_kopecks bigint,
  awarded_inventory_id bigint,
  input_item_name text,
  target_item_name text,
  target_item_id bigint,
  input_value_kopecks bigint,
  target_value_kopecks bigint,
  balance_spent_kopecks bigint,
  win_threshold integer,
  server_seed_hash text,
  client_seed text,
  nonce bigint
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_existing record;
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
  v_threshold integer;
  v_awarded_id bigint;
  v_server_seed text;
  v_server_seed_hash text;
  v_client_seed text;
  v_nonce bigint;
  v_digest bytea;
  v_new_seed text;
begin
  if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' or p_request_id is null then
    raise exception 'Invalid request';
  end if;
  if p_target_item_id is null or p_target_item_id < 1 or p_balance_kopecks is null or p_balance_kopecks < 0 then
    raise exception 'Invalid upgrade parameters';
  end if;
  if p_inventory_ids is null then p_inventory_ids := '{}'::bigint[]; end if;
  if cardinality(p_inventory_ids) > 100 then raise exception 'Можно выбрать не более 100 предметов'; end if;
  if cardinality(p_inventory_ids) <> (select count(distinct x) from unnest(p_inventory_ids) as x) then
    raise exception 'Повторяющиеся предметы в выборе';
  end if;

  -- A repeated request returns its committed outcome and never spends twice.
  select ua.* into v_existing
  from public.upgrade_attempts ua
  where ua.request_id = p_request_id and ua.steam_id = p_steam_id;
  if found then
    result := v_existing.result;
    chance := v_existing.chance;
    roll_number := v_existing.roll_number;
    awarded_inventory_id := v_existing.awarded_inventory_id;
    input_item_name := coalesce(v_existing.input_item_name, 'Ставка');
    target_item_name := (select it.name from public.items it where it.id = v_existing.target_item_id);
    target_item_id := v_existing.target_item_id;
    input_value_kopecks := v_existing.input_value_kopecks;
    target_value_kopecks := v_existing.target_value_kopecks;
    balance_spent_kopecks := v_existing.balance_spent_kopecks;
    balance_kopecks := (select p.balance_kopecks from public.profiles p where p.steam_id = p_steam_id);
    win_threshold := v_existing.win_threshold;
    server_seed_hash := v_existing.server_seed_hash;
    client_seed := v_existing.client_seed;
    nonce := v_existing.nonce;
    return next;
    return;
  end if;

  for v_input in
    select inv.id, it.name, it.market_price_kopecks
    from public.inventory inv
    join public.items it on it.id = inv.item_id
    where inv.id = any(p_inventory_ids)
      and inv.steam_id = p_steam_id
      and inv.status = 'available'
      and it.active
      and it.skinsflow_game = 'cs2'
      and it.skinsflow_item_id is not null
    order by inv.id
    for update of inv
  loop
    v_selected_count := v_selected_count + 1;
    v_input_value := v_input_value + v_input.market_price_kopecks;
    if v_first_id is null then v_first_id := v_input.id; end if;
    if v_selected_count = 1 then v_input_name := v_input.name;
    else v_input_name := v_input_name || ' + ' || v_input.name; end if;
  end loop;

  if v_selected_count <> cardinality(p_inventory_ids) then
    raise exception 'Один или несколько предметов уже использованы, недоступны или не являются реальными скинами CS2';
  end if;
  if v_input_value + p_balance_kopecks < 1000 then raise exception 'Минимальная ставка для апгрейда — 10 ₽'; end if;

  select prof.balance_kopecks into v_balance
  from public.profiles prof where prof.steam_id = p_steam_id for update;
  if not found then raise exception 'Профиль не найден'; end if;
  if p_balance_kopecks > v_balance then raise exception 'Недостаточно средств на балансе'; end if;

  select it.id, it.name, it.market_price_kopecks into v_target
  from public.items it
  where it.id = p_target_item_id
    and it.active and it.skinsflow_game = 'cs2' and it.skinsflow_item_id is not null;
  if not found then raise exception 'Целевой предмет недоступен или не является реальным скином CS2'; end if;
  if v_target.market_price_kopecks < ceil((v_input_value + p_balance_kopecks) * 1.05) then
    raise exception 'Цель должна быть минимум на 5% дороже суммы ставки';
  end if;

  v_chance := round(least(75::numeric,
    ((v_input_value::numeric + p_balance_kopecks::numeric) / v_target.market_price_kopecks::numeric) * 90), 2);
  if v_chance < 0.50 then raise exception 'Шанс апгрейда ниже минимальных 0,5%'; end if;
  v_threshold := floor(v_chance * 10000)::integer;

  -- One committed seed per Steam account; the nonce is shared by all upgrades.
  v_new_seed := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.upgrade_fairness_seeds(steam_id, server_seed, server_seed_hash, client_seed, nonce)
  values (
    p_steam_id,
    v_new_seed,
    encode(extensions.digest(convert_to(v_new_seed, 'UTF8'), 'sha256'), 'hex'),
    encode(extensions.gen_random_bytes(16), 'hex'),
    0
  )
  on conflict (steam_id) do nothing;

  select fs.server_seed, fs.server_seed_hash, fs.client_seed, fs.nonce
    into v_server_seed, v_server_seed_hash, v_client_seed, v_nonce
  from public.upgrade_fairness_seeds fs
  where fs.steam_id = p_steam_id
  for update;

  v_nonce := v_nonce + 1;
  update public.upgrade_fairness_seeds fs
  set nonce = v_nonce, updated_at = now()
  where fs.steam_id = p_steam_id;

  v_digest := extensions.hmac(
    convert_to(v_client_seed || ':' || v_nonce::text, 'UTF8'),
    convert_to(v_server_seed, 'UTF8'),
    'sha256'
  );
  v_roll := mod((('x' || substr(encode(v_digest, 'hex'), 1, 8))::bit(32)::bigint), 1000000)::integer;
  v_result := case when v_roll < v_threshold then 'success' else 'failed' end;

  update public.inventory inv
  set status = 'consumed'
  where inv.id = any(p_inventory_ids)
    and inv.steam_id = p_steam_id
    and inv.status = 'available';
  get diagnostics v_updated_count = row_count;
  if v_updated_count <> v_selected_count then raise exception 'Не удалось атомарно списать выбранные предметы'; end if;

  update public.profiles prof
  set balance_kopecks = prof.balance_kopecks - p_balance_kopecks
  where prof.steam_id = p_steam_id
  returning prof.balance_kopecks into balance_kopecks;

  if p_balance_kopecks > 0 then
    insert into public.wallet_transactions(steam_id, amount_kopecks, kind, reference)
    values(p_steam_id, -p_balance_kopecks, 'upgrade_stake', 'upgrade:' || p_request_id::text);
  end if;

  if v_result = 'success' then
    insert into public.inventory(steam_id, item_id, source, status)
    values(p_steam_id, v_target.id, 'upgrade', 'available')
    returning id into v_awarded_id;
  else
    v_awarded_id := null;
  end if;

  insert into public.upgrade_attempts(
    steam_id, input_inventory_id, input_inventory_ids, input_item_name, target_item_id,
    chance, result, balance_spent_kopecks, input_value_kopecks,
    target_value_kopecks, request_id, roll_number, win_threshold,
    server_seed_hash, client_seed, nonce, awarded_inventory_id
  ) values (
    p_steam_id, v_first_id, p_inventory_ids, v_input_name, v_target.id,
    v_chance, v_result, p_balance_kopecks, v_input_value,
    v_target.market_price_kopecks, p_request_id, v_roll, v_threshold,
    v_server_seed_hash, v_client_seed, v_nonce, v_awarded_id
  );

  result := v_result;
  chance := v_chance;
  roll_number := v_roll;
  awarded_inventory_id := v_awarded_id;
  input_item_name := v_input_name;
  target_item_name := v_target.name;
  target_item_id := v_target.id;
  input_value_kopecks := v_input_value;
  target_value_kopecks := v_target.market_price_kopecks;
  balance_spent_kopecks := p_balance_kopecks;
  win_threshold := v_threshold;
  server_seed_hash := v_server_seed_hash;
  client_seed := v_client_seed;
  nonce := v_nonce;
  return next;
end;
$function$;

revoke all on function public.falcon_upgrade_attempt_caseforge(text, bigint[], bigint, bigint, uuid) from public, anon, authenticated;
grant execute on function public.falcon_upgrade_attempt_caseforge(text, bigint[], bigint, bigint, uuid) to service_role;
