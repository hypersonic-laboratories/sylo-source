// The data plane's relay (`remote-stream.ts`) in workerd: one host stream for every viewer, a ring for late joiners, the sealed record as the only storage write, hibernation from
// the sockets' attachments, and a host that can only address its own channels.
import { describe, expect, it } from "vitest";
import { dataBlock, dataPartMessage, pictureBlock } from "./remote-fake-host.ts";
import { SAVE_EVERY_MS } from "./remote-stream.ts";
import { type FakeClient, HOST, Rig, SESSION } from "./remote-stream-rig.ts";

const TEXT = "FIXTURE-WORDS-OF-THE-PERSON";
const blocks = (count: number, from = 1) => Array.from({ length: count }, (_, index) => dataBlock(from + index, `${TEXT} ${from + index}`));

/** The seqs of the blocks a viewer's data_blocks frames carried, in order of arrival. */
function arrived(client: FakeClient, chan: number): string[] {
  return client.framesOf("data_blocks", chan).flatMap((frame) => (frame.blocks as { id: string }[]).map((block) => block.id));
}

describe("one host stream for every viewer", () => {
  it("opens the session on the host once for two viewers, and gives both every pushed block", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(5), "A title");
    const phone = rig.client();
    const desktop = rig.client();
    rig.open(phone, 1);
    await rig.settle();
    rig.open(desktop, 7);
    await rig.settle();
    expect(rig.toHost.filter((frame) => frame.type === "data_open" && frame.kind === "session")).toHaveLength(1);
    expect(arrived(phone, 1)).toEqual(arrived(desktop, 7));
    expect(arrived(desktop, 7)).toHaveLength(5);

    rig.push(rig.host.append(SESSION, ...blocks(3, 6)));
    await rig.settle();
    expect(arrived(phone, 1)).toHaveLength(8);
    expect(arrived(desktop, 7)).toEqual(arrived(phone, 1));
    // The same text, with only the channel number changed, goes to each viewer.
    const one = phone.sent.at(-1) as string;
    const two = desktop.sent.at(-1) as string;
    expect(one.replace('"chan":1,', '"chan":0,')).toBe(two.replace('"chan":7,', '"chan":0,'));
  });

  it("answers a second viewer from the ring, with no round trip to the host", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(5));
    const first = rig.client();
    rig.open(first, 1);
    await rig.settle();
    const opens = rig.toHost.length;
    const second = rig.client();
    rig.open(second, 2, { have: { epoch: 1, seq: 3 } });
    expect(rig.toHost).toHaveLength(opens);
    // Synchronously: only what is above its position.
    const view = rig.view(second, 2);
    expect(view.ok).toBe(true);
    expect(view.ids).toHaveLength(2);
    expect(view.resets).toBe(0);
  });

  it("asks the host again from a device's own position when the ring does not reach back to it", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(5));
    const first = rig.client();
    rig.open(first, 1, { have: { epoch: 1, seq: 4 } });
    await rig.settle();
    const late = rig.client();
    rig.open(late, 2, { have: { epoch: 1, seq: 1 } });
    await rig.settle();
    const reopen = rig.toHost.filter((frame) => frame.type === "data_open").at(-1);
    expect(reopen?.since).toEqual({ epoch: 1, seq: 1 });
    expect(rig.view(late, 2).ids).toHaveLength(4);
  });

  it("refuses a read the desk refuses, a host without the plane, and a channel in use", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(1));
    const client = rig.client();
    rig.refusal = "offline";
    rig.open(client, 1);
    expect(rig.view(client, 1).refused).toBe("offline");
    rig.refusal = undefined;
    rig.kinds = undefined;
    rig.open(client, 2);
    expect(rig.view(client, 2).refused).toBe("unsupported");
    rig.kinds = ["session"];
    rig.open(client, 3);
    rig.open(client, 3);
    await rig.settle();
    expect(client.framesOf("data_refused", 3).map((frame) => frame.code)).toEqual(["invalid_args"]);
    expect(rig.view(client, 1).blocks.size).toBe(0);
  });

  it("closes the host's channel a while after the last viewer, and not at once", async () => {
    const rig = new Rig({ closeAfterMs: 40 });
    rig.host.session(SESSION, blocks(2));
    const one = rig.client();
    const two = rig.client();
    rig.open(one, 1);
    rig.open(two, 2);
    await rig.settle();
    rig.send(one, { type: "data_close", chan: 1 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(rig.toHost.filter((frame) => frame.type === "data_close")).toHaveLength(0);
    rig.send(two, { type: "data_close", chan: 2 });
    expect(rig.toHost.filter((frame) => frame.type === "data_close")).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(rig.toHost.filter((frame) => frame.type === "data_close")).toHaveLength(1);
    expect(rig.stream.held().streams).toBe(0);
  });

  it("a viewer back inside the wait keeps the host's channel", async () => {
    const rig = new Rig({ closeAfterMs: 40 });
    rig.host.session(SESSION, blocks(2));
    const one = rig.client();
    rig.open(one, 1);
    await rig.settle();
    rig.send(one, { type: "data_close", chan: 1 });
    rig.open(one, 2);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(rig.toHost.filter((frame) => frame.type === "data_close")).toHaveLength(0);
    expect(rig.toHost.filter((frame) => frame.type === "data_open")).toHaveLength(1);
  });
});

