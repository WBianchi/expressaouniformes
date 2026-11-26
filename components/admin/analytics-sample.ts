// Dados de exemplo para conferir a tela de Analytics sem banco (pré-visualização).
// NÃO usar no painel de produção: os números são inventados, só coerentes entre si.
import { EMPTY_TOTALS, FUNNEL_STEPS, RANGES, type AnalyticsReport, type AnalyticsTotals, type RangeKey } from "@/lib/analytics";

/** Gerador pseudoaleatório com semente fixa: a mesma pré-visualização mostra sempre os mesmos números. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Parte de um total distribuída por pesos (a soma bate com o total). */
function split(total: number, weights: number[]) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = weights.map((w) => Math.floor((total * w) / sum));
  out[0] += total - out.reduce((a, b) => a + b, 0);
  return out;
}

function totalsFrom(t: { visitors: number; sessions: number; pageviews: number }, r: () => number): AnalyticsTotals {
  const leads = Math.round(t.sessions * (0.018 + r() * 0.01));
  const purchases = Math.round(t.sessions * (0.006 + r() * 0.005));
  const addToCart = Math.round(t.sessions * (0.05 + r() * 0.02));
  const avgTimeOnPageMs = Math.round(52_000 + r() * 30_000);
  const pagesPerSession = t.sessions ? t.pageviews / t.sessions : 0;
  return {
    ...EMPTY_TOTALS,
    ...t,
    avgTimeOnPageMs,
    avgSessionMs: Math.round(avgTimeOnPageMs * pagesPerSession),
    bounceRate: 0.36 + r() * 0.12,
    avgScrollPct: 52 + r() * 14,
    pagesPerSession,
    clicks: Math.round(t.sessions * 0.42),
    whatsappClicks: Math.round(t.sessions * (0.05 + r() * 0.025)),
    leads,
    addToCart,
    checkouts: Math.round(addToCart * 0.45),
    purchases,
    revenue: Math.round(purchases * (780 + r() * 520) * 100) / 100,
    conversionRate: t.sessions ? (leads + purchases) / t.sessions : 0,
  };
}

