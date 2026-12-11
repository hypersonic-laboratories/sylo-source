/**
 * The call's transcript as a file you keep: every line on both sides, who said it and when, the notes you gave your Sylo (marked as unheard
 * by the other side), the keys it pressed and any gap in the recording, and what came of the call. Plain text, so it opens anywhere and
 * reads the same in a year.
 *
 *   await saveTranscript(held, { sylo: "Sylo", sample })   // 'downloaded' (the web) · 'shared' · 'dismissed' (the phone)
 *
 * The web downloads a real `.txt`; the phone hands the file itself to the share sheet (Save to Files, Mail, AirDrop, Drive), as Settings →
 * Data's export does. Mid-call it saves what's been said so far.
 */
import { t } from "@lingui/core/macro";
import type { HeldCall } from "@sylo/protocol/client/call-held";
import { Platform } from "react-native";
import { i18n } from "@/i18n";
import { shareFile, utf8Bytes } from "@/ui/shareFile";
import { callCard, clock, lineText, speakerName } from "./model";

export { clock } from "./model";

export type TranscriptOptions = { readonly sylo: string; readonly sample?: boolean; readonly now?: number };

const noteText = (text: string | undefined) => text ?? "";

export function transcriptText(held: HeldCall, { sylo, sample = false, now = Date.now() }: TranscriptOptions): string {
  const { call } = held;
  const when = new Date(call.answered ?? call.opened);
  const date = i18n.date(when, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const ended = call.state === "ended";
  const length = clock(ended ? (call.seconds ?? 0) * 1000 : call.answered === undefined ? 0 : now - call.answered);
  const card = callCard(held, { now, sylo });
  const out = [
    t`${{ topic: call.topic }}: call transcript`,
    `${call.name} · ${card.number}`,
    ended ? `${date} · ${length}` : t`${date} · ${length} (in progress)`,
    call.recording
      ? t`Called by ${sylo}, an AI, which said so at the start of the call, and that it was recorded.`
      : t`Called by ${sylo}, an AI, which said so at the start of the call.`,
    "",
  ];
  for (const line of held.lines) {
    const at = `[${clock(line.at)}]`;
    out.push(
      line.kind === "note"
        ? t`${at} You, to ${sylo} only (not heard on the call): ${noteText(line.text)}`
        : `${at} ${speakerName(line.speaker, call, sylo)}: ${lineText(line)}`,
    );
  }
  if (ended) {
    const title = card.title;
    out.push("", card.summary ? t`Outcome: ${title}. ${card.summary}` : t`Outcome: ${title}.`, ...card.facts.map((fact) => `- ${fact}`));
    for (const ask of card.asks) out.push(t`- Asked you: ${{ question: ask.question }} ${{ answer: ask.answer }}`);
  }
  if (sample) out.push("", t`Sample call from a dev build: no one was called.`);
  return out.join("\n");
}

/** "Pool cleaning call 2026-10-19.txt": the day is the call's where you are, as the transcript's first lines say. */
export function transcriptName(held: HeldCall): string {
  const when = new Date(held.call.answered ?? held.call.opened);
  const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
  return t`${{ topic: held.call.topic }} call ${day}.txt`.replace(/[/\\:*?"<>|]/g, "-");
}

export type SaveResult = "downloaded" | "shared" | "dismissed";

export async function saveTranscript(held: HeldCall, options: TranscriptOptions): Promise<SaveResult> {
  const text = transcriptText(held, options);
  const name = transcriptName(held);
  if (Platform.OS !== "web") return shareFile({ name, mime: "text/plain", bytes: utf8Bytes(text) }, name);
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "downloaded";
}
