/* ==========================================================================
   Lê as categorias e os produtos do Supabase (o que se muda no backoffice)
   e escreve-os em js/data/products.js. Depois é só correr o gerador.

   Uso:  node tools/ler-supabase.js
         node tools/gerar-paginas.js
         (e push)

         node tools/ler-supabase.js --ficheiro dados.json
           (lê de um ficheiro { categorias: [...], produtos: [...] } em vez
           do Supabase — para testes)

   - Usa a chave pública de js/data/reviewsConfig.js: só vê o que está
     VISÍVEL (o RLS esconde o resto). Um produto escondido no backoffice
     sai de products.js; a página dele fica, e o gerador avisa.
   - Só muda os blocos CATEGORIES e RAW_PRODUCTS de products.js. O resto do
     ficheiro (deepFreeze, GDM.catalog…) fica igual.
   - Se alguma coisa estiver mal (Supabase sem resposta, lista vazia,
     produto sem categoria, slug repetido, texto com < > $), NÃO escreve
     nada e sai com erro. O site nunca fica sem catálogo por causa disto.
   Sem dependências: só fs, path e vm do Node (Node 18+ por causa do fetch).
   ========================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const rp = (...segments) => path.join(ROOT, ...segments);
const FICHEIRO_PRODUTOS = rp('js', 'data', 'products.js');
const PROIBIDOS = /[<>$\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const RE_FOTO = /^[a-z0-9]{2,4}-[0-9]{2,3}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;
const FOTOS_MAX = 5; // o mesmo limite da base de dados (tools/supabase-fotos.sql)

function parar(msg) {
  console.error('ERRO: ' + msg);
  console.error('Nada foi alterado em js/data/products.js.');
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
    return { categorias, produtos, url: cfg.url };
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

async function main() {
  const dados = await lerDados();
  validar(dados);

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
