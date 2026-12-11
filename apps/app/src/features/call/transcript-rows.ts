/**
 * The lines of a call as the one transcript shows them, on the live call, after it and in a kept call's detail: who said it, when, what, and
 * whether it is your own note (kept off the call, so marked). Pure, so every place that reads a call reads it the same way.
 *
 *   transcriptRows(lines, { sylo: "Sylo", business: "BlueWave" })   // [{ who: "BlueWave", at: 7000, text: "…", note: false, accent: false }, …]
 */
import { t } from "@lingui/core/macro";
import { clock, lineText } from "./model";

/** A line as the live call holds it or a kept call stores it; `final` is only on a live line, and a stored one is final. */
export interface RowSource {
  readonly id: number;
  readonly speaker: "them" | "sylo" | "you";
  readonly kind: "said" | "filler" | "press" | "note" | "gap";
  readonly text?: string | undefined;
  readonly at: number;
  readonly lengthMs?: number | undefined;
  readonly final?: boolean | undefined;
}

export interface TranscriptRow {
  readonly id: number;
  readonly kind: RowSource["kind"];
  /** ms from the answer. */
  readonly at: number;
  /** "BlueWave Pool Service", "Sylo", "You", or "You told Sylo" for a note. */
  readonly who: string;
  /** What it says; a key pressed or a gap in the recording is worded. */
  readonly text: string;
  /** Your own note, never heard on the call. */
  readonly note: boolean;
  /** Your Sylo's words and your notes read in your blue. */
  readonly accent: boolean;
  /** Still being said (an interim line). */
  readonly live: boolean;
  /** What a screen reader says for the line. */
  readonly label: string;
}

export function transcriptRows(lines: readonly RowSource[], names: { readonly sylo: string; readonly business: string }): TranscriptRow[] {
  return lines.map((line) => {
    const note = line.kind === "note";
    const who = note ? t`You told ${{ sylo: names.sylo }}` : line.speaker === "sylo" ? names.sylo : line.speaker === "them" ? names.business : t`You`;
    const text = lineText({ ...line, text: line.text ?? "", final: line.final ?? true } as Parameters<typeof lineText>[0]);
    return {
      id: line.id,
      kind: line.kind,
      at: line.at,
      who,
      text,
      note,
      accent: note || line.speaker === "sylo",
      live: line.final === false,
      label: line.kind === "gap" ? text : `${clock(line.at)}. ${who}${note ? t`, not heard on the call` : ""}: ${text}`,
    };
  });
}
