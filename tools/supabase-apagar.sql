-- =====================================================================
-- Backoffice — apagar produtos (e repor).
-- Correr DEPOIS de supabase-produtos.sql e supabase-fotos.sql.
-- Pode correr-se mais de uma vez. Guia: docs/BACKOFFICE.md
--
-- - Apagar tira o produto da base de dados e apaga as avaliações dele.
--   Fica uma cópia (sem fotos) em privado.produtos_apagados, para repor.
-- - As fotos: a função devolve a lista e o painel apaga os ficheiros.
--   Se algum ficar para trás, admin_fotos_orfas_todas() encontra-o.
-- - Na publicação seguinte, o gerador apaga a página produto-<slug>.html
--   (tools/gerar-paginas.js --apagar-paginas-antigas, no workflow).
-- - Repor: volta ESCONDIDO e sem fotos, para a dona rever antes de o
--   mostrar. O código (id) é o mesmo de antes.
-- =====================================================================


-- 1. admin_produto_apagar(dados): { id, atualizado_em } ------------------
create or replace function public.admin_produto_apagar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id   text := dados ->> 'id';
  antes  public.produtos;
  n_aval integer;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' or v_id is null or v_id !~ '^[a-z0-9]{2,4}-[0-9]{2,3}$' then
    raise exception 'Dados inválidos.';
  end if;

  select * into antes from public.produtos p where p.id = v_id for update;
  if not found then raise exception 'Este produto já não existe.'; end if;
  if (dados ->> 'atualizado_em') is null or (dados ->> 'atualizado_em')::timestamptz is distinct from antes.atualizado_em then
    raise exception 'Este produto foi alterado entretanto (noutra janela ou por outra pessoa). Recarregue a lista antes de apagar.';
  end if;

  -- avaliações e visitas deste produto deixam de fazer sentido
  delete from public.avaliacoes a where a.produto_id = v_id;
  get diagnostics n_aval = row_count;
  delete from public.visualizacoes v where v.produto_id = v_id;
  delete from privado.visualizacoes_vistas v where v.produto_id = v_id;

  insert into privado.produtos_apagados (id, slug, nome, dados, apagado_por, apagado_em)
  values (antes.id, antes.slug, antes.nome, to_jsonb(antes) - 'fotos', auth.uid(), now())
  on conflict (id) do update
    set slug = excluded.slug, nome = excluded.nome, dados = excluded.dados,
        apagado_por = excluded.apagado_por, apagado_em = excluded.apagado_em;

  delete from public.produtos p where p.id = v_id;

  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'produto apagado', jsonb_build_object('id', v_id, 'nome', antes.nome, 'avaliacoes_apagadas', n_aval));

  return jsonb_build_object('id', v_id, 'nome', antes.nome, 'fotos', to_jsonb(antes.fotos), 'avaliacoes_apagadas', n_aval);
end;
$$;
revoke all on function public.admin_produto_apagar(jsonb) from public, anon;
grant execute on function public.admin_produto_apagar(jsonb) to authenticated;


-- 2. admin_produtos_apagados(): os últimos 100 ---------------------------
create or replace function public.admin_produtos_apagados()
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
             'id', x.id, 'nome', x.nome, 'categoria', x.categoria, 'preco', x.preco,
             'apagado_em', x.apagado_em, 'email', x.email,
             'pode_repor', x.pode_repor
           ) order by x.apagado_em desc)
    from (select a.id, a.nome, a.dados ->> 'categoria' as categoria, a.dados -> 'preco' as preco,
                 a.apagado_em, u.email,
                 not exists (select 1 from public.produtos p where p.slug = a.slug)
                   and exists (select 1 from public.categorias c where c.slug = a.dados ->> 'categoria') as pode_repor
          from privado.produtos_apagados a
          left join auth.users u on u.id = a.apagado_por
          order by a.apagado_em desc
          limit 100) x
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_produtos_apagados() from public, anon;
grant execute on function public.admin_produtos_apagados() to authenticated;


-- 3. admin_produto_repor(produto): volta escondido e sem fotos -----------
create or replace function public.admin_produto_repor(produto text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  copia  privado.produtos_apagados;
  velho  public.produtos;
  depois public.produtos;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if produto is null or produto !~ '^[a-z0-9]{2,4}-[0-9]{2,3}$' then
    raise exception 'Dados inválidos.';
  end if;

  select * into copia from privado.produtos_apagados a where a.id = produto for update;
  if not found then raise exception 'Este produto já não está na lista dos apagados.'; end if;
  if exists (select 1 from public.produtos p where p.id = copia.id) then
    raise exception 'Já existe um produto com o código %.', copia.id;
  end if;
  if exists (select 1 from public.produtos p where p.slug = copia.slug) then
    raise exception 'Já existe outro produto com o endereço "%". Não dá para repor este.', copia.slug;
  end if;

  velho := jsonb_populate_record(null::public.produtos, copia.dados);
  if not exists (select 1 from public.categorias c where c.slug = velho.categoria) then
    raise exception 'A categoria deste produto já não existe.';
  end if;

  -- as restrições da tabela voltam a validar tudo
  insert into public.produtos (id, slug, categoria, nome, preco, descricao, texto_longo, stock, tags, visivel, ordem, criado_em, atualizado_em, fotos)
  values (velho.id, velho.slug, velho.categoria, velho.nome, velho.preco, velho.descricao, velho.texto_longo,
          velho.stock, velho.tags, false, velho.ordem, coalesce(velho.criado_em, now()), now(), '{}')
  returning * into depois;

  delete from privado.produtos_apagados a where a.id = produto;

  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'produto reposto', jsonb_build_object('id', depois.id, 'nome', depois.nome));

  return to_jsonb(depois);
end;
$$;
revoke all on function public.admin_produto_repor(text) from public, anon;
grant execute on function public.admin_produto_repor(text) to authenticated;


-- 4. admin_fotos_orfas_todas(): ficheiros de fotos que nenhum produto usa --
--    (ex.: de um produto apagado, se apagar o ficheiro falhou). Só os com
--    mais de 10 minutos, para não apagar uma foto que está a ser juntada.
create or replace function public.admin_fotos_orfas_todas()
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
  return coalesce((
    select array_agg(o.name order by o.name)
    from (select o.name
          from storage.objects o
          where o.bucket_id = 'produtos-fotos'
            and o.created_at < now() - interval '10 minutes'
            and not exists (select 1 from public.produtos p where o.name = any (p.fotos))
          order by o.name
          limit 200) o
  ), '{}');
end;
$$;
revoke all on function public.admin_fotos_orfas_todas() from public, anon;
grant execute on function public.admin_fotos_orfas_todas() to authenticated;
