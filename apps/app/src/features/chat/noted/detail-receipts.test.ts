// The receipts for the person's details (./detail-receipts, ./detail-words): driven the way the app drives them, by the `details` events a chat
// hears on `onJournal`, placed against a chat's items, and read in the card's own words. Nothing draws, and no value is ever on a receipt.
import type { Detail, DetailReceipt } from "@sylo/protocol/client/details";
import { describe, expect, test } from "vitest";

import type { ChatSnapshot, JournalEvent } from "../../../core/chat/store";
import { type DetailReceiptsLink, type DetailReceiptsSnapshot, LiveDetailReceipts } from "./detail-receipts";
import { detailKind, detailReceiptTitle, detailReceiptView } from "./detail-words";

type Items = ChatSnapshot["items"];

const AT = Date.UTC(2026, 9, 23, 9);
const ADDRESS: Detail = { id: "d-abcdefghij", type: "address", value: "1 Example Street, Springfield", label: "Home", primary: true, at: AT };
const PASSPORT: Detail = { id: "d-bcdefghijk", type: "id", value: "X1234567", label: "Passport", expires: "2031", primary: true, at: AT };

function sylo(key: string, turn: string, isStreaming = false, thread?: string): Items[number] {
  return { kind: "sylo", key, turn, isStreaming, ...(thread === undefined ? {} : { thread }) } as unknown as Items[number];
}
function person(key: string): Items[number] {
  return { kind: "person", key, status: "sent" } as unknown as Items[number];
}

function rig(items: () => Items, over: Partial<DetailReceiptsSnapshot> = {}) {
  const listeners = new Set<(event: JournalEvent) => void>();
  const watchers = new Set<() => void>();
  const snapshot = (): DetailReceiptsSnapshot =>
    ({ items: items(), isOpen: true, isSynced: true, isReplying: false, status: { kind: "open" }, ...over }) as unknown as DetailReceiptsSnapshot;
  const chat = {
    onJournal: (listener: (event: JournalEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribe: (listener: () => void) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
    getSnapshot: snapshot,
  } as unknown as DetailReceiptsLink;
  const receipts = new LiveDetailReceipts({ now: () => AT });
  receipts.link(chat);
  const hear = (details: readonly Detail[], receipt?: DetailReceipt, extra: Record<string, unknown> = {}) => {
    for (const listener of listeners) listener({ kind: "details", details, ...(receipt === undefined ? {} : { receipt }), ...extra } as JournalEvent);
  };
  return { receipts, hear, snapshot };
}

describe("a detail your Sylo kept in a turn", () => {
  test("shows under that turn's reply as 'Saved to Personal Info' with its type, and opens nothing but the detail", () => {
    const items = [person("p1"), sylo("s1", "t1")];
    const t = rig(() => items);
    t.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    const placed = t.receipts.place(t.snapshot());
    const row = placed.under.get("s1");
    expect(row).toHaveLength(1);
    const view = detailReceiptView(row?.[0] as NonNullable<typeof row>[number]);
    expect(view).toMatchObject({
      title: "Saved to Personal Info · Address",
      mark: "plus",
      quiet: false,
      acts: [],
      opens: { hint: "Opens it in Personal Info" },
    });
    expect(view.label).toBe("Saved to Personal Info · Address.");
    // no value, no label of a non-id: the card carries nothing of the detail's words
    expect(JSON.stringify(row)).not.toContain("Example Street");
    expect(JSON.stringify(row)).not.toContain("Home");
  });

  test("names an id by what the list that came with it called it", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear([PASSPORT], { change: "kept", id: PASSPORT.id, type: "id", turn: "t1" });
    const [receipt] = t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(receipt && detailReceiptTitle(receipt)).toBe("Saved to Personal Info · Passport");
    expect(detailKind({ type: "id" })).toBe("ID");
  });

  test("the same one said again is quiet and says so; a removed one is quiet and opens nothing", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear([ADDRESS], { change: "same", id: ADDRESS.id, type: "address", turn: "t1" });
    t.hear([], { change: "removed", id: ADDRESS.id, type: "address", turn: "t1" });
    const [same, removed] = t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(same && detailReceiptView(same)).toMatchObject({ title: "Already in Personal Info · Address", quiet: true, opens: { hint: expect.any(String) } });
    const gone = removed && detailReceiptView(removed);
    expect(gone).toMatchObject({ title: "Removed from Personal Info · Address", mark: "minus", quiet: true, acts: [] });
    expect(gone && "opens" in gone).toBe(false);
  });

  test("names another detail by its label, a removed one by the label it had, and shows a retry's second 'already' once", () => {
    const KTN: Detail = { id: "d-cdefghijkl", type: "other", value: "TT123456", label: "Known Traveler Number", primary: true, at: AT };
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear([KTN], { change: "kept", id: KTN.id, type: "other", turn: "t1" });
    t.hear([KTN], { change: "same", id: KTN.id, type: "other", turn: "t1" });
    t.hear([], { change: "removed", id: KTN.id, type: "other", turn: "t1" });
    const shown = t.receipts.place(t.snapshot()).under.get("s1") ?? [];
    expect(shown.map((receipt) => detailReceiptTitle(receipt))).toEqual([
      "Saved to Personal Info · Known Traveler Number",
      "Removed from Personal Info · Known Traveler Number",
    ]);
    expect(detailKind({ type: "other" })).toBe("Detail");
  });

  test("waits while the turn may still write, goes under its last reply once it is over, and stands alone when the turn wrote nothing", () => {
    let items: Items = [person("p1")];
    const t = rig(() => items, {});
    t.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    const waiting = rig(() => items, { isReplying: true });
    waiting.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    expect(waiting.receipts.place(waiting.snapshot())).toEqual({ under: new Map(), loose: [] });
    // the settled chat, with no reply of that turn: a row of its own after the person's message
    const alone = t.receipts.place(t.snapshot());
    expect(alone.under.size).toBe(0);
    expect(alone.loose).toMatchObject([{ thread: null, after: "p1", receipts: [{ change: "kept" }] }]);
    // a reply being written takes it, and the whole reply keeps it
    items = [person("p1"), sylo("s1", "t1", true)];
    const writing = rig(() => items, { isReplying: true });
    writing.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    expect(writing.receipts.place(writing.snapshot()).under.get("s1")).toHaveLength(1);
  });

  test("never goes under another turn's reply or a side chat's, and hears no answer to this device's own op", () => {
    const t = rig(() => [sylo("s1", "t0"), sylo("s2", "t1", false, "side")]);
    t.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    t.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" }, { opId: "o1" });
    t.hear([ADDRESS]);
    const placed = t.receipts.place(t.snapshot());
    expect(placed.under.get("s1")).toBeUndefined();
    expect(placed.under.get("s2")).toBeUndefined();
    expect(placed.loose).toHaveLength(1);
    expect(placed.loose[0]?.receipts).toHaveLength(1);
  });

  test("lets go of everything when the chat is unlinked", () => {
    const t = rig(() => [sylo("s1", "t1")]);
    t.hear([ADDRESS], { change: "kept", id: ADDRESS.id, type: "address", turn: "t1" });
    t.receipts.unlink();
    expect(t.receipts.place(t.snapshot()).under.size).toBe(0);
  });
});