export function sampleReport(range: RangeKey): AnalyticsReport {
  const days = RANGES[range];
  const r = rng(days * 7919);
  const now = new Date();
  const hourly = range === "1d";

  // Visitas por dia (ou por hora), com movimento maior em dia útil e no horário comercial.
  const hourWeight = [1, 0.5, 0.3, 0.2, 0.2, 0.4, 1, 2.2, 4, 5.5, 6.5, 6.8, 5.6, 6, 6.6, 6.4, 6, 5.2, 4.4, 4.6, 5.2, 4.8, 3.4, 2];
  const timeseries: AnalyticsReport["timeseries"] = [];
  const count = hourly ? 24 : days;
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(now);
    if (hourly) d.setHours(now.getHours() - i, 0, 0, 0);
    else d.setDate(now.getDate() - i);
    const weekday = d.getDay();
    const base = hourly ? (hourWeight[d.getHours()] / 4.2) * 2.4 : weekday === 0 ? 30 : weekday === 6 ? 38 : 52 + (days - i) * 0.12;
    const visitors = Math.max(hourly ? 0 : 22, Math.round(base * (0.8 + r() * 0.45) + (hourly ? 0 : r() * 14)));
    const sessions = Math.round(visitors * (1.12 + r() * 0.1));
    const pageviews = Math.round(sessions * (2.6 + r() * 0.8));
    timeseries.push({
      bucket: hourly ? `${dayKey(d)}T${pad(d.getHours())}` : dayKey(d),
      label: hourly ? `${d.getHours()}h` : `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`,
      visitors,
      sessions,
      pageviews,
    });
  }

  const sumVisitors = timeseries.reduce((a, b) => a + b.visitors, 0);
  // Quem volta em outro dia não conta duas vezes como visitante.
  const visitors = hourly ? sumVisitors : Math.round(sumVisitors * (days > 7 ? 0.82 : 0.9));
  const sessions = timeseries.reduce((a, b) => a + b.sessions, 0);
  const pageviews = timeseries.reduce((a, b) => a + b.pageviews, 0);
  const totals = totalsFrom({ visitors, sessions, pageviews }, r);
  const factor = 0.84 + r() * 0.2;
  const previous = totalsFrom(
    { visitors: Math.round(visitors * factor), sessions: Math.round(sessions * factor), pageviews: Math.round(pageviews * factor * 0.96) },
    r,
  );

  const pages: [string, string, number][] = [
    ["/", "Expressão Uniformes | Uniformes personalizados", 30],
    ["/loja", "Loja | Expressão Uniformes", 18],
    ["/produto/camiseta-malha-pv", "Camiseta Malha PV | Expressão Uniformes", 14],
    ["/produto/camiseta-malha-pv/simulador", "Simulador · Camiseta Malha PV", 9],
    ["/produto/polo-piquet", "Camisa Polo Piquet | Expressão Uniformes", 8],
    ["/produto/jaleco-gabardine", "Jaleco Gabardine | Expressão Uniformes", 6],
    ["/uniformes-para-empresas", "Uniformes para empresas | Expressão Uniformes", 5],
    ["/carrinho", "Carrinho | Expressão Uniformes", 4],
    ["/checkout", "Finalizar compra | Expressão Uniformes", 3],
    ["/produto/calca-brim", "Calça Brim | Expressão Uniformes", 3],
  ];
  const pv = split(pageviews, pages.map((p) => p[2]));
  const topPages = pages.map(([path, title], i) => ({
    path,
    title,
    pageviews: pv[i],
    visitors: Math.round(pv[i] * (0.62 + r() * 0.2)),
    avgTimeMs: Math.round((path.includes("simulador") ? 140_000 : path === "/checkout" ? 110_000 : 35_000) + r() * 50_000),
    avgScrollPct: Math.round(path.includes("simulador") ? 38 + r() * 15 : 45 + r() * 40),
    exitRate: path === "/checkout" ? 0.22 : 0.18 + r() * 0.35,
  }));

  const entrySplit = split(sessions, [46, 14, 18, 3, 8, 4, 7]);
  const entryPages = ["/", "/loja", "/produto/camiseta-malha-pv", "/produto/camiseta-malha-pv/simulador", "/produto/polo-piquet", "/produto/jaleco-gabardine", "/uniformes-para-empresas"].map(
    (path, i) => ({ path, sessions: entrySplit[i], bounceRate: 0.25 + r() * 0.35 }),
  );

  const srcDefs: [string, string, number][] = [
    ["google", "cpc", 30],
    ["google", "organic", 22],
    ["direto", "(nenhum)", 18],
    ["meta", "paid", 14],
    ["instagram", "social", 10],
    ["whatsapp", "social", 4],
    ["facebook", "social", 2],
  ];
  const srcSessions = split(sessions, srcDefs.map((s) => s[2]));
  const sources = srcDefs.map(([source, medium], i) => ({
    source,
    medium,
    sessions: srcSessions[i],
    visitors: Math.round(srcSessions[i] * 0.86),
    conversions: Math.round(srcSessions[i] * (medium === "cpc" ? 0.035 : medium === "paid" ? 0.025 : 0.018) * (0.7 + r() * 0.6)),
  }));

  const campaigns = [
    { campaign: "uniformes-empresas-pesquisa", source: "google", medium: "cpc", share: 0.6 },
    { campaign: "camiseta-pv-remarketing", source: "meta", medium: "paid", share: 0.55 },
    { campaign: "black-friday-2026", source: "meta", medium: "paid", share: 0.45 },
    { campaign: "jaleco-saude", source: "google", medium: "cpc", share: 0.4 },
  ].map(({ campaign, source, medium, share }) => {
    const s = Math.round((sources.find((x) => x.source === source && x.medium === medium)?.sessions ?? 0) * share * 0.7);
    const purchases = Math.round(s * 0.012 * (0.6 + r()));
    return { campaign, source, medium, sessions: s, leads: Math.round(s * 0.03 * (0.6 + r())), purchases, revenue: Math.round(purchases * (700 + r() * 700) * 100) / 100 };
  });

  const devSplit = split(sessions, [71, 26, 3]);
  const devices = ["celular", "computador", "tablet"].map((name, i) => ({ name, sessions: devSplit[i] }));
  const brSplit = split(sessions, [52, 21, 9, 8, 5, 3, 2]);
  const browsers = ["Chrome", "Safari", "Instagram", "Samsung Internet", "Facebook", "Edge", "Firefox"].map((name, i) => ({ name, sessions: brSplit[i] }));
  const osSplit = split(sessions, [58, 24, 15, 3]);
  const os = ["Android", "iOS", "Windows", "macOS"].map((name, i) => ({ name, sessions: osSplit[i] }));
  const locDefs: [string, string, number][] = [
    ["SP", "São Paulo", 24],
    ["SP", "Campinas", 9],
    ["SP", "Guarulhos", 6],
    ["RJ", "Rio de Janeiro", 10],
    ["MG", "Belo Horizonte", 8],
    ["PR", "Curitiba", 5],
    ["SP", "Santo André", 4],
    ["GO", "Goiânia", 3],
  ];
  const locSplit = split(Math.round(sessions * 0.9), locDefs.map((l) => l[2]));
  const locations = locDefs.map(([region, city], i) => ({ region, city, sessions: locSplit[i] }));

  const clicks: AnalyticsReport["clicks"] = [
    { name: "whatsapp_click", label: "Falar no WhatsApp", target: "wa.me/5511999999999", count: Math.round(totals.whatsappClicks * 0.62), visitors: 0 },
    { name: "whatsapp_click", label: "Botão flutuante", target: "wa.me/5511999999999", count: Math.round(totals.whatsappClicks * 0.38), visitors: 0 },
    { name: "cta_click", label: "Simular com a minha logo", target: "/produto/camiseta-malha-pv/simulador", count: Math.round(sessions * 0.09), visitors: 0 },
    { name: "cta_click", label: "Solicitar orçamento", target: "/orcamento", count: Math.round(sessions * 0.05), visitors: 0 },
    { name: "cta_click", label: "Comprar agora", target: "/carrinho", count: Math.round(sessions * 0.04), visitors: 0 },
    { name: "phone_click", label: "(11) 4000-0000", target: "tel:+551140000000", count: Math.round(sessions * 0.008), visitors: 0 },
    { name: "email_click", label: "contato@expressaouniformes.com.br", target: "mailto:contato@expressaouniformes.com.br", count: Math.round(sessions * 0.004), visitors: 0 },
    { name: "outbound_click", label: "Instagram", target: "instagram.com/expressaouniformes", count: Math.round(sessions * 0.01), visitors: 0 },
    { name: "click", label: "Ver tabela de medidas", target: "", count: Math.round(sessions * 0.03), visitors: 0 },
  ].map((c) => ({ ...c, name: c.name as AnalyticsReport["clicks"][number]["name"], visitors: Math.max(1, Math.round(c.count * 0.82)) }));

  const simulatorOpen = Math.round(sessions * 0.11);
  const funnelCount: Record<AnalyticsReport["funnel"][number]["step"], number> = {
    visit: sessions,
    product: Math.round(sessions * 0.46),
    simulator: simulatorOpen,
    cart: totals.addToCart,
    checkout: totals.checkouts,
    purchase: totals.purchases,
    lead: totals.leads,
  };
  const funnel = FUNNEL_STEPS.map(({ step, label }) => ({ step, label, sessions: funnelCount[step] }));

  const ev = (name: AnalyticsReport["events"][number]["name"], count: number, value = 0) => ({ name, count, visitors: Math.max(1, Math.round(count * 0.85)), value });
  const events: AnalyticsReport["events"] = [
    ev("simulator_open", simulatorOpen),
    ev("color_select", Math.round(simulatorOpen * 1.8)),
    ev("logo_upload", Math.round(simulatorOpen * 0.32)),
    ev("qualify_start", Math.round(totals.leads * 1.7)),
    ev("lead_submit", totals.leads),
    ev("add_to_cart", totals.addToCart, Math.round(totals.addToCart * 640)),
    ev("checkout_start", totals.checkouts, Math.round(totals.checkouts * 720)),
    ev("purchase", totals.purchases, totals.revenue),
    ev("search", Math.round(sessions * 0.04)),
    ev("favorite_add", Math.round(sessions * 0.015)),
  ].sort((a, b) => b.count - a.count);

  const scrollDepth: AnalyticsReport["scrollDepth"] = [
    { pct: 25, pageviews: Math.round(pageviews * 0.84) },
    { pct: 50, pageviews: Math.round(pageviews * 0.61) },
    { pct: 75, pageviews: Math.round(pageviews * 0.38) },
    { pct: 100, pageviews: Math.round(pageviews * 0.19) },
  ];

  const hours = split(sessions, hourWeight);
  const weekdays = split(sessions, [9, 16, 17, 16, 16, 15, 11]);

  const from = new Date(now);
  if (hourly) from.setHours(now.getHours() - 24);
  else from.setDate(now.getDate() - days);

  return {
    range: { key: range, from: from.toISOString(), to: now.toISOString(), days },
    totals,
    previous,
    timeseries,
    topPages,
    entryPages,
    sources,
    campaigns,
    devices,
    browsers,
    os,
    locations,
    clicks,
    events,
    funnel,
    scrollDepth,
    hours,
    weekdays,
    realtime: {
      visitors: 3,
      pages: [
        { path: "/produto/camiseta-malha-pv/simulador", visitors: 1 },
        { path: "/loja", visitors: 1 },
        { path: "/", visitors: 1 },
      ],
    },
    ready: true,
  };
}
