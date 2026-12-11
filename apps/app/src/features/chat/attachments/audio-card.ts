/** The chat audio card's decisions, pure: which attachments are cards, what they play from and what their line says. */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";

import { clockOf } from "@/audio/dock-model";
import type { AudioSource } from "@/audio/types";
import { previewKind } from "./preview/kind";

/** An audio file of the chat gets the card that plays in place, instead of the file chip that opens a reader. */
export const isAudioRef = (ref: AttachmentRef): boolean => ref.kind === "file" && previewKind(ref.name, ref.mime) === "audio";

/** What the card plays from: the Drive file the message was filed as, else the bytes this device holds of the attachment; neither means it cannot be played here. */
export function audioSourceOf(ref: AttachmentRef, heldHere: boolean): AudioSource | undefined {
  if (ref.file !== undefined) return { kind: "file", id: ref.file };
  return heldHere ? { kind: "attachment", id: ref.id } : undefined;
}

/** The key a card answers to in the session: the same as the item the session holds for that source. */
export const cardKey = (source: AudioSource): string => `${source.kind}:${source.id}`;

/** The card's line: its size and kind before it plays, where it stands once it is the session's item. */
export function cardLine(input: { here: boolean; playing: boolean; positionMs: number; durationMs: number; resting: string }): string {
  if (!input.here) return input.resting;
  const of = input.durationMs > 0 ? ` / ${clockOf(input.durationMs)}` : "";
  return `${clockOf(input.positionMs)}${of}`;
}
