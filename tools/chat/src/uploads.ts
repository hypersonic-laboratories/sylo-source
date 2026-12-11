// A message with attachments, sent as the app sends one (client protocol, rules 549, 550 and 565): each file is brought in a part at a
// time, the next part only once your Sylo answered the one before, the files one after another; once every one is kept, the message goes
// with their ids. A connection lost on the way begins the file in flight again (rule 549 allows it), and nothing of a file is logged.
import { cutAttachment } from "@sylo/protocol/client/attachments";
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import type { AttachFile } from "./media.ts";

/** How long to wait before bringing a file in again when your Sylo was busy or held no keys yet, and how many times it is tried. */
const RETRY_MS = 2000;
const MAX_TRIES = 10;

interface Upload {
  readonly file: AttachFile;
  readonly parts: readonly string[];
  part: number;
  opId: string;
  tries: number;
}

export interface AttachedSendInput {
  readonly session: ChatSession;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  readonly text: string;
  readonly files: readonly AttachFile[];
  /** Prints lines for the person. */
  readonly say: (lines: readonly string[]) => void;
  /** The side thread the message goes to; the main thread when absent. */
  readonly thread?: string;
}

export class AttachedSend {
  readonly #input: AttachedSendInput;
  readonly #uploads: Upload[];
  #at = 0;
  /**
   * `waiting` for a synced connection to bring the current file in, `uploading` it, `resting` before a try again, `sending` the message once
   * the step that kept the last file is through, then `sent` (the session holds the message until it is acknowledged) or `failed`.
   */
  #state: "waiting" | "uploading" | "resting" | "sending" | "sent" | "failed" = "waiting";
  #problem: string | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(input: AttachedSendInput) {
    this.#input = input;
    this.#uploads = input.files.map((file) => ({ file, parts: cutAttachment(file.bytes) ?? [], part: 0, opId: "", tries: 0 }));
  }

  /** Why the message can't go, once it can't. */
  get problem(): string | undefined {
    return this.#problem;
  }

  /** Whether every file was kept and the message handed to the session, which sends it until it is acknowledged. */
  get isSent(): boolean {
    return this.#state === "sent";
  }

  /** What it is waiting on, for a timeout's words. */
  get waitingFor(): string {
    const name = this.#uploads[this.#at]?.file.name;
    return this.#state === "sending" || this.#state === "sent" || name === undefined ? "the message" : `${name} to be brought in`;
  }

  /** Reads what a step told: a new connection, and the answers to the current file's parts. */
  heard(step: Step): void {
    for (const event of step.events) {
      if (event.kind === "welcome" && this.#state === "uploading") {
        // A part's answer may have been lost with the connection: the file begins again once this one has synced.
        this.#state = "waiting";
      } else if (event.kind === "attach_result") {
        this.#result(event);
      }
    }
    const { session } = this.#input;
    if (this.#state !== "waiting" || !session.isOpen || session.isSyncing) {
      return;
    }
    if (!session.takesAttachments) {
      this.#fail("this Sylo doesn't take pictures and files yet");
      return;
    }
    this.#begin();
  }

  stop(): void {
    clearTimeout(this.#timer);
  }

  #begin(): void {
    const upload = this.#uploads[this.#at];
    if (upload === undefined) {
      this.#sendMessage();
      return;
    }
    this.#state = "uploading";
    this.#sendPart(upload, 1);
  }

  #sendPart(upload: Upload, part: number): void {
    const { file, parts } = upload;
    const data = parts[part - 1];
    if (data === undefined) {
      this.#fail(`${file.name} can't be cut into parts`);
      return;
    }
    upload.part = part;
    upload.opId = crypto.randomUUID();
    const frame = { opId: upload.opId, attach: file.id, total: file.bytes.length, part, parts: parts.length, name: file.name, mime: file.mime, data };
    // Answers are read inside the connection's own step, so what they ask for goes once that step is through.
    queueMicrotask(() => this.#input.apply(this.#input.session.putAttachment(frame)));
  }

  #result(event: Extract<ChatEvent, { readonly kind: "attach_result" }>): void {
    const upload = this.#uploads[this.#at];
    if (this.#state !== "uploading" || upload === undefined || event.attach !== upload.file.id || event.opId !== upload.opId) {
      return;
    }
    switch (event.outcome) {
      case "part":
        if ((event.received ?? 0) >= upload.part && upload.part < upload.parts.length) {
          this.#sendPart(upload, upload.part + 1);
        } else {
          this.#sendPart(upload, 1);
        }
        return;
      case "done":
        this.#input.say([`· ${upload.file.name} kept as ${keptAs(event)}`]);
        this.#at += 1;
        this.#begin();
        return;
      case "refused":
        if ((event.code === "no_keys" || event.code === "busy") && upload.tries < MAX_TRIES) {
          upload.tries += 1;
          this.#state = "resting";
          this.#timer = setTimeout(() => {
            this.#state = "waiting";
            this.heard({ frames: [], events: [], shouldReconnect: false });
          }, RETRY_MS);
          return;
        }
        this.#fail(`your Sylo didn't take ${upload.file.name} (${event.code ?? "refused"})`);
        return;
      case "offline":
        this.#state = "waiting";
        return;
      default:
        this.#fail("this Sylo doesn't take pictures and files yet");
    }
  }

  #sendMessage(): void {
    this.#state = "sending";
    const ids = this.#uploads.map((upload) => upload.file.id);
    queueMicrotask(() => {
      this.#state = "sent";
      const { thread } = this.#input;
      this.#input.apply(this.#input.session.sendAttached(this.#input.text, ids, thread === undefined ? {} : { thread }));
    });
  }

  #fail(problem: string): void {
    this.#state = "failed";
    this.#problem = problem;
    clearTimeout(this.#timer);
  }
}

/** What your Sylo found an attachment to be: a picture with its size, or a file with its type and pages. */
function keptAs(event: Extract<ChatEvent, { readonly kind: "attach_result" }>): string {
  if (event.what === "image") {
    return event.w === undefined || event.h === undefined ? "a picture" : `a picture, ${event.w}x${event.h}`;
  }
  const pages = event.pages === undefined ? "" : `, ${event.pages} ${event.pages === 1 ? "page" : "pages"}`;
  return `a file (${event.mime ?? "of no known type"}${pages})`;
}
