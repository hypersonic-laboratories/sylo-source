// The ONE file that talks to the key page's frame: it posts requests to it and reads its answers and pushes (key page protocol version 1, DESIGN-3
// section 2.2). The key page lives on its own origin; this app origin learns from it a state and the device's id, nothing else, and asks it for
// nothing but the ops below. No secret, code or share ever crosses to here (D4): `result` is read for `state` and `device` alone, whatever else a
// message carries, and, for a chat op of client protocol rule 1176, its `chats` as plain values alone (`chats`): what the key page opened or made, never a key. A test holds the rest of the feature to never posting a message of its own (key-frame.test.ts, `key_frame_is_the_only_poster`).
//
// The frame is the page's: `attach` is handed its window once the iframe has loaded (KeyFrameHost). A request made before that waits for it.

/** What the key page is: no device yet, joining one, locked, or unlocked. */
export type KeyState = "empty" | "joining" | "locked" | "unlocked";

const STATES: readonly KeyState[] = ["empty", "joining", "locked", "unlocked"];

/**
 * Why the key page refused (protocol section 2.2), and `unreachable`: no answer from the frame in time. For `signin`: `none` (the page holds no open request of
 * that run, or does not place it) and `level` (its level is Transcendence with `actsFirst`: it draws no card); an older page that does not know the op says
 * `bad_request`.
 */
export type KeyCode =
  | "bad_request"
  | "busy"
  | "locked"
  | "not_registered"
  | "already_registered"
  | "no_prf"
  | "not_verified"
  | "wrong_passkey"
  | "cancelled"
  | "no_activation"
  | "bad_credential"
  | "damaged"
  | "unsigned"
  | "expired"
  | "declined"
  | "refused"
  | "offline"
  | "unsupported"
  | "none"
  | "level"
  | "no_chats"
  | "unreachable";

const CODES: readonly KeyCode[] = [
  "bad_request",
  "busy",
  "locked",
  "not_registered",
  "already_registered",
  "no_prf",
  "not_verified",
  "wrong_passkey",
  "cancelled",
  "no_activation",
  "bad_credential",
  "damaged",
  "unsigned",
  "expired",
  "declined",
  "refused",
  "offline",
  "unsupported",
  "none",
  "level",
  "no_chats",
];

/** An answer: the state (and the device's id, base64url, when there is one), or the code of the refusal. */
export type KeyReply =
  | {
      readonly ok: true;
      readonly state: KeyState;
      readonly device?: string;
      /** `lockedOpen`: the lock the person opened with a fresh check (base64url), for the open session of Locked alone. */
      readonly held?: { readonly lock: string; readonly kid: string; readonly ls: string };
      /** `lockedSign`: the statement the passkey signed (base64url). */
      readonly statement?: string;
    }
  | { readonly ok: false; readonly code: KeyCode };

/** The chat ops of client protocol rule 1176: what the app's chats ask the key page for each step that needs a key (core/chats/web-chats.ts). */
export const CHATS_OPS = ["talk_numbers", "talk_open", "talk_make", "chats_seal", "chats_open", "chat_proof"] as const;
export type ChatsOp = (typeof CHATS_OPS)[number];

/** A chat op's answer: its `chats` as plain values (text, numbers, booleans, lists and objects of them), or the code of the refusal. */
export type ChatsReply = { readonly ok: true; readonly chats: unknown } | { readonly ok: false; readonly code: KeyCode };

type Op =
  | ChatsOp
  | "status"
  | "join"
  | "unlock"
  | "signin"
  | "lock"
  | "touch"
  | "retire"
  | "cancel"
  | "locked_keep"
  | "locked_open"
  | "locked_forget"
  | "locked_sign"
  | "locked_relay";

/** The lock's secret as the key page keeps and gives it: base64url of the lock id, its key id and the secret. */
export interface LockHeld {
  readonly lock: string;
  readonly kid: string;
  readonly ls: string;
}

/** What a Locked statement asks the key page to have the passkey sign: a move in (`put`) or an opening (`open`, with its work and the activation key's id). */
export interface LockSignAsk {
  readonly kind: "open" | "put";
  readonly lock: string;
  readonly kid: string;
  readonly items: readonly string[];
  readonly nbf: number;
  readonly exp: number;
  readonly work?: string;
  readonly activation?: string;
}

/** The frame's window, as far as this file uses it. */
export interface FrameTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** A message as the window delivers it. */
export interface FrameMessage {
  readonly data: unknown;
  readonly origin: string;
  readonly source: unknown;
}

/** Where messages come from: the page's window in a browser, a script in a test. */
export interface MessageHub {
  listen(handler: (message: FrameMessage) => void): () => void;
}

