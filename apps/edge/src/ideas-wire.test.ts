// The person's ideas on the wire: the list a device asks for, the same list told to every connection after a change, and the ops, each answered on
// its own connection after the telling. First with the wire alone, then end to end in workerd on a dev user's own Durable Object.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Idea, IdeaRoundState, IdeaStore } from "@sylo/loop/idea-store";
import { IDEAS_MINOR, type IdeaResultFrame, type IdeasFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { IDEAS_WIRE_MAX } from "@sylo/protocol/client/ideas";
import { describe, expect, it } from "vitest";
import { IdeasWire, type IdeasWireHost } from "./ideas-wire.ts";
import { Allowance, NOTE_LISTS_A_MINUTE, NOTE_OPS_A_MINUTE } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { idea } from "./store-contract.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const AT = Date.now();
const kept = (n: number, extra: Partial<Idea> = {}): Idea =>
  idea(n, {
    // a getting-started idea rests on nothing of the person's, so nothing here has to find again
    basis: [{ kind: "start", line: "Getting started" }],
    createdAt: new Date(AT - 60_000 + n).toISOString(),
    expiresAt: new Date(AT + 7 * 86_400_000).toISOString(),
    ...extra,
  });

describe("the wire alone", () => {
  function world(count = 3) {
    const sent: ServerFrame[] = [];
    const live = {
      mail: false as boolean,
      ready: true as boolean,
      locked: false as boolean,
      rekeys: 0,
      failed: [] as unknown[],
      state: undefined as IdeaRoundState | undefined,
    };
    const ideas = Array.from({ length: count }, (_, index) => kept(index + 1));
    const store = {
      list: () => (live.locked ? Promise.reject(new SealedStoreLocked()) : Promise.resolve([...ideas].reverse())),
      state: () => Promise.resolve(live.state),
    } as unknown as IdeaStore;
    const asked: string[] = [];
    const host: IdeasWireHost = {
      ideas: store,
      desk: {
        recheck: () => {
          asked.push("recheck");
          return Promise.resolve(0);
        },
        request: () => {
          asked.push("request");
          return Promise.resolve({ started: false, reason: "fresh" });
        },
        status: () => Promise.resolve({ generating: false, nextAt: AT + 1000 }),
        setState: (id) => Promise.resolve(id === "missing" ? "missing" : "changed"),
        rate: (id) => Promise.resolve(id === "missing" ? "missing" : "changed"),
      },
      marker: () => "store-a",
      now: () => AT,
      mailConnected: () => live.mail,
      ready: () => live.ready,
      ops: new Allowance(NOTE_OPS_A_MINUTE),
      lists: new Allowance(NOTE_LISTS_A_MINUTE),
      serialize: (task) => task(),
      broadcast: (frame) => sent.push(frame),
      sendTo: (_socket, frame) => sent.push(frame),
      rekey: () => {
        live.rekeys += 1;
      },
      failed: (error) => {
        live.failed.push(error);
      },
      log: () => undefined,
    };
    return { wire: new IdeasWire(host), host, sent, live, asked, ideas };
  }

  it("answers a list with the live ideas, the member a screen draws and nothing of the record", async () => {
    const { wire, sent, asked } = world();
    await wire.list({} as WebSocket, "l-1");
    expect(asked).toEqual(["recheck", "request"]);
    const [frame] = sent as [IdeasFrame];
    expect(frame).toMatchObject({ type: "ideas", requestId: "l-1", store: "store-a", generating: false, nextAt: AT + 1000 });
    expect(frame.ideas).toHaveLength(3);
    expect(frame.ideas[0]).not.toHaveProperty("storyKey");
    expect(frame.ideas[0]?.basis[0]).not.toHaveProperty("ref");
    expect(frame.ideas[0]).not.toHaveProperty("state");
    expect(frame.ideas[0]).toMatchObject({ createdAt: expect.any(Number), expiresAt: expect.any(Number) });
  });

  it("shows the email starter only while no email is connected, judged on each list and not on the last round", async () => {
    const { wire, sent, live, ideas } = world(0);
    ideas.push(kept(1, { title: "Connect your email and I'll brief you each morning on what matters", storyKey: "start-email-brief" }), kept(2));
    const titles = async (): Promise<string[]> => {
      sent.length = 0;
      await wire.list({} as WebSocket, "l-1");
      return (sent[0] as IdeasFrame).ideas.map((each) => each.title);
    };
    expect(await titles()).toHaveLength(2);
    live.mail = true;
    expect(await titles()).toEqual([kept(2).title]);
    live.mail = false;
    expect(await titles()).toHaveLength(2);
    // only the starter is hidden: an idea of the person's own that happens to share the key is not
    live.mail = true;
    ideas.push(kept(3, { storyKey: "start-email-brief", basis: [{ kind: "chat", line: "You asked", ref: "c1" }] }));
    expect(await titles()).toContain(kept(3).title);
  });

  it("holds the list to what a frame carries", async () => {
    const { wire, sent } = world(IDEAS_WIRE_MAX + 5);
    await wire.list({} as WebSocket, "l-1");
    expect((sent[0] as IdeasFrame).ideas.length).toBeLessThanOrEqual(IDEAS_WIRE_MAX + 5);
    const bytes = new TextEncoder().encode(JSON.stringify(sent[0])).length;
    expect(bytes).toBeLessThan(131_072);
  });

  it("tells no idea twice by its story key, and keeps every getting-started one", async () => {
    const same = (n: number, title: string) => kept(n, { title, storyKey: "same-thing", basis: [{ kind: "chat", line: "You asked", ref: "c5" }] });
    const { wire, sent, ideas } = world(0);
    ideas.push(same(1, "I can write a short note on how to ask me for a side chat"), same(2, "I can explain what a new side chat is"), kept(3));
    await wire.list({} as WebSocket, "l-1");
    // the store lists the newest first: the one that stands is the first of its key in that order
    expect((sent[0] as IdeasFrame).ideas.map((each) => each.title)).toEqual([kept(3).title, "I can explain what a new side chat is"]);
  });

  it("passes over an idea the wire refuses and tells the rest", async () => {
    const { wire, sent, ideas } = world();
    ideas[0] = { ...ideas[0], title: "I can <script>draft</script>" } as Idea;
    await wire.list({} as WebSocket, "l-1");
    expect((sent[0] as IdeasFrame).ideas).toHaveLength(2);
  });

  it("answers a list without keys with the code alone and asks for a session", async () => {
    const { wire, sent, live, asked } = world();
    live.ready = false;
    await wire.list({} as WebSocket, "l-1");
    expect(sent).toEqual([{ type: "ideas", requestId: "l-1", generating: false, ideas: [], code: "no_keys" }]);
    expect(live.rekeys).toBe(1);
    expect(asked).toEqual([]);
  });

  it("answers a list the store wants keys for with no_keys, and any other failure with refused and a report", async () => {
    const locked = world();
    locked.live.locked = true;
    await locked.wire.list({} as WebSocket, "l-1");
    expect(locked.sent[0]).toMatchObject({ code: "no_keys" });
    expect(locked.live.rekeys).toBe(1);
    const broken = world();
    broken.host.ideas.list = () => Promise.reject(new Error("disk"));
    await new IdeasWire(broken.host).list({} as WebSocket, "l-2");
    expect(broken.sent[0]).toMatchObject({ code: "refused" });
    expect(broken.live.failed).toHaveLength(1);
  });

  it("answers the minute's lists and ops beyond the allowance with busy", async () => {
    const { wire, sent } = world();
    for (let n = 0; n <= NOTE_LISTS_A_MINUTE; n++) {
      await wire.list({} as WebSocket, `l-${n}`);
    }
    expect(sent.at(-1)).toMatchObject({ code: "busy" });
    const ops = world();
    for (let n = 0; n <= NOTE_OPS_A_MINUTE; n++) {
      await ops.wire.rate({} as WebSocket, `o-${n}`, "0".repeat(26), "up");
    }
    expect(ops.sent.at(-1)).toEqual({ type: "idea_result", opId: `o-${NOTE_OPS_A_MINUTE}`, outcome: "refused", code: "busy" });
  });

  it("answers an op done, or not_found for an idea that is not kept, and no_keys without a session", async () => {
    const { wire, sent, live } = world();
    await wire.setState({} as WebSocket, "o-1", "0".repeat(26), "dismissed");
    await wire.rate({} as WebSocket, "o-2", "missing", "down");
    live.ready = false;
    await wire.rate({} as WebSocket, "o-3", "0".repeat(26), "none");
    expect(sent as IdeaResultFrame[]).toEqual([
      { type: "idea_result", opId: "o-1", outcome: "done" },
      { type: "idea_result", opId: "o-2", outcome: "refused", code: "not_found" },
      { type: "idea_result", opId: "o-3", outcome: "refused", code: "no_keys" },
    ]);
    expect(live.rekeys).toBe(1);
  });

  it("tells every connection the list after a change, and nothing while it can't be read", async () => {
    const { wire, sent, live, asked } = world();
    await wire.tell();
    expect(sent).toHaveLength(1);
    expect(asked).toEqual(["recheck"]);
    expect(sent[0]).not.toHaveProperty("requestId");
    live.ready = false;
    await wire.tell();
    expect(sent).toHaveLength(1);
    live.ready = true;
    live.locked = true;
    await wire.tell();
    expect(sent).toHaveLength(1);
    expect(live.failed).toEqual([]);
  });
});

describe("on the wire", () => {
  async function joined(userId: string, minor = IDEAS_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
    return { device, sync: await device.drain() };
  }

  async function keep(userId: string, ...ideas: Idea[]): Promise<void> {
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      for (const each of ideas) {
        await store.ideas.put(each);
      }
    });
  }

  it("lists the live ideas, newest first, and not one that was turned down or has lapsed", async () => {
    const userId = `ideas-list-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, kept(1), kept(2), kept(3, { state: "dismissed" }), kept(4, { expiresAt: new Date(Date.now() - 1000).toISOString() }));
    const { device } = await joined(userId);
    device.send({ type: "ideas_list", requestId: "l-1" });
    const [frame] = (await device.take(1)) as [IdeasFrame];
    expect(frame).toMatchObject({ type: "ideas", requestId: "l-1", generating: false });
    expect(frame.ideas.map((each) => each.title)).toEqual(["I can draft your reply number 2", "I can draft your reply number 1"]);
  });

  it("turns an idea down for every device: the list is told first, then the answer on the sender's connection alone", async () => {
    const userId = `ideas-state-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, kept(1), kept(2));
    const mine = await joined(userId);
    const other = await joined(userId);
    mine.device.send({ type: "idea_state", opId: "s-1", idea: kept(1).id, state: "dismissed" });
    const told = (await mine.device.take(2)) as [IdeasFrame, IdeaResultFrame];
    expect(told[0]).toMatchObject({ type: "ideas", generating: false });
    expect(told[0].requestId).toBeUndefined();
    expect(told[0].ideas.map((each) => each.title)).toEqual(["I can draft your reply number 2"]);
    expect(told[1]).toEqual({ type: "idea_result", opId: "s-1", outcome: "done" });
    const heard = (await other.device.take(1)) as [IdeasFrame];
    expect(heard[0].ideas).toHaveLength(1);
    // Done once: asked again it is done and nothing is told.
    mine.device.send(
      { type: "idea_state", opId: "s-2", idea: kept(1).id, state: "dismissed" },
      { type: "idea_state", opId: "s-3", idea: "0".repeat(26), state: "open" },
    );
    expect(await mine.device.take(2)).toEqual([
      { type: "idea_result", opId: "s-2", outcome: "done" },
      { type: "idea_result", opId: "s-3", outcome: "refused", code: "not_found" },
    ]);
    // Brought back, it is on the list again.
    mine.device.send({ type: "idea_state", opId: "s-4", idea: kept(1).id, state: "open" });
    const back = (await mine.device.take(2)) as [IdeasFrame, IdeaResultFrame];
    expect(back[0].ideas).toHaveLength(2);
    expect(back[1]).toMatchObject({ outcome: "done" });
  });

  it("keeps a thumb on the idea and tells it", async () => {
    const userId = `ideas-rate-${crypto.randomUUID()}`;
    await joined(userId);
    await keep(userId, kept(1));
    const { device } = await joined(userId);
    device.send({ type: "idea_rate", opId: "r-1", idea: kept(1).id, rating: "up" });
    const [list, result] = (await device.take(2)) as [IdeasFrame, IdeaResultFrame];
    expect(list.ideas[0]).toMatchObject({ rating: "up" });
    expect(result).toMatchObject({ outcome: "done" });
    device.send({ type: "idea_rate", opId: "r-2", idea: kept(1).id, rating: "none" });
    const [cleared] = (await device.take(2)) as [IdeasFrame];
    expect(cleared.ideas[0]).not.toHaveProperty("rating");
  });

  it("is not for a device of an earlier minor: it gets no ideas and its ideas frames are refused", async () => {
    const userId = `ideas-old-${crypto.randomUUID()}`;
    const { device, sync } = await joined(userId, IDEAS_MINOR - 1);
    expect(sync.some((frame) => frame.type === "ideas")).toBe(false);
    device.sendText(JSON.stringify({ type: "ideas_list", requestId: "l-1" }));
    const refused = await device.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error" });
  });
});
