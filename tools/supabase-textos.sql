-- =====================================================================
-- Backoffice — textos do site: contactos e pagamento, dados legais, envios.
-- Correr DEPOIS de supabase-apagar.sql e supabase-publicar.sql.
-- Pode correr-se mais de uma vez. Guia: docs/BACKOFFICE.md
--
-- - Cada parte é uma linha de public.conteudo (chave + JSON). O público
--   pode ler (são dados que já aparecem no site). tools/ler-supabase.js
--   escreve-os em js/data/content.js ao publicar.
-- - Só se aceitam os campos certos, com o formato certo. Tudo o resto é
--   recusado (ex.: um campo a mais, um número de telefone com letras).
-- - Os textos legais longos (Privacidade, Termos, Trocas) NÃO são
--   editáveis aqui: mudam-se no código, com cuidado.
-- =====================================================================


-- 1. Tabela --------------------------------------------------------------
create table if not exists public.conteudo (
  chave         text primary key check (chave in ('marca', 'legal', 'envios')),
  valor         jsonb not null check (jsonb_typeof(valor) = 'object' and pg_column_size(valor) <= 16384),
  atualizado_em timestamptz not null default now()
);
alter table public.conteudo enable row level security;
revoke all on public.conteudo from public, anon, authenticated;
grant select (chave, valor) on public.conteudo to anon, authenticated;

drop policy if exists "conteudo: ler" on public.conteudo;
create policy "conteudo: ler" on public.conteudo
  for select to anon, authenticated
  using (true);
-- sem políticas de escrita: só admin_conteudo_guardar escreve


-- 2. Valores de partida (os de js/data/content.js em 16/12/2026) -----------
insert into public.conteudo (chave, valor) values
('marca', jsonb_build_object(
  'whatsapp', '351925130518',
  'email', 'ateliergraodemostarda176@gmail.com',
  'instagram', '@ateliergraodemostarda',
  'mbway', '925 130 518',
  'mbwayName', 'Margie Macedo',
  'nib', '0033 0000 4555 0970 2080 5',
  'bank', 'Banco Millennium',
  'accountHolder', 'Margie Macedo',
  'verse', 'Se tiverdes fé do tamanho de um grão de mostarda, direis a esta amoreira: desarraiga-te e planta-te no mar; e ela vos obedecerá.',
  'verseRef', 'Lucas 17:6 · Mateus 17:20',
  'defaultDescription', 'Ateliê português de artesanato cristão: Bíblias, canecas, t-shirts, decoração, cadernos e mais. Feito à mão, um de cada vez — pagamento combinado por WhatsApp.')),
('legal', jsonb_build_object('nome', '', 'nif', '', 'morada', '', 'iva', null)),
('envios', jsonb_build_object(
  'intro', 'Depois de o pagamento ser confirmado, a produção demora 3 a 7 dias úteis. A seguir entregamos a encomenda aos CTT, que a levam até si em 3 a 5 dias úteis.',
  'titulo', 'Envio Normal (CTT)',
  'prazo', '3 a 5 dias úteis após produção',
  'notas', jsonb_build_array(
    'Encomendas com vários artigos seguem juntas assim que todos estiverem prontos.',
    'Enviamos o código de rastreio pelo WhatsApp ou e-mail assim que a encomenda sai do ateliê.',
    'Não são feitos envios internacionais neste momento — apenas para Portugal Continental e Ilhas (consultar prazo adicional para Açores e Madeira).'),
  'preco', 4.90,
  'gratis_a_partir', 50))
on conflict (chave) do nothing;


-- 3. Validação (a mesma regra para todos os textos) ----------------------
create or replace function public.conteudo_texto(v jsonb, campo text, minimo integer, maximo integer)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  t text;
begin
  if jsonb_typeof(v -> campo) is distinct from 'string' then
    raise exception 'Falta o campo "%".', campo;
  end if;
  t := trim(v ->> campo);
  if char_length(t) < minimo or char_length(t) > maximo then
    raise exception 'O campo "%" tem de ter entre % e % caracteres.', campo, minimo, maximo;
  end if;
  if not public.texto_seguro(t) then
    raise exception 'O campo "%" não pode ter os caracteres < > ou $.', campo;
  end if;
  return t;
end;
$$;

