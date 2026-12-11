/**
 * The words of the message behind a source whose facts carry no quote, read from the conversation one message at a time
 * (./message-words says which, and why only those). Held for as long as the screen is.
 */
import type { ListedSource } from "@sylo/protocol/client/frames";
import { useEffect, useMemo, useState } from "react";

import { readAround } from "@/features/chat/open-message-reader";

import type { NotedLine } from "../noted/source";
import { type MessageAsk, messagesToRead, readMessage, type Universe, withMessageWords } from "./message-words";
import { quotesBySource } from "./view";

/** What the reads so far found, by source: its words, or null where there were none to be had (gone, offline, no words of its own). */
type Read = ReadonlyMap<string, string | null>;

/** The words of the messages read for these sources, only where they may stand (./message-words): what a fact's own "Came from" says when it has no quote. */
export function useMessageWords(sources: readonly ListedSource[], lines: readonly NotedLine[], universe?: Universe): ReadonlyMap<string, string> {
  return useSourceWords(sources, lines, universe).words;
}

function useSourceWords(sources: readonly ListedSource[], lines: readonly NotedLine[], universe?: Universe): { readonly words: ReadonlyMap<string, string> } {
  const [read, setRead] = useState<Read>(new Map());
  const own = useMemo(() => quotesBySource(lines, sources), [lines, sources]);
  const next: MessageAsk | undefined = useMemo(
    () => messagesToRead(sources, lines, own, new Set(read.keys()), universe)[0],
    [sources, lines, own, read, universe],
  );
  const key = next === undefined ? "" : `${next.source}:${next.seq}:${next.thread ?? ""}`;

  // one read at a time, each answered before the next is asked: a screen of rows never floods the connection
  useEffect(() => {
    if (next === undefined) return;
    let live = true;
    let cancel = () => {};
    void readMessage(next, (target, each) => {
      const asking = readAround(target, each);
      cancel = asking.cancel;
      return asking;
    }).then((words) => {
      if (live) setRead((before) => new Map(before).set(next.source, words));
    });
    return () => {
      live = false;
      cancel();
    };
    // `key` is what `next` names; the object itself is new each time the lists are
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const got = useMemo(() => new Map([...read].flatMap(([source, each]) => (each === null ? [] : [[source, each] as const]))), [read]);
  const words = useMemo(() => withMessageWords(new Map(), sources, lines, got, universe), [sources, lines, got, universe]);
  return { words };
}
