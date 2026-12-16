// =============================================================================
// Edge Function "publicar" — o botão Publicar do backoffice.
//
// POST { acao: "publicar" }  -> regista o pedido e pede ao GitHub para correr
//                               o workflow .github/workflows/publicar.yml
// POST { acao: "estado" }    -> há mudanças por publicar? e como correu a
//                               última publicação no GitHub?
//
// Segurança:
// - verify_jwt ligado: só chega aqui quem tem sessão no Supabase.
// - Quem é admin decide-o a BASE DE DADOS: as funções admin_publicacao_*
//   são chamadas com o token da própria pessoa e exigem e_admin()
//   (privado.admins + 2.º fator). Esta função não confia em mais nada.
// - O token do GitHub (GITHUB_PUBLICAR_TOKEN, nos segredos das Edge
//   Functions) nunca sai daqui. Deve ser "fine-grained", só para o repo
//   New_Grao, só com a permissão "Actions: Read and write".
// - Os erros do GitHub não são mostrados ao browser (só nos logs).
// Deploy: Supabase > Edge Functions, ou o MCP. Código-fonte: este ficheiro.
// =============================================================================

const REPO = "thigregoln-alt/New_Grao";
const WORKFLOW = "publicar.yml";
const ORIGENS = new Set([
  "https://graodemostardaegc.com",
  "https://www.graodemostardaegc.com",
  "https://thigregoln-alt.github.io",
  "http://127.0.0.1:5501",
  "http://localhost:5501",
]);

const MSG = {
  semAcesso: "Esta conta não tem acesso.",
  semToken: "O botão Publicar ainda não está configurado (falta o token do GitHub). Avise o Thiago.",
  github: "O GitHub não aceitou o pedido. Tente daqui a pouco; se continuar, avise o Thiago.",
  servidor: "O serviço está com problemas. Tente novamente mais tarde.",
  pedido: "Pedido inválido.",
};

function cabecalhosCors(origem: string | null): Record<string, string> {
  const h: Record<string, string> = {
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "600",
  };
  if (origem && ORIGENS.has(origem)) h["Access-Control-Allow-Origin"] = origem;
  return h;
}

function resposta(corpo: unknown, estado: number, origem: string | null): Response {
  return new Response(JSON.stringify(corpo), {
    status: estado,
    headers: { ...cabecalhosCors(origem), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

// Chama uma função admin_* com o token da pessoa -> { dados } ou { erro, estado }
async function rpc(nome: string, req: Request, corpo: Record<string, unknown> = {}) {
  const url = Deno.env.get("SUPABASE_URL")!;
  const r = await fetch(url + "/rest/v1/rpc/" + nome, {
    method: "POST",
    headers: {
      apikey: req.headers.get("apikey") ?? "",
      Authorization: req.headers.get("authorization") ?? "",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(corpo),
    signal: AbortSignal.timeout(10000),
  });
  const texto = await r.text();
  let dados: unknown = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
  if (r.ok) return { dados };
  const d = dados as { code?: string; message?: string } | null;
  if (r.status === 401 || r.status === 403 || d?.code === "42501") return { erro: MSG.semAcesso, estado: 403 };
  if (d?.code === "P0001" && typeof d.message === "string") return { erro: d.message.slice(0, 200), estado: 409 };
  console.error("rpc", nome, r.status, texto.slice(0, 300));
  return { erro: MSG.servidor, estado: 502 };
}

function github(caminho: string, opcoes: RequestInit = {}) {
  const token = Deno.env.get("GITHUB_PUBLICAR_TOKEN") ?? "";
  return fetch("https://api.github.com/repos/" + REPO + caminho, {
    ...opcoes,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "grao-de-mostarda-backoffice",
      ...(opcoes.body ? { "Content-Type": "application/json" } : {}),
    },
    signal: AbortSignal.timeout(10000),
  });
}

async function publicar(req: Request, origem: string | null) {
  if (!Deno.env.get("GITHUB_PUBLICAR_TOKEN")) {
    // confirmar primeiro que é admin, para não dizer nada a quem não é
    const ver = await rpc("admin_publicacao_estado", req);
    if (ver.erro) return resposta({ erro: ver.erro }, ver.estado ?? 403, origem);
    return resposta({ erro: MSG.semToken }, 503, origem);
  }

  const pedido = await rpc("admin_publicacao_pedir", req);
  if (pedido.erro) return resposta({ erro: pedido.erro }, pedido.estado ?? 403, origem);
  const id = Number(pedido.dados);
  if (!Number.isInteger(id) || id <= 0) return resposta({ erro: MSG.servidor }, 502, origem);

  let ok = false;
  let detalhe = "";
  try {
    const r = await github("/actions/workflows/" + WORKFLOW + "/dispatches", {
      method: "POST",
      body: JSON.stringify({ ref: "main", inputs: { pedido: String(id) } }),
    });
    ok = r.status >= 200 && r.status < 300;
    if (!ok) {
      detalhe = "GitHub HTTP " + r.status;
      console.error("github dispatch", r.status, (await r.text()).slice(0, 300));
    }
  } catch (e) {
    detalhe = "GitHub sem resposta";
    console.error("github dispatch", String(e));
  }

  await rpc("admin_publicacao_marcar", req, { pedido: id, novo_estado: ok ? "enviada" : "erro", texto: detalhe });
  if (!ok) return resposta({ erro: MSG.github }, 502, origem);
  return resposta({ ok: true, pedido: id }, 200, origem);
}

async function estado(req: Request, origem: string | null) {
  const bd = await rpc("admin_publicacao_estado", req);
  if (bd.erro) return resposta({ erro: bd.erro }, bd.estado ?? 403, origem);

  let execucao: Record<string, unknown> | null = null;
  if (Deno.env.get("GITHUB_PUBLICAR_TOKEN")) {
    try {
      const r = await github("/actions/workflows/" + WORKFLOW + "/runs?per_page=1&event=workflow_dispatch");
      if (r.ok) {
        const j = await r.json();
        const run = Array.isArray(j?.workflow_runs) ? j.workflow_runs[0] : null;
        if (run) {
          execucao = {
            estado: String(run.status ?? ""),          // queued | in_progress | completed
            resultado: String(run.conclusion ?? ""),   // success | failure | cancelled | ""
            criada_em: String(run.created_at ?? ""),
          };
        }
      } else {
        console.error("github runs", r.status);
      }
    } catch (e) {
      console.error("github runs", String(e));
    }
  }
  return resposta({ bd: bd.dados, github: execucao, configurado: !!Deno.env.get("GITHUB_PUBLICAR_TOKEN") }, 200, origem);
}

Deno.serve(async (req: Request) => {
  const origem = req.headers.get("origin");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cabecalhosCors(origem) });
  if (req.method !== "POST") return resposta({ erro: MSG.pedido }, 405, origem);

  let corpo: { acao?: unknown } = {};
  try {
    const texto = await req.text();
    if (texto.length > 1000) return resposta({ erro: MSG.pedido }, 413, origem);
    corpo = texto ? JSON.parse(texto) : {};
  } catch {
    return resposta({ erro: MSG.pedido }, 400, origem);
  }

  try {
    if (corpo.acao === "publicar") return await publicar(req, origem);
    if (corpo.acao === "estado") return await estado(req, origem);
    return resposta({ erro: MSG.pedido }, 400, origem);
  } catch (e) {
    console.error("publicar", String(e));
    return resposta({ erro: MSG.servidor }, 500, origem);
  }
});
