# Backoffice (admin.html)

Página de administração do site. Plano completo (todas as fases): doc do projeto `plano-backoffice-new-grao.md`.

**Feito:**
- **Fase 1:** entrada segura + painel com resumo.
- **Fase 2a:** produtos no Supabase + secção Produtos no painel (ver, pesquisar, editar, criar, esconder).
- **Fase 2b:** botão **Publicar no site** + **fotos dos produtos (máximo 5 por produto)**.
- **Fase 3 (16/12/2026):** apagar e repor produtos, categorias, avaliações, encomendas, textos do site e histórico. Ver "Fase 3" mais abaixo.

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
| `tools/supabase-apagar.sql`, `supabase-categorias.sql`, `supabase-textos.sql`, `supabase-gestao.sql` | GitHub | Sim (fase 3) |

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

### Levar as mudanças para o site

Normalmente: botão **Publicar no site** no topo do backoffice (ver "Publicar", abaixo).

À mão, no PC (se o botão não estiver a funcionar):
```
node tools/ler-supabase.js
node tools/gerar-paginas.js
```
Depois, commit e push no GitHub Desktop (o push também publica, pelo mesmo workflow).

- `ler-supabase.js` lê as categorias e os produtos visíveis (com a chave pública) e escreve o `js/data/products.js`. Mostra o que mudou (`~` alterado, `+` novo, `-` saiu do site).
- Se algo estiver mal (sem ligação, lista vazia, texto proibido…), **não escreve nada** e sai com erro.
- Um produto escondido sai do `products.js`. A página `produto-<slug>.html` dele fica, e o gerador avisa. Apaga-se à mão, se for para sair de vez.

## Fotos dos produtos (máximo 5)

- No painel, ao editar um produto (depois de criado): "Fotos (x de 5)".
  - Juntar, mudar a ordem (← →) e remover.
  - A primeira é a principal: aparece na loja, no carrinho e nos favoritos.
- **O máximo de 5 é garantido pelo Supabase em três sítios** (`tools/supabase-fotos.sql`):
  1. a coluna `produtos.fotos` tem `check (cardinality(fotos) <= 5)`;
  2. `admin_produto_fotos()` recusa mais de 5 ("Cada produto pode ter no máximo 5 fotos.");
  3. a política do bucket recusa a 6.ª foto na pasta do produto.
  O painel avisa antes ("cabem mais N", "Máximo de 5 fotos atingido"). Se a pessoa escolher fotos a mais, usa só as que cabem e diz quais ficaram de fora.
- **Antes de enviar**, o painel reduz cada foto para 1600 px no lado maior e converte-a para WebP (ou JPEG, se o browser não fizer WebP, ex.: Safari antigo). Fica até 2 MB. Converter também **tira os dados EXIF** (local GPS, modelo do telemóvel). Aceita JPG, PNG e WebP.
- **Bucket `produtos-fotos`:**
  - é público para leitura, porque o site tem de mostrar as fotos; ninguém consegue listar o que lá está;
  - só aceita `image/webp` e `image/jpeg` até 2 MB;
  - nome `<código>/<uuid>.webp|.jpg`;
  - só um admin com o 2.º fator envia ou apaga.
- **Ficheiros perdidos:** se um envio falhar a meio, o ficheiro fica no bucket sem estar na lista. É apagado sozinho da próxima vez que alguém abre esse produto no painel (`admin_fotos_orfas`, só os com mais de 10 minutos).
- **No site:**
  - `tools/ler-supabase.js` põe `photos: [...]` no `products.js`, só nos produtos que têm fotos;
  - o gerador usa as fotos nos cartões, na galeria (uma miniatura por foto) e no JSON-LD;
  - sem fotos, fica a ilustração SVG de sempre;
  - a CSP de todas as páginas deixa carregar imagens **só** de `.../storage/v1/object/public/produtos-fotos/`.

## Publicar no site

Botão **"Publicar no site"** no topo do backoffice. Ao lado mostra "Há alterações por publicar" ou "Tudo publicado".

