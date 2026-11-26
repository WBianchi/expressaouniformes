// Analytics: partes puras do relatório (janela de datas, séries com zeros, taxas, funil e
// relatório vazio). Sem banco e sem server-only, para rodar no node:test.
import { EMPTY_TOTALS, FUNNEL_STEPS, RANGES, TIMEZONE, type AnalyticsReport, type AnalyticsTotals, type RangeKey } from "./analytics.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

type Parts = { y: number; m: number; d: number; h: number; dow: number };

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", weekday: "short" });
    fmtCache.set(tz, f);
  }
  return f;
}
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Data e hora "de parede" de um instante no fuso pedido. */
export function zonedParts(date: Date | number, tz = TIMEZONE): Parts {
  const parts = Object.fromEntries(formatter(tz).formatToParts(new Date(date)).map((p) => [p.type, p.value]));
  return { y: Number(parts.year), m: Number(parts.month), d: Number(parts.day), h: Number(parts.hour) % 24, dow: WEEKDAY[parts.weekday] ?? 0 };
}

/** Instante (UTC) em que começa a hora local y-m-d h no fuso (meia-noite com h = 0). */
export function zonedToUtc(y: number, m: number, d: number, h = 0, tz = TIMEZONE): number {
  const guess = Date.UTC(y, m - 1, d, h);
  const offsetAt = (t: number) => {
    const p = zonedParts(t, tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.h) - Math.floor(t / HOUR) * HOUR;
  };
  let t = guess - offsetAt(guess);
  const again = guess - offsetAt(t);
  if (again !== t) t = again; // virada de horário de verão
  return t;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Chave do balde, igual ao `to_char(ts at time zone tz, ...)` da consulta. */
export function bucketKey(date: Date | number, hourly: boolean, tz = TIMEZONE): string {
  const p = zonedParts(date, tz);
  const day = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  return hourly ? `${day}T${pad(p.h)}` : day;
}
/** Formato do `to_char` que gera a mesma chave de `bucketKey`. */
export const bucketFormat = (hourly: boolean) => (hourly ? 'YYYY-MM-DD"T"HH24' : "YYYY-MM-DD");

/** Rótulo curto em pt-BR: "14h" por hora, "26/11" por dia. */
export function bucketLabel(key: string): string {
  const [day, hour] = key.split("T");
  if (hour !== undefined) return `${Number(hour)}h`;
  const [, m, d] = day.split("-");
  return `${d}/${m}`;
}

export type ReportWindow = {
  key: RangeKey;
  days: number;
  hourly: boolean;
  from: Date;
  to: Date;
  prevFrom: Date;
  prevTo: Date;
  /** baldes da série, em ordem, já com rótulo */
  buckets: { bucket: string; label: string }[];
};

/**
 * Janela do período. 1d = as últimas 24 horas cheias (a atual incompleta), por hora.
 * 7d/30d/90d = os últimos N dias do calendário de São Paulo, contando hoje (incompleto), por dia.
 * O período anterior tem a mesma duração e termina onde o atual começa.
 */
export function reportWindow(key: RangeKey, now = new Date(), tz = TIMEZONE): ReportWindow {
  const days = RANGES[key];
  const to = new Date(now.getTime());
  const buckets: { bucket: string; label: string }[] = [];
  let from: Date;
  const hourly = days === 1;
  if (hourly) {
    const start = Math.floor(now.getTime() / HOUR) * HOUR - 23 * HOUR;
    from = new Date(start);
    for (let i = 0; i < 24; i++) {
      const bucket = bucketKey(start + i * HOUR, true, tz);
      buckets.push({ bucket, label: bucketLabel(bucket) });
    }
  } else {
    const p = zonedParts(now, tz);
    // dia de calendário (aritmética em UTC só para contar dias, sem fuso)
    const first = Date.UTC(p.y, p.m - 1, p.d - (days - 1));
    const f = new Date(first);
    from = new Date(zonedToUtc(f.getUTCFullYear(), f.getUTCMonth() + 1, f.getUTCDate(), 0, tz));
    for (let i = 0; i < days; i++) {
      const d = new Date(first + i * DAY);
      const bucket = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
      buckets.push({ bucket, label: bucketLabel(bucket) });
    }
  }
  const span = to.getTime() - from.getTime();
  return { key, days, hourly, from, to, prevFrom: new Date(from.getTime() - span), prevTo: new Date(from.getTime()), buckets };
}

type SeriesRow = { bucket: string; visitors: number; sessions: number; pageviews: number };

/** Série completa: baldes sem dado entram com zero; baldes fora da janela são ignorados. */
export function fillTimeseries(buckets: { bucket: string; label: string }[], rows: SeriesRow[]): AnalyticsReport["timeseries"] {
  const byKey = new Map(rows.map((r) => [r.bucket, r]));
  return buckets.map(({ bucket, label }) => {
    const r = byKey.get(bucket);
    return { bucket, label, visitors: num(r?.visitors), sessions: num(r?.sessions), pageviews: num(r?.pageviews) };
  });
}

/** Número vindo do banco (bigint/numeric chegam como texto). */
export function num(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : v == null || v === "" ? 0 : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Divisão segura (0 quando não há base). */
export function rate(part: number, total: number): number {
  return total > 0 ? part / total : 0;
}

const round = (n: number, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

/** Linha crua da consulta de totais. */
export type TotalsRow = {
  visitors: unknown;
  sessions: unknown;
  pageviews: unknown;
  session_ms: unknown;
  avg_page_ms: unknown;
  avg_scroll: unknown;
  bounces: unknown;
  conversions: unknown;
  clicks: unknown;
  whatsapp: unknown;
  leads: unknown;
  carts: unknown;
  checkouts: unknown;
  purchases: unknown;
  revenue: unknown;
};

export function toTotals(row: Partial<TotalsRow> | undefined): AnalyticsTotals {
  if (!row) return { ...EMPTY_TOTALS };
  const sessions = num(row.sessions);
  const pageviews = num(row.pageviews);
  return {
    visitors: num(row.visitors),
    sessions,
    pageviews,
    avgSessionMs: Math.round(rate(num(row.session_ms), sessions)),
    avgTimeOnPageMs: Math.round(num(row.avg_page_ms)),
    bounceRate: rate(num(row.bounces), sessions),
    avgScrollPct: round(num(row.avg_scroll), 1),
    pagesPerSession: round(rate(pageviews, sessions), 2),
    clicks: num(row.clicks),
    whatsappClicks: num(row.whatsapp),
    leads: num(row.leads),
    addToCart: num(row.carts),
    checkouts: num(row.checkouts),
    purchases: num(row.purchases),
    revenue: round(num(row.revenue), 2),
    conversionRate: rate(num(row.conversions), sessions),
  };
}

/** Funil na ordem de FUNNEL_STEPS (passo sem número = 0). */
export function buildFunnel(counts: Partial<Record<AnalyticsReport["funnel"][number]["step"], unknown>>): AnalyticsReport["funnel"] {
  return FUNNEL_STEPS.map(({ step, label }) => ({ step, label, sessions: num(counts[step]) }));
}

/** Horas (24) e dias da semana (7) a partir de linhas { h, dow, sessions }. */
export function fillHoursWeekdays(rows: { h: unknown; dow: unknown; sessions: unknown }[]): { hours: number[]; weekdays: number[] } {
  const hours = Array<number>(24).fill(0);
  const weekdays = Array<number>(7).fill(0);
  for (const r of rows) {
    const h = num(r.h);
    const d = num(r.dow);
    const n = num(r.sessions);
    if (h >= 0 && h < 24) hours[h] += n;
    if (d >= 0 && d < 7) weekdays[d] += n;
  }
  return { hours, weekdays };
}

/** Texto vazio vira "Desconhecido" (aparelho, navegador, local). */
export const orUnknown = (s: unknown) => (typeof s === "string" && s.trim() ? s : "Desconhecido");

/** Relatório sem dados: sem banco ou tabela ainda não criada (`ready: false`). */
export function emptyReport(key: RangeKey, now = new Date(), ready = false): AnalyticsReport {
  const w = reportWindow(key, now);
  return {
    range: { key, from: w.from.toISOString(), to: w.to.toISOString(), days: w.days },
    totals: { ...EMPTY_TOTALS },
    previous: { ...EMPTY_TOTALS },
    timeseries: fillTimeseries(w.buckets, []),
    topPages: [],
    entryPages: [],
    sources: [],
    campaigns: [],
    devices: [],
    browsers: [],
    os: [],
    locations: [],
    clicks: [],
    events: [],
    funnel: buildFunnel({}),
    scrollDepth: [25, 50, 75, 100].map((pct) => ({ pct: pct as 25 | 50 | 75 | 100, pageviews: 0 })),
    hours: Array<number>(24).fill(0),
    weekdays: Array<number>(7).fill(0),
    realtime: { visitors: 0, pages: [] },
    ready,
  };
}
