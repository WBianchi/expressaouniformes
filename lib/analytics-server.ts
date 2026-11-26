// Analytics: consultas do relatório do painel (server-only). Todas parametrizadas; os números
// fixos (BOUNCE_MS, nomes de eventos) vêm do contrato em lib/analytics.ts.
// `queryAnalyticsReport` recebe um executor (sql, params) para poder ser testado com outro Postgres.
import "server-only";
import { BOUNCE_MS, REALTIME_MS, TIMEZONE, type AnalyticsReport, type EventName, type RangeKey } from "./analytics.ts";
import { buildFunnel, bucketFormat, emptyReport, fillHoursWeekdays, fillTimeseries, num, orUnknown, rate, reportWindow, toTotals, type TotalsRow } from "./analytics-report.ts";

export type SqlExec = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;

const FUNNEL_EVENTS = `('lead_submit','add_to_cart','checkout_start','purchase')`;
const CONVERSION_EVENTS = `('lead_submit','purchase')`;

/**
 * CTEs comuns ($1 = início, $2 = fim, intervalo [início, fim)):
 * - ev: eventos do período
 * - pages: uma linha por página vista, com o MAIOR tempo e a MAIOR rolagem dos engage dela
 * - sess: uma linha por sessão, com páginas, tempo somado, rejeição e conversões
 * - first_row: primeira linha de cada sessão (origem, aparelho e local da sessão)
 */
const BASE = `
ev as (
  select * from expressao.analytics_events where ts >= $1::timestamptz and ts < $2::timestamptz
),
eng as (
  select pv_id, max(duration_ms) as ms, max(scroll_pct) as scroll from ev where type = 'engage' group by pv_id
),
pages as (
  select distinct on (p.pv_id) p.pv_id, p.session_id, p.visitor_id, p.path, p.title, p.ts, p.id, e.ms, e.scroll
  from ev p left join eng e on e.pv_id = p.pv_id
  where p.type = 'pageview'
  order by p.pv_id, p.ts, p.id
),
sess_pages as (
  select session_id, count(*) as pvs, coalesce(sum(ms), 0) as ms from pages group by session_id
),
sess as (
  select e.session_id,
    min(e.ts) as started,
    coalesce(max(sp.pvs), 0) as pvs,
    coalesce(max(sp.ms), 0) as ms,
    (coalesce(max(sp.pvs), 0) = 1 and coalesce(max(sp.ms), 0) < ${Number(BOUNCE_MS)}
      and not bool_or(e.type = 'event' and e.name in ${FUNNEL_EVENTS})) as bounced,
    bool_or(e.type = 'event' and e.name in ${CONVERSION_EVENTS}) as converted,
    count(*) filter (where e.type = 'event' and e.name = 'lead_submit') as leads,
    count(*) filter (where e.type = 'event' and e.name = 'purchase') as purchases,
    coalesce(sum(e.value) filter (where e.type = 'event' and e.name = 'purchase'), 0) as revenue
  from ev e left join sess_pages sp on sp.session_id = e.session_id
  group by e.session_id
),
first_row as (
  select distinct on (session_id) session_id, visitor_id, source, medium, campaign, device, browser, os, country, region, city
  from ev order by session_id, ts, id
)`;

