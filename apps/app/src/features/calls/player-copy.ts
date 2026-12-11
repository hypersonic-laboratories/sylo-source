/**
 * What the player card says when it has no recording to show, worded from what the call actually kept so no state can say more than is true:
 * a call with a transcript points at it, one without says nothing was kept.
 *
 *   playerNote({ status: "none", hasWords: false })     // "Nothing was recorded."
 *   playerNote({ status: "none", hasWords: true })      // "Not recorded. The transcript is below."
 */
import { t } from "@lingui/core/macro";

export type PlayerNoteInput =
  | { readonly status: undefined | "opening" }
  | { readonly status: "none"; readonly hasWords: boolean }
  | { readonly status: "failed"; readonly why?: string | undefined }
  | { readonly status: "ready"; readonly playing?: "error" | undefined };

export function playerNote(input: PlayerNoteInput): string | undefined {
  switch (input.status) {
    case undefined:
    case "opening":
      return t`Opening the recording…`;
    case "none":
      return input.hasWords ? t`Not recorded. The transcript is below.` : t`Nothing was recorded.`;
    case "failed":
      return input.why === "no_device" ? t`This device can’t open the recording. Use your phone.` : t`The recording couldn’t be opened.`;
    case "ready":
      return input.playing === "error" ? t`It couldn’t be played. Try again.` : undefined;
  }
}
