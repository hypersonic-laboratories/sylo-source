import type { Answer } from "@/features/search/model";

/** Preserve existing matches, but distinguish an incomplete list from a real miss. */
export function sessionSearchAnswer<Row>(rows: readonly Row[], freshness: { checking: boolean; unavailable?: boolean }): Answer<Row> {
  if (rows.length > 0) return { status: "ready", rows };
  if (freshness.checking) return { status: "loading" };
  if (freshness.unavailable) return { status: "failed", why: "offline" };
  return { status: "ready", rows };
}
