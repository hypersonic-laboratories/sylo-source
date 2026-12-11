import { API, CAPABILITIES } from "@sylo/bundle/api";
import { APP_ERROR_WORDS } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it, vi } from "vitest";

import { BRIDGE_LIMITS, type BridgeHandler, type BridgeLimits, createBridge } from "./bridge";
import type { HostManifest } from "./manifest";
import { WIRE } from "./wire";

const manifest: HostManifest = { name: "Bucket list", capabilities: ["ai"], tables: { items: {} } };
const handlers = (): Record<string, BridgeHandler> => ({
  "db.list": vi.fn(() => [{ id: "a" }]),
  "kv.get": vi.fn(() => null),
  "ai.ask": vi.fn(() => "hi"),
  "files.pick": vi.fn(() => "f1"),
  "db.remove": vi.fn(() => {
    throw new Error("secret detail from inside");
  }),
});
const make = (extra?: { now?: () => number; h?: Record<string, BridgeHandler>; limits?: Partial<BridgeLimits>; onBlocked?: (d: string) => void }) =>
  createBridge({
    manifest,
    handlers: extra?.h ?? handlers(),
    now: extra?.now,
    limits: extra?.limits ? { ...BRIDGE_LIMITS, ...extra.limits } : undefined,
    onBlocked: extra?.onBlocked,
  });
/** What the relay sends for a call: the message as JSON behind the call letter. */
const call = (message: unknown): string => WIRE.call + JSON.stringify(message);