export const ANALYTICS_SQL = {
  /** totais do período ($1, $2) — usado também para o período anterior */
  totals: `with ${BASE}
select
  (select count(distinct visitor_id) from ev) as visitors,
  (select count(*) from sess) as sessions,
  (select count(*) from pages) as pageviews,
  (select coalesce(sum(ms), 0) from sess) as session_ms,
  (select avg(ms) from pages where ms is not null) as avg_page_ms,
  (select avg(scroll) from pages where scroll is not null) as avg_scroll,
  (select count(*) from sess where bounced) as bounces,
  (select count(*) from sess where converted) as conversions,
  count(*) filter (where type = 'click') as clicks,
  count(*) filter (where type = 'click' and name = 'whatsapp_click') as whatsapp,
  count(*) filter (where type = 'event' and name = 'lead_submit') as leads,
  count(*) filter (where type = 'event' and name = 'add_to_cart') as carts,
  count(*) filter (where type = 'event' and name = 'checkout_start') as checkouts,
  count(*) filter (where type = 'event' and name = 'purchase') as purchases,
  coalesce(sum(value) filter (where type = 'event' and name = 'purchase'), 0) as revenue
from ev`,

  /** série por hora/dia ($3 = fuso, $4 = formato do balde) */
  timeseries: `select to_char(ts at time zone $3::text, $4::text) as bucket,
  count(distinct visitor_id) as visitors,
  count(distinct session_id) as sessions,
  count(distinct pv_id) filter (where type = 'pageview') as pageviews
from expressao.analytics_events
where ts >= $1::timestamptz and ts < $2::timestamptz
group by 1`,

  /** páginas mais vistas, com tempo, rolagem e saída (última página da sessão) */
  topPages: `with ${BASE},
last_pv as (
  select distinct on (session_id) session_id, pv_id from pages order by session_id, ts desc, id desc
)
select p.path,
  coalesce((array_agg(p.title order by p.ts desc) filter (where p.title <> ''))[1], '') as title,
  count(*) as pageviews,
  count(distinct p.visitor_id) as visitors,
  coalesce(avg(p.ms), 0) as avg_ms,
  coalesce(avg(p.scroll), 0) as avg_scroll,
  count(l.pv_id) as exits
from pages p left join last_pv l on l.pv_id = p.pv_id
group by p.path
order by pageviews desc, p.path
limit 30`,

  /** páginas de entrada (primeira página da sessão) e rejeição de quem entrou por ela */
  entryPages: `with ${BASE},
entry as (
  select distinct on (session_id) session_id, path from pages order by session_id, ts, id
)
select e.path, count(*) as sessions, count(*) filter (where s.bounced) as bounces
from entry e join sess s on s.session_id = e.session_id
group by e.path
order by sessions desc, e.path
limit 20`,

  /** origem (primeira linha da sessão) e sessões com lead/compra */
  sources: `with ${BASE}
select coalesce(nullif(f.source, ''), 'direto') as source,
  coalesce(nullif(f.medium, ''), '(nenhum)') as medium,
  count(*) as sessions,
  count(distinct f.visitor_id) as visitors,
  count(*) filter (where s.converted) as conversions
from first_row f join sess s on s.session_id = f.session_id
group by 1, 2
order by sessions desc, 1, 2
limit 20`,

  /** campanhas (utm_campaign) — sessões sem campanha ficam de fora */
  campaigns: `with ${BASE}
select f.campaign,
  coalesce(nullif(f.source, ''), 'direto') as source,
  coalesce(nullif(f.medium, ''), '(nenhum)') as medium,
  count(*) as sessions,
  coalesce(sum(s.leads), 0) as leads,
  coalesce(sum(s.purchases), 0) as purchases,
  coalesce(sum(s.revenue), 0) as revenue
from first_row f join sess s on s.session_id = f.session_id
where f.campaign <> ''
group by 1, 2, 3
order by sessions desc, 1
limit 20`,

  /** aparelho, navegador e sistema por sessão */
  tech: `with ${BASE}
select 'device' as kind, device as name, count(*) as sessions from first_row group by device
union all
select 'browser', browser, count(*) from first_row group by browser
union all
select 'os', os, count(*) from first_row group by os`,

  /** estado + cidade por sessão */
  locations: `with ${BASE}
select region, city, count(*) as sessions from first_row group by region, city order by sessions desc, region, city limit 30`,

  /** cliques agrupados por nome + rótulo + destino */
  clicks: `select name, label, target, count(*) as count, count(distinct visitor_id) as visitors
from expressao.analytics_events
where ts >= $1::timestamptz and ts < $2::timestamptz and type = 'click'
group by name, label, target
order by count desc, name, label, target
limit 30`,

  /** eventos do funil e de uso */
  events: `select name, count(*) as count, count(distinct visitor_id) as visitors, coalesce(sum(value), 0) as value
from expressao.analytics_events
where ts >= $1::timestamptz and ts < $2::timestamptz and type = 'event'
group by name
order by count desc, name`,

  /** sessões distintas em cada passo do funil */
  funnel: `select
  count(distinct session_id) filter (where type = 'pageview') as visit,
  count(distinct session_id) filter (where type = 'pageview' and (path like '/produto/%' or path like '/lp/%') and path not like '%/simulador') as product,
  count(distinct session_id) filter (where (type = 'pageview' and path like '%/simulador') or (type = 'event' and name = 'simulator_open')) as simulator,
  count(distinct session_id) filter (where type = 'event' and name = 'add_to_cart') as cart,
  count(distinct session_id) filter (where (type = 'pageview' and path like '/checkout%') or (type = 'event' and name = 'checkout_start')) as checkout,
  count(distinct session_id) filter (where type = 'event' and name = 'purchase') as purchase,
  count(distinct session_id) filter (where type = 'event' and name = 'lead_submit') as lead
from expressao.analytics_events
where ts >= $1::timestamptz and ts < $2::timestamptz`,

  /** páginas vistas que rolaram pelo menos 25/50/75/100% */
  scroll: `with ${BASE}
select
  count(*) filter (where scroll >= 25) as p25,
  count(*) filter (where scroll >= 50) as p50,
  count(*) filter (where scroll >= 75) as p75,
  count(*) filter (where scroll >= 100) as p100
from pages`,

  /** sessões por hora do dia e dia da semana do início da sessão ($3 = fuso) */
  hours: `with ${BASE}
select extract(hour from started at time zone $3::text)::int as h,
  extract(dow from started at time zone $3::text)::int as dow,
  count(*) as sessions
from sess
group by 1, 2`,

  /** agora no site ($1 = desde): página atual (último evento) de cada visitante */
  realtime: `with r as (
  select distinct on (visitor_id) visitor_id, path
  from expressao.analytics_events
  where ts >= $1::timestamptz
  order by visitor_id, ts desc, id desc
)
select path, count(*) as visitors, sum(count(*)) over () as total
from r
group by path
order by visitors desc, path
limit 10`,
} as const;

