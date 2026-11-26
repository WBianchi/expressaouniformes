-- Analytics próprio da loja (painel → Analytics): visitas, cliques, rolagem, tempo na página e
-- eventos do funil. Sem IP e sem dados pessoais: o visitante é um id aleatório guardado no
-- navegador (localStorage) e a sessão expira após 30 min parada (sessionStorage).
CREATE TABLE IF NOT EXISTS expressao.analytics_events (
  id bigserial PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  -- pageview | engage (tempo e rolagem de uma página vista) | click | event
  type text NOT NULL CHECK (type IN ('pageview','engage','click','event')),
  -- click/event: nome canônico (lib/analytics.ts → EVENT_NAMES); pageview/engage: vazio
  name text NOT NULL DEFAULT '',
  visitor_id text NOT NULL,
  session_id text NOT NULL,
  -- id da página vista (liga o engage ao pageview)
  pv_id text NOT NULL,
  path text NOT NULL,
  title text NOT NULL DEFAULT '',
  -- origem da sessão (gravada em todos os eventos para simplificar as consultas)
  referrer text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT '',
  medium text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  term text NOT NULL DEFAULT '',
  -- aparelho e local (país/estado/cidade vêm do cabeçalho da Vercel, nunca o IP)
  device text NOT NULL DEFAULT '',
  browser text NOT NULL DEFAULT '',
  os text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  region text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  screen_w integer,
  -- engage: tempo visível na página (ms) e rolagem máxima (0–100)
  duration_ms integer,
  scroll_pct smallint,
  -- click: texto do botão/link e destino
  label text NOT NULL DEFAULT '',
  target text NOT NULL DEFAULT '',
  -- event: valor (ex.: total da compra) e detalhes
  value numeric(12,2),
  props jsonb
);
CREATE INDEX IF NOT EXISTS analytics_ts_idx ON expressao.analytics_events (ts DESC);
CREATE INDEX IF NOT EXISTS analytics_type_ts_idx ON expressao.analytics_events (type, ts DESC);
CREATE INDEX IF NOT EXISTS analytics_session_idx ON expressao.analytics_events (session_id);
CREATE INDEX IF NOT EXISTS analytics_pv_idx ON expressao.analytics_events (pv_id);