**Como funciona:**
1. O painel chama a Edge Function `publicar` (`supabase/functions/publicar/index.ts`).
2. A função confirma na base de dados que quem chama é admin com o 2.º fator (`admin_publicacao_pedir`) e regista o pedido. No máximo 1 pedido por minuto.
3. A função pede ao GitHub para correr o workflow `.github/workflows/publicar.yml`. Para isso usa o token secreto `GITHUB_PUBLICAR_TOKEN`, que nunca sai do Supabase.
4. O workflow corre `tools/ler-supabase.js` e `tools/gerar-paginas.js`, faz commit no `main` (se houver mudanças) e publica no GitHub Pages.
5. O painel vai perguntando como está e mostra "Publicado às HH:MM" ou "A publicação falhou". Demora 1 a 3 minutos.

**Porquê o workflow publica:** segundo a documentação do GitHub, um commit feito por um Action com o `GITHUB_TOKEN` não faz o Pages atualizar quando o site publica "a partir do branch". Por isso o site passa a ser publicado **sempre** por este workflow: no botão e em cada push para o `main`.

**Segurança:**
- O workflow tem permissões mínimas por job.
- O número do pedido só entra como variável de ambiente e só se forem algarismos.
- Se a leitura ou o gerador falharem, nada é guardado nem publicado.
- Vão para o site **só** os ficheiros guardados no git, sem `tools/`, `docs/`, `supabase/`, `.github/` nem `.md`. Antes, com "Deploy from a branch", estes ficheiros também estavam acessíveis no site.

### Pôr o Publicar a funcionar (uma vez)

1. **GitHub → repo New_Grao → Settings → Pages → Build and deployment → Source: "GitHub Actions".**
   - Confirmar que o domínio personalizado continua `graodemostardaegc.com` e que "Enforce HTTPS" está ligado.
2. **Juntar o PR** com o workflow ao `main`. O push corre o workflow e publica.
   - Confirmar em **Actions** que "Publicar site" ficou verde e que o site abre.
3. **Criar o token** (GitHub → foto do perfil → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token):
   - Nome: `backoffice-publicar`.
   - Expiration: 1 ano. **Pôr um lembrete para renovar.**
   - Repository access: **Only select repositories → New_Grao**.
   - Permissions → Repository permissions → **Actions: Read and write**. Mais nada; o "Metadata: Read" é posto sozinho.
   - Generate token e copiar.
4. **Guardar o token no Supabase:** Supabase → Edge Functions → **Secrets** → Add new secret.
   - Nome `GITHUB_PUBLICAR_TOKEN`.
   - Valor: o token.
   - **Não colar o token em mais lado nenhum** (nem no chat, nem no repo, nem num ficheiro).
5. **Testar:** backoffice → mudar o stock de um produto → "Publicar no site" → esperar "Publicado às…" → ver o site.

**Quando o token expirar,** o botão diz "O GitHub não aceitou o pedido". Basta criar um token novo (passo 3) e substituir o segredo (passo 4).

## Fase 3: o resto do backoffice

SQL aplicado no Supabase a 16/12/2026, por esta ordem: `supabase-produtos.sql` (só a tabela `privado.produtos_apagados` e o `admin_produto_guardar` novo), `supabase-apagar.sql`, `supabase-categorias.sql`, `supabase-textos.sql`, `supabase-gestao.sql`. Todos podem correr-se outra vez.

