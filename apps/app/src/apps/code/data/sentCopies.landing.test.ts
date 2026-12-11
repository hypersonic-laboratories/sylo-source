// The row's pictures for a key are the kept copy or the landed block's, whichever is more: a landed block never draws fewer pictures than the message was sent with.
import { describe, expect, it } from "vitest";
import { blockKeyOf } from "./outbox";
import { type Att, blocksToRows, type Row } from "./rows";
import { keepCopies, withCopies } from "./sentCopies";
import type { Block } from "./wire";

const copy = (n: number): Att => ({ name: `c${n}.png`, uri: `blob:c${n}` });
const row = (key: string, atts?: Att[]): Row => ({ kind: "user", id: "b1", text: "x", key: blockKeyOf(key), ...(atts ? { atts } : {}) }) as Row;
const drawn = (r: Row | undefined): number => (r?.kind === "user" ? (r.atts?.length ?? 0) : -1);

describe("the row keeps its picture as the session takes it", () => {
  it("one copy: the same thumbnail at every step, from words alone to its own", () => {
    keepCopies("req-1", [copy(0)]);
    expect(drawn(withCopies([row("req-1")])[0])).toBe(1);
    expect(drawn(withCopies([row("req-1", [])])[0])).toBe(1);
    expect(drawn(withCopies([row("req-1", [{ name: "Image", ref: { id: "m.0" } }])])[0])).toBe(1);
  });
  it("three copies, a block that lands with two: three thumbnails", () => {
    keepCopies("req-2", [copy(0), copy(1), copy(2)]);
    const [out] = withCopies([
      row("req-2", [
        { name: "a", ref: { id: "1" } },
        { name: "b", ref: { id: "2" } },
      ]),
    ]);
    expect(drawn(out)).toBe(3);
    expect(out?.kind === "user" ? out.atts?.map((a) => a.uri) : []).toEqual(["blob:c0", "blob:c1", "blob:c2"]);
  });
  it("a block with more pictures than the copy keeps them all", () => {
    keepCopies("req-3", [copy(0)]);
    const [out] = withCopies([
      row("req-3", [
        { name: "a", ref: { id: "1" } },
        { name: "b", ref: { id: "2" } },
      ]),
    ]);
    expect(drawn(out)).toBe(2);
  });
});

const queued = (order: string, text: string, key: string): Block =>
  ({ id: `${order}#q`, order, kind: "queued", role: "user", text, key: blockKeyOf(key), receipt: "delivered" }) as Block;
const taken = (order: string, text: string, extra: Partial<Block> = {}): Block =>
  ({ id: `${order}#0`, order, kind: "text", role: "user", text, receipt: "read", ...extra }) as Block;
const users = (blocks: Block[]): Extract<Row, { kind: "user" }>[] =>
  withCopies(blocksToRows(blocks)).filter((r): r is Extract<Row, { kind: "user" }> => r.kind === "user");

describe("a queued message keeps its picture when the session takes it", () => {
  it("a picture sent into a busy session keeps its thumbnail when the session takes it", () => {
    keepCopies("req-q", [copy(0)]);
    const one = queued("o1", "ONE look", "req-q");
    expect(users([one]).map((r) => r.atts?.length ?? 0)).toEqual([1]);
    const rows = users([one, taken("o2", "ONE look"), queued("o3", "TWO", "req-two"), taken("o4", "TWO")]);
    expect(rows.map((r) => r.text)).toEqual(["ONE look", "TWO"]);
    expect(rows[0]?.atts?.map((a) => a.uri)).toEqual(["blob:c0"]);
    expect(rows[1]?.atts?.length ?? 0).toBe(0);
  });
  it("words a Sylo wrote do not take the key", () => {
    keepCopies("req-s", [copy(0)]);
    const rows = users([queued("o1", "same words", "req-s"), taken("o2", "same words", { by: "sylo" })]);
    expect(rows.map((r) => r.atts?.length ?? 0)).toEqual([0]);
  });
  it("two identical queued messages give their keys in order, once each", () => {
    keepCopies("req-a", [copy(0)]);
    const rows = users([queued("o1", "ok", "req-a"), queued("o2", "ok", "req-b"), taken("o3", "ok"), taken("o4", "ok")]);
    expect(rows.map((r) => r.atts?.length ?? 0)).toEqual([1, 0]);
  });
});
