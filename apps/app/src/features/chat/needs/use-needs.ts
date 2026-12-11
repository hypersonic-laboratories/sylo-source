/**
 * The hooks the needs dock and the captions read: the tasks, sign-ins and run book that ./select.ts reads, each re-read when it changes.
 */
import { useEffect, useMemo, useReducer } from "react";
import { create } from "zustand";

import { useCurrentSideChat } from "@/features/sidechats/store";
import { useRuns } from "@/features/things/run-link";
import { useSession } from "@/session/session";
import { liveBrowser } from "../browser/live/live";
import { NO_PAYS } from "../browser/live/pays";
import { NO_SIGNINS, type PlacedSignins } from "../browser/live/signins";
import { browserTasksNow } from "../browser/live/use-task";
import { type Need, needsOf } from "./select";

/** Dev states only: the sign-in cards a dev state holds (the dev states have no linked chat behind them). */
type DevNeeds = { readonly signins: () => PlacedSignins } | undefined;
// a store, not a variable: a hook that read a variable would be cached by the compiler as if it never changed
const useDevNeeds = create<{ dev: DevNeeds }>()(() => ({ dev: undefined }));
export function setDevNeeds(next: DevNeeds) {
  if (__DEV__) useDevNeeds.setState({ dev: next });
}

/** The open sign-ins and hand-overs of the tasks of every other chat, drawn again when a task, a sign-in or the run book changes. */
export function useNeeds(): readonly Need[] {
  const dev = useDevNeeds((s) => s.dev);
  const thread = useCurrentSideChat()?.id ?? null;
  const book = useRuns((s) => s.book);
  const chat = useSession((s) => s.chat);
  const core = useSession((s) => s.signins);
  const [version, redraw] = useReducer((n: number) => n + 1, 0);
  // the tasks are read inside the effect and the memo, never in the body: the task book and the browser link are objects that change inside or are swapped
  // under the same call, which a render-time read would hold as it first was; `chat`, `core` and `version` say when they did
  useEffect(() => {
    const off = [browserTasksNow()?.subscribe(redraw), core?.subscribe(redraw)];
    return () => {
      for (const stop of off) stop?.();
    };
  }, [chat, dev, core]);
  return useMemo(() => {
    const tasks = browserTasksNow();
    const linked = liveBrowser();
    if (tasks === undefined) return NONE;
    return needsOf({ tasks: tasks.tasks, signins: linked?.signins() ?? dev?.signins() ?? NO_SIGNINS, pays: linked?.pays() ?? NO_PAYS, book, thread });
  }, [chat, core, dev, book, thread, version]);
}

const NONE: readonly Need[] = [];
