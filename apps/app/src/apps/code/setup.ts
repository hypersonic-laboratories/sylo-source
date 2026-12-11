/**
 * Turning Remote on sets each linked Mac up to follow its Claude Code sessions; turning it off takes that away. This is what the screens read of it:
 * how each Mac stands (`useSetup`), the words for each way it can stand with the one thing to do about it, and the acts that carry them out.
 *
 *   arrive(source, hosts)    a Mac first seen online (or the screen first shown): one look, or, right after the person turned Remote on, the setup
 *   enable(source, hosts)    on: ask every online Mac to set itself up; each says how it stands
 *   disable(source, hosts)   off: take it away again
 *   fix(source, host)        the one act for a Mac that is not ready: look again (the sign-in act is the host's, and no words here offer it)
 */

import { create } from "zustand";
import type { CodeSource, SetupState } from "./source";

export type Standing = SetupState | "busy" | "unknown";

interface SetupStore {
  readonly standing: Readonly<Record<string, Standing>>;
  set(hostId: string, standing: Standing): void;
  clear(): void;
}

export const useSetup = create<SetupStore>((set) => ({
  standing: {},
  set: (hostId, standing) => set((s) => ({ standing: { ...s.standing, [hostId]: standing } })),
  clear: () => set({ standing: {} }),
}));

const standingOf = (hostId: string): Standing => useSetup.getState().standing[hostId] ?? "unknown";

const asking = new Set<string>();

/** Each Mac is asked, together; one that cannot be asked stays as it was (unknown if it never said), and one that is being asked is not asked twice. `show`: say "busy" meanwhile. */
async function each(source: CodeSource, hosts: readonly string[], ask: (hostId: string) => Promise<SetupState | undefined>, show: boolean): Promise<void> {
  if (!source.setup) return;
  await Promise.all(
    hosts.map(async (hostId) => {
      if (asking.has(hostId)) return;
      asking.add(hostId);
      const was = standingOf(hostId);
      if (show) useSetup.getState().set(hostId, "busy");
      try {
        const state = await ask(hostId).catch(() => undefined);
        useSetup.getState().set(hostId, state ?? (was === "busy" ? "unknown" : was));
      } finally {
        asking.delete(hostId);
      }
    }),
  );
}

/** A Mac is looked at again no sooner than this unless the person pressed: a link that comes and goes must not become a call each time. */
export const QUIET_MS = 60_000;

const lastAsked = new Map<string, number>();
let seenOnline = new Set<string>();
let pressed = false;

export const setup = {
  /** The person turned Remote on here (their own press): the next Macs seen are set up, not only looked at. */
  turnedOn(): void {
    pressed = true;
  },
  /** Remote's screen is first shown: the Macs already online count as arriving once more (still held back by QUIET_MS). */
  shown(): void {
    seenOnline = new Set();
  },
  /**
   * The only automatic ask: a Mac that has just come online (or is there as the screen is first shown) is looked at once. Nothing re-asks on a timer or per
   * open; after that the person's own press (`fix`) is how a Mac is asked again. Right after the person turned Remote on, those Macs are set up instead.
   */
  arrive: (source: CodeSource, online: readonly string[], now: number = Date.now()): Promise<void> => {
    const fresh = online.filter((id) => !seenOnline.has(id));
    seenOnline = new Set(online);
    if (pressed && online.length > 0 && source.setup) {
      pressed = false;
      for (const id of online) lastAsked.set(id, now);
      return each(source, online, (id) => source.setup?.enable(id) ?? Promise.resolve(undefined), true);
    }
    const due = fresh.filter((id) => now - (lastAsked.get(id) ?? Number.NEGATIVE_INFINITY) >= QUIET_MS);
    for (const id of due) lastAsked.set(id, now);
    return setup.look(source, due);
  },
  /** Remote is on and the person asked: the Macs not asked yet are set up, and say how they stand (one that is already known is left to the fix or a look). */
  enable: (source: CodeSource, hosts: readonly string[]) =>
    each(
      source,
      hosts.filter((id) => standingOf(id) === "unknown"),
      (id) => source.setup?.enable(id) ?? Promise.resolve(undefined),
      true,
    ),
  /** How the Macs stand now, without changing them. */
  look: (source: CodeSource, hosts: readonly string[]) => each(source, hosts, (id) => source.setup?.status(id) ?? Promise.resolve(undefined), false),
  /** Remote is off: what was set up is taken away. */
  async disable(source: CodeSource, hosts: readonly string[]): Promise<void> {
    await Promise.all(hosts.map((id) => source.setup?.disable(id).catch(() => false)));
    useSetup.getState().clear();
    setup.forget();
  },
  /** What was noticed of the Macs is dropped (Remote off, and tests). */
  forget(): void {
    lastAsked.clear();
    seenOnline = new Set();
    pressed = false;
  },
  /** The one act for a Mac that is not ready. */
  async fix(source: CodeSource, hostId: string, does: "sign_in" | "look_again"): Promise<void> {
    if (does === "sign_in") {
      await source.setup?.signIn(hostId).catch(() => false);
    }
    // after a sign-in too: the person comes back to a Mac that says how it stands now
    await each(source, [hostId], (id) => source.setup?.enable(id) ?? Promise.resolve(undefined), false);
  },
};
