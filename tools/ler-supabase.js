/* ==========================================================================
   Lê do Supabase o que se muda no backoffice e escreve:
   - categorias e produtos  -> js/data/products.js
   - textos (contactos, dados legais, envios) -> js/data/content.js
   Depois é só correr o gerador.

   Uso:  node tools/ler-supabase.js
         node tools/gerar-paginas.js
         (e push)

         node tools/ler-supabase.js --ficheiro dados.json
           (lê de um ficheiro { categorias: [...], produtos: [...],
           conteudo: [...] } em vez do Supabase — para testes)

   - Usa a chave pública de js/data/reviewsConfig.js: só vê o que está
     VISÍVEL (o RLS esconde o resto). Um produto escondido no backoffice
     sai de products.js; a página dele fica, e o gerador avisa.
   - Só muda os blocos CATEGORIES e RAW_PRODUCTS de products.js e os blocos
     BRAND, LEGAL e SHIPPING_INFO de content.js. O resto dos ficheiros
     (textos legais, deepFreeze, GDM.catalog…) fica igual. Se o e-mail ou o
     telefone mudarem, também são trocados nos textos de content.js.
   - Se a tabela dos textos ainda não existir ou estiver vazia, content.js
     fica como está.
   - Se alguma coisa estiver mal (Supabase sem resposta, lista vazia,
     produto sem categoria, slug repetido, texto com < > $), NÃO escreve
     nada (em nenhum dos dois ficheiros) e sai com erro. O site nunca fica
     sem catálogo por causa disto.
   Sem dependências: só fs, path e vm do Node (Node 18+ por causa do fetch).
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const rp = (...segments) => path.join(ROOT, ...segments);
const FICHEIRO_PRODUTOS = rp('js', 'data', 'products.js');
const FICHEIRO_CONTEUDO = rp('js', 'data', 'content.js');
const PROIBIDOS = /[<>$\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const RE_FOTO = /^[a-z0-9]{2,4}-[0-9]{2,3}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;
const FOTOS_MAX = 5; // o mesmo limite da base de dados (tools/supabase-fotos.sql)

function parar(msg) {
  console.error('ERRO: ' + msg);
  console.error('Nada foi alterado em js/data/products.js nem em js/data/content.js.');
  process.exit(1);
}

/* -------------------------------------------------------------------------
   Ler os dados (Supabase ou ficheiro)
   ------------------------------------------------------------------------- */
