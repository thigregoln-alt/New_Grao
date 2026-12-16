/* ==========================================================================
   Gera as páginas dependentes do catálogo (js/data/products.js) e do
   conteúdo institucional (js/data/content.js): as fichas de produto
   (produto-<slug>.html), a grelha da loja.html, a secção "Peças mais
   procuradas" da index.html, o sitemap.xml e o molde comum a todas as
   páginas da raiz (<head>, cabeçalho, rodapé — ver regenerateChrome).

   Uso:  node tools/gerar-paginas.js
         node tools/gerar-paginas.js --com-avaliacoes
         node tools/gerar-paginas.js --apagar-paginas-antigas
           (apaga as páginas de produtos que saíram do catálogo — o
           workflow de publicar usa-a)
           (lê as avaliações APROVADAS do Supabase e escreve-as em HTML
           estático na ficha de cada produto — as 5 mais recentes — e no
           JSON-LD aggregateRating/review, para contarem para o Google.
           Depois de aprovar avaliações novas: correr com esta opção e
           fazer push. Sem a opção, o que lá estiver é mantido.)

   Como funciona: usa o HTML já existente de cada página como molde e
   substitui só as partes que dependem dos dados do produto (nome, preço,
   descrição, stock, categoria, meta tags, JSON-LD, "também vai gostar").
   Tudo o resto (SVGs ilustrativos, CSS, JS, secções institucionais) fica
   byte a byte igual. Se um produto novo aparecer em products.js, a
   página produto-<slug>.html é criada a partir de outra como molde. Se
   um produto desaparecer, a página antiga não é apagada — fica só um
   aviso na consola.
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const rp = (...segments) => path.join(ROOT, ...segments);

/* -------------------------------------------------------------------------
   Carregar os módulos reais de js/ (sem DOM — só construção de strings) para
   reaproveitar exatamente a mesma lógica de ilustração/formatação/segurança
   que o site usa em runtime, em vez de a duplicar aqui.
   ------------------------------------------------------------------------- */
const sandbox = { window: {} };
vm.createContext(sandbox);
function loadModule(rel) {
  vm.runInContext(fs.readFileSync(rp(rel), 'utf8'), sandbox, { filename: rel });
}
['js/utils/security.js', 'js/data/motifs.js', 'js/data/categoryArt.js', 'js/data/icons.js', 'js/utils/format.js', 'js/data/products.js', 'js/data/content.js', 'js/data/contaConfig.js']
  .forEach(loadModule);

const GDM = sandbox.window.GDM;
const PRODUCTS = GDM.catalog.PRODUCTS;
const CATEGORIES = GDM.catalog.CATEGORIES;
/* Domínio do site: ÚNICA fonte é BRAND.siteUrl em js/data/content.js. Todos
   os URLs absolutos (canonical, og:url, imagens de partilha, JSON-LD,
   sitemap.xml e robots.txt) são escritos a partir daqui — para mudar de
   domínio basta mudar siteUrl e correr este gerador. */
const SITE_URL = GDM.content.BRAND.siteUrl.replace(/\/$/, '');

/* Lê um ficheiro de texto com as quebras de linha normalizadas para \n
   (no Windows o git pode ter feito checkout com \r\n). Os ficheiros
   escritos pelo gerador ficam sempre com \n — o git normaliza na mesma. */
function readText(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function escText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
}
function priceHtml(value) {
  return GDM.format.currency(value).replace(/ /g, '&nbsp;');
}
function relatedFor(product) {
  return PRODUCTS.filter((p) => p.category === product.category && p.id !== product.id).slice(0, 4);
}
/* Nota: usa o caractere de espaço insecável real (nunca a entidade &nbsp;)
   porque o resultado ainda vai passar por escAttr/escText — a entidade só é
   inserida no fim, depois de escapar o resto do texto. */
function metaDescriptionRaw(product) {
  return product.name + ' — ' + product.categoryLabel + ' a partir de ' + GDM.format.currency(product.price) + '. ' + product.description;
}

/* Encontra o índice logo a seguir ao fecho da tag aberta em openIdx,
   contando aberturas/fechos aninhados da mesma tag (ex.: <div>...<div>...</div>...</div>). */
function findBlockEnd(html, openIdx, tagName) {
  const openNeedle = '<' + tagName;
  const closeNeedle = '</' + tagName + '>';
  let depth = 0;
  let i = openIdx;
  for (;;) {
    const no = html.indexOf(openNeedle, i);
    const nc = html.indexOf(closeNeedle, i);
    if (nc === -1) return -1;
    if (no !== -1 && no < nc) { depth++; i = no + openNeedle.length; }
    else { depth--; i = nc + closeNeedle.length; if (depth === 0) return i; }
  }
}

/* -------------------------------------------------------------------------
   Ilustrações de produto em ficheiro (assets/art/<slug>.svg) em vez de SVG
   inline repetido em cada página: o browser descarrega cada uma uma vez e
   guarda-a em cache. Os SVGs não dependem de CSS da página (cores fixas,
   sem currentColor nem variáveis), por isso ficam iguais dentro de <img>.
   ------------------------------------------------------------------------- */
const artFiles = new Map(); // caminho absoluto -> conteúdo, escritos no fim por main()

/* Os ids internos (gradientes/padrões) vêm de um contador global — são
   renumerados por ficheiro para o resultado ser sempre o mesmo. */
function normalizeSvgIds(svg) {
  const ids = [];
  svg.replace(/ id="([^"]+)"/g, (_m, id) => { if (!ids.includes(id)) ids.push(id); return _m; });
  ids.forEach((id, i) => {
    const next = 'a' + (i + 1);
    svg = svg.split(' id="' + id + '"').join(' id="' + next + '"').split('url(#' + id + ')').join('url(#' + next + ')');
  });
  return svg;
}

function artPath(product, variant) {
  const name = product.slug + (variant ? '-' + variant : '') + '.svg';
  if (!artFiles.has(name)) {
    const art = GDM.categoryArt.productArt(variant ? Object.assign({}, product, { slug: product.slug + '-' + variant }) : product);
    // tamanho intrínseco explícito: sem ele o browser assume 300×150 dentro de <img>
    artFiles.set(name, normalizeSvgIds(art).replace('<svg viewBox="0 0 400 500"', '<svg width="400" height="500" viewBox="0 0 400 500"') + '\n');
  }
  return 'assets/art/' + name;
}

/* <img> de uma ilustração. opts.priority = primeira fila / imagem principal
   (eager + fetchpriority alta); sem isso, lazy. */
function artImg(product, opts) {
  opts = opts || {};
  const loading = opts.priority ? ' loading="eager" fetchpriority="high"' : (opts.eager ? '' : ' loading="lazy"');
  // produto com fotos (backoffice): foto real em vez da ilustração. opts.foto = n.º da foto (0 = principal)
  const foto = GDM.categoryArt.productPhoto(product, opts.foto || 0);
  if (foto && !opts.variant) {
    return '<img class="product-photo" src="' + escAttr(foto) + '" width="400" height="500" alt="' + escAttr(product.name) + '"' + loading + ' decoding="async">';
  }
  return '<img class="product-art" src="' + artPath(product, opts.variant) + '" width="400" height="500" alt="' + escAttr(product.name) + ' — pré-visualização ilustrada"' + loading + ' decoding="async">';
}

let warnings = [];
let staticReviews = null; // preenchido por --com-avaliacoes
function warn(msg) { warnings.push(msg); console.warn('AVISO: ' + msg); }

/* --apagar-paginas-antigas: apaga as páginas de produtos que já não estão no
   catálogo (apagados ou escondidos no backoffice) e os desenhos que deixaram
   de ser usados. Sem a opção, só avisa (como antes). */
const APAGAR_ANTIGAS = process.argv.includes('--apagar-paginas-antigas');

/* -------------------------------------------------------------------------
   Cartão de produto (usado na loja, no destaque da Início e em "também
   vai gostar"): só troca texto/atributos — nunca toca no SVG interno.
   ------------------------------------------------------------------------- */

/* Link à volta da imagem do cartão (a imagem também abre o produto). Fica
   fora da ordem do Tab e escondido dos leitores de ecrã, porque o título e
   o botão "Ver produto" já são links para o mesmo sítio. */
function mediaLink(href, mediaHtml) {
  return '<a class="product-card__media-link" href="' + href + '" tabindex="-1" aria-hidden="true">' + mediaHtml + '</a>';
}
function patchCard(html, cardOpenIdx, product, mediaOpts) {
  const cardEnd = findBlockEnd(html, cardOpenIdx, 'article');
  if (cardEnd === -1) return null;
  let card = html.slice(cardOpenIdx, cardEnd);
  const href = 'produto-' + product.slug + '.html';

  // a imagem também abre o produto: tira o link antigo (se existir) e volta a pô-lo com o href certo
  card = card.replace(/<a class="product-card__media-link"[^>]*>(<div class="product-card__media">[\s\S]*?<\/div>)<\/a>/, '$1');
  const mediaStart = card.indexOf('<div class="product-card__media">');
  if (mediaStart !== -1) {
    const mediaEnd = findBlockEnd(card, mediaStart, 'div');
    card = card.slice(0, mediaStart) + mediaLink(href, '<div class="product-card__media">' + artImg(product, mediaOpts) + '</div>') + card.slice(mediaEnd);
  }

  // vazio no HTML: o selo "Destaque" (mais vistos) é posto pelo JS no browser
  const badgesHtml = '<div class="product-card__badges"></div>';
  card = card.replace(/<div class="product-card__badges">[\s\S]*?<\/div>/, badgesHtml);

  card = card.replace(/<span class="product-card__cat">[^<]*<\/span>/, '<span class="product-card__cat">' + escText(product.categoryLabel) + '</span>');

  card = card.replace(/<h3 class="product-card__title"><a href="[^"]*">[^<]*<\/a><\/h3>/,
    '<h3 class="product-card__title"><a href="' + href + '">' + escText(product.name) + '</a></h3>');

  if (card.indexOf('product-card__desc') !== -1) {
    card = card.replace(/<p class="product-card__desc">[^<]*<\/p>/, '<p class="product-card__desc">' + escText(product.description) + '</p>');
  }

  const metaHtml = '<div class="product-card__meta"><span class="product-card__price">' + priceHtml(product.price) + '</span></div>';
  card = card.replace(/<div class="product-card__meta">[\s\S]*?<\/div>/, metaHtml);

  card = card.replace(/<a class="btn btn--outline btn--sm btn--block" href="[^"]*">Ver produto<\/a>/,
    '<a class="btn btn--outline btn--sm btn--block" href="' + href + '">Ver produto</a>');

  return html.slice(0, cardOpenIdx) + card + html.slice(cardEnd);
}

/* Constrói um cartão de produto de raiz (só usado quando uma secção muda de
   composição — produto novo/removido/reordenado — porque nesse caso não há
   cartão antigo para reaproveitar). IDs internos do SVG são novos: não têm
   qualquer efeito visual (são só referências de gradiente/padrão). */
