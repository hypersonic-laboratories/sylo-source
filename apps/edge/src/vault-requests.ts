// Your Sylo's requests to change what only the person's devices write: a login or a card added or edited, or the autonomy level set (client
// protocol, rules 819 to 824; commands spec, rules 163 to 165). A request names nothing secret; it lives here, in memory, for as long as the call
// that waits on it, at most `VAULT_REQUEST_WAIT_MS`; only a full device's `vault_answer` answers it, after the person's own check on that device.
// A login or a card is written by the device itself, sealed, as any vault record; the person's details are kept by the device with the details
// ops (rules 827 to 835) after the same check; the level, which the server keeps, is set here on the
// device's `done`. Each request's end is one event of the person's activity log with `actor` `sylo` (rules 654 and 682).
//
// What the model reads is how a request ended, and nothing else: never a password, a number, or whether the vault held a login for the site.
import type { CommandGate } from "@sylo/cli/autonomy";
import { CommandError } from "@sylo/cli/command";
import type { VaultAway, VaultDevice, VaultEnd, VaultRequests } from "@sylo/cli/context";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { OutcomeInbox } from "@sylo/loop/turns";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  MAX_OPEN_VAULT_REQUESTS,
  MAX_OPEN_VAULT_REQUESTS_KEPT,
  VAULT_REQUEST_KEPT_MS,
  VAULT_REQUEST_MINOR,
  VAULT_REQUEST_WAIT_MS,
  type VaultAnswerFrame,
  type VaultAsk,
  type VaultRequestFrame,
  vaultAskMinor,
  vaultAskSchema,
} from "@sylo/protocol/client/vault-requests";
import { type DeviceAgent, type DeviceKind, deviceAgentRead, deviceAgentText } from "./connect.ts";
import { type Log, logEvent } from "./log.ts";
import { type Ask, askTitle, type VaultAskWords } from "./notifier.ts";
import type { SentStore } from "./transcript-sent.ts";
import type { StoredEnd, StoredInbox, StoredRequest, VaultRequestStore } from "./vault-request-store.ts";

/** A request's id: 12 random bytes, so none is ever given twice. */
const REQUEST_ID_BYTES = 12;

function newRequestId(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(REQUEST_ID_BYTES)));
}

/** The ask a request is for the notifier: its id and chat, and a line made of what the card shows (`askTitle`), never a username, a card's name or a secret. */
function askOf(id: string, ask: VaultAsk, thread: string | undefined): Omit<Ask, "open"> {
  return { id, thread, title: askTitle({ kind: "vault", ask }), words: { kind: "vault", ask: vaultWords(ask) } };
}
// Only what the line says, so the ask the notifier holds carries no username, card name or level.
function vaultWords(ask: VaultAsk): VaultAskWords {
  switch (ask.what) {
    case "login":
      return ask.op === "make" ? { what: "login", op: "make" } : { what: "login", op: ask.op, site: ask.site };
    case "card":
      return { what: "card", op: ask.op };
    case "autonomy":
    case "details":
      return { what: ask.what };
  }
}
/** How many settled requests are remembered, as they ended, to show a device that answers one late: in memory, the newest kept. */
const SETTLED_KEPT = 64;

/** How a request ended (rule 820), and `failed` for a level a yes couldn't set. */
type Ended = Extract<VaultEnd, "done" | "declined" | "expired" | "closed" | "failed" | "unconfirmable">;

/**
 * Lab's durable card (`VaultRequestHost.kept`): a request is kept sealed in the object's storage for a day, a task that asked parks on it as on an approval, and how it
 * ended reaches the task's mail, or the turns' inbox when no task waits, which starts the follow-up. The passkey check and the Vault write stay on the device.
 */
export interface VaultKept {
  readonly store: VaultRequestStore;
  /** Makes the task wait on the request as on an approval card, pausing once its step ends; false when it can't wait (it is not working now). */
  readonly park: (runId: string, requestId: string) => Promise<boolean>;
  /** Posts how a request ended to the task's mail; false when the task has ended. */
  readonly toRun: (runId: string, text: string) => Promise<boolean>;
  /** An end waits in the turns' inbox. */
  readonly toTurns: () => void;
  /** Asks to be called back (`expireDue`) at `at`, durably: an alarm. */
  readonly wakeAt: (at: number) => void;
  /** Something failed that the person can't see. */
  readonly failed: (error: unknown) => void;
}

export interface VaultRequestHost {
  readonly now: () => number;
  /** The durable store of the requests, where the object has keys of its own. */
  readonly kept?: VaultKept;
  /** Sends a frame to every connection that had its sync, each as its minor and role read it: only a full device's of minor 83 or more gets one. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** The full devices' connections of `minor` or more open and synced now: none, and nothing is asked. */
  readonly devices: (minor: number) => readonly WebSocket[];
  /** Whether a connection speaks `vault_make`: one that does not is never shown a make's card, so it cannot answer one. */
  readonly makes?: (socket: WebSocket) => boolean;
  /** How many browsers' companion connections are open and synced now: a browser holds none of the person's keys, so it can show nothing here (rule 824). */
  readonly browsers: () => number;
  /** The kind of device a full device's connection comes from, when the edge named it. */
  readonly kindOf?: (socket: WebSocket) => DeviceKind | undefined;
  /** Whether a device's app said it is hidden (client protocol, rule 1018): its connection is open, and carries the request, but nobody is looking through it. */
  readonly hidden?: (socket: WebSocket) => boolean;
  /** Notifies the person's phones that something waits for them, while `ask.open()` says it still does (a `card` ask, rule 111 of the backend API). */
  readonly notify?: (ask: Ask) => void;
  /** Notifies their phones now that something waits: true once the backend says it reached one. */
  readonly reach?: (ask: Omit<Ask, "open">) => Promise<boolean>;
  /** The newest minor a phone of theirs had its sync at, kept across restarts: what a phone not connected now can show. */
  readonly phones?: { readonly minor: () => number | undefined; readonly note: (minor: number) => void };
  /** Sets the autonomy level a device's yes named; false when it can't be set now. */
  readonly setLevel: (level: Extract<VaultAsk, { what: "autonomy" }>["level"]) => Promise<boolean>;
  /** One event of the activity log, metadata alone. Never fails. */
  readonly audited: (event: AuditEvent) => void;
  /** A request nobody waits on (its turn was told it opened) ended because the device it opened on can't confirm it: the person is told, since nothing else would say. */
  readonly unconfirmed?: (request: VaultRequestFrame, message: number) => void;
  /** A request opened or ended: presence may change (rule 24). */
  readonly changed: () => void;
  readonly log?: Log;
}

/**
 * Where the person wrote the message a turn answers: a browser's companion connection (`web`), or a full device of a kind (`device` where the
 * edge named none) speaking `minor`.
 */
export type VaultSender =
  | { readonly kind: "web"; readonly agent?: DeviceAgent }
  | { readonly kind: DeviceKind | "device"; readonly minor: number; readonly agent?: DeviceAgent };

