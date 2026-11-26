import type { MetadataRoute } from "next";
import { categories, products } from "@/lib/catalog";
import { syncCatalog } from "@/lib/listings-server";
import { SITE_URL } from "@/lib/site-url";

// refeito a cada hora: anúncios e categorias criados no painel entram sem novo deploy
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await syncCatalog();
  const now = new Date();
  const page = (path: string, priority: number, changeFrequency: "daily" | "weekly" | "monthly" = "weekly") => ({
    url: `${SITE_URL}${path}`,
    lastModified: now,
    changeFrequency,
    priority,
  });
  return [
    page("/", 1, "daily"),
    page("/loja", 0.9, "daily"),
    page("/loja?tipo=stock", 0.8),
    page("/loja?tipo=custom", 0.8),
    page("/orcamento", 0.7, "monthly"),
    page("/contato", 0.5, "monthly"),
    page("/privacidade", 0.2, "monthly"),
    ...categories.map((c) => page(`/loja?categoria=${c.slug}`, 0.7)),
    ...products.map((p) => page(`/produto/${p.slug}`, 0.9)),
  ];
}
