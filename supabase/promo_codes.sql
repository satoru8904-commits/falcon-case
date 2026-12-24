-- FALCON CASE promo codes. Applied as migration falcon_promo_codes_and_admin.
create table if not exists public.site_admins (
  steam_id text primary key references public.profiles(steam_id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.site_admins enable row level security;
insert into public.site_admins(steam_id)
select '76561199262868111'
where exists (select 1 from public.profiles where steam_id='76561199262868111')
on conflict (steam_id) do nothing;

create table if not exists public.promo_codes (
  id bigint generated always as identity primary key,
  code text not null,
  reward_kopecks bigint not null check (reward_kopecks > 0),
  max_activations bigint,
  activation_count bigint not null default 0 check (activation_count >= 0),
  expires_at timestamptz,
  enabled boolean not null default true,
  created_by_steam_id text not null references public.profiles(steam_id),
  created_at timestamptz not null default now(),
  constraint promo_codes_code_format check (code ~ '^[A-Z0-9_-]{3,32}$'),
  constraint promo_codes_max_activations check (max_activations is null or max_activations > 0),
  constraint promo_codes_count_limit check (max_activations is null or activation_count <= max_activations)
);
create unique index if not exists promo_codes_code_upper_uidx on public.promo_codes (upper(code));
alter table public.promo_codes enable row level security;

create table if not exists public.promo_redemptions (
  id bigint generated always as identity primary key,
  promo_id bigint not null references public.promo_codes(id) on delete restrict,
  steam_id text not null references public.profiles(steam_id) on delete restrict,
  reward_kopecks bigint not null check (reward_kopecks > 0),
  created_at timestamptz not null default now(),
  constraint promo_redemptions_once_per_account unique (promo_id, steam_id)
);
alter table public.promo_redemptions enable row level security;

create or replace function public.falcon_redeem_promo(p_steam_id text, p_code text)
returns table(reward_kopecks bigint, balance_kopecks bigint, promo_code text)
language plpgsql security definer set search_path = ''
as $function$
declare v_promo public.promo_codes%rowtype; v_balance bigint; v_code text;
begin
  if p_steam_id is null or p_steam_id !~ '^[0-9]{17}$' then raise exception 'invalid_account'; end if;
  v_code := upper(trim(coalesce(p_code, '')));
  if v_code !~ '^[A-Z0-9_-]{3,32}$' then raise exception 'invalid_code'; end if;
  select * into v_promo from public.promo_codes p where upper(p.code)=v_code for update;
  if not found then raise exception 'promo_not_found'; end if;
  if not v_promo.enabled then raise exception 'promo_disabled'; end if;
  if v_promo.expires_at is not null and v_promo.expires_at<=now() then raise exception 'promo_expired'; end if;
  if v_promo.max_activations is not null and v_promo.activation_count>=v_promo.max_activations then raise exception 'promo_limit_reached'; end if;
  if exists(select 1 from public.promo_redemptions r where r.promo_id=v_promo.id and r.steam_id=p_steam_id) then raise exception 'already_redeemed'; end if;
  update public.profiles p set balance_kopecks=p.balance_kopecks+v_promo.reward_kopecks where p.steam_id=p_steam_id returning p.balance_kopecks into v_balance;
  if not found then raise exception 'profile_not_found'; end if;
  insert into public.promo_redemptions(promo_id,steam_id,reward_kopecks) values(v_promo.id,p_steam_id,v_promo.reward_kopecks);
  update public.promo_codes p set activation_count=p.activation_count+1 where p.id=v_promo.id;
  insert into public.wallet_transactions(steam_id,amount_kopecks,kind,reference) values(p_steam_id,v_promo.reward_kopecks,'promo_reward','promo:'||v_promo.id::text);
  reward_kopecks:=v_promo.reward_kopecks; balance_kopecks:=v_balance; promo_code:=v_promo.code; return next;
end;
$function$;
revoke all on function public.falcon_redeem_promo(text,text) from public,anon,authenticated;
grant execute on function public.falcon_redeem_promo(text,text) to service_role;
