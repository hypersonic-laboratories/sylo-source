/**
 * The bridge between an app's web view and the host: the one place an app's call becomes anything. The app is untrusted code, so every message is
 * checked before it reaches a handler, in this order: rate, size, shape, then the allow-list the manifest draws. Pure functions and a clock, so a
 * test runs it without a view.
 *
 *   const bridge = createBridge({ manifest, handlers });
 *   const reply = await bridge.receive(rawMessage);   // a BridgeReply to send back to the app, or null to stay silent
 *   bridge.close();                                    // the view is gone: nothing answers it any more
 *
 * - What arrives is always a string in the wire form of ./wire.ts, whatever the view: the relay in the outer document turns the app's message into
 *   one (and caps its size there), so no object from the app (a buffer, a map, a getter) ever reaches this side. Its length is read before a
 *   character of it is parsed, and what handlers get is the parsed JSON, never the app's own object.
 * - Every request carries an id the app chose; every reply echoes it. A message with no usable id gets no reply, and an id still being answered
 *   is not taken a second time.
 * - A call is allowed when its method is in the app API table (@sylo/bundle/api) and is one of the app's own (rows, small state, native touches), or names a capability the manifest holds. A table
 *   the manifest does not declare is refused. A refused call never reaches a handler, and the reply says why in a fixed set of codes, not text from inside.
 * - A handler is host code and is told nothing about who is calling. It must still treat `args` as data from a stranger: this file checks the method
 *   and the table, not the rest of what the app put in `args`.
 */
import { apiMethod, methodAllowed } from "@sylo/bundle/api";
import { APP_ERROR_WORDS, type AppErrorCode } from "@sylo/protocol/client/pod-bundles";

import type { HostManifest } from "./manifest";
import { WIRE } from "./wire";

export type BridgeLimits = {
  /** The most a message may be, in bytes. */
  maxBytes: number;
  /** The most messages a second (a notice of the policy has a small count of its own). */
  perSecond: number;
  /** The most calls being answered at one time. */
  inFlight: number;
  /** How deep a call's `args` may nest. */
  depth: number;
};

/** The longest a call may wait for its answer, whatever the handler does: past it the app is told `unavailable`, so a screen never waits for ever (a call the person answers by hand, `secrets.ask`, has no limit). */
export const CALL_DEADLINE_MS = 75_000;
const NO_DEADLINE: ReadonlySet<string> = new Set(["secrets.ask"]);

export const BRIDGE_LIMITS: BridgeLimits = { maxBytes: 256 * 1024, perSecond: 50, inFlight: 32, depth: 24 };

export type BridgeErrorCode =
  | "too_large"
  | "bad_request"
  | "rate_limited"
  | "unknown_method"
  | "denied"
  | "unavailable"
  | "no_host"
  | "not_found"
  | "out_of_sparks"
  | "failed";

export type BridgeReply = { id: string; ok: true; result: unknown } | { id: string; ok: false; error: { code: BridgeErrorCode; message: string } };

export type BridgeHandler = (args: unknown) => Promise<unknown> | unknown;

/**
 * What the Hub's own apps' calls need beyond the app API table (`files.pick` and its kin are the Hub apps' file touches, which no pod app has): kept as they were.
 * Everything else comes from the table the pod's desk reads too, so the two cannot drift. That moves some Hub calls: `ai.see` and `ai.embed` now need their own capability
 * (a Hub app holds only `ai`), `ai.transcribe` needs `ai.transcribe` (was `ai.voice`), and `app.call`, `kv.list`, `db.query` and the new net, web, memory.propose and host methods are in the table.
 */
/**
 * What the app's frame tells the device by itself (./document.ts): the screen's background (`view.theme`, bundle rule 48), for the page around the app, and whether the
 * person is typing (`view.editing`), so a redraw from outside waits for them.
 */
const FRAME_SAYS: ReadonlySet<string> = new Set(["view.theme", "view.editing"]);