describe("the sealed record is the only storage write", () => {
  it("writes at most once for 1000 deltas, sealed, with none of the words in it", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2), "Project notes");
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    rig.writes.length = 0;
    for (let index = 0; index < 1000; index++) {
      rig.deliver(rig.host.append(SESSION, dataBlock(100 + index, `${TEXT} ${index}`)));
      rig.clock += 10;
    }
    await rig.settle();
    expect(rig.writes.length).toBeLessThanOrEqual(1);
    for (const { key, value } of rig.writes) {
      expect(key).toBe(`remote.stream.${HOST}`);
      const text = new TextDecoder("latin1").decode(value as Uint8Array);
      expect(text.startsWith("SEAL")).toBe(true);
      expect(text).not.toContain(TEXT);
    }
    for (const plaintext of rig.sealer.plaintexts) {
      expect(plaintext).not.toContain(TEXT);
    }
    expect(rig.sealer.contexts.every((ctx) => ctx.use === "record" && ctx.scope === "core" && ctx.kind === "remote-runs" && ctx.id === `stream:${HOST}`)).toBe(
      true,
    );
    expect(arrived(client, 1)).toHaveLength(1002);
  });

  it("writes again after 30 seconds, and once more when the last viewer leaves", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2));
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    rig.deliver(rig.host.append(SESSION, dataBlock(10, "a")));
    expect(rig.writes).toHaveLength(1);
    rig.clock += SAVE_EVERY_MS + 1;
    rig.deliver(rig.host.append(SESSION, dataBlock(11, "b")));
    expect(rig.writes).toHaveLength(2);
    rig.deliver(rig.host.append(SESSION, dataBlock(12, "c")));
    // A leave right after a write waits out the floor: opening and closing in a loop makes no write each time.
    rig.send(client, { type: "data_close", chan: 1 });
    expect(rig.writes).toHaveLength(2);
    rig.clock += 6_000;
    rig.open(client, 2);
    rig.deliver(rig.host.append(SESSION, dataBlock(13, "d")));
    rig.send(client, { type: "data_close", chan: 2 });
    expect(rig.writes).toHaveLength(3);
  });

  it("writes nothing while no keys are held, and then writes what it kept", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2));
    const client = rig.client();
    rig.keys = false;
    rig.open(client, 1);
    await rig.settle();
    rig.deliver(rig.host.append(SESSION, dataBlock(10, TEXT)));
    rig.clock += SAVE_EVERY_MS + 1;
    rig.deliver(rig.host.append(SESSION, dataBlock(11, TEXT)));
    rig.send(client, { type: "data_close", chan: 1 });
    expect(rig.writes).toHaveLength(0);
    // The stream went on all the while.
    expect(arrived(client, 1)).toHaveLength(4);
  });

  it("lists a computer that is away from its sealed record", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2), "Kept title");
    const first = rig.client();
    rig.send(first, { type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await rig.settle();
    rig.send(first, { type: "data_close", chan: 1 });
    expect(rig.writes).toHaveLength(1);
    // A new object, the computer away, and a device that was never told.
    rig.evict();
    rig.refusal = "offline";
    const cold = rig.client();
    rig.send(cold, { type: "data_open", chan: 4, kind: "remote_list", hostId: HOST });
    const sessions = cold.framesOf("data_sessions", 4)[0] as { full?: boolean; upserts: { title: string; hostId: string }[] } | undefined;
    expect(sessions?.full).toBe(true);
    expect(sessions?.upserts.map((entry) => [entry.title, entry.hostId])).toEqual([["Kept title", HOST]]);
  });
});

