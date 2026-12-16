-- =====================================================================
-- Backoffice (admin.html) — fase 1: quem é admin, registo de entradas,
-- painel guardado no Supabase.
-- Correr no SQL Editor do Supabase (projeto grao-de-mostarda).
-- Pode correr-se mais de uma vez (não apaga nada do que já existe).
-- Guia completo: docs/BACKOFFICE.md
--
-- Ideia geral:
-- - Ser admin = estar na tabela privado.admins. Só se muda por SQL.
--   (Nunca usar user_metadata: o próprio utilizador consegue mudá-lo.)
-- - Tudo o que é do admin exige 2.º fator (aal2 = código por e-mail +
--   código da app de autenticação). Só com o código do e-mail não chega.
-- - O painel (painel.js / painel.css) NÃO está no repositório público:
--   está no bucket privado "admin" e só um admin com aal2 consegue o link
--   (assinado, válido 60 segundos) para o carregar.
-- - O admin lê os dados por funções (rpc) que confirmam e_admin() lá
--   dentro. As permissões das tabelas dos clientes ficam como estavam.
-- =====================================================================


-- 1. Quem é admin -------------------------------------------------------
create table if not exists privado.admins (
  utilizador  uuid primary key references auth.users(id) on delete cascade,
  nome        text not null default '' check (char_length(nome) <= 100),
  criado_em   timestamptz not null default now()
);
alter table privado.admins enable row level security;
-- sem políticas: ninguém lê nem escreve pela API, só por SQL
revoke all on privado.admins from public, anon, authenticated;


-- 2. Registo do que o admin faz (entradas agora; alterações nas próximas fases)
create table if not exists privado.admin_registo (
  id          bigint generated always as identity primary key,
  utilizador  uuid,
  acao        text not null check (char_length(acao) <= 60),
  detalhe     jsonb,
  quando      timestamptz not null default now()
);
create index if not exists admin_registo_quando on privado.admin_registo (quando desc);
alter table privado.admin_registo enable row level security;
revoke all on privado.admin_registo from public, anon, authenticated;


-- 3. e_admin(): está em privado.admins E entrou com o 2.º fator ----------
create or replace function public.e_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
     and exists (select 1 from privado.admins a where a.utilizador = auth.uid());
$$;
revoke all on function public.e_admin() from public, anon;
grant execute on function public.e_admin() to authenticated;


-- 4. Convites: e-mails que passam a admin na primeira entrada em admin.html.
--    Útil quando a conta ainda não existe. Só funciona com o e-mail
--    confirmado (a pessoa recebeu o código nesse e-mail). O convite é
--    apagado quando é usado.
create table if not exists privado.admins_convites (
  email      text primary key check (email = lower(email) and char_length(email) <= 200),
  nome       text not null default '' check (char_length(nome) <= 100),
  criado_em  timestamptz not null default now()
);
alter table privado.admins_convites enable row level security;
revoke all on privado.admins_convites from public, anon, authenticated;


-- 5. admin_sou_admin(): para a página de entrada saber, ANTES do 2.º
--    fator, se vale a pena pedir o código da app. Só diz isto da própria
--    pessoa. Se houver convite para o e-mail dela, passa-a a admin.
create or replace function public.admin_sou_admin()
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  meu_email text;
  convite record;
begin
  if auth.uid() is null then
    return false;
  end if;
  if exists (select 1 from privado.admins a where a.utilizador = auth.uid()) then
    return true;
  end if;
  select lower(u.email) into meu_email
  from auth.users u
  where u.id = auth.uid() and u.email_confirmed_at is not null;
  if meu_email is null then
    return false;
  end if;
  delete from privado.admins_convites c where c.email = meu_email returning c.* into convite;
  if convite is null then
    return false;
  end if;
  insert into privado.admins (utilizador, nome) values (auth.uid(), convite.nome)
  on conflict (utilizador) do nothing;
  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'convite aceite', jsonb_build_object('email', meu_email));
  return true;
end;
$$;
revoke all on function public.admin_sou_admin() from public, anon;
grant execute on function public.admin_sou_admin() to authenticated;


-- 6. admin_registar_entrada(): chamada logo depois do 2.º fator ---------
create or replace function public.admin_registar_entrada()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  -- no máximo 1 registo por minuto por admin (não deixa encher a tabela)
  if exists (select 1 from privado.admin_registo
             where utilizador = auth.uid() and acao = 'entrada'
               and quando > now() - interval '1 minute') then
    return;
  end if;
  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'entrada', jsonb_build_object('sessao', auth.jwt() ->> 'session_id'));
end;
$$;
revoke all on function public.admin_registar_entrada() from public, anon;
grant execute on function public.admin_registar_entrada() to authenticated;


-- 7. admin_resumo(): números do painel --------------------------------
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
    'mais_vistos', coalesce((
      select jsonb_agg(jsonb_build_object('produto_id', v.produto_id, 'visitas', v.visitas))
      from (select produto_id, visitas from public.produtos_mais_vistos order by visitas desc limit 5) v
    ), '[]'::jsonb),
    'entradas', coalesce((
      select jsonb_agg(jsonb_build_object('quando', e.quando, 'email', e.email))
      from (select r.quando, u.email
            from privado.admin_registo r
            left join auth.users u on u.id = r.utilizador
            where r.acao = 'entrada'
            order by r.quando desc
            limit 10) e
    ), '[]'::jsonb)
  ) into resultado;
  return resultado;
end;
$$;
revoke all on function public.admin_resumo() from public, anon;
grant execute on function public.admin_resumo() to authenticated;


-- 8. Bucket privado "admin" (painel.js e painel.css) --------------------
--    Sem políticas de escrita: só se envia ficheiros pelo painel do
--    Supabase (Storage) — nunca pelo site.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('admin', 'admin', false, 1048576, array['text/javascript', 'application/javascript', 'text/css'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "admin: ler o painel" on storage.objects;
create policy "admin: ler o painel" on storage.objects
  for select to authenticated
  using (bucket_id = 'admin' and public.e_admin());


-- 9. Pôr alguém como admin (correr à parte, com o e-mail certo) ---------
--    Mais fácil: convite (a pessoa fica admin na 1.ª entrada em admin.html):
--
--    insert into privado.admins_convites (email, nome)
--    values ('email@exemplo.com', 'Nome') on conflict (email) do nothing;
--
--    Ou direto, se a conta já existir:
--
--    insert into privado.admins (utilizador, nome)
--    select id, 'Nome' from auth.users where email = 'email@exemplo.com'
--    on conflict (utilizador) do nothing;
--
--    Tirar um admin:
--    delete from privado.admins
--    where utilizador = (select id from auth.users where email = 'email@exemplo.com');
