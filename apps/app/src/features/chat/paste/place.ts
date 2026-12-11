/** Puts the import bubbles where they stand in a thread: after the messages sent before them, before those that came after. */
import type { DeskVoice } from "@/features/voice/desk";

import type { LineRow } from "../send-line";
import type { ChatItem, UserItem } from "../store";
import { type LocalImport, madeWords } from "./import-desk";
import { pastingWords, refusalWords } from "./import-words";
import { type Bubble, pastedWords } from "./paste-desk";

const timeOf = (item: ChatItem): number => (item.kind === "user" ? item.at : item.startedAt);

/** The row for a paste going to your Sylo as a source: its progress, the reason it was turned away, or (side chat) its message's fixed words. */
function importRow(each: LocalImport): UserItem {
  if (each.status === "made") {
    return { kind: "user", id: each.id, text: madeWords(each), at: each.at, ...(each.source === undefined ? {} : { importSource: each.source }) };
  }
  const refused = each.status === "refused";
  return {
    kind: "user",
    id: each.id,
    text: refused ? refusalWords(each.code ?? "refused", each.holding) : pastingWords(each.received, each.parts, each.full === true),
    at: each.at,
    importing: {
      importId: each.importId,
      phase: each.status,
      received: each.received,
      parts: each.parts,
      ...(each.code === undefined ? {} : { code: each.code }),
      again: each.again,
    },
  };
}

/** The row for a voice message going to your Sylo, or turned away: its bubble, with no words until your Sylo has them. */
function voiceRow(each: DeskVoice): UserItem {
  const sending = each.status === "sending";
  return {
    kind: "user",
    id: each.id,
    text: "",
    at: each.at,
    delivery: sending ? "sending" : "not_sent",
    voice: { ms: each.ms, local: sending ? { phase: "sending" } : { phase: "failed", code: each.code ?? "offline", again: each.again } },
  };
}

/** The row for a message waiting for its own pictures, or for an earlier one's (../send-line.ts): on its way, with the pictures drawn from this device. */
function lineRow(each: LineRow): UserItem {
  return {
    kind: "user",
    id: each.id,
    text: each.text,
    at: each.at,
    delivery: each.delivery,
    ...(each.attachments.length === 0 ? null : { attachments: each.attachments }),
  };
}

function put(placed: ChatItem[], row: UserItem): void {
  if (placed.some((item) => item.id === row.id)) return;
  const after = placed.findIndex((item) => timeOf(item) > row.at);
  if (after < 0) placed.push(row);
  else placed.splice(after, 0, row);
}

/**
 * `items` with a row for each of `bubbles` (oldest first), as the person's own side of the chat. `now` says whether the undo is still offered.
 * `imports` are the pastes going to your Sylo as a source: a row your Sylo's own message already has (the same id) is not drawn twice, and
 * `voices` are the voice messages going to it, and `sends` the messages waiting for their pictures, on the same terms.
 */
export function placeBubbles(
  items: ChatItem[],
  bubbles: readonly Bubble[],
  now: number,
  imports: readonly LocalImport[] = [],
  voices: readonly DeskVoice[] = [],
  sends: readonly LineRow[] = [],
): ChatItem[] {
  if (bubbles.length === 0 && imports.length === 0 && voices.length === 0 && sends.length === 0) return items;
  const placed = [...items];
  for (const bubble of bubbles) {
    put(placed, {
      kind: "user",
      id: bubble.id,
      text: pastedWords(bubble),
      at: bubble.at,
      pasted: { phase: bubble.phase, canUndo: bubble.undoUntil !== null && bubble.undoUntil > now },
    });
  }
  for (const each of imports) put(placed, importRow(each));
  for (const each of voices) put(placed, voiceRow(each));
  for (const each of sends) put(placed, lineRow(each));
  return placed;
}
