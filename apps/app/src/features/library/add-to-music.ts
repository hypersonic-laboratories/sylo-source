/**
 * "Add to Music" from the Drive: sends the add of one file and waits for the `music_result` that names it, so the screen can say how it went.
 * The add itself is Music's (your Sylo's desk reads the file's tags); the Drive keeps nothing of it and does not import Music's folder.
 */
import { t } from "@lingui/core/macro";
import type { MusicResultCode } from "@sylo/protocol/client/music";
import type { MusicClientFrame, MusicServerFrame } from "@sylo/protocol/client/session";
import { newId } from "@/core/platform/random";

/** How long the add waits for its result. */
export const ADD_TO_MUSIC_MS = 30_000;

/** The part of the connection the add uses. */
export interface MusicWire {
  readonly takesMusic: boolean;
  sendMusic(frame: MusicClientFrame): void;
  onMusic(listener: (event: { readonly frame: MusicServerFrame }) => void): () => void;
}

export type AddToMusic = { readonly ok: true } | { readonly ok: false; readonly code: MusicResultCode | "offline" };

/** Sends `music_add` for the Drive file `fileId` and settles with the result that names it; any other result is ignored, silence is `offline`. */
export function addToMusic(wire: MusicWire, fileId: string, opId: string = newId(), waitMs: number = ADD_TO_MUSIC_MS): Promise<AddToMusic> {
  if (!wire.takesMusic) return Promise.resolve({ ok: false, code: "offline" });
  return new Promise((resolve) => {
    let stop = (): void => undefined;
    const end = (answer: AddToMusic) => {
      clearTimeout(timer);
      stop();
      resolve(answer);
    };
    const timer = setTimeout(() => end({ ok: false, code: "offline" }), waitMs);
    stop = wire.onMusic(({ frame }) => {
      if (frame.type !== "music_result" || frame.ref !== opId) return;
      end(frame.outcome === "done" ? { ok: true } : { ok: false, code: frame.code ?? "invalid" });
    });
    wire.sendMusic({ type: "music_add", opId, files: [fileId], source: "drive" });
  });
}

/** What the screen says after the add: "<name> is in your Music", or the refusal's words. */
export function addToMusicWords(name: string, answer: AddToMusic): string {
  if (answer.ok) return t`${name} is in your Music`;
  switch (answer.code) {
    case "limit_reached":
      return t`Your Music is full for now.`;
    case "no_keys":
      return t`Unlock Sylo on this device to use Music.`;
    case "not_found":
      return t`That file is not in your Drive any more.`;
    case "busy":
      return t`Your Sylo is busy. Try again in a moment.`;
    case "invalid":
      return t`That didn’t work. Try again.`;
    default:
      return t`Your Sylo can’t be reached right now. Try again in a moment.`;
  }
}
