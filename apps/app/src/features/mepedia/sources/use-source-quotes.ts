/**
 * The person's own words for the message sources a screen draws, so each row can lead with them (./view `rowQuote`): the quote a fact keeps of
 * its source where there is one, else the message itself, read from the conversation where that may be shown (./use-message-words). A fact's own
 * quote always wins. Held for as long as the screen is.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";
import { useMemo } from "react";

import { useMepediaSource, useNotedState } from "../noted/use-noted";
import { useMessageWords } from "./use-message-words";
import { useSourcesState } from "./use-sources";
import { quotesBySource } from "./view";

export function useSourceQuotes(given: readonly ListedSource[]): ReadonlyMap<string, string> {
  // a screen hands over a list it makes afresh each draw: it is the same sources while their ids and fact counts are, and only then worked out again
  const key = given.map((each) => `${each.source}:${each.facts}:${each.state ?? ""}`).join(",");
  const sources = useMemo(() => given, [key]);
  const mepedia = useMepediaSource();
  const lines = useNotedState(mepedia.noted).lines;
  const listed = useSourcesState(mepedia.sources);
  // the sources the screen knows are all of them only when the list is read to its end
  const universe = useMemo(() => ({ sources: listed.sources, complete: !listed.more && (listed.status === "ready" || listed.status === "stale") }), [listed]);
  const words = useMessageWords(sources, lines, universe);
  const own = useMemo(() => quotesBySource(lines, sources), [lines, sources]);
  return useMemo(() => new Map([...words, ...own]), [words, own]);
}
