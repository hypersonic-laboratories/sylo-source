// The Locked folder as a device asks for it (capability `drive_locked`): one frame a call, sent only where your Sylo said the capability that
// carries it, from a full device. A browser's companion connection reads (`locked_list`, the password's open) on its own socket, makes the writes it may (`locked_make`,
// the moves and the uploads) through a key page's relay when one is attached, and is refused every other, as the object refuses it. Reads (`locked_list`, the password's frames) are
// answered by a `locked_page` or `lock_pw_result` event with the request's id; an op that changes Locked is answered by the one `files_result` of its `opId`, which
// `HeldFiles` correlates (`expect`). Nothing here keeps a name, a key or a byte: the sealed members pass through as the device made them.

import { encodeClientFrame, FrameError } from "./codec.ts";
import type { LockedMakeFrame, LockedPageFrame, LockOpenRequestFrame, LockPutRequestFrame } from "./drive-locked.ts";
import type { LockPwResultFrame } from "./drive-locked-pw.ts";
import type { ChatEvent } from "./session.ts";

/** What the session tells of Locked (`ChatEvent` lists each). */
export type LockedEvent = Extract<ChatEvent, { readonly kind: "locked_page" | "lock_open_request" | "lock_put_request" | "lock_pw_result" }>;

type ClientFrame = Parameters<typeof encodeClientFrame>[0];
type OpFrame = Extract<ClientFrame, { readonly type: "lock_setup" | "lock_delete" | "locked_update" | "locked_make" | "lock_pw_keep" | "lock_pw_remove" }>;
type ReadFrame = Extract<ClientFrame, { readonly type: "locked_list" | "lock_pw_open" | "lock_pw_state" | "lock_pw_set" }>;
type AnswerFrame = Extract<ClientFrame, { readonly type: "lock_open" | "lock_open_declined" }>;

export interface LockedLink {
  readonly open: () => boolean;
  /** Files are kept on this connection (`HeldFiles.takes`). */
  readonly takesFiles: () => boolean;
  readonly companion: () => boolean;
  readonly driveLocked: () => boolean;
  readonly send: (wire: string) => void;
  /** The browser's key page, attached as a relay (`HeldFiles` carries the same seam): its connection carries the writes whose statement only it can have proved. */
  readonly relay?: () => ((wire: string) => void) | undefined;
  readonly tell: (event: ChatEvent) => void;
  /** An op's `files_result` is to be told (`HeldFiles.expect`); false when that op is still pending. */
  readonly expect: (opId: string) => boolean;
  /** The asker gave up on `named`: a `files_result` that comes later is dropped (`HeldFiles.abandon`). */
  readonly abandon: (named: string) => void;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

type Way = "read" | "relayed" | "device";

export class HeldLocked {
  readonly #link: LockedLink;
  /** The reads asked and not answered, by request id: a page or a result nobody asked for is dropped. */
  readonly #reads = new Map<string, "page" | "pw">();

  constructor(link: LockedLink) {
    this.#link = link;
  }

  /** Whether this connection takes the Locked reads: Files kept and `drive_locked` said, on a full device's connection or a browser's. */
  get takes(): boolean {
    return this.#link.open() && this.#link.takesFiles() && this.#link.driveLocked();
  }

  /** Whether it takes the password's open and state reads too (`drive_locked`). */
  get takesPassword(): boolean {
    return this.takes;
  }

  /** A full device's connection, the one that is asked for an opening and keeps the writes that carry no statement. */
  get #full(): boolean {
    return this.takes && !this.#link.companion();
  }

  /** Whether writes that carry a passkey's statement can go: a full device's own connection, or a browser with its key page attached. */
  get takesWrites(): boolean {
    return this.#full || (this.takes && this.#link.relay?.() !== undefined);
  }

  /** Asks for the lock's public record and a page of locked items (the first, or the one after `after`). The answer is a `locked_page` event. */
  list(requestId: string, after?: string): void {
    this.#read({ type: "locked_list", requestId, ...(after === undefined ? {} : { after }) }, "page");
  }

  setUp(opId: string, lock: string, kid: string, lp: string): void {
    this.#op({ type: "lock_setup", opId, lock, kid, lp }, "device");
  }

  deleteAll(opId: string): void {
    this.#op({ type: "lock_delete", opId }, "device");
  }

  /** A rename or a place inside Locked: the item's inner record, sealed again by the device. */
  update(opId: string, id: string, sealed: string): void {
    this.#op({ type: "locked_update", opId, id, sealed }, "device");
  }

  /** A folder inside Locked (`id`, `wrap`, `sealed`, and the `lock-put` statement naming the id). */
  makeFolder(opId: string, made: Omit<LockedMakeFrame, "type" | "opId">): void {
    this.#op({ type: "locked_make", opId, ...made }, "relayed");
  }

  /** The device's answer to `lock_open_request`: the statement its check signed and the item keys it releases for that one work. Nothing answers it but the request's effect. */
  open(request: string, statement: string, releases: readonly { item: string; sealed: string }[]): void {
    this.#answer({ type: "lock_open", request, statement, releases: [...releases] });
  }

  decline(request: string): void {
    this.#answer({ type: "lock_open_declined", request });
  }

  /** A password try: `request` is `h` and a one-time key sealed to the key-release Worker. The answer is a `lock_pw_result` event. */
  passwordOpen(requestId: string, generation: number, request: string): void {
    this.#read({ type: "lock_pw_open", requestId, generation, request }, "pw");
  }

