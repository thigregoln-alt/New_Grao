-- =====================================================================
-- Backoffice — avaliações, encomendas e histórico.
-- Correr DEPOIS de supabase-avaliacoes.sql, supabase-contas.sql,
-- supabase-apagar.sql e supabase-categorias.sql.
-- Pode correr-se mais de uma vez. Guia: docs/BACKOFFICE.md
--
-- - Avaliações: aprovar, rejeitar, responder, marcar "compra verificada",
--   apagar. Aparecem no site logo (o site lê-as ao vivo, sem Publicar).
--   As rejeitadas continuam a ser apagadas ao fim de 30 dias (pg_cron).
-- - Encomendas: só as de quem tem conta (são as únicas que o site grava).
--   O estado e a nota interna ficam em privado.encomendas_gestao, que o
--   cliente NÃO consegue ler (public.encomendas é legível pelo dono).
-- - Histórico: as últimas 300 ações do registo.
-- =====================================================================


-- 1. Avaliações ------------------------------------------------------------
create or replace function public.admin_avaliacoes_listar(filtro text)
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
  if filtro is not null and filtro not in ('pendente', 'aprovada', 'rejeitada') then
    raise exception 'Dados inválidos.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', a.id, 'criada_em', a.criada_em, 'produto_id', a.produto_id, 'produto_nome', p.nome,
             'autor', a.autor, 'classificacao', a.classificacao, 'titulo', a.titulo, 'texto', a.texto,
             'referencia_encomenda', a.referencia_encomenda,
             'encomenda_encontrada', a.referencia_encomenda is not null
               and exists (select 1 from public.encomendas e where e.numero = a.referencia_encomenda),
             'estado', a.estado, 'compra_verificada', a.compra_verificada,
             'resposta_atelier', a.resposta_atelier, 'aprovada_em', a.aprovada_em
           ) order by a.criada_em desc)
    from (select * from public.avaliacoes a
          where filtro is null or a.estado = filtro
          order by a.criada_em desc
          limit 300) a
    left join public.produtos p on p.id = a.produto_id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_avaliacoes_listar(text) from public, anon;
grant execute on function public.admin_avaliacoes_listar(text) to authenticated;

/* dados: { id, estado, compra_verificada, resposta } */
create or replace function public.admin_avaliacao_guardar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id       uuid;
  v_estado   text := dados ->> 'estado';
  v_resposta text := nullif(trim(coalesce(dados ->> 'resposta', '')), '');
  antes      public.avaliacoes;
  depois     public.avaliacoes;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' or jsonb_typeof(dados -> 'compra_verificada') is distinct from 'boolean' then
    raise exception 'Dados inválidos.';
  end if;
  begin
    v_id := (dados ->> 'id')::uuid;
  exception when others then
    raise exception 'Dados inválidos.';
  end;
  if v_estado is null or v_estado not in ('pendente', 'aprovada', 'rejeitada') then raise exception 'Dados inválidos.'; end if;
  if char_length(v_resposta) > 600 then raise exception 'A resposta pode ter no máximo 600 caracteres.'; end if;
  if v_resposta is not null and not public.texto_seguro(v_resposta) then
    raise exception 'A resposta não pode ter os caracteres < > ou $.';
  end if;

  select * into antes from public.avaliacoes a where a.id = v_id for update;
  if not found then raise exception 'Esta avaliação já não existe.'; end if;

  update public.avaliacoes a set
    estado = v_estado,
    compra_verificada = (dados ->> 'compra_verificada')::boolean,
    resposta_atelier = v_resposta
  where a.id = v_id
  returning * into depois;

  if antes.estado is distinct from depois.estado
     or antes.compra_verificada is distinct from depois.compra_verificada
     or antes.resposta_atelier is distinct from depois.resposta_atelier then
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'avaliação ' || depois.estado, jsonb_build_object('id', depois.produto_id, 'avaliacao', depois.id, 'autor', depois.autor));
  end if;
  return to_jsonb(depois);
end;
$$;
revoke all on function public.admin_avaliacao_guardar(jsonb) from public, anon;
grant execute on function public.admin_avaliacao_guardar(jsonb) to authenticated;

create or replace function public.admin_avaliacao_apagar(avaliacao uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  antes public.avaliacoes;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  delete from public.avaliacoes a where a.id = avaliacao returning * into antes;
  if not found then raise exception 'Esta avaliação já não existe.'; end if;
  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'avaliação apagada', jsonb_build_object('id', antes.produto_id, 'autor', antes.autor));
  return true;
end;
$$;
revoke all on function public.admin_avaliacao_apagar(uuid) from public, anon;
grant execute on function public.admin_avaliacao_apagar(uuid) to authenticated;


-- 2. Encomendas ------------------------------------------------------------
create table if not exists privado.encomendas_gestao (
  encomenda      uuid primary key references public.encomendas(id) on delete cascade,
  estado         text not null default 'nova'
                 check (estado in ('nova', 'paga', 'em_producao', 'enviada', 'concluida', 'cancelada')),
  nota           text not null default '' check (char_length(nota) <= 1000),
  atualizado_em  timestamptz not null default now(),
  atualizado_por uuid references auth.users(id) on delete set null
);
alter table privado.encomendas_gestao enable row level security;
revoke all on privado.encomendas_gestao from public, anon, authenticated;

/* As últimas 300. Os itens vêm como o cliente os gravou: o painel compara
   os preços com o catálogo e avisa se não baterem certo. */
