-- Torneio de Dominó · salas ao vivo
-- Cole tudo no SQL Editor do Supabase e clique em "Run". Pode rodar de novo sem perder salas.
--
-- A tabela fica num schema privado: o site só chega nela pelas funções domino_* do fim do arquivo.
-- Quem tem o código da sala: lê, marca/desfaz pontos e encerra partida que atingiu a pontuação.
-- Quem tem a chave de organizador, ou o login de quem criou: altera participantes, sorteios e resultados.
-- Criar torneio exige login de uma conta liberada em domino.organizers (veja organizador.sql).

create schema if not exists domino;
revoke all on schema domino from public, anon, authenticated;

create table if not exists domino.rooms (
  code       text primary key check (code ~ '^[A-Z0-9]{6}$'),
  token_hash text not null,
  data       jsonb not null,
  v          bigint not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table domino.rooms enable row level security;
revoke all on domino.rooms from public, anon, authenticated;

-- contas que podem criar torneios, e o dono de cada sala
create table if not exists domino.organizers (user_id uuid primary key references auth.users(id) on delete cascade);
alter table domino.organizers enable row level security;
revoke all on domino.organizers from public, anon, authenticated;
alter table domino.rooms add column if not exists owner uuid references auth.users(id) on delete set null;

create or replace function domino.hash(p text) returns text
language sql immutable set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(p, ''), 'UTF8')), 'hex')
$$;

-- vencedor registrado, só se o resultado ainda corresponde às duplas do jogo
create or replace function domino.valid_winner(d jsonb, k text, p int[]) returns int
language plpgsql immutable set search_path = '' as $$
declare r jsonb := d->'results'->k; w int;
begin
  if r is null or p[1] is null or p[2] is null then return null; end if;
  if (r->>'a')::int is distinct from p[1] or (r->>'b')::int is distinct from p[2] then return null; end if;
  w := (r->>'w')::int;
  if w = p[1] or w = p[2] then return w; end if;
  return null;
end $$;

-- duplas de um jogo da chave (0 = folga, null = a definir)
create or replace function domino.sides(d jsonb, r int, m int) returns int[]
language plpgsql immutable set search_path = '' as $$
begin
  if r = 0 then
    return array[(d->'slots'->>(2*m))::int, (d->'slots'->>(2*m+1))::int];
  end if;
  return array[domino.winner(d, r-1, 2*m), domino.winner(d, r-1, 2*m+1)];
end $$;

create or replace function domino.winner(d jsonb, r int, m int) returns int
language plpgsql immutable set search_path = '' as $$
declare p int[] := domino.sides(d, r, m);
begin
  if p[1] is null or p[2] is null then return null; end if;
  if p[1] = 0 then return p[2]; end if;
  if p[2] = 0 then return p[1]; end if;
  return domino.valid_winner(d, r || '-' || m, p);
end $$;

create or replace function domino.round_count(d jsonb) returns int
language plpgsql immutable set search_path = '' as $$
declare n int := coalesce(jsonb_array_length(d->'slots'), 0); r int := 0;
begin
  while n > 1 loop n := n / 2; r := r + 1; end loop;
  return r;
end $$;

-- duplas de um jogo pela chave: '0-3', '1-0'... ou '3rd'
create or replace function domino.match_sides(d jsonb, k text) returns int[]
language plpgsql immutable set search_path = '' as $$
declare rounds int := domino.round_count(d); r int; m int; i int; p int[]; w int; res int[] := array[null, null]::int[];
begin
  if k = '3rd' then
    if rounds < 2 or not coalesce((d->'meta'->>'third')::boolean, false) then return res; end if;
    for i in 0..1 loop
      p := domino.sides(d, rounds-2, i); w := domino.winner(d, rounds-2, i);
      if w is not null then res[i+1] := case when w = p[1] then p[2] else p[1] end; end if;
    end loop;
    return res;
  end if;
  if k is null or k !~ '^[0-9]{1,2}-[0-9]{1,3}$' then return res; end if;
  r := split_part(k, '-', 1)::int; m := split_part(k, '-', 2)::int;
  if r >= rounds or m >= (jsonb_array_length(d->'slots') >> (r+1)) then return res; end if;
  return domino.sides(d, r, m);