const HUB_ONLY_CAPABILITY_OF: Readonly<Record<string, string>> = {
  "files.pick": "files",
  "files.url": "files",
  "files.capture": "files",
};

const NOTICES_PER_SECOND = 10;
const MAX_ID = 64;
const MAX_METHOD = 64;

const bytes = (s: string): number => new TextEncoder().encode(s).length;

export type Bridge = {
  /** One message from the app, as the view delivered it (a string: ./wire.ts). */
  receive(raw: unknown): Promise<BridgeReply | null>;
  /** The view this bridge answers is gone: calls still running are dropped, and anything that arrives is ignored. */
  close(): void;
};

/** A value, or a function that gives the current one: a host whose manifest or handlers change while an app runs passes functions, and a call is checked against what they say when it arrives. */
type Live<T> = T | (() => T);

export type BridgeOptions = {
  manifest: Live<HostManifest>;
  handlers: Live<Readonly<Record<string, BridgeHandler>>>;
  limits?: BridgeLimits;
  /** How long a call may wait for its answer (`CALL_DEADLINE_MS`). */
  deadlineMs?: number;
  now?: () => number;
  /** The outer document's policy refused something the app tried (the directive's name). Heard at a small rate of its own; carries no authority. */
  onBlocked?: (directive: string) => void;
};

/** How deep a parsed value goes, counted without recursion (a hostile message is a 256 KiB tower of brackets, not a tree handlers can walk). */
function deeperThan(value: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (node === null || typeof node !== "object") continue;
    if (depth > limit) return true;
    for (const child of Array.isArray(node) ? node : Object.values(node)) stack.push([child, depth + 1]);
  }
  return false;
}

/** The id at the front of a call's text, read without parsing it (the shim writes `{"id":...` first), for the one reply a message too big to parse gets. */
function frontId(text: string): string | null {
  const m = /^\{\s*"id"\s*:\s*"([^"\\]{1,64})"/u.exec(text.slice(0, 160));
  return m ? m[1] : null;
}

