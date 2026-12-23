// The pictures and files a person attaches, on the wire (client protocol, rules 546 to 575). One desk over the sealed attachment store: it takes a
// device's uploads a part at a time, checks and keeps them, answers a device's reads, and names the attachments of a message when it is sent.
//
// An attachment is the person's content: its name, its bytes and its words go only to the person's own connections and into their sealed store,
// and what is logged of one is a count, a size, a code and a duration, never a name, an id or a word.

import { CommandError } from "@sylo/cli/command";
import type { Attachments } from "@sylo/cli/context";
import { EXTRACT_TEXT_MAX, type Extracted, extractText, type FileFormat, isPageName, pageSource } from "@sylo/loop/attachment-extract";
import { checkAttachmentImage, makeAttachmentImage, transformCostOf } from "@sylo/loop/attachment-image";
import { type AttachmentRef, AttachmentRefused, type AttachmentStore, attachmentBytes } from "@sylo/loop/attachment-store";
import { BUNDLE_MIME } from "@sylo/loop/attachment-turn";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  ATTACH_BODY_A_MINUTE,
  ATTACH_LIMITS,
  ATTACH_PART_IDLE_MS,
  ATTACH_UNSENT_MS,
  type AttachCode,
  attachPartSize,
  MAX_ATTACH_BODY_FRAME_BYTES,
  partBytes,
} from "@sylo/protocol/client/attachments";
import type { AttachGetFrame, AttachPutFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { utf8Length } from "@sylo/protocol/json";
import { copyBound } from "./files/file-record.ts";
import { type Log, logEvent } from "./log.ts";
import type { SpendGuard } from "./model/spend.ts";
import { Allowance } from "./notes.ts";
import { filesOfZip } from "./pod-bundles/fetch.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface AttachmentDeskHost {
  readonly store: AttachmentStore;
  readonly now: () => number;
  /** Whether the `core` key is held: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The image engine, or none where the deployment has no Images binding: pictures are then refused `unavailable`. */
  readonly images: ImageEngine | undefined;
  /** The most bytes the person keeps in all (rule 551), the ones being brought in among them: none where the place's own disk is the limit. */
  readonly room: number | undefined;
  /**
   * Whether the person's storage has room for `total` more bytes, `backend` of them in the backend's own count (the Drive, `FilesDesk.growthRoom`): an attachment is kept
   * twice, in the chat and as a copy in the Drive, so it is asked for twice the bytes. None where there is no such quota (a home).
   */
  readonly driveRoom?: (total: number, backend: number) => Promise<"ok" | "full" | "unreachable">;
  /** The account's day of paid work: every transform of a picture asks it first and books its fee. */
  readonly spend: SpendGuard;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  /** Keeps the object running until the work ends, as a Durable Object's `waitUntil` does. */
  readonly later: (work: Promise<unknown>) => void;
  readonly log?: Log;
  /** Whether this Sylo is in a mode with pod bundles: a zip whose root holds `sylo.json` is then kept as an app bundle, unread (rule 553). */
  readonly bundles?: () => boolean;
}

/** The most uploads taking in parts or being checked at once, and the most bytes of them held at once (rule 552): a device brings its attachments in side by side. */
const AT_ONCE = ATTACH_LIMITS.atOnce;
/** What the engine may take for one call. */
const ENGINE_CALL_MS = 15_000;
/** Which part of an attachment a view reads. */
const PART_OF = { thumb: "thumb", full: "main", text: "text" } as const;

/** The code a file the extractor refused is refused with: what it was not allowed to be, what it was too big to be, else that it can't be read. */
/**
 * What the Drive's room question refuses an attachment with: `quota` for a full Drive, `unavailable` (the family's code for a Drive that cannot be reached, storage-refusal.ts
 * `frameCode`) where no count could be taken, and nothing with room. The attachment alone is refused: the message's text is kept either way.
 */
function roomCode(room: "ok" | "full" | "unreachable" | undefined): AttachCode | undefined {
  if (room === "full") {
    return "quota";
  }
  return room === "unreachable" ? "unavailable" : undefined;
}

