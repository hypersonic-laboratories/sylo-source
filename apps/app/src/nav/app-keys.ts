/**
 * The keys an app answers while it is the one on show (⌘K is Search). The shell owns no meaning for them: an app registers its handler while it is
 * mounted (`useAppKey`) and the shell hands a press to the handler of the tab on show alone (`runAppKey`). An app with none gets nothing: the press does
 * nothing, never a jump to another app.
 */
import { useEffect, useRef } from "react";

import type { AppId } from "./tabs";

export type AppKey = "search";

const handlers = new Map<string, () => void>();
const slot = (app: string, key: AppKey) => `${app}:${key}`;

/** Registers `run` as `app`'s answer to `key`; the returned function takes it away (only if it is still the one registered). */
export function provideAppKey(app: AppId, key: AppKey, run: () => void): () => void {
  const id = slot(app, key);
  handlers.set(id, run);
  return () => {
    if (handlers.get(id) === run) handlers.delete(id);
  };
}

/** Hands the key to the app on show. True when that app had a handler (and it ran). */
export function runAppKey(app: AppId | null | undefined, key: AppKey): boolean {
  const run = app ? handlers.get(slot(app, key)) : undefined;
  if (!run) return false;
  run();
  return true;
}

/** The app's screen answers `key` for as long as it is mounted. */
export function useAppKey(app: AppId, key: AppKey, run: () => void): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => provideAppKey(app, key, () => latest.current()), [app, key]);
}
