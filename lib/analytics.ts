// Analytics próprio da loja: contrato comum entre o rastreador (navegador), a rota que grava
// (/api/analytics) e o painel (Analytics). Funções puras, testáveis com node:test.
// Sem IP e sem dados pessoais: visitante = id aleatório do navegador; local = cabeçalho da Vercel.
import { z } from "zod";

/** Sessão termina depois de 30 min sem atividade. */
export const SESSION_IDLE_MS = 30 * 60_000;
/** Página que ficou menos que isso na tela, numa sessão de uma página só, conta como rejeição. */
export const BOUNCE_MS = 10_000;
/** Teto de tempo por página (aba esquecida aberta não distorce a média). */
export const MAX_ENGAGE_MS = 30 * 60_000;
/** Janela do "agora no site". */
export const REALTIME_MS = 5 * 60_000;
/** Fuso dos gráficos por dia/hora. */
export const TIMEZONE = "America/Sao_Paulo";

/**
 * Nomes canônicos de cliques e eventos. O painel mostra o rótulo; o funil usa os eventos.
 * Cliques com nome vazio viram "click" genérico (botão/link sem data-track).
 */
export const EVENT_NAMES = {
  // cliques
  whatsapp_click: "Clique no WhatsApp",
  phone_click: "Clique no telefone",
  email_click: "Clique no e-mail",
  outbound_click: "Link para outro site",
  cta_click: "Botão de ação",
  click: "Outro clique",
  // eventos do funil e de uso
  qualify_start: "Começou o questionário",
  lead_submit: "Enviou o questionário (lead)",
  simulator_open: "Abriu o simulador",
  logo_upload: "Enviou a logo",
  add_to_cart: "Adicionou ao carrinho",
  checkout_start: "Começou o checkout",
  purchase: "Pedido finalizado no site",
  quote_submit: "Enviou orçamento (Monte seu pedido)",
  search: "Busca na loja",
  favorite_add: "Favoritou produto",
  color_select: "Trocou a cor do produto",
} as const;
export type EventName = keyof typeof EVENT_NAMES;
const eventNames = Object.keys(EVENT_NAMES) as [EventName, ...EventName[]];

/* ---------------- o que o navegador envia ---------------- */

const str = (max: number) => z.string().max(max * 4).transform((s) => s.slice(0, max));
const id = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

const base = {
  pv: id,
  path: str(300),
  /** milissegundos desde 1970 no navegador (o servidor usa a própria hora se vier absurda) */
  at: z.number().int().optional(),
};

export const clientEventSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("pageview"), ...base, title: str(200).default(""), ref: str(500).default(""), sw: z.number().int().min(0).max(20000).optional() }),
  z.object({ t: z.literal("engage"), ...base, ms: z.number().int().min(0).max(24 * 3600_000), scroll: z.number().int().min(0).max(100) }),
  z.object({ t: z.literal("click"), ...base, name: z.enum(eventNames).default("click"), label: str(120).default(""), href: str(500).default("") }),
  z.object({
    t: z.literal("event"),
    ...base,
    name: z.enum(eventNames),
    value: z.number().finite().min(0).max(10_000_000).optional(),
    props: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
  }),
]);
export type ClientEvent = z.infer<typeof clientEventSchema>;
export type ClientEventInput = z.input<typeof clientEventSchema>;

/** Origem da sessão: guardada no primeiro pageview da sessão e repetida em todos os envios. */
export const attributionSchema = z.object({
  ref: str(500).default(""),
  source: str(100).default(""),
  medium: str(100).default(""),
  campaign: str(150).default(""),
  content: str(150).default(""),
  term: str(150).default(""),
});
export type Attribution = z.infer<typeof attributionSchema>;

/** Corpo do POST /api/analytics (enviado por sendBeacon ou fetch keepalive). */
export const batchSchema = z.object({
  v: z.literal(1),
  vid: id,
  sid: id,
  attr: attributionSchema,
  events: z.array(clientEventSchema).min(1).max(50),
});
export type AnalyticsBatch = z.infer<typeof batchSchema>;
export type AnalyticsBatchInput = z.input<typeof batchSchema>;

/* ---------------- classificação (servidor e testes) ---------------- */

