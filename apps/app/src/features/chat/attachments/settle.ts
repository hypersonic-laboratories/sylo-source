/**
 * What a picker's answer comes to. A pick that fails, or a pick whose chips can't be staged, is told in one plain sentence and reported with its
 * code alone (never the words of the error), so a phone whose system picker misbehaves leaves a reason where it used to leave nothing.
 */
import { t } from "@lingui/core/macro";
import type { PickResult } from "./pick-types";

/** The three ways in: the sheet's Camera, Photos and Files. */
export type PickKind = "camera" | "photos" | "files";

export const failedFileWords = () => t`Couldn’t open that. Try again.`;
/** A photo the system's photo picker could not hand over can still be chosen from Files, which reads the file by another road. */
export const failedPhotoWords = () => t`Couldn’t open that photo. Try again, or choose it from Files.`;

export function failedWords(kind: PickKind): string {
  return kind === "files" ? failedFileWords() : failedPhotoWords();
}

export type Settling = {
  take: (result: PickResult) => void;
  say: (words: string) => void;
  /** Hands the failure to the error tracker and the app's log; `kind` says which road it was on. */
  report: (error: unknown, kind: PickKind) => void;
};

/** Stages what the picker gave back; when the picker or the staging fails, reports it and says so once. Never rejects. */
export function settle(picking: Promise<PickResult>, kind: PickKind, deps: Settling): Promise<void> {
  return picking.then(deps.take).catch((error: unknown) => {
    deps.report(error, kind);
    deps.say(failedWords(kind));
  });
}