export interface KeyFrameDeps {
  /** The key page's origin: messages go to it alone and come from it alone. */
  readonly origin: string;
  readonly hub: MessageHub;
  /** Whether the chat holds run `run`: the answer to the key page's `holds_run` ask. */
  readonly heldRun?: (run: string) => boolean;
  readonly now?: () => number;
}

/** The most a label holds (code points), as the key page takes it. */
const MAX_LABEL = 64;
const CONTROL = /[\p{Cc}\u2028\u2029]/u;
const RUN = /^[A-Za-z0-9_-]{1,64}$/;
/** At most one `touch` from the app in this long. */
export const TOUCH_EVERY_MS = 30_000;
/** How long each op waits for its answer; an op the person ends (join, unlock, signin) has none. */
const WAIT_MS: Readonly<Record<Op, number>> = {
  status: 10_000,
  join: 0,
  unlock: 0,
  signin: 0,
  lock: 5_000,
  touch: 5_000,
  retire: 3_000,
  cancel: 5_000,
  locked_keep: 0,
  locked_open: 0,
  locked_forget: 5_000,
  locked_sign: 0,
  locked_relay: 5_000,
  // a chat op is answered by the key page's core with no person in the way: one that doesn't come in this long is the page's that is gone or stuck
  talk_numbers: 10_000,
  talk_open: 20_000,
  talk_make: 20_000,
  chats_seal: 10_000,
  chats_open: 10_000,
  chat_proof: 10_000,
};