/** Which work asks: a turn (no run) or a run, in a side thread or the main one; for a turn, where the person wrote from, when it is known. */
export interface VaultAsker {
  readonly runId?: string;
  readonly thread?: string;
  readonly from?: VaultSender;
  /**
   * A turn's ask: the call is told as soon as the form is open on the device the person wrote from, and nothing waits on its end, so a form they fill in after the
   * turn's own time never moves the turn on as a task. The request still ends as any does (an answer, or its time); a task's ask leaves this out and waits.
   */
  readonly returnsOnOpen?: true;
  /**
   * With `returnsOnOpen`, a typed password: the answer is decided at once from what the desk already knows of the devices, never from a timed wait. Every connected device
   * One that has confirmed before is `opened` on it. Otherwise the form is `sent` (an `opened` answer with `sent`): nobody claims it is open, and its end (every device answering it can't) is told to the person once, by `unconfirmed`.
   */
  readonly decidesFirst?: true;
  /** The person's message the ask answers: a request that can't be confirmed is told for one message once, however many requests it made. */
  readonly message?: number;
  /**
   * Lab's task: with no device connected right now the request opens all the same and their phones are told (a device that connects finds it in its sync), as one
   * written on a device is, and the task waits for it. Left out, a call finding no device is told `no_device` and nothing opens.
   */
  readonly keepsOpen?: true;
}

/** A device's kind in the person's words. A web page is never one: the Vault desk leaves it out (rule 824). */
function deviceWords(kind: DeviceKind | "device" | undefined): VaultDevice {
  if (kind === "phone" || kind === "computer") {
    return kind;
  }
  return "device";
}

/** Where they wrote, a web page that keeps its own device read as the web: it holds no keys the Vault could use (rule 824). */
function sender(from: VaultSender | undefined): VaultSender | undefined {
  return from?.kind === "browser" ? { kind: "web" } : from;
}

interface OpenRequest {
  readonly frame: VaultRequestFrame;
  /** Ends it once. While a device's yes is being carried out (`claimed`), only that yes ends it: nothing else (a later answer, its time, a stop) can. */
  readonly settle: (end: Ended, device?: string, byClaim?: boolean) => void;
  claimed: boolean;
  /** The connections that answered they can't confirm it with a passkey: once every one connected has, it ends `unconfirmable`. */
  readonly unable: Set<WebSocket>;
  /** Opened for where the person wrote: it waits for a device that can confirm it (their phone can come back) and never ends `unconfirmable`. */
  readonly holds: boolean;
  /** Ends the call waiting on it with where it went instead, the request still open: written on a computer that can't confirm it. */
  readonly release: ((away: VaultAway) => void) | undefined;
  /** Whether their phones are told it waits: at once, whoever is connected, as any ask is. */
  readonly pushes: boolean;
  /** No call waits on it: the person must be told if it ends because their device can't confirm it. */
  readonly quiet: boolean;
  /** The person's message it answers (`VaultAsker.message`), for one notice per message. */
  readonly message: number | undefined;
  /** Kept as a durable card (lab): it ends by its stored time, and how it ended is told to the task that parked on it or to the turns. */
  readonly kept: boolean;
  /** Who is told how a kept request ended: the task that parked on it, the turns, or nobody (a reply code wrote). */
  inbox: StoredInbox;
}

/** How each end is told in the activity log: the person's no is `refused`, and anything that left it undone `failed`. */
const OUTCOMES = Object.freeze({
  done: "done",
  declined: "refused",
  expired: "failed",
  closed: "failed",
  failed: "failed",
  unconfirmable: "failed",
} as const satisfies Record<Ended, string>);

/** What an ask is in the activity log: the person's details are a `profile` edit, since the device writes them with the details ops. */
function askedEvent(ask: VaultAsk): Pick<AuditEvent, "action" | "kind" | "level"> {
  if (ask.what === "autonomy") {
    return { action: "autonomy.set", level: ask.level };
  }
  if (ask.what === "details") {
    return { action: "vault.edit", kind: "profile" };
  }
  return { action: ask.op === "edit" ? "vault.edit" : "vault.add", kind: ask.what === "login" ? "login" : "card" };
}

/** The event of the activity log a request's end is (rules 654 and 682): what your Sylo asked for, and how it ended. */
export function requestEvent(ask: VaultAsk, end: Ended, at: number, device?: string): AuditEvent {
  const outcome = OUTCOMES[end];
  return { at, actor: "sylo", ...askedEvent(ask), outcome, ...(device === undefined ? {} : { device }) };
}

/** Who is told how a kept request ended: nobody when a reply code wrote for the person's message, else the task that asked, or the turns. */
function inboxOf(asker: VaultAsker): StoredInbox {
  if (asker.message !== undefined) {
    return "none";
  }
  return asker.runId === undefined ? "turn" : "run";
}

/** What a request is, in words for the model: only what it asked for, as the model itself asked it (never a username, a card's name or a secret). */
function subjectWords(ask: VaultAsk): string {
  switch (ask.what) {
    case "login":
      return `${ask.op === "edit" ? "changing the login" : "saving a login"}${ask.site === undefined ? "" : ` for ${ask.site}`}`;
    case "card":
      return ask.op === "add" ? "saving a card" : "changing a card";
    case "autonomy":
      return "changing how much you do on your own";
    case "details":
      return "saving their details";
  }
}

/** How a kept request ended, as the task or the turn that asked reads it: the outcome and what to do next, never a password, a number or a code. */
export function endText(ask: VaultAsk, end: StoredEnd): string {
  const subject = subjectWords(ask);
  switch (end) {
    case "done":
      return ask.what === "details"
        ? "The person finished saving their details on their device. Read them now with sylo details list; if one is still missing, they left it empty."
        : `The person finished ${subject} on their device. You never see a password or a number.`;
    case "declined":
      return `The person said no to ${subject} on their device, so nothing changed. Don't ask again unless they want it.`;
    case "expired":
      return `The person didn't answer the request for ${subject} within a day, so nothing changed.`;
    case "unconfirmable":
      return `None of their devices could check it's them for ${subject}, so it wasn't done and nothing changed.`;
    case "failed":
      return `The person said yes to ${subject}, but it couldn't be set just now, so nothing changed.`;
    case "closed":
      return `The request for ${subject} was withdrawn, so nothing changed.`;
  }
}

export class VaultRequestDesk {
  readonly #host: VaultRequestHost;
  readonly #log: Log;
  readonly #open = new Map<string, OpenRequest>();
  readonly #settled = new Map<string, VaultRequestFrame>();
  /** The makes waiting on a person's confirmation, by run and site: a second ask for the pair is the same wait. */
  readonly #makes = new Map<string, Promise<Exclude<VaultEnd, "busy">>>();
  /** How kept requests ended while no key could seal the end, in memory: written by `recover` under the next keys (after a restart the row is still open, and taken up again). */
  readonly #owedEnds = new Map<string, { readonly frame: VaultRequestFrame; readonly end: Ended; readonly at: number; readonly inbox: StoredInbox }>();
  /** The requests whose end is being handed on, so a `recover` meanwhile hands none on twice. */
  readonly #handing = new Set<string>();
  /** Connections that answered they can't confirm with a passkey: no request counts on them (a desktop app before its native check). */
  readonly #cannot = new WeakSet<WebSocket>();
  /** Computers' connections that confirmed one: only such a computer is named to the person as where it opened. */
  readonly #confirmed = new WeakSet<WebSocket>();
  /** The messages whose "can't confirm" notice was given. */
  readonly #told = new Set<number>();

