// What a device is sent of the data plane follows the capabilities it said (`data_receipts`, change `changes/data_receipts.md`): the relay keeps one ring of blocks for every
// viewer, with their receipts, and writes each device only what its own connection can read.
import { describe, expect, it } from "vitest";
import { dataBlock } from "./remote-fake-host.ts";
import { type FakeClient, Rig, SESSION } from "./remote-stream-rig.ts";

const mine = { ...dataBlock(1, "Run the tests please", "user"), by: "person", key: "k-1", receipt: "delivered" } as const;
const seen = (client: FakeClient, chan: number) => client.framesOf("data_blocks", chan).flatMap((frame) => frame.blocks as { id: string; receipt?: string }[]);

describe("a block of the person's own words and its receipt", () => {
  it("reaches a device that said data_receipts with the receipt, and one that did not without it, from the one stream", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, [mine as never]);
    const modern = rig.client();
    const older = rig.client();
    older.speech = { receipts: false, whole: false, first: false };
    rig.open(modern, 1);
    await rig.settle();
    rig.open(older, 2);
    await rig.settle();
    expect(seen(modern, 1)).toEqual([expect.objectContaining({ id: mine.id, receipt: "delivered" })]);
    expect(seen(older, 2)).toEqual([expect.objectContaining({ id: mine.id })]);
    expect(seen(older, 2)[0]).not.toHaveProperty("receipt");
    expect(rig.toHost.filter((frame) => frame.type === "data_open" && frame.kind === "session")).toHaveLength(1);
  });

  it("moves forward as the computer sends the block again, to each device in the form it reads", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, [{ ...mine, receipt: "sent" } as never]);
    const modern = rig.client();
    const older = rig.client();
    older.speech = { receipts: false, whole: true, first: true };
    rig.open(modern, 1);
    rig.open(older, 2);
    await rig.settle();
    rig.push(rig.host.append(SESSION, { ...mine, receipt: "read" } as never));
    await rig.settle();
    expect(seen(modern, 1).map((block) => block.receipt)).toEqual(["sent", "read"]);
    expect(seen(older, 2).every((block) => block.receipt === undefined)).toBe(true);
    expect(seen(older, 2)).toHaveLength(2);
  });
});
