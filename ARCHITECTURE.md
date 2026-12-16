# Arquitetura — Atelier Grão de Mostarda

Este documento explica, com honestidade, como o site foi construído, o que é
funcionalidade real (corre inteiramente no browser, sem servidor) e o que
precisaria de um backend para se tornar um site de produção com pagamentos e
gestão de encomendas reais.

## 1. Stack técnica

- **HTML + CSS + JavaScript puro.** Sem frameworks (React/Vue/etc.), sem
  bibliotecas externas, sem passo de build (webpack/vite/etc.), sem `npm
  install` no site em si (o único script Node do repositório,
  `tools/gerar-paginas.js`, é uma ferramenta de desenvolvimento — ver
  secção 2b — que também não usa dependências, só `fs`/`path`/`vm`/`crypto`, módulos do próprio Node).
- **47 páginas `.html` estáticas e pré-renderizadas.** Cada página já traz
  o conteúdo principal no próprio HTML (não há um `<main id="app">` vazio
  à espera de ser preenchido por JavaScript). O cabeçalho, o menu mobile e
  o rodapé também vêm escritos no HTML (`#header-host`/`#footer-host`,
  gerados por `tools/gerar-paginas.js`); `header.js`/`footer.js` só os
  **hidratam** (ligam eventos, badges, newsletter). Com JavaScript
  desativado, a navegação e todos os links funcionam — o botão do menu
  mobile é um link para `#mobile-nav`, que o CSS abre com `:target`. O que
  continua a precisar de JavaScript: carrinho/drawer, pesquisa, favoritos,
  checkout, formulários de contacto e avaliações, e os filtros da loja.
- **Sem router client-side.** Não existe navegação por hash nem History
  API: cada link aponta diretamente para o ficheiro `.html` de destino
  (`loja.html`, `produto-<slug>.html`, `loja.html?categoria=...`, etc.) e o
  browser faz um pedido HTTP normal a cada navegação — exatamente como
  qualquer site estático multi-página. Isto simplifica a indexação por
  motores de busca (cada página tem o seu próprio URL real, não um
  fragmento `#`) e funciona em GitHub Pages sem qualquer configuração.
- **`js/static-init.js`** faz o papel que antes era do router: monta
  cabeçalho/rodapé/drawer do carrinho/menu mobile/banner de cookies em
  todas as páginas, e expõe `GDM.router.navigate(path)` só como
  compatibilidade para código que ainda a chame (ex.: a pesquisa do
  cabeçalho) — a implementação atual limita-se a traduzir o `path` no
  nome do ficheiro `.html` correspondente e a fazer
  `window.location.href = ficheiro`, uma navegação real de página, não um
  "salto" de rota client-side.
- **Sem passo de build**: pode publicar a pasta tal como está no GitHub
  Pages, ou servir localmente com `python -m http.server` (não abrir por
  `file://`, porque os `fetch`/módulos e os caminhos relativos de alguns
  scripts pressupõem um servidor HTTP).

## 2. Estrutura de ficheiros

```
46 páginas HTML estáticas e pré-renderizadas na raiz do repo:
  index.html, loja.html, carrinho.html, checkout.html, favoritos.html,
  sobre.html, projetos.html, faq.html, envios.html,
  trocas.html, contacto.html, avaliacoes.html, privacidade.html, termos.html
  e 31 produto-<slug>.html (uma por produto do catálogo)
css/
  tokens.css             Variáveis de design (cor, tipografia, espaçamento)
  base.css                Reset e tipografia base
  layout.css              Cabeçalho, rodapé, contentores, grelhas utilitárias
  components.css          Botões, cartões, formulários, drawer, toasts, acordeão…
  animations.css          Scroll-reveal, microinterações, prefers-reduced-motion
  pages.css               Composições específicas de cada página
  overrides.css           Ver secção 2c — histórico de ajustes/patches, carregado
                          por último em todas as páginas
js/
  static-init.js          Monta cabeçalho/rodapé/drawers em todas as páginas;
                          substitui o antigo router (ver secção 1)
  utils/                  security.js, storage.js, format.js, bus.js, formHelpers.js
  data/                   icons.js, motifs.js, categoryArt.js, brandLogo.js,
                          products.js (catálogo), content.js (textos institucionais)
  state/                  cart.js, favorites.js, reviews.js, newsletter.js, conta.js, destaques.js
  components/             header.js, footer.js, cartDrawer.js, toast.js, productCard.js, ui.js
  pages/                  Só as páginas com interatividade própria (ver
                          secção 2a): cart.js, checkout.js, contact.js,
                          favorites.js, reviews.js, account.js
tools/
  gerar-paginas.js        Ver secção 2b
assets/
  fonts/                  DM Sans e Manrope (woff2, latin + latin-ext) — ver README.md lá dentro
  art/                    Ilustrações de produto (<slug>.svg, <slug>-b/-c.svg das
                          miniaturas) — escritas por tools/gerar-paginas.js, não editar à mão
  logo-grao-de-mostarda.png         Original (fallback do <picture>)
  logo-grao-de-mostarda-<96|192|384|666>.<avif|webp>
                          Versões leves do logótipo, geradas a partir do PNG
                          (sharp, fora do repositório); se o PNG mudar, gerar de novo
  og-image.png            Pré-visualização de partilha (PNG de paleta, ~30 KB)
```

