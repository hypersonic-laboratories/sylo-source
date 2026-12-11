// The attachments a client sends and asks for (docs/specs/client-protocol/v1.md, rules 546 to 575): one part at a time up, each answered before the next
// goes, and the bytes or words of kept ones down, a view at a time. The session owns one and hands it frames; the app's uploader and its pictures read
// what it tells. Nothing here keeps a byte: each call passes what it is given on.

import { ATTACH_MINOR, type AttachView } from "./attachments.ts";
import { encodeClientFrame, FrameError } from "./codec.ts";
import type { AttachBodyFrame, AttachPutFrame, AttachResultFrame } from "./frames.ts";
import type { ChatEvent } from "./session.ts";

/** What the session tells of attachments (`ChatEvent` lists each). */
export type AttachEvent = Extract<ChatEvent, { readonly kind: "attach_result" | "attach_body" }>;

/** What the session lends: the connection as it stands, and where frames and events go. */
export interface AttachLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly send: (wire: string) => void;
  readonly tell: (event: AttachEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is asked next. */
  readonly signIfNeeded: () => void;
}

/** The part of an attachment a device sends: the members of `attach_put` but its type. */
export type AttachPart = Omit<AttachPutFrame, "type">;

export class HeldAttachments {
  readonly #link: AttachLink;

  constructor(link: AttachLink) {
    this.#link = link;
  }

  /** Whether your Sylo takes attachments on this connection: it is open, and its `welcome` said the minor that added them. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= ATTACH_MINOR;
  }

  /**
   * Sends one part (rule 549). Answered by an `attach_result` event; `offline` at once when no connection is open, `unsupported` when your Sylo is
   * older than attachments, `refused` with code `refused` when the part isn't one the protocol allows.
   */
  put(part: AttachPart): void {
    const { opId, attach } = part;
    if (!this.#link.open()) {
      this.#link.tell({ kind: "attach_result", opId, attach, outcome: "offline" });
      return;
    }
    if (!this.takes) {
      this.#link.tell({ kind: "attach_result", opId, attach, outcome: "unsupported" });
      return;
    }
    let wire: string;
    try {
      wire = encodeClientFrame({ type: "attach_put", ...part });
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#link.tell({ kind: "attach_result", opId, attach, outcome: "refused", code: "refused" });
      return;
    }
    this.#link.signIfNeeded();
    this.#link.send(wire);
  }

  /**
   * Asks for the pictures or words the messages name, at most eight ids at once (rule 556). Each is answered by an `attach_body` event,
   * `unavailable` at once when nothing could be asked. Not sent again after a reconnect: the caller asks again.
   */
  get(ids: readonly string[], view: AttachView): void {
    const asked = [...new Set(ids)];
    if (asked.length === 0) {
      return;
    }
    if (this.takes) {
      try {
        this.#link.signIfNeeded();
        this.#link.send(encodeClientFrame({ type: "attach_get", ids: asked, view }));
        return;
      } catch (error) {
        if (!(error instanceof FrameError)) {
          throw error;
        }
      }
    }
    for (const id of asked) {
      this.#link.tell({ kind: "attach_body", id, view, unavailable: true });
    }
  }

  /** What became of a part this device sent (rule 550). */
  resultFrame(frame: AttachResultFrame): void {
    const { type: _, kind, ...result } = frame;
    this.#link.tell({ kind: "attach_result", ...result, ...(kind === undefined ? {} : { what: kind }) });
  }

  /** One attachment's bytes or words, or word that it is gone, busy or has none of that view (rule 556). */
  bodyFrame(frame: AttachBodyFrame): void {
    const { type: _, ...body } = frame;
    this.#link.tell({ kind: "attach_body", ...body });
  }
}
