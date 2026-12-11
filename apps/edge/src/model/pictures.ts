// The pictures a person attached, put into a model request (client protocol, rule 553). A saved turn holds a picture as a placeholder (its
// attachment id behind `PICTURE_PREFIX`), never its bytes, so a checkpoint stays small; the bytes are read from the sealed store when the request is
// built, kept for that request alone, and sent only to the model's zero-retention providers like the rest of it.
import { PICTURE_PREFIX } from "@sylo/loop/attachment-turn";
import type { ImageContent, Message, TextContent, Transcript } from "./contract.ts";

/** A held picture's bytes, or none when it is gone (the person's message was removed, or the store is locked). */
export type PictureSource = (id: string) => Promise<{ readonly mimeType: string; readonly bytes: Uint8Array } | undefined>;

/** What the model is told of a picture that can't be put in the request. */
export const PICTURE_GONE = "[A photo the person attached can no longer be shown.]";

const BLOCK = 0x8000;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += BLOCK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + BLOCK));
  }
  return btoa(binary);
}

/** Whether a part is a held picture, not yet resolved. */
function isHeld(part: TextContent | ImageContent): part is ImageContent {
  return part.type === "image" && part.data.startsWith(PICTURE_PREFIX);
}

/** Whether the transcript carries a picture of any kind: held, resolved or a tool's. */
export function carriesPictures(messages: readonly Message[]): boolean {
  return messages.some(
    (message) =>
      (message.role === "user" || message.role === "toolResult") &&
      typeof message.content !== "string" &&
      message.content.some((part) => part.type === "image"),
  );
}

function holdsPicture(message: Message): boolean {
  return message.role === "user" && typeof message.content !== "string" && message.content.some(isHeld);
}

async function readHeld(source: PictureSource | undefined, id: string): Promise<Awaited<ReturnType<PictureSource>>> {
  return source === undefined ? undefined : source(id);
}

/** One held picture as the request carries it: the bytes read once for the call, or a line saying it is gone. */
async function resolved(
  part: ImageContent,
  source: PictureSource | undefined,
  found: Map<string, ImageContent | undefined>,
): Promise<TextContent | ImageContent> {
  const id = part.data.slice(PICTURE_PREFIX.length);
  if (!found.has(id)) {
    const held = await readHeld(source, id);
    found.set(id, held === undefined ? undefined : { type: "image", data: base64(held.bytes), mimeType: held.mimeType });
  }
  return found.get(id) ?? { type: "text", text: PICTURE_GONE };
}

/**
 * `context` with each held picture put in as its bytes, or as a line saying it is gone. Only messages that hold one are copied. Not stored: the
 * request built from it is the only place the bytes go.
 */
export async function withPictures(context: Transcript, source: PictureSource | undefined): Promise<Transcript> {
  if (!context.messages.some(holdsPicture)) {
    return context;
  }
  const found = new Map<string, ImageContent | undefined>();
  const messages: Message[] = [];
  for (const message of context.messages) {
    if (message.role !== "user" || typeof message.content === "string" || !holdsPicture(message)) {
      messages.push(message);
      continue;
    }
    const content: (TextContent | ImageContent)[] = [];
    for (const part of message.content) {
      content.push(isHeld(part) ? await resolved(part, source, found) : part);
    }
    messages.push({ ...message, content });
  }
  return { ...context, messages };
}
