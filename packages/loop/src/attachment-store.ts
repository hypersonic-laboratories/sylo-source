// Where the pictures and files a person attaches are kept (client protocol, rules 546 to 575). Every store implements it, the sealed one for an
// account and the plaintext one for local development, so the desk that takes uploads and the frames that read them see one shape. What a store
// keeps in the clear is content-free (an id, times, a size, whether a message named it); the name, the type, the picture's size and every byte
// are sealed, in chunks small enough that none nears the object's value limit.
import { ATTACH_LIMITS, type AttachmentRef, attachmentRefSchema } from "@sylo/protocol/client/attachments";

export type { AttachmentRef };

/** The most bytes of one sealed chunk (rule 554): 512 KiB, far under the 2 MB a Durable Object value may hold. */
export const ATTACH_CHUNK_BYTES = 512 * 1024;

/** The parts an attachment keeps: the picture or file as it is held, a picture's thumbnail, and the words a file was read as. */
export type AttachmentPart = "main" | "thumb" | "text";

/** An attachment to keep, whole. The store counts its size against the person's room and gives it no message yet. */
export interface NewAttachment {
  readonly ref: AttachmentRef;
  /** A picture's kept WebP, or a file's bytes as they were sent. */
  readonly main: Uint8Array;
  readonly thumb?: Uint8Array;
  readonly text?: string;
  readonly at: number;
}

/** An attachment as the clear columns of a store know it. */
export interface AttachmentRow {
  readonly id: string;
  readonly at: number;
  /** The client message id that named it, once one did; empty until then. */
  readonly by: string | undefined;
  /** Bytes held for it, all parts, as they are stored (before sealing). */
  readonly bytes: number;
}

export type AttachmentRefusal = "invalid" | "quota" | "duplicate";

export class AttachmentRefused extends Error {
  readonly code: AttachmentRefusal;

  constructor(code: AttachmentRefusal) {
    super(`the attachment store refused it: ${code}`);
    this.name = "AttachmentRefused";
    this.code = code;
  }
}

export interface AttachmentStore {
  /** Keeps an attachment. Refused `quota` when it does not fit the person's room (rule 551), `duplicate` for an id already kept. */
  put(input: NewAttachment): Promise<void>;
  /** The references of those of `ids` that are kept, in the order asked. */
  refs(ids: readonly string[]): Promise<readonly AttachmentRef[]>;
  /**
   * Which of `ids` (every attachment when omitted) have a row, in the order asked. It reads no record and opens nothing, so it needs no key and cannot be fooled
   * by a record that does not read: whether an attachment is held is whether its message is there (rule 555).
   */
  held(ids?: readonly string[]): Promise<readonly string[]>;
  /**
   * Names `ids` as `clientMessageId`'s attachments (rule 548), all or none: every id must be kept and not named by another message. A repeat of
   * the same message names them again and answers the same. Undefined when any id fails.
   */
  claim(ids: readonly string[], clientMessageId: string): Promise<readonly AttachmentRef[] | undefined>;
  /** One part of an attachment, or none when it has none or is not kept. */
  part(id: string, which: AttachmentPart): Promise<Uint8Array | string | undefined>;
  /** What the person holds: how many attachments, and the bytes of all their parts. */
  usage(): Promise<{ readonly count: number; readonly bytes: number }>;
  /** Lets go of attachments no message named within `ATTACH_UNSENT_MS` of their upload; their ids. */
  prune(now: number, unsentMs: number): Promise<readonly string[]>;
  /** Lets go of these attachments, kept or not; how many were. */
  remove(ids: readonly string[]): Promise<number>;
}

/** The bytes a new attachment adds to what the person holds. */
export function attachmentBytes(input: Pick<NewAttachment, "main" | "thumb" | "text">): number {
  return input.main.length + (input.thumb?.length ?? 0) + (input.text === undefined ? 0 : new TextEncoder().encode(input.text).length);
}

/** Whether `held` bytes and one more of `added` fit the person's `room` (rule 551). Without one, as where the disk that holds them is the limit, they fit. */
export function hasRoom(held: number, added: number, room: number | undefined): boolean {
  return room === undefined || held + added <= room;
}

/** Checks an attachment before it is kept: a reference that reads as one, parts that fit their limits, a picture with a thumbnail and a file with none. */
export function checkedAttachment(input: NewAttachment): NewAttachment {
  const read = attachmentRefSchema.safeParse(input.ref);
  const image = input.ref.kind === "image";
  const fits = input.main.length > 0 && input.main.length <= (image ? ATTACH_LIMITS.keptBytes : ATTACH_LIMITS.perFileBytes);
  const thumbOk = image ? input.thumb !== undefined && input.thumb.length > 0 : input.thumb === undefined;
  const textOk = image ? input.text === undefined : input.text === undefined || input.text.isWellFormed();
  if (!read.success || !fits || !thumbOk || !textOk || !Number.isFinite(input.at)) {
    throw new AttachmentRefused("invalid");
  }
  return input;
}

/** The chunks a part is kept in: `ATTACH_CHUNK_BYTES` each, the last the rest; one empty chunk for an empty part. */
export function chunksOf(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += ATTACH_CHUNK_BYTES) {
    chunks.push(bytes.subarray(at, at + ATTACH_CHUNK_BYTES));
  }
  return chunks.length === 0 ? [new Uint8Array(0)] : chunks;
}

/** The chunks put back together. */
export function joinChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
