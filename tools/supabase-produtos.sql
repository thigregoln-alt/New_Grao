-- =====================================================================
-- Backoffice — fase 2a: categorias e produtos no Supabase.
-- Correr DEPOIS de tools/supabase-admin.sql. Pode correr-se mais de uma vez.
-- Guia: docs/BACKOFFICE.md
--
-- - O público (chave publishable) só LÊ categorias e produtos visíveis.
--   É isso que tools/ler-supabase.js usa para escrever js/data/products.js.
-- - Só o admin (e_admin(): privado.admins + 2.º fator) cria e altera,
--   e só pelas funções admin_* (validam tudo e guardam o registo).
-- - Esconder: visivel = false. Apagar: tools/supabase-apagar.sql (fica
--   uma cópia em privado.produtos_apagados, para repor).
-- - id e slug não mudam depois de criados (o link da página partia).
-- - Os textos não podem ter < > $ nem caracteres de controlo: vão parar
--   ao HTML e ao JSON-LD das páginas, e o $ estraga o .replace() do gerador.
-- =====================================================================


-- 1. Texto seguro para as páginas ---------------------------------------
create or replace function public.texto_seguro(t text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select t is not null and t !~ '[<>$\x01-\x08\x0b\x0c\x0e-\x1f\x7f]';
$$;
revoke all on function public.texto_seguro(text) from public, anon, authenticated;


-- 2. Categorias ---------------------------------------------------------
create table if not exists public.categorias (
  slug         text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  nome         text not null check (char_length(nome) between 2 and 60 and public.texto_seguro(nome)),
  texto_curto  text not null default '' check (char_length(texto_curto) <= 200 and public.texto_seguro(texto_curto)),
  prefixo      text not null unique check (prefixo ~ '^[a-z0-9]{2,4}$'),
  ordem        integer not null default 0 check (ordem between 0 and 9999),
  visivel      boolean not null default true,
  atualizado_em timestamptz not null default now()
);


-- 3. Produtos -----------------------------------------------------------
create table if not exists public.produtos (
  id            text primary key check (id ~ '^[a-z0-9]{2,4}-[0-9]{2,3}$'),
  slug          text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  categoria     text not null references public.categorias(slug) on update cascade,
  nome          text not null check (char_length(nome) between 2 and 120 and public.texto_seguro(nome)),
  preco         numeric(8,2) not null check (preco > 0 and preco <= 10000),
  descricao     text not null check (char_length(descricao) between 1 and 400 and public.texto_seguro(descricao)),
  texto_longo   text not null default '' check (char_length(texto_longo) <= 3000 and public.texto_seguro(texto_longo)),
  stock         integer not null default 0 check (stock between 0 and 9999),
  tags          text[] not null default '{}' check (cardinality(tags) <= 8 and public.texto_seguro(array_to_string(tags, ' ')) and char_length(array_to_string(tags, '')) <= 300),
  visivel       boolean not null default true,
  ordem         integer not null default 0 check (ordem between 0 and 99999),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists produtos_categoria on public.produtos (categoria, ordem);

-- Cópia dos produtos apagados no backoffice (para repor). Está aqui, e não
-- em supabase-apagar.sql, porque admin_produto_guardar também a lê: um
-- código de produto apagado nunca volta a ser dado a um produto novo.
create table if not exists privado.produtos_apagados (
  id          text primary key,
  slug        text not null,
  nome        text not null,
  dados       jsonb not null,
  apagado_por uuid references auth.users(id) on delete set null,
  apagado_em  timestamptz not null default now()
);
alter table privado.produtos_apagados enable row level security;
revoke all on privado.produtos_apagados from public, anon, authenticated;


-- 4. Leitura pública: só o que está visível --------------------------------
alter table public.categorias enable row level security;
alter table public.produtos enable row level security;

revoke all on public.categorias, public.produtos from public, anon, authenticated;
grant select (slug, nome, texto_curto, ordem, visivel) on public.categorias to anon, authenticated;
grant select (id, slug, categoria, nome, preco, descricao, texto_longo, stock, tags, visivel, ordem) on public.produtos to anon, authenticated;

drop policy if exists "categorias: ler visíveis" on public.categorias;
create policy "categorias: ler visíveis" on public.categorias
  for select to anon, authenticated
  using (visivel);

drop policy if exists "produtos: ler visíveis" on public.produtos;
create policy "produtos: ler visíveis" on public.produtos
  for select to anon, authenticated
  using (visivel and exists (select 1 from public.categorias c where c.slug = categoria and c.visivel));
-- sem políticas de insert/update/delete: só as funções admin_* escrevem


-- 5. admin_produtos_listar(): tudo, incluindo os escondidos -----------------
create or replace function public.admin_produtos_listar()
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
  return jsonb_build_object(
    'categorias', coalesce((select jsonb_agg(to_jsonb(c) order by c.ordem, c.slug) from public.categorias c), '[]'::jsonb),
    'produtos', coalesce((select jsonb_agg(to_jsonb(p) order by p.ordem, p.id) from public.produtos p), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.admin_produtos_listar() from public, anon;
grant execute on function public.admin_produtos_listar() to authenticated;


-- 6. admin_produto_guardar(dados): criar (sem id) ou alterar (com id) -------
--    Alterar exige dados.atualizado_em igual ao da base de dados: se outra
--    pessoa mudou o produto entretanto, dá erro em vez de apagar o trabalho dela.
--    Erros para a pessoa ler: errcode P0001, texto em message.
create or replace function public.admin_produto_guardar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id        text := nullif(trim(dados ->> 'id'), '');
  v_slug      text := lower(trim(coalesce(dados ->> 'slug', '')));
  v_categoria text := trim(coalesce(dados ->> 'categoria', ''));
  v_nome      text := trim(coalesce(dados ->> 'nome', ''));
  v_descricao text := trim(coalesce(dados ->> 'descricao', ''));
  v_longo     text := trim(coalesce(dados ->> 'texto_longo', ''));
  v_preco     numeric;
  v_stock     integer;
  v_visivel   boolean := coalesce((dados ->> 'visivel')::boolean, true);
  v_tags      text[];
  v_prefixo   text;
  antes       public.produtos;
  depois      public.produtos;
  mudancas    jsonb := '{}'::jsonb;
  campo       text;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' then
    raise exception 'Dados inválidos.';
  end if;

  -- números
  begin
    v_preco := round((dados ->> 'preco')::numeric, 2);
    v_stock := (dados ->> 'stock')::integer;
  exception when others then
    raise exception 'O preço e o stock têm de ser números.';
  end;
  if v_preco is null or v_preco <= 0 or v_preco > 10000 then raise exception 'O preço tem de estar entre 0,01 € e 10 000 €.'; end if;
  if v_stock is null or v_stock < 0 or v_stock > 9999 then raise exception 'O stock tem de estar entre 0 e 9999.'; end if;

  -- textos
  if char_length(v_nome) < 2 or char_length(v_nome) > 120 then raise exception 'O nome tem de ter entre 2 e 120 caracteres.'; end if;
  if char_length(v_descricao) < 1 or char_length(v_descricao) > 400 then raise exception 'A descrição curta tem de ter entre 1 e 400 caracteres.'; end if;
  if char_length(v_longo) > 3000 then raise exception 'O texto longo pode ter no máximo 3000 caracteres.'; end if;
  if not (public.texto_seguro(v_nome) and public.texto_seguro(v_descricao) and public.texto_seguro(v_longo)) then
    raise exception 'Os textos não podem ter os caracteres < > ou $.';
  end if;

  -- tags
  if dados ? 'tags' and jsonb_typeof(dados -> 'tags') <> 'array' then raise exception 'Etiquetas inválidas.'; end if;
  -- sem repetidas (maiúsculas/minúsculas iguais), pela ordem em que vieram
  select coalesce(array_agg(x.t order by x.pos), '{}') into v_tags
  from (select distinct on (lower(trim(e.valor))) trim(e.valor) as t, e.pos
        from jsonb_array_elements_text(coalesce(dados -> 'tags', '[]'::jsonb)) with ordinality as e(valor, pos)
        where trim(e.valor) <> ''
        order by lower(trim(e.valor)), e.pos) x;
  if cardinality(v_tags) > 8 then raise exception 'No máximo 8 etiquetas.'; end if;
  if exists (select 1 from unnest(v_tags) t where char_length(t) > 40) then raise exception 'Cada etiqueta pode ter no máximo 40 caracteres.'; end if;
  if not public.texto_seguro(array_to_string(v_tags, ' ')) then raise exception 'As etiquetas não podem ter os caracteres < > ou $.'; end if;

  -- categoria
  select c.prefixo into v_prefixo from public.categorias c where c.slug = v_categoria;
  if v_prefixo is null then raise exception 'Escolha uma categoria.'; end if;

  if v_id is null then
    -- CRIAR: id = prefixo da categoria + próximo número; slug escolhido pela página
    if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(v_slug) > 80 then
      raise exception 'O endereço da página só pode ter letras minúsculas, números e hífens.';
    end if;
    if exists (select 1 from public.produtos p where p.slug = v_slug) then
      raise exception 'Já existe um produto com o endereço "%". Mude o nome ou o endereço.', v_slug;
    end if;
    perform pg_advisory_xact_lock(hashtext('produtos_novo_id'));
    -- conta também os apagados (privado.produtos_apagados): um código nunca
    -- volta a ser usado, porque carrinhos e encomendas antigas apontam para ele
    select v_prefixo || '-' || lpad((coalesce(max(substring(x.id from '-([0-9]+)$')::int), 0) + 1)::text, 2, '0')
      into v_id
      from (select p.id from public.produtos p
            union all
            select a.id from privado.produtos_apagados a) x
      where x.id like v_prefixo || '-%';
    insert into public.produtos (id, slug, categoria, nome, preco, descricao, texto_longo, stock, tags, visivel, ordem)
    values (v_id, v_slug, v_categoria, v_nome, v_preco, v_descricao, v_longo, v_stock, v_tags, v_visivel,
            coalesce((select max(p.ordem) + 10 from public.produtos p), 0))
    returning * into depois;
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'produto criado', jsonb_build_object('id', depois.id, 'nome', depois.nome, 'preco', depois.preco));
    return to_jsonb(depois);
  end if;

  -- ALTERAR
  select * into antes from public.produtos p where p.id = v_id for update;
  if not found then raise exception 'Este produto já não existe.'; end if;
  if (dados ->> 'atualizado_em') is null or (dados ->> 'atualizado_em')::timestamptz is distinct from antes.atualizado_em then
    raise exception 'Este produto foi alterado entretanto (noutra janela ou por outra pessoa). Recarregue a lista antes de guardar.';
  end if;

  update public.produtos p set
    categoria = v_categoria, nome = v_nome, preco = v_preco, descricao = v_descricao,
    texto_longo = v_longo, stock = v_stock, tags = v_tags, visivel = v_visivel,
    atualizado_em = now()
  where p.id = v_id
  returning * into depois;

  foreach campo in array array['categoria', 'nome', 'preco', 'descricao', 'texto_longo', 'stock', 'tags', 'visivel'] loop
    if to_jsonb(antes) -> campo is distinct from to_jsonb(depois) -> campo then
      mudancas := mudancas || jsonb_build_object(campo, jsonb_build_array(to_jsonb(antes) -> campo, to_jsonb(depois) -> campo));
    end if;
  end loop;
  if mudancas <> '{}'::jsonb then
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'produto alterado', jsonb_build_object('id', v_id, 'mudancas', mudancas));
  end if;
  return to_jsonb(depois);
end;
$$;
revoke all on function public.admin_produto_guardar(jsonb) from public, anon;
grant execute on function public.admin_produto_guardar(jsonb) to authenticated;


-- 7. admin_resumo(): agora com o nome dos mais vistos e o stock baixo --------
create or replace function public.admin_resumo()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  resultado jsonb;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'avaliacoes_pendentes', (select count(*) from public.avaliacoes where estado = 'pendente'),
    'encomendas_total',     (select count(*) from public.encomendas),
    'encomendas_7_dias',    (select count(*) from public.encomendas where criada_em > now() - interval '7 days'),
    'clientes',             (select count(*) from public.perfis),
    'stock_baixo', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'nome', p.nome, 'stock', p.stock) order by p.stock, p.nome)
      from public.produtos p where p.visivel and p.stock <= 3
    ), '[]'::jsonb),
    'mais_vistos', coalesce((
      select jsonb_agg(jsonb_build_object('produto_id', v.produto_id, 'nome', v.nome, 'visitas', v.visitas) order by v.visitas desc)
      from (select m.produto_id, p.nome, m.visitas
            from public.produtos_mais_vistos m
            left join public.produtos p on p.id = m.produto_id
            order by m.visitas desc limit 5) v
    ), '[]'::jsonb),
    'entradas', coalesce((
      select jsonb_agg(jsonb_build_object('quando', e.quando, 'email', e.email) order by e.quando desc)
      from (select r.quando, u.email
            from privado.admin_registo r
            left join auth.users u on u.id = r.utilizador
            where r.acao = 'entrada'
            order by r.quando desc
            limit 10) e
    ), '[]'::jsonb),
    'alteracoes', coalesce((
      select jsonb_agg(jsonb_build_object('quando', a.quando, 'email', a.email, 'acao', a.acao, 'id', a.id, 'nome', a.nome) order by a.quando desc)
      from (select r.quando, u.email, r.acao, r.detalhe ->> 'id' as id, p.nome
            from privado.admin_registo r
            left join auth.users u on u.id = r.utilizador
            left join public.produtos p on p.id = r.detalhe ->> 'id'
            where r.acao in ('produto criado', 'produto alterado')
            order by r.quando desc
            limit 10) a
    ), '[]'::jsonb)
  ) into resultado;
  return resultado;
end;
$$;
revoke all on function public.admin_resumo() from public, anon;
grant execute on function public.admin_resumo() to authenticated;
