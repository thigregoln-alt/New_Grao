/* ==========================================================================
   Conteúdo institucional — marca, envios, newsletter e textos legais.
   Texto estático, sem dados de utilizador. (As avaliações vivem no
   Supabase — ver js/state/reviews.js.)

   BRAND, LEGAL e SHIPPING_INFO são ESCRITOS por tools/ler-supabase.js a
   partir do backoffice (Textos do site), ao carregar em "Publicar". Não
   editar à mão: a mudança perdia-se na publicação seguinte. Se o e-mail
   ou o telefone mudarem, o script troca-os também nos textos abaixo.
   O resto (newsletter, textos legais) continua a ser mudado aqui.
   ========================================================================== */
(function (GDM) {
  'use strict';

  const BRAND = {
    name: 'Atelier Grão de Mostarda',
    whatsapp: '351925130518',
    whatsappDisplay: '+351 925 130 518',
    email: 'ateliergraodemostarda176@gmail.com',
    instagram: '@ateliergraodemostarda',
    instagramUrl: 'https://instagram.com/ateliergraodemostarda',
    mbway: '925 130 518',
    mbwayName: 'Margie Macedo',
    nib: '0033 0000 4555 0970 2080 5',
    bank: 'Banco Millennium',
    accountHolder: 'Margie Macedo',
    verse: 'Se tiverdes fé do tamanho de um grão de mostarda, direis a esta amoreira: desarraiga-te e planta-te no mar; e ela vos obedecerá.',
    verseRef: 'Lucas 17:6 · Mateus 17:20',
    siteUrl: 'https://graodemostardaegc.com',
    defaultDescription: 'Ateliê português de artesanato cristão: Bíblias, canecas, t-shirts, decoração, cadernos e mais. Feito à mão, um de cada vez — pagamento combinado por WhatsApp.',
  };

  /* NEWSLETTER — ainda não há serviço de envio (o e-mail ficava só no
     localStorage do visitante e ninguém o recebia), por isso o formulário
     sai do site. Quando houver um serviço de newsletter real, mudar para
     `true` e ligar o envio — ver ARCHITECTURE.md. Com `ativa: false` o
     gerador não escreve o formulário e footer.js não o monta;
     js/state/newsletter.js e newsletterForm ficam prontos para voltar. */
  const NEWSLETTER = { ativa: false };

  /* DADOS LEGAIS DA VENDEDORA — obrigatórios por lei numa loja online
     (DL 7/2004, art. 10.º e DL 24/2014, art. 4.º): nome, NIF e morada.
     Aparecem em Termos e Condições e em Trocas & Devoluções (a morada é para
     onde se devolvem as peças). Enquanto algum estiver vazio não aparece no
     site e o tools/gerar-paginas.js avisa na consola.
     iva: true = os preços incluem IVA; false = isenta (art. 53.º do CIVA);
     null = ainda não confirmado (o site não diz nada sobre IVA).
     Preenchem-se no backoffice (Textos do site > Dados legais). */
  const LEGAL = {
    nome: '',
    nif: '',
    morada: '',
    iva: null,
  };

  /* Entidade de resolução alternativa de litígios (Lei 144/2015, art. 18.º).
     O CNIACC é o centro de arbitragem de âmbito nacional. */
  const RAL = {
    nome: 'CNIACC — Centro Nacional de Informação e Arbitragem de Conflitos de Consumo',
    site: 'https://www.cniacc.pt',
  };

  const LIVRO_RECLAMACOES = 'https://www.livroreclamacoes.pt/Inicio/';

  const SHIPPING_INFO = {
    intro: 'Depois de o pagamento ser confirmado, a produção demora 3 a 7 dias úteis. A seguir entregamos a encomenda aos CTT, que a levam até si em 3 a 5 dias úteis.',
    methods: [
      { title: 'Envio Normal (CTT)', time: '3 a 5 dias úteis após produção', price: '€4,90 · grátis em encomendas acima de €50' },
    ],
    notes: [
      'Encomendas com vários artigos seguem juntas assim que todos estiverem prontos.',
      'Enviamos o código de rastreio pelo WhatsApp ou e-mail assim que a encomenda sai do ateliê.',
      'Não são feitos envios internacionais neste momento — apenas para Portugal Continental e Ilhas (consultar prazo adicional para Açores e Madeira).',
    ],
    /* Valores numéricos do envio, usados nos cálculos do checkout, do
       carrinho e do aviso "Faltam X € para portes grátis". Gerados por
       tools/ler-supabase.js a partir do backoffice (Textos do site). */
    normalPrice: 4.9,
    freeShippingFrom: 50,
  };

  /* PÁGINAS LEGAIS — exigidas por lei (RGPD/UE) por já existir recolha de
     dados via formulário de contacto, checkout e newsletter, mesmo sem
     checkout de pagamento automático. O tools/gerar-paginas.js escreve-as em
     termos.html e privacidade.html. */
  const PRIVACY_POLICY = {
    updated: '2026-12-16',
    sections: [
      { title: 'Que dados recolhemos', text: 'Recolhemos apenas os dados que nos fornece diretamente: nome, e-mail, telefone e morada (no formulário de checkout), nome e e-mail (no formulário de contacto), e, se deixar uma avaliação, o nome que escolher, a classificação, o texto e, opcionalmente, o número da encomenda (ver secção "Avaliações de produtos"). Não usamos cookies de publicidade nem ferramentas de terceiros como o Google Analytics. Se aceitar os não-essenciais no aviso de cookies, contamos também as visitas ao site de forma anónima (ver secção "Cookies e estatísticas de visitas"). A newsletter do ateliê ainda não está disponível e o site não recolhe e-mails para esse fim; quando estiver, esta política será atualizada antes de começarmos a recolher subscrições.' },
      { title: 'Para que servem', text: 'Usamos estes dados exclusivamente para: preparar e combinar consigo a sua encomenda (por WhatsApp ou e-mail), e responder às suas mensagens de contacto. Nunca vendemos nem partilhamos os seus dados com terceiros para fins de marketing.' },
      { title: 'Onde ficam guardados', text: 'O carrinho e os favoritos ficam guardados apenas no seu próprio dispositivo (localStorage do navegador). As exceções são as avaliações de produtos e a contagem de visitas ao site: ficam numa base de dados alojada pelo Supabase na Suíça (ver as secções seguintes). Os dados que envia por WhatsApp ou e-mail no checkout/contacto ficam guardados nessas plataformas (WhatsApp, Gmail), fora do site, e são geridos diretamente pelo ateliê.' },
      { id: 'avaliacoes', title: 'Avaliações de produtos', text: 'Quando deixa uma avaliação guardamos o nome que indicar (aparece publicamente com a avaliação — pode usar só o primeiro nome e a inicial), a classificação em estrelas, o título e o texto, a data e, se o indicar, o número da encomenda. Estes dados ficam alojados pelo Supabase (Supabase Inc.), numa base de dados em Zurique (Suíça, país que a União Europeia reconhece como tendo proteção de dados adequada), que atua como subcontratante do ateliê. Cada avaliação só é publicada depois de revista pelo ateliê. O número da encomenda nunca é mostrado publicamente: serve apenas para confirmarmos a compra e mostrarmos o selo "Compra verificada". Para travar spam, quando envia uma avaliação guardamos também, durante no máximo 24 horas, um código calculado a partir do endereço IP da sua ligação (o IP em si não é guardado); serve só para limitar o número de avaliações enviadas a partir da mesma ligação, com base no interesse legítimo do ateliê em proteger o site contra abusos. As avaliações publicadas ficam guardadas enquanto estiverem publicadas; as que não forem aprovadas são apagadas no prazo de 30 dias. Pode pedir a qualquer momento para corrigir ou apagar a sua avaliação, por WhatsApp (+351 925 130 518) ou e-mail (ateliergraodemostarda176@gmail.com) — indique o nome e o produto avaliado.' },
      { title: 'Produtos mais vistos', text: 'Para mostrarmos o selo "Destaque" nos produtos mais procurados, contamos quantas vezes cada página de produto é aberta. Fica guardado apenas o total de visitas de cada produto por dia, sem nada que identifique quem visitou, e apagado ao fim de 30 dias. Para que a mesma pessoa não conte várias vezes, guardamos durante no máximo 24 horas um código calculado a partir do endereço IP da ligação (o IP em si não é guardado), na mesma base de dados das avaliações (Supabase, Suíça), com base no interesse legítimo do ateliê em saber que produtos interessam mais. Não são usados cookies para isto e, se recusar os não-essenciais no aviso de cookies, as suas visitas não são contadas.' },
      { id: 'cookies', title: 'Cookies e estatísticas de visitas', text: 'O site não usa cookies de publicidade nem ferramentas de terceiros como o Google Analytics. No seu navegador (localStorage) fica só o necessário para o site funcionar: o carrinho, os favoritos, a sua resposta ao aviso de cookies e, se entrar numa conta, o código da sessão. Se carregar em "Aceitar" no aviso de cookies, contamos também as visitas ao site, para sabermos como está a ser usado: que página foi aberta, de onde veio a visita (por exemplo Google, Instagram ou entrada direta — só o nome do site, nunca o endereço completo) e se é telemóvel, tablet ou computador. Fica guardado apenas o total de visitas por dia, sem nada que identifique quem visitou, durante no máximo 400 dias. Para contarmos quantas pessoas diferentes visitam o site em cada dia sem saber quem são, guardamos até ao fim desse dia um código calculado a partir do endereço IP da ligação e da data (o IP em si não é guardado), na mesma base de dados das avaliações (Supabase, Suíça). A base legal é o seu consentimento: se recusar, ou se não responder ao aviso, as suas visitas não entram nestas estatísticas. Para mudar a sua escolha, apague os dados deste site no seu navegador e o aviso volta a aparecer.' },
      { title: 'Quanto tempo guardamos', text: 'Os dados de encomendas e mensagens de contacto são guardados pelo ateliê pelo tempo necessário para cumprir obrigações legais e fiscais (normalmente até 10 anos, por exigência da lei portuguesa para documentos comerciais). Pode pedir a eliminação de dados que não estejam sujeitos a essa obrigação a qualquer momento.' },
      { title: 'Os seus direitos', text: 'Tem direito a aceder, retificar, apagar ou pedir a portabilidade dos seus dados pessoais, e a opor-se ao seu tratamento, nos termos do RGPD. Para exercer qualquer um destes direitos, contacte-nos pelos dados abaixo.' },
      { title: 'Responsável pelo tratamento', text: 'Atelier Grão de Mostarda — contacto: ateliergraodemostarda176@gmail.com ou WhatsApp +351 925 130 518. Se não ficar satisfeito com a nossa resposta, pode apresentar reclamação junto da Comissão Nacional de Proteção de Dados (CNPD).' },
    ],
  };

  /* Secções sobre as contas de cliente: o gerador só as acrescenta à
     Política de Privacidade com GDM.contaConfig.ativa = true (ver
     privacyContasExtra em tools/gerar-paginas.js). */
  const PRIVACY_CONTAS = {
    sections: [
      { id: 'contas', title: 'Contas de cliente (opcionais)', paragraphs: [
        'Não precisa de conta para comprar. Se decidir criar uma, guardamos: o seu e-mail; o nome, telefone e morada de entrega que escrever na área "A minha conta" ou no checkout (só se deixar marcada a opção "Guardar estes dados na minha conta"); o carrinho e os favoritos (só os códigos dos produtos e as quantidades); e o histórico das encomendas que enviar com sessão iniciada (número, artigos, valores e se seguiu por WhatsApp ou e-mail).',
        'Para que servem: manter o carrinho, os favoritos e a morada iguais em todos os seus dispositivos, preencher o checkout por si e mostrar-lhe as suas encomendas. A base legal é o seu pedido para criar e usar a conta (execução de contrato). O ateliê também vê as encomendas gravadas na conta (com o nome, o contacto e a morada de entrega), para as preparar e acompanhar, e pode anotar nelas o estado (por exemplo, paga ou enviada) e notas sobre o pagamento e o envio; essas anotações ficam só do lado do ateliê e são apagadas com a encomenda. O pagamento continua a ser combinado connosco pelo WhatsApp.',
        'Onde e até quando: no Supabase (Supabase Inc.), na mesma base de dados das avaliações, em Zurique (Suíça, país que a União Europeia reconhece como tendo proteção de dados adequada). Ficam guardados até apagar a conta. Cada pessoa só consegue ver e alterar os dados da sua própria conta.',
        'Entrada com e-mail: enviamos-lhe um código de uso único, sem passwords.',
        'Sessão no navegador: com sessão iniciada, o seu navegador guarda um código de sessão (localStorage), necessário para a conta funcionar — não é usado para mais nada. Ao terminar sessão é apagado, junto com o carrinho e os favoritos guardados nesse dispositivo.',
      ] },
      { id: 'apagar-conta', title: 'Como apagar a sua conta e os seus dados', paragraphs: [
        'Entre na sua conta (ícone de pessoa no topo do site), vá a "A minha conta" e escolha "Apagar a minha conta". A conta é apagada de imediato, junto com os dados de entrega, o carrinho, os favoritos e o histórico de encomendas guardados nela. Não dá para desfazer.',
        'Se não conseguir entrar, peça-nos para apagar a conta por WhatsApp (+351 925 130 518) ou e-mail (ateliergraodemostarda176@gmail.com), indicando o e-mail da conta. Apagamos tudo no prazo de 30 dias e confirmamos consigo.',
      ] },
    ],
  };

  // frase do IVA nos Termos — depende de LEGAL.iva (ver acima)
  let fraseIva = '';
  if (LEGAL.iva === true) fraseIva = ' Incluem IVA à taxa legal em vigor.';
  if (LEGAL.iva === false) fraseIva = ' IVA: isento ao abrigo do artigo 53.º do Código do IVA.';

  const TERMS = {
    updated: '2026-12-03',
    sections: [
      { title: 'O que vendemos', text: 'O Atelier Grão de Mostarda é um ateliê artesanal: cada peça é preparada por encomenda, uma de cada vez, depois de confirmado o pedido. Não temos stock de prateleira nem produção em série.' },
      { title: 'Como funciona a encomenda e o pagamento', text: 'O site não processa pagamentos automaticamente. Depois de enviar o pedido a partir do checkout (por WhatsApp ou e-mail), entramos em contacto diretamente consigo para confirmar o valor final e combinar o pagamento (MBWay ou transferência bancária). A produção só começa depois de o pagamento (ou sinal, em encomendas de maior valor) estar confirmado.' },
      { title: 'Prazos de produção e envio', text: 'A maioria das peças fica pronta em 3 a 7 dias úteis após confirmação do pagamento (reformas de Bíblia podem demorar até 10 dias úteis). O envio é feito pelos CTT, com prazo adicional de 3 a 5 dias úteis — ver detalhes em /envios.' },
      { title: 'Trocas, devoluções e direito de livre resolução', text: 'Pode desistir da compra no prazo de 14 dias a contar do dia em que recebe a encomenda, sem indicar o motivo (direito de livre resolução, Decreto-Lei n.º 24/2014). A exceção são peças feitas segundo indicações suas ou personalizadas a seu pedido. Todas as peças têm a garantia legal de 3 anos (Decreto-Lei n.º 84/2021). Como desistir, como devolver e o formulário de livre resolução estão na página Trocas & Devoluções.' },
      { title: 'Preços', text: 'Os preços apresentados no site estão em euros.' + fraseIva + ' O ateliê reserva-se o direito de atualizar preços a qualquer momento, sem efeito retroativo sobre encomendas já confirmadas.' },
      { title: 'Contacto', text: 'Para qualquer dúvida sobre estes termos, contacte-nos por WhatsApp (+351 925 130 518) ou e-mail (ateliergraodemostarda176@gmail.com).' },
    ],
  };

  /* TROCAS & DEVOLUÇÕES — o tools/gerar-paginas.js escreve-a em
     trocas.html (o formulário de livre resolução e a secção das
     reclamações são acrescentados pelo gerador). */
  const TROCAS = {
    updated: '2026-12-03',
    sections: [
      { id: 'desistir', title: 'Desistir da compra (14 dias)', paragraphs: [
        'Pode desistir da compra no prazo de 14 dias, sem indicar o motivo. Os 14 dias contam a partir do dia em que recebe a encomenda (se a encomenda chegar em várias partes, a partir do dia em que recebe a última).',
        'Para desistir, diga-nos dentro desse prazo, por e-mail (' + BRAND.email + ') ou WhatsApp (' + BRAND.whatsappDisplay + '). Pode usar o formulário de livre resolução que está mais abaixo, mas não é obrigatório: chega uma mensagem clara a dizer que quer desistir.',
        'Depois de nos avisar, tem 14 dias para nos devolver a peça. O custo do envio da devolução fica a seu cargo. A peça deve vir em bom estado: se tiver sido usada para além do necessário para a ver, podemos descontar essa perda de valor.',
        'Devolvemos todo o valor que pagou, incluindo os portes do Envio Normal, no prazo de 14 dias a contar do dia em que nos avisou. O reembolso é feito pelo mesmo meio de pagamento (MB WAY ou transferência), a não ser que combinemos outro. Podemos esperar até recebermos a peça, ou até nos mostrar o comprovativo de envio, para fazer o reembolso.',
      ] },
      { id: 'excecoes', title: 'Quando não pode desistir', paragraphs: [
        'Não há direito de desistência em peças feitas segundo indicações suas ou personalizadas a seu pedido, por exemplo com um nome ou um versículo combinado consigo (artigo 17.º do Decreto-Lei n.º 24/2014). Quando uma peça for deste tipo, dizemos-lhe antes de a fazer.',
        'Reforma de Bíblia: é um serviço, por isso os 14 dias contam a partir do dia em que a encomenda é confirmada. Só começamos o trabalho antes de acabarem os 14 dias se nos pedir. Nesse caso, se desistir a meio, paga apenas a parte já feita; depois de o serviço estar concluído, já não pode desistir.',
      ] },
      { id: 'defeitos', title: 'Peças com defeito', paragraphs: [
        'Todas as peças têm a garantia legal de 3 anos a contar da entrega (Decreto-Lei n.º 84/2021). Se a peça chegar com defeito ou estragada no transporte, ou se aparecer um defeito mais tarde, fale connosco e envie fotografias: reparamos, substituímos ou, se isso não for possível, devolvemos o dinheiro, sem custos para si.',
        'Se a peça chegar danificada, avise-nos o mais cedo possível, para podermos tratar do assunto com os CTT.',
      ] },
      { id: 'erro', title: 'Erro do ateliê', paragraphs: [
        'Se a peça entregue não corresponder ao que foi combinado no pedido (erro nosso), corrigimos ou refazemos sem custo.',
      ] },
      { id: 'apoio', title: 'Como pedir apoio', paragraphs: [
        'Escreva-nos por WhatsApp ou e-mail com o número da encomenda — respondemos o mais rápido possível para encontrar a melhor solução.',
      ] },
    ],
  };

  GDM.content = { BRAND, SHIPPING_INFO, NEWSLETTER, LEGAL, RAL, LIVRO_RECLAMACOES, PRIVACY_POLICY, PRIVACY_CONTAS, TERMS, TROCAS };
})(window.GDM = window.GDM || {});