/** Robôs, pré-carregadores e ferramentas de teste: não contam. */
export function isBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|slurp|facebookexternalhit|meta-externalagent|whatsapp|telegram|preview|headless|lighthouse|pagespeed|gtmetrix|pingdom|uptime|monitor|curl|wget|python|axios|node-fetch|go-http|java\/|vercel-screenshot|playwright|puppeteer/i.test(
    userAgent,
  );
}

export type DeviceInfo = { device: "celular" | "tablet" | "computador"; browser: string; os: string };

export function parseUserAgent(ua: string): DeviceInfo {
  const os = /windows/i.test(ua)
    ? "Windows"
    : /iphone|ipad|ipod/i.test(ua)
      ? "iOS"
      : /android/i.test(ua)
        ? "Android"
        : /mac os x|macintosh/i.test(ua)
          ? "macOS"
          : /cros/i.test(ua)
            ? "ChromeOS"
            : /linux/i.test(ua)
              ? "Linux"
              : "Outro";
  const browser = /edg\//i.test(ua)
    ? "Edge"
    : /opr\/|opera/i.test(ua)
      ? "Opera"
      : /samsungbrowser/i.test(ua)
        ? "Samsung Internet"
        : /instagram/i.test(ua)
          ? "Instagram"
          : /fban|fbav|fb_iab/i.test(ua)
            ? "Facebook"
            : /firefox|fxios/i.test(ua)
              ? "Firefox"
              : /chrome|crios/i.test(ua)
                ? "Chrome"
                : /safari/i.test(ua)
                  ? "Safari"
                  : "Outro";
  const device = /ipad|tablet/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua)) ? "tablet" : /mobi|iphone|ipod|android/i.test(ua) ? "celular" : "computador";
  return { device, browser, os };
}

/**
 * Origem legível de uma sessão: UTM manda; sem UTM, o clique de anúncio (gclid/fbclid);
 * sem nada, o site de onde veio; sem site, "direto".
 */
