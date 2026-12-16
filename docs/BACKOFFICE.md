# Backoffice (admin.html)

Página de administração do site. Plano completo (todas as fases): doc do projeto `plano-backoffice-new-grao.md`.

**Feito:**
- **Fase 1:** entrada segura + painel com resumo.
- **Fase 2a:** produtos no Supabase + secção Produtos no painel (ver, pesquisar, editar, criar, esconder).

**A seguir:** botão Publicar (fase 2b), fotos, encomendas, avaliações e textos.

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
3. **Enviar o painel:** Supabase → Storage → bucket `admin` → Upload → `admin-privado/painel.js` e `admin-privado/painel.css`. Os nomes têm de ser exatamente estes.
4. **Criar o admin:** a pessoa entra uma vez em `conta.html` (para a conta existir). Depois, no SQL Editor:
   ```sql
   insert into privado.admins (utilizador, nome)
   select id, 'Nome' from auth.users where email = 'email@exemplo.com'
   on conflict (utilizador) do nothing;
   ```
5. **Primeira entrada:** abrir `admin.html` → e-mail → código → ler o QR com a app → código da app. **Fazer isto logo a seguir ao passo 4.** Até a app estar ligada, quem tiver acesso a esse e-mail podia ligar a app dele.
6. **GitHub Desktop:** confirmar que `admin-privado/` **não** aparece nas alterações antes do commit.

## Produtos (fase 2a)

- Os produtos e as categorias estão nas tabelas `public.produtos` e `public.categorias` (`tools/supabase-produtos.sql`). Cópia inicial: `tools/supabase-produtos-copia-inicial.sql`, feita a partir do `products.js` de 16/12/2026.
- **A partir de agora, os produtos mudam-se no backoffice, não no `js/data/products.js`.** O `products.js` passa a ser escrito pelo `tools/ler-supabase.js`. Se for editado à mão, a próxima leitura apaga essas mudanças.
- No painel: pesquisar, filtrar por categoria, editar, criar, esconder ("Mostrar no site").
  - Não há apagar: um produto sai do site quando fica escondido.
  - O código (ex.: `bib-05`) e o endereço da página não mudam depois de criados.
- **Segurança:**
  - O público só lê os produtos visíveis.
  - Escrever, só com as funções `admin_produtos_listar` e `admin_produto_guardar`, que exigem `e_admin()` (admin + 2.º fator).
  - A base de dados recusa `<`, `>`, `$` e caracteres de controlo nos textos: vão parar ao HTML e ao JSON-LD das páginas, e o `$` estraga o `.replace()` do gerador.
  - Também recusa preços fora de 0,01–10 000 €, stock fora de 0–9999 e categorias que não existem.
- **Duas pessoas a editar o mesmo produto:** quem guardar em segundo recebe "foi alterado entretanto" em vez de apagar o trabalho da outra.
- **Registo:** cada alteração fica em `privado.admin_registo`, com o valor antes e depois. O painel mostra as últimas 10.

### Levar as mudanças para o site (até haver o botão Publicar)

```
node tools/ler-supabase.js
node tools/gerar-paginas.js
```
Depois, commit e push no GitHub Desktop.

- `ler-supabase.js` lê as categorias e os produtos visíveis (com a chave pública) e escreve o `js/data/products.js`. Mostra o que mudou (`~` alterado, `+` novo, `-` saiu do site).
- Se algo estiver mal (sem ligação, lista vazia, texto proibido…), **não escreve nada** e sai com erro.
- Um produto escondido sai do `products.js`. A página `produto-<slug>.html` dele fica, e o gerador avisa. Apaga-se à mão, se for para sair de vez.

## Mudar o painel

Editar `admin-privado/painel.js` ou `painel.css` → Storage → `admin` → apagar o antigo e enviar o novo (ou "Replace"). Não é preciso push. Entrar de novo para ver.

## Problemas

- **"Não foi possível abrir o painel"**: os ficheiros não estão no bucket, os nomes estão errados, ou o tipo está errado. Em Storage, o `painel.js` tem de ter `text/javascript` ou `application/javascript` e o `painel.css` tem de ter `text/css`.
- **"Esta conta não tem acesso"**: falta a linha em `privado.admins` (passo 4).
- **A dona perdeu o telemóvel / a app:** apagar o 2.º fator dela no SQL Editor. Na próxima entrada aparece outra vez o QR:
  ```sql
  delete from auth.mfa_factors
  where user_id = (select id from auth.users where email = 'email@exemplo.com');
  ```
- **Tirar um admin:** `delete from privado.admins where utilizador = (select id from auth.users where email = '...');`