| Secção | O que faz | Precisa de "Publicar"? |
|---|---|---|
| **Produtos → Apagar** | No fim da ficha do produto. Apaga o produto, as fotos e as avaliações. Fica uma cópia (sem fotos) em **Produtos apagados**, de onde se pode **Repor** (volta escondido). O código do produto nunca é dado a outro produto novo. Na publicação seguinte a página `produto-<slug>.html` sai do site. | Sim |
| **Categorias** | Mudar o nome e o texto curto, mudar a ordem (↑ ↓), esconder. Esconder uma categoria esconde todos os produtos dela. Fica sempre pelo menos uma visível. **Criar ou apagar categorias continua a ser no código** (cada uma tem desenho em `assets/categorias/` e ícone em `js/data/categoryArt.js`). | Sim |
| **Encomendas** | Só as de clientes **com conta** (as únicas que o site grava). Estado (nova → paga → em produção → enviada → concluída, ou cancelada) e nota interna, que o cliente não vê (`privado.encomendas_gestao`). Compara os preços com o catálogo e avisa se não baterem certo. | Não |
| **Avaliações** | Aprovar, rejeitar, responder, "compra verificada", apagar. Diz se o número de encomenda indicado existe nas encomendas com conta. | Não (o site lê ao vivo) |
| **Textos do site** | Contactos e pagamento (WhatsApp, e-mail, Instagram, MB WAY, NIB…), dados legais (nome, NIF com verificação, morada, IVA) e envios (textos, preço, portes grátis). Ficam em `public.conteudo`. Ao publicar, `tools/ler-supabase.js` escreve-os em `js/data/content.js` e troca o e-mail e o telefone antigos nos textos legais. Os textos longos (Privacidade, Termos, Trocas) continuam no código. | Sim |
| **Histórico** | As últimas 300 ações no backoffice (as entradas estão no Painel). | — |

O gerador (`tools/gerar-paginas.js`) passou a fazer, a partir das categorias: os botões de filtro da loja, a grelha "As nossas categorias" da página inicial e o "Nove categorias" da loja. Com `--apagar-paginas-antigas` (o workflow usa-a) apaga as páginas e os desenhos de produtos que já não estão no catálogo. Sem a opção só avisa, como antes.

**Privacidade:** a política passou a dizer que o ateliê vê as encomendas das contas e pode anotar o estado e notas (`PRIVACY_CONTAS` em `js/data/content.js`, atualizada a 16/12/2026).

**Encomendas de quem compra sem conta** continuam a não ser gravadas (só WhatsApp/e-mail). Para as ver no backoffice era preciso gravá-las e mudar a Política de Privacidade. Fica por decidir.

## Fase 4: avisos, estatísticas, ajuda e design (16/12/2026)

- **Avisos de coisas novas:** com o painel aberto, de minuto a minuto pergunta (`admin_avisos`) se há encomendas novas ou avaliações por aprovar. Mostra o número no menu e no título do separador, e um aviso no canto quando chega uma nova. Não há e-mail (decisão do Thiago). A verificação não conta como "mexer": a saída aos 15 minutos parado continua igual.
- **Estatísticas** (`tools/supabase-estatisticas.sql`): o site conta as páginas abertas, de onde vem a visita (Google, Instagram, WhatsApp…) e o tipo de aparelho, **só de quem carregou em "Aceitar" no aviso de cookies** (`js/state/destaques.js` → `registarPagina`). Não usa cookies nem guarda o IP. Fica um resumo da ligação até ao fim do dia (apagado às 00:05 pelo pg_cron) e só totais por dia (no máximo 400 dias), em tabelas do esquema `privado`. Robôs e navegadores automáticos não contam. A Política de Privacidade (secção "Cookies e estatísticas de visitas") e o texto do aviso de cookies foram atualizados.
- **Estrelas no Google:** o workflow de publicar corre o gerador com `--com-avaliacoes`. Aprovar, rejeitar ou apagar uma avaliação passa a contar como "Há alterações por publicar". Se o Supabase não responder, as avaliações nas páginas ficam como estavam.
- **Ajuda:** secção com instruções para a dona (texto em `AJUDA`, no `painel.js`).
- **Design novo do painel e do ecrã de entrada:** couro com uma costura dourada, papel claro, letra Manrope (a do site). Só CSS: `painel.css` (privado) e `css/admin.css`.
- **Supabase sempre ligado:** `.github/workflows/supabase-ativo.yml` faz uma leitura pública de 3 em 3 dias, para o plano gratuito não pausar o projeto (pausa ao fim de 7 dias sem atividade).

