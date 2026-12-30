// The key page in its frame: it answers the app's requests (protocol.ts) and nobody else's, pushes its state when it changes, asks the app its
// one question, and locks when the tab closes or the browser freezes it. It listens from the first moment the script runs; a request that
// comes while the page is still loading waits for it, and is `damaged` if the page never loads.
//
// Every message it sends is built here, one function per direction, from fixed members: an answer's `result` holds a state and the device's
// id, nothing else, whatever a result might carry (a typed array, a PRF output, a code). A chat op's answer (rule 1176) adds `chats`, which the
// page built of named members alone and which crosses as plain values only: text, numbers, booleans, and lists and objects of them.

import { type ChatsResult, plainCopy } from "./chats-protocol.ts";
import type { KeyPage, Outcome } from "./key-page.ts";
import { type Answer, type Ask, type Push, type Request, type Result, readRequest, STATES, type State } from "./protocol.ts";

type Outgoing = Answer | Push | Ask;

/** The window the page runs in, as far as it uses it. `freeze` is not on the window's list: Chrome fires it at the document and it doesn't
 * bubble (Page Lifecycle, "fire an event named freeze at doc"), so a listener on the window never hears it. */
export interface FrameWindow {
  readonly parent: unknown;
  addEventListener(type: "message" | "pagehide", listener: (event: never) => void): void;
  readonly document: { addEventListener(type: "freeze", listener: (event: never) => void): void };
}

/** The app's side of the conversation, for the steps that talk to it unasked (PR8). */
export interface AppLink {
  /** Pushes the state to the app. */
  push(state: State): void;
  /** Pushes one answer to a relayed frame, as wire text, to the app. */
  relay(wire: string): void;
  /** Asks the app whether a full device holds `run`; no answer in 2 seconds is "not held". */
  ask(run: string): Promise<boolean>;
}

/** How long the app has to answer `holds_run`. */
export const ASK_MS = 2000;

/** The result as it crosses to the app: its known members alone, each of its own type, so nothing a result carries is ever cloned across. `held` is the lock
 * the person opened with a fresh check, for Locked's open session; `statement` is a passkey-signed statement. */
export function copyResult(result: Result): Result {
  const state = STATES.find((known) => known === result.state) ?? "locked";
  const held = result.held;
  const copied = plainCopy(result.chats);
  const chats = typeof copied === "object" && copied !== null && !Array.isArray(copied) ? (copied as ChatsResult) : undefined;
  return {
    state,
    ...(typeof result.device === "string" ? { device: result.device } : {}),
    ...(held !== undefined && typeof held.lock === "string" && typeof held.kid === "string" && typeof held.ls === "string"
      ? { held: { lock: held.lock, kid: held.kid, ls: held.ls } }
      : {}),
    ...(typeof result.statement === "string" ? { statement: result.statement } : {}),
    ...(chats === undefined ? {} : { chats }),
  };
}

interface Message {
  readonly origin: string;
  readonly source: { postMessage(message: Outgoing, targetOrigin: string): void } | null;
  readonly data: unknown;
}

/** The Locked ops: each reads the members its request carries, which `readRequest` has checked, and refuses what lacks one. */
function runLocked(page: KeyPage, request: Request): Promise<Outcome> {
  const { op, lock, kid, ls, kind, items, nbf, exp, work, activation, wire } = request;
  if (op === "locked_open") {
    return page.lockedOpen(lock !== undefined && kid !== undefined ? { lock, kid } : undefined);
  }
  if (op === "locked_relay" && wire !== undefined) {
    return Promise.resolve(page.lockedRelay(wire));
  }
  if (op === "locked_forget") {
    return page.lockedForget();
  }
  if (op === "locked_keep" && lock !== undefined && kid !== undefined && ls !== undefined) {
    return page.lockedKeep({ lock, kid, ls });
  }
  if (op === "locked_sign" && kind !== undefined && lock !== undefined && kid !== undefined && items !== undefined && nbf !== undefined && exp !== undefined) {
    return page.lockedSign({ kind, lock, kid, items, nbf, exp, ...(work === undefined ? {} : { work }), ...(activation === undefined ? {} : { activation }) });
  }
  return Promise.resolve({ ok: false, code: "bad_request" });
}

