/**
 * A reply that streams changes its words on every draw, and nothing else of its turn. The row of a reply reads the turn as one object, so
 * each draw rendered the whole row (the ledger, the bubble, its swipe and reaction state) to move a few words. `useTurnRow` hands the row
 * the turn it already had while only the words grew, and the words take their own way to the screen: the streaming text subscribes to them
 * itself (./Messages `Words`), so a draw renders that text and the blocks that changed, and nothing above them. The hooks are in
 * ./use-turn-row.
 */
import { mayHoldTable } from "../../fx/markdown";
import { modelNoticeOf } from "./model-notice";
import type { AssistantItem } from "./store";
import { hasUiBlock, withoutFenceStart } from "./ui/blocks";

/**
 * Whether the words lay something out of their own (a `sylo-ui` block, in any form the protocol reads: ./ui/blocks) or end in a line that may still open
 * one. Either changes how the row is laid out. A code block does not: it is drawn inside the one bubble, by the words themselves.
 */
function mayLayOut(text: string): boolean {
  // the held turn's words are asked again on every draw, beside the newest: the last two answers are kept
  const known = recent.find((each) => each.text === text);
  if (known !== undefined) return known.lays;
  const lays = hasUiBlock(text) || withoutFenceStart(text) !== text;
  recent.unshift({ text, lays });
  recent.length = Math.min(recent.length, 2);
  return lays;
}
const recent: { text: string; lays: boolean }[] = [];

/**
 * Whether `next` is `prev` with more words: the same turn, still being written, with the same everything but its words, and the words laid
 * out the same way (a reply with no block, no quote and no notice in it, before and after, and no table begun).
 */
export function onlyWordsGrew(prev: AssistantItem, next: AssistantItem): boolean {
  if (prev === next || prev.id !== next.id || prev.textDone || next.textDone) return false;
  // the row reads whether there are words at all (`turn.text &&`), and how they start
  if (prev.text === "" || next.text === "" || prev.text.startsWith(">") || next.text.startsWith(">")) return false;
  if (mayLayOut(prev.text) || mayLayOut(next.text)) return false;
  if (modelNoticeOf(prev.text) !== modelNoticeOf(next.text) || mayHoldTable(prev.text) !== mayHoldTable(next.text)) return false;
  return sameButWords(prev, next);
}

const WORDS = new Set(["text", "textAt"]);

function sameButWords(a: AssistantItem, b: AssistantItem): boolean {
  const left = a as unknown as Record<string, unknown>;
  const right = b as unknown as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => !WORDS.has(key));
  const other = Object.keys(right).filter((key) => !WORDS.has(key));
  // the same keys, not only as many: a key one has as `undefined` and the other lacks, with another gained, is a change
  if (keys.length !== other.length || !other.every((key) => key in left)) return false;
  return keys.every((key) => deepEqual(left[key], right[key]));
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