  passwordState(requestId: string): void {
    this.#read({ type: "lock_pw_state", requestId }, "pw");
  }

  passwordSet(requestId: string, generation: number, statement: string, request: string): void {
    this.#read({ type: "lock_pw_set", requestId, generation, statement, request }, "pw", "device");
  }

  passwordKeep(opId: string, record: { generation: number; salt: string; wrap: string }): void {
    this.#op({ type: "lock_pw_keep", opId, ...record }, "device");
  }

  passwordRemove(opId: string, generation: number, statement: string): void {
    this.#op({ type: "lock_pw_remove", opId, generation, statement }, "device");
  }

  /** The lock's public record and a page of items. */
  pageFrame(frame: LockedPageFrame): void {
    if (this.#reads.get(frame.requestId) !== "page") {
      return;
    }
    this.#reads.delete(frame.requestId);
    this.#link.tell({ kind: "locked_page", requestId: frame.requestId, outcome: "answered", page: frame });
  }

  pwResultFrame(frame: LockPwResultFrame): void {
    if (this.#reads.get(frame.requestId) !== "pw") {
      return;
    }
    this.#reads.delete(frame.requestId);
    this.#link.tell({ kind: "lock_pw_result", requestId: frame.requestId, outcome: "answered", result: frame });
  }

  /** Your Sylo asks to look in Locked for a request, or to move items in: the card is the app's. Told whether or not this device asked for anything. */
  openRequestFrame(frame: LockOpenRequestFrame): void {
    if (!this.#full) {
      return;
    }
    this.#link.tell({ kind: "lock_open_request", request: frame.request, ...(frame.said === undefined ? {} : { said: frame.said }) });
  }

  putRequestFrame(frame: LockPutRequestFrame): void {
    if (!this.#full) {
      return;
    }
    this.#link.tell({ kind: "lock_put_request", request: frame.request, items: frame.items });
  }

  /** Abandons a read or an op: a later answer is dropped. */
  abandon(requestId: string): void {
    this.#reads.delete(requestId);
    this.#link.abandon(requestId);
  }

  /** The connection closed: what was asked and not answered is told `offline`. */
  disconnected(): void {
    for (const [requestId, kind] of this.#reads) {
      this.#tellNo(kind, requestId, "offline");
    }
    this.#reads.clear();
  }

  /** `read`: any connection that takes Locked. `relayed`: a full device, or a browser through its key page. `device`: a full device's own connection only. */
  #gate(way: Way): "ok" | "unsupported" | "refused" {
    if (!this.takes) {
      return "unsupported";
    }
    if (way === "read" || this.#full) {
      return "ok";
    }
    return way === "relayed" && this.#link.relay?.() !== undefined ? "ok" : "refused";
  }

  #encode(frame: ClientFrame, named: string): string | undefined {
    if (!ID.test(named)) {
      return undefined;
    }
    try {
      return encodeClientFrame(frame);
    } catch (error) {
      if (error instanceof FrameError) {
        return undefined;
      }
      throw error;
    }
  }

  #op(frame: OpFrame, way: Exclude<Way, "read">): void {
    const gate = this.#gate(way);
    if (gate !== "ok") {
      this.#link.tell({ kind: "files_result", opId: frame.opId, outcome: gate, ...(gate === "refused" ? { code: "device_required" } : {}) });
      return;
    }
    const wire = this.#encode(frame, frame.opId);
    if (wire === undefined) {
      this.#link.tell({ kind: "files_result", opId: frame.opId, outcome: "refused", code: "malformed" });
      return;
    }
    // a second op under an id still pending would take the first one's answer
    if (!this.#link.expect(frame.opId)) {
      this.#link.tell({ kind: "files_result", opId: frame.opId, outcome: "refused", code: "duplicate" });
      return;
    }
    const via = this.#link.companion() ? this.#link.relay?.() : undefined;
    (via ?? this.#link.send)(wire);
  }

  #read(frame: ReadFrame, kind: "page" | "pw", way: Way = "read"): void {
    const gate = this.#gate(way);
    if (gate !== "ok") {
      this.#tellNo(kind, frame.requestId, gate, gate === "refused" ? "device_required" : undefined);
      return;
    }
    const wire = this.#encode(frame, frame.requestId);
    if (wire === undefined) {
      this.#tellNo(kind, frame.requestId, "refused", "malformed");
      return;
    }
    if (this.#reads.has(frame.requestId)) {
      this.#tellNo(kind, frame.requestId, "refused", "duplicate");
      return;
    }
    this.#reads.set(frame.requestId, kind);
    this.#link.send(wire);
  }

  #answer(frame: AnswerFrame): void {
    const wire = this.#full ? this.#encode(frame, frame.request) : undefined;
    if (wire !== undefined) {
      this.#link.send(wire);
    }
  }

  #tellNo(kind: "page" | "pw", requestId: string, outcome: "refused" | "offline" | "unsupported", code?: string): void {
    if (kind === "page") {
      this.#link.tell({ kind: "locked_page", requestId, outcome, ...(code === undefined ? {} : { code }) });
    } else {
      this.#link.tell({ kind: "lock_pw_result", requestId, outcome, ...(code === undefined ? {} : { code }) });
    }
  }
}