function buildCard(product, opts) {
  opts = opts || {};
  const href = 'produto-' + product.slug + '.html';
  const media = mediaLink(href, '<div class="product-card__media">' + artImg(product, opts.media) + '</div>');
  const fav = '<button class="product-card__fav" type="button" aria-pressed="false" aria-label="Adicionar aos favoritos">' + GDM.icons.icon('heart') + '</button>';
  const badges = '<div class="product-card__badges"></div>';
  const desc = opts.hero ? '<p class="product-card__desc">' + escText(product.description) + '</p>' : '';
  const meta = '<div class="product-card__meta"><span class="product-card__price">' + priceHtml(product.price) + '</span></div>';
  return '<article class="product-card' + (opts.hero ? ' product-card--hero' : '') + '" data-reveal="' + (opts.reveal || 'fade') + '" style="--reveal-index: ' + (opts.revealIndex || 0) + ';">' +
    '<div style="position:relative">' + media + fav + badges + '</div>' +
    '<div class="product-card__body"><span class="product-card__cat">' + escText(product.categoryLabel) + '</span>' +
    '<h3 class="product-card__title"><a href="' + href + '">' + escText(product.name) + '</a></h3>' +
    desc + meta + '</div>' +
    '<div class="product-card__footer"><a class="btn btn--outline btn--sm btn--block" href="' + href + '">Ver produto</a></div>' +
    '</article>';
}

/* Aplica patchCard a cada <article class="product-card" a seguir a
   startIdx, na ordem dada por expectedSlugs. Se a lista de slugs já
   presente no HTML não bater certo com expectedSlugs (produto novo,
   removido ou secção reordenada), devolve null para o chamador decidir
   regenerar a secção inteira. */
function patchCardSequence(html, startIdx, endIdx, expectedProducts, mediaOptsFor) {
  const region = html.slice(startIdx, endIdx);
  const hrefs = [...region.matchAll(/<h3 class="product-card__title"><a href="produto-([^"]+)\.html">/g)].map((m) => m[1]);
  const expectedSlugs = expectedProducts.map((p) => p.slug);
  if (hrefs.length !== expectedSlugs.length || hrefs.some((h, i) => h !== expectedSlugs[i])) return null;

  let out = html;
  // percorre de trás para a frente para não invalidar índices já calculados
  const positions = [];
  let idx = startIdx;
  for (let i = 0; i < expectedProducts.length; i++) {
    idx = out.indexOf('<article class="product-card', idx);
    positions.push(idx);
    idx = findBlockEnd(out, idx, 'article');
  }
  for (let i = positions.length - 1; i >= 0; i--) {
    const patched = patchCard(out, positions[i], expectedProducts[i], mediaOptsFor ? mediaOptsFor(i) : null);
    if (patched === null) return null;
    out = patched;
  }
  return out;
}

/* -------------------------------------------------------------------------
   Página de produto individual
   ------------------------------------------------------------------------- */
function buildProductPagePath(slug) { return rp('produto-' + slug + '.html'); }

/* Envio Normal (CTT) para Portugal, com os valores de SHIPPING_INFO: preço
   de uma unidade — grátis se o próprio produto já passa o limite. Prazos:
   produção 3–7 dias úteis + entrega 3–5 dias úteis (envios.html). */
function shippingDetailsLd(price) {
  const info = GDM.content.SHIPPING_INFO;
  return {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: (price >= info.freeShippingFrom ? 0 : info.normalPrice).toFixed(2), currency: 'EUR' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'PT' },
    deliveryTime: {
      '@type': 'ShippingDeliveryTime',
      handlingTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 7, unitCode: 'DAY' },
      transitTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 5, unitCode: 'DAY' },
    },
  };
}

function regenerateProductPage(product, existingHtml) {
  let html = existingHtml;
  const name = product.name;
  const titleText = escText(name) + ' · Atelier Grão de Mostarda';
  const titleAttr = escAttr(name) + ' · Atelier Grão de Mostarda';
  const descFull = escAttr(metaDescriptionRaw(product)).replace(/ /g, '&nbsp;');
  const canonical = SITE_URL + '/produto-' + product.slug + '.html';

  html = html.replace(/<title>[^<]*<\/title>/, '<title>' + titleText + '</title>');
  html = html.replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + descFull + '">');
  html = html.replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + titleAttr + '">');
  html = html.replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + descFull + '">');
  html = html.replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + canonical + '">');
  html = html.replace(/<meta property="og:url" content="[^"]*">/, '<meta property="og:url" content="' + canonical + '">');
  html = html.replace(/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + titleAttr + '">');
  html = html.replace(/<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + descFull + '">');

  const productLd = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: product.name, description: product.description,
    image: (product.photos && product.photos.length) ? product.photos.slice() : SITE_URL + '/assets/og-image.png', category: product.categoryLabel,
    offers: {
      '@type': 'Offer', priceCurrency: 'EUR', price: product.price.toFixed(2),
      availability: product.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      url: canonical,
      shippingDetails: shippingDetailsLd(product.price),
    },
  };
  // aggregateRating/review: só com avaliações reais aprovadas (--com-avaliacoes);
  // sem a opção, mantém-se o que já estava na página
  const reviewsLd = productReviewsStatic(product) ? productReviewsStatic(product).ld : previousReviewsLd(html);
  Object.assign(productLd, reviewsLd);
  html = setJsonLd(html, 'product', productLd);

  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Início', item: SITE_URL + '/' },
      { '@type': 'ListItem', position: 2, name: 'Loja', item: SITE_URL + '/loja.html' },
      { '@type': 'ListItem', position: 3, name: product.categoryLabel, item: SITE_URL + '/loja.html?categoria=' + product.category },
      { '@type': 'ListItem', position: 4, name: product.name, item: canonical },
    ],
  };
  html = setJsonLd(html, 'breadcrumb', breadcrumbLd);

  html = html.replace(/<body data-gdm-page="produto" data-product-slug="[^"]*">/, '<body data-gdm-page="produto" data-product-slug="' + product.slug + '">');

  // breadcrumb visível
  html = html.replace(/(<nav class="breadcrumb"[^>]*>)([\s\S]*?)(<\/nav>)/, function (_m, open, _mid, close) {
    return open +
      '<a href="index.html">Início</a><span aria-hidden="true">/</span>' +
      '<a href="loja.html">Loja</a><span aria-hidden="true">/</span>' +
      '<a href="loja.html?categoria=' + product.category + '">' + escText(product.categoryLabel) + '</a><span aria-hidden="true">/</span>' +
      '<span aria-current="page">' + escText(product.name) + '</span>' + close;
  });

  // painel de informação do produto
  html = html.replace(/<span class="badge badge--outline">[^<]*<\/span><h1 class="product-info__title">[^<]*<\/h1>/,
    '<span class="badge badge--outline">' + escText(product.categoryLabel) + '</span><h1 class="product-info__title">' + escText(product.name) + '</h1>');
  // linha de avaliações junto ao título (estrelas + média + nº), preenchida
  // pelo JS; o espaço fica reservado para não haver salto de layout
  // (regex e não findBlockEnd: as estrelas têm <path>, que também começa por "<p")
  const oldRating = html.match(/<p class="product-info__rating" data-gdm-rating="">([\s\S]*?)<\/p>/);
  const ratingLine = '<p class="product-info__rating" data-gdm-rating="">' + (productReviewsStatic(product) ? productReviewsStatic(product).rating : (oldRating ? oldRating[1] : '')) + '</p>';
  if (html.indexOf('data-gdm-rating') === -1) {
    html = html.replace(/(<h1 class="product-info__title">[^<]*<\/h1>)/, '$1' + ratingLine);
  } else {
    html = html.replace(/<p class="product-info__rating" data-gdm-rating="">[\s\S]*?<\/p>/, ratingLine);
  }

  const priceRow = '<div class="product-info__price-row"><span class="product-info__price">' + priceHtml(product.price) + '</span></div>';
  const stockOk = product.stock > 5;
  const stockLabel = stockOk ? 'Em stock' : (product.stock > 0 ? 'Últimas unidades (' + product.stock + ')' : 'Esgotado');
  const stockLine = '<p class="product-info__stock ' + (stockOk ? 'product-info__stock--ok' : 'product-info__stock--low') + '">' + stockLabel + '</p>';

  // preço e quantidade na mesma linha (.product-info__buy-row), com o stock
  // por baixo do preço e o título "Quantidade" por baixo do box "- 1 +";
  // o seletor e o stock antigos, soltos no painel, são retirados
  const qtyField = '<div class="field product-info__qty"><label>Quantidade</label><div class="qty-stepper"><button type="button" aria-label="Diminuir quantidade">−</button>' +
    '<input type="number" min="1" max="' + product.stock + '" value="1" aria-label="Quantidade"><button type="button" aria-label="Aumentar quantidade">+</button></div></div>';
  html = html.replace(/<div class="field[^"]*"[^>]*><label>Quantidade<\/label><div class="qty-stepper">[\s\S]*?<\/div><\/div>/, '');
  html = html.replace(/<p class="product-info__stock [^"]*">[^<]*<\/p>/, '');
  const buyRow = '<div class="product-info__buy-row">' + priceRow + stockLine + qtyField + '</div>';
  const buyRowStart = html.indexOf('<div class="product-info__buy-row">');
  if (buyRowStart !== -1) {
    html = html.slice(0, buyRowStart) + buyRow + html.slice(findBlockEnd(html, buyRowStart, 'div'));
  } else {
    html = html.replace(/<div class="product-info__price-row">[\s\S]*?<\/div>/, buyRow);
  }
  // espaçamento dos blocos abaixo dos botões vem todo do CSS (.product-info .trust-row)
  html = html.replace('<div class="trust-row" style="margin-top:20px">', '<div class="trust-row">');

  html = html.replace(/<p class="product-info__desc">[^<]*<\/p>/, '<p class="product-info__desc">' + escText(product.description) + '</p>');
  html = html.replace(/(<input type="number" min="1" max=")\d+("[^>]*>)/, '$1' + product.stock + '$2');

  // "Perguntar no WhatsApp": conversa com o ateliê já com o produto na mensagem
  const askText = 'Olá! Tenho uma pergunta sobre: ' + product.name + ' — ' + canonical;
  html = html.replace(/<a class="btn btn--whatsapp" href="[^"]*"( target="_blank" rel="noopener">[\s\S]*?<span>Perguntar no WhatsApp<\/span><\/a>)/,
    (_m, rest) => '<a class="btn btn--whatsapp" href="' + escAttr('https://wa.me/' + BRAND.whatsapp + '?text=' + encodeURIComponent(askText)) + '"' + rest);

  // A gravação (nome, data ou versículo à escolha) saiu do site em 12/2026:
  // tira a nota antiga "Quer um nome, data ou versículo gravado?" das fichas.
  html = html.replace(/<div class="manual-pay-note product-info__engraving">[\s\S]*?<\/p><\/div>/, '');

  // prazo igual em todo o site: produção + entrega CTT (ver envios.html)
  html = html.replace(/<span>Envio em 3-7 dias úteis<\/span>/, '<span>Produção 3–7 dias + envio 3–5 dias úteis</span>');

  // "Partilhar no WhatsApp": link discreto por baixo dos botões
  const share = '<p class="product-info__share"><a href="' + escAttr('https://wa.me/?text=' + encodeURIComponent(product.name + ' — ' + canonical)) + '" target="_blank" rel="noopener">' + icon('whatsapp') + '<span>Partilhar no WhatsApp</span></a></p>';
  if (html.indexOf('class="product-info__share"') !== -1) {
    html = html.replace(/<p class="product-info__share">[\s\S]*?<\/p>/, share);
  } else {
    const actionsStart = html.indexOf('<div class="product-info__actions">');
    if (actionsStart !== -1) {
      const actionsEnd = findBlockEnd(html, actionsStart, 'div');
      html = html.slice(0, actionsEnd) + share + html.slice(actionsEnd);
    }
  }

  // galeria (imagem principal + 3 miniaturas) — sempre reescrita de raiz
  html = regenerateGallery(html, product);

  // separadores (padrão WAI-ARIA "tabs"): cada um com o seu painel, os
  // inativos com hidden; só o separador ativo está na ordem do Tab.
  // O painel "Avaliações" é preenchido ao vivo pelo JS; o que lá estiver
  // (avaliações estáticas de --com-avaliacoes) é preservado entre execuções.
  const tabsStart = html.indexOf('<div class="detail-tabs">');
  if (tabsStart !== -1) {
    const tabsEnd = findBlockEnd(html, tabsStart, 'div');
    const staticReviews = productReviewsStatic(product);
    const reviewsInner = staticReviews ? staticReviews.panel : preservedInner(html, '<div data-gdm-product-reviews="">', 'div');
    const tabs = [
      ['descricao', 'Descrição', '<p>' + escText(product.long) + '</p>'],
      ['envio', 'Envio &amp; Trocas', '<div class="stack" style="gap:8px"><p>Produção em 3 a 7 dias úteis + envio pelos CTT em 3 a 5 dias úteis. Portes grátis acima de €50.</p><p><a href="envios.html">Ver prazos de envio completos</a></p><p><a href="trocas.html">Ver política de trocas e devoluções</a></p></div>'],
      ['avaliacoes', 'Avaliações', '<div data-gdm-product-reviews="">' + reviewsInner + '</div>'],
    ];
    const block = '<div class="detail-tabs"><div class="detail-tabs__nav" role="tablist" aria-label="Informação do produto">' +
      tabs.map(([id, label], i) => '<button type="button" role="tab" id="tab-' + id + '" aria-selected="' + (i === 0) + '" aria-controls="panel-' + id + '" tabindex="' + (i === 0 ? '0' : '-1') + '">' + label + '</button>').join('') + '</div>' +
      tabs.map(([id, , inner], i) => '<div class="detail-tabs__panel" id="panel-' + id + '" role="tabpanel" aria-labelledby="tab-' + id + '" tabindex="0"' + (i === 0 ? '' : ' hidden') + '>' + inner + '</div>').join('') +
      '</div>';
    html = html.slice(0, tabsStart) + block + html.slice(tabsEnd);
  }

  // "também vai gostar"
  const related = relatedFor(product);
  const eyebrowIdx = html.indexOf('<p class="eyebrow">Também vai gostar</p>');
  if (eyebrowIdx !== -1) {
    html = html.replace(/<h2 style="margin-bottom:24px">Mais em [^<]*<\/h2>/, '<h2 style="margin-bottom:24px">Mais em ' + escText(product.categoryLabel) + '</h2>');
    const gridOpenIdx = html.indexOf('<div class="grid-auto">', eyebrowIdx);
    const gridEndIdx = findBlockEnd(html, gridOpenIdx, 'div');
    if (related.length === 0) {
      warn('produto ' + product.slug + ': categoria "' + product.category + '" ficou sem outros produtos — secção "também vai gostar" não foi limpa automaticamente (caso raro, revê manualmente).');
    } else {
      const patched = patchCardSequence(html, gridOpenIdx, gridEndIdx, related);
      if (patched !== null) {
        html = patched;
      } else {
        warn('produto ' + product.slug + ': lista de "também vai gostar" mudou de composição — secção regenerada com novos ids internos de SVG (sem impacto visual).');
        const cardsHtml = related.map((p) => buildCard(p, { reveal: 'fade', revealIndex: 0 })).join('');
        const newGrid = '<div class="grid-auto">' + cardsHtml + '</div>';
        html = html.slice(0, gridOpenIdx) + newGrid + html.slice(gridEndIdx);
      }
    }
  }

  return html;
}