describe("the computer and folder of a listed session", () => {
  it("is held from the list the data plane carries, and none for a session it does not list", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(1), "Listed");
    rig.send(rig.client(), { type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await rig.settle();
    expect(rig.stream.sessionOf(SESSION)).toEqual({ hostId: HOST, folder: "/work/project" });
    expect(rig.stream.sessionOf("22222222-2222-4222-8222-222222222222")).toBeUndefined();
  });
});

describe("a large frame and the ring", () => {
  it("passes a 700 KiB data frame to every viewer whole", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(1));
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    const big = dataBlock(50, "x".repeat(700 * 1024));
    rig.deliver(rig.host.append(SESSION, big));
    const frame = client.framesOf("data_blocks", 1).at(-1) as { blocks: { text: string }[] };
    expect(frame.blocks[0]?.text.length).toBe(700 * 1024);
  });

  it("keeps at most 1500 blocks and 2 MiB in a stream's ring, and a late joiner past them gets a reset", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, []);
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    for (let index = 0; index < 20; index++) {
      rig.deliver(rig.host.append(SESSION, ...blocks(100, 1 + index * 100)));
    }
    const late = rig.client();
    rig.open(late, 2, { have: { epoch: 1, seq: 10 } });
    await rig.settle();
    const view = rig.view(late, 2);
    expect(view.ids.length).toBeLessThanOrEqual(1500);
    expect(view.ids.at(-1)).toBe(rig.host.blocksOf(SESSION).at(-1)?.id);
  });
});

describe("hibernation", () => {
  it("restores each socket's channels from its attachment, content-free, and carries on", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(3));
    const client = rig.client();
    rig.open(client, 5);
    await rig.settle();
    const kept = JSON.stringify(client.deserializeAttachment());
    expect(kept).not.toContain(TEXT);
    expect(kept).toContain(SESSION);
    rig.evict();
    expect(rig.stream.held().streams).toBe(1);
    rig.push(rig.host.append(SESSION, ...blocks(2, 4)));
    await rig.settle();
    const ids = arrived(client, 5);
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
  });

  it("closes, on the host, a channel nobody here holds", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(3));
    const client = rig.client();
    rig.open(client, 5);
    await rig.settle();
    client.close();
    rig.evict();
    rig.push(rig.host.append(SESSION, dataBlock(9, "after")));
    await rig.settle();
    expect(rig.toHost.at(-1)).toMatchObject({ type: "data_close" });
  });

  it("keeps eight channels in an attachment and refuses a ninth as busy", async () => {
    const rig = new Rig();
    for (let index = 0; index < 9; index++) {
      rig.host.session(`${String(index).repeat(8)}-1111-4111-8111-111111111111`, blocks(1));
    }
    const client = rig.client();
    for (let index = 0; index < 9; index++) {
      rig.send(client, {
        type: "data_open",
        chan: index + 1,
        kind: "remote_session",
        hostId: HOST,
        session: `${String(index).repeat(8)}-1111-4111-8111-111111111111`,
      });
    }
    await rig.settle();
    expect(client.framesOf("data_refused", 9).map((frame) => frame.code)).toEqual(["busy"]);
    // the refusal is told in the log by its code alone: a device that shows "couldn't read" is told apart from one the computer refused
    expect(rig.logs.filter((entry) => entry.event === "remote.stream.refused")).toEqual([{ event: "remote.stream.refused", fields: { code: "busy" } }]);
  });
});

