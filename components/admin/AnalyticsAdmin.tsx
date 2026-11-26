"use client";
// Painel: analytics próprio da loja. Mostra de onde vêm as visitas, o que as pessoas olham,
// onde clicam e quantas viram contato ou compra. Os números vêm de loadAnalytics (server action).
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Database,
  Minus,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
  TriangleAlert,
} from "lucide-react";
import {
  delta,
  EVENT_NAMES,
  FUNNEL_STEPS,
  RANGES,
  type AnalyticsReport,
  type AnalyticsTotals,
  type RangeKey,
} from "@/lib/analytics";
import { loadAnalytics } from "@/app/admin/analytics-actions";
import s from "./AnalyticsAdmin.module.css";

type LoadResult =
  { ok: true; report: AnalyticsReport } | { ok: false; error: string };
type Loader = (range: RangeKey) => Promise<LoadResult>;

/** Chave lida pelo rastreador: quando "1", as visitas deste navegador não são contadas. */
const OPTOUT_KEY = "eu:analytics-optout";
const REALTIME_EVERY_MS = 30_000;

const RANGE_OPTIONS: [RangeKey, string][] = [
  ["1d", "24 horas"],
  ["7d", "7 dias"],
  ["30d", "30 dias"],
  ["90d", "90 dias"],
];

/* ---------------- formatação pt-BR ---------------- */

