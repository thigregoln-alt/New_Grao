-- =====================================================================
-- Backoffice — categorias: mudar o nome e o texto, a ordem, esconder.
-- Correr DEPOIS de supabase-produtos.sql. Pode correr-se mais de uma vez.
--
-- - Criar e apagar categorias NÃO é pelo backoffice: uma categoria nova
--   precisa de desenho (assets/categorias/<slug>.svg) e de ícone
--   (js/data/categoryArt.js). É trabalho de código (Thiago).
-- - Esconder uma categoria esconde também todos os produtos dela
--   (a regra de leitura pública de produtos já exige a categoria visível).
-- - Fica sempre pelo menos uma categoria visível.
-- - O endereço (slug) e o prefixo dos códigos não mudam.
-- =====================================================================


-- 1. admin_categorias_listar(): todas, com o nº de produtos ---------------
create or replace function public.admin_categorias_listar()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'slug', c.slug, 'nome', c.nome, 'texto_curto', c.texto_curto, 'prefixo', c.prefixo,
             'ordem', c.ordem, 'visivel', c.visivel, 'atualizado_em', c.atualizado_em,
             'produtos', (select count(*) from public.produtos p where p.categoria = c.slug),
             'produtos_visiveis', (select count(*) from public.produtos p where p.categoria = c.slug and p.visivel)
           ) order by c.ordem, c.slug)
    from public.categorias c
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_categorias_listar() from public, anon;
grant execute on function public.admin_categorias_listar() to authenticated;


-- 2. admin_categoria_guardar(dados): { slug, nome, texto_curto, visivel, atualizado_em }
create or replace function public.admin_categoria_guardar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slug    text := dados ->> 'slug';
  v_nome    text := trim(coalesce(dados ->> 'nome', ''));
  v_texto   text := trim(coalesce(dados ->> 'texto_curto', ''));
  v_visivel boolean;
  antes     public.categorias;
  depois    public.categorias;
  mudancas  jsonb := '{}'::jsonb;
  campo     text;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' or v_slug is null then
    raise exception 'Dados inválidos.';
  end if;
  if jsonb_typeof(dados -> 'visivel') is distinct from 'boolean' then
    raise exception 'Dados inválidos.';
  end if;
  v_visivel := (dados ->> 'visivel')::boolean;

  if char_length(v_nome) < 2 or char_length(v_nome) > 60 then raise exception 'O nome tem de ter entre 2 e 60 caracteres.'; end if;
  if char_length(v_texto) > 200 then raise exception 'O texto curto pode ter no máximo 200 caracteres.'; end if;
  if not (public.texto_seguro(v_nome) and public.texto_seguro(v_texto)) then
    raise exception 'Os textos não podem ter os caracteres < > ou $.';
  end if;

  perform pg_advisory_xact_lock(hashtext('categorias_visiveis'));
  select * into antes from public.categorias c where c.slug = v_slug for update;
  if not found then raise exception 'Esta categoria já não existe.'; end if;
  if (dados ->> 'atualizado_em') is null or (dados ->> 'atualizado_em')::timestamptz is distinct from antes.atualizado_em then
    raise exception 'Esta categoria foi alterada entretanto. Recarregue a lista antes de guardar.';
  end if;
  if exists (select 1 from public.categorias c where c.slug <> v_slug and lower(c.nome) = lower(v_nome)) then
    raise exception 'Já existe outra categoria com o nome "%".', v_nome;
  end if;
  if antes.visivel and not v_visivel
     and not exists (select 1 from public.categorias c where c.slug <> v_slug and c.visivel) then
    raise exception 'Tem de ficar pelo menos uma categoria visível no site.';
  end if;

  update public.categorias c set nome = v_nome, texto_curto = v_texto, visivel = v_visivel, atualizado_em = now()
  where c.slug = v_slug
  returning * into depois;

  foreach campo in array array['nome', 'texto_curto', 'visivel'] loop
    if to_jsonb(antes) -> campo is distinct from to_jsonb(depois) -> campo then
      mudancas := mudancas || jsonb_build_object(campo, jsonb_build_array(to_jsonb(antes) -> campo, to_jsonb(depois) -> campo));
    end if;
  end loop;
  if mudancas <> '{}'::jsonb then
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'categoria alterada', jsonb_build_object('id', v_slug, 'nome', depois.nome, 'mudancas', mudancas));
  end if;
  return to_jsonb(depois);
end;
$$;
revoke all on function public.admin_categoria_guardar(jsonb) from public, anon;
grant execute on function public.admin_categoria_guardar(jsonb) to authenticated;


-- 3. admin_categorias_ordenar(slugs): a lista TODA, pela ordem nova --------
create or replace function public.admin_categorias_ordenar(slugs text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('categorias_visiveis'));
  if slugs is null
     or cardinality(slugs) <> (select count(*) from public.categorias)
     or cardinality(slugs) <> (select count(distinct s) from unnest(slugs) s)
     or exists (select 1 from unnest(slugs) s where not exists (select 1 from public.categorias c where c.slug = s)) then
    raise exception 'A lista de categorias mudou entretanto. Recarregue a página.';
  end if;

  update public.categorias c set ordem = (x.pos - 1) * 10, atualizado_em = now()
  from unnest(slugs) with ordinality as x(slug, pos)
  where c.slug = x.slug and c.ordem is distinct from (x.pos - 1) * 10;

  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'categorias ordenadas', jsonb_build_object('ordem', to_jsonb(slugs)));

  return public.admin_categorias_listar();
end;
$$;
revoke all on function public.admin_categorias_ordenar(text[]) from public, anon;
grant execute on function public.admin_categorias_ordenar(text[]) to authenticated;