describe("a host reaches only its own channels", () => {
  it("drops a frame a host sends on a channel number that belongs to another host", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2));
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    const mine = rig.toHost.find((frame) => frame.type === "data_open")?.chan as number;
    const before = client.sent.length;
    rig.stream.host("host-two", { type: "data_blocks", chan: mine, epoch: 1, seq: 99, blocks: [dataBlock(99, "from another computer")] });
    expect(client.sent).toHaveLength(before);
  });

  it("does not adopt a channel a host announces for a session nobody watches on it", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2));
    const client = rig.client();
    rig.open(client, 1);
    await rig.settle();
    rig.toHost.length = 0;
    rig.stream.hostLinked("host-two", [{ chan: 9, session: SESSION, epoch: 1, seq: 2 }]);
    expect(rig.toHost).toEqual([{ type: "data_close", chan: 9, v: 1 }]);
  });

  it("two objects in one isolate stay isolated", async () => {
    const a = new Rig();
    const b = new Rig();
    a.host.session(SESSION, blocks(2));
    b.host.session(SESSION, [dataBlock(1, "B-ONLY")]);
    const watcher = a.client();
    a.open(watcher, 1);
    await a.settle();
    b.open(b.client(), 1);
    await b.settle();
    b.deliver(b.host.append(SESSION, dataBlock(2, "B-ONLY-TOO")));
    expect(JSON.stringify(watcher.frames)).not.toContain("B-ONLY");
    expect(a.stream.held().streams).toBe(1);
  });
});

