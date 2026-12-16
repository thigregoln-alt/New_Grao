/* ==========================================================================
   Backoffice — entrada (admin.html).
   Este é o ÚNICO código do backoffice que está no repositório público.
   O painel (painel.js / painel.css) está no bucket privado "admin" do
   Supabase e só é carregado depois de tudo isto:

     1. código por e-mail (só para contas que já existem — não cria contas);
     2. a conta tem de estar em privado.admins (admin_sou_admin);
     3. código da app de autenticação (2.º fator, TOTP) -> sessão aal2;
     4. com aal2, o Supabase dá um link assinado (60 s) para o painel.

   O painel só pode usar GDM.admin.rpc (funções admin_*), GDM.admin.funcao
   (só as Edge Functions da lista FUNCOES) e enviar/apagar fotos no bucket
   "produtos-fotos". O token nunca lhe é dado.

   Segurança:
   - A sessão fica SÓ na memória (nem localStorage nem sessionStorage):
     fechar o separador ou carregar F5 = entrar outra vez.
   - Sai sozinho ao fim de 15 minutos sem mexer e ao fim de 8 horas.
   - Ao sair, a página é recarregada: o painel desaparece da memória.
   - Não funciona dentro de um iframe (contra clickjacking).
   - A proteção dos dados está na base de dados (RLS + e_admin() com
     aal2). Esta página só decide o que mostrar.
   Ver docs/BACKOFFICE.md e tools/supabase-admin.sql.
   ========================================================================== */