  constructor(host: VaultRequestHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** How many requests wait on the person, for presence (rule 24). */
  get openCount(): number {
    return this.#open.size;
  }

  /** The open requests, for the sync of a full device's connection of minor 83 or more (rule 820). */
  syncFrames(): VaultRequestFrame[] {
    return [...this.#open.values()].map((request) => request.frame);
  }

  /**
   * Where a request can't open, when no device connected now can show it (rule 824): a browser the person wrote from, a device whose app is too
   * old (theirs, or with no writer known one connected), only a browser connected, or nothing.
   */
  #nobodyCanShow(from: VaultSender | undefined): VaultAway {
    if (from?.kind === "web") {
      return { openedOn: "none", reason: "web" };
    }
    if (from !== undefined) {
      return { openedOn: "none", reason: "old_app", from: deviceWords(from.kind) };
    }
    const older = this.#connected(VAULT_REQUEST_MINOR);
    if (older.length > 0) {
      const kinds = older.map((socket) => deviceWords(this.#host.kindOf?.(socket)));
      return { openedOn: "none", reason: "old_app", from: (["phone", "computer"] as const).find((kind) => kinds.includes(kind)) ?? "device" };
    }
    return this.#host.browsers() > 0 ? { openedOn: "none", reason: "web" } : { openedOn: "none", reason: "no_device" };
  }

  /** The full devices connected now that can show a request of `minor`: never a web page's (rule 824). */
  #connected(minor: number, ask?: VaultAsk): WebSocket[] {
    const needsMake = ask?.what === "login" && ask.op === "make";
    return this.#host.devices(minor).filter((socket) => this.#host.kindOf?.(socket) !== "browser" && (!needsMake || this.#host.makes?.(socket) !== false));
  }

  /** Those of them that can confirm it too: none that said it can't. */
  #able(minor: number, ask?: VaultAsk): WebSocket[] {
    return this.#connected(minor, ask).filter((socket) => !this.#cannot.has(socket));
  }

  /** Whether a phone that can show a request of `minor` is connected now, and its app not hidden (rule 1018): a hidden phone is sent the request, and the person's phones are told. */
  #phoneHere(minor: number, ask?: VaultAsk): boolean {
    return this.#able(minor, ask).some((socket) => this.#host.kindOf?.(socket) === "phone" && this.#host.hidden?.(socket) !== true);
  }

