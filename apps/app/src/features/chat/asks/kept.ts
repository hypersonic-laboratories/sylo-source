/**
 * Kept receipts: what became of an ask stays in the conversation where the ask was answered, after the row it followed, across a restart. The owner,
 * Dec 3: an ask has two states, waiting and answered, and the answered one never vanishes on a timer or steps back to waiting when you come back.
 *
 * - A card writes its receipt here the moment it settles (CardShell's `keep`), with the conversation's newest row at that moment (`after`): the row
 *   it was standing under at the conversation's end.
 * - While the card itself still shows its receipt at the end (./ChatAsks.tsx), it is `live` and the kept copy is not drawn. When the card lets its
 *   receipt go, the kept copy is drawn in the same frame, under `after` (./KeptReceipts.tsx): the same capsule in the same place.
 * - Only an ending is kept: a receipt still under way (a spinner) is not, and an outcome taken back (Undo) takes its kept copy with it.
 * - With it, what the ask showed when it was answered (`preview`): a tap on the receipt opens it, read only (./AskPreviewSheet.tsx). A kept receipt's
 *   buttons (Undo, View) belonged to the moment and are not kept.
 * - Sealed, in the account's own cache (core/cache): an email's words are never on the device in the clear, and a sign-out takes all of it with the
 *   rest of the account. At most `KEEP_MAX`, the newest; the oldest go first.
 */
import { create } from "zustand";
import { keepInCache, onCacheWipe } from "@/core/cache/cache";
import type { ReceiptMark } from "../cards/Receipt";
import { listedItems } from "../list-items";
import { useChat } from "../store";

/** The cache's slot for them. */
const SLOT = "chat.keptReceipts";
/** The most receipts kept on this device: the newest. */
export const KEEP_MAX = 200;

/** What an ask showed when it was answered, read only: its head, its rows and its words. Plain strings, so it is kept as it was. */
export type AskPreview = {
  readonly title: string;
  /** The clay picture's name at the head (./preview-art.ts), when it had one. */
  readonly art?: string;
  /** The line under the title: where it acts, who asks. */
  readonly lead?: string;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  /** Its words in full: an email's message, a fact's text, a command. */
  readonly body?: string;
};

export type KeptReceipt = {
  /** The ask's own id (a card's, a request's): one receipt per ask, the latest ending. */
  readonly id: string;
  /** The row the ask stood under when it was answered: its receipt is drawn after that row. */
  readonly after: string;
  readonly mark: Exclude<ReceiptMark, "working">;
  readonly text: string;
  /** When it was kept (ms), for its order under one row and the preview's time. */
  readonly at: number;
  readonly preview?: AskPreview;
};

type KeptState = {
  readonly kept: readonly KeptReceipt[];
  /** Asks whose card shows its receipt itself right now, at the conversation's end: their kept copy waits. */
  readonly live: ReadonlySet<string>;
};

const isStrings = (value: unknown): boolean => value === undefined || typeof value === "string";
function isPreview(value: unknown): value is AskPreview {
  const v = value as Partial<AskPreview> | null;
  return (
    !!v &&
    typeof v.title === "string" &&
    isStrings(v.art) &&
    isStrings(v.lead) &&
    isStrings(v.body) &&
    Array.isArray(v.rows) &&
    v.rows.every((r: unknown) => typeof (r as { label?: unknown })?.label === "string" && typeof (r as { value?: unknown })?.value === "string")
  );
}

function isKept(value: unknown): value is KeptReceipt {
  const v = value as Partial<KeptReceipt> | null;
  return (
    !!v &&
    typeof v.id === "string" &&
    typeof v.after === "string" &&
    typeof v.text === "string" &&
    typeof v.mark === "string" &&
    typeof v.at === "number" &&
    (v.preview === undefined || isPreview(v.preview))
  );
}

const isKeptList = (value: unknown): value is readonly KeptReceipt[] => Array.isArray(value) && value.every(isKept);

