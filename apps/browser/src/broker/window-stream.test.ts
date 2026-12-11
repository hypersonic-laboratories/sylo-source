// The window stream a view of the person's own Chrome reads as well as the box's window views (one live-view path): its pictures carry the tab (session) they are of
// and the port's count at that moment, a reader can ask for pictures made from now on, a view can be given a new capture of the page, a page whose renderer does not answer
// shows the picture it showed, and the pictures are made as the view's settings say.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CdpClient, CdpEvent } from "./cdp.ts";
import { UNRESPONSIVE_MS, WindowStream } from "./window-stream.ts";

/** A JPEG of this size (its start-of-frame marker is all the stream reads of it) whose bytes differ with `tag`. */
function jpeg(w: number, h: number, tag = 0): Uint8Array {
  const bytes = new Uint8Array(900);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff]);
  bytes[40] = tag;
  bytes.set([0xff, 0xd9], bytes.length - 2);
  return bytes;
}
const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

class Chrome implements CdpClient {
  open = true;
  readonly calls: { method: string; params: Record<string, unknown>; session: string | undefined }[] = [];
  /** The layout of the page: the renderer's answer, or never (a navigation waits for a slow server). */
  layout: "answers" | "stalls" = "answers";
  tag = 0;
  /** While set, a capture of the page is not answered until it is let go of. */
  shotGate: Promise<void> | undefined;
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  close(): void {
    this.open = false;
  }
  emit(event: CdpEvent): void {
    for (const each of [...this.#listeners]) {
      each(event);
    }
  }
  async send<T>(method: string, params: Record<string, unknown> = {}, options?: { sessionId?: string }): Promise<T> {
    this.calls.push({ method, params, session: options?.sessionId });
    if (method === "Page.getLayoutMetrics") {
      if (this.layout === "stalls") {
        return new Promise<T>(() => undefined);
      }
      return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 100, clientHeight: 80 } } as T;
    }
    if (method === "Page.captureScreenshot") {
      await this.shotGate;
      return { data: base64(jpeg(100, 80, ++this.tag)) } as T;
    }
    return {} as T;
  }
  frame(session: string, tag = 0): void {
    this.emit({
      method: "Page.screencastFrame",
      params: { data: base64(jpeg(100, 80, tag)), sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } },
      sessionId: session,
    });
  }
  count(method: string): number {
    return this.calls.filter((each) => each.method === method).length;
  }
}

function setup(
  options: {
    recover?: (session: string) => void;
    tune?: () => { quality: number; maxWidth: number; maxHeight: number; ackGapMs: number; whole?: boolean };
  } = {},
) {
  const chrome = new Chrome();
  const state = { session: "s1" as string | undefined, commits: 0 };
  const stream = new WindowStream(
    "w1",
    {
      cdp: () => chrome,
      session: () => state.session,
      sessions: () => (state.session === undefined ? [] : [state.session]),
      mark: () => state.commits,
      ...(options.recover === undefined ? {} : { recover: options.recover }),
    },
    options.tune,
  );
  return { chrome, state, stream };
}