describe("pages, pictures and credit", () => {
  it("relays a page to the asking device only, re-keyed, then its end", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(20));
    const asker = rig.client();
    const other = rig.client();
    rig.open(other, 1);
    await rig.settle();
    rig.send(asker, { type: "data_open", chan: 3, kind: "remote_page", hostId: HOST, session: SESSION, before: "b00000010", limit: 5 });
    await rig.settle();
    expect(asker.framesOf("data_ok", 3)).toHaveLength(1);
    expect(asker.framesOf("data_blocks", 3).flatMap((frame) => (frame.blocks as { id: string }[]).map((block) => block.id))).toEqual([
      "b00000005",
      "b00000006",
      "b00000007",
      "b00000008",
      "b00000009",
    ]);
    expect(asker.framesOf("data_end", 3)).toHaveLength(1);
    expect(other.framesOf("data_blocks", 3)).toHaveLength(0);
  });

  it("relays a blob's parts as binary to the asker with its header re-keyed, and forwards credit", async () => {
    const rig = new Rig();
    const bytes = new Uint8Array(2_000_000);
    for (let index = 0; index < bytes.length; index++) {
      bytes[index] = index % 251;
    }
    rig.host.session(SESSION, [pictureBlock(1, "ref.1.0.0", bytes.byteLength)]).blob(SESSION, "ref.1.0.0", bytes);
    const asker = rig.client();
    rig.send(asker, { type: "data_open", chan: 8, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "ref.1.0.0", credit: 100000 });
    rig.send(asker, { type: "data_credit", chan: 8, bytes: 4_000_000 });
    await rig.settle();
    expect(rig.toHost.find((frame) => frame.type === "data_credit")).toMatchObject({ bytes: 4_000_000 });
    expect(asker.framesOf("data_ok", 8)[0]).toMatchObject({ bytes: 2_000_000 });
    expect(asker.binary).toHaveLength(3);
    const view = new DataView(asker.binary[0] as ArrayBuffer);
    expect(view.getUint32(4)).toBe(8);
    const rebuilt = new Uint8Array(asker.binary.reduce((sum, part) => sum + part.byteLength - 12, 0));
    let at = 0;
    for (const part of asker.binary) {
      rebuilt.set(new Uint8Array(part, 12), at);
      at += part.byteLength - 12;
    }
    expect(rebuilt.byteLength).toBe(bytes.byteLength);
    expect(rebuilt.every((byte, index) => byte === bytes[index])).toBe(true);
    // No text frame carries the picture: nothing is base64.
    expect(JSON.stringify(asker.frames)).not.toMatch(/[A-Za-z0-9+/]{200}/);
    expect(asker.framesOf("data_end", 8)).toHaveLength(1);
  });

  it("drops a part for a channel nobody holds and tells the host", async () => {
    const rig = new Rig();
    const client = rig.client();
    rig.deliver([dataPartMessage(4242, 1, true, new Uint8Array(10))]);
    expect(client.binary).toHaveLength(0);
    expect(rig.toHost.at(-1)).toMatchObject({ type: "data_close", chan: 4242 });
  });

  it("lists sessions, fills the host id, and fans a delta to every list viewer", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(2), "Alpha");
    const one = rig.client();
    const two = rig.client();
    rig.send(one, { type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    rig.send(two, { type: "data_open", chan: 2, kind: "remote_list", hostId: HOST });
    await rig.settle();
    expect(rig.toHost.filter((frame) => frame.kind === "list")).toHaveLength(1);
    rig.deliver(rig.host.listChange(SESSION));
    const delta = two.framesOf("data_sessions", 2).at(-1) as { upserts: { hostId: string }[] };
    expect(delta.upserts[0]?.hostId).toBe(HOST);
    expect(one.framesOf("data_sessions", 1).length).toBe(two.framesOf("data_sessions", 2).length);
  });
});

describe("a list after the computer's link went and came back", () => {
  it("is asked of the computer again for a device that opens it after the relink, so a session started since is in it", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(1), "Alpha");
    const first = rig.client();
    rig.send(first, { type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await rig.settle();
    // The last viewer leaves, then the computer's link drops and returns with nobody looking at the list.
    rig.send(first, { type: "data_close", chan: 1 });
    rig.dropLink();
    rig.host.session("22222222-2222-4222-8222-222222222222", blocks(1), "Beta");
    rig.relink();
    const opens = rig.toHost.filter((frame) => frame.kind === "list").length;
    const later = rig.client();
    rig.send(later, { type: "data_open", chan: 3, kind: "remote_list", hostId: HOST });
    await rig.settle();
    expect(rig.toHost.filter((frame) => frame.kind === "list")).toHaveLength(opens + 1);
    const last = later.framesOf("data_sessions", 3).at(-1) as { upserts: { title: string }[] };
    expect(last.upserts.map((entry) => entry.title).sort()).toEqual(["Alpha", "Beta"]);
  });
});