/* Conteúdo atual de um bloco (para o preservar entre execuções). */
function preservedInner(html, openTag, tagName) {
  const start = html.indexOf(openTag);
  if (start === -1) return '';
  const end = findBlockEnd(html, start, tagName);
  return html.slice(start + openTag.length, end - ('</' + tagName + '>').length);
}

/* Avaliações estáticas de um produto (só com --com-avaliacoes); null
   quando não foram pedidas. */
function productReviewsStatic(product) {
  return staticReviews ? staticReviews.porProduto(product) : null;
}

function previousReviewsLd(html) {
  const m = html.match(/<script type="application\/ld\+json" id="ld-product" data-gdm-ld="">([\s\S]*?)<\/script>/);
  if (!m) return {};
  try {
    const old = JSON.parse(m[1]);
    const keep = {};
    if (old.aggregateRating) keep.aggregateRating = old.aggregateRating;
    if (old.review) keep.review = old.review;
    return keep;
  } catch (err) { return {}; }
}

/* -------------------------------------------------------------------------
   --com-avaliacoes: lê da API do Supabase (fetch nativo do Node 18+) as
   avaliações aprovadas e prepara, por produto, o HTML estático (linha junto
   ao título + painel do separador) e o JSON-LD. Todo o texto de visitantes
   passa por escText/escAttr; o JSON-LD escapa "<" (ldJson).
   O JavaScript da página continua a ir buscar os dados ao vivo e substitui
   estes blocos ao carregar (não duplica).
   ------------------------------------------------------------------------- */
// igual a starRow (js/components/ui.js): x,25–x,75 conta como meia estrela
function starsHtml(value, label) {
  let out = '<span class="rating__stars" role="img" aria-label="' + escAttr(label || (value.toLocaleString('pt-PT', { maximumFractionDigits: 1 }) + ' de 5 estrelas')) + '">';
  for (let i = 1; i <= 5; i++) {
    const filled = value >= i - 0.25;
    const half = !filled && value >= i - 0.75;
    let svg = icon('star').replace('<svg ', '<svg aria-hidden="true" class="' + (filled ? 'is-filled' : half ? 'is-half' : 'is-empty') + '" ');
    if (half) svg = svg.replace('</svg>', '<path class="star-half" d="M12 2.8 9.3 9.1l-6.8.6 5.2 4.5-1.6 6.7L12 17.6Z"/></svg>');
    out += svg;
  }
  return out + '</span>';
}

function fmt1(n) { return n.toLocaleString('pt-PT', { minimumFractionDigits: 1, maximumFractionDigits: 1 }); }

