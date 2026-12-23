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
// The marker names a namespace: the environment's name, or, for an install the person pointed at a server of their own, the environment and
// that server's key id (`production@<key id>`). So every build and bundle that knows nothing of such a server reads a pinned install's state
// as another environment's and never touches it, and a pinned install reads none of the cloud's.
//
// The desktop window's page storage has no marker: its plain names are the window's with no pin, as they always were, and a pinned window
// keeps its server's names apart from the first (`JudgeOptions.apart`), so nothing an install with no pin reads or writes moves.
//
// Loaded at the app's entry, before the kept device opens: it imports nothing of the device, the sign-in or the cache.
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "./device-store.ts";

/** Where the marker is kept: the namespace's name and nothing else. */
export const MARKER_KEY = "sylo.environment";

/** Where a pinned namespace lists every name it wrote, so leaving its server deletes exactly those (`erase`). */
export const NAMES_KEY = "sylo.names";

/** A key id as the namespace writes it: base64url of 32 bytes. */
const KEY_ID = /^[A-Za-z0-9_-]{43}$/;

/**
 * The namespace an install keeps its state in: the environment's name byte for byte, or with a server the person chose, the environment and
 * that server's key id. Throws for a key id of another form, so no name is ever made from one.
 */
export function namespaceName(environment: Environment, server?: string): string {
  if (server === undefined) {
    return environment;
  }
  if (!KEY_ID.test(server)) {
    throw new TypeError("a server's key id is base64url of 32 bytes");
  }
  return `${environment}@${server}`;
}

/**
 * The start of each name a namespace keeps apart from the plain names: its name and a dot, `@` written as `_` because the phone's secure store
 * takes only letters, digits, `.`, `-` and `_` in a name (an environment's name has neither, so `production.` is as it always was).
 */
export function namespacePrefix(namespace: string): string {
  return `${namespace.replace("@", "_")}.`;
}

/** Whether a namespace is a server's the person chose, not an environment's. */
export function isServerNamespace(namespace: string): boolean {
  return namespace.includes("@");
}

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
  /** The plain names are never this namespace's, and no marker is read or written: a server's namespace in the desktop window's page storage. */
  readonly apart?: true;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Whose the plain names of `raw` are for an install keeping `namespace` (./environment-store.ts `namespaceName`), writing the marker where the
 * table above says so and nothing else. A server's namespace never takes unmarked state: `KEPT_UNMARKED` names environments only.
 */
export async function judge(raw: DeviceStore, namespace: string, options: JudgeOptions = {}): Promise<Keeping> {
  try {
    if (options.apart === true) {
      return await apartFrom(raw, namespace);
    }
    const marker = await readMarker(raw, MARKER_KEY, options);
    if (marker === namespace) {
      return { names: "own" };
    }
    if (marker === undefined) {
      if ((KEPT_UNMARKED as readonly string[]).includes(namespace)) {
        // not waited for: the launch reads on as it always did, and a write that fails is made again at the next launch
        void raw.set(MARKER_KEY, namespace).catch(() => undefined);
        return { names: "own" };
      }
      if (!(await hasKept(raw))) {
        // waited for, so nothing of this namespace is ever kept under plain names that don't say so
        await raw.set(MARKER_KEY, namespace);
        return { names: "own" };
      }
    }
    return await apartFrom(raw, namespace);
  } catch {
    return { names: "closed" };
  }
}

