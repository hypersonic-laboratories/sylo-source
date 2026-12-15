// Keeping the Mac's hands in step with the page, in the desktop app's window. One loop holds the host's long wait and reads the status again
// whenever its version moves, so the page shows what the host says and nothing it assumed. The same loop keeps the host's connection supplied:
// while the host says this Mac is linked, it is handed a fresh edge token when it asks for one and every 10 minutes. A token goes to the host
// and nowhere else: never kept here, never logged. Before the host says it is linked, only the person's own act in setup hands it one. (One
// narrow exception lives in features/hands/follow-move.ts, not in this loop: a Mac whose link a device's move already cost it is linked
// again by `hands_relink`, for its own computer and account only, with no question, and never after the person unlinked since the move.)

import { isPinned } from "../server/pinned.ts";
import { type Answer, type HandsState, type HostDevice, MAX_WAIT_MS } from "./hands-commands.ts";
import type { HandsLink, HandsLinkOptions } from "./hands-link.ts";

/** A linked host gets a fresh token this often, whether or not it asked. */
export const TOKEN_EVERY_MS = 600_000;
/** A host that still wants a token after one was handed over isn't handed another sooner than this: short, so a restarted app's host isn't left waiting. */
export const TOKEN_AGAIN_MS = 5000;
// After a wait the host didn't hold, or a status it didn't give: long enough that a host in trouble isn't asked in a tight loop.
const RETRY_MS = 5000;
/** A host that wants a token the session couldn't renew (the network isn't back yet after a sleep) is handed one as soon as it can: 2 s, doubling, to 30 s. */
export const RENEW_RETRY_FIRST_MS = 2000;
export const RENEW_RETRY_LAST_MS = 30_000;
/** One hand-over (renewing the token, reading the device, the host taking it) that takes longer than this is given up and tried again: a step that hangs must not hold every later one off. */
export const MINT_WITHIN_MS = 45_000;

/** How long to wait before the `failures`th try again of a renewal that failed. */
export function renewWait(failures: number): number {
  return Math.min(RENEW_RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1), RENEW_RETRY_LAST_MS);
}

/** What the loop remembers about tokens: since when the host has been linked, and the last one handed over. */
export interface TokenMemo {
  readonly since: number;
  readonly handedAt: number | undefined;
  readonly handedFor: number | undefined;
}

/**
 * Whether the host is due a token now. Never while it isn't linked, whatever else it says: an unlinked host is handed a token only by the
 * person's own act in setup. A linked one is due when it asks, once for each version of its status and again after 5 s, and every 10
 * minutes since it was last handed one (or was first seen linked).
 */
export function tokenDue(state: Pick<HandsState, "linked" | "wantsToken" | "version">, memo: TokenMemo | undefined, now: number): boolean {
  if (!state.linked || memo === undefined) {
    return false;
  }
  if (state.wantsToken) {
    return memo.handedAt === undefined || memo.handedFor !== state.version || now - memo.handedAt >= TOKEN_AGAIN_MS;
  }
  return now - (memo.handedAt ?? memo.since) >= TOKEN_EVERY_MS;
}

