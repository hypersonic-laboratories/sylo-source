// The web's glyph pack when its download fails: one timer at a time, a cancel that leaves nothing running, one request per try (not one per draw), anyone
// waiting told when the pack comes by any way, and an id the pack lacks drawn as the default once the pack is in.
import { afterEach, describe, expect, it, vi } from "vitest";

import { POD_PACK } from "./pod-pack";

const net = vi.hoisted(() => ({
  mode: "fail" as "fail" | "ok" | "manual",
  asked: 0,
  pack: undefined as unknown,
  pending: [] as { resolve: (p: unknown) => void; reject: (e: Error) => void }[],
}));
vi.mock("./pod-pack-load", () => ({
  loadPack: () => {
    net.asked += 1;
    if (net.mode === "manual") return new Promise((resolve, reject) => net.pending.push({ resolve, reject }));
    return net.mode === "fail" ? Promise.reject(new Error("offline")) : Promise.resolve(net.pack);
  },
}));

const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

async function fresh(mode: typeof net.mode) {
  vi.resetModules();
  net.mode = mode;
  net.asked = 0;
  net.pack = POD_PACK;
  net.pending.length = 0;
  const page = new EventTarget();
  Object.assign(globalThis, { window: page });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  return { page, glyphs: await import("./pod-glyph") };
}

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "window");
});

describe("the glyph pack's download", () => {
  // breaks when an `online` during a retry arms a second timer: a cancel clears one, and the other asks again after nobody waits
  it("keeps one timer at a time, and a cancel leaves none and asks for nothing more", async () => {
    const { page, glyphs } = await fresh("manual");
    const cancel = glyphs.whenPodPack(() => undefined);
    page.dispatchEvent(new Event("online"));
    net.pending[0]?.reject(new Error("offline"));
    await settle();
    expect(vi.getTimerCount()).toBe(1);
    cancel();
    expect(vi.getTimerCount()).toBe(0);
    const asked = net.asked;
    await vi.advanceTimersByTimeAsync(200_000);
    expect(net.asked).toBe(asked);
  });

  // breaks when each draw of a glyph the pack holds asks for it again after a failure: a screen drawn many times sends a request per draw
  it("is asked for once by drawing, however often a glyph is drawn", async () => {
    const { glyphs } = await fresh("fail");
    glyphs.podPackGlyphs("timer");
    await settle();
    for (let i = 0; i < 5; i += 1) glyphs.podPackGlyphs("timer");
    await settle();
    expect(net.asked).toBe(1);
  });

  // breaks when a wait that has spent its retries ignores a pack another caller brought in: the apps stay unlisted though the pack is there
  it("tells whoever waits when the pack comes another way, after the retries are spent", async () => {
    const { glyphs } = await fresh("fail");
    let ran = 0;
    glyphs.whenPodPack(() => {
      ran += 1;
    });
    await vi.advanceTimersByTimeAsync(400_000);
    expect(ran).toBe(0);
    net.mode = "ok";
    await glyphs.loadPodPack();
    await settle();
    expect(ran).toBe(1);
  });

  // breaks when an id the standard names but the pack lacks draws an empty box once the pack is in (the box is only for a pack not in yet)
  it("draws the default for an id the pack lacks, once the pack is in", async () => {
    const { glyphs } = await fresh("ok");
    const { "list-dashes": _gone, ...lacking } = POD_PACK;
    net.pack = lacking;
    await glyphs.loadPodPack();
    expect(paths(glyphs.podPackGlyphs("list-dashes").idle)).toEqual([POD_PACK["squares-four"]?.[1]]);
  });
});