  /**
   * Where a request of `minor` opens among the devices connected now, in the person's words: a phone first, as it is the one in their pocket;
   * a computer only once it has confirmed one (a desktop app may not be able to); undefined for none.
   */
  #where(minor: number, ask?: VaultAsk): VaultDevice | undefined {
    const kinds = this.#able(minor, ask).map((socket) => {
      const kind = deviceWords(this.#host.kindOf?.(socket));
      return kind === "computer" && !this.#confirmed.has(socket) ? undefined : kind;
    });
    return (["phone", "computer", "device"] as const).find((kind) => kinds.includes(kind));
  }

  /** Notifies their phones now when one of theirs that can show a request of `minor` has had its sync: whether that reached a phone. */
  async #reach(minor: number, request: { readonly id: string; readonly ask: VaultAsk; readonly thread?: string | undefined }): Promise<boolean> {
    if ((this.#host.phones?.minor() ?? 0) < minor || this.#host.reach === undefined) {
      return false;
    }
    return await this.#host.reach(askOf(request.id, request.ask, request.thread)).catch(() => false);
  }

  /** A full device's connection had its sync: a phone's minor is kept, so a request can be sent to it once it isn't connected. */
  synced(socket: WebSocket, minor: number): void {
    if (this.#host.kindOf?.(socket) === "phone") {
      this.#host.phones?.note(minor);
    }
  }

  /**
   * Opens a request for `ask` on the device the person wrote from (rule 824). From a device that can show it, the call waits for how it ends, at
   * most `VAULT_REQUEST_WAIT_MS`, even while that device is away for a moment: it is shown the request in its sync, and their phones are notified.
   * From a browser, or a device whose app is too old, it opens on their other devices that can show it and the call is told where at once,
   * without waiting: they finish it there. With none, nothing opens and the call is told why. `busy` while another is open. Rejects with
   * `signal`'s reason once it aborts, a request it waits on withdrawn first.
   */
  ask(ask: VaultAsk, asker: VaultAsker, signal?: AbortSignal): Promise<VaultEnd | VaultAway> {
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason);
    }
    const kept = this.#keeping();
    if (this.#open.size >= this.#most(kept)) {
      this.#log("vault_request.refused", { code: "busy" });
      return Promise.resolve("busy");
    }
    if (!vaultAskSchema.safeParse(ask).success) {
      // the command checks its flags first; one that slips past would be a request no device could read, waiting on nothing
      this.#log("vault_request.refused", { code: "invalid" });
      return Promise.resolve("failed");
    }
    const minor = vaultAskMinor(ask);
    if (kept !== undefined) {
      return this.#askKept(ask, asker, kept);
    }
    const from = sender(asker.from);
    // their phones are told it waits, whoever is connected, except for what was written on a computer: it confirms that itself behind its own
    // check, and only its `unable` hands the request to the phone (`#unable`), which is then told
    if (from !== undefined && from.kind !== "web" && from.minor >= minor) {
      // the device they wrote from can show it: a connection starting over there is shown it in its sync
      const computer = from.kind === "computer";
      if (asker.returnsOnOpen === true) {
        // Not tied to the turn's signal: the turn ends as soon as it has told them, and the form stays open on their device until they finish it or its time runs out.
        if (asker.decidesFirst === true) {
          return Promise.resolve(this.#decidedFirst(ask, asker, deviceWords(from.kind), minor));
        }
        const ended = this.#opened(ask, asker, { pushes: !computer, holds: true, releasable: computer, quiet: true });
        // Sent, never opened: no device has shown the form yet, and nothing here says one has.
        const opened: VaultAway = { openedOn: deviceWords(from.kind), reason: "opened", sent: true };
        ended.catch(() => undefined);
        return Promise.resolve(opened);
      }
      return this.#opened(ask, asker, { signal, pushes: !computer, holds: true, releasable: computer });
    }
    if (from !== undefined) {
      return this.#elsewhere(ask, asker, from);
    }
    if (this.#connected(minor, ask).length === 0) {
      if (asker.keepsOpen === true) {
        // Not held for a device that can confirm: one that connects and can't ends it `unconfirmable`, which the task tells.
        return this.#opened(ask, asker, { signal, pushes: true, holds: false });
      }
      const away = this.#nobodyCanShow(undefined);
      this.#log("vault_request.refused", { code: away.reason });
      return Promise.resolve(away);
    }
    return this.#opened(ask, asker, { signal, pushes: true, holds: false });
  }

  /**
   * The confirmation of a login your Sylo makes (client protocol, `vault_make`): a durable card for (the run, the site) that a full device answers after its own check, resolved
   * with how it ended. One already open for the pair is the same wait, and one that ended `done` and is not yet used is used here, once, with no second card: the make is the
   * one place a grant is spent. The caller waits on the end itself, so nothing more is told to the task.
   */
  async make(site: string, runId: string, username: string | undefined): Promise<Exclude<VaultEnd, "busy">> {
    const key = `${runId}\n${site}`;
    const kept = this.#keeping();
    if (kept?.store.takeGrant(runId, site) === true) {
      return "done";
    }
    const waiting = this.#makes.get(key);
    if (waiting !== undefined) {
      return waiting;
    }
    if (this.#open.size >= this.#most(kept)) {
      this.#log("vault_request.refused", { code: "busy" });
      return "failed";
    }
    const ask: VaultAsk = { what: "login", op: "make", site, ...(username === undefined ? {} : { username }) };
    if (!vaultAskSchema.safeParse(ask).success) {
      this.#log("vault_request.refused", { code: "invalid" });
      return "failed";
    }
    const ended = this.#opened(ask, { runId }, { pushes: true, holds: false, quiet: true, inbox: "none" }).then(
      (end): Exclude<VaultEnd, "busy"> => {
        if (typeof end !== "string" || end === "busy") {
          return "failed";
        }
        if (end === "done") {
          // spent now: the wait that heard it is the make, so no later ask finds the grant
          this.#keeping()?.store.takeGrant(runId, site);
        }
        return end;
      },
      () => "failed" as const,
    );
    this.#makes.set(key, ended);
    ended.finally(() => this.#makes.delete(key)).catch(() => undefined);
    return ended;
  }

  /** The durable store while the object holds its keys. */
  #keeping(): VaultKept | undefined {
    const { kept } = this.#host;
    return kept?.store.unlocked ? kept : undefined;
  }

  /**
   * Lab's request: a durable card, never waited on in the call. A task parks on it (`#parked`); a turn is told it opened, on the device the person wrote from, or on the one
   * connected, or sent to their phone when none is (a device that connects finds it in its sync), and its end comes back to the turns' inbox.
   */
  #askKept(ask: VaultAsk, asker: VaultAsker, kept: VaultKept): Promise<VaultEnd | VaultAway> {
    if (asker.runId !== undefined) {
      return this.#parked(ask, asker, kept);
    }
    const minor = vaultAskMinor(ask);
    const from = sender(asker.from);
    if (from !== undefined && from.kind !== "web" && from.minor >= minor) {
      if (asker.decidesFirst === true) {
        return Promise.resolve(this.#decidedFirst(ask, asker, deviceWords(from.kind), minor));
      }
      const computer = from.kind === "computer";
      this.#opened(ask, asker, { pushes: !computer, holds: true, releasable: computer, quiet: true }).catch(() => undefined);
      return Promise.resolve({ openedOn: deviceWords(from.kind), reason: "opened", sent: true });
    }
    if (from !== undefined) {
      return this.#elsewhere(ask, asker, from);
    }
    this.#opened(ask, asker, { pushes: true, holds: false, quiet: true }).catch(() => undefined);
    const here = this.#where(minor, ask);
    return Promise.resolve(here === undefined ? { openedOn: "phone", reason: "opened", sent: true } : { openedOn: here, reason: "opened" });
  }

  #most(kept: VaultKept | undefined): number {
    return kept === undefined ? MAX_OPEN_VAULT_REQUESTS : MAX_OPEN_VAULT_REQUESTS_KEPT;
  }

  /**
   * A task's request in lab: it opens as a durable card, the task parks on it as on an approval card and is told how it ended in its mail, with no new message from the
   * person. The call is told it opened and waits for nothing. A task that can't park (it is not working now) has the end read by the turns instead.
   */
  async #parked(ask: VaultAsk, asker: VaultAsker, kept: VaultKept): Promise<VaultEnd | VaultAway> {
    const { runId } = asker;
    if (runId === undefined) {
      return "failed";
    }
    const id = newRequestId();
    this.#opened(ask, asker, { id, pushes: true, holds: false, quiet: true }).catch(() => undefined);
    const request = this.#open.get(id);
    // Not kept (sealing failed): the five minutes in memory end it, which no parked task would hear.
    const waits = request?.kept === true && (await kept.park(runId, id).catch(() => false));
    if (!waits && request !== undefined) {
      request.inbox = "turn";
      kept.store.toTurns(id);
    }
    return { openedOn: this.#where(vaultAskMinor(ask), ask) ?? "phone", reason: "opened", ...(waits ? { parked: true as const } : {}) };
  }

  /**
   * The typed password's Add a login (`VaultAsker.decidesFirst`), decided before the turn that answers the message runs and from what is already known, never from a wait: the
   * request always opens, as a card with a push that stays open for a device that can confirm it; one that has confirmed before is `opened` on it, any other is `sent`.
   */
  #decidedFirst(ask: VaultAsk, asker: VaultAsker, from: VaultDevice, minor: number): VaultAway {
    const connected = this.#connected(minor, ask);
    const computer = from === "computer";
    this.#opened(ask, asker, { pushes: !computer, holds: true, releasable: computer, quiet: true }).catch(() => undefined);
    const able = connected.find((socket) => this.#confirmed.has(socket) && !this.#cannot.has(socket));
    if (able !== undefined) {
      return { openedOn: deviceWords(this.#host.kindOf?.(able)), reason: "opened" };
    }
    return { openedOn: from, reason: "opened", sent: true };
  }

  /**
   * Written on a browser, or on an app too old for it: it opens on their devices connected now that can show it, or, with none, on their phone,
   * which is sent it, and the call is told where at once, without waiting on a device they aren't holding. The request ends as any does, by an
   * answer there or its time. With no phone to send it to, nothing opens and the call is told why.
   */
  async #elsewhere(ask: VaultAsk, asker: VaultAsker, from: VaultSender): Promise<VaultEnd | VaultAway> {
    const minor = vaultAskMinor(ask);
    // Busy is told before anything is sent: a push for a request that then cannot open would only bring them to a form that is not there.
    if (this.#open.size >= this.#most(this.#keeping())) {
      this.#log("vault_request.refused", { code: "busy" });
      return "busy";
    }
    const here = this.#where(minor, ask);
    // the request's id is given before it opens, so the push that reaches their phone is the push of the request that opens, once
    const id = newRequestId();
    const sent = here === undefined && (await this.#reach(minor, { id, ask, thread: asker.thread }));
    const openedOn = sent ? "phone" : here;
    if (openedOn === undefined) {
      const away = this.#nobodyCanShow(from);
      this.#log("vault_request.refused", { code: away.reason });
      return away;
    }
    if (this.#open.size >= this.#most(this.#keeping())) {
      return "busy";
    }
    this.#opened(ask, asker, { id, pushes: true, holds: true, quiet: true }).catch(() => undefined);
    this.#log("vault_request.elsewhere", { code: from.kind === "web" ? "web" : "old_app" });
    return {
      openedOn,
      ...(from.kind === "web" ? { reason: "web" as const } : { reason: "old_app" as const, from: deviceWords(from.kind) }),
      ...(sent ? { sent: true as const } : {}),
    };
  }

  /**
   * Opens the request and waits for its end; `notify`, when given, says while it is open whether their phones should be told it waits. One that
   * `holds` waits for a device that can confirm it rather than ending once none connected can; one `releasable` can end the call waiting on it
   * early with where it went instead.
   */
  #opened(
    ask: VaultAsk,
    asker: VaultAsker,
    how: {
      readonly id?: string;
      readonly signal?: AbortSignal | undefined;
      readonly pushes: boolean;
      readonly holds: boolean;
      readonly releasable?: boolean;
      readonly quiet?: boolean;
      /** Who is told how it ended, where the caller waits on the end itself and nothing more is told. */
      readonly inbox?: StoredInbox;
    },
  ): Promise<VaultEnd | VaultAway> {
    const { signal, pushes, holds } = how;
    const now = this.#host.now();
    const keeps = this.#keeping();
    const base: VaultRequestFrame = {
      type: "vault_request",
      requestId: how.id ?? newRequestId(),
      state: "open",
      ask,
      expires: now + (keeps === undefined ? VAULT_REQUEST_WAIT_MS : VAULT_REQUEST_KEPT_MS),
      ...(asker.runId === undefined ? {} : { runId: asker.runId }),
      ...(asker.thread === undefined ? {} : { thread: asker.thread }),
    };
    // A reply code wrote for the person's message tells its end itself: nothing more is told to the turns.
    const inbox = how.inbox ?? inboxOf(asker);
    const kept = keeps !== undefined && this.#keep(keeps, base, now, inbox);
    // Not kept (the keys went, or sealing failed): it waits in memory for the five minutes, as the default mode's does.
    const frame: VaultRequestFrame = kept ? base : { ...base, expires: now + VAULT_REQUEST_WAIT_MS };
    return new Promise<VaultEnd | VaultAway>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => settle("closed");
      const settle = (end: Ended, device?: string, byClaim = false): void => {
        if (entry.claimed && !byClaim) {
          return;
        }
        if (!this.#end(frame, end, device)) {
          return;
        }
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        signal?.removeEventListener("abort", onAbort);
        if (end === "closed" && signal?.aborted === true && !byClaim) {
          reject(signal.reason);
        } else {
          resolve(end);
        }
      };
      const release =
        how.releasable === true
          ? (away: VaultAway): void => {
              signal?.removeEventListener("abort", onAbort);
              resolve(away);
            }
          : undefined;
      const entry: OpenRequest = {
        frame,
        settle,
        claimed: false,
        unable: new Set(),
        holds,
        pushes,
        release,
        quiet: how.quiet === true,
        message: asker.message,
        kept,
        inbox: kept ? inbox : "none",
      };
      this.#open.set(frame.requestId, entry);
      if (kept) {
        // A day is the object's alarm to keep, never a timer that a restart loses (`expireDue`).
        keeps?.wakeAt(frame.expires);
      } else {
        timer = setTimeout(() => settle("expired"), VAULT_REQUEST_WAIT_MS);
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#log("vault_request.opened", { what: ask.what });
      this.#tell(frame);
      this.#notify(entry);
    });
  }

  /** Keeps an open request in the durable store: false, and nothing kept, when it can't be sealed. */
  #keep(kept: VaultKept, frame: VaultRequestFrame, now: number, inbox: StoredInbox): boolean {
    try {
      kept.store.add(frame, now, inbox === "none" ? "turn" : inbox);
      return true;
    } catch (error) {
      this.#log("vault_request.not_kept", { code: error instanceof Error ? error.name : "failed" });
      return false;
    }
  }

  /** Tells their phones a request waits, while it is open: once, as any ask (a request that is told again, or reached them before it opened, pushes nothing more). */
  #notify(request: OpenRequest): void {
    const { pushes, frame } = request;
    if (pushes) {
      this.#host.notify?.({ ...askOf(frame.requestId, frame.ask, frame.thread), open: () => this.#open.has(frame.requestId) });
    }
  }

  /** Ends an open request once: logged by its kind alone, recorded in the activity log, remembered and told. False when it had ended. */
  #end(frame: VaultRequestFrame, end: Ended, device: string | undefined): boolean {
    const request = this.#open.get(frame.requestId);
    if (request === undefined || !this.#open.delete(frame.requestId)) {
      return false;
    }
    // The log names what was asked for by its kind alone: never a site, a username, a card's name or a level.
    this.#log("vault_request.settled", { what: frame.ask.what, state: end });
    this.#host.audited(requestEvent(frame.ask, end, this.#host.now(), device));
    const ended: VaultRequestFrame = { ...frame, state: end === "failed" || end === "unconfirmable" ? "closed" : end };
    this.#settled.set(frame.requestId, ended);
    const oldest = this.#settled.keys().next().value;
    if (this.#settled.size > SETTLED_KEPT && oldest !== undefined) {
      this.#settled.delete(oldest);
    }
    this.#tell(ended);
    if (request.kept) {
      this.#ended(frame, end, request.inbox);
    }
    return true;
  }

  /** A kept request ended: the end is kept with it, then told to the task that parked on it, or to the turns, which start the follow-up. A withdrawn one tells nobody. */
  #ended(frame: VaultRequestFrame, end: Ended, inbox: StoredInbox, at: number = this.#host.now()): boolean {
    const { kept } = this.#host;
    if (kept === undefined) {
      return true;
    }
    // Ready outlives the keys while work finishes: with no key to seal the end under, it is owed to the next keys (`recover`).
    if (!kept.store.unlocked) {
      this.#owedEnds.set(frame.requestId, { frame, end, at, inbox });
      return false;
    }
    try {
      kept.store.settle(frame.requestId, end, at, inbox === "none");
    } catch (error) {
      // Owed still, so the next recover writes it and never takes the row up again as open.
      this.#owedEnds.set(frame.requestId, { frame, end, at, inbox });
      kept.failed(error);
      return false;
    }
    if (end !== "closed" && inbox !== "none") {
      this.#handOn(frame.requestId, frame.ask, end, frame.runId, inbox).catch((error: unknown) => kept.failed(error));
    }
    return true;
  }

  /** Hands a kept request's end on: to the task, while it hasn't ended, else to the turns. */
  async #handOn(requestId: string, ask: VaultAsk, end: StoredEnd, runId: string | undefined, inbox: StoredInbox): Promise<void> {
    const { kept } = this.#host;
    if (kept === undefined || this.#handing.has(requestId)) {
      return;
    }
    this.#handing.add(requestId);
    try {
      if (inbox === "run" && runId !== undefined) {
        const [row] = kept.store.untold("run").filter((each) => each.frame.requestId === requestId);
        if (row !== undefined && (await kept.toRun(runId, endText(ask, end)))) {
          kept.store.told([row.id]);
          return;
        }
        kept.store.toTurns(requestId);
      }
      kept.toTurns();
    } finally {
      this.#handing.delete(requestId);
    }
  }

  /**
   * Takes up the requests a restart left, once keys came or a session came while the object was ready: the ends that came while no key was held are kept, each open
   * one is open again (a device that connects is shown it, their phones are told), each end not yet told is told, and the ones past their day end `expired`. Nothing
   * when the mode keeps none. Running it again changes nothing.
   */
  recover(): void {
    const { kept } = this.#host;
    if (kept === undefined || !kept.store.unlocked) {
      return;
    }
    // Ready outlives the keys while work finishes: the ends that came then are written first, so none of them is taken up below as still open.
    for (const [requestId, owed] of [...this.#owedEnds]) {
      if (!this.#ended(owed.frame, owed.end, owed.inbox, owed.at)) {
        continue;
      }
      this.#owedEnds.delete(requestId);
      const { ask, runId } = owed.frame;
      // A make's own wait used the confirmation as it ended, with no key to spend it under: spent now that its end is written, so it makes one login.
      if (owed.inbox === "none" && owed.end === "done" && ask.what === "login" && ask.op === "make" && ask.site !== undefined && runId !== undefined) {
        kept.store.takeGrant(runId, ask.site);
      }
    }
    const now = this.#host.now();
    for (const stored of kept.store.open()) {
      if (!this.#open.has(stored.frame.requestId) && !this.#owedEnds.has(stored.frame.requestId)) {
        this.#restore(stored, stored.frame.expires > now);
      }
    }
    for (const stored of kept.store.untold("run")) {
      this.#handOn(stored.frame.requestId, stored.frame.ask, stored.end ?? "closed", stored.frame.runId, "run").catch((error: unknown) => kept.failed(error));
    }
    if (kept.store.untold("turn").length > 0) {
      kept.toTurns();
    }
    this.expireDue();
  }

  // A request past its day is held open only to be ended `expired` by `expireDue`: it is shown to no device and pushed to no phone.
  #restore(stored: StoredRequest, live: boolean): void {
    const { frame } = stored;
    const entry: OpenRequest = {
      frame,
      settle: (end, device, byClaim = false) => {
        if (!entry.claimed || byClaim) {
          this.#end(frame, end, device);
        }
      },
      claimed: false,
      unable: new Set(),
      holds: frame.runId === undefined,
      pushes: true,
      release: undefined,
      quiet: true,
      message: undefined,
      kept: true,
      inbox: stored.inbox,
    };
    this.#open.set(frame.requestId, entry);
    if (live) {
      this.#tell(frame);
      this.#notify(entry);
    }
  }

  /** Each kept request whose day has passed ends `expired`, and the work that asked is told; the alarm is asked again for the next one's time. */
  expireDue(): void {
    const { kept } = this.#host;
    if (kept === undefined) {
      return;
    }
    const now = this.#host.now();
    for (const request of [...this.#open.values()]) {
      if (request.kept && request.frame.expires <= now) {
        request.settle("expired");
      }
    }
    const next = [...this.#open.values()]
      .filter((request) => request.kept)
      .reduce<number | undefined>((soonest, request) => Math.min(soonest ?? request.frame.expires, request.frame.expires), undefined);
    if (next !== undefined) {
      kept.wakeAt(next);
    }
  }

  /** The turns' inbox: how the requests ended that no task was waiting on, or whose task ended first. Ids are the stored rows'. */
  readonly outcomes: OutcomeInbox = {
    pending: async () => {
      const { kept } = this.#host;
      if (kept === undefined || !kept.store.unlocked) {
        return [];
      }
      return kept.store.untold("turn").flatMap((stored) =>
        stored.end === undefined
          ? []
          : [
              {
                id: stored.id,
                text: endText(stored.frame.ask, stored.end),
                at: stored.settledAt ?? 0,
                ...(stored.frame.thread === undefined ? {} : { thread: stored.frame.thread }),
              },
            ],
      );
    },
    consume: async (ids) => {
      this.#host.kept?.store.told(ids);
    },
    restore: async (ids) => this.#host.kept?.store.untell(ids) ?? [],
  };

  /**
   * A full device's answer (rule 822): the first one taken decides. `done` for a level sets it first, and a level that can't be set ends the
   * request `failed`. One for a request that isn't open is dropped and the device is shown it as it ended; one naming no request this object
   * holds, open or remembered, is `unknown_request`, which the caller refuses.
   */
  async answer(socket: WebSocket, frame: VaultAnswerFrame, device: string | undefined): Promise<"taken" | "dropped" | "unknown_request"> {
    const request = this.#open.get(frame.requestId);
    if (request === undefined) {
      const settled = this.#settled.get(frame.requestId);
      if (settled === undefined) {
        return "unknown_request";
      }
      this.#host.sendTo(socket, settled);
      return "dropped";
    }
    if (request.claimed) {
      // a yes is being carried out: the first answer decides, and this device is told how it ended with everyone else
      return "dropped";
    }
    if (this.#host.now() >= request.frame.expires) {
      request.settle("expired");
      return "dropped";
    }
    if (frame.outcome === "declined") {
      request.settle("declined", device);
      return "taken";
    }
    if (frame.outcome === "unable") {
      this.#unable(request, socket, device);
      return "taken";
    }
    if (frame.outcome === "done") {
      this.#confirmed.add(socket);
    }
    const { ask } = request.frame;
    if (ask.what === "autonomy") {
      // claimed before the level is set, so what the activity log and the model are told is what was done
      request.claimed = true;
      const set = await this.#host.setLevel(ask.level).catch(() => false);
      request.settle(set ? "done" : "failed", device, true);
      return "taken";
    }
    request.settle("done", device);
    return "taken";
  }

  /**
   * A device can't confirm it with a passkey: the request waits for another that can, and ends once none connected now can. One opened for
   * where they wrote that only computers or web pages couldn't confirm (a desktop app before its own check) waits for their phone, which is
   * told; written on such a computer, the person there is told it went to their phone.
   */
  #unable(request: OpenRequest, socket: WebSocket, device: string | undefined): void {
    request.unable.add(socket);
    this.#cannot.add(socket);
    const minor = vaultAskMinor(request.frame.ask);
    const desk = (each: WebSocket): boolean => {
      const kind = this.#host.kindOf?.(each);
      return kind === "computer" || kind === "browser";
    };
    if (request.release !== undefined && desk(socket)) {
      this.#toPhone(request, device).catch(() => undefined);
      return;
    }
    if (!this.#connected(minor, request.frame.ask).every((each) => request.unable.has(each))) {
      return;
    }
    if (request.kept) {
      // Lab: the card stays open (and pushed) for another device that can confirm it, and ends only by its day; the device that cannot is simply not the one.
      return;
    }
    if (request.holds && [...request.unable].every(desk)) {
      this.#notify(request);
    } else {
      this.#unconfirmable(request, device);
    }
  }

  /** Ends a request `unconfirmable`; one nobody waits on tells the person, since nothing else would. */
  #unconfirmable(request: OpenRequest, device: string | undefined): void {
    const open = this.#open.has(request.frame.requestId);
    request.settle("unconfirmable", device);
    // Only a request made for a person's message is told, once for it (`#toldMessage`): code writes that message's one reply. A request with no message says nothing of its own.
    if (open && request.quiet && request.message !== undefined && !this.#toldMessage(request.message)) {
      this.#host.unconfirmed?.(request.frame, request.message);
    }
  }

  /** True when a message's notice was already given, and notes it: no message is told twice, whatever the number of requests it opened. Numbers alone. */
  #toldMessage(message: number | undefined): boolean {
    if (message === undefined) {
      return false;
    }
    if (this.#told.has(message)) {
      return true;
    }
    this.#told.add(message);
    const oldest = this.#told.values().next().value;
    if (this.#told.size > SETTLED_KEPT && oldest !== undefined) {
      this.#told.delete(oldest);
    }
    return false;
  }

  /** Written on a computer that can't confirm it: open on their phone, or sent to it, the call is told so; with neither, it ends `unconfirmable`. */
  async #toPhone(request: OpenRequest, device: string | undefined): Promise<void> {
    const minor = vaultAskMinor(request.frame.ask);
    const here = this.#phoneHere(minor, request.frame.ask);
    const reached = await this.#reach(minor, { id: request.frame.requestId, ask: request.frame.ask, thread: request.frame.thread });
    const sent = !here && reached;
    if (!this.#open.has(request.frame.requestId)) {
      return;
    }
    if (here || sent) {
      request.release?.({ openedOn: "phone", reason: "no_check", from: "computer", ...(sent ? { sent: true as const } : {}) });
    } else if (!request.kept) {
      this.#unconfirmable(request, device);
    }
  }

  /** Withdraws every request a run opened: the run was stopped (rule 820). */
  closeRun(runId: string): void {
    for (const request of [...this.#open.values()]) {
      if (request.frame.runId === runId) {
        request.settle("closed");
      }
    }
  }

  /** Withdraws every request of a thread being erased (rule 820). */
  closeThread(thread: string): void {
    for (const request of [...this.#open.values()]) {
      if (request.frame.thread === thread) {
        request.settle("closed");
      }
    }
  }

  #tell(frame: VaultRequestFrame): void {
    this.#host.broadcast(frame);
    this.#host.changed();
  }
}

