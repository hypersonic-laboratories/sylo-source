// A phone's store as one environment's build sees it. Every name in it was first written with no word of the environment that wrote it, and a
// build of another environment with the same app id installs over it as an update: it would read the other's sign-in, device and cache as its
// own. So the store carries a marker, the name of the environment the plain names belong to, read before anything else is:
//
//   marker is this build's           the plain names, as ever
//   no marker, nothing kept          a new install: the marker is written first, then the plain names
//   no marker, something kept        written before the marker existed: its builds' (KEPT_UNMARKED) take it and write the marker; to any
//                                    other build it is another environment's
//   another environment's            left exactly as found, for good: nothing of it is read, written or deleted, and this build keeps its
//                                    own under names that start with its environment (`production.sylo.credential`)
//   the store won't say              nothing is read or kept until it does, and a write or a delete fails, so nothing is taken for done
//
// Loaded at the app's entry, before the kept device opens: it imports nothing of the device, the sign-in or the cache.
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "./device-store.ts";

/** Where the marker is kept: the environment's name and nothing else. */
export const MARKER_KEY = "sylo.environment";

/**
 * The environments whose builds kept state before the marker existed: what a phone keeps with no marker is taken as theirs. By name, so a new
 * environment never takes unmarked state for its own.
 */
export const KEPT_UNMARKED: readonly Environment[] = ["local", "staging"];

/**
 * What says a store with no marker has something kept: the device, the sign-in, the devices set aside, the standing, the spare, the profile, a
 * sign-in on its way and the phone check. Names, not imports: this file loads before theirs do (environment-store.test.ts holds them to the real ones).
 */
export const KEPT_SIGNS = [
  "sylo.device",
  "sylo.credential",
  "sylo.devices",
  "sylo.standing",
  "sylo.device.spare",
  "sylo.profile",
  "sylo.sign-in-pending",
  "sylo.phone-checked",
] as const;

/** How many times the marker is read before a store that keeps refusing counts as not saying, and the pause between reads (as the sign-in's, session/kept.ts). */
export const MARKER_READS = 3;
export const MARKER_PAUSE_MS = 250;

export type Keeping =
  /** The plain names are this environment's. */
  | { readonly names: "own" }
  /** Another environment's state holds the plain names; this one's are under `prefix`. `isNew` until someone has signed in to this one here. */
  | { readonly names: "apart"; readonly prefix: string; readonly isNew: boolean }
  /** The store didn't say whose the plain names are. */
  | { readonly names: "closed" };

export class StoreClosed extends Error {
  override readonly name = "StoreClosed";
}

export interface JudgeOptions {
  readonly reads?: number;
  readonly pause?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Whose the plain names of `raw` are for a build of `environment`, writing the marker where the table above says so and nothing else. */
export async function judge(raw: DeviceStore, environment: Environment, options: JudgeOptions = {}): Promise<Keeping> {
  try {
    const marker = await readMarker(raw, MARKER_KEY, options);
    if (marker === environment) {
      return { names: "own" };
    }
    if (marker === undefined) {
      if (KEPT_UNMARKED.includes(environment)) {
        // not waited for: the launch reads on as it always did, and a write that fails is made again at the next launch
        void raw.set(MARKER_KEY, environment).catch(() => undefined);
        return { names: "own" };
      }
      if (!(await hasKept(raw))) {
        // waited for, so nothing of this environment is ever kept under plain names that don't say so
        await raw.set(MARKER_KEY, environment);
        return { names: "own" };
      }
    }
    const prefix = `${environment}.`;
    return { names: "apart", prefix, isNew: (await raw.get(prefix + MARKER_KEY)) !== environment };
  } catch {
    return { names: "closed" };
  }
}

async function readMarker(raw: DeviceStore, key: string, options: JudgeOptions): Promise<string | undefined> {
  const reads = options.reads ?? MARKER_READS;
  const pause = options.pause ?? wait;
  for (let read = 1; ; read += 1) {
    try {
      return await raw.get(key);
    } catch (error) {
      if (read >= reads) {
        throw error;
      }
      await pause(MARKER_PAUSE_MS * read);
    }
  }
}

async function hasKept(raw: DeviceStore): Promise<boolean> {
  const kept = await Promise.all(KEPT_SIGNS.map((key) => raw.get(key)));
  return kept.some((value) => value !== undefined);
}

export interface EnvironmentStore {
  /** The store the app keeps everything in: this environment's names alone, whichever those are on this phone. */
  readonly store: DeviceStore;
  /** As judged at the first use, once; a store that didn't say is asked again at the next use. */
  keeping(): Promise<Keeping>;
  /**
   * Whether this launch leaves alone what the phone keeps outside the store (the cache, the bar's snapshot, the notice keys): it is another
   * environment's, or may be, until someone signs in to this one here.
   */
  leavesKept(): Promise<boolean>;
  /** Someone signed in to this environment here: kept, where its names are apart, so later launches treat what the phone keeps as its own. */
  signedIn(): Promise<void>;
  /**
   * Whether another environment's state is on this phone, or may be: for what the phone keeps in one place that takes no name of ours (the
   * Locked folder's native copy), which this build then leaves to the environment the plain names belong to.
   */
  sharesPhone(): Promise<boolean>;
}

export function environmentStore(raw: DeviceStore, environment: Environment, options: JudgeOptions = {}): EnvironmentStore {
  let judged: Promise<Keeping> | undefined;
  let hasAsked = false;
  // Once the plain names are known to be this environment's, the store is the phone's own, call for call: nothing is waited for in between.
  let isOwn = false;
  const keeping = (): Promise<Keeping> => {
    if (judged === undefined) {
      // only the launch's first look waits out a store slow to come up: a later one is a single read
      const mine = judge(raw, environment, hasAsked ? { ...options, reads: 1 } : options);
      hasAsked = true;
      judged = mine;
      void mine.then((kept) => {
        if (kept.names === "closed" && judged === mine) {
          judged = undefined;
        }
        isOwn = kept.names === "own";
      });
    }
    return judged;
  };
  const named = async (key: string): Promise<string | undefined> => {
    const kept = await keeping();
    if (kept.names === "closed") {
      return undefined;
    }
    return kept.names === "own" ? key : kept.prefix + key;
  };
  return {
    store: {
      get: async (key) => {
        if (isOwn) {
          return raw.get(key);
        }
        const name = await named(key);
        return name === undefined ? undefined : raw.get(name);
      },
      set: async (key, value) => {
        if (isOwn) {
          return raw.set(key, value);
        }
        const name = await named(key);
        if (name === undefined) {
          throw new StoreClosed("the device's store didn't say which environment it is");
        }
        await raw.set(name, value);
      },
      delete: async (key) => {
        if (isOwn) {
          return raw.delete(key);
        }
        const name = await named(key);
        if (name === undefined) {
          // as a write: a sign-out or an erase must not take for gone what was never reached
          throw new StoreClosed("the device's store didn't say which environment it is");
        }
        await raw.delete(name);
      },
    },
    keeping,
    leavesKept: async () => {
      const kept = await keeping();
      return kept.names === "closed" || (kept.names === "apart" && kept.isNew);
    },
    signedIn: async () => {
      const kept = await keeping();
      if (kept.names === "apart" && kept.isNew) {
        await raw.set(kept.prefix + MARKER_KEY, environment);
        judged = Promise.resolve({ ...kept, isNew: false });
      }
    },
    sharesPhone: async () => (await keeping()).names !== "own",
  };
}
