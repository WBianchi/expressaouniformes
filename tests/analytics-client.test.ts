import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attributionFrom,
  cleanHref,
  cleanProps,
  cleanValue,
  clickName,
  hasCampaign,
  isValidId,
  makeId,
  scrollPercent,
  sessionAlive,
  shortLabel,
} from "../lib/analytics-client.ts";
import { SESSION_IDLE_MS, batchSchema } from "../lib/analytics.ts";

const HOST = "expressaouniformes.com.br";

test("id aleatório cabe no contrato (8–64, [A-Za-z0-9_-])", () => {
  const a = makeId();
  const b = makeId((bytes) => bytes.fill(7));
  assert.ok(isValidId(a));
  assert.equal(b, "07".repeat(16));
  assert.notEqual(makeId(), makeId());
  assert.equal(isValidId("curto"), false);
  assert.equal(isValidId("tem espaço aqui"), false);
});

test("sessão expira depois de SESSION_IDLE_MS parada", () => {
  const now = 1_800_000_000_000;
  const s = { id: makeId(), last: now - 1000, attr: { ref: "", source: "direto", medium: "(nenhum)", campaign: "", content: "", term: "" } };
  assert.equal(sessionAlive(s, now), true);
  assert.equal(sessionAlive({ ...s, last: now - SESSION_IDLE_MS }, now), false);
  assert.equal(sessionAlive({ ...s, id: "x" }, now), false);
  assert.equal(sessionAlive(null, now), false);
});

test("atribuição: UTM manda, depois gclid/fbclid, depois referrer", () => {
  const utm = attributionFrom("?utm_source=Instagram&utm_medium=stories&utm_campaign=black&utm_content=v1&utm_term=camisa", "https://www.google.com/", HOST);
  assert.deepEqual(utm, { ref: "https://www.google.com/", source: "instagram", medium: "stories", campaign: "black", content: "v1", term: "camisa" });
  assert.equal(attributionFrom("?gclid=abc", "", HOST).source, "google");
  assert.equal(attributionFrom("?gclid=abc", "", HOST).medium, "cpc");
  assert.equal(attributionFrom("?fbclid=abc", "", HOST).source, "meta");
  assert.equal(attributionFrom("", "https://l.instagram.com/?u=x", HOST).source, "instagram");
  // referrer sem query e o próprio site não conta como origem
  assert.equal(attributionFrom("", "https://busca.exemplo.com/r?q=meu+nome", HOST).ref, "https://busca.exemplo.com/r");
  const own = attributionFrom("", `https://www.${HOST}/loja`, HOST);
  assert.equal(own.ref, "");
  assert.equal(own.source, "direto");
  assert.equal(attributionFrom("", "", HOST).source, "direto");
  assert.equal(hasCampaign("?utm_source=x"), true);
  assert.equal(hasCampaign("?fbclid=1"), true);
  assert.equal(hasCampaign("?cor=azul"), false);
});

test("rolagem: (scrollY + janela) / página, limitada a 0–100; página que não rola = 100", () => {
  assert.equal(scrollPercent(0, 800, 800), 100);
  assert.equal(scrollPercent(0, 800, 500), 100);
  assert.equal(scrollPercent(0, 800, 3200), 25);
  assert.equal(scrollPercent(1200, 800, 3200), 63);
  assert.equal(scrollPercent(2400, 800, 3200), 100);
  assert.equal(scrollPercent(5000, 800, 3200), 100);
  assert.equal(scrollPercent(-50, 800, 3200), 25);
  assert.equal(scrollPercent(0, 0, 0), 100);
});