/* Devolve o JSON limpo (textos sem espaços a mais) ou dá erro. */
create or replace function public.conteudo_validar(chave text, v jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  esperados text[];
  recebidos text[];
  r         jsonb;
  n         numeric;
  g         numeric;
  notas     jsonb := '[]'::jsonb;
  nota      jsonb;
begin
  if jsonb_typeof(v) is distinct from 'object' then raise exception 'Dados inválidos.'; end if;
  esperados := case chave
    when 'marca'  then array['accountHolder', 'bank', 'defaultDescription', 'email', 'instagram', 'mbway', 'mbwayName', 'nib', 'verse', 'verseRef', 'whatsapp']
    when 'legal'  then array['iva', 'morada', 'nif', 'nome']
    when 'envios' then array['gratis_a_partir', 'intro', 'notas', 'prazo', 'preco', 'titulo']
  end;
  if esperados is null then raise exception 'Parte desconhecida.'; end if;
  select array_agg(k order by k) into recebidos from jsonb_object_keys(v) k;
  if recebidos is distinct from esperados then raise exception 'Campos inválidos.'; end if;

  if chave = 'marca' then
    r := jsonb_build_object(
      'whatsapp', public.conteudo_texto(v, 'whatsapp', 9, 15),
      'email', public.conteudo_texto(v, 'email', 6, 120),
      'instagram', public.conteudo_texto(v, 'instagram', 2, 31),
      'mbway', public.conteudo_texto(v, 'mbway', 9, 15),
      'mbwayName', public.conteudo_texto(v, 'mbwayName', 2, 80),
      'nib', public.conteudo_texto(v, 'nib', 21, 40),
      'bank', public.conteudo_texto(v, 'bank', 2, 80),
      'accountHolder', public.conteudo_texto(v, 'accountHolder', 2, 80),
      'verse', public.conteudo_texto(v, 'verse', 10, 300),
      'verseRef', public.conteudo_texto(v, 'verseRef', 3, 80),
      'defaultDescription', public.conteudo_texto(v, 'defaultDescription', 30, 300));
    if r ->> 'whatsapp' !~ '^[1-9][0-9]{8,14}$' then
      raise exception 'O WhatsApp tem de ter só algarismos, com o indicativo do país (ex.: 351912345678).';
    end if;
    if r ->> 'email' !~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$' then
      raise exception 'O e-mail não parece válido.';
    end if;
    if r ->> 'instagram' !~ '^@[A-Za-z0-9._]{1,30}$' then
      raise exception 'O Instagram tem de começar por @ e ter só letras, números, pontos e _.';
    end if;
    if r ->> 'mbway' !~ '^[0-9 ]{9,15}$' or char_length(replace(r ->> 'mbway', ' ', '')) <> 9 then
      raise exception 'O número MB WAY tem de ter 9 algarismos (ex.: 912 345 678).';
    end if;
    if r ->> 'nib' !~ '^(PT50 ?)?[0-9 ]{21,30}$' or char_length(regexp_replace(r ->> 'nib', '^PT50 ?| ', '', 'g')) <> 21 then
      raise exception 'O NIB tem de ter 21 algarismos (pode começar por PT50).';
    end if;

  elsif chave = 'legal' then
    r := jsonb_build_object(
      'nome', public.conteudo_texto(v, 'nome', 0, 120),
      'nif', public.conteudo_texto(v, 'nif', 0, 9),
      'morada', public.conteudo_texto(v, 'morada', 0, 300));
    if r ->> 'nif' <> '' and r ->> 'nif' !~ '^[0-9]{9}$' then
      raise exception 'O NIF tem de ter 9 algarismos.';
    end if;
    if jsonb_typeof(v -> 'iva') not in ('boolean', 'null') then raise exception 'Escolha uma opção para o IVA.'; end if;
    r := r || jsonb_build_object('iva', v -> 'iva');

  else -- envios
    r := jsonb_build_object(
      'intro', public.conteudo_texto(v, 'intro', 10, 600),
      'titulo', public.conteudo_texto(v, 'titulo', 3, 80),
      'prazo', public.conteudo_texto(v, 'prazo', 3, 80));
    if jsonb_typeof(v -> 'preco') <> 'number' or jsonb_typeof(v -> 'gratis_a_partir') <> 'number' then
      raise exception 'Os portes têm de ser números.';
    end if;
    n := round((v ->> 'preco')::numeric, 2);
    g := round((v ->> 'gratis_a_partir')::numeric, 2);
    if n < 0 or n > 100 then raise exception 'O preço do envio tem de estar entre 0 € e 100 €.'; end if;
    if g < 0 or g > 10000 then raise exception 'O valor para portes grátis tem de estar entre 0 € e 10 000 €.'; end if;
    if jsonb_typeof(v -> 'notas') <> 'array' or jsonb_array_length(v -> 'notas') > 8 then
      raise exception 'No máximo 8 notas.';
    end if;
    for nota in select e from jsonb_array_elements(v -> 'notas') e loop
      if jsonb_typeof(nota) <> 'string' or char_length(trim(nota #>> '{}')) > 300 or not public.texto_seguro(nota #>> '{}') then
        raise exception 'Cada nota pode ter no máximo 300 caracteres, sem < > ou $.';
      end if;
      if trim(nota #>> '{}') <> '' then notas := notas || to_jsonb(trim(nota #>> '{}')); end if;
    end loop;
    r := r || jsonb_build_object('preco', n, 'gratis_a_partir', g, 'notas', notas);
  end if;
  return r;
end;
$$;
revoke all on function public.conteudo_texto(jsonb, text, integer, integer) from public, anon, authenticated;
revoke all on function public.conteudo_validar(text, jsonb) from public, anon, authenticated;

-- a tabela também confirma (mesmo por SQL direto não entra nada mal feito)
alter table public.conteudo drop constraint if exists conteudo_valido;
alter table public.conteudo add constraint conteudo_valido check (public.conteudo_validar(chave, valor) = valor);


-- 4. admin_conteudo_listar() / admin_conteudo_guardar(dados) ---------------
create or replace function public.admin_conteudo_listar()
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
    select jsonb_object_agg(c.chave, jsonb_build_object('valor', c.valor, 'atualizado_em', c.atualizado_em))
    from public.conteudo c
  ), '{}'::jsonb);
end;
$$;
revoke all on function public.admin_conteudo_listar() from public, anon;
grant execute on function public.admin_conteudo_listar() to authenticated;

/* dados: { chave, valor, atualizado_em } */
create or replace function public.admin_conteudo_guardar(dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_chave text := dados ->> 'chave';
  antes   public.conteudo;
  novo    jsonb;
  depois  public.conteudo;
  campos  jsonb := '[]'::jsonb;
  k       text;
begin
  if not public.e_admin() then
    raise exception 'sem acesso' using errcode = '42501';
  end if;
  if jsonb_typeof(dados) is distinct from 'object' or v_chave not in ('marca', 'legal', 'envios') then
    raise exception 'Dados inválidos.';
  end if;
  novo := public.conteudo_validar(v_chave, dados -> 'valor');

  select * into antes from public.conteudo c where c.chave = v_chave for update;
  if not found then raise exception 'Esta parte não existe. Avise o Thiago.'; end if;
  if (dados ->> 'atualizado_em') is null or (dados ->> 'atualizado_em')::timestamptz is distinct from antes.atualizado_em then
    raise exception 'Isto foi alterado entretanto (noutra janela ou por outra pessoa). Recarregue a página antes de guardar.';
  end if;
  if novo = antes.valor then
    return jsonb_build_object('valor', antes.valor, 'atualizado_em', antes.atualizado_em);
  end if;

  update public.conteudo c set valor = novo, atualizado_em = now() where c.chave = v_chave returning * into depois;

  -- no registo só os nomes dos campos que mudaram (não os valores: NIB, NIF…)
  for k in select jsonb_object_keys(novo) loop
    if novo -> k is distinct from antes.valor -> k then campos := campos || to_jsonb(k); end if;
  end loop;
  insert into privado.admin_registo (utilizador, acao, detalhe)
  values (auth.uid(), 'textos alterados', jsonb_build_object('id', v_chave, 'campos', campos));

  return jsonb_build_object('valor', depois.valor, 'atualizado_em', depois.atualizado_em);
end;
$$;
revoke all on function public.admin_conteudo_guardar(jsonb) from public, anon;
grant execute on function public.admin_conteudo_guardar(jsonb) to authenticated;


-- 5. "Há alterações por publicar" passa a contar também textos e apagados --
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
                  (select max(apagado_em) from privado.produtos_apagados)) into mudou_em;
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