export function classifySource(input: {
  referrer: string;
  utmSource?: string | null;
  utmMedium?: string | null;
  gclid?: boolean;
  fbclid?: boolean;
  ownHost?: string;
}): { source: string; medium: string } {
  const utmSource = (input.utmSource ?? "").trim().toLowerCase();
  const utmMedium = (input.utmMedium ?? "").trim().toLowerCase();
  if (utmSource) return { source: utmSource, medium: utmMedium || "(sem medium)" };
  if (input.gclid) return { source: "google", medium: "cpc" };
  if (input.fbclid) return { source: "meta", medium: "paid" };
  let host = "";
  try {
    host = input.referrer ? new URL(input.referrer).hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch {
    host = "";
  }
  if (!host || (input.ownHost && host === input.ownHost.replace(/^www\./, "").toLowerCase())) return { source: "direto", medium: "(nenhum)" };
  if (/(^|\.)google\./.test(host)) return { source: "google", medium: "organic" };
  if (/(^|\.)bing\.com$|duckduckgo|yahoo\./.test(host)) return { source: host.split(".")[0], medium: "organic" };
  if (/instagram\.com$/.test(host)) return { source: "instagram", medium: "social" };
  if (/(facebook|fb)\.com$|^l\.facebook\.com$|^m\.facebook\.com$/.test(host)) return { source: "facebook", medium: "social" };
  if (/whatsapp|wa\.me/.test(host)) return { source: "whatsapp", medium: "social" };
  if (/youtube\.com$|youtu\.be$/.test(host)) return { source: "youtube", medium: "social" };
  if (/tiktok\.com$/.test(host)) return { source: "tiktok", medium: "social" };
  if (/linkedin\.com$|lnkd\.in$/.test(host)) return { source: "linkedin", medium: "social" };
  if (/expressaouniformes\.com\.br$/.test(host)) return { source: "site antigo", medium: "referral" };
  return { source: host, medium: "referral" };
}

/** Caminho sem query/hash e sem barra final, para agrupar páginas (ex.: /produto/x?cor=y → /produto/x). */
export function normalizePath(path: string): string {
  const p = (path || "/").split(/[?#]/)[0].replace(/\/{2,}/g, "/");
  return p.length > 1 ? p.replace(/\/+$/, "") : "/";
}

/* ---------------- o que o painel recebe ---------------- */

export const RANGES = { "1d": 1, "7d": 7, "30d": 30, "90d": 90 } as const;
export type RangeKey = keyof typeof RANGES;

export type AnalyticsTotals = {
  visitors: number;
  sessions: number;
  pageviews: number;
  /** tempo médio de uma sessão (soma do tempo visível das páginas), ms */
  avgSessionMs: number;
  /** tempo médio visível por página vista, ms */
  avgTimeOnPageMs: number;
  /** 0–1: sessões de uma página só com menos de BOUNCE_MS e sem evento do funil */
  bounceRate: number;
  /** rolagem máxima média por página vista, 0–100 */
  avgScrollPct: number;
  pagesPerSession: number;
  clicks: number;
  whatsappClicks: number;
  leads: number;
  addToCart: number;
  checkouts: number;
  purchases: number;
  revenue: number;
  /** 0–1: sessões com lead ou compra */
  conversionRate: number;
};

export type AnalyticsReport = {
  range: { key: RangeKey; from: string; to: string; days: number };
  totals: AnalyticsTotals;
  /** mesmo período imediatamente anterior, para mostrar a variação */
  previous: AnalyticsTotals;
  /** por dia (ou por hora quando o período é 1 dia), no fuso de São Paulo */
  timeseries: { bucket: string; label: string; visitors: number; sessions: number; pageviews: number }[];
  topPages: { path: string; title: string; pageviews: number; visitors: number; avgTimeMs: number; avgScrollPct: number; exitRate: number }[];
  entryPages: { path: string; sessions: number; bounceRate: number }[];
  sources: { source: string; medium: string; sessions: number; visitors: number; conversions: number }[];
  campaigns: { campaign: string; source: string; medium: string; sessions: number; leads: number; purchases: number; revenue: number }[];
  devices: { name: string; sessions: number }[];
  browsers: { name: string; sessions: number }[];
  os: { name: string; sessions: number }[];
  locations: { region: string; city: string; sessions: number }[];
  /** cliques agrupados por nome + rótulo + destino */
  clicks: { name: EventName; label: string; target: string; count: number; visitors: number }[];
  events: { name: EventName; count: number; visitors: number; value: number }[];
  /** sessões que chegaram em cada passo (contagem independente por passo) */
  funnel: { step: "visit" | "product" | "simulator" | "cart" | "checkout" | "purchase" | "lead"; label: string; sessions: number }[];
  /** páginas vistas que rolaram pelo menos 25/50/75/100% */
  scrollDepth: { pct: 25 | 50 | 75 | 100; pageviews: number }[];
  /** sessões por hora do dia (0–23, São Paulo) */
  hours: number[];
  /** sessões por dia da semana (0 = domingo) */
  weekdays: number[];
  realtime: { visitors: number; pages: { path: string; visitors: number }[] };
  /** false quando não há banco ou a tabela ainda não foi criada */
  ready: boolean;
};

export const EMPTY_TOTALS: AnalyticsTotals = {
  visitors: 0,
  sessions: 0,
  pageviews: 0,
  avgSessionMs: 0,
  avgTimeOnPageMs: 0,
  bounceRate: 0,
  avgScrollPct: 0,
  pagesPerSession: 0,
  clicks: 0,
  whatsappClicks: 0,
  leads: 0,
  addToCart: 0,
  checkouts: 0,
  purchases: 0,
  revenue: 0,
  conversionRate: 0,
};

/** Rótulos dos passos do funil, na ordem. */
export const FUNNEL_STEPS: { step: AnalyticsReport["funnel"][number]["step"]; label: string }[] = [
  { step: "visit", label: "Visitou o site" },
  { step: "product", label: "Viu um produto" },
  { step: "simulator", label: "Abriu o simulador" },
  { step: "cart", label: "Adicionou ao carrinho" },
  { step: "checkout", label: "Começou o checkout" },
  { step: "purchase", label: "Finalizou o pedido" },
  { step: "lead", label: "Deixou contato (questionário)" },
];

/** Variação entre dois números (null quando não há base para comparar). */
export function delta(current: number, previous: number): number | null {
  if (!previous) return current ? null : 0;
  return (current - previous) / previous;
}