end $$;

-- remove o que deixou de valer e distribui os jogos prontos pelas mesas
create or replace function domino.settle(d jsonb, prefer int default null) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  rounds int := domino.round_count(d); tables int := (d->'meta'->>'tables')::int;
  keys text[] := '{}'; ready text[] := '{}'; used int[] := '{}'; free int[] := '{}';
  results jsonb := '{}'; live jsonb := '{}'; assign jsonb := '{}';
  r int; m int; k text; p int[]; t int; l jsonb;
begin
  for r in 0..rounds-1 loop
    if r = rounds-1 and rounds >= 2 then keys := keys || '3rd'::text; end if;
    for m in 0..(jsonb_array_length(d->'slots') >> (r+1)) - 1 loop keys := keys || (r || '-' || m); end loop;
  end loop;
  foreach k in array keys loop
    p := domino.match_sides(d, k);
    if coalesce(p[1], 0) = 0 or coalesce(p[2], 0) = 0 then continue; end if;
    if domino.valid_winner(d, k, p) is not null then
      results := results || jsonb_build_object(k, d->'results'->k);
    else
      ready := ready || k;
    end if;
    l := d->'live'->k;
    if l is not null and (l->>'a')::int = p[1] and (l->>'b')::int = p[2] then
      live := live || jsonb_build_object(k, l);
    end if;
  end loop;
  foreach k in array ready loop
    t := (d->'assign'->>k)::int;
    if t between 1 and tables and not t = any(used) then
      assign := assign || jsonb_build_object(k, t); used := used || t;
    end if;
  end loop;
  if prefer between 1 and tables and not prefer = any(used) then free := free || prefer; end if;
  for t in 1..tables loop
    if not t = any(used) and t is distinct from prefer then free := free || t; end if;
  end loop;
  foreach k in array ready loop
    exit when cardinality(free) = 0;
    if not assign ? k then
      assign := assign || jsonb_build_object(k, free[1]); free := free[2:];
    end if;
  end loop;
  return d || jsonb_build_object('results', results, 'live', live, 'assign', assign);
end $$;

create or replace function domino.live_sum(d jsonb, k text, s text) returns int
language sql immutable set search_path = '' as $$
  select coalesce(sum((e.value->>'v')::int), 0)::int
  from pg_catalog.jsonb_each(coalesce(d->'live'->k->'pts', '{}'::jsonb)) e where e.value->>'s' = s
$$;

create or replace function domino.is_admin(r domino.rooms, p_token text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(r.token_hash = domino.hash(p_token), false) and p_token is not null or coalesce(r.owner = auth.uid(), false)
$$;

create or replace function domino.load(p_code text) returns jsonb
language plpgsql set search_path = '' as $$
declare d jsonb;
begin
  select data into d from domino.rooms where code = upper(p_code) for update;
  if d is null then raise exception 'Sala não encontrada'; end if;
  return d;
end $$;

-- grava, avisa os aparelhos conectados e devolve o estado novo
create or replace function domino.store(p_code text, d jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare nv bigint;
begin
  if length(d::text) > 300000 then raise exception 'Torneio grande demais'; end if;
  update domino.rooms set data = d, v = v + 1, updated_at = now() where code = upper(p_code) returning v into nv;
  begin
    perform realtime.send(jsonb_build_object('v', nv), 'changed', 'domino:' || upper(p_code), false);
  exception when others then null; -- sem o aviso, o site ainda atualiza consultando a cada poucos segundos
  end;
  return jsonb_build_object('v', nv, 'data', d);
end $$;

/* ============ funções que o site chama ============ */

create or replace function public.domino_create(p_name text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  alpha constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  tok text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  c text; b bytea; i int; n int;
begin
  if not exists (select 1 from domino.organizers where user_id = auth.uid()) then
    raise exception 'Esta conta não tem permissão para criar torneios';
  end if;
  for n in 1..20 loop
    b := uuid_send(gen_random_uuid()); c := '';
    for i in 0..5 loop c := c || substr(alpha, get_byte(b, i) % 31 + 1, 1); end loop;
    insert into domino.rooms (code, token_hash, owner, data) values (c, domino.hash(tok), auth.uid(), jsonb_build_object(
      'meta', jsonb_build_object('name', coalesce(nullif(left(trim(p_name), 80), ''), 'Torneio de Dominó'), 'target', 100, 'tables', 4, 'third', true),
      'stage', 'setup', 'players', '[]'::jsonb, 'teams', '[]'::jsonb, 'slots', '[]'::jsonb,
      'results', '{}'::jsonb, 'live', '{}'::jsonb, 'assign', '{}'::jsonb)) on conflict do nothing;
    if found then return jsonb_build_object('code', c, 'token', tok); end if;
  end loop;
  raise exception 'Não foi possível gerar o código';
end $$;

-- torneios da conta que está logada
create or replace function public.domino_mine() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'name', t.data->'meta'->>'name') order by t.created_at desc), '[]'::jsonb)
  from (select * from domino.rooms where owner = auth.uid() order by created_at desc limit 30) t
