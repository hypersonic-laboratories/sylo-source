// A session open the host's answer never reaches: a device asking again past `ASK_AGAIN_MS` has the host asked again, and the earlier ask still counts if it answers
// first. Before, the stream sat "opening" until the computer's 90 s lease ended its channel.
import { describe, expect, it } from "vitest";
import { dataBlock } from "./remote-fake-host.ts";
import { ASK_AGAIN_MS } from "./remote-stream.ts";
import { type FakeClient, Rig, SESSION } from "./remote-stream-rig.ts";

const blocks = (count: number, from = 1) => Array.from({ length: count }, (_, index) => dataBlock(from + index, `FIXTURE-WORDS ${from + index}`));
const sessionOpens = (rig: Rig) => rig.toHost.filter((frame) => frame.type === "data_open" && frame.kind === "session");
const arrived = (client: FakeClient, chan: number): string[] =>
  client.framesOf("data_blocks", chan).flatMap((frame) => (frame.blocks as { id: string }[]).map((block) => block.id));

/** What the app does when its open is unanswered: closes its channel and opens a new one. */
function askAgain(rig: Rig, client: FakeClient, from: number, to: number): void {
  rig.send(client, { type: "data_close", chan: from });
  rig.open(client, to);
}

describe("an unanswered session open", () => {
  it("asks the host again when the device does past ASK_AGAIN_MS, and paints from that answer", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(5));
    const phone = rig.client();
    rig.lose = 1;
    rig.open(phone, 1);
    await rig.settle();
    expect(arrived(phone, 1)).toHaveLength(0);

    rig.clock += ASK_AGAIN_MS;
    askAgain(rig, phone, 1, 2);
    await rig.settle();
    expect(sessionOpens(rig)).toHaveLength(2);
    expect(arrived(phone, 2)).toHaveLength(5);
    expect(rig.view(phone, 2).ok).toBe(true);
  });

  it("joins the open on its way when the device asks again sooner", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(3));
    const phone = rig.client();
    rig.hold = true;
    rig.open(phone, 1);
    rig.clock += ASK_AGAIN_MS - 1;
    askAgain(rig, phone, 1, 2);
    await rig.settle();
    expect(sessionOpens(rig)).toHaveLength(1);
    rig.release();
    expect(arrived(phone, 2)).toHaveLength(3);
  });

  it("takes the earlier ask's answer when it comes first, and closes the later channel", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(4));
    const phone = rig.client();
    rig.hold = true;
    rig.open(phone, 1);
    await rig.settle();
    rig.hold = false;
    rig.lose = 1;
    rig.clock += ASK_AGAIN_MS;
    askAgain(rig, phone, 1, 2);
    await rig.settle();
    const [first, second] = sessionOpens(rig);
    expect(second).toBeDefined();
    expect(second?.since).toEqual(first?.since);

    // only the slow earlier answer comes: it serves the stream
    rig.release();
    await rig.settle();
    expect(arrived(phone, 2)).toHaveLength(4);
    expect(rig.toHost.some((frame) => frame.type === "data_close" && frame.chan === second?.chan)).toBe(true);

    // the stream lives on the earlier channel: a pushed block reaches the device once
    rig.push(rig.host.append(SESSION, ...blocks(1, 5)));
    await rig.settle();
    expect(arrived(phone, 2)).toHaveLength(5);
    expect(new Set(arrived(phone, 2)).size).toBe(5);
  });

  it("keeps at most one earlier ask, and lets it go when the later one answers", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2));
    const phone = rig.client();
    rig.lose = 3;
    rig.open(phone, 1);
    for (const chan of [2, 3]) {
      rig.clock += ASK_AGAIN_MS;
      askAgain(rig, phone, chan - 1, chan);
    }
    await rig.settle();
    const opens = sessionOpens(rig);
    expect(opens).toHaveLength(3);
    // the first ask was closed when the third was made
    expect(rig.toHost.some((frame) => frame.type === "data_close" && frame.chan === opens[0]?.chan)).toBe(true);

    rig.clock += ASK_AGAIN_MS;
    askAgain(rig, phone, 3, 4);
    await rig.settle();
    expect(arrived(phone, 4)).toHaveLength(2);
    // the answered ask closed the unanswered one before it
    expect(rig.toHost.some((frame) => frame.type === "data_close" && frame.chan === opens[2]?.chan)).toBe(true);
  });
  it("falls back to the earlier ask when the host refuses the later one", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(3));
    const phone = rig.client();
    rig.hold = true;
    rig.open(phone, 1);
    await rig.settle();
    rig.hold = false;
    rig.lose = 1;
    rig.clock += ASK_AGAIN_MS;
    askAgain(rig, phone, 1, 2);
    await rig.settle();
    const second = sessionOpens(rig)[1];
    expect(second).toBeDefined();

    rig.deliver([{ type: "data_refused", chan: second?.chan as number, code: "busy" }]);
    expect(phone.framesOf("data_refused", 2)).toHaveLength(0);

    // the slow earlier answer still serves the device
    rig.release();
    await rig.settle();
    expect(arrived(phone, 2)).toHaveLength(3);
  });
});
