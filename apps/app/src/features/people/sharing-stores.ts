/**
 * What Settings › Privacy › Sharing does, apart from what it draws: one store per visit, over the People object (core/people/people.ts), so a
 * test can drive it with the real object. It starts with its page (`start`, which gives its stop) and, once stopped, changes nothing more.
 *
 * - The read, re-read whenever the object says something changed, keeping a list already shown while a later read fails.
 * - Cancel on an open invite (a phone), shown as busy on its row, with what didn't go through under it.
 * - Stop all sharing (rule 58): asked once in a sheet, then the stop, then what it came to: done; `waiting` (the backend's part is done and
 *   the rest goes when the person's Sylo or records are back); or a part that didn't finish, with Try again, which runs the stop again with no
 *   second ask. A stop left under way from an earlier visit reads the same as one that didn't finish.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { People, PeopleView, Stopped } from "@/core/people/people";
import type { Say } from "./people-stores";
import { changeProblem, PEOPLE_WORDS } from "./people-words";
import { SHARING_WORDS } from "./sharing-words";

const quiet: Say = () => undefined;

/** Where Stop all sharing is: at rest, asked (the sheet), on its way, or what it came to. */
export type StopPhase =
  | { readonly phase: "idle" }
  | { readonly phase: "asking" }
  | { readonly phase: "running" }
  | { readonly phase: "done"; readonly cancelled: number; readonly removed: number }
  | { readonly phase: "waiting" }
  | { readonly phase: "unfinished"; readonly text: string };

export interface SharingPageState {
  readonly view: PeopleView | undefined;
  /** The invite whose Cancel is on its way, and the one that didn't go through. */
  readonly busy: string | undefined;
  readonly failed: { readonly id: string; readonly text: string } | undefined;
  readonly stop: StopPhase;
  start(): () => void;
  again(): void;
  cancelInvite(id: string): Promise<void>;
  /** Opens the confirm sheet, or puts it away (never while the stop runs). */
  ask(open: boolean): void;
  /** The confirm's yes, and Try again after a stop that didn't finish. */
  confirm(): Promise<void>;
}

/** What a stop's answer reads as. */
export function stopPhaseOf(stopped: Stopped): StopPhase {
  if (stopped.ok) return { phase: "done", cancelled: stopped.cancelled, removed: stopped.removed };
  if (stopped.code === "waiting") return { phase: "waiting" };
  return { phase: "unfinished", text: unfinishedWords(stopped.code) };
}

/** A stop that didn't finish, with why when the person can do something about it. */
function unfinishedWords(code: string): string {
  switch (code) {
    case "read_only":
    case "use_phone":
      return PEOPLE_WORDS.changesOnPhone();
    case "network":
      return `${SHARING_WORDS.unfinished()} ${PEOPLE_WORDS.offline()}`;
    default:
      return SHARING_WORDS.unfinished();
  }
}

export function createSharingPage(people: People, { say = quiet }: { readonly say?: Say } = {}): StoreApi<SharingPageState> {
  let live = false;
  return createStore<SharingPageState>()((set, get) => {
    const put = (next: Partial<SharingPageState>) => {
      if (live) set(next);
    };
    const read = async () => {
      const next = await people.load().catch((): PeopleView => ({ state: "problem", code: "failed" }));
      if (!live || (next.state === "problem" && get().view?.state === "ready")) return;
      set({ view: next });
    };
    return {
      view: undefined,
      busy: undefined,
      failed: undefined,
      stop: { phase: "idle" },
      start: () => {
        live = true;
        void read();
        const unsubscribe = people.subscribe(() => void read());
        return () => {
          live = false;
          unsubscribe();
        };
      },
      again: () => {
        set({ view: undefined });
        void read();
      },
      cancelInvite: async (id) => {
        if (get().busy !== undefined || get().stop.phase === "running") return;
        put({ busy: id, failed: undefined });
        const answer = await people.cancelInvite(id).catch(() => ({ ok: false, code: "failed" }) as const);
        put({ busy: undefined });
        if (answer.ok) return;
        const text = changeProblem(answer.code);
        put({ failed: { id, text } });
        if (live) say(text, { assertive: true });
      },
      ask: (open) => {
        if (get().stop.phase === "running") return;
        put({ stop: open ? { phase: "asking" } : { phase: "idle" } });
      },
      confirm: async () => {
        const phase = get().stop.phase;
        // the sheet's yes, or Try again after a stop that didn't finish (or one an earlier visit left under way)
        if (phase === "running" || phase === "done" || phase === "waiting") return;
        put({ stop: { phase: "running" }, failed: undefined });
        if (live) say(SHARING_WORDS.stopping());
        const stopped = await people.stopAllSharing().catch((): Stopped => ({ ok: false, code: "failed", cancelled: 0, removed: 0 }));
        const next = stopPhaseOf(stopped);
        put({ stop: next });
        if (!live) return;
        if (next.phase === "done") say(SHARING_WORDS.done());
        else if (next.phase === "waiting") say(SHARING_WORDS.waiting());
        else if (next.phase === "unfinished") say(next.text, { assertive: true });
      },
    };
  });
}