$$;

-- data só vem quando há versão mais nova que p_since
create or replace function public.domino_get(p_code text, p_token text default null, p_since bigint default 0) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('v', r.v, 'admin', domino.is_admin(r, p_token),
    'data', case when r.v > coalesce(p_since, 0) then r.data end)
  from domino.rooms r where r.code = upper(p_code)
$$;

-- só organizador: { "caminho": valor } (null apaga)
create or replace function public.domino_patch(p_code text, p_token text, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := domino.load(p_code); k text; val jsonb; n int;
begin
  if not exists (select 1 from domino.rooms r where r.code = upper(p_code) and domino.is_admin(r, p_token)) then
    raise exception 'Só o organizador pode fazer isso';
  end if;
  for k, val in select * from jsonb_each(p_patch) loop
    if jsonb_typeof(val) = 'null' then val := null; end if;
    if k = 'meta/name' then
      d := jsonb_set(d, '{meta,name}', to_jsonb(coalesce(nullif(left(trim(val #>> '{}'), 80), ''), 'Torneio de Dominó')));
    elsif k = 'meta/target' then
      d := jsonb_set(d, '{meta,target}', to_jsonb(least(10000, greatest(5, coalesce((val #>> '{}')::int, 100)))));
    elsif k = 'meta/tables' then
      d := jsonb_set(d, '{meta,tables}', to_jsonb(least(20, greatest(1, coalesce((val #>> '{}')::int, 4)))));
    elsif k = 'meta/third' then
      d := jsonb_set(d, '{meta,third}', to_jsonb(coalesce((val #>> '{}')::boolean, true)));
    elsif k = 'stage' then
      if coalesce(val #>> '{}', '') not in ('setup', 'teams', 'draw', 'bracket') then raise exception 'Etapa inválida'; end if;
      d := jsonb_set(d, '{stage}', val);
    elsif k in ('players', 'teams', 'slots') then
      val := coalesce(val, '[]'::jsonb);
      if jsonb_typeof(val) <> 'array' or jsonb_array_length(val) > 256 then raise exception 'Lista inválida'; end if;
      if k = 'slots' then
        n := jsonb_array_length(val);
        if n = 1 or (n & (n - 1)) <> 0 then raise exception 'Chave inválida'; end if;
      end if;
      d := jsonb_set(d, array[k], val);
    elsif k in ('results', 'live', 'assign') then
      val := coalesce(val, '{}'::jsonb);
      if jsonb_typeof(val) <> 'object' then raise exception 'Dados inválidos'; end if;
      d := jsonb_set(d, array[k], val);
    elsif k ~ '^results/([0-9]{1,2}-[0-9]{1,3}|3rd)$' then
      if val is null then d := d #- array['results', split_part(k, '/', 2)];
      else d := jsonb_set(d, array['results', split_part(k, '/', 2)], val); end if;
    else
      raise exception 'Campo inválido: %', k;
    end if;
  end loop;
  -- a mesa onde o jogo estava continua com a partida seguinte
  select (d->'assign'->>split_part(j.key, '/', 2))::int into n
    from jsonb_each(p_patch) j where j.key like 'results/%' limit 1;
  return domino.store(p_code, domino.settle(d, n)) || '{"admin": true}'::jsonb;
end $$;

create or replace function public.domino_point(p_code text, p_match text, p_side text, p_points int, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := domino.load(p_code); p int[] := domino.match_sides(d, p_match); l jsonb; tg int := (d->'meta'->>'target')::int;
begin
  if p_side is null or p_side not in ('a', 'b') or p_points is null or p_points not between 1 and 500
     or p_id is null or p_id !~ '^[a-z0-9]{6,40}$' then raise exception 'Ponto inválido'; end if;
  if coalesce(p[1], 0) = 0 or coalesce(p[2], 0) = 0 or domino.valid_winner(d, p_match, p) is not null then
    raise exception 'Esta partida não está em andamento';
  end if;
  l := coalesce(d->'live'->p_match, jsonb_build_object('a', p[1], 'b', p[2], 'pts', '{}'::jsonb));
  if l->'pts' ? p_id then return (select jsonb_build_object('v', v, 'data', data) from domino.rooms where code = upper(p_code)); end if;
  if domino.live_sum(d, p_match, 'a') >= tg or domino.live_sum(d, p_match, 'b') >= tg then raise exception 'A partida já atingiu a pontuação'; end if;
  l := jsonb_set(l, array['pts', p_id], jsonb_build_object('s', p_side, 'v', p_points, 't', (extract(epoch from clock_timestamp()) * 1000000)::bigint));
  return domino.store(p_code, jsonb_set(d, array['live', p_match], l));
end $$;

create or replace function public.domino_undo(p_code text, p_match text, p_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := domino.load(p_code);
begin
  if d->'results' ? p_match then raise exception 'Esta partida já foi encerrada'; end if;
  return domino.store(p_code, d #- array['live', p_match, 'pts', p_id]);
end $$;

-- o servidor soma os pontos e decide quem venceu
create or replace function public.domino_finish(p_code text, p_match text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare d jsonb := domino.load(p_code); p int[] := domino.match_sides(d, p_match); sa int; sb int; tg int := (d->'meta'->>'target')::int;
begin
  if coalesce(p[1], 0) = 0 or coalesce(p[2], 0) = 0 or domino.valid_winner(d, p_match, p) is not null then
    raise exception 'Esta partida não está em andamento';
  end if;
  sa := domino.live_sum(d, p_match, 'a'); sb := domino.live_sum(d, p_match, 'b');
  if greatest(sa, sb) < tg or sa = sb then raise exception 'A partida ainda não atingiu a pontuação'; end if;
  d := jsonb_set(d, array['results', p_match], jsonb_build_object('a', p[1], 'b', p[2], 'sa', sa, 'sb', sb, 'w', case when sa > sb then p[1] else p[2] end));
  return domino.store(p_code, domino.settle(d, (d->'assign'->>p_match)::int));
end $$;

revoke all on all functions in schema domino from public, anon, authenticated;
revoke all on function public.domino_mine(), public.domino_create(text), public.domino_get(text, text, bigint), public.domino_patch(text, text, jsonb),
  public.domino_point(text, text, text, int, text), public.domino_undo(text, text, text), public.domino_finish(text, text) from public;
grant execute on function public.domino_mine(), public.domino_create(text), public.domino_get(text, text, bigint), public.domino_patch(text, text, jsonb),
  public.domino_point(text, text, text, int, text), public.domino_undo(text, text, text), public.domino_finish(text, text) to anon, authenticated;
notify pgrst, 'reload schema';
