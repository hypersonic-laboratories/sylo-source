import { describe, expect, it } from "vitest";

import { firstChunks, installChunkLoader } from "./chunks.ts";

/** A page that records the scripts added to it, and runs each when the test says it has loaded. */
function fakePage(chunks: string) {
  const added: { src: string; onload?: () => void; onerror?: () => void }[] = [];
  const doc = {
    baseURI: "https://app.test/chat",
    querySelector: (selector: string) => (selector.includes("sylo-chunks") && chunks ? { content: chunks } : null),
    createElement: () => {
      const script = { src: "", onload: undefined as undefined | (() => void), onerror: undefined as undefined | (() => void), remove: () => {} };
      added.push(script);
      return script;
    },
    head: { appendChild: () => {} },
  };
  return { doc: doc as unknown as Document, added };
}

describe("the entry's chunk loader", () => {
  it("reads the chunks the page leaves to the entry", () => {
    expect(firstChunks(fakePage("/a.js,/b.js").doc)).toEqual(["/a.js", "/b.js"]);
    expect(firstChunks(fakePage("").doc)).toEqual([]);
  });

  it("loads the page's first chunks in order, and the chunk asked for only after them", async () => {
    const { doc, added } = fakePage("/common.js");
    const target: Record<string, unknown> = {};
    installChunkLoader(doc, target);
    const load = target.__loadBundleAsync as (path: string) => Promise<void>;
    let done = false;
    const asked = load("/_expo/static/js/web/app-1.js").then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.map((script) => script.src)).toEqual(["https://app.test/common.js"]);
    added[0]?.onload?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.map((script) => script.src)).toEqual(["https://app.test/common.js", "https://app.test/_expo/static/js/web/app-1.js"]);
    expect(done).toBe(false);
    added[1]?.onload?.();
    await asked;
    expect(done).toBe(true);
    // the first chunks are not added again for the next chunk
    const next = load("/late.js");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.map((script) => script.src).at(-1)).toBe("https://app.test/late.js");
    expect(added.filter((script) => script.src.endsWith("common.js"))).toHaveLength(1);
    added.at(-1)?.onload?.();
    await next;
  });

  it("adds no script until the hold has settled, then the chunks as before", async () => {
    const { doc, added } = fakePage("/common.js");
    const target: Record<string, unknown> = {};
    let release: () => void = () => {};
    installChunkLoader(doc, target, new Promise<void>((resolve) => (release = resolve)));
    const load = target.__loadBundleAsync as (path: string) => Promise<void>;
    const asked = load("/app.js");
    await new Promise((resolve) => setTimeout(resolve, 0));
    // the kept chat is not drawn yet: the thread is its, whatever the cache could hand over
    expect(added).toHaveLength(0);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.map((script) => script.src)).toEqual(["https://app.test/common.js"]);
    added[0]?.onload?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    added[1]?.onload?.();
    await asked;
  });

  it("starts the app when the hold fails, too", async () => {
    const { doc, added } = fakePage("");
    const target: Record<string, unknown> = {};
    const broken = Promise.reject(new Error("the paint stage broke"));
    broken.catch(() => {});
    installChunkLoader(doc, target, broken);
    const asked = (target.__loadBundleAsync as (path: string) => Promise<void>)("/app.js");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added.map((script) => script.src)).toEqual(["https://app.test/app.js"]);
    added[0]?.onload?.();
    await asked;
  });

  it("fails the import when a chunk fails, and tries again the next time", async () => {
    const { doc, added } = fakePage("");
    const target: Record<string, unknown> = {};
    installChunkLoader(doc, target);
    const load = target.__loadBundleAsync as (path: string) => Promise<void>;
    const first = load("/app.js");
    await new Promise((resolve) => setTimeout(resolve, 0));
    added[0]?.onerror?.();
    await expect(first).rejects.toThrow(/Loading chunk/);
    const again = load("/app.js");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(added).toHaveLength(2);
    added[1]?.onload?.();
    await again;
  });

  it("leaves a loader that is there already alone", () => {
    const target: Record<string, unknown> = { __loadBundleAsync: "expo's" };
    installChunkLoader(fakePage("").doc, target);
    expect(target.__loadBundleAsync).toBe("expo's");
    const prefixed: Record<string, unknown> = { __METRO_GLOBAL_PREFIX__: "p", p__loadBundleAsync: "x" };
    installChunkLoader(fakePage("").doc, prefixed);
    expect(prefixed.__loadBundleAsync).toBeUndefined();
  });
});
