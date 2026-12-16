-- =====================================================================
-- Estatísticas do site (secção "Estatísticas" do backoffice) e avisos.
-- Correr DEPOIS de supabase-destaques.sql, supabase-gestao.sql e
-- supabase-textos.sql. Pode correr-se mais de uma vez.
--
-- O que se conta (só de quem ACEITOU os cookies não-essenciais no aviso
-- do site — ver js/state/destaques.js):
--   - visitas por dia, por página, por origem (Google, Instagram…) e por
--     tipo de aparelho (telemóvel, tablet, computador);
--   - visitantes por dia (pessoas diferentes, contadas pelo resumo da
--     ligação — ver abaixo).
--
-- Privacidade (igual à contagem dos produtos, supabase-destaques.sql):
--   - o IP nunca é guardado. Fica só um resumo (hash SHA-256 do IP + dia +
--     um segredo que nunca sai da base de dados), apagado no dia seguinte;
--   - o que fica guardado são só totais por dia, sem nada sobre quem
--     visitou. Os totais com mais de 400 dias são apagados;
--   - sem cookies: nada é guardado no aparelho de quem visita.
--
-- Números reais (sem visitas falsas):
--   - só contam pedidos feitos de uma página do site por um browser
--     (privado.ligacao_do_site(), em supabase-destaques.sql): chamadas
--     diretas à API com curl/Python, robôs e testes em 127.0.0.1 ficam de fora;
--   - a mesma página aberta outra vez pela mesma ligação em menos de 30
--     minutos (F5, voltar atrás) não conta outra vez;
--   - no máximo 100 páginas por ligação e por dia, e um travão de
--     emergência de 3000 visitantes por dia (muito acima do normal: se for
--     atingido, é um ataque e o resto do dia deixa de contar);
--   - os dias são os de Portugal (Europe/Lisbon), não UTC;
--   - IPv6 conta pela rede (/64): o mesmo telemóvel não vira várias pessoas;
--   - quem gere o site não conta (marcado ao entrar no backoffice — ver
--     js/state/destaques.js);
--   - nos totais, as encomendas canceladas e as avaliações rejeitadas
--     (spam) não contam.
--
-- Segurança: o público só pode chamar registar_pagina() (que só aceita
-- páginas que existem e valores de uma lista fixa). As tabelas ficam no
-- esquema "privado": só as funções admin_* as leem.
-- =====================================================================


-- 1. Tabelas ---------------------------------------------------------------
create table if not exists privado.estatisticas_dia (
  dia         date not null,
  pagina      text not null,
  origem      text not null,
  dispositivo text not null,
  visitas     integer not null default 0 check (visitas >= 0),
  primary key (dia, pagina, origem, dispositivo)
);
create table if not exists privado.estatisticas_visitantes (
  dia         date primary key,
  visitantes  integer not null default 0 check (visitantes >= 0)
);
-- quem já contou hoje (só o resumo da ligação; apagado no dia seguinte)
create table if not exists privado.estatisticas_vistas (
  quem        text not null,
  dia         date not null,
  paginas     integer not null default 0,
  primary key (quem, dia)
);
-- última vez que cada ligação abriu cada página (para o F5 não contar).
-- Só o resumo da ligação; apagado no dia seguinte, como estatisticas_vistas.
create table if not exists privado.estatisticas_recentes (
  quem        text not null,
  pagina      text not null,
  em          timestamptz not null default now(),
  primary key (quem, pagina)
);
alter table privado.estatisticas_dia enable row level security;
alter table privado.estatisticas_recentes enable row level security;
alter table privado.estatisticas_visitantes enable row level security;
alter table privado.estatisticas_vistas enable row level security;
revoke all on privado.estatisticas_dia, privado.estatisticas_visitantes, privado.estatisticas_vistas, privado.estatisticas_recentes from public, anon, authenticated;


