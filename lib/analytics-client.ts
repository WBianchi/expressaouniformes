// Rastreador do analytics próprio (navegador). Contrato com a rota em lib/analytics.ts.
// - visitante: id aleatório em localStorage (eu:vid); sessão: id que expira após SESSION_IDLE_MS parado;
// - fila com envio em lote (a cada ~5 s, ao juntar 20 eventos e ao sair/esconder a aba, por sendBeacon);
// - nunca lança erro na página: tudo que toca no navegador fica em try/catch.
// As funções puras (sem window) ficam exportadas no começo para os testes (tests/analytics-client.test.ts).
import {
  EVENT_NAMES,
  MAX_ENGAGE_MS,
  SESSION_IDLE_MS,
  classifySource,
  normalizePath,
  type AnalyticsBatchInput,
  type Attribution,
  type ClientEventInput,
  type EventName,
} from "./analytics.ts";

export const ENDPOINT = "/api/analytics";
export const VID_KEY = "eu:vid";
export const SID_KEY = "eu:sid";
/** Gravada pelo painel quando o dono abre o /admin: as visitas dele não contam. */
export const OPTOUT_KEY = "eu:analytics-optout";
/** "1" liga o rastreio em localhost (para testar) e mostra os envios no console. */
export const DEBUG_KEY = "eu:analytics-debug";
const PURCHASE_KEY = "eu:analytics-purchases";

const FLUSH_MS = 5_000;
const FLUSH_AT = 20;
const MAX_BATCH = 50;
/** Fila máxima em memória (se a rota cair, não cresce sem fim). */
const MAX_QUEUE = 200;

/* ====================================================================== */
/*                          funções puras (testáveis)                     */
/* ====================================================================== */

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Nome de evento conhecido (o servidor recusa o lote inteiro se vier um nome fora da lista). */
export const isEventName = (v: unknown): v is EventName => typeof v === "string" && Object.prototype.hasOwnProperty.call(EVENT_NAMES, v);
export const isValidId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);

