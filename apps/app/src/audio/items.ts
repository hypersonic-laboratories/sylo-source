/** Items for the session from the places audio is found: a Drive file (checked against the digest the person's Files hold) and a chat attachment this device holds. */
import { decodeBase64url } from "@sylo/protocol/base64url";

import { fileLibrary } from "@/core/files/files";
import { liveChat } from "@/features/chat/live-chat";
import type { AudioItem, AudioOrigin } from "./types";

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** What a caller knows of the audio it holds: the name is the title when there is no better one. */
export interface AudioFacts {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly origin: AudioOrigin;
  readonly artist?: string;
  readonly durationMs?: number;
}

const titleOf = (name: string): string => name.replace(/\.[A-Za-z0-9]{1,5}$/u, "");

/** A Drive file as an item: undefined while the Files desk has no digest for it (its bytes could not be checked, so they are not played). */
export async function driveItem(facts: AudioFacts): Promise<AudioItem | undefined> {
  const chat = liveChat()?.chat;
  const files = chat ? await fileLibrary(chat) : undefined;
  const digest = files?.find((file) => file.id === facts.id)?.sha256;
  const raw = digest === undefined ? undefined : decodeBase64url(digest);
  if (raw === undefined) {
    return undefined;
  }
  return {
    id: facts.id,
    title: titleOf(facts.name),
    artist: facts.artist ?? "",
    albumTitle: undefined,
    artworkUrl: undefined,
    durationMs: facts.durationMs ?? 0,
    sizeBytes: facts.sizeBytes,
    sha256: hexOf(raw),
    source: { kind: "file", id: facts.id },
    origin: facts.origin,
  };
}

/** A chat attachment this device holds, as an item: no digest exists for it, so its size is the check. */
export function attachmentItem(facts: AudioFacts): AudioItem {
  return {
    id: facts.id,
    title: titleOf(facts.name),
    artist: facts.artist ?? "",
    albumTitle: undefined,
    artworkUrl: undefined,
    durationMs: facts.durationMs ?? 0,
    sizeBytes: facts.sizeBytes,
    sha256: "",
    source: { kind: "attachment", id: facts.id },
    origin: facts.origin,
  };
}

/** Bytes a preview holds that have no Drive file or chat attachment behind them, by the id its item carries: the session reads them from here. */
export const heldPreviews = new Map<string, unknown>();
