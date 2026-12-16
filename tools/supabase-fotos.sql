-- =====================================================================
-- Backoffice — fotos dos produtos (MÁXIMO 5 POR PRODUTO).
-- Correr DEPOIS de tools/supabase-produtos.sql. Pode correr-se mais de uma vez.
-- Guia: docs/BACKOFFICE.md
--
-- O limite de 5 fotos é garantido pelo Supabase em três sítios:
--   1. coluna produtos.fotos: check cardinality(fotos) <= 5;
--   2. admin_produto_fotos(): recusa mais de 5, com mensagem clara;
--   3. bucket: a política de envio recusa a 6.ª foto da mesma pasta.
-- O painel também avisa e desliga o botão aos 5, mas isso é só ajuda:
-- quem manda é a base de dados.
--
-- Fotos: bucket público "produtos-fotos" (o site precisa de as mostrar),
-- só WebP ou JPEG até 2 MB, nome <código do produto>/<uuid>.webp|.jpg (o
-- painel converte e reduz a foto antes de enviar, e tira os dados EXIF/GPS;
-- usa JPEG quando o browser não sabe fazer WebP, ex.: Safari antigo).
-- Só um admin com 2.º fator envia ou apaga.
-- =====================================================================


-- 1. Regra dos nomes e do máximo de 5 --------------------------------------
create or replace function public.fotos_validas(produto text, fotos text[])
returns boolean
language sql
immutable
set search_path = ''
as $$
  select fotos is not null
     and cardinality(fotos) <= 5
     and cardinality(fotos) = (select count(distinct f) from unnest(fotos) f)
     and not exists (
       select 1 from unnest(fotos) f
       where f !~ ('^' || produto || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')
     );
$$;
revoke all on function public.fotos_validas(text, text[]) from public, anon, authenticated;

alter table public.produtos add column if not exists fotos text[] not null default '{}';
alter table public.produtos drop constraint if exists produtos_fotos_maximo_5;
alter table public.produtos add constraint produtos_fotos_maximo_5 check (cardinality(fotos) <= 5);
alter table public.produtos drop constraint if exists produtos_fotos_validas;
alter table public.produtos add constraint produtos_fotos_validas check (public.fotos_validas(id, fotos));

grant select (fotos) on public.produtos to anon, authenticated;


-- 2. Bucket ------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('produtos-fotos', 'produtos-fotos', true, 2097152, array['image/webp', 'image/jpeg'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- pode enviar este ficheiro? (admin + nome certo + produto existe + menos de 5 na pasta)
-- (o parâmetro chama-se "caminho" e não "nome" de propósito: "nome" é uma
--  coluna de public.produtos e o Postgres usava a coluna em vez do parâmetro)
drop policy if exists "produtos-fotos: admin envia" on storage.objects;
drop function if exists public.foto_pode_enviar(text);
create function public.foto_pode_enviar(caminho text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.e_admin()
     and caminho ~ '^[a-z0-9]{2,4}-[0-9]{2,3}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$'
     and exists (select 1 from public.produtos p where p.id = split_part(caminho, '/', 1))
     and (select count(*) from storage.objects o
          where o.bucket_id = 'produtos-fotos' and o.name like split_part(caminho, '/', 1) || '/%') < 5;
$$;
revoke all on function public.foto_pode_enviar(text) from public, anon;
grant execute on function public.foto_pode_enviar(text) to authenticated;

create policy "produtos-fotos: admin envia" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'produtos-fotos' and public.foto_pode_enviar(name));

drop policy if exists "produtos-fotos: admin lê" on storage.objects;
create policy "produtos-fotos: admin lê" on storage.objects
  for select to authenticated
  using (bucket_id = 'produtos-fotos' and public.e_admin());

drop policy if exists "produtos-fotos: admin apaga" on storage.objects;
create policy "produtos-fotos: admin apaga" on storage.objects
  for delete to authenticated
  using (bucket_id = 'produtos-fotos' and public.e_admin());
-- sem política de update: uma foto nunca é substituída, só apagada e enviada outra


-- 3. admin_produto_fotos(dados): guardar a lista (ordem, juntar, tirar) -----
--    dados = { id, atualizado_em, fotos: ["bib-01/<uuid>.webp", ...] }
--    A primeira foto é a principal.
create or replace function public.admin_produto_fotos(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id    text := trim(coalesce(dados ->> 'id', ''));
  v_fotos text[];
  antes   public.produtos;
  depois  public.produtos;
  falta   text;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' or jsonb_typeof(dados -> 'fotos') is distinct from 'array' then
    raise exception 'Dados inválidos.';
  end if;
  if jsonb_array_length(dados -> 'fotos') > 5 then
    raise exception 'Cada produto pode ter no máximo 5 fotos.';
  end if;
  select coalesce(array_agg(f.valor order by f.pos), '{}') into v_fotos
  from jsonb_array_elements_text(dados -> 'fotos') with ordinality as f(valor, pos);

  select * into antes from public.produtos p where p.id = v_id for update;
  if not found then raise exception 'Este produto já não existe.'; end if;
  if (dados ->> 'atualizado_em') is null or (dados ->> 'atualizado_em')::timestamptz is distinct from antes.atualizado_em then
    raise exception 'Este produto foi alterado entretanto (noutra janela ou por outra pessoa). Recarregue a lista antes de mexer nas fotos.';
  end if;
  if not public.fotos_validas(v_id, v_fotos) then
    raise exception 'Lista de fotos inválida.';
  end if;
  select f into falta from unnest(v_fotos) f
  where not exists (select 1 from storage.objects o where o.bucket_id = 'produtos-fotos' and o.name = f)
  limit 1;
  if falta is not null then
    raise exception 'Uma das fotos não foi encontrada. Envie-a outra vez.';
  end if;

  update public.produtos p set fotos = v_fotos, atualizado_em = now()
  where p.id = v_id returning * into depois;

  if antes.fotos is distinct from depois.fotos then
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'produto alterado', jsonb_build_object('id', v_id,
            'mudancas', jsonb_build_object('fotos', jsonb_build_array(to_jsonb(antes.fotos), to_jsonb(depois.fotos)))));
  end if;
  return to_jsonb(depois);
end;
$$;
revoke all on function public.admin_produto_fotos(jsonb) from public, anon;
grant execute on function public.admin_produto_fotos(jsonb) to authenticated;


-- 4. admin_fotos_orfas(produto): ficheiros na pasta que não estão na lista --
--    (ex.: envio que falhou a meio). O painel apaga-os. Só os com mais de
--    10 minutos, para não apagar uma foto que está a ser juntada agora.
create or replace function public.admin_fotos_orfas(produto text)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if produto is null or produto !~ '^[a-z0-9]{2,4}-[0-9]{2,3}$' then
    return '{}';
  end if;
  return coalesce((
    select array_agg(o.name order by o.name)
    from storage.objects o
    where o.bucket_id = 'produtos-fotos'
      and o.name like produto || '/%'
      and o.created_at < now() - interval '10 minutes'
      and not exists (select 1 from public.produtos p where p.id = produto and o.name = any (p.fotos))
  ), '{}');
end;
$$;
revoke all on function public.admin_fotos_orfas(text) from public, anon;
grant execute on function public.admin_fotos_orfas(text) to authenticated;
