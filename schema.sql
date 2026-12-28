-- NBA BET CHALLENGE · Esquema inicial Supabase
-- Ejecuta este archivo completo en Supabase > SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  player_name text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  league text not null default 'NBA',
  home_team text not null,
  away_team text not null,
  starts_at timestamptz not null,
  week_key text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.bets (
  id uuid primary key default gen_random_uuid(),
  game_id uuid not null references public.games(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  legs jsonb not null,
  odds numeric(10,4) not null check (odds >= 1.01),
  status text not null default 'pending' check(status in ('pending','won','lost','void')),
  points numeric(10,4) not null default 0,
  created_at timestamptz not null default now(),
  unique(game_id,user_id)
);
create table if not exists public.weekly_winners (
  id uuid primary key default gen_random_uuid(),
  week_key text not null unique,
  user_id uuid not null references auth.users(id),
  player_name text not null,
  points numeric(10,4) not null,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.games enable row level security;
alter table public.bets enable row level security;
alter table public.weekly_winners enable row level security;

drop policy if exists "profiles visible to authenticated" on public.profiles;
create policy "profiles visible to authenticated" on public.profiles for select to authenticated using (true);
drop policy if exists "profile self insert" on public.profiles;
create policy "profile self insert" on public.profiles for insert to authenticated with check (id=auth.uid());
drop policy if exists "profile self update" on public.profiles;
create policy "profile self update" on public.profiles for update to authenticated using (id=auth.uid()) with check (id=auth.uid());

drop policy if exists "games visible to authenticated" on public.games;
create policy "games visible to authenticated" on public.games for select to authenticated using (true);

-- Importante: las apuestas de otros jugadores NO se pueden leer antes del inicio.
drop policy if exists "own bets or revealed bets" on public.bets;
create policy "own bets or revealed bets" on public.bets for select to authenticated
using (user_id=auth.uid() or exists(select 1 from public.games g where g.id=game_id and g.starts_at<=now()));

drop policy if exists "weekly winners visible" on public.weekly_winners;
create policy "weekly winners visible" on public.weekly_winners for select to authenticated using (true);

-- Trigger para crear perfil con el email como nombre provisional.
create or replace function public.new_profile()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.profiles(id,player_name) values(new.id,split_part(new.email,'@',1))
  on conflict(id) do nothing;
  return new;
end; $$;
drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile after insert on auth.users
for each row execute procedure public.new_profile();

-- Crear apuesta: validación en servidor, una por jugador/partido, antes del inicio.
create or replace function public.submit_bet(p_game_id uuid,p_legs jsonb,p_odds numeric)
returns uuid language plpgsql security definer set search_path=public as $$
declare v_id uuid; v_start timestamptz; v_count int;
begin
  if auth.uid() is null then raise exception 'Debes iniciar sesión.'; end if;
  select starts_at into v_start from public.games where id=p_game_id;
  if v_start is null then raise exception 'Partido no encontrado.'; end if;
  if now()>=v_start then raise exception 'El partido ya ha comenzado. No se admiten apuestas.'; end if;
  if jsonb_typeof(p_legs)<>'array' or jsonb_array_length(p_legs)<1 then raise exception 'Añade al menos una selección.'; end if;
  if p_odds<1.01 then raise exception 'Cuota combinada no válida.'; end if;
  if exists(select 1 from jsonb_array_elements(p_legs) x where coalesce(x->>'selection','')='' or coalesce((x->>'odds')::numeric,0)<1.01) then
    raise exception 'Hay selecciones o cuotas no válidas.';
  end if;
  insert into public.bets(game_id,user_id,legs,odds) values(p_game_id,auth.uid(),p_legs,p_odds) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'Ya has enviado una apuesta para este partido. No se puede modificar.';
end; $$;
grant execute on function public.submit_bet(uuid,jsonb,numeric) to authenticated;

-- Solo informa de si el otro jugador ha enviado algo; no revela selección ni cuota.
create or replace function public.get_game_bet_status(p_game_ids uuid[])
returns table(game_id uuid, other_submitted boolean)
language sql security definer set search_path=public as $$
  select g.id,
    exists(select 1 from public.bets b where b.game_id=g.id and b.user_id<>auth.uid()) as other_submitted
  from public.games g where g.id=any(p_game_ids);
$$;
grant execute on function public.get_game_bet_status(uuid[]) to authenticated;

-- Después del inicio devuelve apuestas reveladas.
create or replace function public.get_revealed_bets(p_game_id uuid)
returns table(player_name text,odds numeric,status text,legs jsonb,points numeric)
language sql security definer set search_path=public as $$
  select p.player_name,b.odds,b.status,b.legs,b.points
  from public.bets b join public.games g on g.id=b.game_id
  join public.profiles p on p.id=b.user_id
  where b.game_id=p_game_id and g.starts_at<=now()
  order by b.created_at;
$$;
grant execute on function public.get_revealed_bets(uuid) to authenticated;

-- Puntos de la semana y mejor cuota individual ganadora (desempate).
create or replace function public.get_weekly_standings(p_week text)
returns table(player_name text,points numeric,best_winning_odds numeric)
language sql security definer set search_path=public as $$
  select p.player_name,coalesce(sum(b.points),0)::numeric,
    max(case when b.status='won' then b.odds end)::numeric
  from public.profiles p left join public.bets b on b.user_id=p.id
  left join public.games g on g.id=b.game_id and g.week_key=p_week
  where exists(select 1 from auth.users u where u.id=p.id)
  group by p.id,p.player_name order by 2 desc,3 desc nulls last;
$$;
grant execute on function public.get_weekly_standings(text) to authenticated;

-- NOTA ADMIN:
-- Los partidos se cargan manualmente en public.games.
-- El resultado de cada apuesta debe liquidarse por el administrador:
-- won => points = odds; lost/void => points = 0.
-- Al cerrar semana, registrar el ganador en weekly_winners.
-- No habilites INSERT/UPDATE directo de bets para usuarios normales.