/** Whether the bytes open with the bundle reader (bounded, no zip64, no encryption) and hold `sylo.json` at the root. */
async function isBundleZip(bytes: Uint8Array): Promise<boolean> {
  try {
    return "sylo.json" in (await filesOfZip(bytes));
  } catch {
    return false;
  }
}

function fileCode(code: Extract<Extracted, { ok: false }>["code"]): AttachCode {
  return code === "not_allowed_type" || code === "too_big" ? code : "unreadable";
}

/** The code a store's refusal of an attachment is told as. */
function storeCode(error: unknown): AttachCode {
  if (error instanceof AttachmentRefused && error.code === "quota") {
    return "quota";
  }
  return error instanceof SealedStoreLocked ? "no_keys" : "refused";
}

/** The types a file is kept as, by what it was found to be (rule 553). */
const FILE_TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip",
  rtf: "application/rtf",
  text: "text/plain",
} as const satisfies Record<FileFormat, string>;

interface Upload {
  readonly attach: string;
  readonly total: number;
  readonly parts: number;
  readonly name: string;
  readonly mime: string;
  readonly chunks: Uint8Array[];
  /** What is kept already under this id, when it is being sent again after its answer was lost (rule 549): told as it was, made again never. */
  readonly kept: AttachmentRef | undefined;
  touched: number;
  /** The last part has come and the attachment is being checked: nothing more is taken. */
  finishing: boolean;
}

/** What is kept of an attachment: its reference and its parts. */
interface Made {
  readonly ref: AttachmentRef;
  readonly main: Uint8Array;
  readonly thumb?: Uint8Array;
  readonly text?: string;
}

type Result = Extract<ServerFrame, { type: "attach_result" }>;
type Body = Extract<ServerFrame, { type: "attach_body" }>;

export class AttachmentDesk {
  readonly #host: AttachmentDeskHost;
  readonly #log: Log;
  readonly #uploads = new Map<string, Upload>();
  readonly #served = new WeakMap<WebSocket, Allowance>();

