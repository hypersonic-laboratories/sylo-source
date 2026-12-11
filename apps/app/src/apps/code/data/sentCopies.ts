/**
 * The pictures and files of a message sent from this device, kept as the person chose them: the bubble draws them from this copy the moment Send is pressed, and the
 * landed row (the transcript's own block, whose pictures are asked of the computer one by one) borrows the same copy until it has its own, so nothing is asked, redrawn or moved
 * when the two swap. Held in memory only, the oldest let go first.
 */
import { previewOf, refsOf } from "@/features/chat/attachments/desk";
import { blockKeyOf } from "./outbox";
import type { Att, Row } from "./rows";

const KEEP = 24;
const byBlock = new Map<string, Att[]>();
const byKey = new Map<string, Att[]>();

/** The copies of the attachments with ids `ids` that this device holds, as a row draws them. */
export function copiesOf(ids: readonly string[]): Att[] {
  return refsOf(ids).map((ref): Att => {
    const uri = previewOf(ref.id);
    return { name: ref.name, contentType: ref.mime, bytes: ref.size, ...(uri === undefined ? {} : { uri }) };
  });
}

/** Remembers the copies of the send under `key` (its request key, which the transcript's block carries hashed). */
export function keepCopies(key: string, atts: Att[]): void {
  if (atts.length === 0) return;
  byKey.set(key, atts);
  byBlock.set(blockKeyOf(key), atts);
  for (const map of [byKey, byBlock]) for (const old of [...map.keys()].slice(0, Math.max(0, map.size - KEEP))) map.delete(old);
}

export const copiesFor = (key: string): Att[] | undefined => byKey.get(key);

/** `rows` with the copy of this device's own pictures on the landed rows that have not got one: same count, same order, the row's own ask (ref) kept for a reload. */
export function withCopies(rows: Row[]): Row[] {
  if (byBlock.size === 0) return rows;
  let out: Row[] | undefined;
  for (const [i, row] of rows.entries()) {
    if (row.kind !== "user" || row.key === undefined) continue;
    const mine = byBlock.get(row.key);
    if (mine === undefined) continue;
    // the row draws at least the pictures the message was sent with, by position: the landed block's own (paths, or fewer while the session took it busy) never takes one away
    const have = row.atts ?? [];
    if (have.length > mine.length || (have.length === mine.length && have.every((a) => a.uri !== undefined))) continue;
    out ??= [...rows];
    const merged = mine.map((m, n) => {
      const a = have[n];
      return a === undefined ? m : a.uri !== undefined || m.uri === undefined ? a : { ...a, uri: m.uri };
    });
    out[i] = { ...row, atts: [...merged, ...have.slice(mine.length)] };
  }
  return out ?? rows;
}