interface Pending {
  readonly resolve: (reply: KeyReply, chats?: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

export class KeyFrameClient {
  readonly #origin: string;
  readonly #heldRun: (run: string) => boolean;
  readonly #now: () => number;
  readonly #pending = new Map<string, Pending>();
  readonly #queue: { id: string; message: object }[] = [];
  readonly #listeners = new Set<(state: KeyState) => void>();
  readonly #relayed = new Set<(wire: string) => void>();
  readonly #unhub: () => void;
  #target: FrameTarget | undefined;
  #state: KeyState | undefined;
  #sequence = 0;
  #touchedAt: number | undefined;

  constructor(deps: KeyFrameDeps) {
    this.#origin = deps.origin;
    this.#heldRun = deps.heldRun ?? (() => false);
    this.#now = deps.now ?? Date.now;
    this.#unhub = deps.hub.listen((message) => this.#read(message));
  }

  /** The newest state the key page has told, or undefined before it has. */
  get state(): KeyState | undefined {
    return this.#state;
  }

  /** Calls `listener` with each state the key page reports, from an answer or a push. Returns the way to stop. */
  onState(listener: (state: KeyState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Calls `listener` with each server frame the key page relays back (the answer of a frame sent with `lockedRelay`), as wire text. Returns the way to stop. */
  onRelay(listener: (wire: string) => void): () => void {
    this.#relayed.add(listener);
    return () => this.#relayed.delete(listener);
  }

  /** The frame's window, once its page has loaded. A different window than before drops what was waiting on the old one. */
  attach(target: FrameTarget): void {
    if (this.#target !== undefined && this.#target !== target) {
      this.#failAll("unreachable");
    }
    this.#target = target;
    const waiting = this.#queue.splice(0);
    for (const entry of waiting) {
      this.#send(entry.message);
    }
  }

  /** Forgets the frame's window (the iframe is gone). */
  detach(): void {
    this.#target = undefined;
    this.#failAll("unreachable");
  }

  /** Stops reading messages and answers whatever waits as unreachable. */
  close(): void {
    this.#unhub();
    this.detach();
    this.#listeners.clear();
    this.#relayed.clear();
  }

  status(): Promise<KeyReply> {
    return this.#ask("status", {});
  }

  /** Sets this computer up; pending while the key page shows its code and runs the join, and ends when the person's unlock after it does. */
  join(label: string): Promise<KeyReply> {
    const points = [...label];
    if (points.length < 1 || points.length > MAX_LABEL || CONTROL.test(label)) {
      return Promise.resolve({ ok: false, code: "bad_request" });
    }
    return this.#ask("join", { label });
  }

  /** Unlocks; pending until the ceremony ends. */
  unlock(): Promise<KeyReply> {
    return this.#ask("unlock", {});
  }

  /**
   * Asks the key page to show its own sign-in sheet for the open request of run `run`, which it holds from its own connection; pending until the person
   * answers or declines there (`ok`), or the page can't show it (`locked`, `none`, `level`, `cancelled`). The app learns nothing of the request or the login.
   */
  signin(run: string): Promise<KeyReply> {
    // (not a run id: the page holds no request of it, and an older page's `bad_request` stays the one sign that it doesn't know the op)
    if (!RUN.test(run)) {
      return Promise.resolve({ ok: false, code: "none" });
    }
    return this.#ask("signin", { run });
  }

  lock(): Promise<KeyReply> {
    return this.#ask("lock", {});
  }

  /** The person's input, at most one per 30 s: undefined where one was sent lately (nothing goes). */
  touch(): Promise<KeyReply> | undefined {
    const now = this.#now();
    if (this.#touchedAt !== undefined && now - this.#touchedAt < TOUCH_EVERY_MS) {
      return undefined;
    }
    this.#touchedAt = now;
    return this.#ask("touch", {});
  }

  /** Signs this computer out of the key page: it wipes at once and sends the retire on, never waiting on the network. */
  retire(): Promise<KeyReply> {
    return this.#ask("retire", {});
  }

  /** Keeps the lock's secret behind a fresh check on the key page's own origin; pending until the person's check ends. */
  lockedKeep(held: LockHeld): Promise<KeyReply> {
    return this.#ask("locked_keep", { lock: held.lock, kid: held.kid, ls: held.ls });
  }

  /**
   * A fresh check, then the lock's secret for this open session of Locked (`held` in the answer); pending until the check ends. `named` is the lock and its key id (base64url): with
   * them, a page holding no copy of that lock reads it from the vault under the same check.
   */
  lockedOpen(named?: { readonly lock: string; readonly kid: string }): Promise<KeyReply> {
    return this.#ask("locked_open", named === undefined ? {} : { lock: named.lock, kid: named.kid });
  }

  /**
   * One client frame, as wire text, for the key page to send on its own connection: the writes into Locked whose passkey statement only that connection can have proved. Answered at once
   * (`ok`: it is sent; `locked`, `bad_request`, `offline`: it is not); the server's answer comes back on `onRelay`.
   */
  lockedRelay(wire: string): Promise<KeyReply> {
    return this.#ask("locked_relay", { wire });
  }

  /** Forgets what `lockedKeep` kept. */
  lockedForget(): Promise<KeyReply> {
    return this.#ask("locked_forget", {});
  }

  /** A `lock-open` or `lock-put` statement signed by the key page's passkey after the person's click (`statement` in the answer); pending until it ends. */
  lockedSign(ask: LockSignAsk): Promise<KeyReply> {
    return this.#ask("locked_sign", { ...ask });
  }

  /** Ends a pending join, unlock or sign-in (the person closed the panel). */
  cancel(): Promise<KeyReply> {
    return this.#ask("cancel", {});
  }

  /**
   * One chat op of client protocol rule 1176, with exactly its members (core/chats/web-chats.ts builds them): answered with the `chats` of the key page's
   * result, copied as plain values alone, or a code (`locked`, `no_chats`, `bad_request` from an older page, `unsupported`, `unreachable`).
   */
  async chats(op: ChatsOp, members: Readonly<Record<string, unknown>>): Promise<ChatsReply> {
    let chats: unknown;
    const reply = await this.#ask(op, members, (given) => {
      chats = given;
    });
    if (!reply.ok) {
      return reply;
    }
    return chats === undefined ? { ok: false, code: "damaged" } : { ok: true, chats };
  }

  #ask(op: Op, members: Readonly<Record<string, unknown>>, onChats?: (chats: unknown) => void): Promise<KeyReply> {
    this.#sequence += 1;
    const id = `r${this.#sequence}`;
    const message = { v: 1, id, op, ...members };
    return new Promise<KeyReply>((answer) => {
      const resolve = (reply: KeyReply, chats?: unknown): void => {
        if (reply.ok && chats !== undefined) {
          onChats?.(chats);
        }
        answer(reply);
      };
      const wait = WAIT_MS[op];
      const timer =
        wait === 0
          ? undefined
          : setTimeout(() => {
              this.#pending.delete(id);
              const at = this.#queue.findIndex((entry) => entry.id === id);
              if (at >= 0) {
                this.#queue.splice(at, 1);
              }
              resolve({ ok: false, code: "unreachable" });
            }, wait);
      this.#pending.set(id, { resolve, timer });
      if (this.#target === undefined) {
        this.#queue.push({ id, message });
      } else {
        this.#send(message);
      }
    });
  }

  #send(message: object): void {
    this.#target?.postMessage(message, this.#origin);
  }