function configSupabase() {
  const ctx = { window: { GDM: {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(rp('js', 'data', 'reviewsConfig.js'), 'utf8'), ctx, { filename: 'js/data/reviewsConfig.js' });
  const cfg = ctx.window.GDM.reviewsConfig || {};
  return { url: String(cfg.url || '').replace(/\/+$/, ''), chave: String(cfg.anonKey || '') };
}

async function lerTabela(cfg, caminho) {
  const headers = { apikey: cfg.chave };
  if (!/^sb_publishable_/.test(cfg.chave)) headers.Authorization = 'Bearer ' + cfg.chave;
  const r = await fetch(cfg.url + '/rest/v1/' + caminho, { headers });
  if (!r.ok) throw new Error(caminho.split('?')[0] + ': HTTP ' + r.status);
  return r.json();
}

async function lerDados() {
  const i = process.argv.indexOf('--ficheiro');
  if (i !== -1) {
    const ficheiro = process.argv[i + 1];
    if (!ficheiro) parar('falta o nome do ficheiro depois de --ficheiro.');
    return JSON.parse(fs.readFileSync(path.resolve(ficheiro), 'utf8'));
  }
  const cfg = configSupabase();
  if (!cfg.url || !cfg.chave) parar('js/data/reviewsConfig.js não tem o Supabase preenchido.');
  try {
    const categorias = await lerTabela(cfg, 'categorias?select=slug,nome,texto_curto,ordem&order=ordem,slug');
    const produtos = await lerTabela(cfg, 'produtos?select=id,slug,categoria,nome,preco,descricao,texto_longo,stock,tags,fotos,ordem&order=ordem,id&limit=5000');
    let conteudo = [];
    try {
      conteudo = await lerTabela(cfg, 'conteudo?select=chave,valor');
    } catch (err) {
      // 404 = a tabela ainda não existe (tools/supabase-textos.sql por correr)
      if (!/HTTP 404/.test(err.message)) throw err;
      console.log('Aviso: tabela "conteudo" não encontrada — js/data/content.js fica como está.');
    }
    return { categorias, produtos, conteudo, url: cfg.url };
  } catch (err) {
    parar('não foi possível ler do Supabase (' + err.message + ').');
  }
}

/* -------------------------------------------------------------------------
   Validar (o mesmo que a base de dados já garante — confirmar não custa)
   ------------------------------------------------------------------------- */
function textoOk(t, max, podeVazio) {
  return typeof t === 'string' && t.length <= max && (podeVazio || t.trim().length > 0) && !PROIBIDOS.test(t);
}

function validar(dados) {
  if (!dados || !Array.isArray(dados.categorias) || !Array.isArray(dados.produtos)) parar('resposta sem categorias/produtos.');
  if (!dados.categorias.length || !dados.produtos.length) parar('o Supabase não devolveu categorias ou produtos (lista vazia).');

  const cats = new Set();
  dados.categorias.forEach((c) => {
    if (!c || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.slug)) parar('categoria com slug inválido: ' + JSON.stringify(c && c.slug));
    if (!textoOk(c.nome, 60) || !textoOk(c.texto_curto, 200, true)) parar('categoria ' + c.slug + ' com texto inválido.');
    if (cats.has(c.slug)) parar('categoria repetida: ' + c.slug);
    cats.add(c.slug);
  });

  const ids = new Set();
  const slugs = new Set();
  dados.produtos.forEach((p) => {
    const quem = 'produto ' + (p && p.id);
    if (!p || !/^[a-z0-9]{2,4}-[0-9]{2,3}$/.test(p.id)) parar('produto com código inválido: ' + JSON.stringify(p && p.id));
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)) parar(quem + ': slug inválido.');
    if (ids.has(p.id)) parar('código repetido: ' + p.id);
    if (slugs.has(p.slug)) parar('slug repetido: ' + p.slug);
    ids.add(p.id); slugs.add(p.slug);
    if (!cats.has(p.categoria)) parar(quem + ': categoria "' + p.categoria + '" não existe (ou está escondida).');
    const preco = Number(p.preco);
    if (!(preco > 0 && preco <= 10000)) parar(quem + ': preço inválido.');
    if (!Number.isInteger(p.stock) || p.stock < 0 || p.stock > 9999) parar(quem + ': stock inválido.');
    if (!textoOk(p.nome, 120) || !textoOk(p.descricao, 400) || !textoOk(p.texto_longo, 3000, true)) parar(quem + ': texto inválido.');
    if (!Array.isArray(p.tags) || p.tags.length > 8 || !p.tags.every((t) => textoOk(t, 40))) parar(quem + ': etiquetas inválidas.');
    if (p.fotos === undefined || p.fotos === null) p.fotos = [];
    if (!Array.isArray(p.fotos) || p.fotos.length > FOTOS_MAX || !p.fotos.every((f) => typeof f === 'string' && RE_FOTO.test(f) && f.indexOf(p.id + '/') === 0)) parar(quem + ': fotos inválidas.');
  });
}

/* -------------------------------------------------------------------------
   Escrever products.js (mesmo formato que já tinha)
   ------------------------------------------------------------------------- */
function js(texto) {
  return "'" + String(texto).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r?\n/g, '\\n').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";
}

function numeroJs(n) {
  return String(Number(n)); // 54.90 -> 54.9 (como estava escrito à mão)
}

function blocoCategorias(categorias) {
  return '  const CATEGORIES = [\n' +
    categorias.map((c) => '    { slug: ' + js(c.slug) + ', label: ' + js(c.nome) + ', short: ' + js(c.texto_curto) + ' },\n').join('') +
    '  ];';
}

/* Endereço público de cada foto (bucket "produtos-fotos" do Supabase). */
function urlsFotos(urlSupabase, fotos) {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(urlSupabase)) parar('url do Supabase inválido para as fotos.');
  return fotos.map((f) => urlSupabase + '/storage/v1/object/public/produtos-fotos/' + f);
}