/** Monta o relatório com qualquer executor de SQL (Neon em produção, PGlite no teste). */
export async function queryAnalyticsReport(exec: SqlExec, range: RangeKey, now = new Date()): Promise<AnalyticsReport> {
  const w = reportWindow(range, now);
  const cur = [w.from.toISOString(), w.to.toISOString()];
  const prev = [w.prevFrom.toISOString(), w.prevTo.toISOString()];
  const q = ANALYTICS_SQL;

  const [totals, previous, series, pages, entries, sources, campaigns, tech, locations, clicks, events, funnel, scroll, hours, realtime] = await Promise.all([
    exec(q.totals, cur),
    exec(q.totals, prev),
    exec(q.timeseries, [...cur, TIMEZONE, bucketFormat(w.hourly)]),
    exec(q.topPages, cur),
    exec(q.entryPages, cur),
    exec(q.sources, cur),
    exec(q.campaigns, cur),
    exec(q.tech, cur),
    exec(q.locations, cur),
    exec(q.clicks, cur),
    exec(q.events, cur),
    exec(q.funnel, cur),
    exec(q.scroll, cur),
    exec(q.hours, [...cur, TIMEZONE]),
    exec(q.realtime, [new Date(now.getTime() - REALTIME_MS).toISOString()]),
  ]);

  const techList = (kind: string) =>
    tech
      .filter((r) => r.kind === kind)
      .map((r) => ({ name: orUnknown(r.name), sessions: num(r.sessions) }))
      .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name))
      .slice(0, 20);
  const s = scroll[0] ?? {};
  const { hours: byHour, weekdays } = fillHoursWeekdays(hours as { h: unknown; dow: unknown; sessions: unknown }[]);

  return {
    range: { key: range, from: w.from.toISOString(), to: w.to.toISOString(), days: w.days },
    totals: toTotals(totals[0] as Partial<TotalsRow>),
    previous: toTotals(previous[0] as Partial<TotalsRow>),
    timeseries: fillTimeseries(
      w.buckets,
      series.map((r) => ({ bucket: String(r.bucket), visitors: num(r.visitors), sessions: num(r.sessions), pageviews: num(r.pageviews) })),
    ),
    topPages: pages.map((r) => ({
      path: String(r.path),
      title: String(r.title ?? ""),
      pageviews: num(r.pageviews),
      visitors: num(r.visitors),
      avgTimeMs: Math.round(num(r.avg_ms)),
      avgScrollPct: Math.round(num(r.avg_scroll) * 10) / 10,
      exitRate: rate(num(r.exits), num(r.pageviews)),
    })),
    entryPages: entries.map((r) => ({ path: String(r.path), sessions: num(r.sessions), bounceRate: rate(num(r.bounces), num(r.sessions)) })),
    sources: sources.map((r) => ({
      source: String(r.source),
      medium: String(r.medium),
      sessions: num(r.sessions),
      visitors: num(r.visitors),
      conversions: num(r.conversions),
    })),
    campaigns: campaigns.map((r) => ({
      campaign: String(r.campaign),
      source: String(r.source),
      medium: String(r.medium),
      sessions: num(r.sessions),
      leads: num(r.leads),
      purchases: num(r.purchases),
      revenue: Math.round(num(r.revenue) * 100) / 100,
    })),
    devices: techList("device"),
    browsers: techList("browser"),
    os: techList("os"),
    locations: locations.map((r) => ({ region: orUnknown(r.region), city: orUnknown(r.city), sessions: num(r.sessions) })),
    clicks: clicks.map((r) => ({
      name: String(r.name || "click") as EventName,
      label: String(r.label ?? ""),
      target: String(r.target ?? ""),
      count: num(r.count),
      visitors: num(r.visitors),
    })),
    events: events.map((r) => ({ name: String(r.name) as EventName, count: num(r.count), visitors: num(r.visitors), value: Math.round(num(r.value) * 100) / 100 })),
    funnel: buildFunnel(funnel[0] ?? {}),
    scrollDepth: [
      { pct: 25, pageviews: num(s.p25) },
      { pct: 50, pageviews: num(s.p50) },
      { pct: 75, pageviews: num(s.p75) },
      { pct: 100, pageviews: num(s.p100) },
    ],
    hours: byHour,
    weekdays,
    realtime: {
      visitors: num(realtime[0]?.total),
      pages: realtime.map((r) => ({ path: String(r.path), visitors: num(r.visitors) })),
    },
    ready: true,
  };
}

/** Tabela ainda não criada (migração 013 não aplicada). */
const isMissingTable = (e: unknown) => typeof e === "object" && e !== null && (e as { code?: unknown }).code === "42P01";

/** Relatório do painel. Sem banco ou sem a tabela → relatório vazio com `ready: false`. */
export async function getAnalyticsReport(range: RangeKey, now = new Date()): Promise<AnalyticsReport> {
  if (!process.env.DATABASE_URL) return emptyReport(range, now);
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL);
  const exec: SqlExec = (text, params) => sql.query(text, params) as Promise<Record<string, unknown>[]>;
  try {
    return await queryAnalyticsReport(exec, range, now);
  } catch (e) {
    if (isMissingTable(e)) return emptyReport(range, now);
    throw e;
  }
}
