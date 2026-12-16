/* ==========================================================================
   Destaques — o selo "Destaque" vai para os produtos mais vistos.
   Ver tools/supabase-destaques.sql.

   - registar(produtoId): chamado ao abrir a ficha de um produto. A base de
     dados só conta 1 visita por ligação e por produto em 24 horas. Não
     conta robôs nem quem clicou "Recusar" no aviso de cookies.
   - lista(): ids dos produtos em destaque (os QUANTOS mais vistos dos
     últimos 30 dias, só os que têm pelo menos 5 visitas). Um só pedido por
     página; sem configuração, com erro ou sem visitas suficientes devolve
     uma lista vazia e o site fica sem selos.

   - registarPagina(): estatísticas do site (backoffice → Estatísticas,
     tools/supabase-estatisticas.sql). Conta a página aberta, de onde a
     pessoa veio (Google, Instagram…) e o tipo de aparelho — sem cookies e
     sem identificar ninguém. SÓ conta quem ACEITOU os cookies
     não-essenciais; quem ainda não respondeu conta só depois de aceitar.

   Usa a mesma ligação ao Supabase que as avaliações (js/state/reviews.js),
   incluindo o modo de teste local (tools/mock-supabase.js).
   ========================================================================== */
(function (GDM) {
  'use strict';

  const QUANTOS = 4;
  // robôs (Google, testes automáticos…) não contam como visitas
  const ROBO = /bot|crawl|spider|slurp|lighthouse|headless|preview/i;

  let pedidoLista = null;

  function ligado() {
    return !!(GDM.reviews && GDM.reviews.configurado());
  }

  function registar(produtoId) {
    if (!ligado() || !GDM.catalog.getById(produtoId)) return;
    if (navigator.webdriver || ROBO.test(navigator.userAgent || '')) return;
    // o aviso de cookies diz que as estatísticas de visitas se podem recusar: quem recusou não conta
    const escolha = GDM.consent && GDM.consent.getChoice();
    if (escolha && escolha.status === 'rejected') return;
    GDM.reviews.pedido('rpc/registar_visualizacao', {
      metodo: 'POST',
      cabecalhos: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      corpo: JSON.stringify({ produto: produtoId }),
    }); // o resultado não interessa: se falhar, esta visita só não conta
  }

  /** -> Promise de um array de ids (pode ser vazio). Nunca rejeita. */
  function lista() {
    if (pedidoLista) return pedidoLista;
    if (!ligado()) return Promise.resolve([]);
    pedidoLista = GDM.reviews.pedido('produtos_mais_vistos?select=produto_id,visitas').then(function (r) {
      if (r.erro) return [];
      return r.resposta.json().then(function (linhas) {
        if (!Array.isArray(linhas)) return [];
        const ids = [];
        linhas.forEach(function (l) {
          // dados da base de dados: só ids que existem no catálogo
          if (l && typeof l.produto_id === 'string' && GDM.catalog.getById(l.produto_id) && ids.indexOf(l.produto_id) === -1 && ids.length < QUANTOS) {
            ids.push(l.produto_id);
          }
        });
        return ids;
      }, function () { return []; });
    });
    return pedidoLista;
  }

  /* ---------------------------------------------------------------------
     Estatísticas do site (só com os cookies não-essenciais aceites)
     --------------------------------------------------------------------- */
  // a mesma lista de tools/supabase-estatisticas.sql (o resto conta como "outro")
  const ORIGENS = [
    [/(^|\.)google\./, 'google'],
    [/(^|\.)bing\.com$/, 'bing'],
    [/(^|\.)instagram\.com$/, 'instagram'],
    [/(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com)$/, 'facebook'],
    [/(^|\.)(whatsapp\.com|wa\.me)$/, 'whatsapp'],
    [/(^|\.)tiktok\.com$/, 'tiktok'],
    [/(^|\.)pinterest\./, 'pinterest'],
    [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
    [/(^|\.)(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com)$/, 'email'],
  ];
  let paginaContada = false;

  function origemDaVisita() {
    let host = '';
    try { host = document.referrer ? new URL(document.referrer).hostname.toLowerCase() : ''; } catch (e) { host = ''; }
    if (!host) return 'direto';
    if (host === window.location.hostname) return 'interno';
    for (let i = 0; i < ORIGENS.length; i++) if (ORIGENS[i][0].test(host)) return ORIGENS[i][1];
    return 'outro';
  }

  function tipoDeAparelho() {
    const toque = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    const lado = Math.min(window.screen.width || 0, window.screen.height || 0);
    if (toque && lado < 600) return 'telemovel';
    if (toque && lado < 1100) return 'tablet';
    return 'computador';
  }

  /** "/loja" -> "loja", "/" -> "inicio", ficha de produto -> "produto-<slug>" */
  function nomeDaPagina() {
    const marca = document.body.getAttribute('data-gdm-page') || '';
    let nome = marca === '/' ? 'inicio' : marca.replace(/^\//, '');
    if (marca === 'produto') nome = (window.location.pathname.split('/').pop() || '').replace(/\.html$/, '');
    return /^[a-z0-9-]{1,90}$/.test(nome) ? nome : '';
  }

  function enviarPagina() {
    if (paginaContada) return;
    const pagina = nomeDaPagina();
    if (!pagina) return;
    paginaContada = true;
    GDM.reviews.pedido('rpc/registar_pagina', {
      metodo: 'POST',
      cabecalhos: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      corpo: JSON.stringify({ pagina: pagina, origem: origemDaVisita(), dispositivo: tipoDeAparelho() }),
    }); // se falhar, esta visita só não conta
  }

  function registarPagina() {
    if (!ligado() || navigator.webdriver || ROBO.test(navigator.userAgent || '')) return;
    const escolha = GDM.consent && GDM.consent.getChoice();
    if (escolha) {
      if (escolha.status === 'accepted') enviarPagina();
      return;
    }
    // ainda não respondeu ao aviso de cookies: conta só se aceitar
    if (GDM.bus && GDM.bus.on) GDM.bus.on('consent:change', function (v) { if (v && v.status === 'accepted') enviarPagina(); });
  }

  GDM.destaques = { QUANTOS: QUANTOS, registar: registar, lista: lista, registarPagina: registarPagina };
})(window.GDM = window.GDM || {});