function blocoProdutos(categorias, produtos, urlSupabase) {
  const ordemCat = new Map(categorias.map((c, i) => [c.slug, i]));
  const ordenados = produtos.slice().sort((a, b) =>
    (ordemCat.get(a.categoria) - ordemCat.get(b.categoria)) || (a.ordem - b.ordem) || a.id.localeCompare(b.id));
  let out = '  /* Gerado por tools/ler-supabase.js a partir do Supabase (backoffice).\n' +
    '     Não editar à mão: mudar no backoffice e correr o script outra vez. */\n' +
    '  const RAW_PRODUCTS = [\n';
  let atual = null;
  ordenados.forEach((p) => {
    if (p.categoria !== atual) {
      if (atual !== null) out += '\n';
      atual = p.categoria;
      const nome = categorias.find((c) => c.slug === atual).nome;
      out += '    /* ---------------- ' + nome + ' ---------------- */\n';
    }
    out += '    {\n' +
      '      id: ' + js(p.id) + ', slug: ' + js(p.slug) + ', category: ' + js(p.categoria) + ',\n' +
      '      name: ' + js(p.nome) + ', price: ' + numeroJs(p.preco) + ',\n' +
      '      description: ' + js(p.descricao) + ',\n' +
      '      long: ' + js(p.texto_longo) + ',\n' +
      '      stock: ' + p.stock + ', tags: [' + p.tags.map(js).join(', ') + '],\n' +
      // só aparece quando o produto tem fotos (sem fotos o site usa a ilustração)
      (p.fotos.length ? '      photos: [' + urlsFotos(urlSupabase, p.fotos).map(js).join(', ') + '],\n' : '') +
      '    },\n';
  });
  return out + '  ];';
}

/* -------------------------------------------------------------------------
   Textos (tabela "conteudo"): validar e escrever content.js
   As mesmas regras de tools/supabase-textos.sql.
   ------------------------------------------------------------------------- */
const CAMPOS_CONTEUDO = {
  marca: ['accountHolder', 'bank', 'defaultDescription', 'email', 'instagram', 'mbway', 'mbwayName', 'nib', 'verse', 'verseRef', 'whatsapp'],
  legal: ['iva', 'morada', 'nif', 'nome'],
  envios: ['gratis_a_partir', 'intro', 'notas', 'prazo', 'preco', 'titulo'],
};

/** Devolve { marca, legal, envios } ou null (sem textos no Supabase). */
function validarConteudo(linhas) {
  if (!Array.isArray(linhas) || !linhas.length) return null;
  const c = {};
  linhas.forEach((l) => {
    if (!l || !CAMPOS_CONTEUDO[l.chave] || !l.valor || typeof l.valor !== 'object') parar('textos: linha inválida (' + JSON.stringify(l && l.chave) + ').');
    const chaves = Object.keys(l.valor).sort();
    if (JSON.stringify(chaves) !== JSON.stringify(CAMPOS_CONTEUDO[l.chave])) parar('textos: campos inválidos em "' + l.chave + '".');
    c[l.chave] = l.valor;
  });
  if (!c.marca || !c.legal || !c.envios) parar('textos: falta uma das partes (marca, legal, envios).');

  const m = c.marca;
  const textos = [['verse', 10, 300], ['verseRef', 3, 80], ['defaultDescription', 30, 300], ['mbwayName', 2, 80], ['bank', 2, 80], ['accountHolder', 2, 80]];
  textos.forEach(([k, min, max]) => { if (!textoOk(m[k], max) || m[k].trim().length < min) parar('textos: "' + k + '" inválido.'); });
  if (!/^[1-9][0-9]{8,14}$/.test(m.whatsapp)) parar('textos: WhatsApp inválido.');
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(m.email) || m.email.length > 120) parar('textos: e-mail inválido.');
  if (!/^@[A-Za-z0-9._]{1,30}$/.test(m.instagram)) parar('textos: Instagram inválido.');
  if (!/^[0-9 ]{9,15}$/.test(m.mbway) || m.mbway.replace(/ /g, '').length !== 9) parar('textos: MB WAY inválido.');
  if (!/^(PT50 ?)?[0-9 ]{21,30}$/.test(m.nib) || m.nib.replace(/^PT50 ?| /g, '').length !== 21) parar('textos: NIB inválido.');

  const lg = c.legal;
  if (!textoOk(lg.nome, 120, true) || !textoOk(lg.morada, 300, true) || !/^([0-9]{9})?$/.test(lg.nif)) parar('textos: dados legais inválidos.');
  if (lg.iva !== true && lg.iva !== false && lg.iva !== null) parar('textos: IVA inválido.');

  const e = c.envios;
  if (!textoOk(e.intro, 600) || !textoOk(e.titulo, 80) || !textoOk(e.prazo, 80)) parar('textos: envios inválidos.');
  if (typeof e.preco !== 'number' || !(e.preco >= 0 && e.preco <= 100)) parar('textos: preço do envio inválido.');
  if (typeof e.gratis_a_partir !== 'number' || !(e.gratis_a_partir >= 0 && e.gratis_a_partir <= 10000)) parar('textos: valor dos portes grátis inválido.');
  if (!Array.isArray(e.notas) || e.notas.length > 8 || !e.notas.every((n) => textoOk(n, 300))) parar('textos: notas dos envios inválidas.');
  return c;
}

