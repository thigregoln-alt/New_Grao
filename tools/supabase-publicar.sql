-- =====================================================================
-- Backoffice — fase 2b: botão Publicar.
-- Correr DEPOIS de tools/supabase-admin.sql e tools/supabase-produtos.sql.
-- Pode correr-se mais de uma vez. Guia: docs/BACKOFFICE.md
--
-- O botão chama a Edge Function "publicar" (supabase/functions/publicar),
-- que usa estas funções com o token da própria pessoa (por isso e_admin()
-- vale aqui também) e só depois chama o GitHub com o token secreto.
-- =====================================================================


-- 1. Pedidos de publicação -----------------------------------------------
create table if not exists privado.publicacoes (
  id          bigint generated always as identity primary key,
  utilizador  uuid,
  pedida_em   timestamptz not null default now(),
  estado      text not null default 'pedida' check (estado in ('pedida', 'enviada', 'erro')),
  detalhe     text not null default '' check (char_length(detalhe) <= 300)
);
create index if not exists publicacoes_pedida_em on privado.publicacoes (pedida_em desc);
alter table privado.publicacoes enable row level security;
revoke all on privado.publicacoes from public, anon, authenticated;


-- 2. admin_publicacao_pedir(): regista o pedido (no máximo 1 por minuto) ----
create or replace function public.admin_publicacao_pedir()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  novo bigint;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  -- um de cada vez em todo o site (dois admins a carregar ao mesmo tempo)
  perform pg_advisory_xact_lock(hashtext('publicar_site'));
  if exists (select 1 from privado.publicacoes p
             where p.estado <> 'erro' and p.pedida_em > now() - interval '1 minute') then
    raise exception 'Já foi pedida uma publicação há menos de um minuto. Espere um pouco.';
  end if;
  insert into privado.publicacoes (utilizador) values (auth.uid()) returning id into novo;
  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'publicação pedida', jsonb_build_object('pedido', novo));
  return novo;
end;
$$;
revoke all on function public.admin_publicacao_pedir() from public, anon;
grant execute on function public.admin_publicacao_pedir() to authenticated;


-- 3. admin_publicacao_marcar(): a função diz se o GitHub aceitou ------------
--    Só o pedido da própria pessoa, só se ainda estiver 'pedida', e só nos
--    primeiros 5 minutos.
create or replace function public.admin_publicacao_marcar(pedido bigint, novo_estado text, texto text default '')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if novo_estado not in ('enviada', 'erro') then
    raise exception 'Estado inválido.';
  end if;
  update privado.publicacoes p
     set estado = novo_estado, detalhe = left(coalesce(texto, ''), 300)
   where p.id = pedido and p.utilizador = auth.uid() and p.estado = 'pedida'
     and p.pedida_em > now() - interval '5 minutes';
end;
$$;
revoke all on function public.admin_publicacao_marcar(bigint, text, text) from public, anon;
grant execute on function public.admin_publicacao_marcar(bigint, text, text) to authenticated;


-- 4. admin_publicacao_estado(): há mudanças por publicar? última publicação?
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
                  (select max(atualizado_em) from public.categorias)) into mudou_em;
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