export function createBridge({ manifest, handlers, limits = BRIDGE_LIMITS, deadlineMs = CALL_DEADLINE_MS, now = Date.now, onBlocked }: BridgeOptions): Bridge {
  const deadline = deadlineMs;
  const arrivals: number[] = [];
  const notices: number[] = [];
  const running = new Set<string>();
  let closed = false;

  const fail = (id: string, code: BridgeErrorCode, message: string): BridgeReply => ({ id, ok: false, error: { code, message } });

  /** A forwarded call's refusal carries the pod's code as its message: the app is told which of these it was, not only that it failed. */
  const refusal = (id: string, error: unknown): BridgeReply => {
    const code = error instanceof Error ? error.message : "";
    const words = (known: AppErrorCode): string => APP_ERROR_WORDS[known];
    if (code === "not_granted") return fail(id, "denied", words(code));
    if (code === "unavailable") return fail(id, "unavailable", words(code));
    if (code === "rate_limited" || code === "too_many_calls" || code === "limit_reached") return fail(id, "rate_limited", words(code));
    // the pod's other fixed codes are told to the app by name, so a screen can say what is wrong and not only that something is
    if (code === "no_host" || code === "not_found" || code === "out_of_sparks") return fail(id, code, words(code));
    if (code === "not_available") return fail(id, "unavailable", words(code));
    return fail(id, "failed", words("failed"));
  };

  const allowed = (method: string, args: unknown, tables: ReadonlySet<string>, granted: ReadonlySet<string>): BridgeErrorCode | null => {
    // what the frame says by itself to this device, never an app's call and never sent on (./document.ts): not in the app API, so no app is taught it
    if (FRAME_SAYS.has(method)) return null;
    const known = apiMethod(method);
    if (known === undefined) {
      if (!Object.hasOwn(HUB_ONLY_CAPABILITY_OF, method)) return "unknown_method";
      return granted.has(HUB_ONLY_CAPABILITY_OF[method] as string) ? null : "denied";
    }
    if (known.need === "own" && method.startsWith("db.")) {
      const table = args && typeof args === "object" ? (args as { table?: unknown }).table : undefined;
      if (typeof table !== "string" || !tables.has(table)) return "denied";
    }
    return methodAllowed(method, [...granted]) ? null : "denied";
  };

  /** A handler's answer, or a refusal `unavailable` once the call has waited past its deadline (the handler is not stopped: a write it finishes late has still happened). */
  const within = <T>(answer: Promise<T> | T, method: string): Promise<T> | T => {
    if (NO_DEADLINE.has(method)) return answer;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("unavailable")), deadline);
      Promise.resolve(answer).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  };

  /** Admit one message into a second's budget. A refused one is not written down, so a flood costs nothing to keep. */
  const admit = (log: number[], most: number): boolean => {
    const t = now();
    while (log.length > 0 && t - log[0] >= 1000) log.shift();
    if (log.length >= most) return false;
    log.push(t);
    return true;
  };

  return {
    close() {
      closed = true;
      running.clear();
    },
    async receive(raw) {
      if (closed || typeof raw !== "string" || raw.length === 0) return null;
      const kind = raw[0];
      const body = raw.slice(1);

      // a notice has a small budget of its own, so a flood of calls does not hide what the policy refused
      if (kind === WIRE.notice) {
        if (admit(notices, NOTICES_PER_SECOND) && body.length <= 64) onBlocked?.(body);
        return null;
      }
      const admitted = admit(arrivals, limits.perSecond);
      if (kind === WIRE.oversize) {
        // the relay saw a message past the limit and sends only its id
        return admitted && body.length >= 1 && body.length <= MAX_ID ? fail(body, "too_large", "That message is too large.") : null;
      }
      if (kind !== WIRE.call) return null;

      // The length test comes first: nothing past the limit is parsed (UTF-16 units are at least a byte each, so past it in units is past it in bytes).
      if (body.length > limits.maxBytes || bytes(body) > limits.maxBytes) {
        const id = frontId(body);
        return admitted && id ? fail(id, "too_large", "That message is too large.") : null;
      }
      if (!admitted) {
        const id = frontId(body);
        return id ? fail(id, "rate_limited", "Too many calls; slow down.") : null;
      }

      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch {
        return null;
      }
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const { id, method, args } = value as { id?: unknown; method?: unknown; args?: unknown };
      if (typeof id !== "string" || id === "" || id.length > MAX_ID) return null;
      if (running.has(id)) return null;
      if (typeof method !== "string" || method === "" || method.length > MAX_METHOD) return fail(id, "bad_request", "That call is not valid.");
      if (deeperThan(args, limits.depth)) return fail(id, "bad_request", "That call is not valid.");
      if (running.size >= limits.inFlight) return fail(id, "rate_limited", "Too many calls; slow down.");

      // read now, not at creation: a capability the person has since taken back is gone for the next call
      const current = typeof manifest === "function" ? manifest() : manifest;
      const refused = allowed(method, args, new Set(Object.keys(current.tables ?? {})), new Set(current.capabilities ?? []));
      if (refused === "unknown_method") return fail(id, refused, "There is no such call.");
      if (refused) return fail(id, refused, "This app may not do that.");
      const table = typeof handlers === "function" ? handlers() : handlers;
      const handler = Object.hasOwn(table, method) ? table[method] : undefined;
      if (!handler) return fail(id, "unavailable", "That is not available here.");
      running.add(id);
      try {
        // What goes back is JSON, as measured: a handler's cycle becomes a refusal here and its function or undefined is dropped, not an exception in the transport.
        const result = JSON.parse(JSON.stringify((await within(handler(args), method)) ?? null)) as unknown;
        return closed ? null : { id, ok: true, result };
      } catch (error) {
        return closed ? null : refusal(id, error);
      } finally {
        running.delete(id);
      }
    },
  };
}