## 2a. Que JavaScript cada página carrega

Todas as 47 páginas carregam `js/utils/*`, `js/data/*`, `js/state/*`,
`js/components/*` e `js/static-init.js` (cabeçalho, rodapé, drawer do
carrinho, menu mobile, banner de cookies, favoritos, toasts). Só 5 páginas
carregam também um ficheiro próprio de `js/pages/`, porque só essas têm
lógica que não dá para pré-renderizar (o conteúdo depende do que está em
`localStorage` ou de um formulário):

| Página          | Script próprio          |
|------------------|--------------------------|
| `carrinho.html`  | `js/pages/cart.js`       |
| `checkout.html`  | `js/pages/checkout.js`   |
| `contacto.html`  | `js/pages/contact.js`    |
| `favoritos.html` | `js/pages/favorites.js`  |
| `avaliacoes.html`| `js/pages/reviews.js`    |
| `conta.html`     | `js/pages/account.js` (+ `js/data/contaConfig.js`, `js/state/conta.js`) |

Nenhuma outra página carrega ficheiros de `js/pages/` — os antigos
`main.js`, `router.js` e os `js/pages/home.js`, `shop.js`, `product.js`,
`about.js`, `admin.js`, `infoPages.js`, `inspiration.js`, `legal.js`,
`notFound.js`, `projects.js` foram removidos do repositório por não serem
carregados por nenhum `.html` (confirmado por grep a todos os
`<script src>` antes da remoção); o conteúdo que geravam já está
pré-renderizado nas próprias páginas.

## 2b. `tools/gerar-paginas.js` — manter as páginas em sincronia com o catálogo

**Desde 16/12/2026 os produtos vêm do backoffice** (Supabase, ver `docs/BACKOFFICE.md`):
`node tools/ler-supabase.js` escreve `js/data/products.js` a partir do Supabase e só
depois se corre o gerador. Não editar os produtos à mão em `products.js`.
O botão "Publicar no site" do backoffice faz isto sozinho (workflow
`.github/workflows/publicar.yml`), e o mesmo workflow publica cada push no
GitHub Pages. Produtos com fotos (máximo 5, bucket `produtos-fotos` do
Supabase) mostram as fotos em vez da ilustração SVG.
O mesmo script escreve os blocos `BRAND`, `LEGAL` e `SHIPPING_INFO` de
`js/data/content.js` a partir da tabela `conteudo` (backoffice → Textos do
site): não os editar à mão. Os botões de filtro da loja e a grelha de
categorias da página inicial vêm de `CATEGORIES`.

Como o conteúdo dos produtos está pré-renderizado, mudar um preço ou texto
em `js/data/products.js` não muda sozinho o HTML. O script
`tools/gerar-paginas.js` (Node puro — `fs`, `path`, `vm`; corre com
`node tools/gerar-paginas.js`, sem instalar nada) lê `products.js` e
`content.js` e reescreve só as partes dependentes de produto:

- as 31 páginas `produto-<slug>.html` (nome, preço, preço antigo,
  descrição, texto longo, stock, tags, categoria, breadcrumb, meta
  tags/OG/Twitter, JSON-LD, "também vai gostar");
