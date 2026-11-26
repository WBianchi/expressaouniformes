"use client";
// Rastreador do analytics próprio, montado só no layout da loja (nunca no /admin).
// Página vista a cada troca de rota; tempo, rolagem e cliques ficam em lib/analytics-client.ts.
// useSearchParams exige <Suspense> em volta (ver app/(store)/layout.tsx).
import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { navigationIntentRecent, startTracking, trackPageview } from "@/lib/analytics-client";

export function Tracker() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  const last = useRef<{ path: string; search: string } | null>(null);

  // ouvintes globais (cliques, rolagem, aba escondida, saída da página)
  useEffect(() => startTracking(), []);

  useEffect(() => {
    const prev = last.current;
    last.current = { path: pathname, search };
    // caminho novo = página vista; só a query mudou = só conta se foi navegação (link, voltar)
    if (!prev || prev.path !== pathname) trackPageview(pathname);
    else if (prev.search !== search && navigationIntentRecent()) trackPageview(pathname);
  }, [pathname, search]);

  return null;
}
