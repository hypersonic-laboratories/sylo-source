/** The hooks of ./stable-turn: a turn row that holds still while only its words grow, and the words themselves for the text that draws them. */
import { useRef, useSyncExternalStore } from "react";

import { rowFacts } from "./row-facts";
import { onlyWordsGrew } from "./stable-turn";
import type { AssistantItem } from "./store";
import { useThreadStore } from "./thread-scope";

/** The turn of row `id`: the object the row had, while a draw only wrote more of its words. */
export function useTurnRow(id: string): AssistantItem | undefined {
  "use no memo";
  const store = useThreadStore();
  const last = useRef<AssistantItem | undefined>(undefined);
  const read = (): AssistantItem | undefined => {
    const row = rowFacts(store.getState().items, id).item;
    const next = row?.kind === "assistant" ? row : undefined;
    const prev = last.current;
    if (prev !== undefined && next !== undefined && onlyWordsGrew(prev, next)) return prev;
    last.current = next;
    return next;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The words of turn `id` as they are now, with when they last grew; null when `id` is null or no such turn. */
export function useWords(id: string | null): { text: string; at: number } | null {
  "use no memo";
  const store = useThreadStore();
  const last = useRef<{ text: string; at: number } | null>(null);
  const read = () => {
    const row = id === null ? undefined : rowFacts(store.getState().items, id).item;
    const next = row?.kind === "assistant" ? row : undefined;
    if (next === undefined) return null;
    const prev = last.current;
    if (prev !== null && prev.text === next.text && prev.at === next.textAt) return prev;
    last.current = { text: next.text, at: next.textAt };
    return last.current;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}
