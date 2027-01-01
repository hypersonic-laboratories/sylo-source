// Whether this device is on the account the person signed in to (backend API spec, rule 98): a device that started the account, or joined it,
// holds the account's chain; one that signed in to an account another device started holds only its own, and joins with the recovery words
// before it can reach the person's Sylo. So does one another device removed: it keeps the account's chain, which no longer lists it. Known once per
// user and account, kept on the device, so a relaunch needn't ask the backend.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import { accountOf } from "../auth/session-tokens.ts";
import type { DeviceStore } from "../platform/device-store.ts";

/** `checking` until it's known; `on` the account; `off` it, and joins with the words; `unknown` where it can't be told (a dev token, no backend). */
export type Standing = "checking" | "on" | "off" | "unknown";

const STANDING_KEY = "sylo.standing";

export interface StandingSources {
  /** This device's account, from its own chain, or undefined where the crypto core can't run. */
  readonly account: () => Promise<Uint8Array | undefined>;
  /** The person's edge token, which names their account: a session whose user has no account yet gets one by enrolling this device. */
  readonly edgeToken: () => Promise<string>;
  /** Makes the device this phone keeps for an account (base64url) the current one: whether it has one for it. */
  readonly useAccount?: (account: string) => Promise<boolean>;
  /** Whether this device knows, from the chain it verified, that another one removed it (core/device/this-device.ts). */
  readonly isRemoved?: () => Promise<boolean>;
}

/** A removal that can't be read now is none: only one this phone knows of takes it off its account. */
async function wasRemoved(sources: StandingSources): Promise<boolean> {
  return (await sources.isRemoved?.().catch(() => false)) === true;
}

/** This device's account against the one the person's edge token names, after taking up the device this phone keeps for that account. */
export async function checkStanding(sources: StandingSources): Promise<"on" | "off" | "unknown"> {
  let token: string;
  try {
    token = await sources.edgeToken();
  } catch {
    return "unknown";
  }
  const named = accountOf(token);
  let own = await sources.account().catch(() => undefined);
  const isElsewhere = named !== undefined && own !== undefined && (named !== encodeBase64url(own) || (await wasRemoved(sources)));
  if (isElsewhere && (await sources.useAccount?.(named).catch(() => false))) {
    own = await sources.account().catch(() => undefined);
  }
  if (named === undefined || own === undefined) {
    return "unknown";
  }
  return named === encodeBase64url(own) && !(await wasRemoved(sources)) ? "on" : "off";
}

/** The account this phone was last on (base64url), as its kept standing says; undefined when none is kept. */
export async function standingAccount(store: DeviceStore): Promise<string | undefined> {
  let value: unknown;
  try {
    value = JSON.parse((await store.get(STANDING_KEY)) ?? "null");
  } catch {
    return undefined;
  }
  const account = typeof value === "object" && value !== null ? Reflect.get(value, "account") : undefined;
  return typeof account === "string" ? account : undefined;
}

/**
 * The standing kept for `user` on this device, as long as the device's account is still the one kept with it and nothing removed the device; else
 * checked, and kept if on. A removed device whose session gives no token stays `unknown`: it couldn't join with that session either.
 */
export async function knownStanding(store: DeviceStore, user: string, sources: StandingSources): Promise<"on" | "off" | "unknown"> {
  const keptRead = store.get(STANDING_KEY).catch(() => undefined);
  const own = await sources.account().catch(() => undefined);
  const kept = await keptRead;
  if (own !== undefined && kept === entryFor(user, own) && !(await wasRemoved(sources))) {
    return "on";
  }
  const checked = await checkStanding(sources);
  if (checked === "on") {
    await keepStanding(store, user, sources);
  }
  return checked;
}

/**
 * Whether this device keeps that it has been on an account: from the first sign-in that started or joined one, through sign-outs. Read only;
 * it tells the caller nothing of whose account it was.
 */
export async function hasKeptStanding(store: DeviceStore): Promise<boolean> {
  return (await store.get(STANDING_KEY).catch(() => undefined)) !== undefined;
}

/** Keeps that this device is on `user`'s account, its own account's now. */
export async function keepStanding(store: DeviceStore, user: string, sources: Pick<StandingSources, "account">): Promise<void> {
  const own = await sources.account().catch(() => undefined);
  if (own !== undefined) {
    await store.set(STANDING_KEY, entryFor(user, own)).catch(() => undefined);
  }
}

function entryFor(user: string, account: Uint8Array): string {
  return JSON.stringify({ user, account: encodeBase64url(account) });
}

export interface StandingInput {
  /** The signed-in session's user, once past the phone check; undefined where there's nothing to check (signed out, a dev token). */
  readonly user: string | undefined;
  readonly store: DeviceStore;
  /** Where the standing comes from; undefined where this build has no device or no session. Kept stable across renders. */
  readonly sources: StandingSources | undefined;
}

export interface StandingHere {
  readonly standing: Standing;
  /** To call once this device joined the account. */
  readonly joined: () => void;
  /** To call when this device may have been removed since the standing was read: it goes `off` if it was, and never changes otherwise. */
  readonly lookAgain: () => void;
}

/** This device's standing for the signed-in user, and what moves it. */
export function standingOf(h: Hooks, { user, store, sources }: StandingInput): StandingHere {
  const [known, setKnown] = h.state<{ readonly user: string; readonly standing: Standing } | undefined>(undefined);
  // a look waits for the first read, so neither overwrites the other, and one a join overtook says nothing of the device that joined
  const first = h.ref<Promise<void>>(Promise.resolve());
  const joins = h.ref(0);
  h.effect(() => {
    if (user === undefined || sources === undefined) {
      return;
    }
    let isLive = true;
    const settle = (standing: Standing) => {
      if (isLive) {
        setKnown({ user, standing });
      }
    };
    first.current = knownStanding(store, user, sources).then(settle, () => settle("unknown"));
    return () => {
      isLive = false;
    };
  }, [user, store, sources]);
  const joined = h.callback(() => {
    if (user === undefined || sources === undefined) {
      return;
    }
    joins.current += 1;
    setKnown({ user, standing: "on" });
    keepStanding(store, user, sources).catch(() => undefined);
  }, [user, store, sources]);
  const lookAgain = h.callback(() => {
    if (user === undefined || sources === undefined) {
      return;
    }
    const before = joins.current;
    const look = async () => {
      await first.current;
      if ((await wasRemoved(sources)) && (await checkStanding(sources)) === "off" && joins.current === before) {
        setKnown({ user, standing: "off" });
      }
    };
    look().catch(() => undefined);
  }, [user, sources]);
  if (user === undefined || sources === undefined) {
    return { standing: "unknown", joined, lookAgain };
  }
  return { standing: known?.user === user ? known.standing : "checking", joined, lookAgain };
}

export const useStanding = (...rest: Rest<typeof standingOf>): ReturnType<typeof standingOf> => standingOf(reactHooks, ...rest);