  constructor(host: AttachmentDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** One part of an attachment (rule 549). Each is answered by an `attach_result` on the sending connection. */
  async put(socket: WebSocket, frame: AttachPutFrame): Promise<void> {
    const refused = await this.#begun(frame);
    if (typeof refused === "object") {
      // The last part again, after its `done` was lost and its upload let go: answered as it was (rule 568).
      this.#said(socket, this.#done(frame, refused));
      return;
    }
    if (refused !== undefined) {
      this.#refuse(socket, frame, refused);
      return;
    }
    const upload = this.#uploads.get(frame.attach) as Upload;
    const bytes = partBytes(frame.data);
    if (bytes === undefined || bytes.length !== attachPartSize(frame.total, frame.part, frame.parts)) {
      this.#drop(frame.attach);
      this.#refuse(socket, frame, "refused");
      return;
    }
    // A part again, as when its answer was lost, is taken again without being kept twice.
    if (frame.part === upload.chunks.length) {
      this.#said(socket, { type: "attach_result", opId: frame.opId, attach: frame.attach, outcome: "part", received: frame.part });
      return;
    }
    if (frame.part !== upload.chunks.length + 1) {
      this.#drop(frame.attach);
      this.#refuse(socket, frame, "refused");
      return;
    }
    upload.chunks.push(bytes);
    upload.touched = this.#host.now();
    if (frame.part < frame.parts) {
      this.#said(socket, { type: "attach_result", opId: frame.opId, attach: frame.attach, outcome: "part", received: frame.part });
      return;
    }
    // The last part: the check and the re-encode take as long as the engine does, so they are not waited for in the frames' queue.
    upload.finishing = true;
    this.#host.later(
      this.#finish(socket, frame, upload).catch((error: unknown) => {
        this.#release(upload);
        this.#host.failed(error);
        this.#refuse(socket, frame, "unavailable");
      }),
    );
  }

  // Checks in rule 550's order: no keys, busy, then (for the first part) the person's room, which an attachment kept already and
  // sent again takes none of (rule 549). A last part of no upload held, of an attachment kept as it names, is that attachment's reference.
  async #begun(frame: AttachPutFrame): Promise<AttachCode | AttachmentRef | undefined> {
    if (!this.#host.ready()) {
      this.#host.rekey();
      return "no_keys";
    }
    this.#expire();
    const held = this.#uploads.get(frame.attach);
    if (frame.part === 1) {
      return this.#beginFirst(frame, held);
    }
    if (held === undefined && frame.part === frame.parts) {
      return (await this.#keptAs(frame)) ?? "refused";
    }
    const same =
      held !== undefined && !held.finishing && held.total === frame.total && held.parts === frame.parts && held.name === frame.name && held.mime === frame.mime;
    if (!same) {
      return "refused";
    }
    return undefined;
  }

  // A first part: an upload that is being checked is one of the two at once, and what a first part again would start over is not finished
  // with yet.
  async #beginFirst(frame: AttachPutFrame, held: Upload | undefined): Promise<AttachCode | undefined> {
    if (held?.finishing === true) {
      return "busy";
    }
    if (held !== undefined) {
      this.#drop(frame.attach);
    }
    if (this.#uploads.size >= AT_ONCE || this.#held() + frame.total > ATTACH_LIMITS.atOnceBytes) {
      return "busy";
    }
    const kept = await this.#keptAs(frame);
    const limited = kept === undefined ? await this.#limited(frame.total) : undefined;
    if (limited !== undefined) {
      return limited;
    }
    this.#uploads.set(frame.attach, {
      attach: frame.attach,
      total: frame.total,
      parts: frame.parts,
      name: frame.name,
      mime: frame.mime,
      chunks: [],
      kept,
      touched: this.#host.now(),
      finishing: false,
    });
    return undefined;
  }

  /** The attachment kept under the frame's id, when it is the one the frame sends: its name and its size the same. */
  async #keptAs(frame: AttachPutFrame): Promise<AttachmentRef | undefined> {
    const [kept] = await this.#host.store.refs([frame.attach]);
    return kept !== undefined && kept.name === frame.name && kept.size === frame.total ? kept : undefined;
  }

  /** The bytes of the uploads coming in or being checked, at their `total`. */
  #held(): number {
    return [...this.#uploads.values()].reduce((sum, each) => sum + each.total, 0);
  }

  async #limited(total: number): Promise<AttachCode | undefined> {
    const room = this.#host.room;
    if (room === undefined) {
      return undefined;
    }
    const staged = this.#held();
    const usage = await this.#host.store.usage();
    if (usage.bytes + staged + total > room) {
      return "quota";
    }
    // Kept twice, in the chat and in the Drive: refused here, where the person sees it, and not left unsaved in the Drive with nothing said.
    return roomCode(await this.#host.driveRoom?.(2 * (staged + total), staged + total));
  }

  /**
   * Whether the Drive has no room for the two copies the attachment is kept as, asked now that what it is made of is known, which the first part's look could not tell
   * (it knew the file's size alone): the chat's copy, as its parts are counted, and the Drive's, as `copyBound` takes it sealed, with its words and its record. The uploads
   * still coming in count at twice their size, as that look counts them.
   */
  async #driveFull(made: Made): Promise<AttachCode | undefined> {
    const room = this.#host.driveRoom;
    if (room === undefined) {
      return undefined;
    }
    const others = this.#held();
    const drive = copyBound({
      main: made.main.length,
      words: made.text === undefined ? 0 : utf8Length(made.text),
      preview: made.thumb?.length ?? 0,
      name: made.ref.name,
    });
    return roomCode(await room(attachmentBytes(made) + drive + 2 * others, drive + others));
  }

  async #finish(socket: WebSocket, frame: AttachPutFrame, upload: Upload): Promise<void> {
    const started = this.#host.now();
    const bytes = new Uint8Array(upload.total);
    let at = 0;
    // Each part is let go as it is copied, so the object never holds a large file twice.
    for (let index = 0; index < upload.chunks.length; index++) {
      const chunk = upload.chunks[index];
      if (chunk !== undefined) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      delete upload.chunks[index];
    }
    upload.chunks.length = 0;
    if (upload.kept !== undefined) {
      this.#release(upload);
      this.#said(socket, this.#done(frame, upload.kept));
      return;
    }
    const made = await this.#made(bytes, upload);
    this.#release(upload);
    if (typeof made === "string") {
      this.#log("attach.refused", { code: made, bytes: upload.total, ms: this.#host.now() - started });
      this.#refuse(socket, frame, made);
      return;
    }
    const driveCode = await this.#driveFull(made);
    if (driveCode !== undefined) {
      this.#log("attach.refused", { code: driveCode, bytes: upload.total, ms: this.#host.now() - started });
      this.#refuse(socket, frame, driveCode);
      return;
    }
    const stored = await this.#keep(made, upload.attach);
    if (typeof stored === "string") {
      this.#log("attach.refused", { code: stored, bytes: upload.total, ms: this.#host.now() - started });
      this.#refuse(socket, frame, stored);
      return;
    }
    if (stored.again) {
      this.#said(socket, this.#done(frame, stored.ref));
      return;
    }
    this.#log("attach.kept", { kind: made.ref.kind, bytes: upload.total, kept: made.main.length, ms: this.#host.now() - started });
    this.#said(socket, this.#done(frame, made.ref));
  }

  // Keeps it; the same id again, as when the answer was lost, is told as what was kept.
  async #keep(made: Made, attach: string): Promise<{ readonly ref: AttachmentRef; readonly again: boolean } | AttachCode> {
    try {
      await this.#host.store.put({
        ref: made.ref,
        main: made.main,
        ...(made.thumb === undefined ? {} : { thumb: made.thumb }),
        ...(made.text === undefined ? {} : { text: made.text }),
        at: this.#host.now(),
      });
      return { ref: made.ref, again: false };
    } catch (error) {
      const [held] = error instanceof AttachmentRefused && error.code === "duplicate" ? await this.#host.store.refs([attach]) : [];
      return held === undefined ? storeCode(error) : { ref: held, again: true };
    }
  }

  #done(frame: AttachPutFrame, ref: AttachmentRef): Result {
    return {
      type: "attach_result",
      opId: frame.opId,
      attach: frame.attach,
      outcome: "done",
      kind: ref.kind,
      mime: ref.mime,
      size: ref.size,
      ...(ref.w === undefined || ref.h === undefined ? {} : { w: ref.w, h: ref.h }),
      ...(ref.pages === undefined ? {} : { pages: ref.pages }),
    };
  }

  /** What the bytes are, as the attachment to keep, or the code they are refused with (rule 553): the type is the bytes', never the name's. */
  async #made(bytes: Uint8Array, upload: Upload): Promise<Made | AttachCode> {
    const { images, spend } = this.#host;
    if (checkAttachmentImage(bytes) !== undefined) {
      if (images === undefined) {
        return "unavailable";
      }
      const picture = await makeAttachmentImage(bytes, images, {
        charge: () => {
          if (!spend.allows()) {
            return false;
          }
          spend.record(transformCostOf(images));
          return true;
        },
        callMs: ENGINE_CALL_MS,
      });
      if (!picture.ok) {
        return picture.code === "budget" ? "day_limit" : picture.code;
      }
      return {
        ref: { id: upload.attach, kind: "image", name: upload.name, mime: "image/webp", size: upload.total, w: picture.w, h: picture.h },
        main: picture.main,
        thumb: picture.thumb,
      };
    }
    return this.#file(bytes, upload);
  }

  async #file(bytes: Uint8Array, upload: Upload): Promise<Made | AttachCode> {
    if ((this.#host.bundles?.() ?? false) && (await isBundleZip(bytes))) {
      return { ref: { id: upload.attach, kind: "file", name: upload.name, mime: BUNDLE_MIME, size: upload.total }, main: bytes };
    }
    const extracted: Extracted = await extractText(bytes, upload.name, upload.mime);
    if (!extracted.ok) {
      return fileCode(extracted.code);
    }
    const text = [...extracted.text].slice(0, EXTRACT_TEXT_MAX).join("");
    return {
      ref: {
        id: upload.attach,
        kind: "file",
        name: upload.name,
        mime: FILE_TYPES[extracted.format],
        size: upload.total,
        ...(extracted.pages === undefined ? {} : { pages: extracted.pages }),
      },
      main: bytes,
      text,
    };
  }

  /** A device asks for what attachments hold (rule 556): each id is answered with its own `attach_body` on this connection alone, in the order asked. */
  async get(socket: WebSocket, frame: AttachGetFrame): Promise<void> {
    for (const id of frame.ids) {
      let answer: Body;
      try {
        answer = await this.#body(socket, id, frame.view);
      } catch (error) {
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
        answer = { type: "attach_body", id, view: frame.view, busy: true };
      }
      this.#said(socket, answer);
    }
  }

  async #body(socket: WebSocket, id: string, view: AttachGetFrame["view"]): Promise<Body> {
    if (!this.#host.ready()) {
      this.#host.rekey();
      return { type: "attach_body", id, view, busy: true };
    }
    let allowance = this.#served.get(socket);
    if (allowance === undefined) {
      allowance = new Allowance(ATTACH_BODY_A_MINUTE);
      this.#served.set(socket, allowance);
    }
    if (!allowance.take(this.#host.now())) {
      return { type: "attach_body", id, view, busy: true };
    }
    const [ref] = await this.#host.store.refs([id]);
    if (ref === undefined) {
      return { type: "attach_body", id, view, gone: true };
    }
    if ((view === "text") !== (ref.kind === "file")) {
      return { type: "attach_body", id, view, unavailable: true };
    }
    const part = await this.#host.store.part(id, PART_OF[view]);
    if (part === undefined) {
      return { type: "attach_body", id, view, unavailable: true };
    }
    const body: Body =
      typeof part === "string"
        ? { type: "attach_body", id, view, text: part }
        : { type: "attach_body", id, view, mime: "image/webp", data: encodeBase64url(part) };
    return utf8Length(JSON.stringify(body)) > MAX_ATTACH_BODY_FRAME_BYTES ? { type: "attach_body", id, view, unavailable: true } : body;
  }

  /** A kept picture as the model reads it, or none when it is gone or the store is locked (model/pictures.ts). */
  async picture(id: string): Promise<{ readonly mimeType: string; readonly bytes: Uint8Array } | undefined> {
    try {
      const [ref] = await this.#host.store.refs([id]);
      const bytes = ref?.kind === "image" ? await this.#host.store.part(id, "main") : undefined;
      return bytes instanceof Uint8Array ? { mimeType: "image/webp", bytes } : undefined;
    } catch (error) {
      this.#unread(error);
      return undefined;
    }
  }

  /** The files as a turn's commands reach them (`sylo chat file`): the person's own turn alone. */
  readerFor(owners: () => boolean): Attachments {
    const refOf = async (id: string): Promise<AttachmentRef | undefined> => {
      if (!owners()) {
        throw new CommandError({ code: "not_allowed", message: "Attachments are read in a turn that answers the person." });
      }
      const [ref] = await this.#host.store.refs([id]).catch((error: unknown) => {
        this.#unread(error);
        return [];
      });
      return ref;
    };
    return {
      read: async (id) => {
        const ref = await refOf(id);
        if (ref === undefined) {
          return undefined;
        }
        const text = ref.kind === "file" ? await this.words(id) : undefined;
        return { entry: { id, name: ref.name, kind: ref.kind, ...(ref.pages === undefined ? {} : { pages: ref.pages }) }, text };
      },
      source: async (id) => {
        const ref = await refOf(id);
        return ref?.kind === "file" && isPageName(ref.name) ? this.#source(id) : undefined;
      },
    };
  }

  /** A kept page as it was written, from the bytes kept beside its words; none when it is gone or the store is locked. */
  async #source(id: string): Promise<string | undefined> {
    try {
      const bytes = await this.#host.store.part(id, "main");
      return bytes instanceof Uint8Array ? pageSource(bytes) : undefined;
    } catch (error) {
      this.#unread(error);
      return undefined;
    }
  }

  /** The parts a kept attachment holds, for the Library to keep it as a file (rule 1010): its bytes as kept, a picture's small preview and a file's words. None when it is gone; it throws when the store cannot be read now (locked), for the caller to try again. */
  async parts(
    id: string,
  ): Promise<{ readonly ref: AttachmentRef; readonly main: Uint8Array; readonly preview?: Uint8Array; readonly words?: string } | undefined> {
    try {
      const [ref] = await this.#host.store.refs([id]);
      const main = ref === undefined ? undefined : await this.#host.store.part(id, "main");
      if (ref === undefined || !(main instanceof Uint8Array)) {
        return undefined;
      }
      const preview = ref.kind === "image" ? await this.#host.store.part(id, "thumb") : undefined;
      const words = ref.kind === "file" ? await this.#host.store.part(id, "text") : undefined;
      return {
        ref,
        main,
        ...(preview instanceof Uint8Array ? { preview } : {}),
        ...(typeof words === "string" && words !== "" ? { words } : {}),
      };
    } catch (error) {
      this.#unread(error);
      throw error;
    }
  }

  /** The words a kept file was read as, or none when it has none, is gone or the store is locked. */
  async words(id: string): Promise<string | undefined> {
    try {
      const text = await this.#host.store.part(id, "text");
      return typeof text === "string" ? text : undefined;
    } catch (error) {
      this.#unread(error);
      return undefined;
    }
  }

  #unread(error: unknown): void {
    if (!(error instanceof SealedStoreLocked)) {
      this.#host.failed(error);
    }
  }

  /**
   * Whether the attachment `id` is still held: it goes in the same step as its message (rule 555). A plain row lookup that needs no key and opens nothing, so
   * a locked store or a record that does not read neither fails it nor reads as gone. Throws only when the storage itself cannot be read.
   */
  async present(id: string): Promise<boolean> {
    return (await this.#host.store.held([id])).length > 0;
  }

  /** What the reference of the attachment `id` says of it, without reading its bytes; none when it is gone or does not read. Throws when the store cannot be read now. */
  async shapeOf(id: string): Promise<{ readonly kind: "image" | "file"; readonly size: number } | undefined> {
    try {
      const [ref] = await this.#host.store.refs([id]);
      return ref === undefined ? undefined : { kind: ref.kind, size: ref.size };
    } catch (error) {
      this.#unread(error);
      throw error;
    }
  }

  /** The ids of every attachment held, by the same lookup. */
  async heldIds(): Promise<readonly string[]> {
    return this.#host.store.held();
  }

  /** Names the attachments `ids` as the message `clientMessageId`'s (rule 548): their references, or none when any is not kept or is another message's. */
  async claim(ids: readonly string[], clientMessageId: string): Promise<readonly AttachmentRef[] | undefined> {
    return this.#host.store.claim(ids, clientMessageId);
  }

  /** Keys came: attachments no message named within a day are let go (rule 552). Queued, never waited for. */
  keysCame(): void {
    this.#host.later(
      this.#host.store
        .prune(this.#host.now(), ATTACH_UNSENT_MS)
        .then((gone) => {
          if (gone.length > 0) {
            this.#log("attach.pruned", { count: gone.length });
          }
        })
        .catch((error: unknown) => {
          if (!(error instanceof SealedStoreLocked)) {
            this.#host.failed(error);
          }
        }),
    );
  }

  #expire(): void {
    const now = this.#host.now();
    for (const [id, upload] of this.#uploads) {
      if (!upload.finishing && now - upload.touched > ATTACH_PART_IDLE_MS) {
        this.#uploads.delete(id);
      }
    }
  }

  #drop(attach: string): void {
    this.#uploads.delete(attach);
  }

  /** Lets go of this upload alone: a later one of the same id, begun while this was being checked, is not its to let go of. */
  #release(upload: Upload): void {
    if (this.#uploads.get(upload.attach) === upload) {
      this.#uploads.delete(upload.attach);
    }
  }

  #refuse(socket: WebSocket, frame: AttachPutFrame, code: AttachCode): void {
    this.#said(socket, { type: "attach_result", opId: frame.opId, attach: frame.attach, outcome: "refused", code });
  }

  #said(socket: WebSocket, frame: Result | Body): void {
    this.#host.sendTo(socket, frame);
  }
}