describe("the window stream's pictures", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(1_790_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("carries the tab each picture is of, when it arrived and the port's count at that moment, and decodes it without a Buffer", async () => {
    const { chrome, state, stream } = setup();
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    state.commits = 4;
    chrome.frame("s1", 7);
    const first = await tap.frame();
    expect(first).toMatchObject({ session: "s1", mark: 4, at: 1_790_000_000_010, w: 100, h: 80, css: { width: 100, height: 80 } });
    expect(first.bytes[40]).toBe(7);
    // the window shows another tab: the next picture is of it, with its own count
    state.session = "s2";
    state.commits = 9;
    await vi.advanceTimersByTimeAsync(300);
    chrome.frame("s2", 8);
    const next = await tap.frame();
    expect(next).toMatchObject({ session: "s2", mark: 9 });
    expect(chrome.calls.some((each) => each.method === "Page.startScreencast" && each.session === "s2")).toBe(true);
    stream.stop();
  });

  it("gives a reader asked for pictures from now on none that the stream held, and `latest` each picture once", async () => {
    const { chrome, stream } = setup();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 1);
    const late = stream.tap({ fromNow: true });
    expect(late.latest()).toBeUndefined();
    const whole = stream.tap();
    expect(whole.latest()?.bytes[40]).toBe(1);
    expect(whole.latest()).toBeUndefined();
    chrome.frame("s1", 2);
    expect(late.latest()?.bytes[40]).toBe(2);
    expect(late.latest()).toBeUndefined();
    stream.stop();
  });

  it("takes a new capture of the page when asked, though the page sent a picture a moment ago", async () => {
    const { chrome, stream } = setup();
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 1);
    await tap.frame();
    const shots = chrome.count("Page.captureScreenshot");
    await vi.advanceTimersByTimeAsync(250);
    expect(chrome.count("Page.captureScreenshot")).toBe(shots);
    stream.refresh();
    await vi.advanceTimersByTimeAsync(10);
    expect(chrome.count("Page.captureScreenshot")).toBe(shots + 1);
    expect((await tap.frame()).bytes[40]).toBeGreaterThan(0);
    stream.stop();
  });

  it("keeps taking stills while the pictures a view refused are all that arrive, and holds them off again once a picture is shown", async () => {
    const { chrome, stream } = setup();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 1);
    // a view refused a picture (refresh): the page then sends its pictures faster than the still's interval, and none of them is shown
    stream.refresh();
    await vi.advanceTimersByTimeAsync(10);
    const shots = chrome.count("Page.captureScreenshot");
    for (let i = 0; i < 12; i += 1) {
      chrome.frame("s1", 2 + i);
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(chrome.count("Page.captureScreenshot")).toBeGreaterThanOrEqual(shots + 2);
    // one is shown: the pictures that arrive hold the still off, as they always did
    stream.shown();
    chrome.frame("s1", 30);
    const after = chrome.count("Page.captureScreenshot");
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(250);
      chrome.frame("s1", 40 + i);
    }
    expect(chrome.count("Page.captureScreenshot")).toBe(after);
    stream.stop();
  });

  it("takes every still of the page's whole viewport from its top-left when asked to, and with no clip otherwise", async () => {
    const shotsOf = async (whole: boolean | undefined) => {
      const { chrome, stream } = setup({
        tune: () => ({ quality: 60, maxWidth: 1280, maxHeight: 1600, ackGapMs: 90, ...(whole === undefined ? {} : { whole }) }),
      });
      stream.tap();
      stream.start();
      await vi.advanceTimersByTimeAsync(10);
      stream.refresh();
      await vi.advanceTimersByTimeAsync(10);
      stream.stop();
      return chrome.calls.filter((each) => each.method === "Page.captureScreenshot").map((each) => each.params.clip);
    };
    expect((await shotsOf(true)).every((clip) => JSON.stringify(clip) === JSON.stringify({ x: 0, y: 0, width: 100, height: 80, scale: 1 }))).toBe(true);
    expect((await shotsOf(true)).length).toBeGreaterThan(0);
    expect((await shotsOf(undefined)).every((clip) => clip === undefined)).toBe(true);
  });

  it("gives the picture it showed again when the page's renderer does not answer, and asks it nothing more while that is unanswered", async () => {
    const { chrome, state, stream } = setup();
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 5);
    const shown = await tap.frame();
    // (a navigation commits meanwhile: the picture is of the page before it, and says so)
    state.commits = 3;
    chrome.layout = "stalls";
    const asked = chrome.count("Page.getLayoutMetrics");
    stream.refresh();
    await vi.advanceTimersByTimeAsync(500);
    const again = await tap.frame();
    expect(again.seq).toBeGreaterThan(shown.seq);
    expect(again.bytes[40]).toBe(5);
    expect(again.session).toBe("s1");
    // (it is the same picture: it keeps the count and the time of the one it repeats, so no input made after the navigation reads it as newer)
    expect(again.mark).toBe(shown.mark);
    expect(again.at).toBe(shown.at);
    // (the layout command is still queued in Chrome: a second one is not sent behind it)
    await vi.advanceTimersByTimeAsync(3000);
    expect(chrome.count("Page.getLayoutMetrics")).toBe(asked + 1);
    stream.stop();
  });

  it("shows no picture of a tab the task let go of while the picture was being made", async () => {
    const { chrome, state, stream } = setup();
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    await tap.frame().catch(() => undefined);
    let release: () => void = () => undefined;
    chrome.shotGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen = stream.tap({ fromNow: true });
    stream.refresh();
    await vi.advanceTimersByTimeAsync(10);
    // the capture is in flight; the tab is let go of, and the window has no Sylo tab
    state.session = undefined;
    release();
    await vi.advanceTimersByTimeAsync(10);
    expect(seen.latest()).toBeUndefined();
    stream.stop();
  });

  it("makes its pictures as the settings it is given say, read when the screencast moves", async () => {
    let tune = { quality: 40, maxWidth: 700, maxHeight: 900, ackGapMs: 500 };
    const { chrome, state, stream } = setup({ tune: () => tune });
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    const start = chrome.calls.find((each) => each.method === "Page.startScreencast");
    expect(start?.params).toMatchObject({ quality: 40, maxWidth: 700, maxHeight: 900 });
    // Chrome's frames are acknowledged no sooner than the gap says
    chrome.frame("s1", 1);
    chrome.frame("s1", 2);
    await vi.advanceTimersByTimeAsync(100);
    expect(chrome.count("Page.screencastFrameAck")).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(chrome.count("Page.screencastFrameAck")).toBe(2);
    tune = { quality: 90, maxWidth: 400, maxHeight: 500, ackGapMs: 90 };
    state.session = "s2";
    await vi.advanceTimersByTimeAsync(300);
    expect(chrome.calls.findLast((each) => each.method === "Page.startScreencast")?.params).toMatchObject({ quality: 90, maxWidth: 400, maxHeight: 500 });
    stream.stop();
  });

  it("says the page is not live when its renderer crashes, brings the tab back, and takes the picture again once a real one arrives", async () => {
    const recovered: string[] = [];
    const { chrome, stream } = setup({ recover: (session) => recovered.push(session) });
    const told: (string | undefined)[] = [];
    stream.onBroken((broken) => told.push(broken));
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 1);
    await tap.frame();
    chrome.emit({ method: "Inspector.targetCrashed", params: {}, sessionId: "s1" });
    expect(told).toEqual(["crashed"]);
    expect(recovered).toEqual(["s1"]);
    expect(stream.space).toBeUndefined();
    // the screencast is started again on the reloaded tab, and its first picture ends the state
    const started = chrome.count("Page.startScreencast");
    await vi.advanceTimersByTimeAsync(500);
    expect(chrome.count("Page.startScreencast")).toBeGreaterThan(started);
    chrome.frame("s1", 2);
    expect(told).toEqual(["crashed", undefined]);
    stream.stop();
  });

  it("stops repeating the last picture when the renderer stays silent, and says so, so a frozen frame is never shown as live", async () => {
    const { chrome, stream } = setup();
    const told: (string | undefined)[] = [];
    stream.onBroken((broken) => told.push(broken));
    const tap = stream.tap();
    stream.start();
    await vi.advanceTimersByTimeAsync(10);
    chrome.frame("s1", 5);
    await tap.frame();
    chrome.layout = "stalls";
    stream.refresh();
    await vi.advanceTimersByTimeAsync(UNRESPONSIVE_MS + 3000);
    expect(told).toEqual(["unresponsive"]);
    expect(tap.latest()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(3000);
    expect(tap.latest()).toBeUndefined();
    stream.stop();
  });
});