- a grelha de produtos da `loja.html`;
- a secção "Peças mais procuradas" da `index.html`;
- o `sitemap.xml`.
- as páginas legais `termos.html`, `privacidade.html` e `trocas.html`, a partir de
  `TERMS`, `PRIVACY_POLICY` e `TROCAS` em `content.js` (não editar estas páginas à
  mão). Os dados legais da vendedora (nome, NIF, morada, IVA) estão em `LEGAL`, no
  mesmo ficheiro; enquanto faltarem, o script avisa na consola.

Usa o HTML já existente de cada página como molde e faz *patch* cirúrgico
(em vez de reconstruir a página do zero), pelo que correr o script sem
alterar `products.js`/`content.js` não produz nenhuma diferença
(`git diff` vazio). Se um produto novo aparecer em `products.js`, o
script cria a `produto-<slug>.html` correspondente a partir de outra
página como molde; se um produto desaparecer do catálogo, a página antiga
**não é apagada automaticamente** — o script só avisa na consola, para o
ateliê decidir o que fazer com ela (redirecionar, manter, remover à mão).
Deve correr-se sempre que `products.js` ou `content.js` mudarem.

## 2c. CSS

O CSS foi reduzido de 16 para 7 ficheiros. `tokens.css`, `base.css`,
`layout.css`, `components.css`, `animations.css` e `pages.css` nunca
tiveram conflitos entre si e mantêm-se como estavam. Os 10 ficheiros de
ajustes que foram sendo acrescentados ao longo do projeto (`redesign.css`,
`polish-v2.css` a `polish-v6-request.css`, `cart-final-fix.css`,
`final-fixes.css`, `cart-backdrop-final.css` e `categories-redesign.css` —
este último, antes, só carregado na `index.html`) foram concatenados,
verbatim e pela mesma ordem exata em que eram carregados, num único
`css/overrides.css`, carregado por último em todas as páginas depois de
`pages.css`. Preserva-se assim, byte a byte, o resultado da cascata
original (incluindo os `!important` que já lá existiam — não foram
removidos, porque tentar decidir manualmente "qual é a regra final
efetiva" propriedade a propriedade revelou-se um exercício arriscado
sempre que duas classes diferentes, aplicadas ao mesmo elemento, competiam
pela mesma propriedade em ficheiros diferentes).

Limpeza de 23/11/2026 (sem mudar nada no que se vê):
- Tiradas as regras cujas classes já não existem em nenhuma página nem em
  nenhum JS (restos da Inspiração, do antigo cartão de contacto, dos
  cartões de categoria antigos, da newsletter em caixa, etc.).
- Tiradas as declarações que nunca ganham: quando o MESMO seletor, no MESMO
  `@media`, volta a definir a MESMA propriedade mais abaixo na cascata
  (quase sempre no `overrides.css`), a declaração de cima foi apagada. Só a
  de cima, nunca a que vale.
- Verificado com um navegador automático: estilos calculados de todos os
  elementos (incluindo `::before`/`::after`) iguais antes e depois, nas 47
  páginas, a 1440 px e 390 px, com e sem carrinho, e com gaveta do
  carrinho, menu, pesquisa, hover, foco e formulários com erro.

Juntar o `overrides.css` aos 6 ficheiros de base continua por fazer, de
propósito: mudar uma regra de ficheiro muda a ordem da cascata, e o ganho
(arrumação) não compensa o risco de partir algo.

## 3. O que é real (funciona de verdade, sem backend)

- **Catálogo de produtos** (`js/data/products.js`): 9 categorias, 31
  produtos com preço, descrição, stock e avaliações — tudo como dados
  estáticos no próprio código, `Object.freeze`d recursivamente
  (`deepFreeze`) para não poderem ser alterados a partir da consola do
  browser. **Não existem campos de personalização no site** (ver secção 1
  do briefing atualizado): a loja vende os produtos tal como apresentados;
  qualquer nome, versículo ou detalhe específico combinado com um cliente
  é tratado fora do site, por WhatsApp.
