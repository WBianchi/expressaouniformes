import { test } from "node:test";
import assert from "node:assert/strict";
import { batchSchema, classifySource, delta, EMPTY_TOTALS, FUNNEL_STEPS, isBot, normalizePath, parseUserAgent } from "../lib/analytics.ts";
import {
  bucketKey,
  bucketLabel,
  buildFunnel,
  emptyReport,
  fillHoursWeekdays,
  fillTimeseries,
  num,
  orUnknown,
  rate,
  reportWindow,
  toTotals,
  zonedParts,
  zonedToUtc,
} from "../lib/analytics-report.ts";

const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  androidPhone: "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  androidTablet: "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
  instagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 307.0.0.34.111 (iPhone14,5; iOS 17_1; pt_BR)",
};

test("robôs e ferramentas não contam; navegadores contam", () => {
  assert.equal(isBot(""), true);
  assert.equal(isBot(null), true);
  assert.equal(isBot("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), true);
  assert.equal(isBot("facebookexternalhit/1.1"), true);
  assert.equal(isBot("WhatsApp/2.23.20.0"), true);
  assert.equal(isBot("curl/8.4.0"), true);
  assert.equal(isBot("Mozilla/5.0 HeadlessChrome/120.0"), true);
  assert.equal(isBot(UA.iphone), false);
  assert.equal(isBot(UA.windowsChrome), false);
  assert.equal(isBot(UA.instagram), false);
});

test("aparelho, navegador e sistema pelo user-agent", () => {
  assert.deepEqual(parseUserAgent(UA.iphone), { device: "celular", browser: "Safari", os: "iOS" });
  assert.deepEqual(parseUserAgent(UA.androidPhone), { device: "celular", browser: "Chrome", os: "Android" });
  assert.deepEqual(parseUserAgent(UA.androidTablet), { device: "tablet", browser: "Chrome", os: "Android" });
  assert.deepEqual(parseUserAgent(UA.windowsChrome), { device: "computador", browser: "Chrome", os: "Windows" });
  assert.deepEqual(parseUserAgent(UA.edge), { device: "computador", browser: "Edge", os: "Windows" });
  assert.deepEqual(parseUserAgent(UA.instagram), { device: "celular", browser: "Instagram", os: "iOS" });
});

test("origem da sessão: UTM > clique de anúncio > site de origem > direto", () => {
  assert.deepEqual(classifySource({ referrer: "https://www.google.com/", utmSource: "Meta", utmMedium: "CPC" }), { source: "meta", medium: "cpc" });
  assert.deepEqual(classifySource({ referrer: "", utmSource: "newsletter" }), { source: "newsletter", medium: "(sem medium)" });
  assert.deepEqual(classifySource({ referrer: "https://www.google.com/", gclid: true }), { source: "google", medium: "cpc" });
  assert.deepEqual(classifySource({ referrer: "", fbclid: true }), { source: "meta", medium: "paid" });
  assert.deepEqual(classifySource({ referrer: "https://www.google.com.br/search?q=uniforme" }), { source: "google", medium: "organic" });
  assert.deepEqual(classifySource({ referrer: "https://l.instagram.com/?u=x" }), { source: "instagram", medium: "social" });
  assert.deepEqual(classifySource({ referrer: "" }), { source: "direto", medium: "(nenhum)" });
  assert.deepEqual(classifySource({ referrer: "nao-e-url" }), { source: "direto", medium: "(nenhum)" });
  assert.deepEqual(classifySource({ referrer: "https://www.loja.exemplo.com.br/produto/x", ownHost: "loja.exemplo.com.br" }), { source: "direto", medium: "(nenhum)" });
  assert.deepEqual(classifySource({ referrer: "https://blog.exemplo.com/post" }), { source: "blog.exemplo.com", medium: "referral" });
});

test("caminho normalizado agrupa a mesma página", () => {
  assert.equal(normalizePath("/produto/x?cor=azul"), "/produto/x");
  assert.equal(normalizePath("/produto/x/#fotos"), "/produto/x");
  assert.equal(normalizePath("//lp//uniforme//"), "/lp/uniforme");
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath(""), "/");
  assert.equal(normalizePath("/?utm_source=x"), "/");
});

const validBatch = () => ({
  v: 1,
  vid: "visitor_abc123",
  sid: "session_abc123",
  attr: { ref: "https://www.google.com/" },
  events: [
    { t: "pageview", pv: "pageview_001", path: "/produto/x" },
    { t: "engage", pv: "pageview_001", path: "/produto/x", ms: 12000, scroll: 80 },
    { t: "click", pv: "pageview_001", path: "/produto/x", name: "whatsapp_click", label: "Fale conosco" },
    { t: "event", pv: "pageview_001", path: "/produto/x", name: "purchase", value: 199.9, props: { pedido: "A1", itens: 2 } },
  ],
});

test("lote do rastreador: aceita o válido e completa os padrões", () => {
  const r = batchSchema.safeParse(validBatch());
  assert.equal(r.success, true);
  if (!r.success) return;
  assert.equal(r.data.attr.source, "");
  const pv = r.data.events[0];
  assert.equal(pv.t === "pageview" && pv.title, "");
  const click = r.data.events[2];
  assert.equal(click.t === "click" && click.href, "");
});

test("lote do rastreador: recusa id inválido, evento desconhecido e mais de 50 eventos", () => {
  assert.equal(batchSchema.safeParse({ ...validBatch(), vid: "curto" }).success, false);
  assert.equal(batchSchema.safeParse({ ...validBatch(), sid: "tem espaço no id" }).success, false);
  assert.equal(batchSchema.safeParse({ ...validBatch(), v: 2 }).success, false);
  assert.equal(batchSchema.safeParse({ ...validBatch(), events: [] }).success, false);
  assert.equal(batchSchema.safeParse({ ...validBatch(), events: [{ t: "event", pv: "pageview_001", path: "/", name: "inventado" }] }).success, false);
  const many = Array.from({ length: 51 }, () => ({ t: "pageview", pv: "pageview_001", path: "/" }));
  assert.equal(batchSchema.safeParse({ ...validBatch(), events: many }).success, false);
  assert.equal(batchSchema.safeParse({ ...validBatch(), events: many.slice(0, 50) }).success, true);
});

test("variação entre períodos", () => {
  assert.equal(delta(150, 100), 0.5);
  assert.equal(delta(50, 100), -0.5);
  assert.equal(delta(0, 0), 0);
  assert.equal(delta(10, 0), null);
});

test("fuso de São Paulo: partes da data e meia-noite local", () => {
  const p = zonedParts(new Date("2026-11-26T02:30:00Z"));
  assert.deepEqual(p, { y: 2026, m: 11, d: 25, h: 23, dow: 3 }); // ainda quarta, 23h
  assert.equal(new Date(zonedToUtc(2026, 11, 26)).toISOString(), "2026-11-26T03:00:00.000Z");
  assert.equal(bucketKey(new Date("2026-11-26T02:30:00Z"), false), "2026-11-25");
  assert.equal(bucketKey(new Date("2026-11-26T02:30:00Z"), true), "2026-11-25T23");
  assert.equal(bucketLabel("2026-11-25"), "25/11");
  assert.equal(bucketLabel("2026-11-25T09"), "9h");
});

test("janela do período: 7 dias do calendário e 24 horas", () => {
  const now = new Date("2026-11-26T15:30:00Z"); // 12:30 em São Paulo
  const w = reportWindow("7d", now);
  assert.equal(w.from.toISOString(), "2026-11-20T03:00:00.000Z");
  assert.equal(w.to.toISOString(), now.toISOString());
  assert.equal(w.prevTo.toISOString(), w.from.toISOString());
  assert.equal(w.to.getTime() - w.from.getTime(), w.prevTo.getTime() - w.prevFrom.getTime());
  assert.deepEqual(
    w.buckets.map((b) => b.label),
    ["20/11", "21/11", "22/11", "23/11", "24/11", "25/11", "26/11"],
  );
  const d = reportWindow("1d", now);
  assert.equal(d.hourly, true);
  assert.equal(d.buckets.length, 24);
  assert.equal(d.from.toISOString(), "2026-11-25T16:00:00.000Z");
  assert.equal(d.buckets[0].label, "13h");
  assert.equal(d.buckets.at(-1)!.bucket, "2026-11-26T12");
  assert.equal(reportWindow("90d", now).buckets.length, 90);
  // virada de mês
  assert.equal(reportWindow("30d", now).buckets[0].bucket, "2026-10-28");
});

test("série preenche os dias sem dado com zero e ignora baldes de fora", () => {
  const buckets = [
    { bucket: "2026-11-24", label: "24/11" },
    { bucket: "2026-11-25", label: "25/11" },
  ];
  const s = fillTimeseries(buckets, [
    { bucket: "2026-11-25", visitors: 2, sessions: 3, pageviews: 7 },
    { bucket: "2026-11-01", visitors: 9, sessions: 9, pageviews: 9 },
  ]);
  assert.deepEqual(s, [
    { bucket: "2026-11-24", label: "24/11", visitors: 0, sessions: 0, pageviews: 0 },
    { bucket: "2026-11-25", label: "25/11", visitors: 2, sessions: 3, pageviews: 7 },
  ]);
});

test("totais: taxas, médias e números do banco em texto", () => {
  assert.deepEqual(toTotals(undefined), EMPTY_TOTALS);
  const t = toTotals({
    visitors: "5",
    sessions: "4",
    pageviews: "10",
    session_ms: "60000",
    avg_page_ms: "12345.6",
    avg_scroll: "58.571",
    bounces: "1",
    conversions: "1",
    clicks: "3",
    whatsapp: "2",
    leads: "1",
    carts: "2",
    checkouts: "1",
    purchases: "1",
    revenue: "250.50",
  });
  assert.equal(t.avgSessionMs, 15000);
  assert.equal(t.avgTimeOnPageMs, 12346);
  assert.equal(t.avgScrollPct, 58.6);
  assert.equal(t.bounceRate, 0.25);
  assert.equal(t.conversionRate, 0.25);
  assert.equal(t.pagesPerSession, 2.5);
  assert.equal(t.revenue, 250.5);
  // sem sessões não divide por zero
  assert.equal(toTotals({ sessions: 0, pageviews: 0, bounces: 0 }).bounceRate, 0);
  assert.equal(rate(1, 0), 0);
  assert.equal(num("abc"), 0);
  assert.equal(num(null), 0);
  assert.equal(num(BigInt(7)), 7);
});

test("funil, horas e dias da semana", () => {
  const f = buildFunnel({ visit: "10", product: 4, lead: "1" });
  assert.deepEqual(
    f.map((s) => s.step),
    FUNNEL_STEPS.map((s) => s.step),
  );
  assert.equal(f[0].label, "Visitou o site");
  assert.deepEqual(
    f.map((s) => s.sessions),
    [10, 4, 0, 0, 0, 0, 1],
  );
  const { hours, weekdays } = fillHoursWeekdays([
    { h: 9, dow: 1, sessions: "2" },
    { h: 9, dow: 3, sessions: 1 },
    { h: 23, dow: 0, sessions: 4 },
  ]);
  assert.equal(hours.length, 24);
  assert.equal(hours[9], 3);
  assert.equal(hours[23], 4);
  assert.deepEqual(weekdays, [4, 2, 0, 1, 0, 0, 0]);
  assert.equal(orUnknown(""), "Desconhecido");
  assert.equal(orUnknown("  "), "Desconhecido");
  assert.equal(orUnknown("SP"), "SP");
});

test("relatório vazio (sem banco ou sem tabela)", () => {
  const r = emptyReport("30d", new Date("2026-11-26T15:30:00Z"));
  assert.equal(r.ready, false);
  assert.equal(r.range.days, 30);
  assert.deepEqual(r.totals, EMPTY_TOTALS);
  assert.deepEqual(r.previous, EMPTY_TOTALS);
  assert.equal(r.timeseries.length, 30);
  assert.ok(r.timeseries.every((t) => t.visitors === 0 && t.sessions === 0 && t.pageviews === 0));
  assert.deepEqual(r.hours, Array(24).fill(0));
  assert.deepEqual(r.weekdays, Array(7).fill(0));
  assert.equal(r.funnel.length, FUNNEL_STEPS.length);
  assert.ok(r.funnel.every((s) => s.sessions === 0));
  assert.deepEqual(
    r.scrollDepth.map((s) => s.pct),
    [25, 50, 75, 100],
  );
  assert.deepEqual(r.realtime, { visitors: 0, pages: [] });
  assert.equal(emptyReport("1d").timeseries.length, 24);
  // mudar o relatório não altera EMPTY_TOTALS
  r.totals.visitors = 99;
  assert.equal(EMPTY_TOTALS.visitors, 0);
});