describe("what a companion may read, and a list after a wake", () => {
  it("refuses a path ref to a socket that may not read paths, and still gives it a block's ref", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, [pictureBlock(1, "ref.1.0.0", 10)]).blob(SESSION, "ref.1.0.0", new Uint8Array(10));
    const companion = rig.client();
    rig.paths = false;
    rig.send(companion, { type: "data_open", chan: 3, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "path:/Users/example/notes.txt" });
    await rig.settle();
    expect(companion.framesOf("data_refused", 3).map((frame) => frame.code)).toEqual(["denied"]);
    expect(rig.toHost.some((frame) => frame.kind === "blob")).toBe(false);
    rig.send(companion, { type: "data_open", chan: 4, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "ref.1.0.0" });
    await rig.settle();
    expect(companion.framesOf("data_ok", 4)).toHaveLength(1);
    // A full device takes the same path ref to the host.
    rig.paths = true;
    rig.send(companion, { type: "data_open", chan: 5, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "path:/Users/example/notes.txt" });
    await rig.settle();
    expect(companion.framesOf("data_refused", 5).map((frame) => frame.code)).not.toContain("denied");
    expect(rig.toHost.filter((frame) => frame.kind === "blob")).toHaveLength(2);
  });

  it("asks the computer for the whole list when a delta is the first thing after a wake, and seals the whole", async () => {
    const rig = new Rig();
    rig.host.session(SESSION, blocks(1), "Alpha");
    rig.host.session("22222222-2222-4222-8222-222222222222", blocks(1), "Beta");
    const device = rig.client();
    rig.send(device, { type: "data_open", chan: 1, kind: "remote_list", hostId: HOST });
    await rig.settle();
    rig.evict();
    const opens = rig.toHost.filter((frame) => frame.kind === "list").length;
    rig.deliver(rig.host.listChange(SESSION));
    await rig.settle();
    expect(rig.toHost.filter((frame) => frame.kind === "list")).toHaveLength(opens + 1);
    const last = device.framesOf("data_sessions", 1).at(-1) as { full?: boolean; upserts: { title: string }[] };
    expect(last.full).toBe(true);
    expect(last.upserts.map((entry) => entry.title).sort()).toEqual(["Alpha", "Beta"]);
    // The record written when the device leaves holds both, and a computer that is away lists both from it.
    rig.send(device, { type: "data_close", chan: 1 });
    rig.evict();
    rig.refusal = "offline";
    const cold = rig.client();
    rig.send(cold, { type: "data_open", chan: 4, kind: "remote_list", hostId: HOST });
    const sessions = cold.framesOf("data_sessions", 4)[0] as { upserts: { title: string }[] };
    expect(sessions.upserts.map((entry) => entry.title).sort()).toEqual(["Alpha", "Beta"]);
  });

  it("ends a blob that lived on a host connection that was replaced", async () => {
    const rig = new Rig();
    const bytes = new Uint8Array(2_000_000);
    rig.host.session(SESSION, [pictureBlock(1, "ref.1.0.0", bytes.byteLength)]).blob(SESSION, "ref.1.0.0", bytes);
    const asker = rig.client();
    rig.send(asker, { type: "data_open", chan: 8, kind: "remote_blob", hostId: HOST, session: SESSION, ref: "ref.1.0.0", credit: 1000 });
    expect(asker.framesOf("data_end", 8)).toHaveLength(0);
    rig.stream.hostLinked(HOST, []);
    expect(asker.framesOf("data_refused", 8).map((frame) => frame.code)).toEqual(["offline"]);
  });
});

describe("a refusal by the host", () => {
  it("is logged with the kind and the code alone when it is relayed to the viewers", async () => {
    const rig = new Rig();
    const phone = rig.client();
    rig.open(phone, 1);
    await rig.settle();
    const opened = rig.toHost.find((frame) => frame.type === "data_open" && frame.kind === "session");
    rig.stream.host(HOST, { type: "data_refused", chan: opened?.chan as number, code: "not_found" });
    expect(phone.framesOf("data_refused", 1).map((frame) => frame.code)).toEqual(["not_found"]);
    rig.send(phone, { type: "data_open", chan: 3, kind: "remote_page", hostId: HOST, session: SESSION, before: "b00000010", limit: 5 });
    const page = rig.toHost.find((frame) => frame.type === "data_open" && frame.kind === "page");
    rig.stream.host(HOST, { type: "data_refused", chan: page?.chan as number, code: "denied" });
    const logged = rig.logs.filter((entry) => entry.event === "remote.stream.host_refused");
    expect(logged.map((entry) => entry.fields)).toEqual([
      { kind: "session", code: "not_found" },
      { kind: "page", code: "denied" },
    ]);
    expect(JSON.stringify(logged)).not.toContain(SESSION);
  });
});