- **Carrinho de compras** (`localStorage`, chave `gdm:cart`): persiste entre
  visitas, soma quantidades por produto, respeita o stock definido no
  catálogo. **O preço usado em qualquer soma vem sempre de
  `GDM.catalog`, nunca do que estiver guardado no `localStorage`** — se
  alguém editar a consola para mudar o preço ou a quantidade guardada, o
  total apresentado continua a ser recalculado a partir do catálogo atual.
- **Favoritos**: lista de IDs em `localStorage`, filtrada contra o catálogo
  atual (um ID que já não exista é ignorado).
- **Avaliações**: guardadas no **Supabase** (base de dados partilhada,
  região UE) — qualquer visitante deixa uma avaliação, ela fica
  **pendente** até o ateliê a aprovar no painel do Supabase, e a partir daí
  aparece para todos (página de avaliações, ficha de produto, estrelas nos
  cartões, testemunhos da Início). A segurança está na própria base de dados
  (Row Level Security + permissões por coluna, `tools/supabase-avaliacoes.sql`):
  a chave pública do site só lê avaliações aprovadas e só cria pendentes.
  Pedidos com `fetch()` direto à API REST, sem SDK (`js/state/reviews.js`);
  vistas e formulário em `js/pages/reviews.js`. Com `js/data/reviewsConfig.js`
  por preencher, o site mostra "As avaliações estão a chegar em breve".
  Nunca há avaliações inventadas. Guia completo: `docs/AVALIACOES.md`.
- **Contas de cliente (opcionais; desligadas até `js/data/contaConfig.js`
  ter `ativa: true`).**
  - Entrada por e-mail com código de 6 dígitos (sem passwords) e, se
    ligados, Google e Facebook (OAuth com PKCE).
  - Mesmo projeto Supabase das avaliações. `fetch()` direto à API, sem SDK
    (`js/state/conta.js`). Página em `conta.html` + `js/pages/account.js`.
  - Com sessão:
    - o carrinho e os favoritos são guardados na conta, com 1,5 s de atraso
      e com `keepalive` ao sair da página;
    - ao abrir uma página, a conta é lida no máximo 1 vez por minuto;
    - ao entrar, o carrinho do navegador junta-se ao da conta com as regras
      de `loadRaw()`;
    - ao terminar sessão, o carrinho e os favoritos do navegador são limpos.
  - O checkout vem preenchido com o perfil. Ao confirmar "Já enviei o
    pedido", a encomenda é gravada no histórico da conta. Se a gravação
    falhar, nada fica bloqueado.
  - A mensagem do convidado não mudou.
  - Segurança na base de dados (`tools/supabase-contas.sql`):
    - RLS: só as linhas da própria pessoa;
    - permissões por coluna;
    - encomendas só se inserem e leem;
    - limites de tamanho e 10 encomendas por hora;
    - `apagar_minha_conta()` apaga tudo em cascata.
  - A sessão fica em `localStorage` (`gdm:sessao`), como no SDK oficial. A
    CSP `script-src 'self'` e o uso exclusivo de `textContent`/`el()` são
    a defesa contra quem a tente roubar por XSS.
  - Com `ativa: false`, o gerador não põe o ícone, os scripts nem a secção
    da privacidade. A `conta.html` existe sempre, com `noindex` e fora do
    sitemap.
  - Guia completo: `docs/CONTAS.md`.
- **Newsletter: desligada.** O formulário guardava o e-mail só no
  `localStorage` do visitante e ninguém o recebia, por isso saiu do site até
  haver um serviço real. Interruptor: `GDM.content.NEWSLETTER = { ativa: false }`
  em `js/data/content.js`. Com `false`, o gerador não escreve o bloco
  "Fica a par" nem o botão "Cancelar subscrição da newsletter" no rodapé, e
  `footer.js` também não os monta no fallback. O código fica pronto:
  `js/state/newsletter.js`, `newsletterForm`/`wireNewsletterForm` em
  `footer.js` e o molde em `tools/gerar-paginas.js`. A Política de
  Privacidade diz que a newsletter ainda não está disponível.
  **Para voltar a ligar:**
  1. escolher o serviço (Brevo, Buttondown…) e criar a lista;
  2. mudar `GDM.newsletter.subscribe` (`js/state/newsletter.js`) para enviar
     o e-mail ao serviço (atualizar também o `connect-src` da CSP no
     gerador, ou usar o formulário alojado do serviço);
  3. pôr `NEWSLETTER = { ativa: true }`;
  4. atualizar a Política de Privacidade (`PRIVACY_POLICY`): que dados, que
     serviço os aloja, como cancelar;
  5. correr `node tools/gerar-paginas.js` e fazer push. O rodapé volta a
     ficar exatamente como estava.