/** Id aleatório de 32 caracteres [0-9a-f]. `rand` recebe bytes aleatórios (crypto); sem ele, Math.random. */
export function makeId(rand?: (bytes: Uint8Array) => Uint8Array): string {
  const bytes = new Uint8Array(16);
  if (rand) rand(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export type StoredSession = { id: string; last: number; attr: Attribution };

/** A sessão guardada ainda vale? (id válido e usada há menos de SESSION_IDLE_MS) */
export function sessionAlive(s: unknown, now: number): s is StoredSession {
  if (!s || typeof s !== "object") return false;
  const o = s as Partial<StoredSession>;
  return isValidId(o.id) && typeof o.last === "number" && now - o.last < SESSION_IDLE_MS && now - o.last > -60_000 && !!o.attr && typeof o.attr === "object";
}

const clip = (v: string | null | undefined, max: number) => (v ?? "").trim().slice(0, max);

/** Origem da sessão a partir da URL de chegada (UTMs, gclid/fbclid) e do referrer. */
export function attributionFrom(search: string, referrer: string, ownHost: string): Attribution {
  let q: URLSearchParams;
  try {
    q = new URLSearchParams(search);
  } catch {
    q = new URLSearchParams();
  }
  const { source, medium } = classifySource({
    referrer,
    utmSource: q.get("utm_source"),
    utmMedium: q.get("utm_medium"),
    gclid: q.has("gclid"),
    fbclid: q.has("fbclid"),
    ownHost,
  });
  // referrer só do outro site (o próprio site não é origem) e sem query (pode ter dados de busca)
  let ref = "";
  try {
    const u = referrer ? new URL(referrer) : null;
    if (u && u.hostname.replace(/^www\./, "") !== ownHost.replace(/^www\./, "")) ref = `${u.origin}${u.pathname}`;
  } catch {
    ref = "";
  }
  return {
    ref: clip(ref, 500),
    source: clip(source, 100),
    medium: clip(medium, 100),
    campaign: clip(q.get("utm_campaign"), 150),
    content: clip(q.get("utm_content"), 150),
    term: clip(q.get("utm_term"), 150),
  };
}

/** A URL traz uma campanha (UTM ou clique de anúncio)? Campanha nova abre sessão nova. */
export function hasCampaign(search: string): boolean {
  try {
    const q = new URLSearchParams(search);
    return !!q.get("utm_source") || q.has("gclid") || q.has("fbclid");
  } catch {
    return false;
  }
}

/** Rolagem máxima 0–100: (scrollY + altura da janela) / altura da página. Página que não rola = 100. */
export function scrollPercent(scrollY: number, viewport: number, pageHeight: number): number {
  if (!(viewport > 0) || !(pageHeight > 0) || pageHeight <= viewport + 1) return 100;
  const pct = ((Math.max(0, scrollY) + viewport) / pageHeight) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

const WHATSAPP_RE = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:wa\.me|whatsapp\.com)(?:[/:?#]|$)/i;

/**
 * Nome do clique: data-track (se for um nome válido) → WhatsApp/telefone/e-mail → link para
 * outro site → botão de ação (classe btn/button) → clique genérico.
 */
export function clickName(input: { track?: string | null; href?: string | null; className?: string | null; ownHost: string }): EventName {
  const track = (input.track ?? "").trim();
  if (isEventName(track)) return track;
  const href = (input.href ?? "").trim();
  if (href) {
    if (WHATSAPP_RE.test(href)) return "whatsapp_click";
    if (/^tel:/i.test(href)) return "phone_click";
    if (/^mailto:/i.test(href)) return "email_click";
    if (/^https?:\/\//i.test(href)) {
      try {
        const host = new URL(href).hostname.replace(/^www\./, "").toLowerCase();
        if (host && host !== input.ownHost.replace(/^www\./, "").toLowerCase()) return "outbound_click";
      } catch {
        /* href estranho: segue para as outras regras */
      }
    }
  }
  const classes = (input.className ?? "").split(/\s+/);
  if (classes.some((c) => c === "btn" || c === "button" || c === "btn-primary")) return "cta_click";
  return "click";
}

/**
 * Destino do clique sem dados pessoais: links externos, WhatsApp e e-mail perdem a query
 * (o texto do WhatsApp leva nome e empresa); links do site mantêm só uma query curta.
 */
export function cleanHref(href: string | null | undefined, ownHost: string): string {
  const h = (href ?? "").trim();
  if (!h || /^(javascript|data|blob):/i.test(h)) return "";
  if (/^(tel|mailto):/i.test(h)) return h.split("?")[0].slice(0, 120);
  try {
    const u = new URL(h, `https://${ownHost || "localhost"}`);
    if (!/^https?:$/.test(u.protocol)) return "";
    const own = u.hostname.replace(/^www\./, "").toLowerCase() === ownHost.replace(/^www\./, "").toLowerCase();
    if (own) return `${u.pathname}${u.search.length <= 60 ? u.search : ""}`.slice(0, 500);
    return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 500);
  } catch {
    return h.split(/[?#]/)[0].slice(0, 200);
  }
}

/** Texto curto de um botão/link: espaços colapsados, até 120 caracteres. */
export function shortLabel(...candidates: (string | null | undefined)[]): string {
  for (const c of candidates) {
    const t = (c ?? "").replace(/\s+/g, " ").trim();
    if (t) return t.length > 120 ? `${t.slice(0, 119)}…` : t;
  }
  return "";
}

/** Props de evento dentro do contrato (chave até 40, texto até 200, número finito). */
export function cleanProps(props?: Record<string, string | number | boolean>): Record<string, string | number | boolean> | undefined {
  if (!props) return undefined;
  const out: Record<string, string | number | boolean> = {};
  let n = 0;
  for (const [k, v] of Object.entries(props)) {
    if (!k || n >= 20) continue;
    const key = k.slice(0, 40);
    if (typeof v === "string") out[key] = v.slice(0, 200);
    else if (typeof v === "number") {
      if (!Number.isFinite(v)) continue;
      out[key] = v;
    } else if (typeof v === "boolean") out[key] = v;
    else continue;
    n++;
  }
  return n ? out : undefined;
}

/** Valor de evento dentro do contrato (0 a 10 milhões, 2 casas) ou nada. */
export function cleanValue(v: number | undefined): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
  return Math.round(Math.min(v, 10_000_000) * 100) / 100;
}

/* ====================================================================== */
/*                         estado no navegador                            */
/* ====================================================================== */

const hasWindow = () => typeof window !== "undefined" && typeof document !== "undefined";

function lsGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function lsSet(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* armazenamento indisponível: fica só em memória */
  }
}
function ssGet(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function ssSet(key: string, value: string) {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    /* idem */
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"]);

function debug(): boolean {
  return lsGet(DEBUG_KEY) === "1";
}

/** Rastreio ligado? (sem opt-out do dono e fora de localhost, a menos que o debug esteja ligado) */
export function analyticsEnabled(): boolean {
  if (!hasWindow()) return false;
  try {
    if (lsGet(OPTOUT_KEY) === "1") return false;
    if (LOCAL_HOSTS.has(window.location.hostname) && !debug()) return false;
    if (navigator.webdriver) return false;
    return true;
  } catch {
    return false;
  }
}

function newId(): string {
  try {
    const c = window.crypto;
    if (c?.randomUUID) return c.randomUUID().replace(/-/g, "");
    if (c?.getRandomValues) return makeId((b) => c.getRandomValues(b));
  } catch {
    /* sem crypto: Math.random */
  }
  return makeId();
}

let memVid: string | null = null;
let memSession: StoredSession | null = null;
/** A sessão foi aberta neste carregamento e ainda não teve pageview (o referrer vai no 1º). */
let freshSession = false;

function visitorId(): string {
  if (memVid) return memVid;
  const stored = lsGet(VID_KEY);
  memVid = isValidId(stored) ? stored : newId();
  if (stored !== memVid) lsSet(VID_KEY, memVid);
  return memVid;
}

function readStoredSession(now: number): StoredSession | null {
  for (const raw of [ssGet(SID_KEY), lsGet(SID_KEY)]) {
    if (!raw) continue;
    try {
      const s = JSON.parse(raw);
      if (sessionAlive(s, now)) return s;
    } catch {
      /* ignora */
    }
  }
  return null;
}

function saveSession(s: StoredSession) {
  const json = JSON.stringify(s);
  ssSet(SID_KEY, json);
  lsSet(SID_KEY, json);
}

/** Sessão atual (abre uma nova depois de SESSION_IDLE_MS parado ou quando chega uma campanha nova). */
function session(opts: { campaignCheck?: boolean } = {}): StoredSession {
  const now = Date.now();
  let s = memSession && sessionAlive(memSession, now) ? memSession : readStoredSession(now);
  if (s && opts.campaignCheck && hasCampaign(window.location.search)) {
    const attr = attributionFrom(window.location.search, document.referrer, window.location.hostname);
    if (attr.source !== s.attr.source || attr.medium !== s.attr.medium || attr.campaign !== s.attr.campaign) s = null;
  }
  if (!s) {
    // eventos da sessão anterior saem com o id dela antes de trocar
    if (memSession && queue.length) flush();
    s = { id: newId(), last: now, attr: attributionFrom(window.location.search, document.referrer, window.location.hostname) };
    freshSession = true;
  }
  s.last = now;
  memSession = s;
  saveSession(s);
  return s;
}

/* ---------------- fila e envio ---------------- */

let queue: ClientEventInput[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function send(batch: AnalyticsBatchInput) {
  const body = JSON.stringify(batch);
  if (debug()) console.debug("[analytics]", batch);
  try {
    if (typeof navigator.sendBeacon === "function" && navigator.sendBeacon(ENDPOINT, body)) return;
  } catch {
    /* cai para o fetch */
  }
  try {
    void fetch(ENDPOINT, { method: "POST", body, keepalive: true, credentials: "same-origin", headers: { "content-type": "text/plain;charset=UTF-8" } }).catch(() => {});
  } catch {
    /* sem rede: perde o lote, sem erro na página */
  }
}

/** Envia o que está na fila (em lotes de até 50). */
export function flush() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!hasWindow() || !queue.length) return;
  try {
    if (!analyticsEnabled()) {
      queue = [];
      return;
    }
    const s = memSession ?? session();
    const vid = visitorId();
    while (queue.length) {
      const events = queue.splice(0, MAX_BATCH);
      send({ v: 1, vid, sid: s.id, attr: s.attr, events });
    }
  } catch {
    queue = [];
  }
}

function enqueue(ev: ClientEventInput) {
  queue.push(ev);
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  if (queue.length >= FLUSH_AT) flush();
  else if (!timer) timer = setTimeout(() => flush(), FLUSH_MS);
}

/* ---------------- página vista atual ---------------- */

type Engage = { visibleSince: number | null; ms: number; scroll: number; sentMs: number; sentScroll: number };
type PageView = { id: string; path: string; sent: boolean; engage: Engage };

let current: PageView | null = null;

const newEngage = (): Engage => ({
  visibleSince: document.visibilityState === "visible" ? performance.now() : null,
  ms: 0,
  scroll: 0,
  sentMs: -1,
  sentScroll: -1,
});

/** Página vista em que os eventos entram (criada sob demanda se um evento chegar antes do pageview). */
function pageFor(path: string): PageView {
  if (current && current.path === path) return current;
  // trocou de caminho sem pageview (ex.: evento disparado durante a navegação): fecha a anterior
  if (current) sendEngage(current, false);
  current = { id: newId(), path, sent: false, engage: newEngage() };
  return current;
}

function engagedMs(e: Engage): number {
  const running = e.visibleSince !== null ? performance.now() - e.visibleSince : 0;
  return Math.min(MAX_ENGAGE_MS, Math.max(0, Math.round(e.ms + running)));
}

function measureScroll(pv: PageView) {
  try {
    const doc = document.documentElement;
    const h = Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0);
    pv.engage.scroll = Math.max(pv.engage.scroll, scrollPercent(window.scrollY, window.innerHeight, h));
  } catch {
    /* ignora */
  }
}

/** Manda o tempo visível e a rolagem acumulados da página (só se mudou desde o último envio). */
function sendEngage(pv: PageView, measure: boolean) {
  if (!pv.sent) return;
  if (measure) measureScroll(pv);
  const ms = engagedMs(pv.engage);
  const scroll = pv.engage.scroll;
  if (ms === pv.engage.sentMs && scroll === pv.engage.sentScroll) return;
  pv.engage.sentMs = ms;
  pv.engage.sentScroll = scroll;
  enqueue({ t: "engage", pv: pv.id, path: pv.path, at: Date.now(), ms, scroll });
}

let titleTimer: ReturnType<typeof setTimeout> | null = null;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;

/** Registra a página vista (chamado pelo Tracker a cada troca de rota). */
export function trackPageview(pathname?: string) {
  if (!hasWindow()) return;
  try {
    if (!analyticsEnabled()) return;
    const path = normalizePath(pathname ?? window.location.pathname);
    // fecha a página anterior (tempo e rolagem já medidos; o DOM agora é o da página nova)
    if (current && current.sent) sendEngage(current, false);
    const s = session({ campaignCheck: true });
    const reuse = current && !current.sent && current.path === path;
    const pv: PageView = reuse ? current! : { id: newId(), path, sent: false, engage: newEngage() };
    pv.sent = true;
    current = pv;
    const ev: ClientEventInput = {
      t: "pageview",
      pv: pv.id,
      path,
      at: Date.now(),
      title: document.title.slice(0, 200),
      ref: freshSession ? s.attr.ref : "",
      sw: Math.max(0, Math.min(20000, Math.round(window.screen?.width || window.innerWidth || 0))),
    };
    freshSession = false;
    enqueue(ev);
    // o título da rota nova pode chegar um pouco depois do efeito: atualiza se ainda está na fila
    if (titleTimer) clearTimeout(titleTimer);
    titleTimer = setTimeout(() => {
      if (ev.t === "pageview" && queue.includes(ev) && current === pv) ev.title = document.title.slice(0, 200);
    }, 600);
    // primeira medida da rolagem depois que o conteúdo assentou (página curta = 100)
    if (scrollTimer) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => current === pv && measureScroll(pv), 1000);
  } catch {
    /* nunca quebra a página */
  }
}

/**
 * Evento do funil/uso. Ex.: track("add_to_cart", { value: 120, props: { slug } }).
 * Sem dados pessoais nas props (nada de nome, e-mail, telefone ou texto digitado).
 */
export function track(name: EventName, opts?: { value?: number; props?: Record<string, string | number | boolean> }) {
  if (!hasWindow()) return;
  try {
    if (!analyticsEnabled() || !isEventName(name)) return;
    session();
    const pv = pageFor(normalizePath(window.location.pathname));
    const value = cleanValue(opts?.value);
    const props = cleanProps(opts?.props);
    enqueue({ t: "event", pv: pv.id, path: pv.path, at: Date.now(), name, ...(value !== undefined ? { value } : {}), ...(props ? { props } : {}) });
  } catch {
    /* idem */
  }
}

/** Uma vez só por chave (ex.: a compra de um pedido), mesmo recarregando a página. */
export function trackOnce(key: string, name: EventName, opts?: { value?: number; props?: Record<string, string | number | boolean> }) {
  if (!hasWindow() || !analyticsEnabled()) return;
  try {
    const seen = new Set<string>();
    for (const raw of [ssGet(PURCHASE_KEY), lsGet(PURCHASE_KEY)]) {
      try {
        const list = JSON.parse(raw || "[]");
        if (Array.isArray(list)) for (const k of list) if (typeof k === "string") seen.add(k);
      } catch {
        /* ignora */
      }
    }
    if (seen.has(key)) return;
    const next = JSON.stringify([...seen, key].slice(-50));
    ssSet(PURCHASE_KEY, next);
    lsSet(PURCHASE_KEY, next);
    track(name, opts);
  } catch {
    /* idem */
  }
}

/* ---------------- cliques, visibilidade e saída ---------------- */

const CLICKABLE = 'a[href],button,[role="button"],[data-track]';

function onClick(e: MouseEvent) {
  try {
    if (!analyticsEnabled()) return;
    const target = e.target as Element | null;
    const el = target?.closest?.(CLICKABLE) as HTMLElement | null;
    if (!el || el.closest("[data-track-ignore]")) return;
    const host = window.location.hostname;
    const rawHref = el instanceof HTMLAnchorElement ? el.getAttribute("href") : null;
    // href absoluto (o navegador resolve os relativos); tel:/mailto: ficam como estão
    const href = rawHref && !/^(tel|mailto):/i.test(rawHref) && el instanceof HTMLAnchorElement ? el.href : rawHref;
    const name = clickName({ track: el.getAttribute("data-track"), href, className: el.getAttribute("class"), ownHost: host });
    const img = el.querySelector("img");
    const label = shortLabel(el.getAttribute("data-track-label"), el.textContent, el.getAttribute("aria-label"), el.getAttribute("title"), img?.getAttribute("alt"));
    session();
    const pv = pageFor(normalizePath(window.location.pathname));
    enqueue({ t: "click", pv: pv.id, path: pv.path, at: Date.now(), name, label, href: cleanHref(href, host) });
    // link do próprio site: a troca de query que vier logo depois é navegação (conta como página vista)
    if (el instanceof HTMLAnchorElement && name !== "outbound_click" && /^https?:/i.test(el.href)) lastNavIntent = Date.now();
    // link que sai do site: manda já (a página pode ir embora antes dos 5 s)
    if (name === "whatsapp_click" || name === "outbound_click" || name === "phone_click" || name === "email_click") flush();
  } catch {
    /* idem */
  }
}

let rafPending = false;
function onScroll() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    if (current) measureScroll(current);
  });
}