create or replace function public.admin_encomendas_listar()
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
             'id', e.id, 'numero', e.numero, 'criada_em', e.criada_em, 'modo', e.modo,
             'itens', e.itens, 'subtotal', e.subtotal, 'portes', e.portes, 'total', e.total,
             'email', u.email, 'nome', pf.nome, 'telefone', pf.telefone,
             'morada', pf.morada, 'codigo_postal', pf.codigo_postal, 'localidade', pf.localidade,
             'estado', coalesce(g.estado, 'nova'), 'nota', coalesce(g.nota, ''),
             'gestao_em', g.atualizado_em
           ) order by e.criada_em desc)
    from (select * from public.encomendas e order by e.criada_em desc limit 300) e
    left join auth.users u on u.id = e.utilizador
    left join public.perfis pf on pf.id = e.utilizador
    left join privado.encomendas_gestao g on g.encomenda = e.id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_encomendas_listar() from public, anon;
grant execute on function public.admin_encomendas_listar() to authenticated;

/* dados: { id, estado, nota, gestao_em } (gestao_em = null se nunca foi mexida) */
create or replace function public.admin_encomenda_guardar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_estado text := dados ->> 'estado';
  v_nota   text := trim(coalesce(dados ->> 'nota', ''));
  v_numero text;
  antes    privado.encomendas_gestao;
  depois   privado.encomendas_gestao;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' then raise exception 'Dados inválidos.'; end if;
  begin
    v_id := (dados ->> 'id')::uuid;
  exception when others then
    raise exception 'Dados inválidos.';
  end;
  if v_estado is null or v_estado not in ('nova', 'paga', 'em_producao', 'enviada', 'concluida', 'cancelada') then
    raise exception 'Estado inválido.';
  end if;
  if char_length(v_nota) > 1000 then raise exception 'A nota pode ter no máximo 1000 caracteres.'; end if;

  select e.numero into v_numero from public.encomendas e where e.id = v_id;
  if v_numero is null then raise exception 'Esta encomenda já não existe (o cliente pode ter apagado a conta).'; end if;

  perform pg_advisory_xact_lock(hashtext('encomenda:' || v_id::text));
  select * into antes from privado.encomendas_gestao g where g.encomenda = v_id for update;
  if (dados ->> 'gestao_em') is distinct from null and not found then
    raise exception 'Esta encomenda foi alterada entretanto. Recarregue a lista.';
  end if;
  if found and ((dados ->> 'gestao_em') is null or (dados ->> 'gestao_em')::timestamptz is distinct from antes.atualizado_em) then
    raise exception 'Esta encomenda foi alterada entretanto (noutra janela ou por outra pessoa). Recarregue a lista.';
  end if;

  insert into privado.encomendas_gestao (encomenda, estado, nota, atualizado_em, atualizado_por)
  values (v_id, v_estado, v_nota, now(), auth.uid())
  on conflict (encomenda) do update
    set estado = excluded.estado, nota = excluded.nota,
        atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por
  returning * into depois;

  if coalesce(antes.estado, 'nova') is distinct from depois.estado or coalesce(antes.nota, '') is distinct from depois.nota then
    insert into privado.admin_registo (utilizador, acao, detalhe)
    values (auth.uid(), 'encomenda alterada', jsonb_build_object('id', v_numero,
            'estado', jsonb_build_array(coalesce(antes.estado, 'nova'), depois.estado)));
  end if;
  return jsonb_build_object('estado', depois.estado, 'nota', depois.nota, 'gestao_em', depois.atualizado_em);
end;
$$;
revoke all on function public.admin_encomenda_guardar(jsonb) from public, anon;
grant execute on function public.admin_encomenda_guardar(jsonb) to authenticated;


-- 3. Histórico (tudo menos as entradas, que estão no Painel) ----------------
create or replace function public.admin_historico()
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
    select jsonb_agg(jsonb_build_object('quando', h.quando, 'email', h.email, 'acao', h.acao, 'id', h.id, 'nome', h.nome) order by h.quando desc)
    from (select r.quando, u.email, r.acao, r.detalhe ->> 'id' as id,
                 coalesce(p.nome, r.detalhe ->> 'nome') as nome
          from privado.admin_registo r
          left join auth.users u on u.id = r.utilizador
          left join public.produtos p on p.id = r.detalhe ->> 'id'
          where r.acao <> 'entrada'
          order by r.quando desc
          limit 300) h
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_historico() from public, anon;
grant execute on function public.admin_historico() to authenticated;


-- 4. admin_resumo(): + encomendas por tratar, últimas alterações de tudo ----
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
    'encomendas_por_tratar', (select count(*) from public.encomendas e
                              left join privado.encomendas_gestao g on g.encomenda = e.id
                              where coalesce(g.estado, 'nova') in ('nova', 'paga', 'em_producao')),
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
      from (select r.quando, u.email, r.acao, r.detalhe ->> 'id' as id,
                   coalesce(p.nome, r.detalhe ->> 'nome') as nome
            from privado.admin_registo r
            left join auth.users u on u.id = r.utilizador
            left join public.produtos p on p.id = r.detalhe ->> 'id'
            where r.acao <> 'entrada'
            order by r.quando desc
            limit 10) a
    ), '[]'::jsonb)
  ) into resultado;
  return resultado;
end;
$$;
revoke all on function public.admin_resumo() from public, anon;
grant execute on function public.admin_resumo() to authenticated;