- **Checkout**: formulário totalmente validado (nome, e-mail, telefone,
  morada, código postal); gera um resumo da encomenda e abre um link
  `wa.me` (WhatsApp) ou `mailto:` pré-preenchido com todos os dados, para o
  cliente enviar manualmente ao ateliê. **Não existe cobrança automática** —
  o texto do resumo diz sempre explicitamente que o pagamento é confirmado
  à parte.

  **A mensagem que chega ao ateliê não é uma fonte de confiança.** É
  montada no browser do cliente e qualquer pessoa a pode alterar antes de a
  enviar (preços, total, número). Não há base de dados de encomendas (ver
  secção 4). Por isso, antes de combinar o pagamento, o ateliê confirma
  sempre:
  1. cada artigo pelo código entre parênteses retos (ex.: `[bib-01]`) e o
     preço unitário, comparando com a loja (`js/data/products.js`);
  2. as contas (quantidade × preço, subtotal, portes de
     `GDM.content.SHIPPING_INFO`);
  3. que o número `GM-XXXXXXXX` ainda não apareceu noutra encomenda. É
     aleatório (8 caracteres, `crypto.getRandomValues`, não dá para
     adivinhar), mas não há nada central a garantir que é único.
  O valor a pagar é sempre o que o ateliê confirmar, nunca o da mensagem.

  **Dados pessoais no link do WhatsApp (decisão consciente, 2026-11-22).**
  O link `wa.me` leva a mensagem completa no URL (nome, telefone, e-mail,
  morada). Pode ficar no histórico do browser e nos registos do WhatsApp,
  que é quem recebe a mensagem de qualquer forma. Ficou assim porque o
  ateliê precisa destes dados para enviar a encomenda. Se um dia mudar:
  tirar e-mail e telefone da mensagem em `buildMessage` (`js/pages/checkout.js`).
  O link nunca é guardado em `localStorage`.
- **Pesquisa e filtros da loja**: filtragem e ordenação client-side sobre o
  array de produtos, refletida na própria URL (`loja.html?categoria=...`).
- **Segurança de entrada**: todo o texto escrito pelo utilizador (pesquisa,
  formulários, avaliações, parâmetros de rota) passa por
  `GDM.security.sanitizeInput` / `sanitizeSlug` e é sempre inserido no DOM
  via `textContent` (nunca `innerHTML` com valor do utilizador) — ver
  `js/utils/security.js`.

## 4. O que é maquete / precisa de backend para produção

Isto **não é uma loja com pagamento ou gestão de encomendas real**. Para lá
chegar, seria necessário construir (fora do âmbito deste projeto estático):

- **Pagamento automático real** (Stripe, SIBS/MBWay API, etc.). Hoje o
  "checkout" só prepara uma mensagem para WhatsApp/e-mail; a confirmação do
  pagamento é 100% manual, tal como pedido no briefing.
- **Base de dados de encomendas.** Não existe nenhum registo persistente e
  partilhado das encomendas — cada visitante só vê o que está no seu
  próprio `localStorage`. Duas pessoas em computadores diferentes não veem
  as encomendas uma da outra.
- **Envio automático de e-mails** (confirmação de encomenda, boas-vindas da
  newsletter, notificações de estado). Hoje qualquer e-mail é aberto no
  cliente de e-mail do próprio utilizador via `mailto:`, nunca enviado pelo
  site.
- **Gestão de stock em tempo real partilhada.** O stock no catálogo é um
  número fixo no código; cada visitante vê o mesmo valor, mas comprar não o
  decrementa para os outros visitantes (não há servidor a coordenar isso).
- **Fotografia real de produto.** Todas as imagens de produto são
  composições SVG geradas (`js/data/categoryArt.js`), com direção de arte
  cuidada (gradiente por categoria, ícone ilustrado, motivo botânico de
  canto, etiqueta com o nome da categoria) — não fotografias reais. É o
  ponto de maior impacto visual para uma substituição futura: bastaria
  trocar a chamada a `GDM.categoryArt.productArt(product)` por um elemento
  `<img>` apontando para o ficheiro de fotografia real de cada produto.