async function loadStaticReviews() {
  const cfgPath = rp('js', 'data', 'reviewsConfig.js');
  const ctx = { window: { GDM: {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(cfgPath, 'utf8'), ctx, { filename: 'js/data/reviewsConfig.js' });
  const cfg = ctx.window.GDM.reviewsConfig || {};
  const url = String(cfg.url || '').replace(/\/+$/, '');
  const chave = String(cfg.anonKey || '');
  if (!url || !chave) { warn('--com-avaliacoes: js/data/reviewsConfig.js por preencher — as avaliações estáticas ficam como estavam.'); return null; }
  const headers = { apikey: chave };
  if (!/^sb_publishable_/.test(chave)) headers.Authorization = 'Bearer ' + chave;
  const linhas = [];
  try {
    for (let offset = 0; ; offset += 1000) {
      const r = await fetch(url + '/rest/v1/avaliacoes?select=id,criada_em,produto_id,autor,classificacao,titulo,texto,compra_verificada,resposta_atelier&order=criada_em.desc&limit=1000&offset=' + offset, { headers });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const pagina = await r.json();
      linhas.push(...pagina);
      if (pagina.length < 1000) break;
    }
  } catch (err) {
    warn('--com-avaliacoes: não foi possível ler as avaliações (' + err.message + ') — as avaliações estáticas ficam como estavam.');
    return null;
  }
  const porId = {};
  linhas.forEach((l) => {
    if (!l || typeof l.produto_id !== 'string' || !GDM.catalog.getById(l.produto_id)) return;
    const nota = Number(l.classificacao);
    if (!Number.isInteger(nota) || nota < 1 || nota > 5 || typeof l.autor !== 'string' || typeof l.texto !== 'string') return;
    (porId[l.produto_id] = porId[l.produto_id] || []).push(l);
  });
  console.log('--com-avaliacoes: ' + linhas.length + ' avaliação(ões) aprovada(s) lida(s).');
  return {
    porProduto(product) {
      const lista = porId[product.id] || [];
      if (!lista.length) return { rating: '', panel: '', ld: {} };
      const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      let soma = 0;
      lista.forEach((l) => { dist[l.classificacao]++; soma += l.classificacao; });
      const media = soma / lista.length;
      const n = lista.length;
      const ultimas = lista.slice(0, 5);
      const data = (iso) => GDM.format.dateLabel(iso);
      const card = (l) => '<div class="review-card"><div class="review-card__head"><div class="review-card__author"><strong>' + escText(l.autor) + '</strong>' +
        (l.compra_verificada === true ? '<span class="badge badge--gold">Compra verificada</span>' : '') + '</div>' +
        '<span style="color:var(--ink-500);font-size:var(--fs-xs)">' + escText(data(l.criada_em)) + '</span></div>' +
        starsHtml(l.classificacao) +
        (l.titulo ? '<p style="font-weight:700">' + escText(l.titulo) + '</p>' : '') +
        '<p style="color:var(--ink-700)">' + escText(l.texto) + '</p>' +
        (l.resposta_atelier ? '<div class="review-card__reply"><strong>Resposta do ateliê</strong><p>' + escText(l.resposta_atelier) + '</p></div>' : '') +
        '</div>';
      const summary = '<div class="panel reviews-summary"><div class="reviews-score stack" style="gap:6px;align-items:center"><p class="reviews-score__num">' + fmt1(media) + '</p>' + starsHtml(media, 'Média de ' + media.toLocaleString('pt-PT', { maximumFractionDigits: 1 }) + ' em 5 estrelas') +
        '<p style="color:var(--ink-500);font-size:var(--fs-xs)">' + n + (n === 1 ? ' avaliação' : ' avaliações') + '</p></div><div>' +
        [5, 4, 3, 2, 1].map((st) => '<div class="dist-row"><span>' + st + ' ★</span><div class="dist-bar"><div class="dist-bar__fill" style="width:' + Math.round(dist[st] / n * 100) + '%"></div></div><span>' + dist[st] + '</span></div>').join('') +
        '</div></div>';
      return {
        rating: starsHtml(media, 'Média de ' + media.toLocaleString('pt-PT', { maximumFractionDigits: 1 }) + ' em 5 estrelas') + '<span>' + fmt1(media) + '</span><a href="#panel-avaliacoes">(' + n + (n === 1 ? ' avaliação)' : ' avaliações)') + '</a>',
        panel: summary + '<div class="stack" style="gap:16px;margin-top:20px">' + ultimas.map(card).join('') + '</div>' +
          '<a class="btn btn--outline btn--sm" style="margin-top:16px" href="avaliacoes.html?produto=' + product.slug + '">Ver todas as avaliações</a>',
        ld: {
          aggregateRating: { '@type': 'AggregateRating', ratingValue: media.toFixed(2), reviewCount: n, bestRating: 5, worstRating: 1 },
          review: ultimas.map((l) => Object.assign({
            '@type': 'Review',
            author: { '@type': 'Person', name: l.autor },
            datePublished: String(l.criada_em).slice(0, 10),
            reviewBody: l.texto,
            reviewRating: { '@type': 'Rating', ratingValue: l.classificacao, bestRating: 5, worstRating: 1 },
          }, l.titulo ? { name: l.titulo } : {})),
        },
      };
    },
  };
}

function buildNewProductPage(product, donorSlug) {
  const donorPath = buildProductPagePath(donorSlug);
  if (!fs.existsSync(donorPath)) throw new Error('molde "' + donorSlug + '" não encontrado para criar página nova.');
  const donorHtml = readText(donorPath);
  const donorProduct = GDM.catalog.getBySlug(donorSlug);
  let html = regenerateProductPage(donorProduct, donorHtml); // normaliza o molde primeiro
  html = regenerateProductPage(product, html); // depois aplica os dados do produto novo (troca tudo)
  // regenera a galeria de raiz, porque o molde não tem os SVGs corretos para este produto
  html = regenerateGallery(html, product);
  return html;
}

function regenerateGallery(html, product) {
  // com fotos: uma miniatura por foto (até 5); sem fotos: as 3 ilustrações de sempre
  const fotos = (product.photos || []).filter((f, i) => GDM.categoryArt.productPhoto(product, i));
  const variants = fotos.length ? fotos.map((f, i) => i) : ['', 'b', 'c'];
  const mainStart = html.indexOf('<div class="product-gallery__main">');
  const mainEnd = findBlockEnd(html, mainStart, 'div');
  const mainBlock = '<div class="product-gallery__main">' + artImg(product, { priority: true }) + '</div>';

  const thumbsStart = html.indexOf('<div class="product-gallery__thumbs">');
  const thumbsEnd = findBlockEnd(html, thumbsStart, 'div');
  const thumbsInner = variants.map((v, idx) =>
    '<button type="button" aria-current="' + (idx === 0 ? 'true' : 'false') + '" aria-label="Ver imagem ' + (idx + 1) + ' de ' + escAttr(product.name) + '">' + artImg(product, fotos.length ? { foto: v, eager: true } : { variant: v, eager: true }) + '</button>'
  ).join('');
  const thumbsBlock = '<div class="product-gallery__thumbs">' + thumbsInner + '</div>';

  html = html.slice(0, thumbsStart) + thumbsBlock + html.slice(thumbsEnd);
  html = html.slice(0, mainStart) + mainBlock + html.slice(mainEnd);
  return html;
}

/* -------------------------------------------------------------------------
   loja.html — grelha de produtos
   ------------------------------------------------------------------------- */
function regenerateShop(html) {
  // ordem do catálogo; no browser, os mais vistos ("Destaque") passam para a frente
  const ordered = PRODUCTS.slice();
  const gridOpenIdx = html.indexOf('<div class="grid-auto">');
  const gridEndIdx = findBlockEnd(html, gridOpenIdx, 'div');
  const firstRow = (i) => ({ priority: i < 4 });
  const patched = patchCardSequence(html, gridOpenIdx, gridEndIdx, ordered, firstRow);
  if (patched !== null) return patched;
  warn('loja.html: composição da grelha mudou (produto novo/removido/reordenado) — grelha regenerada com novos ids internos de SVG (sem impacto visual).');
  const cardsHtml = ordered.map((p, i) => buildCard(p, { reveal: 'fade', revealIndex: i % 6, media: firstRow(i) })).join('');
  return html.slice(0, gridOpenIdx) + '<div class="grid-auto">' + cardsHtml + '</div>' + html.slice(gridEndIdx);
}

/* Botões de filtro da loja ("Todas" + uma por categoria). O static-init.js
   liga cada botão à categoria pelo nome, por isso vêm de CATEGORIES: uma
   categoria escondida ou com nome novo no backoffice fica certa aqui. */
function regenerateShopFilters(html) {
  const start = html.indexOf('<div class="filter-row"');
  if (start === -1) { warn('loja.html: não encontrei os filtros de categoria.'); return html; }
  const end = findBlockEnd(html, start, 'div');
  const openTag = html.slice(start, html.indexOf('>', start) + 1);
  const pills = ['<button class="filter-pill" type="button" aria-pressed="true">Todas</button>']
    .concat(CATEGORIES.map((c) => '<button class="filter-pill" type="button" aria-pressed="false">' + escText(c.label) + '</button>'));
  return html.slice(0, start) + openTag + pills.join('') + '</div>' + html.slice(end);
}

/* "Nove categorias de peças…" — o número por extenso segue CATEGORIES. */
const NUMEROS_EXTENSO = ['Zero', 'Uma', 'Duas', 'Três', 'Quatro', 'Cinco', 'Seis', 'Sete', 'Oito', 'Nove', 'Dez', 'Onze', 'Doze'];
function regenerateCategoryCount(html) {
  const n = CATEGORIES.length;
  const palavra = n < NUMEROS_EXTENSO.length ? NUMEROS_EXTENSO[n] : String(n);
  const re = new RegExp('\\b(' + NUMEROS_EXTENSO.slice(1).join('|') + '|[0-9]+) categorias?\\b', 'gi');
  // mantém a maiúscula/minúscula que já lá estava ("Nove categorias" / "nove categorias")
  return html.replace(re, (m, velho) => {
    const texto = /^[A-ZÀ-Ý]/.test(velho) ? palavra : palavra.toLowerCase();
    return texto + (n === 1 ? ' categoria' : ' categorias');
  });
}

/* -------------------------------------------------------------------------
   index.html — "As nossas categorias" (uma por categoria visível)
   ------------------------------------------------------------------------- */
function regenerateHomeCategories(html) {
  const start = html.indexOf('<div class="category-grid">');
  if (start === -1) { warn('index.html: não encontrei a grelha de categorias.'); return html; }
  const end = findBlockEnd(html, start, 'div');
  const cards = CATEGORIES.map((c, i) => {
    let arte = 'assets/categorias/' + c.slug + '.svg';
    if (!fs.existsSync(rp(arte))) {
      warn('categoria "' + c.slug + '" sem desenho em ' + arte + ' — usei o das Bíblias.');
      arte = 'assets/categorias/biblias.svg';
    }
    const href = 'loja.html?categoria=' + c.slug;
    return '<article class="product-card" data-reveal="scale" style="--reveal-index: ' + (i % 6) + ';"><div style="position:relative">' +
      '<a class="product-card__media-link" href="' + href + '" tabindex="-1" aria-hidden="true"><div class="product-card__media">' +
      '<img class="product-art" src="' + arte + '" width="400" height="500" alt="" loading="lazy" decoding="async"></div></a></div>' +
      '<div class="product-card__body"><span class="product-card__cat">Categoria</span><h3 class="product-card__title"><a href="' + href + '">' + escText(c.label) + '</a></h3></div>' +
      '<div class="product-card__footer"><a class="btn btn--outline btn--sm btn--block" href="' + href + '">Ver produtos</a></div></article>';
  });
  return html.slice(0, start) + '<div class="category-grid">' + cards.join('') + '</div>' + html.slice(end);
}

/* -------------------------------------------------------------------------
   index.html — "Peças mais procuradas"
   ------------------------------------------------------------------------- */
/* No HTML fica o primeiro produto de cada uma das 4 primeiras categorias.
   No browser, o static-init.js troca-os pelos mais vistos assim que houver
   visitas suficientes (js/state/destaques.js). */
function regenerateFeatured(html) {
  const picks = GDM.catalog.CATEGORIES.slice(0, 4)
    .map((c) => PRODUCTS.find((p) => p.category === c.slug))
    .filter(Boolean);
  const gridOpenIdx = html.indexOf('<div class="grid-auto">');
  const gridEndIdx = findBlockEnd(html, gridOpenIdx, 'div');
  const patched = patchCardSequence(html, gridOpenIdx, gridEndIdx, picks);
  if (patched !== null) return patched;
  warn('index.html: "Peças mais procuradas" mudou de composição — secção regenerada com novos ids internos de SVG (sem impacto visual).');
  const cardsHtml = picks.map((p, i) => buildCard(p, { reveal: 'scale', revealIndex: i % 6 })).join('');
  return html.slice(0, gridOpenIdx) + '<div class="grid-auto">' + cardsHtml + '</div>' + html.slice(gridEndIdx);
}

/* -------------------------------------------------------------------------
   sitemap.xml — sempre reconstruído de raiz (determinístico)
   ------------------------------------------------------------------------- */
/* Sem as variantes loja.html?categoria=… (o canonical delas é loja.html,
   por isso eram URLs duplicados). <lastmod> = data em que o gerador
   alterou essa página pela última vez: se a página não mudou, mantém a
   data que já estava no sitemap (o resultado não muda entre execuções). */
function buildSitemap(lastmodFor) {
  const lines = [];
  const url = (file, freq, prio) => '  <url><loc>' + SITE_URL + '/' + (file === 'index.html' ? '' : file) + '</loc><lastmod>' + lastmodFor(file) + '</lastmod><changefreq>' + freq + '</changefreq><priority>' + prio + '</priority></url>';
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  lines.push(url('index.html', 'weekly', '1.0'));
  lines.push(url('loja.html', 'weekly', '0.9'));
  PRODUCTS.forEach((p) => {
    lines.push(url('produto-' + p.slug + '.html', 'monthly', '0.6'));
  });
  ['projetos.html:monthly:0.5', 'sobre.html:monthly:0.6', 'contacto.html:monthly:0.6',
    'faq.html:monthly:0.5', 'envios.html:monthly:0.5', 'trocas.html:monthly:0.5', 'avaliacoes.html:weekly:0.5',
    'privacidade.html:yearly:0.3', 'termos.html:yearly:0.3']
    .forEach((entry) => {
      const [file, freq, prio] = entry.split(':');
      lines.push(url(file, freq, prio));
    });
  lines.push('</urlset>');
  lines.push('');
  return lines.join('\n');
}

/* -------------------------------------------------------------------------
   Molde comum a TODAS as páginas (.html na raiz):
   <head>, <main> e a envolvente do <body>. Cada passo é idempotente — correr
   o gerador duas vezes seguidas não altera nada na segunda.
   ------------------------------------------------------------------------- */
const CSS_FILES = ['tokens', 'base', 'layout', 'components', 'animations', 'pages', 'overrides'];

/* ?v=<hash> calculado do conteúdo de cada CSS/JS (com quebras de linha
   normalizadas, para dar o mesmo em Windows e no GitHub): muda sozinho
   sempre que o ficheiro muda, e o GitHub Pages nunca serve uma versão antiga
   da cache. Depois de editar qualquer CSS/JS, correr o gerador. */
const versionCache = {};
function assetVersion(rel) {
  if (!versionCache[rel]) versionCache[rel] = crypto.createHash('sha256').update(readText(rp(rel))).digest('hex').slice(0, 8);
  return versionCache[rel];
}
const BRAND = GDM.content.BRAND;
const icon = GDM.icons.icon;

/* Cabeçalho, menu mobile e rodapé escritos no próprio HTML (navegação sem
   JavaScript, sem salto de layout, menu visível para crawlers). Tem de
   produzir exatamente a mesma marcação que o fallback de
   js/components/header.js e footer.js — esses ficheiros só ligam os
   eventos (hydrate) quando a marcação já existe. */
const NAV_LINKS = [
  ['index.html', 'Início'], ['loja.html', 'Loja'],
  ['projetos.html', 'Projetos'], ['sobre.html', 'Sobre Nós'], ['contacto.html', 'Contacto'],
];

/* Logótipo: AVIF/WebP em 4 larguras (gerados a partir do PNG original,
   ver ARCHITECTURE.md) + o PNG como último recurso. sizes = largura com que
   cada uso é mostrado no CSS. O mesmo <picture> é construído em
   js/components/ui.js (logoPicture) para o fallback em JavaScript. */
const LOGO_WIDTHS = [96, 192, 384, 666, 1332, 1998];
function logoPicture(sizes, imgAttrs) {
  const srcset = (ext) => LOGO_WIDTHS.map((w) => 'assets/logo-grao-de-mostarda-' + w + '.' + ext + ' ' + w + 'w').join(', ');
  return '<picture>' +
    '<source type="image/avif" srcset="' + srcset('avif') + '" sizes="' + sizes + '">' +
    '<source type="image/webp" srcset="' + srcset('webp') + '" sizes="' + sizes + '">' +
    '<img src="assets/logo-grao-de-mostarda.png"' + imgAttrs + '>' +
    '</picture>';
}

function routeLink(href, label, currentFile) {
  return '<a href="' + href + '" data-route-link=""' + (href === currentFile ? ' aria-current="page"' : '') + '>' + escText(label) + '</a>';
}

function navListHtml(cls, currentFile) {
  return '<ul class="' + cls + '">' + NAV_LINKS.map(([href, label]) => '<li>' + routeLink(href, label, currentFile) + '</li>').join('') + '</ul>';
}

/* Contas de cliente (js/data/contaConfig.js). Com ativa: false o site fica
   exatamente como sem contas: sem ícone no cabeçalho, sem os scripts das
   contas nas páginas e sem a secção das contas na Política de Privacidade
   (só a conta.html existe, fora do menu, do sitemap e com noindex). */
const CONTA_ATIVA = !!(GDM.contaConfig && GDM.contaConfig.ativa === true);

function headerHtml(currentFile) {
  const wa = 'https://wa.me/' + BRAND.whatsapp;
  const header =
    '<header class="site-header" id="site-header"><div class="container header-bar">' +
      '<a href="index.html" class="header-brand" aria-label="Atelier Grão de Mostarda — Início"><span class="header-brand__logo">' + logoPicture('(max-width: 420px) 64px, 92px', ' alt="" width="666" height="375" loading="eager"') + '</span><span class="header-brand__wordmark"><strong>Grão de Mostarda</strong><span>Atelier</span></span></a>' +
      navListHtml('main-nav', currentFile) +
      '<div class="header-actions">' +
        '<button class="icon-btn" type="button" aria-label="Pesquisar" data-header-action="search">' + icon('search') + '</button>' +
        '<a class="icon-btn" href="favoritos.html" aria-label="Ver favoritos" data-header-action="favorites">' + icon('heart') + '<span class="icon-btn__badge" style="display: none;">0</span></a>' +
        '<button class="icon-btn" type="button" aria-label="Abrir carrinho" data-header-action="cart">' + icon('cart') + '<span class="icon-btn__badge" style="display: none;">0</span></button>' +
        (CONTA_ATIVA ? '<a class="icon-btn icon-btn--account" href="conta.html" aria-label="Entrar ou criar conta" data-header-action="account">' + icon('user') + '</a>' : '') +
        '<a class="icon-btn nav-toggle" href="#mobile-nav" role="button" aria-label="Abrir menu" aria-expanded="false" aria-controls="mobile-nav" data-header-action="menu">' + icon('menu') + '</a>' +
      '</div>' +
    '</div></header>';
  const mobileNav =
    '<div class="mobile-nav" data-open="false" id="mobile-nav"><div class="mobile-nav__scrim"></div><div class="mobile-nav__panel">' +
      '<div class="mobile-nav__head"><span class="mobile-nav__logo">' + logoPicture('46px', ' alt="Grão de Mostarda" width="666" height="375" loading="lazy"') + '</span>' +
        '<a class="icon-btn" href="#" role="button" aria-label="Fechar menu" style="color:var(--cream-100)" data-mobile-nav-close="">' + icon('close') + '</a></div>' +
      navListHtml('mobile-nav__list', currentFile) +
      '<a class="btn btn--whatsapp btn--block" href="' + escAttr(wa) + '" target="_blank" rel="noopener">' + icon('whatsapp') + '<span>Falar no WhatsApp</span></a>' +
    '</div></div>';
  return header + mobileNav;
}

/* Newsletter só aparece com GDM.content.NEWSLETTER.ativa === true (ainda não
   há serviço de envio — ver ARCHITECTURE.md). */
const NEWSLETTER_ATIVA = !!(GDM.content.NEWSLETTER && GDM.content.NEWSLETTER.ativa);

function footerHtml(currentFile) {
  const wa = escAttr('https://wa.me/' + BRAND.whatsapp);
  const mail = escAttr('mailto:' + BRAND.email);
  const insta = escAttr(BRAND.instagramUrl);
  const col = (title, links) => '<div class="footer-col"><h4>' + escText(title) + '</h4><ul>' +
    links.map(([href, label]) => '<li>' + routeLink(href, label, currentFile) + '</li>').join('') + '</ul></div>';
  return '<footer class="site-footer">' +
    '<div class="footer-visual"><div class="container footer-visual__inner"></div></div>' +
    '<div class="container footer-main"><div class="footer-cols">' +
      '<div class="footer-brand"><div class="footer-logo">' + logoPicture('380px', ' alt="Grão de Mostarda — Editora Gráfica Cristã" width="220" height="124" loading="lazy"') + '</div>' +
        '<div class="social-row">' +
          '<a class="social-row__link social-row__link--whatsapp" href="' + wa + '" target="_blank" rel="noopener" aria-label="WhatsApp">' + icon('whatsapp') + '</a>' +
          '<a class="social-row__link social-row__link--instagram" href="' + insta + '" target="_blank" rel="noopener" aria-label="Instagram">' + icon('instagram') + '</a>' +
          '<a class="social-row__link social-row__link--mail" href="' + mail + '" aria-label="E-mail">' + icon('mail') + '</a>' +
        '</div></div>' +
      col('Navegação', [['loja.html', 'Loja'], ['projetos.html', 'Projetos'], ['sobre.html', 'Sobre Nós'], ['contacto.html', 'Contacto']]) +
      col('Ajuda', [['envios.html', 'Envios & Prazos'], ['trocas.html', 'Trocas & Devoluções'], ['faq.html', 'Perguntas Frequentes'], ['avaliacoes.html', 'Avaliações']]) +
      '<div class="footer-col footer-col--contact footer-col--newsletter-bottom"><h4>Contacto</h4><ul>' +
        '<li><a href="' + mail + '">' + escText(BRAND.email) + '</a></li>' +
        '<li><a href="' + wa + '" target="_blank" rel="noopener">WhatsApp</a></li>' +
        '<li><a href="' + insta + '" target="_blank" rel="noopener">Instagram</a></li></ul>' +
        (!NEWSLETTER_ATIVA ? '' : '<div class="footer-newsletter-mini"><h4 class="footer-newsletter__title">Fica a par</h4><p class="footer-newsletter__copy">Novos produtos, histórias do ateliê e promoções ocasionais — sem spam.</p>' +
          '<div class="newsletter-pill-wrap"><form class="newsletter-form newsletter-form--pill" novalidate="true"><div class="field"><label for="footer-email" class="sr-only">E-mail</label><input type="email" name="email" id="footer-email" placeholder="o.seu@email.com" aria-label="O seu e-mail" required="true" autocomplete="email"></div><button class="btn-pill-submit" type="submit" aria-label="Subscrever">' + icon('chevronRight') + '</button></form><p class="newsletter-status" role="status"></p><p class="newsletter-privacy">Ao subscrever aceita a <a href="privacidade.html" data-route-link="">Política de Privacidade</a>.</p></div>' +
        '</div>') + '</div>' +
    '</div><button class="footer-visual__top footer-top-btn" type="button" aria-label="Voltar ao topo">↑</button></div>' +
    '<div class="container footer-bottom"><div class="footer-bottom__left"><p data-footer-year="">© ' + new Date().getFullYear() + ' Atelier Grão de Mostarda.</p></div>' +
      '<div class="footer-bottom__right"><p class="footer-legal-links">' + routeLink('privacidade.html', 'Política de Privacidade', currentFile) + ' · ' + routeLink('termos.html', 'Termos e Condições', currentFile) + ' · <a href="' + escAttr(GDM.content.LIVRO_RECLAMACOES) + '" target="_blank" rel="noopener">Livro de Reclamações</a></p>' + (NEWSLETTER_ATIVA ? '<button class="footer-unsub-btn" type="button">Cancelar subscrição da newsletter</button>' : '') + '</div></div>' +
    '</footer>';
}

/* index.html — logótipo grande do hero (fora do molde comum). */
function regenerateHeroLogo(html) {
  const open = '<div class="hero__logo"><span class="hero__logo-shadow"></span>';
  const start = html.indexOf(open);
  if (start === -1) return html;
  const end = findBlockEnd(html, start, 'div');
  const img = logoPicture('(max-width: 650px) calc(100vw - 32px), (max-width: 1200px) 80vw, 960px', ' alt="Grão de Mostarda — Editora Gráfica Cristã" width="480" height="270" loading="eager" fetchpriority="high" class="hero-float hero-float--slow"');
  return html.slice(0, start) + open + img + '</div>' + html.slice(end);
}

/* 404.html — o GitHub Pages serve-a sozinho para qualquer endereço que não
   exista. Criada uma vez a partir de envios.html (cabeçalho, rodapé e
   scripts vêm do molde comum); depois disso só o molde é reaplicado.
   Nota: os caminhos são relativos, por isso só fica com estilos em
   endereços inexistentes ao nível da raiz (ex.: /pagina-antiga.html). */
function buildNotFoundPage() {
  let html = readText(rp('envios.html'));
  const title = 'Página não encontrada · Atelier Grão de Mostarda';
  const desc = 'Esta página não existe ou mudou de endereço.';
  html = html.replace(/<title>[^<]*<\/title>/, '<title>' + title + '</title>')
    .replace(/<link rel="canonical" href="[^"]*">\n/, '')
    .replace(/<meta property="og:url" content="[^"]*">\n/, '')
    .replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + desc + '">')
    .replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + title + '">')
    .replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + desc + '">')
    .replace(/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + title + '">')
    .replace(/<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + desc + '">')
    .replace(/<body data-gdm-page="[^"]*">/, '<body data-gdm-page="/404">');
  const main = '<main id="app" tabindex="-1">' +
    '<div class="page-hero"><div class="container stack" style="gap:10px;align-items:center"><p class="eyebrow">Erro 404</p><h1>Página não encontrada</h1>' +
    '<p style="max-width:60ch;margin-inline:auto;color:var(--ink-700)">O endereço pode ter mudado ou já não existir. Experimente pesquisar ou seguir para a loja.</p></div></div>' +
    '<section class="section section--tight"><div class="container stack" style="gap:20px;align-items:center">' +
      '<div style="width:100%;max-width:420px"><form class="search-box" role="search" action="loja.html" method="get"><span aria-hidden="true">' + icon('search') + '</span>' +
        '<input type="search" name="pesquisa" placeholder="Pesquisar por nome, categoria…" aria-label="Pesquisar produtos"></form></div>' +
      '<div class="cluster" style="gap:12px;justify-content:center"><a class="btn btn--primary" href="loja.html">Ir para a Loja</a><a class="btn btn--outline" href="index.html">Voltar ao início</a></div>' +
    '</div></section></main>';
  const mStart = html.indexOf('<main id="app"');
  const mEnd = html.indexOf('</main>', mStart) + '</main>'.length;
  return html.slice(0, mStart) + main + html.slice(mEnd);
}

