// The pointer as a person's hands move it beside a plain click (the browser-box spec, rule 200), against the scripted Chrome of the windows tests: a double click, the
// right button with the browser's own menu kept shut, and a pointer brought over a node that presses nothing.
import { readObservation } from "@sylo/protocol/box/observation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import { advanceUntilSettled } from "./virtual-time.world.ts";
import { FakeChrome } from "./windows.fixtures.ts";

vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

const WHOLE = 42;
let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = WHOLE): RunningCall {
  calls += 1;
  return { callId: `h${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor };
}

interface Mouse {
  readonly type: string;
  readonly button: unknown;
  readonly buttons: unknown;
  readonly clickCount: unknown;
  readonly at: number;
}

/** A page with one button, "Go", and what Chrome was sent once the button's ref is known. */
async function page(): Promise<{ chrome: FakeChrome; driver: BrowserDriver; go: Record<string, unknown>; mouse: () => Mouse[]; scripts: () => string[] }> {
  vi.useFakeTimers();
  const chrome = new FakeChrome();
  const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
  await advanceUntilSettled(driver.act(call("open", { url: "https://shop.example.com/button" })));
  const read = readObservation(await advanceUntilSettled(driver.observe({}, call("observe"))));
  const found = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
  const from = chrome.sent.length;
  const times: number[] = [];
  const send = chrome.send.bind(chrome);
  chrome.send = async (method, params, options) => {
    times[chrome.sent.length] = performance.now();
    return send(method, params, options);
  };
  return {
    chrome,
    driver,
    go: { ref: String(found?.ref), role: "button", name: "Go" },
    mouse: () =>
      chrome.sent
        .map((each, index) => ({ each, index }))
        .filter(({ each, index }) => index >= from && each.method === "Input.dispatchMouseEvent" && each.params.type !== "mouseMoved")
        .map(({ each, index }) => ({
          type: String(each.params.type),
          button: each.params.button,
          buttons: each.params.buttons,
          clickCount: each.params.clickCount,
          at: times[index] ?? 0,
        })),
    scripts: () =>
      chrome.sent
        .slice(from)
        .filter((each) => each.method === "Runtime.callFunctionOn")
        .map((each) => String(each.params.functionDeclaration)),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a double click", () => {
  it("is two clicks of the left button at one point, the second counted as the second, a short moment apart", async () => {
    const { driver, go, mouse } = await page();
    const text = await advanceUntilSettled(driver.act(call("click", { ...go, count: 2 })));
    expect(text.split("\n")[0]).toBe(`Double-clicked ${String(go.ref)}.`);
    const events = mouse();
    expect(events.map((each) => [each.type, each.button, each.clickCount])).toEqual([
      ["mousePressed", "left", 1],
      ["mouseReleased", "left", 1],
      ["mousePressed", "left", 2],
      ["mouseReleased", "left", 2],
    ]);
    const gap = (events[2]?.at ?? 0) - (events[1]?.at ?? 0);
    expect(gap).toBeGreaterThanOrEqual(50);
    expect(gap).toBeLessThan(400);
  });

  it("is a plain click on a connection below minor 42, which is never sent the count", async () => {
    const { driver, go, mouse } = await page();
    const text = await advanceUntilSettled(driver.act(call("click", { ...go, count: 2 }, 41)));
    expect(text.split("\n")[0]).toBe(`Clicked ${String(go.ref)}.`);
    expect(mouse()).toHaveLength(2);
  });
});

describe("a right click", () => {
  it("presses the right button once, after shutting the browser's own menu with a fixed script that takes no argument", async () => {
    const { driver, go, mouse, scripts, chrome } = await page();
    const text = await advanceUntilSettled(driver.act(call("click", { ...go, button: "right" })));
    expect(text.split("\n")[0]).toBe(`Right-clicked ${String(go.ref)}.`);
    expect(mouse().map((each) => [each.type, each.button, each.buttons, each.clickCount])).toEqual([
      ["mousePressed", "right", 2, 1],
      ["mouseReleased", "right", 0, 1],
    ]);
    const menu = scripts().filter((script) => script.includes("contextmenu"));
    expect(menu).toHaveLength(1);
    expect(menu[0]).toContain("preventDefault");
    const sent = chrome.sent.find((each) => each.method === "Runtime.callFunctionOn" && String(each.params.functionDeclaration).includes("contextmenu"));
    expect(sent?.params.arguments).toEqual([]);
  });

  it("is refused like a click when something covers the node, and nothing is pressed", async () => {
    const { driver, go, mouse, chrome } = await page();
    chrome.topmost = 99;
    await expect(advanceUntilSettled(driver.act(call("click", { ...go, button: "right" })))).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    expect(mouse()).toEqual([]);
  });
});

describe("a hover", () => {
  it("brings the pointer over the node in steps and presses nothing, then answers with the page", async () => {
    const { driver, go, mouse, chrome } = await page();
    const before = chrome.sentOf("Input.dispatchMouseEvent").length;
    const text = await advanceUntilSettled(driver.act(call("hover", go)));
    expect(text.split("\n")[0]).toBe(`Moved the pointer over ${String(go.ref)}.`);
    expect(readObservation(text).ok).toBe(true);
    expect(mouse()).toEqual([]);
    const moves = chrome.sentOf("Input.dispatchMouseEvent").slice(before);
    expect(moves.length).toBeGreaterThanOrEqual(1);
    // The pointer ends at the node's middle (the fixture's box is 10,10 to 110,60).
    expect(moves.at(-1)?.params).toMatchObject({ type: "mouseMoved", x: 60, y: 35 });
  });

  it("names the node it was decided on: one the page changed since is refused, and one a menu covers once the pointer is there says so", async () => {
    const { driver, go, chrome } = await page();
    await expect(advanceUntilSettled(driver.act(call("hover", { ...go, name: "Stop" })))).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    chrome.onMouse = () => {
      chrome.topmost = 99;
    };
    await expect(advanceUntilSettled(driver.act(call("hover", go)))).rejects.toMatchObject({ code: "obscured" });
  });

  it("is an op a connection below minor 42 does not have", async () => {
    const { driver, go } = await page();
    await expect(advanceUntilSettled(driver.act(call("hover", go, 41)))).rejects.toMatchObject({ outcome: "refused", code: "unsupported" });
  });
});
