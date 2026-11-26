// Recebe os eventos do rastreador (sendBeacon/fetch keepalive) e grava em expressao.analytics_events.
// Nunca atrapalha o site: sem banco, tabela ausente ou erro no banco → 204 silencioso.
// Sem IP gravado: o limite por IP fica só na memória, com o IP resumido (hash).
import { createHash } from "node:crypto";
import { batchSchema, classifySource, isBot, MAX_ENGAGE_MS, normalizePath, parseUserAgent, type ClientEvent } from "@/lib/analytics";

const MAX_BODY = 64 * 1024;
const LIMIT = 120;
const WINDOW_MS = 10 * 60_000;
const CLOCK_SKEW_MS = 10 * 60_000;

// limite simples por IP (por instância), chave = hash do IP
const hits = new Map<string, number[]>();

function limited(ip: string, now: number) {
  const key = createHash("sha256").update(ip).digest("base64url").slice(0, 16);
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= LIMIT) {
    hits.set(key, recent);
    return true;
  }
  recent.push(now);
  hits.set(key, recent);
  // faxina para o mapa não crescer sem fim
  if (hits.size > 5000) for (const [k, list] of hits) if (!list.some((t) => now - t < WINDOW_MS)) hits.delete(k);
  return false;
}

const noContent = () => new Response(null, { status: 204 });
const bad = () => new Response(null, { status: 400 });

function header(h: Headers, name: string) {
  const v = h.get(name) ?? "";
  try {
    return decodeURIComponent(v).slice(0, 100);
  } catch {
    return v.slice(0, 100);
  }
}

/** Colunas que mudam por evento (o resto é igual no lote todo). */
function eventColumns(e: ClientEvent) {
  const base = { type: e.t, name: "", pv_id: e.pv, path: normalizePath(e.path), title: "", referrer: "", screen_w: null as number | null, duration_ms: null as number | null, scroll_pct: null as number | null, label: "", target: "", value: null as number | null, props: null as Record<string, unknown> | null };
  switch (e.t) {
    case "pageview":
      return { ...base, title: e.title, referrer: e.ref, screen_w: e.sw ?? null };
    case "engage":
      return { ...base, duration_ms: Math.min(e.ms, MAX_ENGAGE_MS), scroll_pct: e.scroll };
    case "click":
      return { ...base, name: e.name, label: e.label, target: e.href };
    case "event":
      return { ...base, name: e.name, value: e.value ?? null, props: e.props ?? null };
  }
}

export async function POST(request: Request) {
  const h = request.headers;
  const now = Date.now();

  const type = (h.get("content-type") ?? "").toLowerCase();
  if (type && !type.startsWith("text/plain") && !type.startsWith("application/json")) return bad();
  if (Number(h.get("content-length") ?? 0) > MAX_BODY) return bad();

  const ua = h.get("user-agent") ?? "";
  if (isBot(ua)) return noContent();

  const ip = (h.get("x-vercel-forwarded-for") || h.get("x-forwarded-for") || "local").split(",")[0].trim();
  if (limited(ip, now)) return new Response(null, { status: 429 });

  let text: string;
  try {
    text = await request.text();
  } catch {
    return bad();
  }
  if (Buffer.byteLength(text) > MAX_BODY) return bad();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad();
  }
  const parsed = batchSchema.safeParse(json);
  if (!parsed.success) return bad();
  const batch = parsed.data;

  if (!process.env.DATABASE_URL) return noContent();

  // origem: o rastreador manda já classificada; sem ela, o servidor classifica pelo referrer
  const attr = { ...batch.attr };
  if (!attr.source) {
    let ownHost = "";
    try {
      ownHost = new URL(request.url).hostname;
    } catch {}
    const c = classifySource({ referrer: attr.ref, ownHost: h.get("host")?.split(":")[0] || ownHost });
    attr.source = c.source;
    attr.medium = attr.medium || c.medium;
  }
  const device = parseUserAgent(ua);

  const rows = batch.events.map((e) => ({
    // hora do navegador só quando é plausível (até 10 min de diferença); senão, a do servidor
    ts: new Date(e.at !== undefined && Math.abs(e.at - now) <= CLOCK_SKEW_MS ? e.at : now).toISOString(),
    ...eventColumns(e),
  }));

  try {
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(process.env.DATABASE_URL);
    await sql.query(
      `insert into expressao.analytics_events
         (ts, type, name, visitor_id, session_id, pv_id, path, title, referrer, source, medium, campaign, content, term,
          device, browser, os, country, region, city, screen_w, duration_ms, scroll_pct, label, target, value, props)
       select r.ts, r.type, coalesce(r.name, ''), $2, $3, r.pv_id, r.path, coalesce(r.title, ''),
          coalesce(nullif(r.referrer, ''), $4), $5, $6, $7, $8, $9,
          $10, $11, $12, $13, $14, $15, r.screen_w, r.duration_ms, r.scroll_pct, coalesce(r.label, ''), coalesce(r.target, ''), r.value, r.props
       from jsonb_to_recordset($1::jsonb) as r(
          ts timestamptz, type text, name text, pv_id text, path text, title text, referrer text,
          screen_w integer, duration_ms integer, scroll_pct smallint, label text, target text, value numeric, props jsonb)`,
      [
        JSON.stringify(rows),
        batch.vid,
        batch.sid,
        attr.ref,
        attr.source,
        attr.medium,
        attr.campaign,
        attr.content,
        attr.term,
        device.device,
        device.browser,
        device.os,
        header(h, "x-vercel-ip-country"),
        header(h, "x-vercel-ip-country-region"),
        header(h, "x-vercel-ip-city"),
      ],
    );
  } catch {
    // tabela ainda não criada ou banco fora do ar: o site segue normal
  }
  return noContent();
}