/* conta.html — entrar / criar conta / "A minha conta" (js/pages/account.js).
   Criada uma vez a partir de favoritos.html (cabeçalho, rodapé e scripts
   vêm do molde comum); o <main> é sempre reescrito por contaMain(). Fica
   fora do sitemap e com noindex (NOINDEX). */
function buildContaPage() {
  let html = readText(rp('favoritos.html'));
  const title = 'A minha conta · Atelier Grão de Mostarda';
  const desc = 'Entre ou crie uma conta para guardar o carrinho, os favoritos e a morada em todos os seus dispositivos.';
  html = html.replace(/<title>[^<]*<\/title>/, '<title>' + title + '</title>')
    .replace(/<meta name="description" content="[^"]*">/, '<meta name="description" content="' + desc + '">')
    .replace(/<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + title + '">')
    .replace(/<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + desc + '">')
    .replace(/<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + title + '">')
    .replace(/<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + desc + '">')
    .replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + SITE_URL + '/conta.html">')
    .replace(/<body data-gdm-page="[^"]*">/, '<body data-gdm-page="/conta">')
    .replace(/<script src="js\/pages\/favorites\.js[^"]*" defer><\/script>/, '<script src="js/pages/account.js" defer></script>');
  return replaceMain(html, contaMain());
}

