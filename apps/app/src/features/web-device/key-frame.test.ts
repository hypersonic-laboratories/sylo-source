import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeKeyPage } from "./fake-key-page.ts";
import { KeyFrameClient, TOUCH_EVERY_MS } from "./key-frame.ts";

const ORIGIN = STAGING_KEY_PAGE;

function setup(
  state: "empty" | "locked" | "unlocked" | "joining" = "empty",
  script: ConstructorParameters<typeof FakeKeyPage>[0]["script"] = {},
  held = false,
) {
  const page = new FakeKeyPage({ origin: ORIGIN, state, script });
  const clock = { now: 1_000_000 };
  const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub, heldRun: () => held, now: () => clock.now });
  client.attach(page.window);
  return { page, client, clock };
}

describe("the key page's client", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks the ops of the protocol with exactly their members, and reads the state back", async () => {
    const { page, client } = setup("locked");
    expect(await client.status()).toEqual({ ok: true, state: "locked" });
    await client.unlock();
    await client.lock();
    await client.cancel();
    await client.retire();
    expect(await client.join("Chrome on macOS")).toEqual({ ok: true, state: "locked" });
    expect(page.received.map((request) => Object.keys(request).sort().join(","))).toEqual([
      "id,op,v",
      "id,op,v",
      "id,op,v",
      "id,op,v",
      "id,op,v",
      "id,label,op,v",
    ]);
    expect(page.received.map((request) => request.op)).toEqual(["status", "unlock", "lock", "cancel", "retire", "join"]);
    expect(page.received.every((request) => request.v === 1)).toBe(true);
  });

  // client protocol rule 1176: the chat ops, whose answers carry what the key page opened or made, as plain values (core/chats/web-chats.ts reads them)
  it("asks a chat op with exactly its members, and keeps nothing of its answer but plain values", async () => {
    const { page, client } = setup("unlocked", { talk_open: "hold" });
    const asked = client.chats("talk_open", { talk: { rotations: 0, n: 1 }, items: [{ kind: "key_set", chat: "d.x", epoch: 1, set: "AA", card: "AA" }] });
    const [request] = page.received;
    expect(Object.keys(request ?? {}).sort()).toEqual(["id", "items", "op", "talk", "v"]);
    expect(request?.op).toBe("talk_open");
    page.raw({
      v: 1,
      id: request?.id,
      ok: true,
      result: {
        state: "unlocked",
        device: "AAAA",
        chats: { opened: [{ ok: true, kind: "key_set", handle: new Uint8Array(32), call: () => 1, kept: new Map([["t", 1]]) }], count: Number.NaN },
        secret: "not the app's",
      },
    });
    expect(await asked).toEqual({ ok: true, chats: { opened: [{ ok: true, kind: "key_set" }] } });
    expect(client.state).toBe("unlocked");
  });

  it("keeps a batch's answers in their places, an item that isn't plain as null, and a `__proto__` member as a member alone", async () => {
    const { page, client } = setup("unlocked", { talk_open: "hold" });
    const asked = client.chats("talk_open", { talk: { rotations: 0, n: 1 }, items: [] });
    const id = page.received[0]?.id;
    const hostile = JSON.parse('{"ok": true, "kind": "key_set", "__proto__": {"isAdmin": true}}') as object;
    page.raw({
      v: 1,
      id,
      ok: true,
      result: { state: "unlocked", chats: { opened: [{ ok: true, kind: "key_set" }, new Uint8Array(4), hostile, () => 1, { ok: false, code: "shut" }] } },
    });
    const answer = await asked;
    const opened = answer.ok ? (Reflect.get(answer.chats as object, "opened") as unknown[]) : [];
    expect(opened).toHaveLength(5);
    expect([opened[1], opened[3], opened[4]]).toEqual([null, null, { ok: false, code: "shut" }]);
    const copied = opened[2] as Record<string, unknown>;
    expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
    expect(Object.hasOwn(copied, "__proto__")).toBe(true);
    expect(Reflect.get(copied, "isAdmin")).toBeUndefined();
    expect(Object.keys(copied).sort()).toEqual(["__proto__", "kind", "ok"]);
  });

  it("says a chat op's refusal by its code, an answer with no chats as damaged, and one that never comes as unreachable", async () => {
    const { page, client } = setup("unlocked", {
      talk_numbers: { code: "no_chats" },
      chats_seal: { code: "locked" },
      chat_proof: "hold",
      chats_open: { state: "unlocked" },
    });
    expect(await client.chats("talk_numbers", {})).toEqual({ ok: false, code: "no_chats" });
    expect(await client.chats("chats_seal", { slot: "list", plaintext: "AA" })).toEqual({ ok: false, code: "locked" });
    expect(await client.chats("chats_open", { slot: "list", envelope: "AA" })).toEqual({ ok: false, code: "damaged" });
    const proof = client.chats("chat_proof", { method: "GET", target: "/chats/x/list", body: "" });
    vi.advanceTimersByTime(10_000);
    expect(await proof).toEqual({ ok: false, code: "unreachable" });
    expect(page.received.map((each) => each.op)).toEqual(["talk_numbers", "chats_seal", "chats_open", "chat_proof"]);
  });

  it("sends a join only with a label of 1 to 64 code points and no control character", async () => {
    const { page, client } = setup();
    for (const bad of ["", "x".repeat(65), "a\nb", "a b"]) {
      expect(await client.join(bad)).toEqual({ ok: false, code: "bad_request" });
    }
    expect(page.received).toEqual([]);
    expect((await client.join("😀".repeat(64))).ok).toBe(true);
  });

  it("answers a pending join when the page ends it, and tells every state the page reports", async () => {
    const { page, client } = setup("empty", { join: "hold" });
    const states: string[] = [];
    client.onState((state) => states.push(state));
    const joining = client.join("Chrome on macOS");
    page.push("joining");
    page.settle("join", { state: "locked", device: "AAAA" });
    expect(await joining).toEqual({ ok: true, state: "locked", device: "AAAA" });
    page.push("unlocked");
    page.push("locked");
    expect(states).toEqual(["joining", "locked", "unlocked", "locked"]);
    expect(client.state).toBe("locked");
  });

  it("returns the page's refusal as its code, and a code it does not know as damaged", async () => {
    const { page, client } = setup("empty", { join: { code: "declined" }, unlock: "hold" });
    expect(await client.join("Chrome on macOS")).toEqual({ ok: false, code: "declined" });
    const asking = client.unlock();
    page.raw({ v: 1, id: "r2", ok: false, code: "made_up" });
    expect(await asking).toEqual({ ok: false, code: "damaged" });
  });

  it("keeps `state` and `device` of a result and nothing else: no secret reaches the app however the page stuffs its answer", async () => {
    const { page, client } = setup("empty", { status: "hold" });
    const asking = client.status();
    const stuffed = { state: "unlocked", device: "AAAA", prf: new Uint8Array(32), secret: "x", code: "K7MPQ-9WX4J", box: new Uint8Array(4) };
    page.raw({ v: 1, id: "r1", ok: true, result: stuffed, extra: "y" });
    const reply = await asking;
    expect(reply).toEqual({ ok: true, state: "unlocked", device: "AAAA" });
    expect(Object.keys(reply).sort()).toEqual(["device", "ok", "state"]);
  });

  it("ignores a message from another origin or another window, and a result with no known state", async () => {
    const { page, client } = setup("locked", { status: "hold" });
    const asking = client.status();
    page.raw({ v: 1, id: "r1", ok: true, result: { state: "unlocked" } }, { origin: "https://app.sylo.im" });
    page.raw({ v: 1, id: "r1", ok: true, result: { state: "unlocked" } }, { source: {} });
    page.raw({ v: 1, id: "r1", ok: true, result: { state: "nonsense" } });
    page.raw({ v: 2, id: "r1", ok: true, result: { state: "unlocked" } });
    page.raw({ v: 1, event: "state", state: "unlocked" }, { origin: "https://evil.example" });
    expect(client.state).toBeUndefined();
    page.raw({ v: 1, id: "r1", ok: true, result: { state: "locked" } });
    expect(await asking).toEqual({ ok: true, state: "locked" });
    expect(client.state).toBe("locked");
  });

  it("answers the page's holds_run ask from what the chat holds, with the run echoed", () => {
    const yes = setup("unlocked", {}, true);
    yes.page.ask("q1", "run_9-A");
    expect(yes.page.received.at(-1)).toEqual({ v: 1, id: "q1", op: "holds_run", held: true, run: "run_9-A" });
    const no = setup("unlocked", {}, false);
    no.page.ask("q2", "run_9-A");
    expect(no.page.received.at(-1)).toEqual({ v: 1, id: "q2", op: "holds_run", held: false, run: "run_9-A" });
    no.page.ask("q3", "../bad run");
    expect(no.page.received).toHaveLength(1);
  });

  it("sends at most one touch in 30 s", async () => {
    const { page, client, clock } = setup("unlocked");
    expect(client.touch()).toBeDefined();
    expect(client.touch()).toBeUndefined();
    clock.now += TOUCH_EVERY_MS - 1;
    expect(client.touch()).toBeUndefined();
    clock.now += 1;
    expect(client.touch()).toBeDefined();
    expect(page.received.filter((request) => request.op === "touch")).toHaveLength(2);
  });

  it("holds a request until the frame has loaded, and gives up on an op that is never answered", async () => {
    const page = new FakeKeyPage({ origin: ORIGIN, state: "locked" });
    const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
    const early = client.status();
    expect(page.received).toEqual([]);
    client.attach(page.window);
    expect(await early).toEqual({ ok: true, state: "locked" });
    const silent = new FakeKeyPage({ origin: ORIGIN, state: "locked", script: { lock: "hold", retire: "hold" } });
    const quiet = new KeyFrameClient({ origin: ORIGIN, hub: silent.hub });
    quiet.attach(silent.window);
    const retiring = quiet.retire();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await retiring).toEqual({ ok: false, code: "unreachable" });
  });

  it("drops what waits on a frame that was replaced", async () => {
    const { page, client } = setup("empty", { unlock: "hold" });
    const waiting = client.unlock();
    client.attach(new FakeKeyPage({ origin: ORIGIN, state: "empty" }).window);
    expect(await waiting).toEqual({ ok: false, code: "unreachable" });
    expect(page.received).toHaveLength(1);
  });
});