/** '351925130518' -> '+351 925 130 518' */
function telefoneBonito(digitos) {
  const m = /^351([0-9]{3})([0-9]{3})([0-9]{3})$/.exec(digitos);
  return m ? '+351 ' + m[1] + ' ' + m[2] + ' ' + m[3] : '+' + digitos;
}

/** 4.9 -> '€4,90' ; 50 -> '€50' (como estava escrito à mão) */
function eurosTexto(n) {
  return '€' + (Number.isInteger(n) ? String(n) : n.toFixed(2).replace('.', ','));
}

function blocoMarca(m, atual) {
  const linhas = [
    ['name', atual.name],
    ['whatsapp', m.whatsapp],
    ['whatsappDisplay', telefoneBonito(m.whatsapp)],
    ['email', m.email],
    ['instagram', m.instagram],
    ['instagramUrl', 'https://instagram.com/' + m.instagram.slice(1)],
    ['mbway', m.mbway],
    ['mbwayName', m.mbwayName],
    ['nib', m.nib],
    ['bank', m.bank],
    ['accountHolder', m.accountHolder],
    ['verse', m.verse],
    ['verseRef', m.verseRef],
    ['siteUrl', atual.siteUrl],
    ['defaultDescription', m.defaultDescription],
  ];
  return '  const BRAND = {\n' + linhas.map(([k, v]) => '    ' + k + ': ' + js(v) + ',\n').join('') + '  };';
}

function blocoLegal(lg) {
  return '  const LEGAL = {\n' +
    '    nome: ' + js(lg.nome) + ',\n' +
    '    nif: ' + js(lg.nif) + ',\n' +
    '    morada: ' + js(lg.morada) + ',\n' +
    '    iva: ' + String(lg.iva) + ',\n' +
    '  };';
}

function blocoEnvios(e) {
  const gratis = e.preco === 0 || e.gratis_a_partir === 0;
  const preco = gratis ? 'Grátis' : eurosTexto(e.preco) + ' · grátis em encomendas acima de ' + eurosTexto(e.gratis_a_partir);
  return '  const SHIPPING_INFO = {\n' +
    '    intro: ' + js(e.intro) + ',\n' +
    '    methods: [\n' +
    '      { title: ' + js(e.titulo) + ', time: ' + js(e.prazo) + ', price: ' + js(preco) + ' },\n' +
    '    ],\n' +
    '    notes: [\n' + e.notas.map((n) => '      ' + js(n) + ',\n').join('') + '    ],\n' +
    '    /* Valores numéricos do envio, usados nos cálculos do checkout, do\n' +
    '       carrinho e do aviso "Faltam X € para portes grátis". Gerados por\n' +
    '       tools/ler-supabase.js a partir do backoffice (Textos do site). */\n' +
    '    normalPrice: ' + numeroJs(e.preco) + ',\n' +
    '    freeShippingFrom: ' + numeroJs(e.gratis_a_partir) + ',\n' +
    '  };';
}

function carregarConteudo(texto, nome) {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(texto, ctx, { filename: nome });
  const c = ctx.window.GDM && ctx.window.GDM.content;
  if (!c || !c.BRAND || !c.LEGAL || !c.SHIPPING_INFO) throw new Error('sem GDM.content');
  return c;
}