const intFmt = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const brlFmt = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});
const num = (n: number) => intFmt.format(Math.round(n || 0));
const dec = (n: number, digits = 1) =>
  (n || 0).toLocaleString("pt-BR", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const pct = (ratio: number, digits = 1) =>
  `${((ratio || 0) * 100).toLocaleString("pt-BR", { maximumFractionDigits: digits })}%`;
const brl = (n: number) => brlFmt.format(n || 0);

/** 42 s · 1 min 25 s · 1 h 5 min */
function duration(ms: number) {
  const sec = Math.round((ms || 0) / 1000);
  if (sec < 60) return `${sec} s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const rest = sec % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

const clock = (d: Date) =>
  d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const SOURCE_NAMES: Record<string, string> = {
  direto: "Acesso direto",
  google: "Google",
  meta: "Meta (Facebook e Instagram)",
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
  youtube: "YouTube",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  bing: "Bing",
  duckduckgo: "DuckDuckGo",
  yahoo: "Yahoo",
  "site antigo": "Site antigo",
};
const MEDIUM_NAMES: Record<string, string> = {
  cpc: "anúncio",
  ppc: "anúncio",
  paid: "anúncio",
  paid_social: "anúncio",
  organic: "busca grátis",
  social: "rede social",
  referral: "link em outro site",
  email: "e-mail",
};
function sourceName(source: string, medium: string) {
  const src = SOURCE_NAMES[source] ?? source ?? "Desconhecida";
  const med = MEDIUM_NAMES[medium];
  return med ? `${src} · ${med}` : src;
}

const DEVICE_ICONS: Record<string, typeof Smartphone> = {
  celular: Smartphone,
  computador: Monitor,
  tablet: Tablet,
};
const capitalize = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const shortUrl = (href: string) =>
  href
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/^(mailto|tel):/, "")
    .replace(/\/$/, "");
const eventLabel = (name: string) =>
  EVENT_NAMES[name as keyof typeof EVENT_NAMES] ?? name;
const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const WEEKDAYS_LONG = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
];

/* ---------------- tela ---------------- */

export function AnalyticsAdmin({
  enabled,
  load = loadAnalytics,
}: {
  enabled: boolean;
  /** só para a pré-visualização com dados de exemplo */ load?: Loader;
}) {
  const [range, setRange] = useState<RangeKey>("7d");
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [realtime, setRealtime] = useState<AnalyticsReport["realtime"] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const [optOut, setOptOut] = useState<boolean | null>(null);
  const [pending, start] = useTransition();
  const request = useRef(0);
  // a função de carga fica numa ref: se a pré-visualização passar uma função nova a cada render,
  // isso não dispara recarga em loop
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);

  const fetchReport = useCallback((next: RangeKey) => {
    const id = ++request.current;
    start(async () => {
      let r: LoadResult;
      try {
        r = await loader.current(next);
      } catch {
        r = {
          ok: false,
          error:
            "Não foi possível falar com o servidor. Confira a internet e tente de novo.",
        };
      }
      if (id !== request.current) return; // chegou depois de outra consulta mais nova
      if (r.ok) {
        setReport(r.report);
        setRealtime(r.report.realtime);
        setUpdatedAt(new Date());
        setError(null);
      } else setError(r.error || "Não foi possível carregar os números.");
    });
  }, []);

  // Quem abre o painel é da equipe: as visitas deste navegador deixam de contar.
  useEffect(() => {
    try {
      localStorage.setItem(OPTOUT_KEY, "1");
      setOptOut(true);
    } catch {
      setOptOut(null);
    }
  }, []);

  // primeira carga (as trocas de período chamam fetchReport direto)
  const firstRange = useRef(range);
  useEffect(() => {
    if (enabled) fetchReport(firstRange.current);
  }, [enabled, fetchReport]);

  // "Agora no site": atualiza sozinho a cada 30 s enquanto a aba está aberta na frente.
  const ready = !!report?.ready;
  useEffect(() => {
    if (!enabled || !ready) return;
    let alive = true;
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const r = await loader.current("1d");
        if (alive && r.ok) setRealtime(r.report.realtime);
      } catch {
        /* tenta de novo no próximo ciclo */
      }
    };
    const timer = window.setInterval(tick, REALTIME_EVERY_MS);
    const onVisible = () => document.visibilityState === "visible" && tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, ready]);

  const toggleOptOut = () => {
    try {
      if (optOut) localStorage.removeItem(OPTOUT_KEY);
      else localStorage.setItem(OPTOUT_KEY, "1");
      setOptOut(!optOut);
    } catch {
      /* navegador bloqueou o armazenamento */
    }
  };

  const chooseRange = (next: RangeKey) => {
    if (next === range) return;
    setRange(next);
    fetchReport(next);
  };

  if (!enabled)
    return (
      <div className={s.root}>
        <Notice
          icon={<Database size={20} />}
          title="Banco de dados não configurado"
        >
          As visitas do site ficam guardadas no banco de dados. Enquanto ele não
          estiver conectado, não há números para mostrar aqui.
        </Notice>
      </div>
    );

  const empty =
    report?.ready &&
    report.totals.sessions === 0 &&
    report.totals.pageviews === 0;

  return (
    <div className={s.root}>
      <div className={`admin-panel ${s.toolbar}`}>
        <div className={s.toolbarText}>
          <h3>Como as pessoas usam o site</h3>
          <p>
            Visitas, de onde vieram, o que olharam e quantas viraram contato ou
            compra.
          </p>
        </div>
        <div className={s.controls}>
          <div className={s.segmented} role="group" aria-label="Período">
            {RANGE_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={range === key}
                onClick={() => chooseRange(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`button secondary small ${s.refresh}`}
            onClick={() => fetchReport(range)}
            disabled={pending}
          >
            <RefreshCw
              size={15}
              className={pending ? s.spin : undefined}
              aria-hidden
            />{" "}
            Atualizar
          </button>
          <span className={s.updated} role="status">
            {pending
              ? "Carregando…"
              : updatedAt
                ? `Atualizado às ${clock(updatedAt)}`
                : ""}
          </span>
        </div>
        {optOut !== null && (
          <p className={s.optout}>
            {optOut
              ? "As visitas deste navegador não entram na contagem."
              : "As visitas deste navegador estão sendo contadas."}{" "}
            <button
              type="button"
              className={s.linkButton}
              onClick={toggleOptOut}
            >
              {optOut ? "Desfazer" : "Não contar este navegador"}
            </button>
          </p>
        )}
      </div>

      {error && (
        <div className={s.error} role="alert">
          <TriangleAlert size={18} aria-hidden />
          <span>{error}</span>
          <button
            type="button"
            className={s.linkButton}
            onClick={() => fetchReport(range)}
            disabled={pending}
          >
            Tentar de novo
          </button>
        </div>
      )}

      {!report ? (
        error ? null : (
          <Skeleton />
        )
      ) : !report.ready ? (
        <Notice
          icon={<Database size={20} />}
          title="O analytics ainda não foi ativado no banco de dados"
        >
          Falta um passo do desenvolvedor: rodar no banco a atualização{" "}
          <code>db/013_analytics.sql</code>, que cria o lugar onde as visitas
          ficam guardadas. Depois disso, a contagem começa sozinha e os números
          aparecem aqui. Não é preciso fazer nada nesta tela.
        </Notice>
      ) : (
        <div
          className={s.content}
          aria-busy={pending}
          data-pending={pending || undefined}
        >
          <Realtime data={realtime ?? report.realtime} />
          {empty ? (
            <div className={`admin-panel ${s.empty}`}>
              <h3>Ainda não há visitas neste período</h3>
              <p>
                As visitas aparecem aqui conforme o site é acessado: cada pessoa
                que abre a loja, olha um produto ou clica no WhatsApp entra na
                conta. Escolha um período maior ou volte daqui a pouco.
              </p>
            </div>
          ) : (
            <Report report={report} />
          )}
        </div>
      )}
    </div>
  );
}

/* ---------------- relatório ---------------- */

type Card = {
  key: keyof AnalyticsTotals;
  label: string;
  value: (t: AnalyticsTotals) => string;
  hint?: string;
  sub?: (t: AnalyticsTotals) => string;
  lowerIsBetter?: boolean;
};

const AUDIENCE: Card[] = [
  {
    key: "visitors",
    label: "Visitantes",
    value: (t) => num(t.visitors),
    hint: "Pessoas diferentes",
  },
  {
    key: "sessions",
    label: "Sessões",
    value: (t) => num(t.sessions),
    hint: "Visitas ao site (a mesma pessoa pode voltar)",
  },
  { key: "pageviews", label: "Páginas vistas", value: (t) => num(t.pageviews) },
  {
    key: "pagesPerSession",
    label: "Páginas por sessão",
    value: (t) => dec(t.pagesPerSession),
  },
  {
    key: "avgTimeOnPageMs",
    label: "Tempo médio na página",
    value: (t) => duration(t.avgTimeOnPageMs),
  },
  {
    key: "avgSessionMs",
    label: "Tempo médio da sessão",
    value: (t) => duration(t.avgSessionMs),
  },
  {
    key: "avgScrollPct",
    label: "Rolagem média",
    value: (t) => `${num(t.avgScrollPct)}%`,
    hint: "Quanto da página a pessoa desceu",
  },
  {
    key: "bounceRate",
    label: "Taxa de rejeição",
    value: (t) => pct(t.bounceRate),
    hint: "Saiu logo, sem fazer nada",
    lowerIsBetter: true,
  },
];
const RESULTS: Card[] = [
  {
    key: "whatsappClicks",
    label: "Cliques no WhatsApp",
    value: (t) => num(t.whatsappClicks),
  },
  {
    key: "leads",
    label: "Leads",
    value: (t) => num(t.leads),
    hint: "Responderam o questionário",
  },
  {
    key: "addToCart",
    label: "Adições ao carrinho",
    value: (t) => num(t.addToCart),
  },
  {
    key: "purchases",
    label: "Compras",
    value: (t) => num(t.purchases),
    sub: (t) => `${brl(t.revenue)} em vendas`,
  },
  {
    key: "conversionRate",
    label: "Taxa de conversão",
    value: (t) => pct(t.conversionRate, 2),
    hint: "Sessões que viraram lead ou compra",
  },
];

function Report({ report }: { report: AnalyticsReport }) {
  const { totals, previous, range } = report;
  const compare =
    range.key === "1d"
      ? "as 24 horas anteriores"
      : `os ${RANGES[range.key]} dias anteriores`;

  return (
    <>
      <section className={s.group} aria-labelledby="ax-audience">
        <div className={s.groupHead}>
          <h3 id="ax-audience">Visitas</h3>
          <span>Comparação com {compare}</span>
        </div>
        <div className={s.cards}>
          {AUDIENCE.map((c) => (
            <MetricCard
              key={c.key}
              card={c}
              totals={totals}
              previous={previous}
              compare={compare}
            />
          ))}
        </div>
      </section>

      <section className={s.group} aria-labelledby="ax-results">
        <div className={s.groupHead}>
          <h3 id="ax-results">Resultados</h3>
          <span>Contatos e vendas que vieram do site</span>
        </div>
        <div className={s.cards}>
          {RESULTS.map((c) => (
            <MetricCard
              key={c.key}
              card={c}
              totals={totals}
              previous={previous}
              compare={compare}
            />
          ))}
        </div>
      </section>

      <Panel
        title={range.key === "1d" ? "Visitas por hora" : "Visitas por dia"}
        hint="Passe o mouse ou toque no gráfico para ver os números de cada ponto."
      >
        <TrendChart data={report.timeseries} hourly={range.key === "1d"} />
      </Panel>

      <div className={s.grid2}>
        <Panel
          title="Caminho até a compra"
          hint="Quantas sessões chegaram a cada passo. A porcentagem mostra quantos seguiram do passo anterior."
        >
          <Funnel funnel={report.funnel} />
        </Panel>
        <Panel
          title="Aparelhos e navegadores"
          hint="Por onde as pessoas acessam o site."
        >
          <div className={s.stackedLists}>
            <BarList
              title="Aparelhos"
              items={report.devices.map((d) => ({
                key: d.name,
                label: capitalize(d.name),
                value: d.sessions,
                icon: DEVICE_ICONS[d.name],
              }))}
            />
            <BarList
              title="Navegadores"
              items={report.browsers.map((d) => ({
                key: d.name,
                label: d.name,
                value: d.sessions,
              }))}
              limit={6}
            />
            <BarList
              title="Sistemas"
              items={report.os.map((d) => ({
                key: d.name,
                label: d.name,
                value: d.sessions,
              }))}
              limit={6}
            />
          </div>
        </Panel>
      </div>

      <Panel
        title="Páginas mais vistas"
        hint="Taxa de saída: de cada 100 vezes que a página foi vista, quantas foram a última antes de a pessoa sair do site."
      >
        <DataTable
          label="Páginas mais vistas"
          rows={report.topPages}
          rowKey={(r) => r.path}
          cols={[
            {
              label: "Página",
              render: (r) => <PageCell path={r.path} title={r.title} />,
            },
            {
              label: "Visualizações",
              num: true,
              render: (r) => num(r.pageviews),
            },
            { label: "Visitantes", num: true, render: (r) => num(r.visitors) },
            {
              label: "Tempo médio",
              num: true,
              render: (r) => duration(r.avgTimeMs),
            },
            {
              label: "Rolagem média",
              num: true,
              render: (r) => `${num(r.avgScrollPct)}%`,
            },
            {
              label: "Taxa de saída",
              num: true,
              render: (r) => pct(r.exitRate, 0),
            },
          ]}
        />
      </Panel>

      <div className={s.grid2}>
        <Panel
          title="Páginas de entrada"
          hint="A primeira página que a pessoa abriu. Rejeição alta pode indicar que a página não convenceu."
        >
          <DataTable
            label="Páginas de entrada"
            rows={report.entryPages}
            rowKey={(r) => r.path}
            cols={[
              { label: "Página", render: (r) => <PageCell path={r.path} /> },
              { label: "Sessões", num: true, render: (r) => num(r.sessions) },
              {
                label: "Rejeição",
                num: true,
                render: (r) => pct(r.bounceRate, 0),
              },
            ]}
          />
        </Panel>
        <Panel
          title="Origem do tráfego"
          hint="De onde as pessoas vieram. Conversões = sessões que viraram lead ou compra."
        >
          <DataTable
            label="Origem do tráfego"
            rows={report.sources}
            rowKey={(r) => `${r.source}|${r.medium}`}
            cols={[
              {
                label: "Origem",
                render: (r) => (
                  <span className={s.cellMain}>
                    <strong>{sourceName(r.source, r.medium)}</strong>
                    <small>
                      {r.source} / {r.medium}
                    </small>
                  </span>
                ),
              },
              { label: "Sessões", num: true, render: (r) => num(r.sessions) },
              {
                label: "Visitantes",
                num: true,
                render: (r) => num(r.visitors),
              },
              {
                label: "Conversões",
                num: true,
                render: (r) => num(r.conversions),
              },
            ]}
          />
        </Panel>
      </div>

      <Panel
        title="Campanhas"
        hint="Anúncios e links marcados com UTM (Google Ads, Meta etc.). Mostra o que cada campanha trouxe de contato e venda."
      >
        <DataTable
          label="Campanhas"
          rows={report.campaigns}
          rowKey={(r) => `${r.campaign}|${r.source}|${r.medium}`}
          empty="Nenhuma campanha com UTM neste período. Links de anúncio com utm_campaign aparecem aqui."
          cols={[
            {
              label: "Campanha",
              render: (r) => (
                <span className={s.cellMain}>
                  <strong>{r.campaign || "(sem nome)"}</strong>
                  <small>{sourceName(r.source, r.medium)}</small>
                </span>
              ),
            },
            { label: "Sessões", num: true, render: (r) => num(r.sessions) },
            { label: "Leads", num: true, render: (r) => num(r.leads) },
            { label: "Compras", num: true, render: (r) => num(r.purchases) },
            { label: "Faturamento", num: true, render: (r) => brl(r.revenue) },
          ]}
        />
      </Panel>

      <Panel
        title="Cliques"
        hint="Botões e links clicados, agrupados pelo texto do botão e pelo destino."
      >
        <DataTable
          label="Cliques"
          rows={report.clicks}
          rowKey={(r) => `${r.name}|${r.label}|${r.target}`}
          empty="Nenhum clique registrado neste período."
          cols={[
            {
              label: "Tipo",
              render: (r) => (
                <strong className={s.strong}>{eventLabel(r.name)}</strong>
              ),
            },
            {
              label: "Texto do botão",
              render: (r) => (
                <span className={s.truncate}>{r.label || "—"}</span>
              ),
            },
            {
              label: "Destino",
              render: (r) => (
                <span className={`${s.truncate} ${s.path}`}>
                  {r.target ? shortUrl(r.target) : "—"}
                </span>
              ),
            },
            { label: "Cliques", num: true, render: (r) => num(r.count) },
            { label: "Visitantes", num: true, render: (r) => num(r.visitors) },
          ]}
        />
      </Panel>

      <div className={s.grid2}>
        <Panel
          title="Eventos"
          hint="Ações importantes dentro do site, como abrir o simulador ou enviar a logo."
        >
          <DataTable
            label="Eventos"
            rows={report.events}
            rowKey={(r) => r.name}
            empty="Nenhum evento registrado neste período."
            cols={[
              {
                label: "Ação",
                render: (r) => (
                  <strong className={s.strong}>{eventLabel(r.name)}</strong>
                ),
              },
              { label: "Vezes", num: true, render: (r) => num(r.count) },
              {
                label: "Visitantes",
                num: true,
                render: (r) => num(r.visitors),
              },
              {
                label: "Valor",
                num: true,
                render: (r) => (r.value > 0 ? brl(r.value) : "—"),
              },
            ]}
          />
        </Panel>
        <Panel
          title="Até onde as pessoas rolam"
          hint="De todas as páginas vistas, quantas foram roladas até cada ponto."
        >
          <BarList
            items={report.scrollDepth.map((d) => ({
              key: String(d.pct),
              label:
                d.pct === 100
                  ? "Até o fim da página"
                  : `Pelo menos ${d.pct}% da página`,
              value: d.pageviews,
            }))}
            total={totals.pageviews}
            unit="páginas vistas"
            keepOrder
          />
        </Panel>
      </div>

      <div className={s.grid2}>
        <Panel
          title="Locais"
          hint="Cidade e estado aproximados, pela rede de internet. Não identifica ninguém."
        >
          <BarList
            items={report.locations.map((l) => ({
              key: `${l.region}|${l.city}`,
              label:
                l.city && l.region
                  ? `${l.city} – ${l.region}`
                  : l.city || l.region || "Não identificado",
              value: l.sessions,
            }))}
            total={totals.sessions}
            limit={10}
            empty="Local ainda não identificado neste período."
          />
        </Panel>
        <Panel
          title="Quando as pessoas visitam"
          hint="Sessões por hora do dia e por dia da semana (horário de Brasília)."
        >
          <WhenPanel hours={report.hours} weekdays={report.weekdays} />
        </Panel>
      </div>
    </>
  );
}

/* ---------------- peças ---------------- */

function Notice({
  icon,
  title,
  children,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className={`admin-panel ${s.notice}`}>
      <span className={s.noticeIcon} aria-hidden>
        {icon}
      </span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}

function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`admin-panel ${s.panel}`} aria-labelledby={id}>
      <header className={s.panelHead}>
        <h3 id={id}>{title}</h3>
        {hint && <p>{hint}</p>}
      </header>
      <div className={s.panelBody}>{children}</div>
    </section>
  );
}

function Skeleton() {
  return (
    <div
      className={s.content}
      aria-busy="true"
      aria-label="Carregando os números"
    >
      <div className={`${s.skel} ${s.skelStrip}`} />
      <div className={s.cards}>
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className={`${s.skel} ${s.skelCard}`} />
        ))}
      </div>
      <div className={s.cards}>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className={`${s.skel} ${s.skelCard}`} />
        ))}
      </div>
      <div className={`${s.skel} ${s.skelChart}`} />
    </div>
  );
}

function Realtime({ data }: { data: AnalyticsReport["realtime"] }) {
  const pages = data.pages.slice(0, 6);
  return (
    <section className={`admin-panel ${s.realtime}`} aria-label="Agora no site">
      <div className={s.realtimeMain}>
        <span
          className={s.liveDot}
          data-live={data.visitors > 0 || undefined}
          aria-hidden
        />
        <div>
          <span className={s.realtimeLabel}>Agora no site</span>
          <strong className={s.realtimeValue}>
            {data.visitors > 0
              ? `${num(data.visitors)} ${plural(data.visitors, "pessoa", "pessoas")}`
              : "Ninguém no momento"}
          </strong>
          <small>Últimos 5 minutos · atualiza sozinho a cada 30 s</small>
        </div>
      </div>
      {pages.length > 0 && (
        <ul className={s.realtimePages} aria-label="Páginas abertas agora">
          {pages.map((p) => (
            <li key={p.path}>
              <span className={s.path}>{p.path}</span>
              <b>{num(p.visitors)}</b>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MetricCard({
  card,
  totals,
  previous,
  compare,
}: {
  card: Card;
  totals: AnalyticsTotals;
  previous: AnalyticsTotals;
  compare: string;
}) {
  return (
    <div className={s.card}>
      <span className={s.cardLabel}>{card.label}</span>
      <strong className={s.cardValue}>{card.value(totals)}</strong>
      {card.sub && <span className={s.cardSub}>{card.sub(totals)}</span>}
      <Trend
        current={Number(totals[card.key])}
        previous={Number(previous[card.key])}
        lowerIsBetter={card.lowerIsBetter}
        compare={compare}
      />
      {card.hint && <span className={s.cardHint}>{card.hint}</span>}
    </div>
  );
}

function Trend({
  current,
  previous,
  lowerIsBetter,
  compare,
}: {
  current: number;
  previous: number;
  lowerIsBetter?: boolean;
  compare: string;
}) {
  const d = delta(current, previous);
  if (d === null)
    return <span className={s.trend}>Sem dados para comparar</span>;
  if (Math.abs(d) < 0.005)
    return (
      <span className={s.trend} title={`Igual a ${compare}`}>
        <Minus size={14} aria-hidden /> estável
      </span>
    );
  const up = d > 0;
  const good = lowerIsBetter ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  const text = `${up ? "+" : "−"}${pct(Math.abs(d), Math.abs(d) < 0.1 ? 1 : 0)}`;
  return (
    <span className={s.trend} data-tone={good ? "good" : "bad"}>
      <span className={s.trendBadge}>
        <Icon size={14} aria-hidden />
        <span className={s.srOnly}>{up ? "subiu" : "caiu"}</span> {text}
      </span>
      <span className={s.srOnly}>em relação a {compare}</span>
    </span>
  );
}

function PageCell({ path, title }: { path: string; title?: string }) {
  const clean = title?.replace(/\s*\|\s*Expressão Uniformes\s*$/i, "").trim();
  return (
    <span className={s.cellMain}>
      {clean ? <strong>{clean}</strong> : null}
      <span className={s.path}>{path}</span>
    </span>
  );
}

type Col<T> = { label: string; num?: boolean; render: (row: T) => ReactNode };

function DataTable<T>({
  rows,
  cols,
  rowKey,
  label,
  empty = "Nada registrado neste período.",
  limit = 10,
}: {
  rows: T[];
  cols: Col<T>[];
  rowKey: (row: T) => string;
  label: string;
  empty?: string;
  limit?: number;
}) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <p className={s.emptySmall}>{empty}</p>;
  const shown = all ? rows : rows.slice(0, limit);
  return (
    <>
      <div
        className={s.tableWrap}
        tabIndex={0}
        role="region"
        aria-label={`${label} (role para o lado para ver todas as colunas)`}
      >
        <table className={s.table}>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.label} scope="col" data-num={c.num || undefined}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)}>
                {cols.map((c) => (
                  <td key={c.label} data-num={c.num || undefined}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <button
          type="button"
          className={`${s.linkButton} ${s.more}`}
          onClick={() => setAll(!all)}
        >
          {all ? "Mostrar menos" : `Mostrar todas (${rows.length})`}
        </button>
      )}
    </>
  );
}

type BarItem = {
  key: string;
  label: string;
  value: number;
  icon?: typeof Smartphone;
};

function BarList({
  title,
  items,
  total,
  unit = "sessões",
  limit,
  keepOrder,
  empty = "Nada registrado neste período.",
}: {
  title?: string;
  items: BarItem[];
  /** base da porcentagem; sem ela, a soma dos itens */
  total?: number;
  unit?: string;
  limit?: number;
  keepOrder?: boolean;
  empty?: string;
}) {
  const sorted = keepOrder
    ? items
    : [...items].sort((a, b) => b.value - a.value);
  const base = total ?? items.reduce((a, b) => a + b.value, 0);
  let shown = sorted;
  if (limit && sorted.length > limit) {
    const rest = sorted.slice(limit - 1).reduce((a, b) => a + b.value, 0);
    shown = [
      ...sorted.slice(0, limit - 1),
      { key: "__outros", label: "Outros", value: rest },
    ];
  }
  const max = Math.max(1, ...shown.map((i) => i.value));
  return (
    <div className={s.barList}>
      {title && <h4>{title}</h4>}
      {!shown.length ? (
        <p className={s.emptySmall}>{empty}</p>
      ) : (
        <ul>
          {shown.map((i) => {
            const Icon = i.icon;
            const share = base ? i.value / base : 0;
            return (
              <li
                key={i.key}
                title={`${i.label}: ${num(i.value)} ${unit} (${pct(share)})`}
              >
                <div className={s.barRow}>
                  <span className={s.barLabel}>
                    {Icon && <Icon size={14} aria-hidden />}
                    {i.label}
                  </span>
                  <span className={s.barValue}>
                    {num(i.value)} <small>{pct(share, 0)}</small>
                  </span>
                </div>
                <span className={s.track} aria-hidden>
                  <span
                    className={s.fill}
                    style={{ width: `${(i.value / max) * 100}%` }}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Funnel({ funnel }: { funnel: AnalyticsReport["funnel"] }) {
  const byStep = new Map(funnel.map((f) => [f.step, f.sessions]));
  const steps = FUNNEL_STEPS.filter((f) => f.step !== "lead").map((f) => ({
    ...f,
    sessions: byStep.get(f.step) ?? 0,
  }));
  const lead = byStep.get("lead") ?? 0;
  const leadLabel =
    FUNNEL_STEPS.find((f) => f.step === "lead")?.label ?? "Deixou contato";
  const top = steps[0]?.sessions ?? 0;
  const max = Math.max(1, ...steps.map((f) => f.sessions), lead);
  if (!top) return <p className={s.emptySmall}>Sem sessões neste período.</p>;
  return (
    <div className={s.funnel}>
      <ol>
        {steps.map((f, i) => {
          const prev = i > 0 ? steps[i - 1].sessions : 0;
          return (
            <li key={f.step}>
              <div className={s.barRow}>
                <span className={s.barLabel}>
                  <span className={s.stepNum}>{i + 1}</span>
                  {f.label}
                </span>
                <span className={s.barValue}>{num(f.sessions)}</span>
              </div>
              <span className={s.track} aria-hidden>
                <span
                  className={s.fill}
                  style={{
                    width: `${Math.min(100, (f.sessions / max) * 100)}%`,
                  }}
                />
              </span>
              <span className={s.funnelMeta}>
                {i === 0
                  ? "Todas as sessões"
                  : `${prev ? pct(f.sessions / prev) : "—"} do passo anterior · ${pct(f.sessions / top)} do total`}
              </span>
            </li>
          );
        })}
      </ol>
      <div className={s.funnelLead}>
        <div className={s.barRow}>
          <span className={s.barLabel}>{leadLabel}</span>
          <span className={s.barValue}>{num(lead)}</span>
        </div>
        <span className={s.track} aria-hidden>
          <span
            className={`${s.fill} ${s.fillAlt}`}
            style={{ width: `${Math.min(100, (lead / max) * 100)}%` }}
          />
        </span>
        <span className={s.funnelMeta}>
          Outro caminho, para pedidos de fabricação · {pct(lead / top)} das
          sessões
        </span>
      </div>
    </div>
  );
}

function WhenPanel({
  hours,
  weekdays,
}: {
  hours: number[];
  weekdays: number[];
}) {
  const maxH = Math.max(0, ...hours);
  const maxW = Math.max(0, ...weekdays);
  const peakH = maxH ? hours.indexOf(maxH) : -1;
  const peakW = maxW ? weekdays.indexOf(maxW) : -1;
  return (
    <div className={s.when}>
      <div>
        <div className={s.whenHead}>
          <h4>Hora do dia</h4>
          {peakH >= 0 && (
            <span>
              Pico: {String(peakH).padStart(2, "0")}h às{" "}
              {String((peakH + 1) % 24).padStart(2, "0")}h
            </span>
          )}
        </div>
        <ul className={s.heat} aria-label="Sessões por hora do dia">
          {Array.from({ length: 24 }, (_, h) => {
            const v = hours[h] ?? 0;
            const level = maxH ? v / maxH : 0;
            return (
              <li
                key={h}
                style={{
                  ["--level" as string]: `${Math.round(8 + level * 92)}%`,
                }}
                data-zero={v === 0 || undefined}
                title={`${String(h).padStart(2, "0")}h: ${num(v)} ${plural(v, "sessão", "sessões")}`}
                aria-label={`${h} horas: ${num(v)} ${plural(v, "sessão", "sessões")}`}
              />
            );
          })}
        </ul>
        <div className={s.heatAxis} aria-hidden>
          <span>0h</span>
          <span>6h</span>
          <span>12h</span>
          <span>18h</span>
          <span>23h</span>
        </div>
        <div className={s.heatScale} aria-hidden>
          <span>menos</span>
          <i />
          <span>mais</span>
        </div>
      </div>
      <div>
        <div className={s.whenHead}>
          <h4>Dia da semana</h4>
          {peakW >= 0 && <span>Mais movimento: {WEEKDAYS_LONG[peakW]}</span>}
        </div>
        <ul className={s.weekdays} aria-label="Sessões por dia da semana">
          {WEEKDAYS.map((d, i) => {
            const v = weekdays[i] ?? 0;
            return (
              <li
                key={d}
                title={`${WEEKDAYS_LONG[i]}: ${num(v)} ${plural(v, "sessão", "sessões")}`}
              >
                <span className={s.weekValue}>{num(v)}</span>
                <span className={s.weekTrack}>
                  <span
                    className={s.weekFill}
                    style={{
                      height: `${maxW ? Math.max(2, (v / maxW) * 100) : 0}%`,
                    }}
                  />
                </span>
                <span className={s.weekLabel}>{d}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/* ---------------- gráfico de linha (SVG) ---------------- */

/** Teto "redondo" do eixo e o passo da grade (ex.: 87 → 100, de 25 em 25). */
function niceScale(max: number, ticks = 4) {
  if (max <= 0) return { top: ticks, step: 1 };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) ?? 10 * mag;
  return {
    top: Math.max(step * ticks, Math.ceil(max / step) * step),
    step: Math.max(1, step),
  };
}

function TrendChart({
  data,
  hourly,
}: {
  data: AnalyticsReport["timeseries"];
  hourly: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [active, setActive] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setWidth(Math.max(280, Math.round(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = width < 520 ? 220 : 280;
  const pad = { top: 14, right: 14, bottom: 30, left: width < 520 ? 34 : 44 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const n = data.length;

  const geo = useMemo(() => {
    const maxV = Math.max(
      0,
      ...data.map((d) => Math.max(d.visitors, d.pageviews)),
    );
    const { top, step } = niceScale(maxV);
    const x = (i: number) =>
      pad.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = (v: number) => pad.top + innerH - (v / top) * innerH;
    const line = (key: "visitors" | "pageviews") =>
      data
        .map(
          (d, i) =>
            `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`,
        )
        .join(" ");
    const area = n
      ? `${line("visitors")} L${x(n - 1).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`
      : "";
    const ticks: number[] = [];
    for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
    const every = Math.max(
      1,
      Math.ceil(n / Math.max(2, Math.floor(innerW / (hourly ? 44 : 56)))),
    );
    return {
      x,
      y,
      visitors: line("visitors"),
      pageviews: line("pageviews"),
      area,
      ticks,
      every,
    };
  }, [data, n, innerW, innerH, pad.left, pad.top, hourly]);

  const totals = useMemo(
    () =>
      data.reduce(
        (a, d) => ({
          visitors: a.visitors + d.visitors,
          pageviews: a.pageviews + d.pageviews,
        }),
        { visitors: 0, pageviews: 0 },
      ),
    [data],
  );

  const pick = (e: PointerEvent<SVGRectElement>) => {
    if (!n) return;
    const rect = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = n <= 1 ? 0 : Math.round(((px - pad.left) / innerW) * (n - 1));
    setActive(Math.min(n - 1, Math.max(0, i)));
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!n) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      setActive((a) =>
        Math.min(n - 1, Math.max(0, (a ?? (dir > 0 ? -1 : n)) + dir)),
      );
    } else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(n - 1);
    else if (e.key === "Escape") setActive(null);
  };

  if (!n) return <p className={s.emptySmall}>Sem visitas neste período.</p>;

  const point = active !== null ? data[active] : null;
  const tipLeft =
    active !== null ? Math.min(Math.max(geo.x(active), 80), width - 80) : 0;

  return (
    <div className={s.chart}>
      <ul className={s.legend}>
        <li>
          <i className={s.swatch1} aria-hidden /> Visitantes{" "}
          <b>{num(totals.visitors)}</b>
        </li>
        <li>
          <i className={s.swatch2} aria-hidden /> Páginas vistas{" "}
          <b>{num(totals.pageviews)}</b>
        </li>
        {hourly && (
          <li className={s.legendNote}>Visitantes somados por hora</li>
        )}
      </ul>
      <div
        ref={wrap}
        className={s.plot}
        tabIndex={0}
        role="group"
        aria-label={`Gráfico de visitantes e páginas vistas ${hourly ? "por hora" : "por dia"}. Use as setas para ver cada ponto.`}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
      >
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden
        >
          {geo.ticks.map((t) => (
            <g key={t}>
              <line
                className={s.grid}
                x1={pad.left}
                x2={width - pad.right}
                y1={geo.y(t)}
                y2={geo.y(t)}
              />
              <text
                className={s.axis}
                x={pad.left - 8}
                y={geo.y(t)}
                dy="0.32em"
                textAnchor="end"
              >
                {num(t)}
              </text>
            </g>
          ))}
          {data.map((d, i) =>
            i % geo.every === 0 ||
            (i === n - 1 && (n - 1) % geo.every > geo.every / 2) ? (
              <text
                key={d.bucket}
                className={s.axis}
                x={geo.x(i)}
                y={height - 9}
                textAnchor={
                  n > 1 && i === 0
                    ? "start"
                    : n > 1 && i === n - 1
                      ? "end"
                      : "middle"
                }
              >
                {d.label}
              </text>
            ) : null,
          )}
          <path className={s.area} d={geo.area} />
          <path className={s.line1} d={geo.visitors} />
          <path className={s.line2} d={geo.pageviews} />
          {active !== null && point && (
            <g>
              <line
                className={s.cursor}
                x1={geo.x(active)}
                x2={geo.x(active)}
                y1={pad.top}
                y2={pad.top + innerH}
              />
              <circle
                className={s.dot2}
                cx={geo.x(active)}
                cy={geo.y(point.pageviews)}
                r={4.5}
              />
              <circle
                className={s.dot1}
                cx={geo.x(active)}
                cy={geo.y(point.visitors)}
                r={4.5}
              />
            </g>
          )}
          <rect
            x={pad.left}
            y={pad.top}
            width={Math.max(1, innerW)}
            height={innerH}
            fill="transparent"
            style={{ touchAction: "pan-y" }}
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
          />
        </svg>
        {point && (
          <div className={s.tooltip} style={{ left: tipLeft }} aria-hidden>
            <strong>{point.label}</strong>
            <span>
              <i className={s.swatch1} /> Visitantes{" "}
              <b>{num(point.visitors)}</b>
            </span>
            <span>
              <i className={s.swatch2} /> Páginas vistas{" "}
              <b>{num(point.pageviews)}</b>
            </span>
            <span className={s.tooltipMuted}>
              Sessões <b>{num(point.sessions)}</b>
            </span>
          </div>
        )}
        <p className={s.srOnly} aria-live="polite">
          {point
            ? `${point.label}: ${num(point.visitors)} visitantes, ${num(point.pageviews)} páginas vistas, ${num(point.sessions)} sessões.`
            : ""}
        </p>
      </div>
      {/* tabela só para leitor de tela; o div segura a largura (uma <table> não encolhe até 1 px) */}
      <div className={s.srOnly}>
        <table>
          <caption>Visitas {hourly ? "por hora" : "por dia"}</caption>
          <thead>
            <tr>
              <th scope="col">{hourly ? "Hora" : "Dia"}</th>
              <th scope="col">Visitantes</th>
              <th scope="col">Sessões</th>
              <th scope="col">Páginas vistas</th>
            </tr>
          </thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.bucket}>
                <th scope="row">{d.label}</th>
                <td>{d.visitors}</td>
                <td>{d.sessions}</td>
                <td>{d.pageviews}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