(function (GDM) {
  'use strict';

  // dentro de um iframe noutro site: não mostra nada
  if (window.top !== window.self) {
    document.documentElement.textContent = '';
    return;
  }

  const { el } = GDM.security;

  const TIMEOUT_MS = 10000;
  const INATIVIDADE_MS = 15 * 60 * 1000;   // 15 minutos sem mexer
  const SESSAO_MAX_MS = 8 * 60 * 60 * 1000; // 8 horas no máximo
  const MAX_TENTATIVAS = 5;                 // códigos errados seguidos antes de recomeçar
  const CHAVE_AVISO = 'gdm-admin:aviso';    // sessionStorage: só o texto do aviso depois de sair

  const MSG = {
    rede: 'Não foi possível ligar. Verifique a internet e tente novamente.',
    timeout: 'O serviço demorou demasiado a responder. Tente novamente.',
    servidor: 'O serviço está com problemas. Tente novamente mais tarde.',
    email: 'Esse e-mail não parece válido.',
    codigoEnviado: 'Se este e-mail tiver acesso, recebeu um código de 6 dígitos.',
    codigo: 'Código errado ou expirado.',
    codigoFormato: 'Escreva o código de 6 dígitos.',
    esperar: 'Já foi enviado um código há pouco. Espere um minuto.',
    demasiados: 'Demasiadas tentativas. Espere alguns minutos.',
    tentativas: 'Demasiados códigos errados. Comece de novo.',
    semAcesso: 'Esta conta não tem acesso ao backoffice.',
    totp: 'Código da app errado. Confirme a hora do telemóvel e tente de novo.',
    painel: 'Não foi possível abrir o painel. Tente novamente.',
    inatividade: 'A sessão terminou por estar 15 minutos sem atividade.',
    sessaoMax: 'A sessão terminou (máximo de 8 horas). Entre de novo.',
    sessaoAcabou: 'A sessão terminou. Entre de novo.',
    saiu: 'Saiu do backoffice.',
  };

  const raiz = document.getElementById('admin-app');

  /* ---------------------------------------------------------------------
     Sessão — só na memória
     --------------------------------------------------------------------- */
  let sessao = null;        // { access_token, refresh_token, expires_at, email }
  let entrouEm = 0;
  let ultimaAtividade = Date.now();
  let vigia = null;
  let renovacao = null;

  function ligacao() {
    const c = GDM.reviewsConfig || {};
    return {
      url: String(c.url || '').trim().replace(/\/+$/, ''),
      chave: String(c.anonKey || '').trim(),
    };
  }

  function configurado() {
    const l = ligacao();
    return /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(l.url) && !!l.chave;
  }

  function guardarSessao(resposta) {
    if (!resposta || typeof resposta.access_token !== 'string' || typeof resposta.refresh_token !== 'string') return false;
    const agora = Math.floor(Date.now() / 1000);
    sessao = {
      access_token: resposta.access_token,
      refresh_token: resposta.refresh_token,
      expires_at: Number.isFinite(resposta.expires_at) ? resposta.expires_at
        : agora + (Number.isFinite(resposta.expires_in) ? resposta.expires_in : 3600),
      email: resposta.user && typeof resposta.user.email === 'string' ? resposta.user.email.slice(0, 200) : (sessao ? sessao.email : ''),
    };
    return true;
  }

  /* ---------------------------------------------------------------------
     Pedidos à API (como js/state/conta.js, mas com a sessão da memória)
     --------------------------------------------------------------------- */
  function pedido(caminho, opcoes) {
    opcoes = opcoes || {};
    const l = ligacao();
    const cabecalhos = { apikey: l.chave };
    if (opcoes.token) cabecalhos.Authorization = 'Bearer ' + opcoes.token;
    else if (!/^sb_publishable_/.test(l.chave)) cabecalhos.Authorization = 'Bearer ' + l.chave;
    if (opcoes.corpo !== undefined) cabecalhos['Content-Type'] = 'application/json';
    if (opcoes.binario) {
      cabecalhos['Content-Type'] = opcoes.binario.type;
      Object.assign(cabecalhos, opcoes.cabecalhos || {});
    }
    const controlo = new AbortController();
    const relogio = setTimeout(function () { controlo.abort(); }, opcoes.timeout || TIMEOUT_MS);
    return fetch(l.url + caminho, {
      method: opcoes.metodo || 'GET',
      headers: cabecalhos,
      body: opcoes.binario ? opcoes.binario : (opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo)),
      signal: controlo.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      keepalive: !!opcoes.keepalive,
    }).then(function (resposta) {
      clearTimeout(relogio);
      return resposta.text().then(function (texto) {
        let corpo = null;
        try { corpo = texto ? JSON.parse(texto) : null; } catch (e) { corpo = null; }
        return { estado: resposta.status, corpo: corpo };
      }, function () { return { estado: resposta.status, corpo: null }; });
    }, function (falha) {
      clearTimeout(relogio);
      return { erro: falha && falha.name === 'AbortError' ? MSG.timeout : MSG.rede };
    });
  }

  function ok(r) { return !r.erro && r.estado >= 200 && r.estado < 300; }

  function codigoErro(corpo) {
    if (!corpo || typeof corpo !== 'object') return '';
    return String(corpo.error_code || corpo.error || corpo.code || '');
  }

  function erroAuth(r, porOmissao) {
    if (r.erro) return r.erro;
    const codigo = codigoErro(r.corpo);
    if (codigo === 'over_email_send_rate_limit') return MSG.esperar;
    if (r.estado === 429 || codigo === 'over_request_rate_limit') return MSG.demasiados;
    if (r.estado >= 500) return MSG.servidor;
    return porOmissao;
  }

  /** Token válido (renovado se faltar menos de 1 minuto), ou null. */
  function token() {
    if (!sessao) return Promise.resolve(null);
    if (sessao.expires_at * 1000 - Date.now() > 60 * 1000) return Promise.resolve(sessao.access_token);
    if (renovacao) return renovacao;
    renovacao = pedido('/auth/v1/token?grant_type=refresh_token', { metodo: 'POST', corpo: { refresh_token: sessao.refresh_token } })
      .then(function (r) {
        renovacao = null;
        if (ok(r) && guardarSessao(r.corpo)) return sessao.access_token;
        if (!r.erro) sair(MSG.sessaoAcabou); // refresh token recusado
        return null;
      });
    return renovacao;
  }

  /* Pedido com a sessão. Resolve para { corpo } ou { erro }. Nunca rejeita. */
  function comSessao(caminho, opcoes) {
    return token().then(function (t) {
      if (!t) return { erro: MSG.sessaoAcabou };
      return pedido(caminho, Object.assign({}, opcoes, { token: t })).then(function (r) {
        if (r.erro) return { erro: r.erro };
        if (ok(r)) return { corpo: r.corpo };
        if (r.estado === 401) { sair(MSG.sessaoAcabou); return { erro: MSG.sessaoAcabou }; }
        if (r.estado === 403 || (r.corpo && r.corpo.code === '42501')) return { erro: MSG.semAcesso };
        if (r.estado >= 500) return { erro: MSG.servidor };
        return { erro: (r.corpo && typeof r.corpo.message === 'string') ? r.corpo.message.slice(0, 200) : MSG.servidor };
      });
    });
  }

  function rpc(nome, corpo) {
    if (!/^admin_[a-z_]{1,60}$/.test(nome)) return Promise.resolve({ erro: 'Função inválida.' });
    return comSessao('/rest/v1/rpc/' + nome, { metodo: 'POST', corpo: corpo || {} });
  }

  /* Edge Functions que o painel pode chamar (só estas). Cada uma confirma
     na base de dados que quem chama é admin com 2.º fator. */
  const FUNCOES = ['publicar'];

  function funcao(nome, corpo) {
    if (FUNCOES.indexOf(nome) === -1) return Promise.resolve({ erro: 'Função inválida.' });
    return token().then(function (t) {
      if (!t) return { erro: MSG.sessaoAcabou };
      return pedido('/functions/v1/' + nome, { metodo: 'POST', token: t, corpo: corpo || {} }).then(function (r) {
        if (r.erro) return { erro: r.erro };
        if (r.estado === 401) { sair(MSG.sessaoAcabou); return { erro: MSG.sessaoAcabou }; }
        const msg = r.corpo && typeof r.corpo.erro === 'string' ? r.corpo.erro.slice(0, 200) : '';
        if (ok(r)) return { corpo: r.corpo };
        return { erro: msg || MSG.servidor };
      });
    });
  }

  /* Fotos dos produtos (bucket "produtos-fotos"). A base de dados decide
     se pode: admin com 2.º fator, nome certo e no máximo 5 por produto. */
  const FOTO_MAX_BYTES = 2 * 1024 * 1024;
  const RE_PRODUTO = /^[a-z0-9]{2,4}-[0-9]{2,3}$/;
  const RE_FOTO = /^[a-z0-9]{2,4}-[0-9]{2,3}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;

  /** Envia uma foto já convertida (WebP, ou JPEG se o browser não fizer WebP). -> { caminho } ou { erro } */
  function enviarFoto(produto, blob) {
    if (!RE_PRODUTO.test(String(produto))) return Promise.resolve({ erro: 'Produto inválido.' });
    const extensao = blob && blob.type === 'image/webp' ? 'webp' : (blob && blob.type === 'image/jpeg' ? 'jpg' : '');
    if (!(blob instanceof Blob) || !extensao || !blob.size || blob.size > FOTO_MAX_BYTES) {
      return Promise.resolve({ erro: 'A foto tem de ter até 2 MB.' });
    }
    if (!window.crypto || typeof window.crypto.randomUUID !== 'function') return Promise.resolve({ erro: 'Este navegador é demasiado antigo para enviar fotos.' });
    const caminho = produto + '/' + window.crypto.randomUUID() + '.' + extensao;
    return comSessao('/storage/v1/object/produtos-fotos/' + caminho, {
      metodo: 'POST',
      binario: blob,
      cabecalhos: { 'x-upsert': 'false', 'cache-control': 'max-age=31536000' },
      timeout: 60000,
    }).then(function (r) {
      if (r.erro) return { erro: r.erro === MSG.sessaoAcabou || r.erro === MSG.rede || r.erro === MSG.timeout ? r.erro : 'A foto não foi aceite. Cada produto pode ter no máximo 5 fotos (até 2 MB cada).' };
      return { caminho: caminho };
    });
  }

  /** Apaga uma foto do bucket. -> { ok } ou { erro } */
  function apagarFoto(caminho) {
    if (!RE_FOTO.test(String(caminho))) return Promise.resolve({ erro: 'Foto inválida.' });
    return comSessao('/storage/v1/object/produtos-fotos/' + caminho, { metodo: 'DELETE' }).then(function (r) {
      return r.erro ? { erro: r.erro } : { ok: true };
    });
  }

  /** Endereço público de uma foto (para mostrar no painel). */
  function urlFoto(caminho) {
    return RE_FOTO.test(String(caminho)) ? ligacao().url + '/storage/v1/object/public/produtos-fotos/' + caminho : '';
  }

  /* ---------------------------------------------------------------------
     Sair
     --------------------------------------------------------------------- */
  function sair(aviso) {
    const s = sessao;
    sessao = null;
    clearInterval(vigia);
    if (s) pedido('/auth/v1/logout?scope=local', { metodo: 'POST', token: s.access_token, keepalive: true });
    try { window.sessionStorage.setItem(CHAVE_AVISO, aviso || MSG.saiu); } catch (e) { /* sem aviso */ }
    // recarregar tira o painel da memória e do ecrã
    window.location.replace(window.location.pathname);
  }

  function vigiarSessao() {
    ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(function (evento) {
      document.addEventListener(evento, function () { ultimaAtividade = Date.now(); }, { passive: true, capture: true });
    });
    vigia = setInterval(function () {
      if (!sessao) return;
      if (Date.now() - ultimaAtividade > INATIVIDADE_MS) sair(MSG.inatividade);
      else if (Date.now() - entrouEm > SESSAO_MAX_MS) sair(MSG.sessaoMax);
    }, 20 * 1000);
  }

  // voltar atrás depois de sair: o browser pode mostrar a página antiga guardada
  window.addEventListener('pageshow', function (e) { if (e.persisted) window.location.reload(); });
  // fechar o separador com sessão: termina a sessão no Supabase também
  window.addEventListener('pagehide', function () {
    if (sessao) pedido('/auth/v1/logout?scope=local', { metodo: 'POST', token: sessao.access_token, keepalive: true });
  });

  /* ---------------------------------------------------------------------
     Ecrãs
     --------------------------------------------------------------------- */
  function cartao(titulo, texto, filhos) {
    raiz.textContent = '';
    const c = el('section', { class: 'admin-entrada' }, [
      el('p', { class: 'admin-entrada__marca', text: 'Atelier Grão de Mostarda' }),
      el('h1', { text: titulo }),
      texto ? el('p', { class: 'admin-entrada__texto', text: texto }) : null,
    ].concat(filhos));
    raiz.appendChild(c);
    const primeiro = c.querySelector('input');
    if (primeiro) primeiro.focus();
    return c;
  }

  function linhaEstado(texto, tipo) {
    return el('p', { class: 'admin-estado' + (tipo ? ' admin-estado--' + tipo : ''), role: 'status', 'aria-live': 'polite', text: texto || '' });
  }

  function mostrar(estado, texto, tipo) {
    estado.textContent = texto || '';
    estado.className = 'admin-estado' + (tipo ? ' admin-estado--' + tipo : '');
  }

  function ocupado(botao, sim, texto) {
    if (sim) {
      botao.dataset.textoOriginal = botao.textContent;
      botao.textContent = texto;
      botao.disabled = true;
    } else {
      if (botao.dataset.textoOriginal) botao.textContent = botao.dataset.textoOriginal;
      botao.disabled = false;
    }
  }

  function campoCodigo(id, rotulo) {
    return el('label', { class: 'admin-campo', for: id }, [
      el('span', { text: rotulo }),
      el('input', { id: id, type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: '6', required: 'required', spellcheck: 'false' }),
    ]);
  }

  function limparCodigo(valor) {
    const c = String(valor || '').replace(/\s+/g, '');
    return /^\d{6}$/.test(c) ? c : '';
  }

  /* 1. E-mail ------------------------------------------------------------ */
  function ecraEmail(aviso) {
    const estado = linhaEstado(aviso || '', aviso ? 'info' : '');
    const email = el('input', { id: 'admin-email', type: 'email', autocomplete: 'username', maxlength: '200', required: 'required', spellcheck: 'false' });
    const botao = el('button', { class: 'admin-botao', type: 'submit', text: 'Enviar código' });
    const form = el('form', { class: 'admin-form', novalidate: 'novalidate' }, [
      el('label', { class: 'admin-campo', for: 'admin-email' }, [el('span', { text: 'E-mail' }), email]),
      botao, estado,
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      const limpo = GDM.security.sanitizeInput(email.value, 200).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(limpo)) { mostrar(estado, MSG.email, 'erro'); return; }
      ocupado(botao, true, 'A enviar…');
      // create_user: false — esta página nunca cria contas
      pedido('/auth/v1/otp', { metodo: 'POST', corpo: { email: limpo, create_user: false } }).then(function (r) {
        ocupado(botao, false);
        // rede, limite ou servidor: avisa. Qualquer outra resposta: segue igual,
        // para não dizer a ninguém que e-mails existem ou não.
        if (r.erro || r.estado === 429 || r.estado >= 500) { mostrar(estado, erroAuth(r, MSG.servidor), 'erro'); return; }
        ecraCodigoEmail(limpo);
      });
    });
    cartao('Backoffice', 'Entre com o e-mail de administração.', [form]);
  }

  /* 2. Código do e-mail ---------------------------------------------------- */
  function ecraCodigoEmail(email) {
    let tentativas = 0;
    const estado = linhaEstado(MSG.codigoEnviado, 'info');
    const botao = el('button', { class: 'admin-botao', type: 'submit', text: 'Continuar' });
    const reenviar = el('button', { class: 'admin-link', type: 'button', text: 'Usar outro e-mail' });
    const form = el('form', { class: 'admin-form', novalidate: 'novalidate' }, [
      campoCodigo('admin-codigo', 'Código do e-mail'), botao, estado, reenviar,
    ]);
    reenviar.addEventListener('click', function () { ecraEmail(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      const codigo = limparCodigo(form.querySelector('input').value);
      if (!codigo) { mostrar(estado, MSG.codigoFormato, 'erro'); return; }
      ocupado(botao, true, 'A confirmar…');
      pedido('/auth/v1/verify', { metodo: 'POST', corpo: { type: 'email', email: email, token: codigo } }).then(function (r) {
        if (!ok(r) || !guardarSessao(r.corpo)) {
          ocupado(botao, false);
          tentativas++;
          if (tentativas >= MAX_TENTATIVAS) { ecraEmail(MSG.tentativas); return; }
          mostrar(estado, erroAuth(r, MSG.codigo), 'erro');
          return;
        }
        verificarAdmin();
      });
    });
    cartao('Código de entrada', 'Enviámos um código para ' + email + '.', [form]);
  }

  /* 3. É admin? ------------------------------------------------------------ */
  function verificarAdmin() {
    cartao('A verificar…', '', []);
    rpc('admin_sou_admin').then(function (r) {
      if (r.erro || r.corpo !== true) { sair(r.erro && r.erro !== MSG.semAcesso ? r.erro : MSG.semAcesso); return; }
      return comSessao('/auth/v1/user', {}).then(function (u) {
        if (u.erro || !u.corpo) { sair(u.erro || MSG.servidor); return; }
        const fatores = Array.isArray(u.corpo.factors) ? u.corpo.factors : [];
        const totp = fatores.filter(function (f) { return f && f.factor_type === 'totp' && f.status === 'verified'; })[0];
        if (totp) ecraTotp(totp.id);
        else registarTotp(fatores.filter(function (f) { return f && f.status !== 'verified'; }));
      });
    });
  }

  /* O Supabase manda o QR como SVG: às vezes em texto ("<svg…"), às vezes
     como "data:image/svg+xml;utf-8,<svg…" sem codificar (e um "#" no SVG
     estraga o link). Aqui fica sempre um data: bem codificado. */
  function imagemQr(valor) {
    if (typeof valor !== 'string' || valor.length > 100000) return '';
    let svg = valor.trim();
    if (/^data:image\/svg\+xml;base64,/i.test(svg)) {
      try { svg = atob(svg.slice(svg.indexOf(',') + 1)); } catch (e) { return ''; }
    } else if (/^data:image\/svg\+xml/i.test(svg)) {
      svg = svg.slice(svg.indexOf(',') + 1);
      try { svg = decodeURIComponent(svg); } catch (e) { /* já vinha em texto */ }
    }
    if (!/^<svg[\s>]/i.test(svg)) return '';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  /* 4a. Primeira vez: ligar a app de autenticação ---------------------------- */
  function registarTotp(naoVerificados) {
    cartao('A preparar…', '', []);
    // apaga tentativas antigas que ficaram a meio
    const apagar = naoVerificados.map(function (f) {
      return comSessao('/auth/v1/factors/' + encodeURIComponent(f.id), { metodo: 'DELETE' });
    });
    Promise.all(apagar).then(function () {
      return comSessao('/auth/v1/factors', {
        metodo: 'POST',
        corpo: { factor_type: 'totp', friendly_name: 'Backoffice ' + new Date().toISOString().slice(0, 16), issuer: 'Grão de Mostarda' },
      });
    }).then(function (r) {
      const t = r && r.corpo && r.corpo.totp;
      if (!r || r.erro || !r.corpo || typeof r.corpo.id !== 'string' || !t) { sair(r && r.erro ? r.erro : MSG.servidor); return; }
      const qr = imagemQr(t.qr_code);
      const segredo = typeof t.secret === 'string' ? t.secret.slice(0, 64) : '';
      const filhos = [
        el('ol', { class: 'admin-passos' }, [
          el('li', { text: 'Instale no telemóvel uma app de autenticação (Google Authenticator, Microsoft Authenticator ou Authy).' }),
          el('li', { text: 'Na app, escolha "Adicionar" e leia este código QR.' }),
          el('li', { text: 'Escreva aqui o código de 6 dígitos que a app mostra.' }),
        ]),
        qr ? el('img', { class: 'admin-qr', src: qr, alt: 'Código QR para a app de autenticação', width: '200', height: '200' }) : null,
        segredo ? el('p', { class: 'admin-segredo' }, ['Sem câmara? Escreva esta chave na app: ', el('code', { text: segredo })]) : null,
      ];
      ecraTotp(r.corpo.id, filhos);
    });
  }

  /* 4b. Código da app (2.º fator) ------------------------------------------- */
  function ecraTotp(fatorId, extra) {
    let tentativas = 0;
    const estado = linhaEstado('');
    const botao = el('button', { class: 'admin-botao', type: 'submit', text: 'Entrar' });
    const form = el('form', { class: 'admin-form', novalidate: 'novalidate' }, [
      campoCodigo('admin-totp', 'Código da app de autenticação'), botao, estado,
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      const codigo = limparCodigo(form.querySelector('input').value);
      if (!codigo) { mostrar(estado, MSG.codigoFormato, 'erro'); return; }
      ocupado(botao, true, 'A confirmar…');
      const caminho = '/auth/v1/factors/' + encodeURIComponent(fatorId);
      comSessao(caminho + '/challenge', { metodo: 'POST', corpo: {} }).then(function (c) {
        if (c.erro || !c.corpo || typeof c.corpo.id !== 'string') return { erro: c.erro || MSG.servidor };
        return token().then(function (t) {
          return pedido(caminho + '/verify', { metodo: 'POST', token: t, corpo: { challenge_id: c.corpo.id, code: codigo } });
        });
      }).then(function (r) {
        if (ok(r) && guardarSessao(r.corpo)) { entrar(); return; }
        ocupado(botao, false);
        tentativas++;
        if (tentativas >= MAX_TENTATIVAS) { sair(MSG.tentativas); return; }
        mostrar(estado, r.erro || erroAuth(r, MSG.totp), 'erro');
      });
    });
    cartao('Segundo passo', extra ? 'Ligue a app de autenticação a esta conta (só na primeira vez).' : 'Abra a app de autenticação e escreva o código.', (extra || []).concat([form]));
  }

  /* 5. Entrou: carrega o painel do bucket privado ---------------------------- */
  function linkAssinado(ficheiro) {
    return comSessao('/storage/v1/object/sign/admin/' + ficheiro, { metodo: 'POST', corpo: { expiresIn: 60 } }).then(function (r) {
      const caminho = r.corpo && (r.corpo.signedURL || r.corpo.signedUrl);
      if (r.erro || typeof caminho !== 'string' || caminho.indexOf('/object/sign/admin/' + ficheiro + '?token=') !== 0) return null;
      return ligacao().url + '/storage/v1' + caminho;
    });
  }

  function carregar(tag, atributos) {
    return new Promise(function (resolver) {
      const no = document.createElement(tag);
      Object.keys(atributos).forEach(function (k) { no[k] = atributos[k]; });
      no.referrerPolicy = 'no-referrer';
      no.addEventListener('load', function () { resolver(true); });
      no.addEventListener('error', function () { resolver(false); });
      document.head.appendChild(no);
    });
  }

  function entrar() {
    entrouEm = Date.now();
    ultimaAtividade = Date.now();
    vigiarSessao();
    cartao('A abrir o painel…', '', []);

    // o que o painel pode usar — o token nunca sai daqui
    GDM.admin = Object.freeze({
      email: function () { return sessao ? sessao.email : ''; },
      rpc: rpc,
      funcao: funcao,
      enviarFoto: enviarFoto,
      apagarFoto: apagarFoto,
      urlFoto: urlFoto,
      sair: function () { sair(MSG.saiu); },
      raiz: raiz,
    });

    rpc('admin_registar_entrada').then(function (r) {
      if (r.erro) { sair(r.erro); return null; }
      // este aparelho é de quem gere o site: as visitas dele deixam de contar
      // nas Estatísticas e nos Destaques (lido em js/state/destaques.js)
      try { window.localStorage.setItem('gdm:nao_contar', 'true'); } catch (e) { /* sem localStorage: conta na mesma */ }
      return Promise.all([linkAssinado('painel.css'), linkAssinado('painel.js')]);
    }).then(function (links) {
      if (!links) return;
      if (!links[0] || !links[1]) { sair(MSG.painel); return; }
      return carregar('link', { rel: 'stylesheet', href: links[0] }).then(function (cssOk) {
        if (!cssOk) { sair(MSG.painel); return; }
        return carregar('script', { src: links[1] }).then(function (jsOk) {
          if (!jsOk || !GDM.painel || typeof GDM.painel.iniciar !== 'function') { sair(MSG.painel); return; }
          raiz.textContent = '';
          GDM.painel.iniciar();
        });
      });
    });
  }

  /* ---------------------------------------------------------------------
     Arranque
     --------------------------------------------------------------------- */
  function iniciar() {
    let aviso = '';
    try {
      aviso = window.sessionStorage.getItem(CHAVE_AVISO) || '';
      window.sessionStorage.removeItem(CHAVE_AVISO);
    } catch (e) { aviso = ''; }
    if (!configurado()) {
      cartao('Backoffice', 'O Supabase não está configurado (js/data/reviewsConfig.js).', []);
      return;
    }
    ecraEmail(GDM.security.sanitizeInput(aviso, 200));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})(window.GDM = window.GDM || {});