/* O mesmo título que js/pages/account.js mostra sem sessão + um esqueleto
   com a altura dos cartões (a página não salta quando o JS a desenha). */
function contaMain() {
  return '<main id="app" tabindex="-1">' +
    '<div class="page-hero"><div class="container stack" style="gap:10px;align-items:center"><p class="eyebrow">A sua conta</p><h1>Entrar ou criar conta</h1>' +
    '<p style="max-width:60ch;margin-inline:auto;color:var(--ink-700)">A conta é opcional — pode sempre comprar sem ela.</p></div></div>' +
    '<section class="section section--tight"><div class="container" data-conta-host="">' +
      '<div class="account-grid" aria-hidden="true"><div class="skeleton account-skeleton"></div><div class="skeleton account-skeleton account-skeleton--tall"></div></div>' +
      '<noscript><p style="text-align:center">A conta precisa de JavaScript. Pode sempre comprar sem conta.</p></noscript>' +
    '</div></section></main>';
}

/* Reescreve um bloco <script type="application/ld+json" id="ld-<id>"> (dados
   estruturados), sempre a partir de SITE_URL e dos dados do site. */
/* -------------------------------------------------------------------------
   Páginas legais (termos.html, privacidade.html): o <main> é escrito a partir
   de GDM.content.TERMS / PRIVACY_POLICY. extra = secções acrescentadas pelo
   gerador, com HTML próprio (links, comentários TODO), no fim da lista.
   ------------------------------------------------------------------------- */
function legalMain(hero, data, extra) {
  extra = extra || [];
  const sections = extra.filter((s) => s.first)
    .concat(data.sections.map((s) => ({ id: s.id, title: escText(s.title), html: (s.paragraphs || [s.text]).map((txt) => '<p style="color:var(--ink-700)">' + escText(txt) + '</p>').join('') })))
    .concat(extra.filter((s) => !s.first));
  return '<main id="app" tabindex="-1">' +
    '<div class="page-hero"><div class="container stack" style="gap:10px;align-items:center"><p class="eyebrow">' + hero.eyebrow + '</p><h1>' + hero.title + '</h1><p style="max-width:60ch;margin-inline:auto;color:var(--ink-700)">' + hero.lede + '</p></div></div>' +
    '<section class="section"><div class="container" style="padding-bottom:0"><p style="color:var(--ink-500);font-size:var(--fs-sm)">Última atualização: ' + GDM.format.dateLabel(data.updated) + '</p></div>' +
    '<div class="container content-layout"><nav class="content-toc" aria-label="Índice da página">' +
      sections.map((s, i) => '<a href="#' + (s.id || 'sec-' + i) + '">' + s.title + '</a>').join('') + '</nav>' +
    '<div class="stack" style="gap:40px">' +
      sections.map((s, i) => '<div id="' + (s.id || 'sec-' + i) + '" data-reveal="fade" class="" style="--reveal-index: ' + (i % 6) + ';"><h2 style="margin-bottom:16px">' + s.title + '</h2>' + s.html + '</div>').join('') +
    '</div></div></section></main>';
}

function replaceMain(html, main) {
  const start = html.indexOf('<main id="app"');
  const end = html.indexOf('</main>', start) + '</main>'.length;
  return html.slice(0, start) + main + html.slice(end);
}

/* -------------------------------------------------------------------------
   contacto.html — o <main> já vem com a página final (antes vinha vazio e o
   JS desenhava tudo depois de pintado: o rodapé saltava, CLS ~0,9). Tem de
   ser exatamente a mesma marcação que js/pages/contact.js (buildPage), que
   agora só a hidrata.
   ------------------------------------------------------------------------- */
function contactField(id, label, opts) {
  opts = opts || {};
  const control = opts.textarea
    ? '<textarea id="' + id + '" name="' + id + '" aria-describedby="' + id + '-error" placeholder="" required="true" maxlength="' + (opts.maxLength || 600) + '"></textarea>'
    : '<input id="' + id + '" name="' + id + '" type="' + (opts.type || 'text') + '" aria-describedby="' + id + '-error" placeholder="" required="true" maxlength="200" autocomplete="' + (opts.autocomplete || 'on') + '">';
  return '<div class="field"><label for="' + id + '">' + escText(label) + ' *</label>' + control + '<p class="field__error" id="' + id + '-error" aria-live="polite"></p></div>';
}

function contactMain() {
  const method = (idx, label, value) => '<div class="contact-v5__method"><span class="contact-v5__method-index">' + idx + '</span><div class="stack" style="gap:2px"><strong>' + label + '</strong>' + value + '</div></div>';
  const wa = escAttr('https://wa.me/' + BRAND.whatsapp);
  return '<main id="app" tabindex="-1"><section class="section section--tight"><div class="container contact-v5">' +
    '<div class="contact-v5__hero"><div class="stack" style="gap:14px"><p class="eyebrow contact-v5__kicker">Fale connosco</p><h1>Vamos conversar.</h1><p>Diga-nos o que precisa, conte-nos a ideia ou envie uma dúvida sobre a sua encomenda. Tratamos cada pedido com atenção de atelier.</p></div>' +
      // WhatsApp é o canal principal do ateliê: botão logo no topo; o formulário fica como alternativa por e-mail
      '<div class="contact-v5__hero-cta"><a class="btn btn--whatsapp" href="' + wa + '" target="_blank" rel="noopener">' + icon('whatsapp') + '<span>Falar no WhatsApp</span></a>' +
        '<p>A forma mais rápida de falar connosco — normalmente respondemos em menos de 24 horas úteis.</p></div>' +
      '</div>' +
    '<div class="contact-v5__layout">' +
      '<div class="contact-v5__form"><div class="contact-v5__form-head"><div class="stack" style="gap:7px"><p class="eyebrow">Ou por e-mail</p><h2>Escreva-nos</h2></div><span class="contact-v5__form-note">Campos obrigatórios *</span></div>' +
        '<form class="stack" novalidate="true"><div class="contact-v5__field-grid">' +
          contactField('ct-name', 'Nome', { autocomplete: 'name' }) +
          contactField('ct-email', 'E-mail', { type: 'email', autocomplete: 'email' }) +
          '<div class="contact-v5__field--full">' + contactField('ct-subject', 'Assunto') + '</div>' +
          '<div class="contact-v5__field--full">' + contactField('ct-message', 'Mensagem', { textarea: true, maxLength: 600 }) + '</div>' +
        '</div><div class="contact-v5__submit"><button class="btn btn--outline" type="submit">Enviar mensagem</button><p class="contact-v5__microcopy">A mensagem abre o seu programa de e-mail já preenchido.</p></div>' +
        '<p role="status" class="newsletter-status"></p></form></div>' +
      '<aside class="contact-v5__info"><div class="contact-v5__brand"><span class="contact-v5__brand-logo">' + logoPicture('190px', ' alt="Grão de Mostarda" width="666" height="375" loading="lazy"') + '</span><small>Atendimento personalizado · normalmente em menos de 24 horas úteis</small></div>' +
        '<blockquote class="contact-v5__verse">' + escText('"' + BRAND.verse.slice(0, 108) + '…"') + '<cite>' + escText(BRAND.verseRef) + '</cite></blockquote>' +
        '<div class="contact-v5__methods">' +
          method('01', 'WhatsApp', '<a href="' + wa + '" target="_blank" rel="noopener">' + escText(BRAND.whatsappDisplay) + '</a>') +
          method('02', 'E-mail', '<a href="' + escAttr('mailto:' + BRAND.email) + '">' + escText(BRAND.email) + '</a>') +
          method('03', 'Instagram', '<a href="' + escAttr(BRAND.instagramUrl) + '" target="_blank" rel="noopener">' + escText(BRAND.instagram) + '</a>') +
          method('04', 'Horário', '<span>Segunda a sexta · 9h–18h</span>') +
        '</div><a class="btn btn--whatsapp btn--block contact-v5__wa" href="' + wa + '" target="_blank" rel="noopener">Falar agora no WhatsApp</a></aside>' +
    '</div>' +
    '</div></section></main>';
}