/** Starts answering the app at `appOrigin`, the page's parent window alone, with `page` once it has loaded. Gives the app's link. */
export function listen(
  win: FrameWindow,
  page: KeyPage | Promise<KeyPage>,
  appOrigin: string,
  timers: { setTimeout(run: () => void, ms: number): unknown; clearTimeout(timer: unknown): void } = globalThis,
): AppLink {
  const loaded = Promise.resolve(page);
  // The page once loaded, so a lock is never deferred: before that it holds no key to drop.
  let ready: KeyPage | undefined = page instanceof Promise ? undefined : page;
  const parent = (): { postMessage(message: Outgoing, targetOrigin: string): void } | undefined => {
    const target = win.parent;
    return typeof target === "object" && target !== null && typeof Reflect.get(target, "postMessage") === "function"
      ? (target as { postMessage(message: Outgoing, targetOrigin: string): void })
      : undefined;
  };
  const asks = new Map<string, (held: boolean) => void>();
  let asked = 0;
  const link: AppLink = {
    push: (state) => {
      const message: Push = { v: 1, event: "state", state: STATES.find((known) => known === state) ?? "locked" };
      parent()?.postMessage(message, appOrigin);
    },
    relay: (wire) => {
      const message: Push = { v: 1, event: "relay", wire };
      parent()?.postMessage(message, appOrigin);
    },
    ask: (run) =>
      new Promise<boolean>((resolve) => {
        asked += 1;
        const id = `ask-${asked}`;
        const timer = timers.setTimeout(() => finish(false), ASK_MS);
        const finish = (held: boolean): void => {
          timers.clearTimeout(timer);
          asks.delete(id);
          resolve(held);
        };
        asks.set(id, finish);
        const message: Ask = { v: 1, id, ask: "holds_run", run };
        parent()?.postMessage(message, appOrigin);
      }),
  };
  loaded.then(
    (done) => {
      ready = done;
      done.onState((state) => link.push(state));
    },
    // A page that fails to load is answered for below; nothing else waits on it.
    () => undefined,
  );
  win.addEventListener("pagehide", () => ready?.lock());
  // A frozen page runs no timers, so the idle lock can't keep time while frozen: it locks as it goes.
  win.document.addEventListener("freeze", () => ready?.lock());
  win.addEventListener("message", (event: Message) => {
    const request = readRequest(event, { origin: appOrigin, source: win.parent });
    if (request === undefined || event.source === null) {
      return;
    }
    const source = event.source;
    if ("refused" in request) {
      source.postMessage({ v: 1, id: request.id, ok: false, code: request.refused }, appOrigin);
      return;
    }
    if (request.op === "holds_run") {
      // An answer to the page's ask, never answered back; one for no ask of ours is ignored.
      asks.get(request.id)?.(request.held === true);
      return;
    }
    const reply = (outcome: Outcome): void => {
      const answer: Answer = outcome.ok
        ? { v: 1, id: request.id, ok: true, result: copyResult(outcome.result) }
        : { v: 1, id: request.id, ok: false, code: outcome.code };
      source.postMessage(answer, appOrigin);
    };
    const run = async (): Promise<Outcome> => {
      const loadedPage = await loaded;
      switch (request.op) {
        case "status":
          return loadedPage.status();
        case "join":
          return loadedPage.join(request.label ?? "");
        case "unlock":
          return loadedPage.unlock();
        case "retire":
          return loadedPage.retire();
        case "cancel":
          return loadedPage.cancel();
        case "lock":
          loadedPage.lock();
          return loadedPage.status();
        case "touch":
          loadedPage.touch();
          return loadedPage.status();
        case "signin":
          return loadedPage.signin(request.run ?? "");
        case "locked_keep":
        case "locked_open":
        case "locked_forget":
        case "locked_sign":
        case "locked_relay":
          return runLocked(loadedPage, request);
        case "talk_numbers":
        case "talk_open":
        case "talk_make":
        case "chats_seal":
        case "chats_open":
        case "chat_proof":
          return request.chats === undefined ? { ok: false, code: "bad_request" } : loadedPage.chats(request.chats);
        case "holds_run":
          return { ok: false, code: "bad_request" };
      }
    };
    run().then(reply, () => reply({ ok: false, code: "damaged" }));
  });
  return link;
}