describe("the bridge", () => {
  it("answers an allowed call with the request's own id", async () => {
    expect(await make().receive(call({ id: "r7", method: "db.list", args: { table: "items" } }))).toEqual({ id: "r7", ok: true, result: [{ id: "a" }] });
  });

  it("refuses a table the manifest does not declare, without calling the handler", async () => {
    const h = handlers();
    const reply = await make({ h }).receive(call({ id: "1", method: "db.list", args: { table: "accounts" } }));
    expect(reply).toMatchObject({ id: "1", ok: false, error: { code: "denied" } });
    expect(h["db.list"]).not.toHaveBeenCalled();
    for (const table of ["__proto__", "constructor", "toString", ["items"], { toString: "items" }, null]) {
      expect(await make({ h }).receive(call({ id: "2", method: "db.add", args: { table } }))).toMatchObject({ ok: false, error: { code: "denied" } });
    }
  });

  it("refuses a capability the manifest does not hold, and allows one it does", async () => {
    const h = handlers();
    expect(await make({ h }).receive(call({ id: "1", method: "files.pick" }))).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(h["files.pick"]).not.toHaveBeenCalled();
    expect(await make({ h }).receive(call({ id: "2", method: "ai.ask", args: { prompt: "x" } }))).toMatchObject({ ok: true, result: "hi" });
  });

  it("reads the manifest as it is when a call arrives: a capability taken back is gone for the next call", async () => {
    let current: HostManifest = manifest;
    const bridge = createBridge({ manifest: () => current, handlers: handlers() });
    expect(await bridge.receive(call({ id: "1", method: "ai.ask" }))).toMatchObject({ ok: true });
    current = { name: "Bucket list", tables: { items: {} } };
    expect(await bridge.receive(call({ id: "2", method: "ai.ask" }))).toMatchObject({ ok: false, error: { code: "denied" } });
  });

  it("refuses a call that is not in the SDK at all, whatever the handlers hold", async () => {
    const h = { ...handlers(), "net.connect": vi.fn(), "vault.read": vi.fn() };
    for (const method of ["net.connect", "vault.read", "__proto__", "constructor", "hasOwnProperty", "toString"]) {
      expect(await make({ h }).receive(call({ id: "1", method }))).toMatchObject({ ok: false, error: { code: "unknown_method" } });
    }
    expect(h["net.connect"]).not.toHaveBeenCalled();
    expect(h["vault.read"]).not.toHaveBeenCalled();
  });

  it("hands the frame's own word on the screen's background to the device, with no grant and outside the app API", async () => {
    const theme = vi.fn(() => null);
    const reply = await make({ h: { ...handlers(), "view.theme": theme } }).receive(
      call({ id: "t1", method: "view.theme", args: { background: "rgb(1, 2, 3)" } }),
    );
    expect(reply).toMatchObject({ ok: true });
    expect(theme).toHaveBeenCalledWith({ background: "rgb(1, 2, 3)" });
  });

  it("answers 'unavailable' for an allowed call nothing handles", async () => {
    expect(await make().receive(call({ id: "1", method: "ui.toast", args: { text: "x" } }))).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });

  it("hides what a failing handler said", async () => {
    const reply = await make().receive(call({ id: "1", method: "db.remove", args: { table: "items", id: "a" } }));
    expect(reply).toMatchObject({ ok: false, error: { code: "failed" } });
    expect(JSON.stringify(reply)).not.toContain("secret");
  });

  it("tells the app which refusal a forwarded call met, and still hides any other text", async () => {
    const throwing = (message: string) => ({ ...handlers(), "kv.get": () => Promise.reject(new Error(message)) });
    const code = async (message: string) =>
      ((await make({ h: throwing(message) }).receive(call({ id: "1", method: "kv.get" }))) as { error: { code: string } }).error.code;
    expect(await code("not_granted")).toBe("denied");
    expect(await code("unavailable")).toBe("unavailable");
    expect(await code("too_many_calls")).toBe("rate_limited");
    expect(await code("some provider text")).toBe("failed");
  });

  it("words every refusal from the one table of sentences, never the bare code", async () => {
    const message = async (word: string) =>
      (
        (await make({ h: { ...handlers(), "kv.get": () => Promise.reject(new Error(word)) } }).receive(call({ id: "1", method: "kv.get" }))) as {
          error: { message: string };
        }
      ).error.message;
    expect(await message("not_granted")).toBe(APP_ERROR_WORDS.not_granted);
    expect(await message("not_granted")).toMatch(/allow/u);
    expect(await message("no_host")).toBe(APP_ERROR_WORDS.no_host);
    expect(await message("some provider text")).toBe(APP_ERROR_WORDS.failed);
  });

  it("names a missing Mac, so a screen can say so", async () => {
    const h = { ...handlers(), "kv.get": () => Promise.reject(new Error("no_host")) };
    expect(await make({ h }).receive(call({ id: "1", method: "kv.get" }))).toEqual({
      id: "1",
      ok: false,
      error: { code: "no_host", message: "Your Mac isn't connected." },
    });
  });

  it("ends a call the handler never answers with 'unavailable', so a screen does not wait for ever", async () => {
    vi.useFakeTimers();
    try {
      const h = { ...handlers(), "kv.get": () => new Promise(() => undefined) };
      const pending = createBridge({ manifest, handlers: h, deadlineMs: 1000 }).receive(call({ id: "1", method: "kv.get" }));
      await vi.advanceTimersByTimeAsync(1001);
      expect(await pending).toMatchObject({ ok: false, error: { code: "unavailable" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends back JSON, and turns a result that is not into a refusal", async () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const h = { ...handlers(), "kv.get": () => loop, "kv.set": () => ({ f: () => 1, u: undefined, d: 2 }) };
    expect(await make({ h }).receive(call({ id: "1", method: "kv.get" }))).toMatchObject({ ok: false, error: { code: "failed" } });
    expect(await make({ h }).receive(call({ id: "2", method: "kv.set" }))).toEqual({ id: "2", ok: true, result: { d: 2 } });
  });

  it("hands a handler the parsed JSON, never the sender's object", async () => {
    const seen: unknown[] = [];
    const h = { ...handlers(), "kv.set": (args: unknown) => void seen.push(args) };
    await make({ h }).receive(call({ id: "1", method: "kv.set", args: { key: "k", value: [1, { a: null }] } }));
    expect(seen).toEqual([{ key: "k", value: [1, { a: null }] }]);
  });

  it("takes only a string: an object, a buffer or a map from a frame is dropped unread", async () => {
    const bridge = make();
    const message = { id: "1", method: "kv.get" };
    for (const raw of [message, new Map([["id", "1"]]), new ArrayBuffer(8), new Uint8Array(4), null, undefined, 5, true, []])
      expect(await bridge.receive(raw)).toBeNull();
  });

  it("drops a message whose front is not a letter of the wire form", async () => {
    const bridge = make();
    for (const raw of ["", JSON.stringify({ id: "1", method: "kv.get" }), `x${JSON.stringify({ id: "1", method: "kv.get" })}`, " c{}"])
      expect(await bridge.receive(raw)).toBeNull();
  });

  it("refuses a message over the size limit before parsing it, with the id when it has one", async () => {
    const parse = vi.spyOn(JSON, "parse");
    const big = call({ id: "big", method: "kv.set", args: { value: "x".repeat(BRIDGE_LIMITS.maxBytes) } });
    expect(await make().receive(big)).toMatchObject({ id: "big", ok: false, error: { code: "too_large" } });
    expect(await make().receive(WIRE.call + "x".repeat(BRIDGE_LIMITS.maxBytes + 1))).toBeNull();
    // counted in bytes, not characters
    const wide = call({ id: "w", method: "kv.set", args: { value: "é".repeat(BRIDGE_LIMITS.maxBytes / 2) } });
    expect(await make().receive(wide)).toMatchObject({ id: "w", ok: false, error: { code: "too_large" } });
    expect(parse).not.toHaveBeenCalled();
    parse.mockRestore();
  });

  it("answers the relay's note that a message was too large, by id, and nothing else it could make up", async () => {
    expect(await make().receive(`${WIRE.oversize}abc`)).toMatchObject({ id: "abc", ok: false, error: { code: "too_large" } });
    expect(await make().receive(WIRE.oversize)).toBeNull();
    expect(await make().receive(WIRE.oversize + "i".repeat(65))).toBeNull();
  });

  it("limits the rate to the second, counts every kind of message, then lets calls through again", async () => {
    let t = 1000;
    const bridge = make({ now: () => t });
    const replies = [];
    for (let i = 0; i < BRIDGE_LIMITS.perSecond + 5; i++) replies.push(await bridge.receive(call({ id: `r${i}`, method: "kv.get", args: {} })));
    expect(replies.filter((r) => r?.ok).length).toBe(BRIDGE_LIMITS.perSecond);
    expect(replies.at(-1)).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    t += 1000;
    expect(await bridge.receive(call({ id: "later", method: "kv.get", args: {} }))).toMatchObject({ ok: true });
  });

  it("is whole again a second after a flood, however large the flood was", async () => {
    let t = 5;
    const bridge = make({ now: () => t, limits: { perSecond: 3 } });
    for (let i = 0; i < 1000; i++) await bridge.receive(call({ id: `r${i}`, method: "kv.get" }));
    t += 1000;
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await bridge.receive(call({ id: `s${i}`, method: "kv.get" })));
    expect(out.map((r) => r?.ok)).toEqual([true, true, true, false]);
  });

  it("stays silent for messages with no usable id, and answers a bad method by id", async () => {
    const bridge = make();
    for (const raw of [
      call(null),
      call(5),
      `${WIRE.call}not json`,
      call([]),
      call({}),
      call({ id: 3, method: "kv.get" }),
      call({ id: "", method: "kv.get" }),
      call({ id: "i".repeat(65), method: "kv.get" }),
    ]) {
      expect(await bridge.receive(raw)).toBeNull();
    }
    expect(await bridge.receive(call({ id: "1", method: 4 }))).toMatchObject({ id: "1", ok: false, error: { code: "bad_request" } });
  });

  it("refuses a call nested past the depth limit without reading into it, and parses one at the limit", async () => {
    const nest = (n: number): unknown => (n === 0 ? 1 : [nest(n - 1)]);
    expect(await make().receive(call({ id: "1", method: "kv.get", args: nest(BRIDGE_LIMITS.depth + 1) }))).toMatchObject({
      ok: false,
      error: { code: "bad_request" },
    });
    expect(await make().receive(call({ id: "2", method: "kv.get", args: nest(BRIDGE_LIMITS.depth - 2) }))).toMatchObject({ ok: true });
    const tower = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;
    expect(await make().receive(`${WIRE.call}{"id":"3","method":"kv.get","args":${tower}}`)).toMatchObject({ ok: false, error: { code: "bad_request" } });
  });

  it("does not take an id it is still answering, and caps the calls running at once", async () => {
    const release: Array<() => void> = [];
    const h = { ...handlers(), "kv.get": () => new Promise<null>((resolve) => release.push(() => resolve(null))) };
    const bridge = make({ h, limits: { inFlight: 2, perSecond: 1000 } });
    const first = bridge.receive(call({ id: "a", method: "kv.get" }));
    expect(await bridge.receive(call({ id: "a", method: "kv.get" }))).toBeNull();
    const second = bridge.receive(call({ id: "b", method: "kv.get" }));
    expect(await bridge.receive(call({ id: "c", method: "kv.get" }))).toMatchObject({ id: "c", ok: false, error: { code: "rate_limited" } });
    for (const r of release) r();
    expect(await first).toMatchObject({ id: "a", ok: true });
    expect(await second).toMatchObject({ id: "b", ok: true });
    // the id is free again
    const third = bridge.receive(call({ id: "a", method: "kv.get" }));
    release.at(-1)?.();
    expect(await third).toMatchObject({ id: "a", ok: true });
  });

  it("answers nothing once closed, including a call that was running", async () => {
    let finish: () => void = () => {};
    const h = { ...handlers(), "kv.get": () => new Promise<null>((resolve) => (finish = () => resolve(null))) };
    const bridge = make({ h });
    const running = bridge.receive(call({ id: "a", method: "kv.get" }));
    bridge.close();
    finish();
    expect(await running).toBeNull();
    expect(await bridge.receive(call({ id: "b", method: "db.list", args: { table: "items" } }))).toBeNull();
  });

  it("tells the host what the policy refused, by name only, even in the middle of a flood of calls", async () => {
    const heard: string[] = [];
    const bridge = make({ onBlocked: (d) => heard.push(d) });
    expect(await bridge.receive(`${WIRE.notice}frame-src`)).toBeNull();
    expect(await bridge.receive(`${WIRE.notice}${"d".repeat(65)}`)).toBeNull();
    expect(heard).toEqual(["frame-src"]);
    for (let i = 0; i < BRIDGE_LIMITS.perSecond * 2; i++) await bridge.receive(call({ id: `f${i}`, method: "kv.get" }));
    await bridge.receive(`${WIRE.notice}form-action`);
    expect(heard).toEqual(["frame-src", "form-action"]);
    // an app cannot make one with a call: a call's own text is only ever a call
    expect(await bridge.receive(call({ event: "blocked", directive: "x" }))).toBeNull();
    expect(heard).toEqual(["frame-src", "form-action"]);
  });
});

describe("the allow-list is the app API table", () => {
  const everything: HostManifest = { name: "x", capabilities: CAPABILITIES, tables: { items: {} } };
  const reply = (m: HostManifest, method: string) => createBridge({ manifest: m, handlers: {} }).receive(call({ id: "1", method, args: { table: "items" } }));

  it("lets an app holding every capability reach every method of the table (and only the handler is missing)", async () => {
    for (const { method } of API) {
      expect(await reply(everything, method), method).toMatchObject({ ok: false, error: { code: "unavailable" } });
    }
  });

  it("denies each capability-gated method to an app without its capability, and names none outside the table", async () => {
    const bare: HostManifest = { name: "x", capabilities: [], tables: { items: {} } };
    for (const { method, need } of API) {
      const gated = need !== "own" && need !== "ui";
      expect(await reply(bare, method), method).toMatchObject({ error: { code: gated ? "denied" : "unavailable" } });
    }
    expect(await reply(everything, "host.exec.run")).toMatchObject({ error: { code: "unknown_method" } });
  });

  it("gives host.list to any host.* capability and to no other", async () => {
    expect(await reply({ name: "x", capabilities: ["host.fetch"] }, "host.list")).toMatchObject({ error: { code: "unavailable" } });
    expect(await reply({ name: "x", capabilities: ["files", "net"] }, "host.list")).toMatchObject({ error: { code: "denied" } });
  });

  it("covers the media, search, memory and net methods the table has", () => {
    for (const method of [
      "ai.image",
      "ai.video",
      "ai.job",
      "ai.see",
      "ai.transcribe",
      "ai.embed",
      "web.search",
      "web.news",
      "net.fetch",
      "memory.search",
      "memory.facts",
    ]) {
      expect(API.map((entry) => entry.method)).toContain(method);
    }
  });

  it("pins what changed for a Hub app (holding only `ai`): ai.see and ai.embed are denied, ai.ask and the Hub file touches are as before", async () => {
    const hub: HostManifest = { name: "h", capabilities: ["ai"], tables: {} };
    const reply = (method: string) => createBridge({ manifest: hub, handlers: {} }).receive(call({ id: "1", method }));
    expect(await reply("ai.ask")).toMatchObject({ error: { code: "unavailable" } });
    for (const method of ["ai.see", "ai.embed", "ai.transcribe", "net.fetch", "files.pick"])
      expect(await reply(method), method).toMatchObject({ error: { code: "denied" } });
    expect(await reply("kv.list")).toMatchObject({ error: { code: "unavailable" } });
  });
});
