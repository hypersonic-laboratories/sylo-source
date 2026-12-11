/**
 * What a fact sheet's From row says and where it goes: the source's own screen, always (the same place a tap on a source goes anywhere), which
 * holds the link to the message or the side chat and then every fact from it.
 *
 *   fromRows(line, find, now)    one row for each place the fact was learned, the first being where it was first learned
 */
import type { ListedSource } from "@sylo/protocol/client/frames";

import type { NotedLine } from "../noted/source";

import { type FactSourceView, factSources, type ThreadTitle } from "./view";

export type FromRow = FactSourceView & { href: string };

export function fromRows(
  line: NotedLine,
  find: (id: string) => ListedSource | undefined,
  now: number,
  messageWords?: ReadonlyMap<string, string>,
  threadTitle?: ThreadTitle,
): FromRow[] {
  return factSources(line, find, now, messageWords, threadTitle).map((view) => ({ ...view, href: `/mepedia/sources/${view.id}` }));
}