async function apartFrom(raw: DeviceStore, namespace: string): Promise<Keeping> {
  const prefix = namespacePrefix(namespace);
  return { names: "apart", prefix, isNew: (await raw.get(prefix + MARKER_KEY)) !== namespace };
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
  /** The store the app keeps everything in: this namespace's names alone, whichever those are on this phone. */
  readonly store: DeviceStore;
  /** As judged at the first use, once; a store that didn't say is asked again at the next use. */
  keeping(): Promise<Keeping>;
  /**
   * Whether this launch leaves alone what the phone keeps outside the store (the cache, the bar's snapshot, the notice keys): it is another
   * namespace's, or may be, until someone signs in to this one here.
   */
  leavesKept(): Promise<boolean>;
  /** Someone signed in to this namespace here: kept, where its names are apart, so later launches treat what the phone keeps as its own. */
  signedIn(): Promise<void>;
  /**
   * Whether another namespace's state is on this phone, or may be: for what the phone keeps in one place that takes no name of ours (the
   * Locked folder's native copy), which this build then leaves to the namespace the plain names belong to.
   */
  sharesPhone(): Promise<boolean>;
  /**
   * A server's namespace only: deletes every name it wrote, then its list of them. The marker stays, so the plain names stay whoever's they
   * were and nothing another namespace keeps apart is taken for unmarked.
   */
  readonly erase?: () => Promise<void>;
}

export function environmentStore(raw: DeviceStore, namespace: string, options: JudgeOptions = {}): EnvironmentStore {
  let judged: Promise<Keeping> | undefined;
  let hasAsked = false;
  // Once the plain names are known to be this namespace's, the store is the phone's own, call for call: nothing is waited for in between.
  let isOwn = false;
  const keeping = (): Promise<Keeping> => {
    if (judged === undefined) {
      // only the launch's first look waits out a store slow to come up: a later one is a single read
      const mine = judge(raw, namespace, hasAsked ? { ...options, reads: 1 } : options);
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
  const store: DeviceStore = {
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
  };
  const judging: Omit<EnvironmentStore, "store" | "erase"> = {
    keeping,
    leavesKept: async () => {
      const judgedNow = await keeping();
      return judgedNow.names === "closed" || (judgedNow.names === "apart" && judgedNow.isNew);
    },
    signedIn: async () => {
      const judgedNow = await keeping();
      if (judgedNow.names === "apart" && judgedNow.isNew) {
        await raw.set(judgedNow.prefix + MARKER_KEY, namespace);
        judged = Promise.resolve({ ...judgedNow, isNew: false });
      }
    },
    sharesPhone: async () => (await keeping()).names !== "own",
  };
  if (!isServerNamespace(namespace)) {
    return { store, ...judging };
  }
  const listed = listedNames(store);
  return {
    store: listed.store,
    ...judging,
    erase: async () => {
      await listed.erase();
      const judgedNow = await keeping();
      if (judgedNow.names === "apart") {
        await raw.delete(judgedNow.prefix + MARKER_KEY);
      }
    },
  };
}

/**
 * A store that lists each name before its first write, so the list never misses a name that holds a value (a write cut short leaves a listed
 * name with nothing under it, which erasing passes over). Changes to the list run one after another, each a read of the whole list and a write.
 */
function listedNames(base: DeviceStore): { readonly store: DeviceStore; readonly erase: () => Promise<void> } {
  let names: Promise<Set<string>> | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const read = (): Promise<Set<string>> => {
    names ??= base.get(NAMES_KEY).then((text) => new Set(parseNames(text)));
    return names;
  };
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const done = turn.then(change, change);
    turn = done.catch(() => undefined);
    return done;
  };
  const list = (key: string): Promise<void> =>
    inTurn(async () => {
      const known = await read();
      if (known.has(key)) {
        return;
      }
      const next = new Set(known).add(key);
      await base.set(NAMES_KEY, JSON.stringify([...next]));
      names = Promise.resolve(next);
    });
  return {
    store: {
      get: (key) => base.get(key),
      set: async (key, value) => {
        if (key !== NAMES_KEY) {
          await list(key);
        }
        await base.set(key, value);
      },
      delete: (key) => base.delete(key),
    },
    erase: () =>
      inTurn(async () => {
        names = undefined;
        for (const key of await read()) {
          await base.delete(key);
        }
        await base.delete(NAMES_KEY);
        names = Promise.resolve(new Set());
      }),
  };
}

function parseNames(text: string | undefined): readonly string[] {
  if (text === undefined) {
    return [];
  }
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : [];
  } catch {
    return [];
  }
}