/** Aba escondida ou página saindo: pausa o relógio, manda o engage e esvazia a fila. */
function onHide() {
  try {
    if (current) {
      measureScroll(current);
      const e = current.engage;
      if (e.visibleSince !== null) {
        e.ms += performance.now() - e.visibleSince;
        e.visibleSince = null;
      }
      if (analyticsEnabled()) sendEngage(current, false);
    }
    flush();
  } catch {
    /* idem */
  }
}

function onVisibility() {
  if (document.visibilityState === "hidden") return onHide();
  if (current && current.engage.visibleSince === null) current.engage.visibleSince = performance.now();
}

function onPageShow(e: PageTransitionEvent) {
  // voltou pelo cache do navegador (bfcache): conta como nova página vista
  if (e.persisted) trackPageview();
}

/** Última intenção de navegação (clique em link interno ou voltar/avançar). */
let lastNavIntent = 0;
const onPopState = () => {
  lastNavIntent = Date.now();
};

/**
 * A troca só da query (mesmo caminho) foi navegação do visitante? Filtros da loja reescrevem a URL
 * enquanto a pessoa digita; isso não é página vista nova. Link clicado ou voltar/avançar é.
 */
export function navigationIntentRecent(ms = 2_000): boolean {
  return Date.now() - lastNavIntent < ms;
}

let installed = 0;

/** Liga os ouvintes globais (cliques, rolagem, visibilidade, saída). Retorna a função que desliga. */
export function startTracking(): () => void {
  if (!hasWindow()) return () => {};
  installed++;
  if (installed === 1) {
    try {
      // remontou (ex.: StrictMode em dev): volta a contar o tempo da página atual
      if (current && current.engage.visibleSince === null && document.visibilityState === "visible") current.engage.visibleSince = performance.now();
      document.addEventListener("click", onClick, { capture: true, passive: true });
      window.addEventListener("scroll", onScroll, { passive: true });
      document.addEventListener("visibilitychange", onVisibility);
      window.addEventListener("pagehide", onHide);
      window.addEventListener("pageshow", onPageShow);
      window.addEventListener("popstate", onPopState);
    } catch {
      /* idem */
    }
  }
  return () => {
    installed = Math.max(0, installed - 1);
    if (installed) return;
    try {
      // saiu da loja (ex.: foi para o /admin): fecha a página atual e envia
      onHide();
      document.removeEventListener("click", onClick, { capture: true });
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("popstate", onPopState);
    } catch {
      /* idem */
    }
  };
}