export const useKept = create<KeptState>(() => ({ kept: [], live: new Set() }));

// kept sealed in the account's cache: read back when it opens (merged with what this run kept before it did), written a moment after each change
keepInCache(useKept, SLOT, {
  pick: (state) => state.kept,
  isValue: isKeptList,
  // what this run kept before the cache opened is newer than anything read back: it stands, and what was kept before fills in around it
  restore: (kept) =>
    useKept.setState((state) => {
      const here = new Set(state.kept.map((k) => k.id));
      const merged = [...kept.filter((k) => !here.has(k.id)), ...state.kept];
      return { kept: merged.length > KEEP_MAX ? merged.slice(merged.length - KEEP_MAX) : merged };
    }),
  hasLive: () => false,
});
// a sign-out (or another account here) takes them with the cache
onCacheWipe(() => useKept.setState({ kept: [], live: new Set() }));

/** How long after its first ending a later one of the same ask ("Approved" then "Done") still stands in the first one's place. */
export const SAME_ENDING_MS = 10 * 60_000;

/** The list with `entry` in it: one per ask (a later ending replaces the earlier, keeping its place), the newest `KEEP_MAX`. */
export function withKept(kept: readonly KeptReceipt[], entry: KeptReceipt, rowHere: (row: string) => boolean = () => true): readonly KeptReceipt[] {
  const had = kept.find((k) => k.id === entry.id);
  if (had && had.text === entry.text && had.mark === entry.mark && had.after === entry.after) return kept;
  // a later ending of the same ask, soon after, stays under the row the ask was first answered under; long after, or with that row gone from the
  // conversation, an id used again is a new ask
  const same = had !== undefined && entry.at - had.at < SAME_ENDING_MS && rowHere(had.after);
  const next = had
    ? same
      ? kept.map((k) => (k.id === entry.id ? { ...entry, after: had.after, at: had.at } : k))
      : [...kept.filter((k) => k.id !== entry.id), entry]
    : [...kept, entry];
  return next.length > KEEP_MAX ? next.slice(next.length - KEEP_MAX) : next;
}

/** Keeps what became of an ask, under the conversation's newest row (`after`), or nothing when there is no row to stand under. */
export function keepReceipt(id: string, after: string | undefined, mark: ReceiptMark, text: string, at = Date.now(), preview?: AskPreview): void {
  if (after === undefined || mark === "working") return;
  const state = useKept.getState();
  const rows = new Set(listedItems(useChat.getState()).map((item) => item.id));
  const next = withKept(state.kept, { id, after, mark, text, at, ...(preview === undefined ? {} : { preview }) }, (row) => rows.has(row));
  if (next === state.kept) return;
  useKept.setState({ kept: next });
}

/** Whether a receipt is kept under `id`. */
export function hasKept(id: string): boolean {
  return useKept.getState().kept.some((k) => k.id === id);
}

/** The conversation's newest row as the list draws it: an ask answered now stands under it. */
export function newestRow(): string | undefined {
  return listedItems(useChat.getState()).at(-1)?.id;
}

/** An outcome taken back (Undo): the ask waits again, and its kept receipt goes. */
export function unkeepReceipt(id: string): void {
  const state = useKept.getState();
  if (!state.kept.some((k) => k.id === id)) return;
  useKept.setState({ kept: state.kept.filter((k) => k.id !== id) });
}

/** The card shows its receipt itself (`on`), or has let it go: its kept copy waits while it does. */
export function liveReceipt(id: string, on: boolean): void {
  const { live } = useKept.getState();
  if (live.has(id) === on) return;
  const next = new Set(live);
  if (on) next.add(id);
  else next.delete(id);
  useKept.setState({ live: next });
}

/** The receipts drawn after one row, oldest first: kept, and no longer shown by their own card. */
export function keptAfter(state: KeptState, row: string): readonly KeptReceipt[] {
  return state.kept.filter((k) => k.after === row && !state.live.has(k.id)).sort((a, b) => a.at - b.at);
}
