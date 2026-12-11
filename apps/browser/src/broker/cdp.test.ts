import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { Cdp, CdpError, type CdpEvent } from "./cdp.ts";

/** Chrome's side of the pipe: what the broker wrote to its descriptor 3, and a way to write to its 4. */
function pipe(): { cdp: Cdp; toChrome: PassThrough; fromChrome: PassThrough; written: () => string[] } {
  const toChrome = new PassThrough();
  const fromChrome = new PassThrough();
  const chunks: Buffer[] = [];
  toChrome.on("data", (chunk: Buffer) => chunks.push(chunk));
  const written = (): string[] => {
    const text = Buffer.concat(chunks).toString("utf8");
    expect(text.endsWith("\0")).toBe(true);
    return text.slice(0, -1).split("\0");
  };
  return { cdp: Cdp.overPipe(toChrome, fromChrome), toChrome, fromChrome, written };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** Messages as Chrome writes them on the pipe: JSON, each ended by a NUL byte. */
const wire = (...messages: readonly unknown[]): string => messages.map((message) => `${JSON.stringify(message)}\0`).join("");

describe("the DevTools client over Chrome's pipe", () => {
  it("writes each command as one JSON message ended by a NUL byte, and takes each answer by its id", async () => {
    const { cdp, fromChrome, written } = pipe();
    const version = cdp.send<{ product: string }>("Browser.getVersion");
    const tree = cdp.send("Accessibility.getFullAXTree", { depth: 2 }, { sessionId: "S1" });
    await flush();
    expect(written().map((text) => JSON.parse(text))).toEqual([
      { id: 1, method: "Browser.getVersion", params: {} },
      { id: 2, method: "Accessibility.getFullAXTree", params: { depth: 2 }, sessionId: "S1" },
    ]);
    fromChrome.write(wire({ id: 2, result: { nodes: [] } }, { id: 1, result: { product: "Chrome/141.0.7390.54" } }));
    expect(await version).toEqual({ product: "Chrome/141.0.7390.54" });
    expect(await tree).toEqual({ nodes: [] });
  });

  it("reads a message split over chunks, a character split between them included, and several in one chunk", async () => {
    const { cdp, fromChrome } = pipe();
    const first = cdp.send("Runtime.evaluate");
    const second = cdp.send("Runtime.evaluate");
    const bytes = Buffer.from(wire({ id: 1, result: { value: "Ana López" } }, { id: 2, result: {} }), "utf8");
    const accent = bytes.indexOf(Buffer.from("ó", "utf8"));
    for (const chunk of [bytes.subarray(0, 5), bytes.subarray(5, accent + 1), bytes.subarray(accent + 1)]) {
      fromChrome.write(chunk);
      await flush();
    }
    expect(await first).toEqual({ value: "Ana López" });
    expect(await second).toEqual({});
  });

  it("fails a command Chrome answered with an error, with its code", async () => {
    const { cdp, fromChrome } = pipe();
    const sent = cdp.send("DOM.focus", { nodeId: 7 });
    fromChrome.write(wire({ id: 1, error: { code: -32_000, message: "Element is not focusable" } }));
    const error = await sent.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CdpError);
    expect(error).toMatchObject({ method: "DOM.focus", code: -32000, message: "DOM.focus: Element is not focusable" });
  });

  it("hands events to its listeners with their session, until a listener lets go, and skips what isn't JSON", async () => {
    const { cdp, fromChrome } = pipe();
    const events: CdpEvent[] = [];
    const off = cdp.on((event) => events.push(event));
    fromChrome.write(
      `not json\0${wire({ method: "Page.frameStartedLoading", params: { frameId: "F1" }, sessionId: "S1" }, { method: "Target.targetCreated" })}`,
    );
    await flush();
    off();
    fromChrome.write(wire({ method: "Page.frameStoppedLoading", params: {} }));
    await flush();
    expect(events).toEqual([
      { method: "Page.frameStartedLoading", params: { frameId: "F1" }, sessionId: "S1" },
      { method: "Target.targetCreated", params: {} },
    ]);
  });

  it("gives up on a command Chrome doesn't answer in time", async () => {
    const { cdp } = pipe();
    await expect(cdp.send("Page.navigate", { url: "https://example.com/" }, { timeoutMs: 20 })).rejects.toThrow("Page.navigate: Chrome didn't answer in time");
    expect(cdp.open).toBe(true);
  });

  it("fails what waits, and everything after, once Chrome's end of the pipe closes", async () => {
    const { cdp, fromChrome } = pipe();
    const waiting = cdp.send("Browser.getVersion", {}, { timeoutMs: 60_000 });
    fromChrome.end();
    await expect(waiting).rejects.toThrow("the connection to Chrome closed");
    await cdp.closed;
    expect(cdp.open).toBe(false);
    await expect(cdp.send("Browser.getVersion")).rejects.toThrow("not connected to Chrome");
  });

  it("closes its end of the pipe Chrome reads, which Chrome takes as its cue to close", async () => {
    const { cdp, toChrome } = pipe();
    const ended = new Promise<void>((resolve) => toChrome.once("end", () => resolve()));
    toChrome.resume();
    cdp.close();
    await ended;
    expect(cdp.open).toBe(false);
  });
});