/** Where the line of every message written before it was kept on the message lived: the latest 128 of the account, moved onto their messages once. */
const LEGACY_SENT_FROM_KEY = "vault.sentFrom";
const SENDER_KINDS: readonly string[] = Object.freeze(["web", "phone", "computer", "browser", "device"]);
const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** What a message keeps of where it was written: the sender's kind, its minor, the Mac's host id (or none) and the browser and system words (or none). */
type SentEntry = readonly [kind: string, minor: number, machine: string, agent: string];

/**
 * Where each of the person's messages was written (rule 824): a browser, or a full device's kind and minor, and for the desktop app the host id of
 * the Mac it runs on when the object could tell, and the browser and system the edge read of its connection (names from a fixed list). Kept with
 * the message itself (`transcript-sent.ts`), so it lives as long as the message does and a line never drops while the message is in any thread's view,
 * and holding nothing the person wrote or named (an id and fixed names, rule 79), so a turn that starts after a restart or a wait still knows which
 * device the person is on. The earlier ring in the object's key-value storage is moved onto the messages it holds once, by `migrate`, and deleted.
 */
export class SentFrom {
  readonly #kv: KeptValues & { delete(key: string): unknown };
  readonly #store: () => SentStore;

  constructor(kv: KeptValues & { delete(key: string): unknown }, store: () => SentStore) {
    this.#kv = kv;
    this.#store = store;
  }