-- 2. registar_pagina(pagina, origem, dispositivo): chamado pelo site --------
--    pagina: nome do ficheiro sem .html ("inicio" para a página inicial)
--    origem: de onde veio (lista fixa; "interno" = veio de outra página do site)
--    dispositivo: telemovel | tablet | computador
create or replace function public.registar_pagina(pagina text, origem text, dispositivo text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  max_paginas_por_dia     constant int := 100;    -- por ligação (trava abusos)
  max_visitantes_por_dia  constant int := 3000;   -- travão de emergência (ataque)
  repetir_depois          constant interval := interval '30 minutes';
  hoje        date := (now() at time zone 'Europe/Lisbon')::date;   -- o dia em Portugal
  ip          text;
  v_quem      text;
  ja_visto    boolean;
  vistas      integer;
  contou      integer;
begin
  if dispositivo is null or dispositivo not in ('telemovel', 'tablet', 'computador') then return; end if;
  if origem is null or origem not in ('direto', 'interno', 'google', 'bing', 'instagram', 'facebook', 'whatsapp', 'tiktok', 'pinterest', 'youtube', 'email', 'outro') then return; end if;
  -- só páginas que existem (fixas, ou a de um produto que existe)
  if pagina is null or not (
       pagina in ('inicio', 'loja', 'sobre', 'projetos', 'contacto', 'faq', 'envios', 'trocas', 'termos',
                  'privacidade', 'avaliacoes', 'carrinho', 'checkout', 'favoritos', 'conta', '404')
       or (pagina like 'produto-%' and exists (select 1 from public.produtos p where 'produto-' || p.slug = pagina))
     ) then
    return;
  end if;

  -- só pedidos feitos de uma página do site por um browser (supabase-destaques.sql, 2b)
  ip := privado.ligacao_do_site();
  if ip is null then return; end if;
  v_quem := encode(sha256(convert_to((select valor from privado.segredo) || hoje::text || ip, 'UTF8')), 'hex');

  -- a mesma página outra vez em menos de 30 minutos (F5, voltar atrás): não conta
  insert into privado.estatisticas_recentes as r (quem, pagina, em)
  values (v_quem, pagina, now())
  on conflict on constraint estatisticas_recentes_pkey do update set em = excluded.em
    where r.em < now() - repetir_depois;
  get diagnostics contou = row_count;
  if contou = 0 then return; end if;

  -- pessoa nova hoje, mas o dia já passou o travão de emergência: não conta
  if not exists (select 1 from privado.estatisticas_vistas v where v.quem = v_quem and v.dia = hoje)
     and coalesce((select t.visitantes from privado.estatisticas_visitantes t where t.dia = hoje), 0) >= max_visitantes_por_dia then
    return;
  end if;

  -- "on conflict on constraint": os nomes das colunas são iguais aos dos parâmetros
  insert into privado.estatisticas_vistas as v (quem, dia, paginas)
  values (v_quem, hoje, 1)
  on conflict on constraint estatisticas_vistas_pkey do update set paginas = v.paginas + 1
  returning (xmax <> 0), v.paginas into ja_visto, vistas;
  if vistas > max_paginas_por_dia then return; end if;

  if not ja_visto then
    -- pessoa nova hoje: conta como visitante e faz a limpeza (uma vez por pessoa e por dia)
    insert into privado.estatisticas_visitantes as t (dia, visitantes) values (hoje, 1)
    on conflict on constraint estatisticas_visitantes_pkey do update set visitantes = t.visitantes + 1;
    delete from privado.estatisticas_vistas where dia < hoje;
    delete from privado.estatisticas_recentes where (em at time zone 'Europe/Lisbon')::date < hoje;
    delete from privado.estatisticas_dia where dia < hoje - 400;
    delete from privado.estatisticas_visitantes where dia < hoje - 400;
  end if;

  insert into privado.estatisticas_dia as e (dia, pagina, origem, dispositivo, visitas)
  values (hoje, pagina, origem, dispositivo, 1)
  on conflict on constraint estatisticas_dia_pkey do update set visitas = e.visitas + 1;
end;
$$;
revoke all on function public.registar_pagina(text, text, text) from public, anon, authenticated;
grant execute on function public.registar_pagina(text, text, text) to anon, authenticated;


-- Limpeza diária (pg_cron, já usado pelas avaliações): os resumos das
-- ligações do dia anterior saem logo a seguir à meia-noite, mesmo que
-- ninguém visite o site (a Política de Privacidade diz "até ao fim desse dia").
select cron.unschedule('apagar-estatisticas-vistas') where exists (select 1 from cron.job where jobname = 'apagar-estatisticas-vistas');
-- (o pg_cron corre em UTC: às 00:05 UTC já é o dia seguinte também em Portugal)
select cron.schedule('apagar-estatisticas-vistas', '5 0 * * *', $$
  delete from privado.estatisticas_vistas where dia < (now() at time zone 'Europe/Lisbon')::date;
  delete from privado.estatisticas_recentes where (em at time zone 'Europe/Lisbon')::date < (now() at time zone 'Europe/Lisbon')::date;
$$);


-- 3. admin_estatisticas(dias): tudo o que a secção Estatísticas mostra -----
create or replace function public.admin_estatisticas(dias integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  hoje  date;
  desde date;
  antes date;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if dias is null or dias not in (7, 30, 90, 365) then raise exception 'Dados inválidos.'; end if;
  hoje  := (now() at time zone 'Europe/Lisbon')::date;
  desde := hoje - (dias - 1);
  antes := desde - dias;   -- o período anterior, para comparar

  return jsonb_build_object(
    'desde', desde,
    'por_dia', coalesce((
      select jsonb_agg(jsonb_build_object('dia', d.dia, 'visitas', coalesce(v.visitas, 0), 'visitantes', coalesce(u.visitantes, 0)) order by d.dia)
      from generate_series(desde, hoje, interval '1 day') as d(dia)
      left join (select e.dia, sum(e.visitas)::int as visitas from privado.estatisticas_dia e where e.dia >= desde group by e.dia) v on v.dia = d.dia
      left join privado.estatisticas_visitantes u on u.dia = d.dia
    ), '[]'::jsonb),
    'totais', jsonb_build_object(
      'visitas', (select coalesce(sum(e.visitas), 0) from privado.estatisticas_dia e where e.dia >= desde),
      'visitantes', (select coalesce(sum(u.visitantes), 0) from privado.estatisticas_visitantes u where u.dia >= desde),
      'visitas_antes', (select coalesce(sum(e.visitas), 0) from privado.estatisticas_dia e where e.dia >= antes and e.dia < desde),
      'visitantes_antes', (select coalesce(sum(u.visitantes), 0) from privado.estatisticas_visitantes u where u.dia >= antes and u.dia < desde),
      -- canceladas não contam (podem ser encomendas falsas ou desistências)
      'encomendas', (select count(*) from public.encomendas c
                     where (c.criada_em at time zone 'Europe/Lisbon')::date >= desde
                       and not exists (select 1 from privado.encomendas_gestao g where g.encomenda = c.id and g.estado = 'cancelada')),
      'encomendas_valor', (select coalesce(sum(c.total), 0) from public.encomendas c
                     where (c.criada_em at time zone 'Europe/Lisbon')::date >= desde
                       and not exists (select 1 from privado.encomendas_gestao g where g.encomenda = c.id and g.estado = 'cancelada')),
      -- rejeitadas (spam) não contam
      'avaliacoes', (select count(*) from public.avaliacoes a
                     where (a.criada_em at time zone 'Europe/Lisbon')::date >= desde and a.estado <> 'rejeitada'),
      'avaliacoes_media', (select round(avg(a.classificacao), 1) from public.avaliacoes a where a.estado = 'aprovada')
    ),
    'paginas', coalesce((
      select jsonb_agg(jsonb_build_object('pagina', x.pagina, 'nome', x.nome, 'visitas', x.visitas) order by x.visitas desc)
      from (select e.pagina, p.nome, sum(e.visitas)::int as visitas
            from privado.estatisticas_dia e
            left join public.produtos p on 'produto-' || p.slug = e.pagina
            where e.dia >= desde
            group by e.pagina, p.nome
            order by 3 desc limit 15) x
    ), '[]'::jsonb),
    'origens', coalesce((
      select jsonb_agg(jsonb_build_object('origem', x.origem, 'visitas', x.visitas) order by x.visitas desc)
      from (select e.origem, sum(e.visitas)::int as visitas
            from privado.estatisticas_dia e
            where e.dia >= desde and e.origem <> 'interno'
            group by e.origem) x
    ), '[]'::jsonb),
    'dispositivos', coalesce((
      select jsonb_agg(jsonb_build_object('dispositivo', x.dispositivo, 'visitas', x.visitas) order by x.visitas desc)
      from (select e.dispositivo, sum(e.visitas)::int as visitas
            from privado.estatisticas_dia e
            where e.dia >= desde
            group by e.dispositivo) x
    ), '[]'::jsonb),
    'produtos_encomendados', coalesce((
      select jsonb_agg(jsonb_build_object('produto', x.produto, 'nome', x.nome, 'quantidade', x.quantidade) order by x.quantidade desc)
      from (select i ->> 'produto' as produto, coalesce(p.nome, max(i ->> 'nome')) as nome,
                   sum(case when (i ->> 'quantidade') ~ '^[0-9]{1,3}$' then (i ->> 'quantidade')::int else 0 end)::int as quantidade
            from public.encomendas c
            cross join lateral jsonb_array_elements(c.itens) i
            left join public.produtos p on p.id = i ->> 'produto'
            where (c.criada_em at time zone 'Europe/Lisbon')::date >= desde
              and not exists (select 1 from privado.encomendas_gestao g where g.encomenda = c.id and g.estado = 'cancelada')
            group by i ->> 'produto', p.nome
            order by 3 desc limit 10) x
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.admin_estatisticas(integer) from public, anon;
grant execute on function public.admin_estatisticas(integer) to authenticated;


-- 4. admin_avisos(): o que há de novo (o painel pergunta de minuto a minuto)
create or replace function public.admin_avisos()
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
    'avaliacoes_pendentes', (select count(*) from public.avaliacoes a where a.estado = 'pendente'),
    'encomendas_novas', (select count(*) from public.encomendas e
                         left join privado.encomendas_gestao g on g.encomenda = e.id
                         where g.encomenda is null or g.estado = 'nova'),
    'ultima_encomenda', (select max(e.criada_em) from public.encomendas e),
    'ultima_avaliacao', (select max(a.criada_em) from public.avaliacoes a where a.estado = 'pendente')
  );
end;
$$;
revoke all on function public.admin_avisos() from public, anon;
grant execute on function public.admin_avisos() to authenticated;


-- 5. Estrelas no Google: aprovar/rejeitar/apagar avaliações também conta
--    como "Há alterações por publicar" (a publicação passa a escrever as
--    estrelas no JSON-LD das páginas — workflow com --com-avaliacoes).
create or replace function public.admin_publicacao_estado()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ultima    privado.publicacoes;
  email     text;
  mudou_em  timestamptz;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  select * into ultima from privado.publicacoes p where p.estado = 'enviada' order by p.pedida_em desc limit 1;
  select u.email into email from auth.users u where u.id = ultima.utilizador;
  select greatest((select max(atualizado_em) from public.produtos),
                  (select max(atualizado_em) from public.categorias),
                  (select max(atualizado_em) from public.conteudo),
                  (select max(apagado_em) from privado.produtos_apagados),
                  (select max(r.quando) from privado.admin_registo r
                    where r.acao in ('avaliação aprovada', 'avaliação rejeitada', 'avaliação pendente', 'avaliação apagada'))) into mudou_em;
  return jsonb_build_object(
    'ultima_em', ultima.pedida_em,
    'ultima_email', email,
    'mudou_em', mudou_em,
    'por_publicar', ultima.id is null or mudou_em > ultima.pedida_em
  );
end;
$$;
revoke all on function public.admin_publicacao_estado() from public, anon;
grant execute on function public.admin_publicacao_estado() to authenticated;