## Estatísticas sem números falsos e encomendas com preços reais (16/12/2026)

Já aplicado no Supabase (migrações `estatisticas_reais_*`).

**O que deixou de contar nas Estatísticas e nos Destaques:**
- pedidos feitos fora de uma página do site (curl, Python, scripts a chamar a API diretamente). A base de dados exige que o pedido venha do site (`Origin` ou `Referer`) e de um browser (`user-agent`). Ver `privado.ligacao_do_site()` em `tools/supabase-destaques.sql`;
- robôs (Google, Lighthouse, Playwright, Selenium…), também na base de dados e não só no browser;
- o site aberto em `127.0.0.1`/`localhost` (testes);
- **quem gere o site**: ao entrar no backoffice, o aparelho fica marcado (`gdm:nao_contar` no localStorage). Cada aparelho tem de entrar no backoffice uma vez. Para voltar a contar, apagar os dados do site nesse browser;
- F5 e "voltar atrás": a mesma página pela mesma ligação só conta 1 vez em 30 minutos;
- páginas pré-carregadas pelo browser e separadores em segundo plano que a pessoa nunca chegou a ver;
- mais de 100 páginas por ligação e por dia; mais de 3000 visitantes num dia (travão de emergência).

**Outras correções:**
- os dias são os de Portugal (antes eram UTC: entre a meia-noite e a 1h de verão, as visitas iam para o dia errado);
- IPv6: o mesmo telemóvel muda a parte final do endereço a toda a hora; agora conta pela rede (/64), por isso não vira várias pessoas;
- nos totais, encomendas canceladas e avaliações rejeitadas (spam) não contam.

**Encomendas:** antes de gravar, a base de dados (`encomendas_calcular()` em `tools/supabase-contas.sql`) troca o nome e o preço de cada artigo pelos de `public.produtos`, recusa produtos que não existem e quantidades fora de 1–20, e calcula subtotal, portes e total com os valores de "envios". Assim ninguém com conta grava uma encomenda de 0,01 € (ou de 99 999 €) pela consola.

**O que continua possível:** alguém que falsifique os cabeçalhos de propósito e use muitos IPs diferentes ainda consegue somar algumas visitas (cada IP no máximo 100 páginas/dia). Para isso já não há forma sem um serviço anti-robôs (ex.: Cloudflare Turnstile).

## Mudar o painel

Editar `admin-privado/painel.js` ou `painel.css` → Supabase → Storage → `admin` → apagar o antigo e enviar o novo (ou "Replace"). Não é preciso push. Entrar de novo para ver.

O bucket tem a versão compacta (sem comentários), feita com `npx esbuild painel.js --minify --charset=utf8 --legal-comments=none > painel.min.js` (e o mesmo para o CSS) e enviada com o nome `painel.js` / `painel.css`. A versão com comentários fica só em `admin-privado/`. Também se pode enviar a versão com comentários: funciona igual.

O painel usa funções que estão no `js/admin/entrada.js` (público). Se o painel novo precisar de uma função nova da entrada, primeiro faz-se push da entrada e só depois se envia o painel. Se a entrada for antiga, o painel mostra "Recarregue a página" em vez de partir.

## Problemas

- **"Não foi possível abrir o painel"**: os ficheiros não estão no bucket, os nomes estão errados, ou o tipo está errado. Em Storage, o `painel.js` tem de ter `text/javascript` ou `application/javascript` e o `painel.css` tem de ter `text/css`.
- **"Esta conta não tem acesso"**: falta a linha em `privado.admins` (passo 4).
- **A dona perdeu o telemóvel / a app:** apagar o 2.º fator dela no SQL Editor. Na próxima entrada aparece outra vez o QR:
  ```sql
  delete from auth.mfa_factors
  where user_id = (select id from auth.users where email = 'email@exemplo.com');
  ```
- **Tirar um admin:** `delete from privado.admins where utilizador = (select id from auth.users where email = '...');`