  /** The message `seq` was written from `from`, on the Mac `machine` (its host id) when that is known. */
  note(seq: number, from: VaultSender, machine?: string): void {
    const minor = from.kind === "web" ? 0 : from.minor;
    const entry: SentEntry = [from.kind, minor, machine !== undefined && HOST_ID.test(machine) ? machine : "", deviceAgentText(from.agent)];
    this.#store().put(seq, JSON.stringify(entry));
  }

  /** Where the message `seq` was written, if it kept that. */
  of(seq: number | undefined): VaultSender | undefined {
    const found = seq === undefined ? undefined : this.#entry(seq);
    if (found === undefined) {
      return undefined;
    }
    const [kind, minor, , text] = found;
    const agent = deviceAgentRead(text);
    const named = agent === undefined ? {} : { agent };
    return kind === "web" ? { kind: "web", ...named } : { kind: kind as DeviceKind | "device", minor, ...named };
  }

  /** The host id of the Mac the message `seq` was written on, when it was noted with one. */
  machineOf(seq: number | undefined): string | undefined {
    const machine = seq === undefined ? undefined : this.#entry(seq)?.[2];
    return machine === undefined || machine === "" ? undefined : machine;
  }

  /**
   * Moves the earlier ring onto the messages it names, once: a message that already kept a line keeps it, a message gone takes nothing, and the ring is
   * deleted, so a later start finds none. Run at the object's start, where the writes to the rows and the key are one step.
   */
  migrate(): void {
    const value: unknown = this.#kv.get(LEGACY_SENT_FROM_KEY);
    if (value === undefined) {
      return;
    }
    const store = this.#store();
    for (const each of Array.isArray(value) ? value : []) {
      const entry = Array.isArray(each) ? entryOf(each.slice(1)) : undefined;
      if (entry !== undefined && typeof each[0] === "number" && store.get(each[0]) === undefined) {
        store.put(each[0], JSON.stringify(entry));
      }
    }
    this.#kv.delete(LEGACY_SENT_FROM_KEY);
  }

