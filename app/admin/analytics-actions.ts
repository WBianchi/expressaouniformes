"use server";
// Painel → Analytics: relatório do período escolhido (só com a sessão de admin).
import { isAdmin } from "@/lib/admin-auth";
import { RANGES, type AnalyticsReport, type RangeKey } from "@/lib/analytics";
import { getAnalyticsReport } from "@/lib/analytics-server";

export async function loadAnalytics(range: RangeKey): Promise<{ ok: true; report: AnalyticsReport } | { ok: false; error: string }> {
  try {
    if (typeof range !== "string" || !Object.hasOwn(RANGES, range)) return { ok: false, error: "Período inválido." };
    if (!(await isAdmin())) return { ok: false, error: "Sessão expirada. Entre no painel novamente." };
    return { ok: true, report: await getAnalyticsReport(range) };
  } catch {
    return { ok: false, error: "Não foi possível carregar o analytics. Tente de novo em instantes." };
  }
}
