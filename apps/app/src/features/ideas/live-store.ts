/**
 * What the person has done on this device to the list your Sylo told, until your Sylo answers: the ideas taken up or turned down and not yet gone from
 * the held list, the thumbs asked for, and the last change that can be taken back. The Ideas tab and an open idea (the sheet over it) both read the
 * list, and an idea taken up in the sheet is taken back from the tab, so this is one store for the device rather than state of a screen. Not
 * persisted: a relaunch starts again. The list itself is the session's (./live.ts).
 */
import { create } from "zustand";

export type IdeaUndo = { words: string; ids: readonly string[]; thumbs: readonly string[] };

type LocalIdeas = {
  /** The ideas that left the screen here and whose change your Sylo has not answered: they stay off the list until it does. */
  hidden: readonly string[];
  /** The thumbs asked for here and not yet answered: true is a thumb up, false takes it back. */
  rated: Readonly<Record<string, boolean>>;
  /** How many thumbs asked for each idea are still in flight: its override in `rated` holds until the last is answered. */
  asking: Readonly<Record<string, number>>;
  /** How many changes of state (taken up, turned down, Undo) asked for each idea are still in flight: it stays as this device left it until the last is answered. */
  moving: Readonly<Record<string, number>>;
  undo: IdeaUndo | null;
  hide: (id: string) => void;
  unhide: (id: string) => void;
  rate: (id: string, liked: boolean) => void;
  /** A tap on an idea's thumb: asked for, unless one for the idea is still in flight, when it changes nothing (false), so a double tap is one. */
  thumb: (id: string, liked: boolean) => boolean;
  unrate: (id: string) => void;
  setUndo: (undo: IdeaUndo | null) => void;
  /** An op was sent from this device: a change of state is counted until it is answered (`settle`); a thumb is counted by `rate`. */
  sent: (op: { kind: "state" | "rate"; id: string }) => void;
  /**
   * Your Sylo answered an op from this device: the last change of state in flight stops hiding its idea, a thumb stops overriding its own. One
   * never does the other's.
   */
  settle: (op: { kind: "state" | "rate"; id: string }) => void;
  /** Lets go of `undo` if it is still the one offered, so a timer set for an earlier line never clears a later one. */
  forgetUndo: (undo: IdeaUndo) => void;
  reset: () => void;
};

export const useLocalIdeas = create<LocalIdeas>()((set) => ({
  hidden: [],
  rated: {},
  asking: {},
  moving: {},
  undo: null,
  hide: (id) => set((s) => (s.hidden.includes(id) ? s : { hidden: [...s.hidden, id] })),
  unhide: (id) => set((s) => (s.hidden.includes(id) ? { hidden: s.hidden.filter((x) => x !== id) } : s)),
  rate: (id, liked) => set((s) => ({ rated: { ...s.rated, [id]: liked }, asking: { ...s.asking, [id]: (s.asking[id] ?? 0) + 1 } })),
  thumb: (id, liked) => {
    if ((useLocalIdeas.getState().asking[id] ?? 0) > 0) return false;
    useLocalIdeas.getState().rate(id, liked);
    return true;
  },
  unrate: (id) =>
    set((s) => {
      if (!(id in s.rated) && !(id in s.asking)) return s;
      const { [id]: _, ...rated } = s.rated;
      const { [id]: __, ...asking } = s.asking;
      return { rated, asking };
    }),
  setUndo: (undo) => set({ undo }),
  sent: (op) => {
    if (op.kind === "state") set((s) => ({ moving: { ...s.moving, [op.id]: (s.moving[op.id] ?? 0) + 1 } }));
  },
  settle: (op) => {
    // A thumb answered late must not bring back an idea that was turned down in the meantime: its answer says nothing about the idea's place on the list.
    // Nor must an earlier change of state while a later one is on its way: the list it comes with is from before the later one (turned down, Undo,
    // turned down again: Undo's answer comes with the idea listed), so the idea stays as this device left it until the last answer.
    if (op.kind === "state") {
      const left = (useLocalIdeas.getState().moving[op.id] ?? 1) - 1;
      set((s) => {
        const { [op.id]: _, ...moving } = s.moving;
        return { moving: left > 0 ? { ...moving, [op.id]: left } : moving };
      });
      if (left <= 0) useLocalIdeas.getState().unhide(op.id);
    } else if ((useLocalIdeas.getState().asking[op.id] ?? 0) > 1) set((s) => ({ asking: { ...s.asking, [op.id]: (s.asking[op.id] ?? 1) - 1 } }));
    else useLocalIdeas.getState().unrate(op.id);
  },
  forgetUndo: (undo) => set((s) => (s.undo === undo ? { undo: null } : s)),
  reset: () => set({ hidden: [], rated: {}, asking: {}, moving: {}, undo: null }),
}));

const forgetters = new Set<() => void>();

/** Lets `forget` run whenever the session ends, with `forgetLocalIdeas` (the list kept for the next launch lets go of itself this way, ./cached.ts). */
export function onSessionEnd(forget: () => void): void {
  forgetters.add(forget);
}

/**
 * The session ended (auth/endSession.ts): what this device did to the last person's ideas goes, so the next person to sign in is never
 * offered an Undo of theirs (which would send the last person's idea ids to the new person's Sylo) nor has ideas of the same id hidden, nor is
 * shown the last person's ideas while their own are on their way (the kept list, ./cached.ts; the device's cache itself is wiped by the same sign-out).
 */
export function forgetLocalIdeas(): void {
  useLocalIdeas.getState().reset();
  for (const forget of forgetters) forget();
}