  #entry(seq: number): SentEntry | undefined {
    const kept = this.#store().get(seq);
    return kept === undefined ? undefined : entryOf(safeParse(kept));
  }
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A kept entry, each part only as it was written: the Mac's host id and the browser and system the edge read, an entry from before them holding neither. */
function entryOf(value: unknown): SentEntry | undefined {
  if (!Array.isArray(value) || typeof value[0] !== "string" || !SENDER_KINDS.includes(value[0]) || typeof value[1] !== "number") {
    return undefined;
  }
  const machine = typeof value[2] === "string" && HOST_ID.test(value[2]) ? value[2] : "";
  return [value[0], value[1], machine, deviceAgentText(deviceAgentRead(value[3]))];
}

/**
 * The namespaces a turn may have run and still ask (commands spec, rule 163): their answers hold nothing anyone but the person and their Sylo
 * wrote. Any other command (an app's answer, a calendar invite, a file, a note, a task's output, as well as the web and mail) leaves the turn
 * unable to ask, whether or not it counts as outside content for the person's chats.
 */
const ASKS_AFTER: readonly string[] = Object.freeze(["vault", "ui", "time", "about"]);

/**
 * The details book: its values are not only what the person wrote (a note from mail can be copied into it, and `sylo details add` runs in a turn that
 * already read mail), so a turn that read it may ask only for their details, never for a login, a card or their level.
 */
const DETAILS_NAMESPACE = "details";

/** The mark, in the outside-content store, of a turn that ran a command other than those: it ends with the turn. */
export function vaultMarkOf(turnId: string): string {
  return `vault:${turnId}`;
}

