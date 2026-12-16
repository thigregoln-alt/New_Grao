# Backoffice (admin.html)

Página de administração do site. Plano completo (todas as fases): doc do projeto `plano-backoffice-new-grao.md`.

**Fase 1 (feita):** entrada segura + painel com resumo. Produtos, encomendas, avaliações e textos vêm nas fases seguintes.

## Como funciona a entrada

1. E-mail → código de 6 dígitos por e-mail. Esta página **não cria contas** (`create_user: false`). A resposta é sempre igual, para não revelar que e-mails existem.
2. A conta tem de estar em `privado.admins`. Se não estiver: "sem acesso" e sai.
3. Código da app de autenticação (2.º fator, TOTP). Na primeira vez aparece o QR para ligar a app.
4. Só com os 2 fatores (sessão `aal2`) o Supabase dá um link assinado, válido 60 segundos, para o `painel.js` e o `painel.css` do bucket privado `admin`. Antes disso o painel não existe na página.

## O que está onde

| Ficheiro | Onde | Público? |
|---|---|---|
| `admin.html`, `css/admin.css`, `js/admin/entrada.js` | GitHub | Sim. Só o ecrã de entrada |
| `admin-privado/painel.js`, `admin-privado/painel.css` | Bucket `admin` no Supabase (cópia local em `admin-privado/`, que está no `.gitignore`) | **Não** |
| `tools/supabase-admin.sql` | GitHub | Sim (o SQL não tem segredos) |

`admin.html` **não** é gerada por `tools/gerar-paginas.js` (o gerador ignora-a). Edita-se à mão.

## Segurança

- **Ser admin = estar em `privado.admins`.** Só se muda por SQL. Nunca por `user_metadata` (o utilizador consegue mudá-lo).
- **`e_admin()`** = está em `privado.admins` **e** a sessão é `aal2`. Todas as funções `admin_*` e o bucket `admin` exigem isto. Quem roubar só o e-mail não entra.
- **Dados do admin só por funções `admin_*`** (`security definer`), que confirmam `e_admin()` lá dentro. As permissões das tabelas dos clientes não mudaram.
- **Sessão só na memória** (nem `localStorage` nem `sessionStorage`). F5 ou fechar o separador = entrar de novo. Ao fechar, a sessão também é terminada no Supabase.
- **Sai sozinho** ao fim de 15 min sem mexer e ao fim de 8 h. Ao sair a página recarrega, por isso o painel sai da memória. Voltar atrás no browser também recarrega.
- **5 códigos errados seguidos** = recomeça do início. O Supabase também tem limites próprios por IP.
- **CSP própria e mais apertada** que o resto do site: `default-src 'none'`. Só aceita scripts e CSS deste site e dos links assinados de `/storage/v1/object/sign/admin/`. Sem `form-action`, sem `base-uri`, `referrer` desligado.
- **Iframe:** o GitHub Pages não deixa mandar o cabeçalho `frame-ancestors`. Por isso o `entrada.js` apaga a página se estiver dentro de um iframe (contra clickjacking).
- O painel nunca vê o token: só recebe `GDM.admin.rpc()`, `sair()`, `email()` e `raiz` (objeto congelado).
- `noindex`, fora do sitemap e **sem** `Disallow` no `robots.txt` (anunciaria o caminho).
- **Registo de entradas** (`privado.admin_registo`). O painel mostra as últimas 10 entradas. Se aparecer uma que ninguém reconhece, há problema.

**Não esquecer:** esconder o painel ajuda, mas a proteção a sério está na base de dados (RLS + `e_admin()`). Cada função nova das próximas fases tem de começar com `if not public.e_admin() then raise exception ...`.

## Pôr a funcionar (uma vez)

1. **SQL:** `tools/supabase-admin.sql` já foi aplicado no projeto `grao-de-mostarda` (16/12/2026). Se for preciso outra vez: SQL Editor → colar → Run. Pode correr-se mais de uma vez.
2. **2.º fator ligado:** Supabase → Authentication → Multi-Factor → **TOTP: Enabled** (costuma vir ligado).
3. **Enviar o painel:** já está feito (16/12/2026). Para mudar: Supabase → Storage → bucket `admin` → Upload → `admin-privado/painel.js` e `admin-privado/painel.css`. Os nomes têm de ser exatamente estes.
4. **Criar o admin (convite):** no SQL Editor:
   ```sql
   insert into privado.admins_convites (email, nome)
   values ('email@exemplo.com', 'Nome') on conflict (email) do nothing;
   ```
   A pessoa entra uma vez em `conta.html` com esse e-mail (para a conta existir) e depois em `admin.html`. Na primeira entrada fica admin e o convite é apagado.
   Convites já feitos (16/12/2026): `graodemostarda.site@gmail.com` (Thiago, teste) e `ateliergraodemostarda176@gmail.com` (Atelier).
5. **Primeira entrada:** abrir `admin.html` → e-mail → código → ler o QR com a app → código da app. **Fazer isto logo.** Até a app estar ligada, quem tiver acesso a esse e-mail podia ligar a app dele.
6. **GitHub Desktop:** confirmar que `admin-privado/` **não** aparece nas alterações antes do commit.

## Mudar o painel

Editar `admin-privado/painel.js` ou `painel.css` → Storage → `admin` → apagar o antigo e enviar o novo (ou "Replace"). Não é preciso push. Entrar de novo para ver.

## Problemas

- **"Não foi possível abrir o painel"**: os ficheiros não estão no bucket, os nomes estão errados, ou o tipo está errado. Em Storage, o `painel.js` tem de ter `text/javascript` ou `application/javascript` e o `painel.css` tem de ter `text/css`.
- **"Esta conta não tem acesso"**: não há convite nem linha em `privado.admins` para esse e-mail (passo 4).
- **A dona perdeu o telemóvel / a app:** apagar o 2.º fator dela no SQL Editor. Na próxima entrada aparece outra vez o QR:
  ```sql
  delete from auth.mfa_factors
  where user_id = (select id from auth.users where email = 'email@exemplo.com');
  ```
- **Tirar um admin:** `delete from privado.admins where utilizador = (select id from auth.users where email = '...');`