function regenerateTrocas(html) {
  return replaceMain(html, legalMain(
    { eyebrow: 'Apoio ao cliente', title: 'Trocas &amp; Devoluções', lede: 'Como desistir de uma compra, devolver uma peça ou pedir apoio.' },
    GDM.content.TROCAS, TROCAS_EXTRA));
}

function regenerateTerms(html) {
  return replaceMain(html, legalMain(
    { eyebrow: 'Condições de compra', title: 'Termos e Condições', lede: 'As regras claras de como funciona uma encomenda no nosso ateliê.' },
    GDM.content.TERMS, TERMS_EXTRA));
}

/* Secções das contas (GDM.content.PRIVACY_CONTAS): só com as contas ligadas.
   A âncora #apagar-conta é o link "eliminação de dados" pedido pela Meta. */
function privacyContasExtra() {
  if (!CONTA_ATIVA || !GDM.content.PRIVACY_CONTAS) return [];
  return GDM.content.PRIVACY_CONTAS.sections.map((s) => ({
    id: s.id, title: escText(s.title),
    html: s.paragraphs.map((t) => '<p style="color:var(--ink-700)">' + escText(t) + '</p>').join(''),
  }));
}

function regeneratePrivacy(html) {
  return replaceMain(html, legalMain(
    { eyebrow: 'Os seus dados', title: 'Política de Privacidade', lede: 'Como recolhemos, usamos e protegemos os seus dados pessoais.' },
    GDM.content.PRIVACY_POLICY, privacyContasExtra()));
}

/* JSON dentro de <script>: "<" escapado como <, para nenhum texto
   (ex.: avaliações de visitantes) conseguir fechar o </script>. */
function ldJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c');
}

function setJsonLd(html, id, obj) {
  return html.replace(new RegExp('(<script type="application/ld\\+json" id="ld-' + id + '" data-gdm-ld="">)([\\s\\S]*?)(</script>)'), (_m, open, _mid, close) => open + ldJson(obj) + close);
}

function regenerateHomeJsonLd(html) {
  // WebSite: um bloco próprio, a seguir ao da Organization
  if (html.indexOf('id="ld-website"') === -1) {
    html = html.replace(/(<script type="application\/ld\+json" id="ld-organization" data-gdm-ld="">[\s\S]*?<\/script>)/, '$1<script type="application/ld+json" id="ld-website" data-gdm-ld=""></script>');
  }
  html = setJsonLd(html, 'website', {
    '@context': 'https://schema.org', '@type': 'WebSite',
    name: BRAND.name, url: SITE_URL + '/', inLanguage: 'pt-PT',
  });
  return setJsonLd(html, 'organization', {
    '@context': 'https://schema.org', '@type': 'Organization',
    name: BRAND.name, url: SITE_URL + '/', logo: SITE_URL + '/assets/logo-grao-de-mostarda.png',
    sameAs: [BRAND.instagramUrl],
    contactPoint: { '@type': 'ContactPoint', contactType: 'customer service', telephone: '+' + BRAND.whatsapp, email: BRAND.email, areaServed: 'PT' },
  });
}

function regenerateShopJsonLd(html) {
  return setJsonLd(html, 'breadcrumb', {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Início', item: SITE_URL + '/' },
      { '@type': 'ListItem', position: 2, name: 'Loja', item: SITE_URL + '/loja.html' },
    ],
  });
}

/* Substitui o conteúdo de <div id="..."> (que pode ter divs aninhadas). */
function replaceHostContent(html, hostId, inner) {
  const open = '<div id="' + hostId + '">';
  const start = html.indexOf(open);
  if (start === -1) return html;
  const end = findBlockEnd(html, start, 'div');
  return html.slice(0, start) + open + inner + '</div>' + html.slice(end);
}

/* Bloco de recursos do <head> (ícone, preload das fontes, CSS, scripts):
   reescrito sempre de raiz entre o <link rel="icon"> e o último
   <link rel="stylesheet">. Os scripts vão para o <head> com defer — a ordem
   mantém-se e só correm depois de o HTML estar todo lido, sem bloquear a
   renderização. Cada página mantém a sua própria lista de scripts. */
function headAssets(scripts) {
  return [
    '<link rel="icon" type="image/png" sizes="48x48" href="assets/favicon-48.png?v=2">',
    '<link rel="icon" type="image/png" sizes="32x32" href="assets/favicon-32.png?v=2">',
    '<link rel="icon" type="image/png" sizes="16x16" href="assets/favicon-16.png?v=2">',
    // atalho no ecrã inicial (iOS usa o apple-touch-icon; Android o manifest)
    '<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">',
    '<link rel="manifest" href="site.webmanifest">',
    // só a fonte do corpo e a dos títulos (subconjunto latin) — as -ext só
    // descarregam se a página tiver caracteres fora do latin básico
    '<link rel="preload" href="assets/fonts/dm-sans-latin.woff2" as="font" type="font/woff2" crossorigin>',
    '<link rel="preload" href="assets/fonts/manrope-latin.woff2" as="font" type="font/woff2" crossorigin>',
  ].concat(CSS_FILES.map((name) => '<link rel="stylesheet" href="css/' + name + '.css?v=' + assetVersion('css/' + name + '.css') + '">'))
    .concat(scripts.map((src) => '<script src="' + src + '?v=' + assetVersion(src) + '" defer></script>'))
    .join('\n');
}

/* Content-Security-Policy por <meta> (o GitHub Pages não deixa definir
   cabeçalhos HTTP). 'unsafe-inline' só nos estilos, por causa dos
   style="…" do HTML e dos que el() cria; nenhum <script> inline é executado
   (os blocos JSON-LD não são código). connect-src inclui o projeto Supabase
   das avaliações quando js/data/reviewsConfig.js tiver o url preenchido. */
function cspContent() {
  let supabase = '';
  let fotos = ''; // fotos dos produtos (bucket público "produtos-fotos", só esta pasta)
  const cfgPath = rp('js', 'data', 'reviewsConfig.js');
  if (fs.existsSync(cfgPath)) {
    const ctx = { window: { GDM: {} } };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(cfgPath, 'utf8'), ctx, { filename: 'js/data/reviewsConfig.js' });
    const url = (ctx.window.GDM.reviewsConfig && ctx.window.GDM.reviewsConfig.url) || '';
    const m = String(url).match(/^https:\/\/[a-z0-9-]+\.supabase\.co/);
    if (m) { supabase = ' ' + m[0]; fotos = ' ' + m[0] + '/storage/v1/object/public/produtos-fotos/'; }
    else if (url) warn('reviewsConfig.url não parece um URL do Supabase (https://<projeto>.supabase.co) — ficou fora da CSP.');
  }
  /* http://127.0.0.1:54321 = modo de teste das avaliações (tools/mock-supabase.js).
     127.0.0.1 é sempre o próprio PC de quem visita: não abre ligação a
     nenhum servidor de fora, e js/state/reviews.js só o usa com a página
     aberta em 127.0.0.1/localhost e sem Supabase configurado. */
  return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" + fotos + "; font-src 'self'; connect-src 'self'" + supabase + " http://127.0.0.1:54321; object-src 'none'; base-uri 'self'; form-action 'self'";
}
let cspCache = null;

/* Páginas que nunca devem ser indexadas. Não vão para o robots.txt: um
   Disallow anuncia o caminho e impede o Google de ler este noindex. */
const NOINDEX = ['404.html', 'conta.html'];

/* Dados legais da vendedora (GDM.content.LEGAL): obrigatórios por lei.
   Só aparece o que estiver preenchido; o que faltar fica avisado na consola. */
const LEGAL = GDM.content.LEGAL;
const LEGAL_COMPLETO = !!(LEGAL.nome && LEGAL.nif && LEGAL.morada);

function quemVendeHtml() {
  let texto = 'As vendas deste site são feitas pelo ' + escText(BRAND.name);
  if (LEGAL.nome) texto += ', de ' + escText(LEGAL.nome);
  if (LEGAL.nif) texto += ', NIF ' + escText(LEGAL.nif);
  texto += '.';
  if (LEGAL.morada) texto += ' Morada (também para devoluções): ' + escText(LEGAL.morada) + '.';
  return '<p style="color:var(--ink-700)">' + texto +
    ' Contacto: <a href="mailto:' + escAttr(BRAND.email) + '">' + escText(BRAND.email) + '</a> ou WhatsApp ' + escText(BRAND.whatsappDisplay) + '.</p>';
}

// Livro de Reclamações Eletrónico + entidade RAL (Lei 144/2015, art. 18.º)
const SECCAO_RECLAMACOES = {
  id: 'reclamacoes',
  title: 'Reclamações e resolução de litígios',
  html: '<p style="color:var(--ink-700)">Se não ficar satisfeito com a nossa resposta, pode apresentar reclamação no <a href="' + escAttr(GDM.content.LIVRO_RECLAMACOES) + '" target="_blank" rel="noopener">Livro de Reclamações Eletrónico</a>.</p>' +
    '<p style="color:var(--ink-700)">Em caso de litígio de consumo, pode recorrer a uma entidade de resolução alternativa de litígios de consumo: <a href="' + escAttr(GDM.content.RAL.site) + '" target="_blank" rel="noopener">' + escText(GDM.content.RAL.nome) + '</a>. Mais informações no Portal do Consumidor, <a href="https://www.consumidor.gov.pt" target="_blank" rel="noopener">www.consumidor.gov.pt</a>.</p>',
};

/* Secções acrescentadas pelo gerador a termos.html (os textos de
   GDM.content.TERMS ficam como estão; first: true = antes deles). */
const TERMS_EXTRA = [
  { first: true, title: 'Quem vende', html: quemVendeHtml() },
  SECCAO_RECLAMACOES,
];

/* Modelo de formulário de livre resolução (Anexo do DL 24/2014). */
function formularioLivreResolucaoHtml() {
  let para = LEGAL.nome ? escText(LEGAL.nome) + ' (' + escText(BRAND.name) + ')' : escText(BRAND.name);
  if (LEGAL.morada) para += ', ' + escText(LEGAL.morada);
  para += ', ' + escText(BRAND.email);
  const linhas = [
    'Para: ' + para,
    'Pela presente comunico/comunicamos (*) que resolvo/resolvemos (*) do meu/nosso (*) contrato de compra e venda relativo ao seguinte bem/para a prestação do seguinte serviço (*):',
    'Solicitado em (*)/recebido em (*):',
    'Nome do(s) consumidor(es):',
    'Endereço do(s) consumidor(es):',
    'Assinatura do(s) consumidor(es) (só no caso de o presente formulário ser notificado em papel):',
    'Data:',
  ];
  return '<p style="color:var(--ink-700)">Só precisa de preencher e enviar este formulário se quiser desistir da compra. Pode copiar o texto para um e-mail.</p>' +
    '<div style="border:1px solid var(--border-soft);border-radius:var(--radius-md);padding:20px;background:var(--cream-050)">' +
      '<p style="color:var(--ink-700)"><strong>Modelo de formulário de livre resolução</strong></p>' +
      '<ul class="stack" style="gap:8px;color:var(--ink-700);padding-left:18px;list-style:disc">' + linhas.map((l) => '<li>' + l + '</li>').join('') + '</ul>' +
      '<p style="color:var(--ink-500);font-size:var(--fs-sm);margin-top:10px">(*) Riscar o que não interessa.</p>' +
    '</div>';
}

