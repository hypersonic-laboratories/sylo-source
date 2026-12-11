import type { Href } from "expo-router";

/** The route of a Mepedia page, or of one fact on it (its receipt opened). */
export function pageHref(page: string, fact?: string): Href {
  const base = `/mepedia/${encodeURIComponent(page)}`;
  return (fact === undefined ? base : `${base}?open=${encodeURIComponent(fact)}`) as Href;
}
