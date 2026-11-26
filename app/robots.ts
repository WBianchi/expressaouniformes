import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site-url";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // páginas pessoais, de compra e do painel não entram na busca
      disallow: ["/admin", "/api/", "/login", "/conta", "/carrinho", "/checkout", "/pedido/", "/favoritos", "/*/simulador"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
