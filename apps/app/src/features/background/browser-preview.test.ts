import { describe, expect, test } from "vitest";

import { BOX_SCREEN } from "../../core/browser/views";
import {
  asksStills,
  CROP_RATIO,
  FRAME_MAX,
  frameSize,
  playsLive,
  previewRun,
  previewShape,
  waitsForBrowser,
  waitsForPerson,
  watchTap,
} from "./browser-preview";

const base = { live: true, closed: false, companion: false, hand: false, hasStill: false };

describe("what a browser task's detail shows of its browser", () => {
  test("a task at work shows the live frame with Watch and Take control", () => {
    expect(previewShape(base)).toEqual({ frame: "live", stream: true, cropRatio: CROP_RATIO, watch: true, take: true, note: null });
  });

  test("a task in the person's own Chrome plays its view as the cloud's browser does: nothing marks it as held for a press", () => {
    expect(playsLive(previewShape(base), { focused: true, leaving: false })).toEqual({ view: true, frame: true });
    expect(playsLive(previewShape(base), { focused: false, leaving: false })).toEqual({ view: false, frame: true });
    expect(playsLive(previewShape(base), { focused: true, leaving: true })).toEqual({ view: false, frame: false });
  });

  test("a task waiting on the person's hand shows Watch alone: Take control is the sheet's foot", () => {
    expect(previewShape({ ...base, hand: true })).toMatchObject({ frame: "live", watch: true, take: false });
  });

  test("a task that waits for a browser shows Watch alone: there is no browser to take over yet", () => {
    expect(previewShape({ ...base, noBrowser: true })).toMatchObject({ frame: "live", watch: true, take: false });
    expect(previewShape({ ...base, noBrowser: false })).toMatchObject({ take: true });
  });

  test("a task the person holds waits for nothing but them, so it is not one waiting for a browser", () => {
    const waiting = { live: true, status: "queued" };
    expect(waitsForBrowser(waiting, false)).toBe(true);
    expect(waitsForBrowser(waiting, false, true)).toBe(false);
  });

  test("a task that is over has no live view and no Watch, only its last still when there is one", () => {
    expect(previewShape({ ...base, live: false })).toMatchObject({ frame: "none", stream: false, watch: false, take: false });
    expect(previewShape({ ...base, live: false, hasStill: true })).toMatchObject({ frame: "still", stream: false, watch: false, take: false });
  });

  test("a browser that closed under a task still going shows no stream", () => {
    expect(previewShape({ ...base, closed: true, hasStill: true })).toMatchObject({ frame: "still", stream: false, watch: false });
  });

  test("a companion that cannot watch gets a line and neither button, whatever it holds", () => {
    expect(previewShape({ ...base, companion: true, hasStill: true })).toMatchObject({
      frame: "none",
      stream: false,
      watch: false,
      take: false,
      note: "companion",
    });
  });

  test("the frame follows the window's height, narrower still when a question sits above it", () => {
    expect(frameSize({ windowH: 1400, boxW: 340, asked: false })).toEqual({ width: FRAME_MAX, crop: FRAME_MAX * CROP_RATIO });
    expect(frameSize({ windowH: 900, boxW: 340, asked: false })).toEqual({ width: 288, crop: 180 });
    const asked = frameSize({ windowH: 900, boxW: 340, asked: true });
    expect(asked.crop).toBeLessThan(180);
    expect(frameSize({ windowH: 300, boxW: 340, asked: true }).crop).toBeGreaterThanOrEqual(100);
    // the frame is the desktop screen's shape, so the whole picture shows
    const { width, crop } = frameSize({ windowH: 900, boxW: 340, asked: false });
    expect(crop / width).toBeCloseTo(BOX_SCREEN.height / BOX_SCREEN.width, 2);
    expect(frameSize({ windowH: 900, boxW: 100, asked: false }).width).toBe(100);
  });
});

describe("when the detail asks for stills", () => {
  test("whenever the task has a browser, a closed one too, as its last still is sent only to a connection that has stills on", () => {
    expect(asksStills("run-1")).toBe(true);
    expect(asksStills(undefined)).toBe(false);
  });
});

describe("whose picture the detail draws", () => {
  test("the chat row's browser's run, or, for a browser task with no row in this chat, the task's own id", () => {
    expect(previewRun({ turnRun: "run-1", taskId: "run-1", browser: true })).toBe("run-1");
    // a task that ended while the app was away has no row: its last still is drawn straight from its run
    expect(previewRun({ turnRun: undefined, taskId: "run-2", browser: true })).toBe("run-2");
    expect(asksStills(previewRun({ turnRun: undefined, taskId: "run-2", browser: true }))).toBe(true);
  });

  test("a task that is no browser task has none, row or not", () => {
    expect(previewRun({ turnRun: undefined, taskId: "run-3", browser: false })).toBeUndefined();
  });

  test("with no row the frame is the still alone: no live view, no Watch", () => {
    const shape = previewShape({ live: false, closed: true, companion: false, hand: false, hasStill: true });
    expect(shape).toMatchObject({ frame: "still", stream: false, watch: false, take: false });
  });
});