- **Logótipo**: `js/data/brandLogo.js` contém uma **recriação em SVG**
  fiel à descrição do logótipo oficial confirmada em 2026-09-01 (placa de
  couro de contorno irregular com bordas costuradas, letras douradas
  metálicas, gota dourada no canto superior esquerdo, faixa "Personalizados
  Cristãos", versículos de referência e um anel/argola dourado metálico
  decorativo), porque o ficheiro `assets/logo.webp` mencionado no briefing
  nunca foi fornecido ao repositório (apenas descrito em texto). Assim que o
  ficheiro oficial (idealmente com fundo transparente) estiver disponível,
  basta colocá-lo em `assets/logo.webp` e substituir as chamadas a
  `GDM.brand.logoSvg()` (no cabeçalho, rodapé, página de contacto e menu
  mobile) por
  `<img src="assets/logo.webp" alt="Grão de Mostarda Personalizados Cristãos">`.

## 5. Modelo de dados do carrinho (nota de segurança)

Cada linha do carrinho guardada em `localStorage` tem apenas
`{ productId, qty, personalization }` — **nunca preço, nunca nome do
produto, nunca stock**. Ao ler o carrinho (`GDM.cart.getState()`):

1. Cada `productId` é procurado no catálogo atual (`GDM.catalog.getById`).
   Se já não existir, a linha é descartada silenciosamente.
2. A quantidade é sempre recortada (`Math.min`) ao stock atual do produto e
   a um máximo de 20 unidades por linha — mesmo que o valor guardado seja
   maior.
3. O total de cada linha (`lineTotal`) é sempre `product.price * qty`, lido
   do catálogo `Object.freeze`d, nunca de um valor gravado anteriormente.

Isto significa que editar manualmente `localStorage` (ou tentar alterar
`GDM.catalog` a partir da consola, o que falha por estar congelado) não
consegue alterar o total apresentado ao utilizador nem o valor comunicado
ao ateliê no resumo da encomenda. Isto protege contra erros e mexidas no
browser, **não** contra quem edite o texto da mensagem antes de a enviar
— para isso, ver a verificação manual em "Checkout" (secção 3).

## 6a. SEO, dados estruturados e conformidade legal (ronda de Prioridade 1, 2026-09-03)

- **Avaliações honestas em todo o site.** Médias e contagens vêm só de
  avaliações reais aprovadas (vista `resumo_avaliacoes` no Supabase); sem
  avaliações, nenhum selo de nota aparece. `aggregateRating`/`review` no
  JSON-LD só são escritos por `node tools/gerar-paginas.js --com-avaliacoes`,
  a partir das avaliações aprovadas (ver `docs/AVALIACOES.md`).
- **Meta tags por página, já pré-renderizadas**: title, description,
  `<link rel="canonical">`, Open Graph, Twitter Card e JSON-LD
  (`Product`+`BreadcrumbList` na ficha de produto, `Organization` na
  início, `BreadcrumbList` na loja) já vêm escritos no `<head>` de cada
  página estática — não há nenhum passo de JavaScript a preenchê-los em
  tempo de execução. `tools/gerar-paginas.js` (secção 2b) é quem os
  mantém corretos sempre que o catálogo muda. `js/utils/meta.js`
  (`GDM.meta.set`/`setJsonLd`/`clearJsonLd`) continua a ser carregado por
  todas as páginas mas **já não é chamado por nenhum script** desde que
  `main.js`/`router.js` (que eram quem o chamava, numa versão anterior
  do site que usava router client-side) foram removidos — fica como
  código morto, não removido por estar fora do critério usado para
  limpar `js/` (remover só o que **nenhuma** página carrega), mas é um
  candidato óbvio para uma limpeza futura.
  `BRAND.siteUrl` (`js/data/content.js`) é hoje um **placeholder**
  (`https://graodemostarda.pt`) — atualizar para o domínio final assim que
  estiver decidido, e depois correr `node tools/gerar-paginas.js` para
  propagar o novo domínio ao `canonical`, `og:url`, `og:image`, JSON-LD e
  `sitemap.xml` de todas as páginas (`robots.txt` continua manual, ver
  abaixo).
