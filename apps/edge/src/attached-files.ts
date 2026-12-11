// The Library copy of what a message attaches (client protocol, rule 1010): when a send names attachments, each is kept in the person's Files once, by the
// SHA-256 of its bytes, and the reference the message carries names that file, so a chip can open the Library item. The file belongs to the messages it was sent in: when the last of them goes, so does the file, unless a task or the person
// also keeps it.
// An attachment is the person's content: this logs a count, a size and a code, never a name, an id or a word.

import { webpSize } from "@sylo/loop/feed-image-check";
import { type AttachmentRef, MAX_ATTACH_TEXT } from "@sylo/protocol/client/attachments";
import { fileNameOf } from "@sylo/protocol/client/files";
import type { AttachedFile } from "./files/files-desk.ts";
import type { Log } from "./log.ts";

/** The longest a send waits for its attachments to be kept in the Library: a message is never held up by them (the thread never blocks). */
export const ATTACHED_WAIT_MS = 6_000;

/** The parts an attachment holds. */
export interface Parts {
  readonly ref?: AttachmentRef;
  readonly main: Uint8Array;
  readonly preview?: Uint8Array;
  readonly words?: string;
}

export interface AttachedHost {
  /** The desk of the person's files: none while the Sylo keeps none, and the references go on unchanged. */
  readonly files:
    | {
        beginAttached(atts: readonly string[], thread: string, message: string): Promise<void>;
        keepAttached(item: AttachedFile, from: string): Promise<{ readonly id: string; readonly kept: boolean } | undefined>;
        settleAttached(atts: readonly string[], stored: () => Promise<boolean>): Promise<void>;
      }
    | undefined;
  readonly parts: (id: string) => Promise<Parts | undefined>;
  /** Whether the message `message` (a send's `clientMessageId`) is stored now. Throws when that cannot be read. */
  readonly stored: (message: string) => Promise<boolean>;
  /** Keeps the object running until the work ends, as a Durable Object's `waitUntil` does. */
  readonly later: (work: Promise<unknown>) => void;
  readonly log: Log;
  readonly waitMs?: number;
}

/** What the Library keeps of an attachment whose reference and parts are known. */
export function attachedItem(ref: AttachmentRef, parts: Parts): AttachedFile {
  const size = parts.preview === undefined ? undefined : webpSize(parts.preview);
  return {
    bytes: parts.main,
    name: libraryNameOf(ref),
    media: ref.kind === "image" ? "image/webp" : ref.mime,
    ...(parts.words === undefined ? {} : { words: parts.words, cut: [...parts.words].length >= MAX_ATTACH_TEXT }),
    ...(parts.preview === undefined || size === undefined ? {} : { preview: { bytes: parts.preview, w: size.width, h: size.height } }),
  };
}

/** A picture is kept as the WebP it was made into, so its name says so; a file keeps the name it was sent with. */
export function libraryNameOf(ref: AttachmentRef): string {
  const name = fileNameOf(ref.name) ?? "Attachment";
  if (ref.kind !== "image") {
    return name;
  }
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.webp`;
}

/** Keeps each attachment, one after another, and notes the file each became. */
async function keepEach(
  files: NonNullable<AttachedHost["files"]>,
  host: AttachedHost,
  refs: readonly AttachmentRef[],
  named: Map<string, string>,
): Promise<void> {
  for (const ref of refs) {
    // One that cannot be read now is gone with its message, which the end of this send finds out; nothing is kept for it.
    const parts = await host.parts(ref.id);
    if (parts === undefined) {
      continue;
    }
    const kept = await files.keepAttached(attachedItem(ref, parts), ref.id);
    if (kept !== undefined) {
      named.set(ref.id, kept.id);
    }
  }
}

/** Whether `work` ended within `ms`. */
async function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const ended = await Promise.race([work.then(() => true as const), late]);
  if (timer !== undefined) {
    clearTimeout(timer);
  }
  return ended;
}

/** The references of a message's attachments, and how to end the send that filed them. */
export interface Filed {
  readonly refs: readonly AttachmentRef[];
  /**
   * The send ended, whatever came of it: asked once, after the message was stored or refused. If the message is not stored then, the Library files made only for
   * it go, now or as soon as they are kept; if a repeat of the send stored it meanwhile, they stay.
   */
  readonly settle: () => void;
}

/**
 * The references of a message's attachments with the Library file each was kept as (`file`). The attachments are noted as `message`'s, sent in `thread` (`""` for
 * the main chat), and kept one after another; those not kept within `waitMs` go on in the background and their references stay as they are. An attachment that
 * could not be kept is none, and the message goes on. With no key to keep them under they wait, noted, for the next keys; they are never put in the staging area.
 * A send of the same message again (a retry) files the same attachments again, and finds each already kept or keeps it now: what an earlier try ended does not
 * decide for it.
 */
export async function fileAttachments(host: AttachedHost, refs: readonly AttachmentRef[], thread: string, message: string): Promise<Filed> {
  const files = host.files;
  if (files === undefined) {
    return { refs, settle: () => undefined };
  }
  const atts = refs.map((ref) => ref.id);
  // Begun before anything is awaited, so what ends another message meanwhile finds these atts claimed by a send in flight.
  const begun = files.beginAttached(atts, thread, message);
  const named = new Map<string, string>();
  const keepAll = begun.then(() => keepEach(files, host, refs, named)).catch(() => undefined);
  host.later(keepAll);
  const ended = await endsWithin(keepAll, host.waitMs ?? ATTACHED_WAIT_MS);
  host.log("attach.filed", { count: refs.length, filed: named.size, late: ended ? 0 : 1 });
  return {
    refs: refs.map((ref) => {
      const file = named.get(ref.id);
      return file === undefined ? ref : { ...ref, file };
    }),
    settle: () => host.later(files.settleAttached(atts, () => host.stored(message)).catch(() => undefined)),
  };
}