/** Devolve o content.js novo (ou o mesmo texto, se não houver textos). */
function conteudoNovo(antes, c) {
  if (!c) return antes;
  const blocos = {
    BRAND: /  const BRAND = \{\n[\s\S]*?\n  \};/,
    LEGAL: /  const LEGAL = \{\n[\s\S]*?\n  \};/,
    SHIPPING_INFO: /  const SHIPPING_INFO = \{\n[\s\S]*?\n  \};/,
  };
  Object.keys(blocos).forEach((k) => { if (!blocos[k].test(antes)) parar('não encontrei o bloco ' + k + ' em js/data/content.js.'); });

  let atual;
  try { atual = carregarConteudo(antes, 'content.js'); } catch (err) { parar('js/data/content.js não carrega (' + err.message + ').'); }

  // 1.º os blocos saem (marcadores), 2.º trocam-se o e-mail e o telefone
  // antigos nos textos que sobram, 3.º entram os blocos novos
  let texto = antes
    .replace(blocos.BRAND, '@@BRAND@@')
    .replace(blocos.LEGAL, '@@LEGAL@@')
    .replace(blocos.SHIPPING_INFO, '@@SHIPPING_INFO@@');
  const trocas = [
    [atual.BRAND.email, c.marca.email],
    [atual.BRAND.whatsappDisplay, telefoneBonito(c.marca.whatsapp)],
  ];
  trocas.forEach(([velho, novo]) => {
    if (velho && velho !== novo) texto = texto.split(velho).join(novo.replace(/'/g, "\\'"));
  });
  return texto
    .replace('@@BRAND@@', () => blocoMarca(c.marca, atual.BRAND))
    .replace('@@LEGAL@@', () => blocoLegal(c.legal))
    .replace('@@SHIPPING_INFO@@', () => blocoEnvios(c.envios));
}

async function main() {
  const dados = await lerDados();
  validar(dados);
  const textos = validarConteudo(dados.conteudo);

  // 1. products.js
  const antes = fs.readFileSync(FICHEIRO_PRODUTOS, 'utf8').replace(/\r\n/g, '\n');
  const reCat = /  const CATEGORIES = \[\n[\s\S]*?\n  \];/;
  const reProd = /(  \/\* Gerado por tools\/ler-supabase\.js[\s\S]*?\*\/\n)?  const RAW_PRODUCTS = \[\n[\s\S]*?\n  \];/;
  if (!reCat.test(antes) || !reProd.test(antes)) parar('não encontrei os blocos CATEGORIES / RAW_PRODUCTS em js/data/products.js.');

  const depois = antes
    .replace(reCat, () => blocoCategorias(dados.categorias))
    .replace(reProd, () => blocoProdutos(dados.categorias, dados.produtos, dados.url || configSupabase().url));

  // confirmar que o ficheiro novo carrega e tem o mesmo número de produtos
  const ctx = { window: {} };
  vm.createContext(ctx);
  try {
    vm.runInContext(depois, ctx, { filename: 'products.js (novo)' });
  } catch (err) {
    parar('o products.js novo não carrega (' + err.message + ').');
  }
  const cat = ctx.window.GDM && ctx.window.GDM.catalog;
  if (!cat || cat.PRODUCTS.length !== dados.produtos.length || cat.CATEGORIES.length !== dados.categorias.length) parar('o products.js novo não tem os produtos todos.');

  // 2. content.js (confirma que carrega e que os valores ficaram certos)
  const conteudoAntes = fs.readFileSync(FICHEIRO_CONTEUDO, 'utf8').replace(/\r\n/g, '\n');
  const conteudoDepois = conteudoNovo(conteudoAntes, textos);
  if (textos) {
    let novo;
    try { novo = carregarConteudo(conteudoDepois, 'content.js (novo)'); } catch (err) { parar('o content.js novo não carrega (' + err.message + ').'); }
    if (novo.BRAND.email !== textos.marca.email || novo.LEGAL.nif !== textos.legal.nif || novo.SHIPPING_INFO.normalPrice !== textos.envios.preco || novo.SHIPPING_INFO.notes.length !== textos.envios.notas.length) {
      parar('o content.js novo não tem os textos certos.');
    }
  }

  // 3. só agora se escreve (os dois ficheiros já foram confirmados)
  if (conteudoDepois !== conteudoAntes) {
    fs.writeFileSync(FICHEIRO_CONTEUDO, conteudoDepois, 'utf8');
    console.log('js/data/content.js atualizado (textos do backoffice).');
  } else if (textos) {
    console.log('js/data/content.js já estava igual ao Supabase.');
  }

  if (depois === antes) {
    console.log('js/data/products.js já estava igual ao Supabase (' + dados.produtos.length + ' produtos, ' + dados.categorias.length + ' categorias).');
    return;
  }
  fs.writeFileSync(FICHEIRO_PRODUTOS, depois, 'utf8');

  // resumo do que mudou
  const ctxAntes = { window: {} };
  vm.createContext(ctxAntes);
  vm.runInContext(antes, ctxAntes);
  const velhos = new Map(ctxAntes.window.GDM.catalog.PRODUCTS.map((p) => [p.id, p]));
  const novos = new Map(cat.PRODUCTS.map((p) => [p.id, p]));
  novos.forEach((p, id) => {
    const v = velhos.get(id);
    if (!v) { console.log('  + novo: ' + id + ' ' + p.name); return; }
    const campos = ['name', 'price', 'stock', 'category', 'description', 'long', 'tags', 'photos'].filter((k) => JSON.stringify(v[k]) !== JSON.stringify(p[k]));
    if (campos.length) console.log('  ~ ' + id + ' ' + p.name + ': ' + campos.join(', '));
  });
  velhos.forEach((p, id) => { if (!novos.has(id)) console.log('  - saiu do site: ' + id + ' ' + p.name); });
  console.log('js/data/products.js atualizado (' + dados.produtos.length + ' produtos). Agora: node tools/gerar-paginas.js e push.');
}

main();
