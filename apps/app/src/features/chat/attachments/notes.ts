/** A short line over the composer's chips: what could not be added, said once and gone after a few seconds. */
import { useSyncExternalStore } from "react";

import { announce } from "@/design";

const SHOWN_MS = 6000;
let line: string | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const tell = () => {
  for (const listener of listeners) listener();
};

export function say(words: string): void {
  line = words;
  clearTimeout(timer);
  timer = setTimeout(() => clear(), SHOWN_MS);
  announce(words);
  tell();
}

export function clear(): void {
  clearTimeout(timer);
  line = undefined;
  tell();
}

export function useNote(): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => line,
    () => undefined,
  );
}
