/**
 * The facts list of an import, browsed: narrowed to one kind of page the facts sit on (the same kinds, in the same words, as the breakdown above it,
 * "What it was about", and the private ones apart), and drawn `ROWS` at a time with a way to show more. Pure.
 *
 *   kindsOf(rows)                   // [{ id: "person", label: "Person", n: 97 }, …]: the kinds the facts are of, the most first
 *   narrow(rows, kind)              // the facts of a kind (all of them for none)
 *   emptyWords(list, ended, status) // what an empty list says
 *   more(shown, total)              // how many the next press adds, or 0 when all are shown
 */
import { t } from "@lingui/core/macro";

import type { Kind } from "../types";
import { KIND_WORD } from "../words";
import type { LiveFact } from "./live-view";
import { ROWS } from "./live-view";
import type { StatusView } from "./status-view";

export type FactKind = Kind | "private";

/** The kinds the facts are of, with how many each holds, the most first (the breakdown's own order). A fact no page holds yet is of none. */
export function kindsOf(rows: readonly Pick<LiveFact, "kind">[]): { id: FactKind; label: string; n: number }[] {
  const count = new Map<FactKind, number>();
  for (const row of rows) if (row.kind !== undefined) count.set(row.kind, (count.get(row.kind) ?? 0) + 1);
  const label = (id: FactKind): string => (id === "private" ? t`Private` : KIND_WORD[id]);
  return [...count].map(([id, n]) => ({ id, label: label(id), n })).sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
}

export function narrow<T extends Pick<LiveFact, "kind">>(rows: readonly T[], kind: FactKind | null): readonly T[] {
  return kind === null ? rows : rows.filter((row) => row.kind === kind);
}

/** What the next "Show more" adds: a page of `ROWS`, or what is left. */
export const more = (shown: number, total: number): number => Math.max(0, Math.min(ROWS, total - shown));

/**
 * What an empty list says: that its rows come as the import is read, until the import has ended (sending included); after that what the server says came of
 * it (`status.line`: "Nothing new. It was all there already.", "None of its facts are kept now."), and nothing where it has said nothing.
 */
export function emptyWords(list: "facts" | "pages", ended: boolean, status?: Pick<StatusView, "line">): string | undefined {
  if (!ended) return list === "facts" ? t`Facts show up here as they are read.` : t`Pages show up here as their facts are read.`;
  return status?.line;
}
