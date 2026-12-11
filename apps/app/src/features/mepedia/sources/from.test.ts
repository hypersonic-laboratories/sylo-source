// What a fact sheet's From row says and where it goes: the source as every list draws it, and its own screen, always.
import type { ListedSource } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { dayWords, stamp } from "../../things/time";
import type { NotedLine } from "../noted/source";
import { fromRows } from "./from";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const source = (over: Partial<ListedSource> & Pick<ListedSource, "source" | "kind">): ListedSource =>
  ({ at: NOW, version: 1, state: "kept", facts: 1, ...over }) as ListedSource;
const line = (sources: NotedLine["sources"]): NotedLine =>
  ({ id: "7", text: "Started their Sylo on Oct 19", at: NOW, by: "sylo", ...(sources === undefined ? {} : { sources }) }) as NotedLine;
const finder = (...held: ListedSource[]) => {
  const byId = new Map(held.map((each) => [each.source, each]));
  return (id: string) => byId.get(id);
};

describe("From", () => {
  it("opens the source's own screen for every kind of source, a message and a deleted one included", () => {
    const rows = fromRows(
      line([{ source: "m1" }, { source: "m2" }, { source: "i1" }, { source: "g1" }, { source: "unread" }]),
      finder(
        source({ source: "m1", kind: "message", anchor: { seq: 41 } }),
        source({ source: "m2", kind: "message", anchor: { seq: 2 }, state: "deleted", deletedAt: NOW }),
        source({ source: "i1", kind: "import", from: "chatgpt" }),
        source({ source: "g1", kind: "document", title: "About Sylo" }),
      ),
      NOW,
    );
    expect(rows.map((row) => row.href)).toEqual(["m1", "m2", "i1", "g1", "unread"].map((id) => `/mepedia/sources/${id}`));
  });

  it("draws a source as every list does: its emoji and name, then its type, day and facts", () => {
    const rows = fromRows(
      line([{ source: "m1" }, { source: "side" }, { source: "g1" }]),
      finder(
        source({ source: "m1", kind: "message", anchor: { seq: 41 }, facts: 2 }),
        source({ source: "side", kind: "message", anchor: { thread: "t", seq: 3 }, facts: 1 }),
        source({ source: "g1", kind: "document", title: "About Sylo", facts: 18 }),
      ),
      NOW,
      undefined,
      () => "Lisbon trip",
    );
    expect(rows.map((row) => [row.emoji, row.name, row.detail])).toEqual([
      ["💬", "Main chat", `Message · Today, ${stamp(NOW)} · 2 facts`],
      ["💬", "Side chat · Lisbon trip", `Message · Today, ${stamp(NOW)} · 1 fact`],
      ["📄", "Sylo guide", "Article · Today · 18 facts"],
    ]);
  });

  it("says a deleted message is deleted, and shows none of the words it rested on", () => {
    const gone = source({ source: "m1", kind: "message", anchor: { seq: 41 }, state: "deleted", deletedAt: NOW });
    const rows = fromRows(line([{ source: "m1", quote: "I started my Sylo today" }]), finder(gone), NOW);
    expect(rows[0]).toMatchObject({ name: "Deleted message", deleted: true });
    expect(rows[0]?.quote).toBeUndefined();
  });

  it("calls a source not read yet just Source", () => {
    const rows = fromRows(line([{ source: "unread" }]), finder(), NOW);
    expect(rows[0]).toMatchObject({ name: "Source", detail: "", href: "/mepedia/sources/unread" });
  });

  it("keeps a deleted import's own name (it is not a message)", () => {
    const rows = fromRows(line([{ source: "i1" }]), finder(source({ source: "i1", kind: "import", from: "chatgpt", state: "deleted", deletedAt: NOW })), NOW);
    expect(rows[0]).toMatchObject({ deleted: true });
    expect(rows[0]?.name).toMatch(/^Deleted /);
    expect(rows[0]?.name).not.toBe("Deleted message");
  });

  it("says the fact's own time for a conversation shared by facts of many days, with that source's count of facts", () => {
    const day = Date.UTC(2026, 9, 22, 16, 30, 0);
    const shared = source({ source: "c1", kind: "conversation", at: NOW, facts: 9 });
    const rows = fromRows({ ...line([{ source: "c1" }]), at: day }, finder(shared), day + 60_000);
    expect(rows[0]?.name).toBe("Main chat");
    expect(rows[0]?.detail).not.toContain(dayWords(NOW, day));
    expect(rows[0]?.detail).toContain("Today");
    expect(rows[0]?.detail).toContain("9 facts");
  });

  it("says a task's From row by the person's ask that started it, never by a quote of your Sylo's own on the fact", () => {
    const task = source({ source: "c1", kind: "conversation", anchor: { seq: 12 }, title: "Plan the Dallas trip" });
    const ask = new Map([["c1", "Plan a trip to Dallas for me"]]);
    const rows = fromRows(line([{ source: "c1", quote: "booked a table at Nopa" }]), finder(task), NOW, ask);
    expect(rows[0]).toMatchObject({ name: "Task · Plan the Dallas trip", quote: "Plan a trip to Dallas for me", asked: true });
    // before the message is read there are no words to show, and the fact's own quote is not used in their place
    expect(fromRows(line([{ source: "c1", quote: "booked a table at Nopa" }]), finder(task), NOW)[0]?.quote).toBeUndefined();
    // a message source is unchanged: the fact's own quote, not an ask
    const message = source({ source: "m1", kind: "message", anchor: { seq: 3 } });
    expect(fromRows(line([{ source: "m1", quote: "I moved" }]), finder(message), NOW)[0]).toMatchObject({ quote: "I moved" });
    expect(fromRows(line([{ source: "m1", quote: "I moved" }]), finder(message), NOW)[0]).not.toHaveProperty("asked");
  });

  it("has no row for a fact with no source", () => {
    expect(fromRows(line(undefined), finder(), NOW)).toEqual([]);
  });
});