- **Imagem de partilha** (`assets/og-image.png`, 1200×630): gerada uma única
  vez a partir de um template HTML com o logótipo real e a paleta da marca,
  via screenshot Playwright — não existe pipeline de geração automática.
  Serve de `og:image`/`twitter:image` por omissão em todas as páginas até
  existir fotografia real de produto (ver secção 4).
- **Dados estruturados JSON-LD**: já vêm escritos, por página, no próprio
  HTML (`<script type="application/ld+json">` no `<head>`) — sem nenhum
  passo de JavaScript a injetá-los ou a limpá-los em runtime. A início
  publica `Organization`; cada ficha de produto publica `Product` (com
  `aggregateRating` **só** quando há avaliações reais) e `BreadcrumbList`;
  a loja publica `BreadcrumbList`. `tools/gerar-paginas.js` mantém estes
  blocos corretos sempre que o catálogo muda.
- **`sitemap.xml`** (raiz do repo): já usa URLs reais por página
  (`https://.../produto-<slug>.html`, `https://.../loja.html?categoria=...`,
  etc.), não fragmentos `#` — consistente com o site já não ser uma SPA
  (secção 1). É **gerado automaticamente** por `tools/gerar-paginas.js`
  (secção 2b) a partir de `products.js`/`content.js`, listando as rotas
  institucionais, as 9 categorias e os 31 produtos. `robots.txt` continua
  estático e editado à mão (não depende do catálogo).
- **Páginas legais** (`privacidade.html`, `termos.html`): já pré-renderizadas
  como as restantes; o texto-fonte continua em
  `GDM.content.PRIVACY_POLICY`/`TERMS` (`js/data/content.js`) mas não há
  nenhum `js/pages/legal.js` a lê-lo em runtime — esse ficheiro foi
  removido por não ser carregado por nenhuma página (secção 2a). Exigidas
  por lei (RGPD/UE) por já existir recolha de dados via formulário de
  contacto, checkout e newsletter — mesmo sem checkout de pagamento
  automático. Linkadas no rodapé.
- **Banner de consentimento de cookies** (`js/components/cookieConsent.js`,
  `GDM.consent`): guarda a escolha (aceitar/recusar não-essenciais) em
  `localStorage` (`gdm:cookie_consent`) e não volta a aparecer depois de
  respondido. `GDM.consent.isAllowed('analytics')` está pronto a ser
  verificado por qualquer script de terceiros futuro (Google Analytics 4,
  Plausible, pixel do Meta/Instagram) antes de o injetar no DOM; hoje o
  site não carrega nenhum script de terceiros, por
  isso esta função ainda não é chamada em lado nenhum além do próprio banner.
- **Hoje o site não usa nada que exija consentimento.** Com as fontes
  alojadas no próprio site (`assets/fonts/`, antes vinham do Google
  Fonts), a fotografia do rodapé também local (antes vinha do Unsplash) e
  sem analytics nem pixels, nenhum pedido sai para terceiros ao abrir uma
  página — a Content-Security-Policy (`default-src 'self'`) garante-o. O
  `localStorage` usado (carrinho, favoritos, newsletter, escolha de
  cookies) é estritamente necessário ao que o visitante pede. O banner e o
  `GDM.consent` ficam como estão, prontos para o dia em que se acrescente
  algo não essencial. Exceção futura: o pedido à API do Supabase para ler
  avaliações (secção de avaliações, `docs/AVALIACOES.md`) é funcional — o
  conteúdo que o visitante abriu — e não grava nada no browser.

## 6b. Acessibilidade e movimento

- Todas as animações de scroll-reveal e microinterações respeitam
  `prefers-reduced-motion: reduce` (ver `css/animations.css` e
  `--dur-*` em `css/tokens.css`, reduzidos a `1ms` nesse caso).
- Drawers (carrinho, menu mobile) prendem o foco (`GDM.components.trapFocus`)
  e devolvem-no ao elemento que os abriu ao fechar; fecham com `Esc`.
- Todo o catálogo de ícones é SVG com `aria-hidden` quando decorativo, e os
  botões de ícone têm sempre `aria-label`.
