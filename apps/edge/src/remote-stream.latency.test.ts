// The data plane's speed (the latency guard of the remote-v2 spec) against a scripted host 80 ms one way and 20 ms to answer an open: a cached open asks the host nothing, a pushed
// block reaches a device in about one way, sessions open side by side, and a picture is a few binary parts and one wait.
import { describe, expect, it } from "vitest";
import { dataBlock, pictureBlock } from "./remote-fake-host.ts";
import { HOST, Rig, SESSION } from "./remote-stream-rig.ts";

const ONE_WAY = 80;
const OP = 20;
const text = (count: number, from = 1) => Array.from({ length: count }, (_, index) => dataBlock(from + index, `line ${from + index}`));
const sessionId = (index: number) => `${String(index).repeat(8)}-2222-4222-8222-222222222222`;

async function until(check: () => boolean, limitMs = 3000): Promise<number> {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > limitMs) {
      throw new Error("not in time");
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  return performance.now() - start;
}

describe("latency against a host 80 ms away", () => {
  it("answers a cached open from memory, and an uncached one in one round trip", async () => {
    const rig = new Rig({ oneWayMs: ONE_WAY, opMs: OP });
    rig.host.session(SESSION, text(30));
    const first = rig.client();
    rig.open(first, 1);
    const cold = await until(() => rig.view(first, 1).ids.length === 30);
    expect(cold).toBeLessThan(2 * ONE_WAY + OP + 100);
    expect(rig.toHost.filter((frame) => frame.type === "data_open")).toHaveLength(1);

    const second = rig.client();
    const before = rig.toHost.length;
    const asked = performance.now();
    rig.open(second, 1, { have: { epoch: 1, seq: 25 } });
    // Painted from the ring in the same turn: no round trip to the host at all.
    expect(rig.view(second, 1).ids).toHaveLength(5);
    expect(performance.now() - asked).toBeLessThan(ONE_WAY);
    expect(rig.toHost.length - before).toBeLessThanOrEqual(1);
  });

  it("brings an appended block to a watching socket within twice the one-way delay and 100 ms", async () => {
    const rig = new Rig({ oneWayMs: ONE_WAY, opMs: OP });
    rig.host.session(SESSION, text(3));
    const client = rig.client();
    rig.open(client, 1);
    await until(() => rig.view(client, 1).ids.length === 3);
    const pushed = performance.now();
    rig.push(rig.host.append(SESSION, dataBlock(4, "new line")));
    const took = await until(() => rig.view(client, 1).ids.length === 4);
    expect(performance.now() - pushed).toBeLessThan(2 * ONE_WAY + 100);
    expect(took).toBeGreaterThanOrEqual(ONE_WAY - 10);
  });

  it("opens three sessions at once in no more than 1.3 times the time of one", async () => {
    const one = new Rig({ oneWayMs: ONE_WAY, opMs: OP });
    one.host.session(sessionId(1), text(40));
    const alone = one.client();
    const startOne = performance.now();
    one.open(alone, 1, { session: sessionId(1) });
    await until(() => one.view(alone, 1).ids.length === 40);
    const single = performance.now() - startOne;

    const three = new Rig({ oneWayMs: ONE_WAY, opMs: OP });
    for (const index of [1, 2, 3]) {
      three.host.session(sessionId(index), text(40));
    }
    const device = three.client();
    const startThree = performance.now();
    for (const index of [1, 2, 3]) {
      three.open(device, index, { session: sessionId(index) });
    }
    await until(() => [1, 2, 3].every((chan) => three.view(device, chan).ids.length === 40));
    expect(performance.now() - startThree).toBeLessThanOrEqual(single * 1.3 + 15);
  });

  it("brings a 1 MB picture in at most two parts and under a second, with no base64", async () => {
    const rig = new Rig({ oneWayMs: ONE_WAY, opMs: OP });
    const bytes = new Uint8Array(1_000_000).fill(7);
    rig.host.session(SESSION, [pictureBlock(1, "pic.1.0.0", bytes.byteLength)]).blob(SESSION, "pic.1.0.0", bytes);
    const device = rig.client();
    const start = performance.now();
    rig.send(device, { type: "data_open", chan: 2, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "pic.1.0.0" });
    await until(() => device.framesOf("data_end", 2).length === 1);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(device.binary.length).toBeLessThanOrEqual(2);
    expect(device.binary.reduce((sum, part) => sum + part.byteLength - 12, 0)).toBe(1_000_000);
    expect(rig.toHost.filter((frame) => frame.type === "data_open")).toHaveLength(1);
  });

  it("takes 2,000 frames in a minute from the host without closing or refusing anything", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, text(1));
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    for (let index = 0; index < 2000; index++) {
      rig.deliver(rig.host.append(SESSION, dataBlock(10 + index, "x")));
    }
    expect(client.readyState).toBe(1);
    expect(rig.view(client, 1).ids).toHaveLength(2001);
    expect(client.framesOf("data_refused")).toHaveLength(0);
  });
});