export function startHandsLink(options: HandsLinkOptions): HandsLink {
  const { hands, onState } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retryAfter = options.retryAfter ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const giveUpAfter = options.giveUpAfter ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let stopped = false;
  let current: HandsState | undefined;
  let memo: TokenMemo | undefined;

  // The edge token of whoever is signed in, or undefined: signed out, or the session couldn't renew one just now.
  const freshToken = async (): Promise<string | undefined> => {
    const source = options.token();
    if (source === undefined) {
      return undefined;
    }
    try {
      const token = await source();
      // Renewing takes a moment, and the person may have signed out, or someone else signed in, meanwhile: that session's token goes nowhere.
      return options.token() === source ? token : undefined;
    } catch {
      return undefined;
    }
  };

  // The device the host signs as, read at each hand-over: none where this device's keys are the page's, or it can't be read now.
  const hostDevice = async (): Promise<HostDevice | undefined> => {
    try {
      return await options.device?.()?.();
    } catch {
      return undefined;
    }
  };

  const read = async (): Promise<HandsState | undefined> => {
    const state = await hands.state();
    if (stopped) {
      return state;
    }
    // A status older than the one already shown came back late: the newer one stands.
    if (state !== undefined && current !== undefined && state.version < current.version) {
      return current;
    }
    current = state ?? current;
    onState(current);
    return current;
  };

  // The session the host holds, as far as this page knows: handed once it is linked, again only when it is another, and again after the host was unlinked
  // (which forgets it) or the person signed out. Never read back; the page only compares what it holds with what it handed.
  let handedSession: string | undefined;
  let handingSession = false;
  const keepSession = async (state: HandsState): Promise<void> => {
    // a pinned install's session is its server's: never handed to a host that renews at Sylo's backend
    if (isPinned()) {
      handedSession = undefined;
      return;
    }
    const secret = options.session?.();
    if (!state.linked || secret === undefined) {
      handedSession = undefined;
      return;
    }
    if (handedSession === secret || handingSession) {
      return;
    }
    handingSession = true;
    try {
      const answer = await hands.session(secret);
      if (answer.ok && !stopped && options.session?.() === secret) {
        handedSession = secret;
      }
    } catch {
      // the next pass hands it again
    } finally {
      handingSession = false;
    }
  };

  // The hand-over in flight, as a number, so one given up on can't clear the flag of the one that replaced it.
  let renewing = 0;
  let renewals = 0;
  let retrying = false;
  let failures = 0;
  // Whether the host was handed a token, or had no need of one now: false only when it wants one and the session couldn't give it.
  const keepToken = async (state: HandsState): Promise<boolean> => {
    if (!state.linked) {
      memo = undefined;
      return true;
    }
    memo ??= { since: now(), handedAt: undefined, handedFor: undefined };
    if (renewing !== 0 || !tokenDue(state, memo, now())) {
      return true;
    }
    const mine = ++renewals;
    renewing = mine;
    const handOver = async (): Promise<boolean> => {
      const token = await freshToken();
      // Renewing a token takes a moment, and the page may have read a newer status meanwhile: a token goes only to a host still linked.
      if (stopped || current?.linked !== true) {
        return true;
      }
      if (token === undefined) {
        return false;
      }
      memo = { since: memo?.since ?? now(), handedAt: now(), handedFor: state.version };
      // The chain goes with every renewal, not only a first link: the host keeps it in memory alone, checks it from its genesis against its own device's
      // keys, and a Remote grant signed after the app restarted (a Hub add or remove) verifies against it. A renewal links nothing without it.
      const device = await hostDevice();
      await hands.token(token, device);
      return true;
    };
    try {
      // A step that never answers is a failed renewal: the retry loop asks again, instead of the flag holding every later hand-over off for good.
      return await Promise.race([handOver(), giveUpAfter(MINT_WITHIN_MS).then(() => false)]);
    } finally {
      if (renewing === mine) {
        renewing = 0;
      }
    }
  };

  // A host that wants a token and couldn't be given one (no network yet after a sleep, the session's backend asleep) isn't left to the next change of
  // its status, which may be half a minute off: the renewal is tried again after 2 s, 4 s, 8 s ... until it is handed over or the host wants none.
  const keepTrying = async (): Promise<void> => {
    if (retrying) {
      return;
    }
    retrying = true;
    try {
      failures = 1;
      // (nobody signed in is nothing to renew: the sign-in hands the host its token itself)
      while (!stopped && current?.linked === true && current.wantsToken && options.token() !== undefined) {
        await retryAfter(renewWait(failures));
        const state = current;
        if (stopped || state?.linked !== true || !state.wantsToken) {
          return;
        }
        if (await keepToken(state).catch(() => false)) {
          return;
        }
        failures += 1;
      }
    } finally {
      retrying = false;
    }
  };

  // The network coming back is the moment a renewal that failed will work: the host is handed a token at once if it still wants one.
  const online = (): void => {
    const state = current;
    if (!stopped && state?.linked === true && state.wantsToken) {
      keepToken(state).then(
        (handed) => (handed ? undefined : keepTrying()),
        () => undefined,
      );
    }
  };
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("online", online);
  }
  // The session restoring is the other moment a token can be given: on a restart the host asks before the page has one, and the page hands it over
  // the turn the session holds one, ahead of the chat's own connection, not at the host's next change of status.
  const unwatch = options.onToken?.(online);

  const run = async (): Promise<void> => {
    await read();
    // No hands in this window: nothing more is asked of it.
    while (!stopped && current !== undefined) {
      const state: HandsState = current;
      keepSession(state).catch(() => undefined);
      // Not waited for: a renewal the network holds up must not stop the page following what the host says.
      keepToken(state).then(
        (handed) => (handed ? undefined : keepTrying()),
        () => undefined,
      );
      // A host that wants a token is asked again within TOKEN_AGAIN_MS, not left to a wait that may last a minute.
      const version = await hands.wait(state.version, state.linked && state.wantsToken ? TOKEN_AGAIN_MS : MAX_WAIT_MS);
      if (stopped) {
        return;
      }
      // The host held no wait, or gave no newer status: it isn't asked again at once.
      if (version === undefined || (version !== state.version && (await read()) === state)) {
        await sleep(RETRY_MS);
      }
    }
  };
  // A read or wait that throws ends one pass, not the loop: a page whose loop died never hands the host a token again.
  const keepRunning = async (): Promise<void> => {
    while (!stopped) {
      try {
        await run();
        return;
      } catch {
        await sleep(RETRY_MS);
      }
    }
  };
  keepRunning().catch(() => undefined);

  return {
    refresh: read,
    link: async (): Promise<Answer> => {
      // A window without hands has no host to hand a token to, so the session isn't asked for one.
      if (current === undefined) {
        return { ok: false, code: "unsupported" };
      }
      const token = await freshToken();
      if (token === undefined) {
        return { ok: false, code: "unavailable" };
      }
      const answer = await hands.token(token, await hostDevice());
      const state = await read();
      // A first link goes through the token above; the session follows it at once.
      if (answer.ok && state !== undefined) {
        await keepSession(state).catch(() => undefined);
      }
      return answer;
    },
    stop: () => {
      stopped = true;
      unwatch?.();
      if (typeof globalThis.removeEventListener === "function") {
        globalThis.removeEventListener("online", online);
      }
    },
  };
}
