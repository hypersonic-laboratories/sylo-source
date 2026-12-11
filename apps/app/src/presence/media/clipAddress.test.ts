// The web's avatar plays through WebClip (a <video> of its own, fed a blob): these hold the pieces a still avatar on the web or the desktop app
// would come back through. The sampling test that watches real pixels move is scripts/avatar-motion/avatar-motion.mjs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clipAddress, forgetClipAddresses, forgetEngine, h264Failed, playsH264 } from "./clipAddress";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const read = (path: string) => fs.readFileSync(url.fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("clipAddress", () => {
  beforeEach(() => {
    forgetClipAddresses();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:clip-1") }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("gives a clip's bytes as a blob address, fetched once however many views ask", async () => {
    const fetched = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
    vi.stubGlobal("fetch", fetched);
    const [a, b] = await Promise.all([clipAddress("/assets/idle.mp4"), clipAddress("/assets/idle.mp4")]);
    expect(a).toBe("blob:clip-1");
    expect(b).toBe("blob:clip-1");
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("falls back to the clip's own address when it cannot be fetched, and asks again next time", async () => {
    const fetched = vi.fn(async () => new Response("", { status: 404 }));
    vi.stubGlobal("fetch", fetched);
    expect(await clipAddress("/assets/idle.mp4")).toBe("/assets/idle.mp4");
    expect(await clipAddress("/assets/idle.mp4")).toBe("/assets/idle.mp4");
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

describe("the web draws every animated avatar through WebClip", () => {
  it("each place that plays a clip has a web branch onto WebClip, so none goes back to a shared expo-video player", () => {
    for (const file of ["FilmedCreature.tsx", "../SyloPresence.tsx", "../../features/onboarding/arrival/ArrivalHero.tsx"]) {
      const source = read(file);
      expect(source, file).toMatch(/import \{ WebClip \} from "[^"]*WebClip"/);
      expect(source, file).toMatch(/Platform\.OS === "web"/);
      expect(source, file).toMatch(/<WebClip\b|<WebLiveClip\b|<WebClipLayer\b/);
    }
    // the dispatch itself, not any web mention: a place that kept the check but sent the web down the native branch would still match the lines above
    expect(read("FilmedCreature.tsx")).toMatch(/Platform\.OS === "web" \? <WebClipLayer/);
    expect(read("../SyloPresence.tsx")).toMatch(/Platform\.OS === "web" \? <WebLiveClip/);
    expect(read("../../features/onboarding/arrival/ArrivalHero.tsx")).toMatch(/Platform\.OS === "web" \? \(\s*(\/\/[^\n]*\n\s*)?<WebClip\b/);
  });

  it("a WebClip plays the address it resolved, never the clip's own address beside it", () => {
    const source = read("WebClip.web.tsx");
    expect(source).toMatch(/src=\{address\}/);
    expect(source).not.toMatch(/src=\{uri\}/);
  });

  it("a one-shot's time to play starts at its first frame, so a slow first fetch does not cut a greeting; one that never loads has a longer deadline", () => {
    const source = read("FilmedCreature.tsx");
    const web = source.slice(source.indexOf("function WebClipLayer"), source.indexOf("function NativeClipLayer"));
    expect(web).toMatch(/loaded \? ONCE_GIVE_UP : ONCE_LOAD_GIVE_UP/);
    expect(web).toMatch(/setLoaded\(true\)/);
    const longer = /const ONCE_LOAD_GIVE_UP = (\d+)/.exec(source)?.[1];
    const shorter = /const ONCE_GIVE_UP = (\d+)/.exec(source)?.[1];
    expect(Number(longer)).toBeGreaterThan(Number(shorter));
  });

  it("a WebClip is muted, inline and autoplaying, with its own element (the browsers' rules for a video that starts by itself)", () => {
    const source = read("WebClip.web.tsx");
    for (const attribute of [" muted", " autoPlay", " playsInline", "video.muted = true", "clipAddress("]) expect(source).toContain(attribute);
    // one element per view: nothing from expo-video's player, which replays every event of one <video> on the others
    expect(source).not.toMatch(/from "expo-video"/);
  });
});

describe("the clip a web view plays: the mp4, or its WebM twin where the engine has no H.264 decoder", () => {
  const engine = (answer: string) =>
    vi.stubGlobal("document", { createElement: () => ({ canPlayType: (type: string) => (type.startsWith("video/mp4") ? answer : "") }) });
  beforeEach(forgetEngine);
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the mp4 on an engine that says it can play H.264 (WKWebView, WebView2, Chrome with its codecs)", () => {
    engine("probably");
    expect(playsH264()).toBe(true);
    engine("maybe");
    forgetEngine();
    expect(playsH264()).toBe(true);
  });

  it("takes the twin on an engine that answers nothing (the Linux AppImage's WebKitGTK), and when an mp4 it claimed fails", () => {
    engine("");
    expect(playsH264()).toBe(false);
    forgetEngine();
    engine("maybe");
    expect(playsH264()).toBe(true);
    h264Failed();
    expect(playsH264()).toBe(false);
  });

  it("asks nothing where there is no page to ask (the tests, a server render)", () => {
    expect(playsH264()).toBe(true);
  });

  it("fetches a twin as video/webm", async () => {
    forgetClipAddresses();
    const made: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn((b: Blob) => (made.push(b), "blob:twin")) }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1]))),
    );
    expect(await clipAddress("/assets/idle.webm", "video/webm")).toBe("blob:twin");
    expect(made[0]?.type).toBe("video/webm");
  });

  it("WebClip moves to the twin on a decode or unsupported error, never on a network one, and keeps its ended path", () => {
    const source = read("WebClip.web.tsx");
    expect(source).toMatch(/playsH264\(\)/);
    expect(source).toMatch(/MEDIA_ERR_DECODE \|\| code === MEDIA_ERR_SRC_NOT_SUPPORTED/);
    expect(source).toMatch(/onError=\{failed\}/);
    expect(source).toMatch(/isWebm \? "video\/webm" : "video\/mp4"/);
  });
});