test("nome do clique a partir de data-track, href e classe", () => {
  assert.equal(clickName({ track: "lead_submit", href: "/x", ownHost: HOST }), "lead_submit");
  assert.equal(clickName({ track: "nome-invalido", className: "btn", ownHost: HOST }), "cta_click");
  assert.equal(clickName({ href: "https://wa.me/5511999999999?text=oi", ownHost: HOST }), "whatsapp_click");
  assert.equal(clickName({ href: "https://api.whatsapp.com/send?phone=55", ownHost: HOST }), "whatsapp_click");
  assert.equal(clickName({ href: "tel:+551130000000", ownHost: HOST }), "phone_click");
  assert.equal(clickName({ href: "mailto:contato@x.com", ownHost: HOST }), "email_click");
  assert.equal(clickName({ href: "https://instagram.com/loja", className: "btn btn-primary", ownHost: HOST }), "outbound_click");
  assert.equal(clickName({ href: `https://www.${HOST}/loja`, className: "btn btn-primary", ownHost: HOST }), "cta_click");
  assert.equal(clickName({ href: `https://${HOST}/loja`, className: "card", ownHost: HOST }), "click");
  assert.equal(clickName({ className: "button-ghost", ownHost: HOST }), "click");
  assert.equal(clickName({ className: "x button", ownHost: HOST }), "cta_click");
  assert.equal(clickName({ ownHost: HOST }), "click");
});

test("destino do clique sem dados pessoais", () => {
  // o texto do WhatsApp leva nome e empresa: a query sai
  assert.equal(cleanHref("https://wa.me/5511999999999?text=Ol%C3%A1%2C%20sou%20o%20Jo%C3%A3o", HOST), "wa.me/5511999999999");
  assert.equal(cleanHref("https://instagram.com/", HOST), "instagram.com");
  assert.equal(cleanHref("mailto:contato@x.com?subject=Pedido", HOST), "mailto:contato@x.com");
  assert.equal(cleanHref(`https://${HOST}/loja?categoria=camisetas`, HOST), "/loja?categoria=camisetas");
  assert.equal(cleanHref(`https://${HOST}/loja?${"q=".padEnd(80, "x")}`, HOST), "/loja");
  assert.equal(cleanHref("javascript:void(0)", HOST), "");
  assert.equal(cleanHref("", HOST), "");
});

test("rótulo curto, props e valor dentro do contrato", () => {
  assert.equal(shortLabel("  Comprar \n agora ", "aria"), "Comprar agora");
  assert.equal(shortLabel("", "  ", "Abrir menu"), "Abrir menu");
  assert.equal(shortLabel("x".repeat(300)).length, 120);
  assert.deepEqual(cleanProps({ q: "a".repeat(300), n: 3, ok: true, bad: Number.NaN }), { q: "a".repeat(200), n: 3, ok: true });
  assert.equal(cleanProps({}), undefined);
  assert.equal(cleanValue(123.456), 123.46);
  assert.equal(cleanValue(-1), undefined);
  assert.equal(cleanValue(Number.POSITIVE_INFINITY), undefined);
  assert.equal(cleanValue(99_000_000), 10_000_000);
});

test("lote montado pelo rastreador passa no schema da rota", () => {
  const pv = makeId();
  const batch = {
    v: 1 as const,
    vid: makeId(),
    sid: makeId(),
    attr: attributionFrom("?utm_source=google&utm_medium=cpc", "", HOST),
    events: [
      { t: "pageview" as const, pv, path: "/loja", at: Date.now(), title: "Loja", ref: "", sw: 1440 },
      { t: "engage" as const, pv, path: "/loja", at: Date.now(), ms: 12_345, scroll: scrollPercent(400, 800, 2400) },
      { t: "click" as const, pv, path: "/loja", name: clickName({ href: "https://wa.me/55", ownHost: HOST }), label: shortLabel("WhatsApp"), href: cleanHref("https://wa.me/55?text=oi", HOST) },
      { t: "event" as const, pv, path: "/loja", name: "add_to_cart" as const, value: cleanValue(199.9), props: cleanProps({ slug: "camiseta", qty: 10 }) },
    ],
  };
  const r = batchSchema.safeParse(batch);
  assert.ok(r.success, r.success ? "" : JSON.stringify(r.error.issues));
});