/** The mark of a turn that read the details book: it ends with the turn, and leaves only a request for details. */
export function vaultDetailsMarkOf(turnId: string): string {
  return `vault-details:${turnId}`;
}

/**
 * The gate of a turn, marking it with `mark` before any command outside `ASKS_AFTER` is dispatched, so the mark holds even if that command fails,
 * and with `markDetails` before a command on the details book.
 */
export function vaultMarking(mark: () => void, markDetails: () => void, inner: CommandGate): CommandGate {
  return (call, signal, asking) => {
    if (call.namespace === DETAILS_NAMESPACE) {
      markDetails();
    } else if (!ASKS_AFTER.includes(call.namespace)) {
      mark();
    }
    return inner(call, signal, asking);
  };
}

const NOT_THEIR_TURN = Object.freeze({
  code: "not_allowed",
  message: "Only a turn answering the person's own message asks them to change their vault or how much you do on your own.",
  hint: "Tell them they can do it in Settings on their phone.",
});

const MET_OUTSIDE = Object.freeze({
  code: "not_allowed",
  message: "This turn ran other commands first, so it can't ask the person to change their vault or how much you do on your own.",
  hint: "Tell them they can do it in Settings on their phone, or ask in your next reply to their own message.",
});

const MET_DETAILS = Object.freeze({
  code: "not_allowed",
  message: "This turn read the person's saved details, so it can only ask them for their details, not for a login, a card or how much you do on your own.",
  hint: "Tell them they can do it in Settings on their phone, or ask in your next reply to their own message.",
});

const ALREADY_SENT = Object.freeze({
  code: "already_sent",
  message: "Add a login was already sent to their device for that message; they type the password there.",
  hint: "Say nothing of it: the person was told in code.",
});

/** Why a turn may not ask, before anything is asked: not the person's own, outside content met (their details card excepted), or their details read and the ask is for another thing. */
function refusalOf(
  host: { readonly ownersTurn: () => boolean; readonly metOutside: () => boolean; readonly readDetails?: () => boolean },
  ask: VaultAsk,
): { readonly code: string; readonly message: string; readonly hint: string } | undefined {
  if (!host.ownersTurn()) {
    return NOT_THEIR_TURN;
  }
  // The card for their details carries no word of the model's own, only which of nine fixed fields a form needs, and what the person types there is
  // kept sealed in their own details: no page, mail or file can make it carry anything anywhere, the way a login's or a card's sheet could be made to
  // ask for something else. So a turn that ran other commands first (a fares search, a page) may still ask for the details a form needs, as a browser
  // task, which has met the web by then, may (`vaultDetailsFor`). Anything else it may not.
  if (ask.what === "details") {
    return undefined;
  }
  if (host.metOutside()) {
    return MET_OUTSIDE;
  }
  return host.readDetails?.() === true ? MET_DETAILS : undefined;
}

/** A second Add a login for a message code already sent one for is refused: one request, one reply. */
function refuseSecondAdd(host: { readonly sentFor?: (seq: number) => boolean }, ask: VaultAsk, seq: number | undefined): void {
  if (seq !== undefined && ask.what === "login" && ask.op === "add" && host.sentFor?.(seq) === true) {
    throw new CommandError(ALREADY_SENT);
  }
}

/**
 * `sylo vault` as a turn of the conversation reaches the desk (commands spec, rule 163): refused, before anything is asked, in a turn that is not
 * the person's own and in one that met outside content, where words the person never wrote could have led to it.
 */
export function vaultRequestsFor(host: {
  readonly desk: Pick<VaultRequestDesk, "ask">;
  readonly ownersTurn: () => boolean;
  readonly metOutside: () => boolean;
  /** Whether the turn read the details book: then only a request for their details opens. */
  readonly readDetails?: () => boolean;
  readonly thread: () => string | undefined;
  /** The turn is told as soon as the form is open, never held while the person fills it in (`VaultAsker.returnsOnOpen`). */
  readonly returnsOnOpen?: true;
  /** The person's message the turn answers: what they said for a login's or a card's sheet is the Vault entry's, never a fact (`bound`). */
  readonly answering?: () => number | undefined;
  /** Marks that message as written for a sheet, so the memory sweep never reads it for facts. */
  readonly bound?: (seq: number) => void;
  /** Whether code already sent Add a login for that message (a password cut out of it): a turn answering it opens no second request. */
  readonly sentFor?: (seq: number) => boolean;
  /** Where the person wrote the message the turn answers, when it is known: the request opens there, or says why not (rule 824). */
  readonly from?: () => VaultSender | undefined;
}): VaultRequests {
  return {
    ask: async (ask, signal) => {
      const refusal = refusalOf(host, ask);
      if (refusal !== undefined) {
        throw new CommandError(refusal);
      }
      if (ask.what !== "autonomy") {
        const seq = host.answering?.();
        refuseSecondAdd(host, ask, seq);
        if (seq !== undefined) {
          host.bound?.(seq);
        }
      }
      const thread = host.thread();
      const from = host.from?.();
      return host.desk.ask(
        ask,
        {
          ...(thread === undefined ? {} : { thread }),
          ...(from === undefined ? {} : { from }),
          ...(host.returnsOnOpen === true ? { returnsOnOpen: true as const } : {}),
        },
        signal,
      );
    },
  };
}

const PHONES_SEEN_KEY = "vault.phoneMinor";

/**
 * The newest minor a phone of the person's had its sync at, kept in the object's storage: content-free, no device id. A request for a phone
 * that isn't connected is sent to it only when that minor can show it (rule 824).
 */
export class PhonesSeen {
  readonly #kv: KeptValues;

  constructor(kv: KeptValues) {
    this.#kv = kv;
  }

  minor(): number | undefined {
    const value: unknown = this.#kv.get(PHONES_SEEN_KEY);
    return typeof value === "number" ? value : undefined;
  }

  note(minor: number): void {
    if (this.minor() !== minor) {
      this.#kv.put(PHONES_SEEN_KEY, minor);
    }
  }
}

/**
 * `sylo vault details-ask` as a browser task reaches the desk (commands spec, rule 163): only for the details a form needs, and only in a task the
 * person's own live turn started. The task has met the web by then, which the card can't carry anywhere: it opens a form on the person's device
 * that keeps what they type in their own details, and the task reads them back only with `sylo details list`.
 */
export function vaultDetailsFor(host: {
  readonly desk: Pick<VaultRequestDesk, "ask">;
  readonly runId: string;
  readonly persons: () => boolean;
  readonly thread: () => string | undefined;
  /** Whether a sign-in waits on their device for this task: the page's login is theirs to answer, not a form of details. */
  readonly signinOpen?: () => boolean;
}): VaultRequests {
  return {
    ask: async (ask, signal) => {
      if (!host.persons()) {
        throw new CommandError(NOT_THEIR_TURN);
      }
      // Their device is already showing them the page's sign-in, which fills the login itself: a second card on top of it is `busy`, and the task waits.
      if (host.signinOpen?.() === true) {
        return "busy";
      }
      const thread = host.thread();
      return host.desk.ask(ask, { runId: host.runId, ...(thread === undefined ? {} : { thread }), keepsOpen: true as const }, signal);
    },
  };
}
