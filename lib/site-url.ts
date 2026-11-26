// Endereço público da loja (canonical, Open Graph, sitemap, dados estruturados).
// NEXT_PUBLIC_SITE_URL na Vercel deve ser https://loja.expressaouniformes.com.br; o vercel.app
// antigo é ignorado aqui para não voltar a aparecer como endereço oficial.
const DEFAULT_SITE = "https://loja.expressaouniformes.com.br";

function resolve(raw: string | undefined) {
  const url = (raw ?? "").trim().replace(/\/+$/, "");
  if (!url || /\.vercel\.app$/i.test(url)) return process.env.NODE_ENV === "production" ? DEFAULT_SITE : url || "http://localhost:3000";
  return url;
}

export const SITE_URL = resolve(process.env.NEXT_PUBLIC_SITE_URL);
