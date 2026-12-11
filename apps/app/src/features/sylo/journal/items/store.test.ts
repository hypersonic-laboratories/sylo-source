// The Journal's one store follows what its Sylo changes for as long as the app runs, not while the Journal tab is on screen: an import's line (or a forgotten one)
// changes a day that is held, and a tab opened later must draw the day as it is, not as it was last read (the phone opened Today without the import's line for
// twenty seconds after it, and kept a forgotten import's line until it was opened again).
import { describe, expect, it, vi } from "vitest";

import type { JournalEvent } from "@/core/chat/store";

import type { ItemsLink } from "./live";

// the store's own wiring is under test; what it reaches for on a device (the platform, the cache, the clock) is not
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/core/platform/random", () => {
  let n = 0;
  return { newId: () => `op${++n}` };
});
vi.mock("@/features/things/time", () => ({ clockNow: () => Date.now() }));
vi.mock("./cached", () => ({ keepItems: () => () => undefined }));
(globalThis as { __DEV__?: boolean }).__DEV__ = false;
const { liveItems, useJournalItems } = await import("./store");

class FakeChat {
  takesJournal = true;
  journal = undefined;
  sent: string[] = [];
  readonly #heard = new Set<(event: JournalEvent) => void>();
  getSnapshot = () => ({ isOpen: true });
  subscribe = () => () => undefined;
  onJournal = (listener: (event: JournalEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  readJournalItems = (opId: string, day: string) => {
    this.sent.push(`${opId} ${day}`);
    return true;
  };
  readJournalPeriod = () => true;
  tell(event: unknown) {
    for (const listener of this.#heard) listener(event as JournalEvent);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the Journal store", () => {
  it("reads a held day again when your Sylo changes it, with no Journal screen on show", async () => {
    const chat = new FakeChat();
    liveItems.link(chat as unknown as ItemsLink);
    const day = "2026-11-08";
    const loading = useJournalItems.getState().loadDay(day);
    await tick();
    expect(chat.sent).toHaveLength(1);
    chat.tell({ kind: "journal_items", opId: chat.sent[0]?.split(" ")[0], frame: { items: [], more: false, live: [] } });
    await loading;
    expect(useJournalItems.getState().days[day]).toBeDefined();
    // the import ended: its line is written, and the device is told the day changed
    chat.tell({ kind: "journal_changed", days: [day], periods: [] });
    await tick();
    expect(chat.sent).toHaveLength(2);
    expect(chat.sent[1]?.split(" ")[1]).toBe(day);
    liveItems.unlink(chat as unknown as ItemsLink);
  });
});
