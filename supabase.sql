-- Base de datos de sincronización de "Pase de Visita".
-- Solo guarda datos CIFRADOS en el teléfono (iv + data). Nadie puede leer la tabla directamente:
-- el acceso es únicamente por las funciones pv_push / pv_pull, que exigen el identificador del "baúl".

create table if not exists public.pv_items (
  vault     text        not null,
  id        text        not null,
  updated   bigint      not null,
  deleted   boolean     not null default false,
  iv        text,
  data      text,
  server_ts timestamptz not null default clock_timestamp(),
  primary key (vault, id)
);
create index if not exists pv_items_vault_ts on public.pv_items (vault, server_ts);

alter table public.pv_items enable row level security;   -- sin políticas = sin acceso directo
revoke all on public.pv_items from anon, authenticated;

create or replace function public.pv_push(p_vault text, p_items jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare it jsonb; n integer := 0;
begin
  if p_vault is null or length(p_vault) <> 64 then raise exception 'vault invalido'; end if;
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

create or replace function public.pv_pull(p_vault text, p_since timestamptz, p_limit integer default 20)
returns setof public.pv_items
language sql
security definer
set search_path = public
as $$
  select * from pv_items
  where vault = p_vault and server_ts > p_since
  order by server_ts
  limit least(greatest(p_limit, 1), 100);
$$;

revoke all on function public.pv_push(text, jsonb) from public;
revoke all on function public.pv_pull(text, timestamptz, integer) from public;
grant execute on function public.pv_push(text, jsonb) to anon;
grant execute on function public.pv_pull(text, timestamptz, integer) to anon;
