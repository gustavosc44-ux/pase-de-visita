-- v10: dueño + invitados con permiso (permitir / no permitir).
-- El dueño se identifica con un secreto derivado de su clave de sincronización (solo se guarda su huella sha256).
-- Cada invitado tiene su propio código (solo se guarda su huella). Un baúl "reclamado" exige uno de los dos.

create table if not exists public.pv_vaults (
  vault      text primary key,
  owner_hash text not null,
  created    timestamptz not null default now()
);
create table if not exists public.pv_members (
  token_hash text primary key,
  vault      text not null references public.pv_vaults(vault) on delete cascade,
  name       text not null default '',
  active     boolean not null default true,
  created    timestamptz not null default now(),
  last_seen  timestamptz
);
create index if not exists pv_members_vault on public.pv_members(vault);
alter table public.pv_vaults  enable row level security;
alter table public.pv_members enable row level security;
revoke all on public.pv_vaults  from anon, authenticated;
revoke all on public.pv_members from anon, authenticated;

create or replace function public.pv_h(x text) returns text language sql immutable as
$$ select encode(sha256(convert_to(coalesce(x,''),'UTF8')),'hex') $$;

-- 'owner' | 'member' | 'open' (baúl sin dueño todavía) | null (sin acceso)
create or replace function public.pv_role(p_vault text, p_auth text)
returns text language plpgsql security definer set search_path = public as $$
declare v pv_vaults; m pv_members;
begin
  select * into v from pv_vaults where vault = p_vault;
  if not found then return 'open'; end if;
  if p_auth is not null and v.owner_hash = pv_h(p_auth) then return 'owner'; end if;
  select * into m from pv_members where token_hash = pv_h(p_auth) and vault = p_vault;
  if found and m.active then
    update pv_members set last_seen = now() where token_hash = m.token_hash and (last_seen is null or last_seen < now() - interval '5 minutes');
    return 'member';
  end if;
  return null;
end $$;

create or replace function public.pv_check(p_vault text, p_auth text)
returns text language plpgsql security definer set search_path = public as $$
declare r text;
begin
  if p_vault is null or length(p_vault) <> 64 then raise exception 'vault invalido'; end if;
  r := pv_role(p_vault, p_auth);
  if r is null then raise exception 'sin_acceso' using errcode = '42501'; end if;
  return r;
end $$;

create or replace function public.pv_push2(p_vault text, p_auth text, p_items jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare it jsonb; n integer := 0;
begin
  perform pv_check(p_vault, p_auth);
  for it in select * from jsonb_array_elements(p_items) loop
    insert into pv_items (vault, id, updated, deleted, iv, data, server_ts)
    values (p_vault, it->>'id', (it->>'updated')::bigint, coalesce((it->>'deleted')::boolean, false),
            it->>'iv', it->>'data', clock_timestamp())
    on conflict (vault, id) do update
      set updated = excluded.updated, deleted = excluded.deleted, iv = excluded.iv,
          data = excluded.data, server_ts = clock_timestamp()
      where pv_items.updated <= excluded.updated;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.pv_pull2(p_vault text, p_auth text, p_since timestamptz, p_limit integer default 20)
returns setof public.pv_items language plpgsql security definer set search_path = public as $$
begin
  perform pv_check(p_vault, p_auth);
  return query select * from pv_items where vault = p_vault and server_ts > p_since
    order by server_ts limit least(greatest(p_limit, 1), 100);
end $$;

-- Las funciones viejas (v9 y antes) solo sirven mientras el baúl no tenga dueño.
create or replace function public.pv_push(p_vault text, p_items jsonb)
returns integer language plpgsql security definer set search_path = public as $$
begin
  if exists(select 1 from pv_vaults where vault = p_vault) then raise exception 'sin_acceso' using errcode = '42501'; end if;
  return pv_push2(p_vault, null, p_items);
end $$;
create or replace function public.pv_pull(p_vault text, p_since timestamptz, p_limit integer default 20)
returns setof public.pv_items language plpgsql security definer set search_path = public as $$
begin
  if exists(select 1 from pv_vaults where vault = p_vault) then raise exception 'sin_acceso' using errcode = '42501'; end if;
  return query select * from pv_pull2(p_vault, null, p_since, p_limit);
end $$;

-- Dueño: reclamar el baúl (la primera vez) y administrar invitados.
create or replace function public.pv_claim(p_vault text, p_owner text)
returns text language plpgsql security definer set search_path = public as $$
declare v pv_vaults;
begin
  if p_vault is null or length(p_vault) <> 64 or length(coalesce(p_owner,'')) < 32 then raise exception 'datos invalidos'; end if;
  select * into v from pv_vaults where vault = p_vault;
  if not found then insert into pv_vaults(vault, owner_hash) values (p_vault, pv_h(p_owner)); return 'owner'; end if;
  if v.owner_hash = pv_h(p_owner) then return 'owner'; end if;
  raise exception 'no_dueno' using errcode = '42501';
end $$;

create or replace function public.pv_owner_ok(p_vault text, p_owner text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists(select 1 from pv_vaults where vault = p_vault and owner_hash = pv_h(p_owner)) then
    raise exception 'no_dueno' using errcode = '42501'; end if;
end $$;

create or replace function public.pv_member_add(p_vault text, p_owner text, p_token text, p_name text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform pv_owner_ok(p_vault, p_owner);
  if length(coalesce(p_token,'')) < 32 then raise exception 'codigo invalido'; end if;
  insert into pv_members(token_hash, vault, name) values (pv_h(p_token), p_vault, left(coalesce(p_name,''),60));
end $$;

create or replace function public.pv_member_list(p_vault text, p_owner text)
returns table(id text, name text, active boolean, created timestamptz, last_seen timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  perform pv_owner_ok(p_vault, p_owner);
  return query select m.token_hash, m.name, m.active, m.created, m.last_seen from pv_members m where m.vault = p_vault order by m.created;
end $$;

create or replace function public.pv_member_set(p_vault text, p_owner text, p_id text, p_active boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform pv_owner_ok(p_vault, p_owner);
  update pv_members set active = p_active where token_hash = p_id and vault = p_vault;
end $$;

create or replace function public.pv_member_del(p_vault text, p_owner text, p_id text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform pv_owner_ok(p_vault, p_owner);
  delete from pv_members where token_hash = p_id and vault = p_vault;
end $$;

-- Para la función de lectura con IA: ¿estas credenciales tienen acceso? (dueño o invitado activo)
create or replace function public.pv_can_ai(p_vault text, p_auth text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  return coalesce(pv_role(p_vault, p_auth) in ('owner','member'), false);
end $$;

do $$ declare f text; begin
  foreach f in array array['pv_h(text)','pv_role(text,text)','pv_check(text,text)','pv_owner_ok(text,text)'] loop
    execute 'revoke all on function public.'||f||' from public, anon, authenticated';
  end loop;
  foreach f in array array['pv_push2(text,text,jsonb)','pv_pull2(text,text,timestamptz,integer)','pv_push(text,jsonb)','pv_pull(text,timestamptz,integer)',
      'pv_claim(text,text)','pv_member_add(text,text,text,text)','pv_member_list(text,text)','pv_member_set(text,text,text,boolean)',
      'pv_member_del(text,text,text)','pv_can_ai(text,text)'] loop
    execute 'revoke all on function public.'||f||' from public';
    execute 'grant execute on function public.'||f||' to anon';
  end loop;
end $$;

-- (aplicado después) Solo dueño o invitado activo pueden usar la IA (un baúl sin dueño no basta).