const TROCAS_EXTRA = [
  { id: 'formulario', title: 'Formulário de livre resolução', html: formularioLivreResolucaoHtml() },
  { id: 'quem-vende', title: 'Quem vende', html: quemVendeHtml() },
  SECCAO_RECLAMACOES,
];

function regenerateChrome(html, file) {
  // URLs absolutos da página, sempre a partir de SITE_URL
  const pageUrl = SITE_URL + '/' + (file === 'index.html' ? '' : file);
  html = html.replace(/<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + pageUrl + '">')
    .replace(/<meta property="og:url" content="[^"]*">/, '<meta property="og:url" content="' + pageUrl + '">')
    .replace(/<meta property="og:image" content="[^"]*">/, '<meta property="og:image" content="' + SITE_URL + '/assets/og-image.png">')
    .replace(/<meta name="twitter:image" content="[^"]*">/, '<meta name="twitter:image" content="' + SITE_URL + '/assets/og-image.png">');
  // CSP e política de referrer logo a seguir ao viewport (a CSP só se aplica ao que vem depois dela)
  if (cspCache === null) cspCache = cspContent();
  html = html.replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">\n/, '').replace(/<meta name="referrer" content="[^"]*">\n/, '').replace(/<meta name="robots" content="[^"]*">\n/, '');
  html = html.replace(/(<meta name="viewport" content="[^"]*">\n)/, '$1<meta http-equiv="Content-Security-Policy" content="' + cspCache + '">\n<meta name="referrer" content="strict-origin-when-cross-origin">\n' +
    (NOINDEX.includes(file) ? '<meta name="robots" content="noindex, nofollow">\n' : ''));

  // recolhe os <script src="js/…"> (no fim do <body> ou já no <head>) pela ordem atual
  const scripts = [];
  html = html.replace(/<script src="(js\/[^"?]+)(?:\?[^"]*)?"(?: defer)?><\/script>\n?/g, function (_m, src) {
    scripts.push(src);
    return '';
  });
  // as fichas de produto usam as vistas/formulário de avaliações no separador
  if (/data-gdm-page="produto"/.test(html) && !scripts.includes('js/pages/reviews.js') && scripts.includes('js/static-init.js')) {
    scripts.splice(scripts.indexOf('js/static-init.js'), 0, 'js/pages/reviews.js');
  }
  // a configuração das avaliações tem de carregar antes de js/state/reviews.js
  if (scripts.includes('js/state/reviews.js') && !scripts.includes('js/data/reviewsConfig.js')) {
    scripts.splice(scripts.indexOf('js/state/reviews.js'), 0, 'js/data/reviewsConfig.js');
  }
  // destaques (mais vistos): logo a seguir a js/state/reviews.js, que lhe dá a ligação ao Supabase
  if (scripts.includes('js/state/reviews.js') && !scripts.includes('js/state/destaques.js')) {
    scripts.splice(scripts.indexOf('js/state/reviews.js') + 1, 0, 'js/state/destaques.js');
  }
  // scripts das contas: em todas as páginas com contas ligadas; sempre na conta.html
  ['js/data/contaConfig.js', 'js/state/conta.js'].forEach(function (src) {
    if (scripts.includes(src)) scripts.splice(scripts.indexOf(src), 1);
  });
  if ((CONTA_ATIVA || file === 'conta.html') && scripts.includes('js/state/favorites.js')) {
    const depois = scripts.includes('js/state/reviews.js') ? 'js/state/reviews.js' : 'js/state/favorites.js';
    scripts.splice(scripts.indexOf(depois) + 1, 0, 'js/data/contaConfig.js', 'js/state/conta.js');
  }
  const currentFile = /^produto-/.test(file) ? '' : file;
  html = replaceHostContent(html, 'header-host', headerHtml(currentFile));
  html = replaceHostContent(html, 'footer-host', footerHtml(currentFile));

  const assetsStart = html.indexOf('<link rel="icon"');
  const lastCss = html.lastIndexOf('<link rel="stylesheet"');
  if (assetsStart !== -1 && lastCss !== -1) {
    const assetsEnd = html.indexOf('>', lastCss) + 1;
    html = html.slice(0, assetsStart) + headAssets(scripts) + html.slice(assetsEnd);
  }
  html = html.replace(/\n+<\/head>/, '\n</head>').replace(/\n+<\/body>/, '\n</body>');
  // <main> sem aria-live: anunciava a página inteira a cada alteração. As
  // regiões vivas certas são o toast e os role="status" de cada formulário.
  html = html.replace(/<main id="app" tabindex="-1" aria-live="polite">/, '<main id="app" tabindex="-1">');
  return html;
}

/* ------------------------------------------------------------------------- */

function main() {
  let createdCount = 0, changedCount = 0, unchangedCount = 0;

  // a lei obriga a mostrar nome, NIF e morada de quem vende (js/data/content.js → LEGAL)
  if (!LEGAL_COMPLETO) warn('dados legais da vendedora incompletos (nome, NIF ou morada) — preencher LEGAL em js/data/content.js.');
  if (LEGAL.iva !== true && LEGAL.iva !== false) warn('LEGAL.iva por confirmar em js/data/content.js — os Termos não dizem nada sobre IVA.');

  const changedFiles = new Set();
  function writeIfChanged(filePath, before, after) {
    if (before !== after) {
      fs.writeFileSync(filePath, after, 'utf8');
      changedFiles.add(path.basename(filePath));
      if (before !== null) changedCount++;
    } else {
      unchangedCount++;
    }
  }

  const existingSlugs = fs.readdirSync(ROOT)
    .filter((f) => /^produto-.*\.html$/.test(f))
    .map((f) => f.slice('produto-'.length, -'.html'.length));
  const catalogSlugs = PRODUCTS.map((p) => p.slug);

  PRODUCTS.forEach((product) => {
    const filePath = buildProductPagePath(product.slug);
    let before = null;
    let after;
    if (fs.existsSync(filePath)) {
      before = readText(filePath);
      after = regenerateProductPage(product, before);
    } else {
      const donorSlug = existingSlugs.find((s) => GDM.catalog.getBySlug(s) && GDM.catalog.getBySlug(s).category === product.category) || existingSlugs[0];
      warn('produto novo sem página: "' + product.slug + '" — criado a partir do molde "' + donorSlug + '".');
      after = buildNewProductPage(product, donorSlug);
      createdCount++;
    }
    writeIfChanged(filePath, before, regenerateChrome(after, path.basename(filePath)));
  });

  // Produto apagado ou escondido no backoffice: com --apagar-paginas-antigas
  // (o workflow de publicar usa-o) a página sai do site; sem a opção só avisa.
  existingSlugs.filter((s) => !catalogSlugs.includes(s)).forEach((s) => {
    if (APAGAR_ANTIGAS) {
      fs.unlinkSync(buildProductPagePath(s));
      console.log('Apagada: produto-' + s + '.html (o produto já não está no site).');
      return;
    }
    warn('página "produto-' + s + '.html" existe mas o produto já não está em products.js — não foi apagada, revê manualmente.');
  });

  if (!fs.existsSync(rp('conta.html'))) {
    fs.writeFileSync(rp('conta.html'), buildContaPage(), 'utf8');
    createdCount++;
  }

  if (!fs.existsSync(rp('404.html'))) {
    fs.writeFileSync(rp('404.html'), buildNotFoundPage(), 'utf8');
    createdCount++;
  }

  // restantes páginas da raiz (loja, início, institucionais, legais, 404…)
  fs.readdirSync(ROOT)
    // admin.html fica de fora: é feita à mão, com CSP própria (docs/BACKOFFICE.md)
    .filter((f) => /\.html$/.test(f) && !/^produto-/.test(f) && f !== 'admin.html')
    .sort()
    .forEach((file) => {
      const filePath = rp(file);
      const before = readText(filePath);
      let after = before;
      if (file === 'loja.html') after = regenerateCategoryCount(regenerateShopFilters(regenerateShopJsonLd(regenerateShop(after))));
      if (file === 'index.html') after = regenerateHomeJsonLd(regenerateHeroLogo(regenerateHomeCategories(regenerateFeatured(after))));
      if (file === 'termos.html') after = regenerateTerms(after);
      if (file === 'trocas.html') after = regenerateTrocas(after);
      if (file === 'contacto.html') after = replaceMain(after, contactMain());
      if (file === 'privacidade.html') after = regeneratePrivacy(after);
      if (file === 'conta.html') after = replaceMain(after, contaMain());
      writeIfChanged(filePath, before, regenerateChrome(after, file));
    });

  if (!fs.existsSync(rp('assets', 'art'))) fs.mkdirSync(rp('assets', 'art'));
  [...artFiles.keys()].sort().forEach((name) => {
    const filePath = rp('assets', 'art', name);
    writeIfChanged(filePath, fs.existsSync(filePath) ? readText(filePath) : null, artFiles.get(name));
  });
  fs.readdirSync(rp('assets', 'art')).filter((f) => !artFiles.has(f)).forEach((f) => {
    if (APAGAR_ANTIGAS && /^[a-z0-9-]+\.svg$/.test(f)) {
      fs.unlinkSync(rp('assets', 'art', f));
      console.log('Apagado: assets/art/' + f + ' (já não é usado).');
      return;
    }
    warn('assets/art/' + f + ' já não é usada por nenhuma página — não foi apagada, revê manualmente.');
  });

  const robotsPath = rp('robots.txt');
  writeIfChanged(robotsPath, readText(robotsPath), 'User-agent: *\nAllow: /\n\nSitemap: ' + SITE_URL + '/sitemap.xml\n');

  const sitemapPath = rp('sitemap.xml');
  const sitemapBefore = readText(sitemapPath);
  const previousLastmod = {};
  for (const m of sitemapBefore.matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod>/g)) previousLastmod[m[1]] = m[2];
  const now = new Date();
  const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  const lastmodFor = (file) => {
    const loc = SITE_URL + '/' + (file === 'index.html' ? '' : file);
    return changedFiles.has(file) || !previousLastmod[loc] ? today : previousLastmod[loc];
  };
  writeIfChanged(sitemapPath, sitemapBefore, buildSitemap(lastmodFor));

  console.log('');
  console.log('Concluído: ' + createdCount + ' página(s) criadas, ' + changedCount + ' ficheiro(s) alterados, ' + unchangedCount + ' sem alterações.');
  if (warnings.length) console.log(warnings.length + ' aviso(s) — ver acima.');
}

(async function () {
  if (process.argv.includes('--com-avaliacoes')) staticReviews = await loadStaticReviews();
  main();
})();