  #failAll(code: KeyCode): void {
    this.#queue.length = 0;
    const all = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of all) {
      if (entry.timer !== undefined) {
        clearTimeout(entry.timer);
      }
      entry.resolve({ ok: false, code });
    }
  }

  #set(state: KeyState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) {
      listener(state);
    }
  }

  #read(message: FrameMessage): void {
    if (message.origin !== this.#origin || this.#target === undefined || message.source !== this.#target) {
      return;
    }
    const data = message.data;
    if (typeof data !== "object" || data === null || Array.isArray(data) || Reflect.get(data, "v") !== 1) {
      return;
    }
    const event = Reflect.get(data, "event");
    if (event === "relay") {
      const wire = Reflect.get(data, "wire");
      if (typeof wire === "string" && wire.length <= RELAY_MOST) {
        for (const listener of [...this.#relayed]) {
          listener(wire);
        }
      }
      return;
    }
    if (event === "state") {
      const state = STATES.find((known) => known === Reflect.get(data, "state"));
      if (state !== undefined) {
        this.#set(state);
      }
      return;
    }
    const id = Reflect.get(data, "id");
    if (typeof id !== "string") {
      return;
    }
    if (Reflect.get(data, "ask") === "holds_run") {
      const run = Reflect.get(data, "run");
      if (typeof run === "string" && RUN.test(run)) {
        this.#send({ v: 1, id, op: "holds_run", held: this.#heldRun(run), run });
      }
      return;
    }
    const waiting = this.#pending.get(id);
    if (waiting === undefined) {
      return;
    }
    const reply = readReply(data);
    if (reply === undefined) {
      return;
    }
    this.#pending.delete(id);
    if (waiting.timer !== undefined) {
      clearTimeout(waiting.timer);
    }
    if (reply.ok) {
      this.#set(reply.state);
    }
    const result = reply.ok ? Reflect.get(data, "result") : undefined;
    waiting.resolve(reply, typeof result === "object" && result !== null ? plainCopy(Reflect.get(result, "chats")) : undefined);
  }
}

/** The deepest a chat op's answer goes: a group's names, its people and each one's members. */
const CHATS_DEPTH = 8;

/**
 * A chat op's `chats` as plain values alone (text, finite numbers, booleans, and lists and plain objects of them), copied: a typed array, a handle or
 * anything else a page could post is never kept here. What it means is read member by member where it is asked (core/chats/web-chats.ts).
 *
 * A list keeps its positions: an item that isn't plain is `null` in its place, never dropped, since a batch's answers are matched to its asks by where they
 * stand. Every member is put as an own property, so one named `__proto__` stays a member and changes no prototype.
 */
function plainCopy(value: unknown, depth = 0): unknown {
  if (depth > CHATS_DEPTH) {
    return undefined;
  }
  if (typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => plainCopy(item, depth + 1) ?? null);
  }
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(value)) {
      const copied = plainCopy(member, depth + 1);
      if (copied !== undefined) {
        Object.defineProperty(out, name, { value: copied, enumerable: true, writable: true, configurable: true });
      }
    }
    return out;
  }
  return undefined;
}

/** The longest frame the key page may relay back, in characters: an answer to a Locked write is a few hundred bytes. */
const RELAY_MOST = 16_384;

/** The longest statement the key page may give back, in base64url characters: far above any real one, so a page can't stuff an answer. */
const STATEMENT_MOST = 8192;

function heldOf(value: unknown): LockHeld | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const [lock, kid, ls] = [Reflect.get(value, "lock"), Reflect.get(value, "kid"), Reflect.get(value, "ls")];
  return typeof lock === "string" && typeof kid === "string" && typeof ls === "string" && lock.length <= 64 && kid.length <= 64 && ls.length <= 64
    ? { lock, kid, ls }
    : undefined;
}

/** An answer, copied member by member: `state`, `device`, `held` and `statement` of a result, a known code of a refusal. Anything else a message carries is dropped here. */
function readReply(data: object): KeyReply | undefined {
  if (Reflect.get(data, "ok") === true) {
    const result = Reflect.get(data, "result");
    if (typeof result !== "object" || result === null) {
      return undefined;
    }
    const state = STATES.find((known) => known === Reflect.get(result, "state"));
    if (state === undefined) {
      return undefined;
    }
    const device = Reflect.get(result, "device");
    const held = heldOf(Reflect.get(result, "held"));
    const statement = Reflect.get(result, "statement");
    return {
      ok: true,
      state,
      ...(typeof device === "string" && device.length <= 64 ? { device } : {}),
      ...(held === undefined ? {} : { held }),
      ...(typeof statement === "string" && statement.length <= STATEMENT_MOST ? { statement } : {}),
    };
  }
  if (Reflect.get(data, "ok") === false) {
    const code = CODES.find((known) => known === Reflect.get(data, "code"));
    return { ok: false, code: code ?? "damaged" };
  }
  return undefined;
}

/** This page's window as the hub: every message it receives. */
export function browserHub(): MessageHub {
  return {
    listen(handler) {
      const on = (event: globalThis.MessageEvent) => handler({ data: event.data, origin: event.origin, source: event.source });
      window.addEventListener("message", on);
      return () => window.removeEventListener("message", on);
    },
  };
}