describe("the live picture as the sheet leaves", () => {
  const live = previewShape(base);
  test("plays while the sheet stays, and hands its place to the still, asking the box for nothing, once it is on its way out", () => {
    expect(playsLive(live, { focused: true, leaving: false })).toEqual({ view: true, frame: true });
    expect(playsLive(live, { focused: true, leaving: true })).toEqual({ view: false, frame: false });
    expect(playsLive(live, { focused: false, leaving: false })).toEqual({ view: false, frame: true });
  });

  test("a task that is over never plays", () => {
    expect(playsLive(previewShape({ ...base, closed: true, hasStill: true }), { focused: true, leaving: false })).toEqual({ view: false, frame: false });
  });
});

describe("a task that waits for a browser", () => {
  const going = { live: true, status: "queued" } as const;

  test("waits for a browser when it is in line for one, with no hand-over to take and nothing asked of the person", () => {
    expect(waitsForBrowser(going, false)).toBe(true);
  });

  test("a task that waits on the person's answer is not in line for a browser: it needs them, and its frame says so, with no spinner", () => {
    const asking = { live: true, status: "needs" } as const;
    expect(waitsForBrowser(asking, false)).toBe(false);
    expect(waitsForPerson(asking)).toBe(true);
    expect(waitsForPerson(asking, true)).toBe(false);
    expect(waitsForPerson(going)).toBe(false);
    expect(waitsForPerson({ live: false, status: "needs" })).toBe(false);
  });

  test("is not waiting for a browser once it asks for the person, hands over, runs or ends", () => {
    expect(waitsForBrowser(going, true)).toBe(false);
    expect(waitsForBrowser({ ...going, hand: true }, false)).toBe(false);
    expect(waitsForBrowser({ live: true, status: "running" }, false)).toBe(false);
    expect(waitsForBrowser({ live: false, status: "queued" }, false)).toBe(false);
  });
});

describe("the detail's frame when the person's hands are full on another task", () => {
  // the app's tests have no Node types: the few calls this one makes, typed here
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
  const source = fs.readFileSync(url.fileURLToPath(new URL("./BrowserPreview.tsx", import.meta.url)), "utf8");

  test("says why under the frame, whole, and keeps neither the words nor a button in a box too small for them", () => {
    expect(source).toMatch(/handsFull && shape\.frame === "live" \?\s*\(\s*<Text[^>]*>\s*\{handsWaitText\(otherTitle\)\}/);
    expect(source).toMatch(/<LiveStage[\s\S]*?reasonBelow[\s\S]*?\/>/);
  });

  test("Watch hands the other task back and plays this one in one tap, where the full view would only ask", () => {
    expect(source).toMatch(/label=\{handsFull \? HANDS_WATCH_LABEL\(\) : t`Watch`\}/);
    expect(source).toMatch(/const watchPress = watchTap\(\{ handsFull, handBack: \(\) => handBackFor\(run, false\), open: onWatch \}\)/);
    // drawn without the full view's Watch too: a task with no chat row has none to open, and the words under the frame must have a button
    expect(source).toMatch(/\{shape\.watch && watchPress \? \(/);
    expect(source).toMatch(/onPress=\{watchPress\}/);
  });
});

describe("what the detail's Watch does", () => {
  test("with the hands full, it hands that task back and then opens the full view, as Watch does (not the same sheet with the same button)", () => {
    const calls: string[] = [];
    const tap = watchTap({ handsFull: true, handBack: () => calls.push("hand back"), open: () => calls.push("open") });
    tap?.();
    expect(calls).toEqual(["hand back", "open"]);
  });

  test("with the hands full and no full view to open, it still hands back", () => {
    const calls: string[] = [];
    watchTap({ handsFull: true, handBack: () => calls.push("hand back"), open: undefined })?.();
    expect(calls).toEqual(["hand back"]);
  });

  test("with the hands free it is the plain Watch, and nothing where the host cannot open one", () => {
    const calls: string[] = [];
    const open = () => calls.push("open");
    expect(watchTap({ handsFull: false, handBack: () => calls.push("hand back"), open })).toBe(open);
    expect(watchTap({ handsFull: false, handBack: () => calls.push("hand back"), open: undefined })).toBeUndefined();
  });
});
