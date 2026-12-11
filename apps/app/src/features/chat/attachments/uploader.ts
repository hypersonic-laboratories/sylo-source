/**
 * One attachment's way up (client protocol, rule 549): its bytes cut into parts of 64 KiB, sent one at a time, each only once your Sylo has said
 * the one before was taken. The last part is answered with what your Sylo found the attachment to be. A part that gets no answer in `stallMs`
 * ends the upload as stalled; a stopped one lets the part in flight finish and then ends, so the queue behind it can go on.
 */
import { type AttachKind, cutAttachment } from "@sylo/protocol/client/attachments";

import type { AttachEvent, AttachPart } from "@/core/chat/store";

import type { Failure } from "./limits";

/** What your Sylo said it kept. */
export type Kept = { what: AttachKind; mime: string; size: number; w?: number; h?: number; pages?: number };
export type UploadEnd = { kind: "kept"; kept: Kept } | { kind: "failed"; failure: Failure } | { kind: "stopped" };

export type UploadOptions = {
  attach: string;
  name: string;
  mime: string;
  bytes: Uint8Array;
  newId: () => string;
  put: (part: AttachPart) => void;
  /** Whole percent of the parts taken, never going back. */
  onProgress: (percent: number) => void;
  onEnd: (end: UploadEnd) => void;
  stallMs?: number;
};

export const STALL_MS = 30_000;

export class Upload {
  readonly #o: UploadOptions;
  readonly #parts: string[] | undefined;
  #sent = 0;
  #opId = "";
  #percent = 0;
  #over = false;
  #stopped = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: UploadOptions) {
    this.#o = options;
    this.#parts = cutAttachment(options.bytes);
  }

  /** Whether `bytes` of this size were cut: the empty and the over-large are not. */
  get cut(): boolean {
    return this.#parts !== undefined;
  }

  get parts(): number {
    return this.#parts?.length ?? 0;
  }

  start(): void {
    if (this.#parts === undefined) {
      this.#end({ kind: "failed", failure: this.#o.bytes.length === 0 ? "unreadable_here" : "too_big_here" });
      return;
    }
    this.#sendPart(1);
  }

  /** Stops it: the part in flight is let finish, and nothing more is sent. */
  stop(): void {
    if (this.#over || this.#stopped) return;
    this.#stopped = true;
    if (this.#sent === 0) this.#end({ kind: "stopped" });
  }

  hear(event: AttachEvent): void {
    if (this.#over || event.kind !== "attach_result" || event.attach !== this.#o.attach || event.opId !== this.#opId) return;
    clearTimeout(this.#timer);
    if (event.outcome === "done" && event.what !== undefined && event.mime !== undefined && event.size !== undefined) {
      if (this.#stopped) {
        this.#end({ kind: "stopped" });
        return;
      }
      this.#progress(100);
      this.#end({
        kind: "kept",
        kept: {
          what: event.what,
          mime: event.mime,
          size: event.size,
          ...(event.w === undefined || event.h === undefined ? {} : { w: event.w, h: event.h }),
          ...(event.pages === undefined ? {} : { pages: event.pages }),
        },
      });
    }
    if (event.outcome === "part") {
      if (this.#stopped) {
        this.#end({ kind: "stopped" });
        return;
      }
      const taken = Math.min(event.received ?? this.#sent, this.#sent);
      this.#progress(Math.min(99, Math.floor((taken * 100) / this.parts)));
      if (taken >= this.#sent && this.#sent < this.parts) this.#sendPart(this.#sent + 1);
      else this.#arm();
      return;
    }
    if (this.#stopped) {
      this.#end({ kind: "stopped" });
      return;
    }
    const failure: Failure = event.outcome === "refused" ? (event.code ?? "refused") : event.outcome === "offline" ? "offline" : "unsupported";
    this.#end({ kind: "failed", failure });
  }

  #sendPart(part: number): void {
    const data = this.#parts?.[part - 1];
    if (data === undefined) return;
    this.#sent = part;
    this.#opId = this.#o.newId();
    this.#arm();
    this.#o.put({
      opId: this.#opId,
      attach: this.#o.attach,
      total: this.#o.bytes.length,
      part,
      parts: this.parts,
      name: this.#o.name,
      mime: this.#o.mime,
      data,
    });
  }

  #arm(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#end(this.#stopped ? { kind: "stopped" } : { kind: "failed", failure: "stalled" }), this.#o.stallMs ?? STALL_MS);
  }

  #progress(percent: number): void {
    if (percent <= this.#percent) return;
    this.#percent = percent;
    this.#o.onProgress(percent);
  }

  #end(end: UploadEnd): void {
    if (this.#over) return;
    this.#over = true;
    clearTimeout(this.#timer);
    this.#o.onEnd(end);
  }
}
