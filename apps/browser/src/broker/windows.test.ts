import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Windows (the browser-box spec, rules 120 to 125) against a scripted Chrome of several windows: how the driver names them, scopes a call to one,
// opens tabs and windows in them, adopts a pop-up into its opener's window, and keeps the display's window in front while it works in another.

import { decodeBase64url } from "@sylo/protocol/base64url";
import { BOX_MINOR, decodeFromBox, encodeFromSylo, type FromBoxFrame } from "@sylo/protocol/box/frames";
import { readObservation } from "@sylo/protocol/box/observation";
import {
  lookFromParts,
  readBoxLook,
  readBoxLookKept,
  readBoxWindowClosed,
  readBoxWindowOpened,
  readBoxWindowStill,
  readBoxWindowThumb,
} from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Calls, type RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Xdotool } from "./desktops.ts";
import type { Neko } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import { advanceUntilSettled } from "./virtual-time.world.ts";
import { FakeChrome } from "./windows.fixtures.ts";

// The driver's own waits (`delay` of node:timers/promises) run on the global timers here, so a test that fakes the timers moves them too.
vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = 7): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor };
}

const tabsOf = (text: string): string[] => {
  const read = readObservation(text);
  if (!read.ok) {
    throw new Error(`not an observation:\n${text}`);
  }
  return read.observation.tabs.map((tab) => `${tab.tab}${tab.current ? "*" : ""}`);
};

async function world(): Promise<{ chrome: FakeChrome; driver: BrowserDriver }> {
  const chrome = new FakeChrome();
  const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
  return { chrome, driver };
}

/** The window Chrome has active, by the name the driver gave it: a window's tabs are told apart by their numbers. */
const activeIs = (chrome: FakeChrome, window: number): void => {
  expect(chrome.active).toBe(window);
};

describe("naming windows", () => {
  it("names the first window w1, each new one the next number, and tabs keep their numbers across windows", async () => {
    const { driver, chrome } = await world();
    expect(await driver.tabs(call("tabs_list"))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    const second = readBoxWindowOpened(await driver.windowNew(call("window_new")));
    expect(second).toEqual({ window: "w2", tab: "t2" });
    expect(readBoxWindowOpened(await driver.windowNew(call("window_new", { url: "https://shop.example.com/cart" })))).toEqual({ window: "w3", tab: "t3" });
    expect(chrome.targets.get("T3")?.url).toBe("https://shop.example.com/cart");
    // The windows open behind the first, which stays what the display shows.
    activeIs(chrome, 1);
    expect(await driver.tabs(call("tabs_list", { window: "w3" }))).toBe('Tabs:\n  t3 (this one) "cart" https://shop.example.com/cart');
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w2" })))).toEqual(["t2*"]);
  });

  it("never gives a closed window's number again, and answers not_found for a window that isn't there", async () => {
    const { driver } = await world();
    await driver.windowNew(call("window_new"));
    expect(readBoxWindowClosed(await driver.windowClose(call("window_close", { window: "w2" })))).toBe("w2");
    expect(readBoxWindowOpened(await driver.windowNew(call("window_new")))?.window).toBe("w3");
    for (const window of ["w2", "w9"]) {
      await expect(driver.observe({}, call("observe", { window }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
      await expect(driver.tabs(call("tabs_list", { window }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
      await expect(driver.act(call("tabs_new", { window }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
      await expect(driver.windowClose(call("window_close", { window }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
    }
  });

  it("works a call without window in w1 only: once w1 is gone it is not_found, never another window", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.destroy("T1");
    for (const attempt of [
      () => driver.observe({}, call("observe")),
      () => driver.tabs(call("tabs_list")),
      () => driver.act(call("tabs_new")),
      () => driver.act(call("open", { url: "https://shop.example.com/" })),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
    }
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w2" })))).toEqual(["t2*"]);
    expect(chrome.sentOf("Page.navigate")).toEqual([]);
  });

  it("keeps the only window when its last tab goes, and opens a blank tab in it for the next call", async () => {
    const { driver, chrome } = await world();
    chrome.destroy("T1");
    expect(tabsOf(await driver.observe({}, call("observe")))).toEqual(["t2*"]);
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w1" })))).toEqual(["t2*"]);
  });

  it("gives a view the session of a window's own tab, and none for a window whose tabs are gone: a view never makes the blank tab it would show", async () => {
    const { driver, chrome } = await world();
    const before = await driver.sessionOf("w1");
    expect(before).toBeTruthy();
    chrome.destroy("T1");
    const tabs = chrome.targets.size;
    await expect(driver.sessionOf("w1")).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
    await expect(driver.sessionOf()).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
    // nothing was made for the view; a call of the task makes the blank tab, and then there is a tab of the window to show
    expect(chrome.targets.size).toBe(tabs);
    expect(tabsOf(await driver.observe({}, call("observe")))).toEqual(["t2*"]);
    expect(await driver.sessionOf("w1")).not.toBe(before);
  });

  it("names a window after a Chrome started again with the next number, so no number is used twice in a start", async () => {
    const numbers = { next: 1 };
    const first = new FakeChrome();
    const driver = await BrowserDriver.attach(first as unknown as Cdp, numbers);
    await driver.windowNew(call("window_new"));
    const second = new FakeChrome();
    const fresh = await BrowserDriver.attach(second as unknown as Cdp, numbers);
    expect(await fresh.tabs(call("tabs_list"))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    expect(await fresh.tabs(call("tabs_list", { window: "w3" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    for (const window of ["w1", "w2"]) {
      await expect(fresh.tabs(call("tabs_list", { window }))).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
    }
    expect(readBoxWindowOpened(await fresh.windowNew(call("window_new")))).toEqual({ window: "w4", tab: "t2" });
  });

  it("joins a pop-up Chrome opened as a window of its own to its opener's window as a tab, without a new window", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.popupWindow("T2");
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 "" about:blank\n  t3 (this one) "" about:blank');
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    await expect(driver.tabs(call("tabs_list", { window: "w3" }))).rejects.toMatchObject({ code: "not_found" });
    expect(readBoxWindowOpened(await driver.windowNew(call("window_new")))?.window).toBe("w3");
    // The display still shows the front window, as it did before the pop-up.
    activeIs(chrome, 1);
  });

  it("does not keep a window apart from a hold whose Chrome window carries a tab of a third window (rule 17)", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.windowNew(call("window_new"));
    expect(driver.apartFrom("w1", "w2")).toBe(true);
    // w3's page is in a pop-up window, and opens a link: Chrome puts it in the tabbed window last active, w1's, and it joins w3
    chrome.popupWindow("T3");
    chrome.linkInto("T4", 1);
    await driver.settled();
    expect(await driver.tabs(call("tabs_list", { window: "w3" }))).toContain("t5");
    // the hold could not take w1's Chrome window without w3's tab, so no other window is apart from it
    expect(driver.apartFrom("w1", "w2")).toBe(false);
  });

  it("joins a tab to its opener's window whichever Chrome window Chrome put it in", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.linkInto("T1", 2);
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 "" about:blank\n  t3 (this one) "" about:blank');
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 (this one) "" about:blank');
    // Chrome's own choice made window 2 the active one: the display's window is put back.
    activeIs(chrome, 1);
  });

  it("gives a window opening a tab its own tab, never the one another window's pop-up link put in its Chrome window", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    // While w2 opens a tab, a page of w1's pop-up opens a link that Chrome puts in w2's Chrome window.
    chrome.duringOpen = () => chrome.linkInto("T1", 2);
    await driver.act(call("tabs_new", { window: "w2" }));
    await driver.tabs(call("tabs_list", { window: "w1" }));
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 "" about:blank\n  t3 (this one) "" about:blank');
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 "" about:blank\n  t4 (this one) "" about:blank');
    activeIs(chrome, 1);
  });

  it("opens a window's new tab in the window's own Chrome window, not the one a pop-up link of its page put in another's, and the other's in its own", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    // w2's pop-up link is put by Chrome in w1's Chrome window: t3 is w2's, and w2's current tab, but it is in Chrome window 1.
    chrome.linkInto("T2", 1);
    expect(chrome.targets.get("T3")?.window).toBe(1);
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 "" about:blank\n  t3 (this one) "" about:blank');
    // w2 opens a tab: a page in Chrome window 2 opens it, not t3, whose Chrome window is w1's.
    await driver.act(call("tabs_new", { window: "w2" }));
    const opener = chrome.sentOf("Runtime.evaluate").find((each) => String(each.params.expression).includes("window.open"));
    expect(opener?.sessionId).toBe(chrome.targets.get("T2")?.session);
    expect(chrome.targets.get("T4")?.window).toBe(2);
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 "" about:blank\n  t3 "" about:blank\n  t4 (this one) "" about:blank');
    // w1 opens a tab: in Chrome window 1 and in w1's list alone.
    await driver.act(call("tabs_new", { window: "w1" }));
    expect(chrome.targets.get("T5")?.window).toBe(1);
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 "" about:blank\n  t5 (this one) "" about:blank');
    // The display's window is where it was.
    activeIs(chrome, 1);
  });

  it("keeps a window's Chrome window when its last tab in it closes while a pop-up link's tab of it is in another: a blank tab takes its place there", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.linkInto("T2", 1);
    expect(chrome.targets.get("T3")?.window).toBe(1);
    // t2 is w2's only tab in Chrome window 2: closing it must not close that Chrome window, and so w2's way to open tabs in it.
    const closed = await driver.act(call("tabs_close", { window: "w2", tab: "t2" }));
    expect(closed).toContain("Closed t2.");
    expect(chrome.targets.has("T2")).toBe(false);
    expect(chrome.targets.get("T4")?.window).toBe(2);
    // The window's current tab is still the one it was.
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t3 (this one) "" about:blank\n  t4 "" about:blank');
    // The next tab is opened by the blank tab, in Chrome window 2.
    await driver.act(call("tabs_new", { window: "w2" }));
    const opener = chrome
      .sentOf("Runtime.evaluate")
      .filter((each) => String(each.params.expression).includes("window.open"))
      .at(-1);
    expect(opener?.sessionId).toBe(chrome.targets.get("T4")?.session);
    expect(chrome.targets.get("T5")?.window).toBe(2);
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
  });

  it("opens a tab by a pop-up link's tab in another Chrome window only when the window has no page in its own, as a last resort", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.linkInto("T2", 1);
    // The page in w2's own Chrome window closes itself: only t3, in Chrome window 1, is left.
    await driver.tabs(call("tabs_list", { window: "w2" }));
    chrome.destroy("T2");
    await driver.act(call("tabs_new", { window: "w2" }));
    const opener = chrome.sentOf("Runtime.evaluate").find((each) => String(each.params.expression).includes("window.open"));
    expect(opener?.sessionId).toBe(chrome.targets.get("T3")?.session);
    expect(chrome.targets.get("T4")?.window).toBe(1);
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t3 "" about:blank\n  t4 (this one) "" about:blank');
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
  });

  it("opens no blank tab for a window's last tab in its Chrome window when no page of that Chrome window can open one, and closes the tab", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.linkInto("T2", 1);
    // t2's page can't open a tab: the blank tab is not opened by t3 in the other Chrome window instead.
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Page.createIsolatedWorld" && options?.sessionId === chrome.targets.get("T2")?.session) {
        throw new Error("no world");
      }
      return send(method, params, options);
    };
    await driver.act(call("tabs_close", { window: "w2", tab: "t2" }));
    expect(chrome.targets.size).toBe(2);
    expect([...chrome.targets.values()].map((each) => each.id).sort()).toEqual(["T1", "T3"]);
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t3 (this one) "" about:blank');
  });

  it("shows a window by a tab of its own in its Chrome window, not one a pop-up link put in another", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.linkInto("T2", 1);
    expect(await driver.tabs(call("tabs_list", { window: "w2" }))).toBe('Tabs:\n  t2 "" about:blank\n  t3 (this one) "" about:blank');
    await driver.showWindow("w2");
    expect(chrome.sentOf("Target.activateTarget").at(-1)?.params.targetId).toBe("T2");
    activeIs(chrome, 2);
  });

  it("shows the tab a page of the window made current while it was being brought to the front (rule 17)", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    const send = chrome.send.bind(chrome);
    let opened = false;
    chrome.send = async (method, params, options) => {
      const sent = await send(method, params, options);
      if (method === "Target.activateTarget" && params?.targetId === "T2" && !opened) {
        opened = true;
        chrome.popup("T2");
      }
      return sent;
    };
    await driver.showWindow("w2");
    expect(chrome.sentOf("Target.activateTarget").at(-1)?.params.targetId).toBe("T3");
  });

  it("keeps the window shown before when another can't be shown, and brings that one back in front", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Target.activateTarget" && params?.targetId === "T2") {
        throw new Error("gone");
      }
      return send(method, params, options);
    };
    await expect(driver.showWindow("w2")).rejects.toThrow();
    chrome.send = send;
    chrome.popup("T2");
    await driver.observe({}, call("observe", { window: "w2" }));
    activeIs(chrome, 1);
  });

  it("names no window past w999: window_new is refused and the state file never holds a larger number", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bshare-cap-"));
    const file = join(dir, "windows");
    try {
      writeFileSync(file, "AAAAAAAAAAAAAAAAAAAAAA 997\n");
      const { run } = await box({ windowState: file });
      expect(readBoxWindowOpened(String((await run("window_new")).text))?.window).toBe("w999");
      expect(readFileSync(file, "utf8").trim()).toBe("AAAAAAAAAAAAAAAAAAAAAA 999");
      expect(await run("window_new")).toMatchObject({ outcome: "refused", code: "busy" });
      expect(readFileSync(file, "utf8").trim()).toBe("AAAAAAAAAAAAAAAAAAAAAA 999");
      await expect(box({ windowState: file })).rejects.toMatchObject({ code: "failed" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("goes on numbering past the largest number of a window file that does not read, and writes the file whole", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bshare-torn-"));
    const file = join(dir, "windows");
    const start = "AAAAAAAAAAAAAAAAAAAAAA";
    try {
      // Cut half way, as a kill between the old code's truncate and write left it: the broker's Chrome has one window, which takes the next number.
      writeFileSync(file, `${start} 41 7x\n`);
      const first = await box({ windowState: file });
      expect(await first.run("tabs_list", { window: "w1" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await first.run("tabs_list", { window: "w42" })).toHaveProperty("text");
      expect(readBoxWindowOpened(String((await first.run("window_new")).text))?.window).toBe("w43");
      // The file is whole again, and nothing else is left in its folder.
      expect(readFileSync(file, "utf8")).toBe(`${start} 43\n`);
      expect(readdirSync(dir)).toEqual(["windows"]);

      // A number past the cap holds at the cap; a file with no number in it, or none at all, has lost no number.
      writeFileSync(file, `${start} 99999\n`);
      await expect(box({ windowState: file })).rejects.toMatchObject({ code: "failed" });
      writeFileSync(file, "");
      expect(await (await box({ windowState: file })).run("tabs_list", { window: "w1" })).toHaveProperty("text");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("closes a pop-up window whose opener it doesn't know, as no window is the box's but the ones it made", async () => {
    const { driver, chrome } = await world();
    chrome.popupWindow("T1", false);
    expect(await driver.tabs(call("tabs_list"))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    expect(chrome.sentOf("Target.closeTarget").map((each) => each.params.targetId)).toEqual(["T2"]);
    expect(readBoxWindowOpened(await driver.windowNew(call("window_new")))?.window).toBe("w2");
  });

  it("enables focus emulation on every tab's session as it adopts it, so a window behind another renders and takes input", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2" }));
    const sessions = chrome.sentOf("Emulation.setFocusEmulationEnabled");
    expect(sessions.map((each) => each.params.enabled)).toEqual([true, true, true]);
    expect(new Set(sessions.map((each) => each.sessionId)).size).toBe(3);
  });
});

describe("scoping a call to a window", () => {
  it("lists only a window's tabs, and tabs_new opens in the window named without bringing it or any tab of another window forward", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    const opened = await driver.act(call("tabs_new", { window: "w2", url: "https://shop.example.com/b" }));
    expect(opened.split("\n")[0]).toBe("Opened https://shop.example.com/b in new tab t3.");
    expect(tabsOf(opened)).toEqual(["t2", "t3*"]);
    // The page's tab opened in the window of the page that opened it; the display's window is where it was.
    expect(chrome.targets.get("T3")?.window).toBe(2);
    activeIs(chrome, 1);
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    // Without a window the call works in the first one, as before.
    expect(tabsOf(await driver.observe({}))).toEqual(["t1*"]);
    expect(await driver.tabs(call("tabs_list"))).toBe('Tabs:\n  t1 (this one) "" about:blank');
  });

  it("opens in a window by a page of that window, with no opener and no other tab brought forward", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2" }));
    const opening = chrome.sentOf("Runtime.evaluate").find((each) => String(each.params.expression).includes("window.open"));
    expect(opening?.params).toMatchObject({ userGesture: true });
    expect(String(opening?.params.expression)).toContain("noopener");
    expect(opening?.sessionId).toBe(chrome.targets.get("T2")?.session);
    // The front window is put back once after window_new and once after the page opened its tab: never another window.
    expect(chrome.sentOf("Target.activateTarget").map((each) => chrome.targets.get(String(each.params.targetId))?.window)).toEqual([1, 1]);
  });

  it("opens a tab in a box of one window as Chrome does, with no page opening it", async () => {
    const { driver, chrome } = await world();
    const opened = await driver.act(call("tabs_new"));
    expect(tabsOf(opened)).toEqual(["t1", "t2*"]);
    expect(chrome.sentOf("Runtime.evaluate").some((each) => String(each.params.expression).includes("window.open"))).toBe(false);
    expect(chrome.sentOf("Target.createTarget")).toHaveLength(1);
  });

  it("switches and closes only tabs of the window named, and a window's switch leaves another window's current tab alone", async () => {
    const { driver } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2" }));
    await expect(driver.act(call("tabs_switch", { window: "w1", tab: "t2" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(driver.act(call("tabs_close", { window: "w1", tab: "t3" }))).rejects.toMatchObject({ code: "not_found" });
    await expect(driver.act(call("tabs_switch", { tab: "t3" }))).rejects.toMatchObject({ code: "not_found" });
    expect(tabsOf(await driver.act(call("tabs_switch", { window: "w2", tab: "t2" })))).toEqual(["t2*", "t3"]);
    expect(tabsOf(await driver.observe({}))).toEqual(["t1*"]);
  });

  it("lists a window's tabs as data for a viewer, the one its calls work in marked, and never a tab of another window", async () => {
    const { driver } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2", url: "https://shop.example.com/b" }));
    const listed = await driver.tabList("w2");
    // (the window's blank starter tab, t2, is no tab to choose)
    expect(listed.map((tab) => [tab.id, tab.current])).toEqual([["t3", true]]);
    expect(listed[0]?.url).toBe("https://shop.example.com/b");
    expect((await driver.tabList("w1")).map((tab) => tab.id)).toEqual(["t1"]);
    // no name is the first window, as for a call
    expect((await driver.tabList()).map((tab) => tab.id)).toEqual(["t1"]);
    await expect(driver.tabList("w9")).rejects.toMatchObject({ code: "not_found" });
  });

  it("makes the tab a viewer's person chooses the window's current one and brings it forward, and chooses no tab of another window", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2", url: "https://shop.example.com/c" }));
    const before = chrome.sentOf("Target.activateTarget").length;
    expect(await driver.chooseTab("w2", "t2")).toBe(true);
    expect((await driver.tabList("w2")).map((tab) => [tab.id, tab.current])).toEqual([
      ["t2", true],
      ["t3", false],
    ]);
    expect(chrome.sentOf("Target.activateTarget").length).toBe(before + 1);
    expect(chrome.sentOf("Target.activateTarget").at(-1)?.params.targetId).toBe("T2");
    // a tab the window does not have, or another window's, is not chosen and brings nothing forward
    expect(await driver.chooseTab("w2", "t1")).toBe(false);
    expect(await driver.chooseTab("w1", "t3")).toBe(false);
    expect(await driver.chooseTab("w2", "t99")).toBe(false);
    expect(chrome.sentOf("Target.activateTarget").length).toBe(before + 1);
    // the window the task's calls work in is the chosen tab now
    const listing = await driver.tabs(call("tabs_list", { window: "w2" }));
    expect(listing).toMatch(/ {2}t2 \(this one\) /);
    expect(listing).toMatch(/ {2}t3 "/);
    expect(listing).not.toMatch(/ {2}t3 \(this one\)/);
  });

  it("activates a tab it switches to only in the window the display shows", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("tabs_new"));
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2" }));
    const before = chrome.sentOf("Target.activateTarget").length;
    await driver.act(call("tabs_switch", { window: "w2", tab: "t3" }));
    expect(chrome.sentOf("Target.activateTarget")).toHaveLength(before);
    await driver.act(call("tabs_switch", { tab: "t1" }));
    expect(chrome.sentOf("Target.activateTarget").at(-1)?.params.targetId).toBe("T1");
    expect(chrome.sentOf("Target.activateTarget")).toHaveLength(before + 1);
  });

  it("replaces a window's last tab with a blank one in that window, and never closes the window by it", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    const closed = await driver.act(call("tabs_close", { window: "w2", tab: "t2" }));
    expect(tabsOf(closed)).toEqual(["t3*"]);
    expect(chrome.targets.get("T3")?.window).toBe(2);
    expect(await driver.tabs(call("tabs_list", { window: "w1" }))).toBe('Tabs:\n  t1 (this one) "" about:blank');
    // Closing a window's current tab makes the one beside it current.
    await driver.act(call("tabs_new", { window: "w2" }));
    expect(tabsOf(await driver.act(call("tabs_close", { window: "w2", tab: "t4" })))).toEqual(["t3*"]);
  });

  it("makes a tab a page opens its opener's window's current tab, and the front window's stays", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.popup("T2");
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w2" })))).toEqual(["t2", "t3*"]);
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w1" })))).toEqual(["t1*"]);
    // Chrome made the pop-up's window the active one: the display's window is brought back.
    activeIs(chrome, 1);
    chrome.popup("T1");
    expect(tabsOf(await driver.observe({}))).toEqual(["t1", "t4*"]);
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w2" })))).toEqual(["t2", "t3*"]);
  });

  it("reports only the tab its own window opened in an action line, not one a page of another window opened meanwhile", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    const first = driver.act(call("tabs_new", { window: "w1" }));
    chrome.popup("T2");
    // The pop-up may be numbered before or after the tab the call opens (the call reads the page before it acts): the line names only its own.
    const line = (await first).split("\n")[0] ?? "";
    expect(line).toMatch(/^Opened new tab t[34]\.$/u);
    expect(tabsOf(await driver.observe({}, call("observe", { window: "w1" })))).toEqual(["t1", `${line.slice("Opened new tab ".length, -1)}*`]);
  });

  it("keeps a tab another window's page opens while the box opens one of its own", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    chrome.duringOpen = () => {
      chrome.duringOpen = undefined;
      chrome.popup("T1");
    };
    const opened = await driver.act(call("tabs_new", { window: "w2" }));
    expect(tabsOf(opened)).toEqual(["t2", "t3*"]);
    expect(tabsOf(await driver.observe({}))).toEqual(["t1", "t4*"]);
  });
});

describe("clicking in a window behind", () => {
  it("brings the display's window back in front once a click made Chrome activate the other, and does nothing for a click in the front window", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("open", { url: "https://shop.example.com/button" }));
    await driver.windowNew(call("window_new", { url: "https://shop.example.com/button" }));
    const refOf = async (window: string): Promise<{ ref: string; role: string; name: string }> => {
      const read = readObservation(await driver.observe({}, call("observe", { window })));
      const found = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
      return { ref: String(found?.ref), role: "button", name: "Go" };
    };
    const behind = await refOf("w2");
    const before = chrome.sentOf("Target.activateTarget").length;
    await driver.act(call("click", { window: "w2", ...behind }));
    const pressed = chrome.sentOf("Input.dispatchMouseEvent").find((each) => each.params.type === "mousePressed");
    expect(pressed?.sessionId).toBe(chrome.targets.get("T2")?.session);
    activeIs(chrome, 1);
    expect(
      chrome
        .sentOf("Target.activateTarget")
        .slice(before)
        .map((each) => each.params.targetId),
    ).toEqual(["T1"]);

    const front = await refOf("w1");
    const after = chrome.sentOf("Target.activateTarget").length;
    await driver.act(call("click", { ...front }));
    activeIs(chrome, 1);
    expect(chrome.sentOf("Target.activateTarget")).toHaveLength(after);
    // A ref of one window's page is not another's.
    await expect(driver.act(call("click", { window: "w1", ...behind }))).rejects.toMatchObject({ outcome: "refused", code: "stale_ref" });
  });
});

describe("a click's cadence", () => {
  // On virtual time (the timers, Date and performance faked together): the pauses of a click, and what they add up to, are read off a clock the
  // test moves, so no runner's load can make a click late or early.
  afterEach(() => {
    vi.useRealTimers();
  });

  interface Seen {
    readonly method: "Input.dispatchMouseEvent" | "DOM.getNodeForLocation";
    readonly type: string;
    readonly at: number;
    readonly x: number;
    readonly y: number;
  }

  /** The page "Go" button's world, with every mouse event and every look at what is on top recorded in order. */
  async function clicking(): Promise<{ chrome: FakeChrome; seen: Seen[]; click: () => Promise<unknown> }> {
    vi.useFakeTimers();
    const { driver, chrome } = await world();
    await advanceUntilSettled(driver.act(call("open", { url: "https://shop.example.com/button" })));
    const read = readObservation(await advanceUntilSettled(driver.observe({}, call("observe", {}))));
    const found = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
    const seen: Seen[] = [];
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Input.dispatchMouseEvent" || method === "DOM.getNodeForLocation") {
        seen.push({ method, type: String(params?.type ?? ""), at: performance.now(), x: Number(params?.x), y: Number(params?.y) });
      }
      return send(method, params, options);
    };
    return { chrome, seen, click: () => advanceUntilSettled(driver.act(call("click", { ref: String(found?.ref), role: "button", name: "Go" }))) };
  }
  const moves = (seen: readonly Seen[]): Seen[] => seen.filter((each) => each.type === "mouseMoved");
  const centreAt = (x: number, y: number): number[] => [x - 50, y - 25, x + 50, y - 25, x + 50, y + 25, x - 50, y + 25];

  it("moves the pointer to the target in steps, holds the button for a moment, and adds well under a quarter of a second", async () => {
    const { seen, click } = await clicking();
    await click();
    const events = seen.filter((each) => each.method === "Input.dispatchMouseEvent");
    const types = events.map((each) => each.type);
    expect(types.slice(-2)).toEqual(["mousePressed", "mouseReleased"]);
    expect(types.filter((each) => each === "mouseMoved").length).toBeGreaterThanOrEqual(3);
    const pressed = events.find((each) => each.type === "mousePressed");
    const released = events.find((each) => each.type === "mouseReleased");
    // The pointer arrives where the button is pressed, and was somewhere else before.
    expect(moves(seen).at(-1)).toMatchObject({ x: pressed?.x, y: pressed?.y });
    expect(moves(seen)[0]).not.toMatchObject({ x: pressed?.x, y: pressed?.y });
    expect((released?.at ?? 0) - (pressed?.at ?? 0)).toBeGreaterThanOrEqual(30);
    // The steps have a pause between them, as a hand's do: never a burst.
    const gaps = moves(seen)
      .slice(1)
      .map((each, index) => each.at - (moves(seen)[index]?.at ?? 0));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3);
    // From the first step of the pointer to the button let go: all that a click adds, on the faked clock (at most 93 ms of waiting).
    expect((released?.at ?? 0) - (events[0]?.at ?? 0)).toBeLessThan(250);
  });

  it("presses at the point it checked was on top, looked at again after the pointer's last move", async () => {
    const { seen, click } = await clicking();
    await click();
    const pressedAt = seen.findIndex((each) => each.type === "mousePressed");
    const pressed = seen[pressedAt];
    const lastMove = seen.map((each) => each.type).lastIndexOf("mouseMoved");
    const looks = seen.map((each, index) => (each.method === "DOM.getNodeForLocation" ? index : -1)).filter((index) => index >= 0);
    // One look before the pointer starts, and one between its last move and the press, both at the point that is pressed.
    expect(looks.length).toBe(2);
    expect(looks[0]).toBeLessThan(seen.findIndex((each) => each.type === "mouseMoved"));
    expect(looks[1]).toBeGreaterThan(lastMove);
    expect(looks[1]).toBeLessThan(pressedAt);
    for (const index of looks) {
      expect(seen[index]).toMatchObject({ x: Math.round(pressed?.x ?? NaN), y: Math.round(pressed?.y ?? NaN) });
    }
  });

  it("presses nothing when a hover on the way opens a menu over the button", async () => {
    const { chrome, seen, click } = await clicking();
    // The "Go" button has an "Account menu" up and to the left of it whose hover shows a dropdown over the button: after the first move, what is on top is the menu's item.
    chrome.onMouse = (type) => {
      if (type === "mouseMoved") {
        chrome.topmost = 99;
      }
    };
    await expect(click()).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    expect(seen.filter((each) => each.type === "mousePressed" || each.type === "mouseReleased")).toEqual([]);
    expect(moves(seen).length).toBeGreaterThanOrEqual(3);
  });

  it("presses when the pointer's way only crosses what is not over the button", async () => {
    const { chrome, seen, click } = await clicking();
    chrome.onMouse = (type) => {
      if (type === "mouseMoved") {
        chrome.topmost = 10;
      }
    };
    await click();
    expect(seen.filter((each) => each.type === "mousePressed")).toHaveLength(1);
  });

  /** Each time the box scrolls the button to the middle of the view, by the fixed script of rule 38. */
  const centrings = (chrome: FakeChrome): number =>
    chrome.sentOf("Runtime.callFunctionOn").filter((each) => String(each.params.functionDeclaration).includes('block: "center"')).length;

  it("presses a button a bar covers in view once it is in the middle of the view, looked at again there", async () => {
    const { chrome, seen, click } = await clicking();
    // A bar fixed over the page's edge covers the button where scrolling it into view left it; in the middle of the view nothing does.
    chrome.topmost = 99;
    chrome.onSend = (method) => {
      if (method === "Runtime.callFunctionOn" && centrings(chrome) > 0) {
        chrome.topmost = 10;
      }
    };
    const started = performance.now();
    await click();
    expect(centrings(chrome)).toBe(1);
    expect(seen.filter((each) => each.type === "mousePressed")).toHaveLength(1);
    // No wait for a passing layer was needed: the press comes well within the moment the box would have given one.
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("presses nothing at a button still covered in the middle of the view, and says so at once", async () => {
    const { chrome, seen, click } = await clicking();
    // A dialog over the page: the cover stays.
    chrome.topmost = 99;
    const started = performance.now();
    await expect(click()).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    // Two looks, in view and in the middle of the view, with no wait between, and the pointer never set out.
    expect(performance.now() - started).toBeLessThan(300);
    expect(centrings(chrome)).toBe(1);
    expect(seen.filter((each) => each.method === "DOM.getNodeForLocation")).toHaveLength(2);
    expect(seen.filter((each) => each.method === "Input.dispatchMouseEvent")).toEqual([]);
  });

  it("clicks a link that takes no clicks at its middle, where its row's own content is on top", async () => {
    const { chrome, seen, click } = await clicking();
    // A results list: each row's link is an accessible layer with pointer-events: none, its row's visible content beside it in their parent.
    chrome.topmost = 99;
    chrome.row = { pointerEvents: "none", cover: { tagName: "DIV" }, within: "parent", wrapper: { class: "row-content" } };
    await click();
    expect(centrings(chrome)).toBe(0);
    expect(seen.filter((each) => each.type === "mousePressed")).toMatchObject([{ x: 60, y: 35 }]);
  });

  const controls: readonly {
    readonly cover: { readonly tagName: string; readonly attributes?: Record<string, string> };
    readonly wrapper?: Record<string, string>;
  }[] = [
    { cover: { tagName: "BUTTON" } },
    { cover: { tagName: "A", attributes: { href: "https://shop.example.com/other" } } },
    { cover: { tagName: "INPUT", attributes: { type: "checkbox" } } },
    { cover: { tagName: "LABEL" } },
    { cover: { tagName: "DIV", attributes: { role: "tab" } } },
    { cover: { tagName: "SPAN", attributes: { tabindex: "0" } } },
    { cover: { tagName: "DIV", attributes: { contenteditable: "true" } } },
    { cover: { tagName: "DIV", attributes: { onclick: "go()" } } },
    // A control around the cover, below the parent the two share.
    { cover: { tagName: "SPAN" }, wrapper: { role: "button" } },
  ];

  for (const control of controls) {
    it(`presses nothing beside a link that takes no clicks when what is on top is a control of its own: ${JSON.stringify(control)}`, async () => {
      const { chrome, seen, click } = await clicking();
      chrome.topmost = 99;
      chrome.row = { pointerEvents: "none", within: "parent", ...control };
      const started = performance.now();
      await expect(click()).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
      expect(performance.now() - started).toBeLessThan(300);
      expect(seen.filter((each) => each.method === "Input.dispatchMouseEvent")).toEqual([]);
    });
  }

  it("presses nothing at a link that takes clicks when its row's content covers it, nor at one covered from outside its own parent", async () => {
    for (const row of [
      { pointerEvents: "auto", cover: { tagName: "DIV" }, within: "parent" },
      { pointerEvents: "none", cover: { tagName: "DIV" }, within: "elsewhere" },
    ] as const) {
      const { chrome, seen, click } = await clicking();
      chrome.topmost = 99;
      chrome.row = row;
      const started = performance.now();
      await expect(click(), JSON.stringify(row)).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
      expect(performance.now() - started).toBeLessThan(300);
      expect(seen.filter((each) => each.method === "Input.dispatchMouseEvent")).toEqual([]);
    }
  });

  it("presses nothing when a hover on the way puts something from outside the row over the link's middle", async () => {
    const { chrome, seen, click } = await clicking();
    chrome.topmost = 99;
    chrome.row = { pointerEvents: "none", cover: { tagName: "DIV" }, within: "parent" };
    chrome.onMouse = (type) => {
      if (type === "mouseMoved") {
        chrome.row = { pointerEvents: "none", cover: { tagName: "DIV" }, within: "elsewhere" };
      }
    };
    await expect(click()).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    expect(seen.filter((each) => each.type === "mousePressed" || each.type === "mouseReleased")).toEqual([]);
  });

  it("starts the next click's path where the last click left the pointer", async () => {
    const { chrome, seen, click } = await clicking();
    await click();
    seen.length = 0;
    chrome.quad = centreAt(500, 300);
    await click();
    // The pointer comes from the button at (60, 35), not from up and to the left of (500, 300), which is where an unknown start is.
    expect(moves(seen)[0]?.x).toBeLessThan(200);
    expect(moves(seen).at(-1)).toMatchObject({ x: 500, y: 300 });
  });

  it("says once that a pointer already on the button is there, and does so for one less than a pixel away", async () => {
    const { chrome, seen, click } = await clicking();
    await click();
    seen.length = 0;
    await click();
    expect(moves(seen)).toMatchObject([{ x: 60, y: 35 }]);
    expect(seen.map((each) => each.type).lastIndexOf("mouseMoved")).toBeLessThan(seen.findIndex((each) => each.type === "mousePressed"));
    seen.length = 0;
    chrome.quad = centreAt(60.5, 35);
    await click();
    expect(moves(seen)).toMatchObject([{ x: 60.5, y: 35 }]);
  });

  it("keeps the pointer's way inside the page, even from a place the page has shrunk away from", async () => {
    const { chrome, seen, click } = await clicking();
    chrome.quad = centreAt(900, 400);
    await click();
    seen.length = 0;
    // The viewer made the screen smaller: the remembered pointer is outside the page now.
    chrome.viewWidth = 300;
    chrome.quad = centreAt(100, 35);
    await click();
    const way = moves(seen);
    expect(way.length).toBeGreaterThanOrEqual(3);
    for (const point of way) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(299);
      expect(point.y).toBeGreaterThanOrEqual(0);
    }
  });

  it("brings the pointer to a custom list's option in steps and checks it again before the press, as for any click", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("open", { url: "https://shop.example.com/select" }));
    const read = readObservation(await driver.observe({}, call("observe", {})));
    const found = read.ok ? read.observation.nodes.find((each) => each.role === "combobox") : undefined;
    const ask = { ref: String(found?.ref), role: "combobox", name: "Colour", option: "Green" };
    const types: string[] = [];
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Input.dispatchMouseEvent" || method === "DOM.getNodeForLocation") {
        types.push(method === "DOM.getNodeForLocation" ? "look" : String(params?.type));
      }
      return send(method, params, options);
    };
    expect(await driver.act(call("select", ask))).toContain('Selected "Green"');
    const moved = types.filter((each) => each === "mouseMoved").length;
    expect(moved).toBeGreaterThanOrEqual(3);
    expect(types.slice(-4)).toEqual(["mouseMoved", "look", "mousePressed", "mouseReleased"]);
    // And a menu that the pointer opens on the way is cover for the option as well.
    types.length = 0;
    chrome.onMouse = (type) => {
      if (type === "mouseMoved") {
        chrome.topmost = 99;
      }
    };
    await expect(driver.act(call("select", ask))).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    expect(types).not.toContain("mousePressed");
  });

  it("takes the page's scroll wheel as the pointer's place: the next click comes from there", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("open", { url: "https://shop.example.com/button" }));
    const read = readObservation(await driver.observe({}, call("observe", {})));
    const found = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
    const ask = { ref: String(found?.ref), role: "button", name: "Go" };
    await driver.act(call("click", ask));
    await driver.act(call("scroll", { direction: "down" }));
    const seen: { type: unknown; x: unknown }[] = [];
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Input.dispatchMouseEvent") {
        seen.push({ type: params?.type, x: params?.x });
      }
      return send(method, params, options);
    };
    chrome.quad = centreAt(500, 300);
    await driver.act(call("click", ask));
    // The wheel turned at the middle of the page (500, 250), 50 px from the button: not from (60, 35).
    expect(seen.find((each) => each.type === "mouseMoved")?.x).toBeGreaterThan(400);
  });
});

describe("closing a window", () => {
  it("closes every tab of the window and nothing of another, and refuses the box's last window", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.act(call("tabs_new", { window: "w2" }));
    expect(readBoxWindowClosed(await driver.windowClose(call("window_close", { window: "w2" })))).toBe("w2");
    expect(chrome.sentOf("Target.closeTarget").map((each) => each.params.targetId)).toEqual(["T2", "T3"]);
    expect([...chrome.targets.keys()]).toEqual(["T1"]);
    await expect(driver.windowClose(call("window_close", { window: "w1" }))).rejects.toMatchObject({ outcome: "refused", code: "busy" });
    expect(tabsOf(await driver.observe({}))).toEqual(["t1*"]);
  });

  it("brings the first window in front when the window the display showed closes", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new"));
    await driver.windowNew(call("window_new"));
    await driver.showWindow("w3");
    activeIs(chrome, 3);
    await driver.windowClose(call("window_close", { window: "w3" }));
    activeIs(chrome, 1);
  });
});

/** A runtime on the fake Chrome, with a neko that opens views, as `Calls` would run the ops. */
/**
 * The window manager as `xdotool` reaches it: the active X window is the fake Chrome's active window (window n is X window 100 + n), and each
 * window's desktop and the one on show are kept; a command named in `failing` fails.
 */
function windowManager(
  chrome: () => FakeChrome,
  failing: ReadonlySet<string> = new Set(),
  hooks: { ignoring?: ReadonlySet<string>; after?: (command: string) => void } = {},
) {
  const sent: string[][] = [];
  const desktops = new Map<string, number>();
  let shown = 0;
  const move = (command: string, first: string, second: string): void => {
    if (command === "set_desktop_for_window") {
      desktops.set(first, Number(second));
    } else if (command === "set_desktop") {
      shown = Number(first);
    }
  };
  const run: Xdotool = async (args) => {
    sent.push([...args]);
    const [command = "", first = "", second = ""] = args;
    if (failing.has(command)) {
      throw new Error(`xdotool ${command} failed`);
    }
    if (command === "getactivewindow") {
      return `${100 + chrome().active}\n`;
    }
    if (command === "getwindowname") {
      const shows = chrome().targets.get(chrome().front.get(Number(first) - 100) ?? "");
      return `${shows?.title ?? ""} - Google Chrome\n`;
    }
    if (command === "get_desktop") {
      return `${shown}\n`;
    }
    // A window manager that exits 0 and moves nothing, as one restarting does.
    if (hooks.ignoring?.has(command) !== true) {
      move(command, first, second);
    }
    hooks.after?.(command);
    return "";
  };
  return { run, sent, desktops, shown: () => shown };
}

async function box(more: { windowState?: string; start?: string; desktops?: Xdotool } = {}) {
  const chromes = [new FakeChrome()];
  const neko = {
    start: async () => undefined,
    stop: async () => undefined,
    login: async (view: string) => ({ id: view, token: view }),
    give: async () => undefined,
    clearClipboard: async () => undefined,
    reset: async () => undefined,
    remove: async () => undefined,
    relayCounts: () => undefined,
  };
  const runtime = new BoxRuntime({
    chrome: {
      start: async () => {
        const next = chromes.at(-1)?.open === false ? new FakeChrome() : chromes.at(-1);
        if (next !== undefined && next !== chromes.at(-1)) {
          chromes.push(next);
        }
        return chromes.at(-1) as unknown as Cdp;
      },
      stop: async () => undefined,
      running: true,
      version: "150.0",
      sandboxed: async () => true,
    } as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile: "/nowhere",
    start: more.start ?? "AAAAAAAAAAAAAAAAAAAAAA",
    reach: async () => ({ udp: null, tls: null }),
    ...(more.windowState === undefined ? {} : { windowState: more.windowState }),
    ...(more.desktops === undefined ? {} : { desktops: more.desktops }),
  });
  await runtime.start();
  const run = async (op: string, args: Record<string, unknown> = {}, minor = 7): Promise<{ text?: string; outcome?: string; code?: string }> => {
    try {
      return { text: await runtime.run(call(op, args, minor)) };
    } catch (error) {
      const { outcome, code } = error as { outcome: string; code?: string };
      return { outcome, ...(code === undefined ? {} : { code }) };
    }
  };
  await run("relay_set", { urls: ["turn:turn.example.com:3478"], username: "u", credential: "c" });
  return { runtime, chrome: chromes[0] as FakeChrome, chromes, run, neko };
}

describe("windows in the runtime", () => {
  it("brings a window in front for view_open with that window, and a view_open without one leaves the display alone", async () => {
    const { chrome, run } = await box();
    expect(readBoxWindowOpened(String((await run("window_new")).text))).toEqual({ window: "w2", tab: "t2" });
    activeIs(chrome, 1);
    expect(await run("view_open", { view: "p1" })).toEqual({ text: '{"view":"p1","window":"w1"}' });
    activeIs(chrome, 1);
    expect(await run("view_open", { view: "p2", window: "w2" })).toEqual({ text: '{"view":"p2","window":"w2"}' });
    activeIs(chrome, 2);
    expect(await run("view_open", { view: "p3", window: "w1" })).toEqual({ text: '{"view":"p3","window":"w1"}' });
    activeIs(chrome, 1);
    // A window that isn't there is refused before the view opens.
    expect(await run("view_open", { view: "p4", window: "w7" })).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("view_open", { view: "p4" })).toEqual({ text: '{"view":"p4","window":"w1"}' });
  });

  it("runs a view call beside a task's call, gives control only beside one that changes nothing, and none beside logins_load (rule 17)", async () => {
    const { runtime, run } = await box();
    const beside = (viewOp: string, viewArgs: Record<string, unknown>, taskOp: string, taskArgs: Record<string, unknown> = {}): boolean =>
      runtime.overlaps(call(viewOp, viewArgs, 19), call(taskOp, taskArgs, 19), "view");
    const taskBeside = (viewOp: string, viewArgs: Record<string, unknown>, taskOp: string, taskArgs: Record<string, unknown> = {}): boolean =>
      runtime.overlaps(call(viewOp, viewArgs, 19), call(taskOp, taskArgs, 19), "task");
    const click = { ref: "e1", role: "button" };
    await run("view_open", { view: "p1" });
    expect(beside("view_open", { view: "p2" }, "click", click)).toBe(true);
    expect(beside("view_show", { view: "p1" }, "open", { url: "https://example.com/" })).toBe(true);
    expect(beside("relay_set", { urls: ["turn:turn.example.com:3478"], username: "u", credential: "c" }, "type", { text: "a" })).toBe(true);
    // giving the person control waits for a call that changes anything, and for a still, which decided by who held control
    expect(beside("view_control", { view: "p1", control: "person" }, "wait", { seconds: 1 })).toBe(true);
    expect(beside("view_control", { view: "p1", control: "person" }, "read", { url: "https://example.com/" })).toBe(true);
    expect(beside("view_control", { view: "p1", control: "person" }, "click", click)).toBe(false);
    expect(beside("view_control", { view: "p1", control: "person" }, "window_new")).toBe(false);
    expect(beside("view_control", { view: "p1", control: "person" }, "window_thumb", { window: "w1" })).toBe(false);
    await run("view_control", { view: "p1", control: "person" });
    // while they hold it nothing is brought to the front, so a fronting call never holds up a take-back behind a long call
    expect(beside("view_show", { view: "p1" }, "read", { url: "https://example.com/" })).toBe(true);
    expect(beside("view_open", { view: "p4" }, "tabs_new")).toBe(true);
    // taking it back never waits past its budget: no call ran in the person's window while they held it
    expect(beside("view_control", { view: "p1", control: "sylo" }, "scroll", { direction: "down" })).toBe(true);
    expect(beside("view_close", { view: "p1" }, "type", { text: "a" })).toBe(true);
    // but until it ends their window is still theirs: only a call that changes nothing starts beside it
    expect(taskBeside("view_control", { view: "p1", control: "sylo" }, "click", click)).toBe(false);
    expect(taskBeside("view_close", { view: "p1" }, "type", { text: "a" })).toBe(false);
    expect(taskBeside("view_close", { view: "p1" }, "observe")).toBe(true);
    expect(taskBeside("view_control", { view: "p1", control: "person" }, "click", click)).toBe(false);
    expect(taskBeside("view_open", { view: "p3" }, "click", click)).toBe(true);
    expect(beside("view_close", { view: "p1" }, "logins_load", { part: 1, parts: 1, size: 1, format: "tar", data: "AA" })).toBe(false);
    expect(beside("view_open", { view: "p3" }, "logins_load", { part: 1, parts: 1, size: 1, format: "tar", data: "AA" })).toBe(false);
    // closing a view that holds nothing takes nothing back, so it holds up no call of the task's
    expect(taskBeside("view_close", { view: "p2" }, "type", { text: "a" })).toBe(true);
    const taking = call("view_control", { view: "p1", control: "sylo" }, 19);
    await runtime.run(taking);
    // a take-back keeps holding the task's page calls until it ends, though control has moved by then
    expect(runtime.overlaps(taking, call("click", click, 19), "task")).toBe(false);
    expect(taskBeside("view_close", { view: "p1" }, "type", { text: "a" })).toBe(true);
    // with nobody holding control and nothing of theirs left, giving it back to your Sylo again takes nothing back
    expect(taskBeside("view_control", { view: "p1", control: "sylo" }, "click", click)).toBe(true);
    // A read decides at its start whether it shows a window, and a still whether its window is the person's: no view is brought in front beside them.
    expect(beside("view_open", { view: "p3" }, "read", { url: "https://example.com/" })).toBe(false);
    expect(beside("view_show", { view: "p1" }, "window_thumb", { window: "w1" })).toBe(false);
    // Bringing a window to the front waits for a window or tab that is closing.
    expect(beside("view_show", { view: "p1" }, "window_close", { window: "w2" })).toBe(false);
    expect(beside("view_open", { view: "p3" }, "tabs_close", { tab: "t1" })).toBe(false);
    expect(beside("view_show", { view: "p1" }, "tabs_switch", { tab: "t1" })).toBe(false);
    expect(beside("view_show", { view: "p1" }, "tabs_new")).toBe(false);
    expect(beside("view_show", { view: "p1" }, "open", { url: "https://example.com/", new: true })).toBe(false);
  });

  it("gives control beside a call in the page of another window, never beside one in the view's own window (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("window_new");
    await run("view_open", { view: "p1" });
    await run("view_open", { view: "p2", window: "w2" });
    const give = (view: string, task: RunningCall, starting: "view" | "task" = "view"): boolean =>
      runtime.overlaps(call("view_control", { view, control: "person" }, 21), task, starting);
    const open = { url: "https://example.com/" };
    // p1 is for w1: a load, a click or a press in w2 meets nobody's hands, one in w1 (named or not) may
    for (const op of ["open", "click", "type", "select", "press", "scroll", "back"]) {
      expect(give("p1", call(op, { window: "w2", ...open }, 21)), op).toBe(true);
      expect(give("p1", call(op, { window: "w1", ...open }, 21)), op).toBe(false);
      expect(give("p1", call(op, open, 21)), op).toBe(false);
      expect(give("p2", call(op, open, 21)), op).toBe(true);
    }
    // what opens a tab or a window, or moves a tab, still holds the hand-over up; so does a task call about to start beside the hand-over
    expect(give("p1", call("open", { window: "w2", new: true, ...open }, 21))).toBe(false);
    for (const op of ["tabs_new", "tabs_switch", "tabs_close", "window_new", "window_close", "window_thumb"]) {
      expect(give("p1", call(op, { window: "w2" }, 21)), op).toBe(false);
    }
    expect(give("p1", call("open", { window: "w2", ...open }, 21), "task")).toBe(false);
    // a view that is not open has no window to tell it by, and a window that is not there is not apart
    expect(give("p9", call("open", { window: "w2", ...open }, 21))).toBe(false);
    expect(give("p1", call("open", { window: "w7", ...open }, 21))).toBe(false);
    // another view's person holding control: moving it would put their window back with their hands still live, beside the call
    await run("view_control", { view: "p2", control: "person" });
    expect(give("p1", call("open", { window: "w2", ...open }, 21))).toBe(false);
    expect(give("p2", call("open", { window: "w1", ...open }, 21))).toBe(false);
  });

  it("holds a hand-over up for a call in another window the hold would not leave apart: a pop-up's page, any tab of it in a pop-up window, another view's hold, or no desktop of the person's own (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("window_new");
    await run("view_open", { view: "p1" });
    const give = (task: RunningCall): boolean => runtime.overlaps(call("view_control", { view: "p1", control: "person" }, 21), task, "view");
    const load = call("open", { window: "w2", url: "https://example.com/" }, 21);
    expect(give(load)).toBe(true);
    // w2's current tab is in a pop-up Chrome window of its own: its page's links open in the tabbed window last active, which the hold makes w1's
    chrome.popupWindow("T2");
    expect((await run("tabs_list", { window: "w2" })).text).toContain("(this one)");
    expect(give(load)).toBe(false);
    // ... and a call picks its tab when it starts, so a tab of w2 in a pop-up window is enough though w2's current tab is in its own Chrome window
    await run("tabs_switch", { window: "w2", tab: "t2" });
    expect(give(load)).toBe(false);
    // a box without a window manager that can move the held window gives nothing beside a call in flight
    const bare = await box();
    await bare.run("window_new");
    await bare.run("view_open", { view: "p1" });
    expect(
      bare.runtime.overlaps(
        call("view_control", { view: "p1", control: "person" }, 21),
        call("open", { window: "w2", url: "https://example.com/" }, 21),
        "view",
      ),
    ).toBe(false);
  });

  it("waits the hand-over for another task's call when the hold fails while it runs, then gives control holding every window (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome, new Set(["set_desktop_for_window"]));
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    let answered = false;
    const giving = run("view_control", { view: "p1", control: "person" }, 21).finally(() => {
      answered = true;
    });
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop_for_window")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // the other task's load goes on, and the person's hands wait for it: never a refusal, which the person saw as Take control snapping back
    expect(answered).toBe(false);
    loaded.resolve();
    await expect(loading).resolves.toContain("Opened");
    expect(await giving).toEqual({ text: '{"view":"p1","control":"person","holder":"p1"}' });
    // the window manager still won't move the window: every window is held, so the other task waits for the hand-back
    expect(await run("press", { window: "w2", keys: "tab" }, 21)).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("view_control", { view: "p1", control: "sylo" }, 21)).toEqual({ text: '{"view":"p1","control":"sylo","holder":null}' });
    expect(await run("press", { window: "w2", keys: "tab" }, 21)).toHaveProperty("text");
  });

  it("two tasks in one box: a hold that fails while the other task's call runs is tried again once it ends, and the other task works on apart (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const failing = new Set(["set_desktop_for_window"]);
    const wm = windowManager(() => fake as FakeChrome, failing);
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    // task A works in w1, task B in w2, each in its own Chrome window
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    // B's page load is in flight when the person takes A's window
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    const giving = run("view_control", { view: "p1", control: "person" }, 21);
    // the first hold fails (a window manager busy for a moment), then works again
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop_for_window")).toBe(true));
    failing.delete("set_desktop_for_window");
    loaded.resolve();
    await expect(loading).resolves.toContain("Opened");
    expect(await giving).toEqual({ text: '{"view":"p1","control":"person","holder":"p1"}' });
    // A's window is on the person's desktop, which the display shows, and B goes on in w2 while A's own calls wait
    expect(wm.desktops.get("101")).toBe(1);
    expect(wm.shown()).toBe(1);
    expect(await run("press", { window: "w2", keys: "tab" }, 21)).toHaveProperty("text");
    expect(await run("press", { keys: "tab" }, 21)).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("view_control", { view: "p1", control: "sylo" }, 21)).toEqual({ text: '{"view":"p1","control":"sylo","holder":null}' });
    expect(wm.desktops.get("101")).toBe(0);
  });

  it("ends a hand-over that waits for another task's call cancelled when it is withdrawn, giving nothing (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome, new Set(["set_desktop_for_window"]));
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    const withdraw = new AbortController();
    const give = { ...call("view_control", { view: "p1", control: "person" }, 21), cancelled: withdraw.signal };
    const giving = runtime.run(give).then(
      (text) => ({ text }),
      (error: { outcome: string }) => ({ outcome: error.outcome }),
    );
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop_for_window")).toBe(true));
    withdraw.abort();
    expect(await giving).toEqual({ outcome: "cancelled" });
    // nobody holds control, and the load goes on
    expect(await run("view_control", { view: "p1", control: "sylo" }, 21)).toEqual({ text: '{"view":"p1","control":"sylo","holder":null}' });
    loaded.resolve();
    await expect(loading).resolves.toContain("Opened");
  });

  it("answers a hand-over that outlasts its budget while it waits for another task's load `failed` `budget`, holding nothing, and the person is not given control (rules 17 and 20)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome, new Set(["set_desktop_for_window"]));
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const line = new Calls({ start: "AAAAAAAAAAAAAAAAAAAAAA", ops: runtime, log: () => undefined });
    const frames: FromBoxFrame[] = [];
    const id = line.opened({
      send: (text) => {
        const decoded = decodeFromBox(text);
        if (decoded.ok) {
          frames.push(decoded.frame);
        }
      },
      close: () => undefined,
    });
    line.receive(id, encodeFromSylo({ type: "welcome", minor: BOX_MINOR }));
    const send = (callId: string, op: string, args: Record<string, string | boolean>, budgetMs: number): void =>
      line.receive(id, encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" }));
    const answer = (callId: string): FromBoxFrame | undefined => frames.find((each) => each.type === "host_result" && each.callId === callId);
    // w2's page loads for longer than the hand-over's budget, which the hold that will not take makes it wait for
    send("load", "open", { window: "w2", url: "https://shop.example.com/slow" }, 30_000);
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    send("take", "view_control", { view: "p1", control: "person" }, 1000);
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop_for_window")).toBe(true));
    expect(answer("take")).toBeUndefined();
    // the budget ends the wait: the answer is `failed` `budget`, not `cancelled`, and the person is given nothing
    await vi.waitFor(() => expect(answer("take")).toBeDefined(), { timeout: 3000 });
    expect(answer("take")).toMatchObject({ outcome: "failed", code: "budget" });
    expect(wm.shown()).toBe(0);
    expect(runtime.views.control).toBe("sylo");
    // the other task's load goes on, and its window takes calls again: nothing is held
    expect(answer("load")).toBeUndefined();
    loaded.resolve();
    await vi.waitFor(() => expect(answer("load")).toMatchObject({ outcome: "done" }), { timeout: 2000 });
    expect(await run("press", { window: "w2", keys: "tab" }, 21)).toHaveProperty("text");
    expect(await run("press", { keys: "tab" }, 21)).toHaveProperty("text");
  });

  it("gives nothing while a call of another window still runs when the display did not move to the person's desktop, and gives control once it ends (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome, new Set(), { ignoring: new Set(["set_desktop"]) });
    const { runtime, chrome, neko, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const given: string[] = [];
    neko.give = async () => {
      given.push("p1");
      return undefined;
    };
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    const giving = run("view_control", { view: "p1", control: "person" }, 21);
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(given).toEqual([]);
    expect(runtime.views.control).toBe("sylo");
    loaded.resolve();
    await expect(loading).resolves.toContain("Opened");
    expect(await giving).toHaveProperty("text");
    expect(given).toEqual(["p1"]);
  });

  it("waits the hand-over for the other window's call when a tab of it is in a pop-up Chrome window by the time the hold has been made (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    let popup = false;
    const wm = windowManager(() => fake as FakeChrome, new Set(), {
      after: (command) => {
        if (command === "set_desktop" && popup) {
          (fake as FakeChrome).popupWindow("T2");
        }
      },
    });
    const { runtime, chrome, neko, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const given: string[] = [];
    neko.give = async () => {
      given.push("p1");
      return undefined;
    };
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    // admitted: w2's tabs are in their own Chrome window; then one of them is in a pop-up's before the hand-over looks again
    expect(
      runtime.overlaps(call("view_control", { view: "p1", control: "person" }, 21), call("open", { window: "w2", url: "https://example.com/" }, 21), "view"),
    ).toBe(true);
    popup = true;
    const giving = run("view_control", { view: "p1", control: "person" }, 21);
    await vi.waitFor(() => expect(wm.sent.some(([command]) => command === "set_desktop")).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    popup = false;
    expect(given).toEqual([]);
    expect(runtime.views.control).toBe("sylo");
    expect(wm.shown()).toBe(0);
    loaded.resolve();
    await loading.catch(() => undefined);
    expect(await giving).toHaveProperty("text");
    expect(given).toEqual(["p1"]);
  });

  it("waits the hand-over for a tab of the other window in a pop-up that Chrome announced but the box has not yet taken in when the hold has been made (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const loaded = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: loaded.promise };
    const loading = runtime.run(call("open", { window: "w2", url: "https://shop.example.com/slow" }, 21));
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    // the last thing the hold does, with the display on the person's desktop, is to bring the held window's tab in front: a pop-up of w2's appears then
    const lookup = Promise.withResolvers<void>();
    let announced = false;
    chrome.onSend = (method) => {
      if (method === "Target.activateTarget" && wm.shown() === 1 && !announced) {
        announced = true;
        chrome.windowLookup = lookup.promise;
        chrome.popupWindow("T2");
        setTimeout(lookup.resolve, 50);
      }
    };
    const giving = run("view_control", { view: "p1", control: "person" }, 21);
    await vi.waitFor(() => expect(announced).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(runtime.views.control).toBe("sylo");
    loaded.resolve();
    await loading.catch(() => undefined);
    expect(await giving).toHaveProperty("text");
    expect(runtime.views.control).toBe("person");
  });

  it("gives the person nothing when the hand-over is cancelled before it gives control, and puts the hold back (rule 21)", async () => {
    let fake: FakeChrome | undefined;
    const stop = new AbortController();
    let held = false;
    const wm = windowManager(() => fake as FakeChrome, new Set(), {
      after: (command) => {
        if (command === "set_desktop" && held) {
          stop.abort();
        }
      },
    });
    const { runtime, chrome, neko, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("view_open", { view: "p1" });
    const given: string[] = [];
    neko.give = async () => {
      given.push("p1");
      return undefined;
    };
    held = true;
    const handOver = { ...call("view_control", { view: "p1", control: "person" }, 21), cancelled: stop.signal };
    await expect(runtime.run(handOver)).rejects.toMatchObject({ outcome: "cancelled" });
    expect(given).toEqual([]);
    expect(runtime.views.control).toBe("sylo");
    expect(wm.shown()).toBe(0);
    // with nothing cancelled the same hand-over gives control
    held = false;
    expect(await run("view_control", { view: "p1", control: "person" }, 21)).toHaveProperty("text");
    expect(given).toEqual(["p1"]);
  });

  it("gives the person nothing when the hand-over is cancelled while the clipboard is being cleared, and puts the hold back (rule 21)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const stop = new AbortController();
    const { runtime, chrome, neko, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("view_open", { view: "p1" });
    const given: string[] = [];
    neko.give = async () => {
      given.push("p1");
      return undefined;
    };
    neko.clearClipboard = async () => {
      stop.abort();
    };
    const handOver = { ...call("view_control", { view: "p1", control: "person" }, 21), cancelled: stop.signal };
    await expect(runtime.run(handOver)).rejects.toMatchObject({ outcome: "cancelled" });
    expect(given).toEqual([]);
    expect(runtime.views.control).toBe("sylo");
    expect(wm.shown()).toBe(0);
  });

  it("answers a hand-over and a take-back while another window's page loads, and one for the window that loads only once it has, or its person handed back (rule 17)", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { runtime, chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/blank" });
    await run("view_open", { view: "p1" });
    const opened = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow", until: opened.promise };

    const line = new Calls({ start: "AAAAAAAAAAAAAAAAAAAAAA", ops: runtime, log: () => undefined });
    const frames: FromBoxFrame[] = [];
    const id = line.opened({
      send: (text) => {
        const decoded = decodeFromBox(text);
        if (decoded.ok) {
          frames.push(decoded.frame);
        }
      },
      close: () => undefined,
    });
    line.receive(id, encodeFromSylo({ type: "welcome", minor: BOX_MINOR }));
    const send = (callId: string, op: string, args: Record<string, string | boolean>, budgetMs = 10_000): void =>
      line.receive(id, encodeFromSylo({ type: "host_call", callId, op, args, budgetMs, origin: "task", work: "run1" }));
    const answer = (callId: string): FromBoxFrame | undefined => frames.find((each) => each.type === "host_result" && each.callId === callId);
    const answered = (callId: string) => vi.waitFor(() => expect(answer(callId)).toBeDefined(), { timeout: 2000 });

    // w2 loads a page that takes its time: the take is for w1's person, and comes at once
    send("load", "open", { window: "w2", url: "https://shop.example.com/slow" });
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow"))).toBe(true));
    send("take", "view_control", { view: "p1", control: "person" });
    await answered("take");
    expect(answer("take")).toMatchObject({ outcome: "done", text: '{"view":"p1","control":"person","holder":"p1","holders":{"w1":"p1"}}' });
    expect(wm.desktops.get("101")).toBe(1);
    expect(answer("load")).toBeUndefined();
    // and so does the take-back, with the load still going on
    send("back", "view_control", { view: "p1", control: "sylo" });
    await answered("back");
    expect(answer("back")).toMatchObject({ outcome: "done", text: '{"view":"p1","control":"sylo","holder":null,"holders":{}}' });
    expect(wm.desktops.get("101")).toBe(0);
    expect(answer("load")).toBeUndefined();
    opened.resolve();
    await answered("load");
    expect(answer("load")).toMatchObject({ outcome: "done" });

    // a load in the window the view holds is the one the person's hands would meet: the hand-over waits for it
    const held = Promise.withResolvers<void>();
    chrome.slowLoad = { path: "/slow-held", until: held.promise };
    send("load2", "open", { window: "w1", url: "https://shop.example.com/slow-held" });
    await vi.waitFor(() => expect(chrome.sentOf("Page.navigate").some((each) => String(each.params.url).endsWith("/slow-held"))).toBe(true));
    send("take2", "view_control", { view: "p1", control: "person" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(answer("take2")).toBeUndefined();
    // ... and a person who hands back meanwhile withdraws it: the take-back answers at once, the hand-over ends cancelled, and the load goes on
    send("back2", "view_control", { view: "p1", control: "sylo" });
    await answered("back2");
    expect(answer("back2")).toMatchObject({ outcome: "done", text: '{"view":"p1","control":"sylo","holder":null,"holders":{}}' });
    expect(answer("take2")).toEqual({ type: "host_result", callId: "take2", outcome: "cancelled" });
    expect(answer("load2")).toBeUndefined();
    held.resolve();
    await answered("load2");
    expect(answer("load2")).toMatchObject({ outcome: "done" });
  });

  it("leaves the control of the view whose person holds it when a take-back names another view, and says so (rule 50)", async () => {
    const { runtime, run } = await box();
    await run("view_open", { view: "p1" });
    await run("view_open", { view: "p2" });
    await run("view_control", { view: "p1", control: "person" });
    expect(runtime.views.control).toBe("person");
    // a hand-over of p2 withdrawn before it began is no reason to take p1's hands from the page
    expect(await run("view_control", { view: "p2", control: "sylo" })).toEqual({ text: '{"view":"p2","control":"sylo","holder":"p1"}' });
    expect(runtime.views.control).toBe("person");
    expect(runtime.views.holds("p1")).toBe(true);
    // it takes nothing back, so it holds up no task's call
    const beside = runtime.overlaps(call("view_control", { view: "p2", control: "sylo" }, 19), call("click", { ref: "e1", role: "button" }, 19), "task");
    expect(beside).toBe(true);
    expect(await run("view_control", { view: "p9", control: "sylo" })).toEqual({ outcome: "refused", code: "not_found" });
    // closing a view that doesn't hold control leaves the holder named, and closing the holder's names nobody
    expect(JSON.parse((await run("view_close", { view: "p2" })).text ?? "{}")).toMatchObject({ view: "p2", closed: true, holder: "p1" });
    expect(JSON.parse((await run("view_close", { view: "p1" })).text ?? "{}")).toMatchObject({ view: "p1", closed: true, holder: null });
    expect(runtime.views.control).toBe("sylo");
  });

  it("leaves nobody holding control when moving it to another view fails after the first person's hands went", async () => {
    const { runtime, neko, run } = await box();
    await run("view_open", { view: "p1" });
    await run("view_open", { view: "p2" });
    await run("view_control", { view: "p1", control: "person" });
    neko.give = async () => {
      throw Object.assign(new Error("neko"), { outcome: "failed" });
    };
    expect((await run("view_control", { view: "p2", control: "person" })).outcome).toBeDefined();
    // p1's hands went: a take-back for p2 is not turned away as another's hold
    expect(runtime.views.holds("p1")).toBe(false);
    expect(runtime.views.control).toBe("sylo");
  });

  it("answers failed, never refused, when the next view's window can't be shown after the first person's hands went", async () => {
    const { runtime, chrome, run } = await box();
    await run("window_new");
    await run("view_open", { view: "p1", window: "w1" });
    await run("view_open", { view: "p2", window: "w2" });
    await run("view_control", { view: "p1", control: "person" });
    const send = chrome.send.bind(chrome);
    chrome.send = async (method, params, options) => {
      if (method === "Target.activateTarget") {
        throw new Error("gone");
      }
      return send(method, params, options);
    };
    expect(await run("view_control", { view: "p2", control: "person" })).toMatchObject({ outcome: "failed" });
    expect(runtime.views.holds("p1")).toBe(false);
  });

  it("brings a view's window back in front with view_show, whatever view was opened since, and leaves the display alone for the person's hands", async () => {
    const { chrome, run } = await box();
    await run("window_new");
    await run("view_open", { view: "p1", window: "w1" });
    await run("view_open", { view: "p2", window: "w2" });
    activeIs(chrome, 2);
    // A joins again after B was opened: A's window is in front, then B's, then A's.
    expect(await run("view_show", { view: "p1" }, 19)).toEqual({ text: '{"view":"p1","shown":true}' });
    activeIs(chrome, 1);
    expect(await run("view_show", { view: "p2" }, 19)).toEqual({ text: '{"view":"p2","shown":true}' });
    activeIs(chrome, 2);
    expect(await run("view_show", { view: "p1" }, 19)).toEqual({ text: '{"view":"p1","shown":true}' });
    activeIs(chrome, 1);
    // A view that isn't open, and one whose window has gone, are not_found.
    expect(await run("view_show", { view: "p9" }, 19)).toMatchObject({ outcome: "refused", code: "not_found" });
    await run("window_close", { window: "w2" });
    expect(await run("view_show", { view: "p2" }, 19)).toMatchObject({ outcome: "refused", code: "not_found" });
    // While the person holds control the front window is theirs.
    await run("view_control", { view: "p1", control: "person" });
    expect(await run("view_show", { view: "p1" }, 19)).toMatchObject({ outcome: "refused", code: "person_active" });
    // A connection of an earlier minor doesn't have the op.
    expect(await run("view_show", { view: "p1" }, 18)).toMatchObject({ outcome: "refused", code: "unsupported" });
  });

  it("refuses every window op, and every page op of any window, while the person holds control with no desktop of their own; a look still runs", async () => {
    const { run } = await box();
    await run("window_new");
    await run("view_open", { view: "p1" });
    await run("view_control", { view: "p1", control: "person" });
    for (const [op, args] of [
      ["window_new", {}],
      ["window_close", { window: "w2" }],
      ["view_open", { view: "p2", window: "w2" }],
      ["open", { window: "w2", url: "https://shop.example.com/" }],
      ["tabs_new", { window: "w2" }],
      ["tabs_switch", { window: "w2", tab: "t2" }],
      ["tabs_close", { window: "w2", tab: "t2" }],
      ["back", { window: "w2" }],
      ["press", { window: "w2", keys: "tab" }],
    ] as const) {
      expect(await run(op, args), op).toMatchObject({ outcome: "refused", code: "person_active" });
    }
    // A still would picture what is under the person's hands: refused for every window, with no look at the page.
    for (const args of [{}, { window: "w1" }, { window: "w2" }]) {
      expect(await run("window_thumb", args, 18), JSON.stringify(args)).toMatchObject({ outcome: "refused", code: "person_active" });
    }
    expect(tabsOf(String((await run("observe", { window: "w2" })).text))).toEqual(["t2*"]);
    expect(String((await run("tabs_list", { window: "w1" })).text)).toContain("t1 (this one)");
  });

  it("names a window after a Chrome that went away with the next number, and answers not_found for the dead Chrome's windows", async () => {
    const { chromes, run } = await box();
    expect(readBoxWindowOpened(String((await run("window_new")).text))).toEqual({ window: "w2", tab: "t2" });
    (chromes[0] as FakeChrome).open = false;
    for (const window of ["w1", "w2"]) {
      expect(await run("tabs_list", { window })).toMatchObject({ outcome: "refused", code: "not_found" });
    }
    expect(chromes).toHaveLength(2);
    expect(String((await run("tabs_list", { window: "w3" })).text)).toBe('Tabs:\n  t1 (this one) "" about:blank');
    expect(readBoxWindowOpened(String((await run("window_new")).text))?.window).toBe("w4");
  });

  it("brings a view's window in front when the view's control goes to the person, and refuses once that window is gone", async () => {
    const { chrome, run } = await box();
    await run("window_new");
    await run("view_open", { view: "p1", window: "w2" });
    await run("view_open", { view: "p2", window: "w1" });
    activeIs(chrome, 1);
    expect(await run("view_control", { view: "p1", control: "person" })).toEqual({ text: '{"view":"p1","control":"person","holder":"p1"}' });
    activeIs(chrome, 2);
    expect(await run("view_control", { view: "p1", control: "sylo" })).toEqual({ text: '{"view":"p1","control":"sylo","holder":null}' });
    expect(await run("view_control", { view: "p2", control: "person" })).toEqual({ text: '{"view":"p2","control":"person","holder":"p2"}' });
    activeIs(chrome, 1);
    await run("view_control", { view: "p2", control: "sylo" });
    await run("window_close", { window: "w2" });
    expect(await run("view_control", { view: "p1", control: "person" })).toMatchObject({ outcome: "refused", code: "not_found" });
    // Control stayed with Sylo: a page op still runs.
    expect(await run("observe", { window: "w1" })).toHaveProperty("text");
  });

  it("continues window numbers in a second runtime over the same state file, and starts again for another start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bshare-state-"));
    const file = join(dir, "windows");
    try {
      const first = await box({ windowState: file });
      expect(readBoxWindowOpened(String((await first.run("window_new")).text))?.window).toBe("w2");
      const second = await box({ windowState: file });
      // The restarted broker's Chrome has one window, which takes the next number; the dead ones are not_found.
      expect(await second.run("tabs_list", { window: "w1" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await second.run("tabs_list", { window: "w3" })).toHaveProperty("text");
      expect(readBoxWindowOpened(String((await second.run("window_new")).text))?.window).toBe("w4");
      const other = await box({ windowState: file, start: "BBBBBBBBBBBBBBBBBBBBBB" });
      expect(await other.run("tabs_list", { window: "w1" })).toHaveProperty("text");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("opens a windowless window view on the home window and names it, also after Chrome restarted and the first window is no longer w1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bshare-state-"));
    const file = join(dir, "windows");
    try {
      const first = await box({ windowState: file });
      expect(await first.run("view_open", { view: "a", screencast: true })).toEqual({ text: '{"view":"a","window":"w1"}' });
      const second = await box({ windowState: file });
      // the restarted broker's one window took the next number: the view is of it, and says so
      expect(await second.run("view_open", { view: "b", screencast: true })).toEqual({ text: '{"view":"b","window":"w2"}' });
      expect(await second.run("view_open", { view: "c", window: "w1", screencast: true })).toMatchObject({ outcome: "refused", code: "not_found" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("brings the first window to the front for a windowless view, and gives it to the person there, not in another window", async () => {
    const { chrome, run } = await box();
    await run("window_new");
    await run("view_open", { view: "a" });
    await run("view_open", { view: "b", window: "w2" });
    activeIs(chrome, 2);
    expect(await run("view_control", { view: "a", control: "person" })).toEqual({ text: '{"view":"a","control":"person","holder":"a"}' });
    activeIs(chrome, 1);
    await run("view_control", { view: "a", control: "sylo" });
    // With the first window gone, a windowless view has no window to open on and none to give.
    await run("window_close", { window: "w1" });
    expect(await run("view_open", { view: "c" })).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("view_control", { view: "a", control: "person" })).toMatchObject({ outcome: "refused", code: "not_found" });
  });

  it("moves the held window to the person's own desktop, runs another window's calls meanwhile, and refuses the held window's", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/busy" });
    await run("view_open", { view: "p1" });
    expect(await run("view_control", { view: "p1", control: "person" })).toEqual({ text: '{"view":"p1","control":"person","holder":"p1"}' });
    // w1, Chrome's window 1, went to the second desktop, which the display shows.
    expect(wm.desktops.get("101")).toBe(1);
    expect(wm.shown()).toBe(1);
    expect([...wm.desktops.keys()]).toEqual(["101"]);
    const activated = chrome.sentOf("Target.activateTarget").length;
    for (const [op, args] of [
      ["press", { window: "w2", keys: "tab" }],
      ["tabs_new", { window: "w2" }],
      ["tabs_switch", { window: "w2", tab: "t2" }],
      ["window_new", {}],
    ] as const) {
      expect(await run(op, args), op).toHaveProperty("text");
    }
    // Nothing in another window brought the held one forward again: on the person's desktop nothing else can come in front of it.
    expect(chrome.sentOf("Target.activateTarget")).toHaveLength(activated);
    for (const [op, args] of [
      ["press", { window: "w1", keys: "tab" }],
      ["press", { keys: "tab" }],
      ["window_close", { window: "w1" }],
      ["view_open", { view: "p2", window: "w2" }],
    ] as const) {
      expect(await run(op, args), op).toMatchObject({ outcome: "refused", code: "person_active" });
    }
    expect(await run("window_close", { window: "w3" })).toHaveProperty("text");
    // The hand-back: the held window goes back to the first desktop, which the display shows, and its calls run again.
    expect(await run("view_control", { view: "p1", control: "sylo" })).toEqual({ text: '{"view":"p1","control":"sylo","holder":null}' });
    expect(wm.desktops.get("101")).toBe(0);
    expect(wm.shown()).toBe(0);
    activeIs(chrome, 1);
    expect(await run("press", { window: "w1", keys: "tab" })).toHaveProperty("text");
  });

  it("refuses a call acting in a pop-up window's page while the person holds another window, but lets the window switch back", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/busy" });
    await run("view_open", { view: "p1" });
    await run("view_control", { view: "p1", control: "person" });
    chrome.popupWindow("T2");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("tabs_switch", { window: "w2", tab: "t2" })).toHaveProperty("text");
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
  });

  it("closes the view that holds control and gives the display back, and moves the hold when control moves to another view", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/busy" });
    await run("view_open", { view: "a" });
    await run("view_open", { view: "b", window: "w2" });
    await run("view_control", { view: "a", control: "person" });
    expect(wm.desktops.get("101")).toBe(1);
    await run("view_control", { view: "b", control: "person" });
    expect(wm.desktops.get("101")).toBe(0);
    expect(wm.desktops.get("102")).toBe(1);
    expect(await run("press", { window: "w1", keys: "tab" })).toHaveProperty("text");
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    await run("view_close", { view: "b" });
    expect(wm.desktops.get("102")).toBe(0);
    expect(wm.shown()).toBe(0);
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
  });

  it("holds every window, as with no desktop of the person's own, when the window manager won't move the held one", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome, new Set(["set_desktop_for_window"]));
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/busy" });
    await run("view_open", { view: "p1" });
    expect(await run("view_control", { view: "p1", control: "person" })).toEqual({ text: '{"view":"p1","control":"person","holder":"p1"}' });
    expect(wm.shown()).toBe(0);
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
    expect(await run("window_new")).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("holds every window when the window the display has active isn't the held one by its name, and moves nothing", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("window_new", { url: "https://shop.example.com/busy" });
    // The first window's page has no title: the box can't tell its X window is the one it asked for.
    await run("view_open", { view: "p1" });
    await run("view_control", { view: "p1", control: "person" });
    expect([...wm.desktops.values()].filter((desktop) => desktop === 1)).toEqual([]);
    expect(wm.shown()).toBe(0);
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("holds every window once the display no longer shows the person's desktop", async () => {
    let fake: FakeChrome | undefined;
    const wm = windowManager(() => fake as FakeChrome);
    const { chrome, run } = await box({ desktops: wm.run });
    fake = chrome;
    await run("open", { url: "https://shop.example.com/held" });
    await run("window_new", { url: "https://shop.example.com/busy" });
    await run("view_open", { view: "p1" });
    await run("view_control", { view: "p1", control: "person" });
    expect(await run("press", { window: "w2", keys: "tab" })).toHaveProperty("text");
    await wm.run(["set_desktop", "0"]);
    expect(await run("press", { window: "w2", keys: "tab" })).toMatchObject({ outcome: "refused", code: "person_active" });
  });

  it("keeps a page still for its parts: window_still answers its size and parts, still_part gives them as base64url, an unknown still or part is not_found, and a box of minor 22 takes neither", async () => {
    const { run } = await box();
    await run("window_new", { url: "https://shop.example.com/cart" });
    expect(await run("window_still", { window: "w2" }, 22)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(await run("still_part", { still: "s1", part: 1 }, 22)).toMatchObject({ outcome: "refused", code: "unsupported" });
    const text = String((await run("window_still", { window: "w2" }, 23)).text);
    const meta = readBoxWindowStill(text);
    expect(meta).toMatchObject({ window: "w2", w: 768, size: 900, parts: 1, still: "s1" });
    const part = String((await run("still_part", { still: "s1", part: 1 }, 23)).text);
    expect(decodeBase64url(part)?.length).toBe(900);
    expect(await run("still_part", { still: "s1", part: 2 }, 23)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("still_part", { still: "s9", part: 1 }, 23)).toMatchObject({ outcome: "refused", code: "not_found" });
    // only the newest few stills are kept
    for (let take = 0; take < 8; take++) {
      await run("window_still", { window: "w2" }, 23);
    }
    expect(await run("still_part", { still: "s1", part: 1 }, 23)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("still_part", { still: "s9", part: 1 }, 23)).toHaveProperty("text");
  });

  it("takes the new ops only on a connection of minor 7 or more", async () => {
    const { run } = await box();
    expect(await run("window_new", {}, 6)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(await run("window_close", { window: "w1" }, 6)).toMatchObject({ outcome: "refused", code: "unsupported" });
  });
});

describe("a window's still", () => {
  it("pictures a window behind the front one through that window's own tab, and changes neither the front window, a tab nor the focus", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new", { url: "https://shop.example.com/cart" }));
    activeIs(chrome, 1);
    const before = chrome.sent.length;
    const still = readBoxWindowThumb(await driver.thumb(call("window_thumb", { window: "w2", width: 200 }, 18), new Set()));
    expect(still).toMatchObject({ window: "w2", tab: "t2", w: 200, h: 100 });
    const made = chrome.sent.slice(before);
    // Only reads and the picture, all through the second window's tab; nothing activates a tab, presses or moves the focus.
    expect(new Set(made.map((each) => each.method))).toEqual(new Set(["Page.getFrameTree", "Page.getLayoutMetrics", "Page.captureScreenshot"]));
    expect(new Set(made.map((each) => each.sessionId))).toEqual(new Set([chrome.targets.get("T2")?.session]));
    activeIs(chrome, 1);
    // The window the first call without a window works in is still the first.
    expect(readBoxWindowThumb(await driver.thumb(call("window_thumb", {}, 18), new Set()))).toMatchObject({ window: "w1", tab: "t1" });
  });

  it("gives up with its call: cancelled before it starts, cancelled between its steps, or past its budget, and sends nothing more", async () => {
    const { driver, chrome } = await world();
    const abort = new AbortController();
    const cancelledCall: RunningCall = { ...call("window_thumb", {}, 18), cancelled: abort.signal };
    abort.abort();
    const before = chrome.sent.length;
    await expect(driver.thumb(cancelledCall, new Set())).rejects.toMatchObject({ outcome: "cancelled" });
    expect(chrome.sent.length).toBe(before);
    const late: RunningCall = { ...call("window_thumb", {}, 18), deadline: Date.now() - 1 };
    await expect(driver.thumb(late, new Set())).rejects.toMatchObject({ outcome: "failed", code: "failed" });
    expect(chrome.sent.length).toBe(before);
    // Cancelled while the picture is taken: the frame trees are not read again.
    const midway = new AbortController();
    const running: RunningCall = { ...call("window_thumb", {}, 18), cancelled: midway.signal };
    chrome.onSend = (method) => {
      if (method === "Page.captureScreenshot") {
        midway.abort();
      }
    };
    await expect(driver.thumb(running, new Set())).rejects.toMatchObject({ outcome: "cancelled" });
    expect(chrome.sent.slice(before).map((each) => each.method)).toEqual(["Page.getFrameTree", "Page.getLayoutMetrics", "Page.captureScreenshot"]);
  });

  it("pictures the page at near full size, up to the page's own width, in the same way and with the same checks as the small one", async () => {
    const { driver, chrome } = await world();
    await driver.windowNew(call("window_new", { url: "https://shop.example.com/cart" }));
    activeIs(chrome, 1);
    const before = chrome.sent.length;
    const still = await driver.still(call("window_still", { window: "w2" }, 23), new Set());
    expect(still).toMatchObject({ window: "w2", tab: "t2", w: 768, h: 384 });
    expect([...still.bytes.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(new Set(chrome.sent.slice(before).map((each) => each.method))).toEqual(
      new Set(["Page.getFrameTree", "Page.getLayoutMetrics", "Page.captureScreenshot"]),
    );
    activeIs(chrome, 1);
    // A width asked for is the width taken, and a page narrower than the width is not enlarged.
    expect(await driver.still(call("window_still", { window: "w2", width: 300 }, 23), new Set())).toMatchObject({ w: 300 });
    expect(await driver.still(call("window_still", { window: "w2", width: 768 }, 23), new Set(["T1"]))).toMatchObject({ w: 768 });
    await expect(driver.still(call("window_still", { window: "w2" }, 23), new Set(["T2"]))).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    await expect(driver.still(call("window_still", { window: "w9" }, 23), new Set())).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
  });

  it("takes the page at the screen's own pixels, learning the ratio of pixels to points at once, and narrower in steps only when the limit is not met at the lowest quality", async () => {
    const { driver, chrome } = await world();
    chrome.pixelRatio = 1.5;
    chrome.viewWidth = 500;
    // A page of fine print: 90000 bytes at its own width at the lowest quality tried, more at the higher ones and wider.
    const qualities: (number | undefined)[] = [];
    chrome.shotBytes = (width, quality) => {
      if (width > 400) {
        qualities.push(quality);
      }
      return Math.round(width * 120 * ((quality ?? 22) / 22) ** 0.5);
    };
    // Own pixels are 750 wide; at 22 they are 90000 bytes, in the limit; 50 and 35 are not.
    const own = await driver.still(call("window_still", {}, 23), new Set());
    expect(own.w).toBe(750);
    expect(own.bytes.length).toBeLessThanOrEqual(92_000);
    expect(qualities.slice(0, 3)).toEqual([50, 35, 22]);
    // A page that is more than that at 22 is taken at four fifths of the width asked (614), and again (491), and not made to fit by a lower quality than 22.
    chrome.shotBytes = (width, quality) => Math.round(width * 160 * ((quality ?? 22) / 22) ** 0.5);
    const narrower = await driver.still(call("window_still", {}, 23), new Set());
    expect(narrower.w).toBe(491);
    expect(narrower.bytes.length).toBeLessThanOrEqual(92_000);
    // One too large at every width is too_large.
    chrome.shotBytes = () => 200_000;
    await expect(driver.still(call("window_still", {}, 23), new Set())).rejects.toMatchObject({ outcome: "failed", code: "too_large" });
  });

  it("refuses a tab a fill, a payment or a checkout is pending in, and a window that isn't there", async () => {
    const { driver } = await world();
    await driver.windowNew(call("window_new"));
    await expect(driver.thumb(call("window_thumb", { window: "w2" }, 18), new Set(["T2"]))).rejects.toMatchObject({ outcome: "refused", code: "secret_field" });
    expect(readBoxWindowThumb(await driver.thumb(call("window_thumb", { window: "w2" }, 18), new Set(["T1"])))).toMatchObject({ window: "w2" });
    await expect(driver.thumb(call("window_thumb", { window: "w9" }, 18), new Set())).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
  });
});

describe("the runtime's start", () => {
  const stopped = async () => undefined;
  function started(chromeStart: () => Promise<Cdp>, nekoStart: () => Promise<void>) {
    return new BoxRuntime({
      chrome: { start: chromeStart, stop: stopped, running: true, version: "150.0", sandboxed: async () => true } as unknown as ChromeProcess,
      neko: { start: nekoStart, stop: stopped } as unknown as Neko,
      profile: "/nowhere",
      start: "AAAAAAAAAAAAAAAAAAAAAA",
      reach: async () => ({ udp: null, tls: null }),
    });
  }
  const later = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("starts neko while Chrome is still starting, and is up once both are", async () => {
    const events: string[] = [];
    let chromeUp = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      chromeUp = resolve;
    });
    const runtime = started(
      async () => {
        events.push("chrome starting");
        await gate;
        events.push("chrome up");
        return new FakeChrome() as unknown as Cdp;
      },
      async () => {
        events.push("neko up");
      },
    );
    let done = false;
    const running = runtime.start().then(() => {
      done = true;
    });
    await later();
    expect(events).toContain("neko up");
    expect(events).not.toContain("chrome up");
    expect(done).toBe(false);
    chromeUp();
    await running;
    expect(events.indexOf("neko up")).toBeLessThan(events.indexOf("chrome up"));
  });

  it("stops neko and Chrome when one of them fails to start, so no child keeps the broker alive without a listener", async () => {
    const stops: string[] = [];
    const runtime = new BoxRuntime({
      chrome: {
        start: async () => {
          throw new Error("Chrome opened no tab");
        },
        stop: async () => void stops.push("chrome"),
        running: false,
        version: "150.0",
        sandboxed: async () => true,
      } as unknown as ChromeProcess,
      neko: { start: async () => undefined, stop: async () => void stops.push("neko") } as unknown as Neko,
      profile: "/nowhere",
      start: "AAAAAAAAAAAAAAAAAAAAAA",
      reach: async () => ({ udp: null, tls: null }),
    });
    await expect(runtime.start()).rejects.toThrow("Chrome opened no tab");
    expect(stops.sort()).toEqual(["chrome", "neko"]);
  });

  it("fails when neko fails, and when Chrome fails, whichever comes first", async () => {
    await expect(
      started(
        async () => new FakeChrome() as unknown as Cdp,
        async () => {
          throw new Error("neko didn't answer");
        },
      ).start(),
    ).rejects.toThrow("neko didn't answer");
    await expect(
      started(
        async () => {
          throw new Error("Chrome opened no tab");
        },
        async () => undefined,
      ).start(),
    ).rejects.toThrow("Chrome opened no tab");
  });
});

describe("a picture the model can read (rule 203)", () => {
  const Whole = 42;
  const base64urlBytes = (text: string): number => decodeBase64url(text)?.length ?? -1;

  /** What the page's scan for things to black out finds, from now on, and every cover put and picture taken, in order. */
  function scanning(chrome: FakeChrome): { fields: number[][]; readonly order: string[] } {
    const state = { fields: [] as number[][], order: [] as string[] };
    const send = chrome.send.bind(chrome);
    // What a call to Chrome is, for the order: a cover put on or taken off, a picture, or nothing to note.
    const noted = (method: string, expression: string): string | undefined => {
      if (method === "Page.captureScreenshot") {
        return "picture";
      }
      if (method !== "Runtime.evaluate" || !expression.includes("data-cover")) {
        return undefined;
      }
      return expression.includes("createElement") ? "cover" : "uncover";
    };
    chrome.send = async (method, params, options) => {
      const expression = String(params?.expression ?? "");
      if (method === "Runtime.evaluate" && expression.includes("createTreeWalker")) {
        chrome.sent.push({ method, params: params ?? {}, sessionId: options?.sessionId });
        return { result: { type: "object", value: { fields: state.fields, texts: [] } } };
      }
      const what = noted(method, expression);
      if (what !== undefined) {
        state.order.push(what);
      }
      return send(method, params, options);
    };
    return state;
  }

  it("is taken at the page's own pixels at quality 70 when that fits 150000 bytes, and stays within what one result holds without parts", async () => {
    const { driver, chrome } = await world();
    scanning(chrome);
    const asked: Array<{ width: number; quality: number | undefined }> = [];
    chrome.shotBytes = (width, quality) => {
      asked.push({ width, quality });
      return Math.round(width * 110 * ((quality ?? 45) / 70));
    };
    const big = await driver.lookTaken(call("look", { parts: true }, Whole), new Set());
    expect(big.taken.w).toBe(1000);
    expect(asked.at(-1)).toEqual({ width: 1000, quality: 70 });
    expect(big.taken.bytes.length).toBeGreaterThan(100_000);
    expect(big.taken.bytes.length).toBeLessThanOrEqual(150_000);
    // Without parts the picture rides in the result, as it always did: 14000 bytes at most.
    const small = readBoxLook(await driver.look(call("look", {}, Whole), new Set()));
    expect(small?.data.length).toBeLessThanOrEqual(14_000);
    // And parts is not read on a connection below minor 42.
    const older = await driver.lookTaken(call("look", { parts: true }, 41), new Set());
    expect(older.taken.bytes.length).toBeLessThanOrEqual(14_000);
  });

  it("is taken at a lower quality, then narrower, until it fits, and is too_large when it never does", async () => {
    const { driver, chrome } = await world();
    scanning(chrome);
    const asked: Array<number | undefined> = [];
    chrome.shotBytes = (width, quality) => {
      // (the first picture, at the lowest quality, is the box learning the screen's pixels to a point)
      if ((quality ?? 0) >= 28) {
        asked.push(quality);
      }
      return Math.round(width * 260 * ((quality ?? 45) / 70));
    };
    const fitted = await driver.lookTaken(call("look", { parts: true }, Whole), new Set());
    expect(asked.slice(0, 2)).toEqual([70, 55]);
    expect(fitted.taken.w).toBeLessThan(1000);
    expect(fitted.taken.bytes.length).toBeLessThanOrEqual(150_000);
    chrome.shotBytes = () => 400_000;
    await expect(driver.lookTaken(call("look", { parts: true }, Whole), new Set())).rejects.toMatchObject({ outcome: "failed", code: "too_large" });
  });

  it("blacks out what a look blacks out before every picture it takes, in parts and of a node, and drops one taken while a new field showed", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("open", { url: "https://shop.example.com/button" }));
    const read = readObservation(await driver.observe({}, call("observe")));
    const button = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
    const node = { ref: String(button?.ref), role: "button", name: "Go" };
    const scan = scanning(chrome);
    scan.fields = [[20, 20, 200, 30]];
    chrome.shotBytes = (width, quality) => Math.round(width * 260 * ((quality ?? 45) / 70));
    for (const args of [{ parts: true }, { parts: true, ...node }, node]) {
      scan.order.length = 0;
      await driver.lookTaken(call("look", args, Whole), new Set());
      // One cover goes on before the first picture and comes off after the last: no picture is taken without it.
      expect(scan.order[0], JSON.stringify(args)).toBe("cover");
      expect(scan.order.at(-1)).toBe("uncover");
      expect(scan.order.filter((each) => each === "picture").length).toBeGreaterThanOrEqual(1);
      expect(scan.order.indexOf("uncover")).toBe(scan.order.length - 1);
    }
    // A field that holds something shows up while the picture is taken: the picture is dropped.
    chrome.onSend = (method) => {
      if (method === "Page.captureScreenshot") {
        scan.fields = [
          [20, 20, 200, 30],
          [20, 200, 200, 30],
        ];
      }
    };
    await expect(driver.lookTaken(call("look", { parts: true }, Whole), new Set())).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    chrome.onSend = undefined;
    // A tab with a fill, a payment or a checkout pending is not pictured at all, whatever the look asks.
    await expect(driver.lookTaken(call("look", { parts: true, ...node }, Whole), new Set(["T1"]))).rejects.toMatchObject({
      outcome: "refused",
      code: "secret_field",
    });
  });

  it("pictures one node: the region is the node's box with a little room, held to the visible area, and the node is checked as a call's is", async () => {
    const { driver, chrome } = await world();
    await driver.act(call("open", { url: "https://shop.example.com/button" }));
    const read = readObservation(await driver.observe({}, call("observe")));
    const button = read.ok ? read.observation.nodes.find((each) => each.role === "button") : undefined;
    const node = { ref: String(button?.ref), role: "button", name: "Go" };
    scanning(chrome);
    // The fixture's node is at 10,10 and 100 by 50; with 8 pixels of room it starts at 2,2 and is 116 by 66.
    const looked = await driver.lookTaken(call("look", node, Whole), new Set());
    expect(looked.taken.region).toEqual({ x: 2, y: 2, width: 116, height: 66 });
    const clip = chrome.sentOf("Page.captureScreenshot").at(-1)?.params.clip as { x: number; y: number; width: number; height: number };
    expect([clip.x, clip.y, clip.width, clip.height]).toEqual([2, 2, 116, 66]);
    // A node partly past the visible area is pictured as far as it shows; one with no box in it is refused, and nothing is pictured.
    chrome.quad = [950, 480, 1100, 480, 1100, 560, 950, 560];
    expect((await driver.lookTaken(call("look", node, Whole), new Set())).taken.region).toEqual({ x: 942, y: 472, width: 58, height: 28 });
    chrome.quad = [1200, 900, 1300, 900, 1300, 950, 1200, 950];
    const before = chrome.sentOf("Page.captureScreenshot").length;
    await expect(driver.lookTaken(call("look", node, Whole), new Set())).rejects.toMatchObject({ outcome: "refused", code: "obscured" });
    await expect(driver.lookTaken(call("look", { ...node, name: "Stop" }, Whole), new Set())).rejects.toMatchObject({ outcome: "refused", code: "changed" });
    await expect(driver.lookTaken(call("look", { ...node, ref: "e999" }, Whole), new Set())).rejects.toMatchObject({ outcome: "refused", code: "stale_ref" });
    expect(chrome.sentOf("Page.captureScreenshot").length).toBe(before);
    // The node is not read on a connection below minor 42: the look is of the page's visible area.
    chrome.quad = [10, 10, 110, 10, 110, 60, 10, 60];
    expect((await driver.lookTaken(call("look", node, 41), new Set())).taken.region).toEqual({ x: 0, y: 0, width: 1000, height: 500 });
  });

  it("is kept by the box for its parts: look answers its size and parts with no picture in the result, and look_part hands them out to the window that took it", async () => {
    const { chrome, run } = await box();
    scanning(chrome);
    chrome.shotBytes = (width, quality) => Math.round(width * 40 * ((quality ?? 45) / 70));
    await run("window_new", { url: "https://shop.example.com/cart" });
    const text = String((await run("look", { window: "w2", parts: true }, Whole)).text);
    const kept = readBoxLookKept(text);
    expect(kept).toMatchObject({ window: "w2", tab: "t2", w: 1000, look: "k1", size: 40_000, parts: 3 });
    expect(text).not.toContain('"data"');
    const parts: Uint8Array[] = [];
    for (let part = 1; part <= 3; part++) {
      parts.push(decodeBase64url(String((await run("look_part", { window: "w2", look: "k1", part }, Whole)).text)) ?? new Uint8Array());
    }
    expect(parts.map((each) => each.length)).toEqual([15_000, 15_000, 10_000]);
    expect(kept === undefined ? undefined : lookFromParts(kept, parts)).toMatchObject({ w: 1000, h: 500 });
    // A part it has not, a look never taken, and a look of another window are not found: a task takes only its own window's pictures.
    expect(await run("look_part", { window: "w2", look: "k1", part: 4 }, Whole)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("look_part", { window: "w2", look: "k9", part: 1 }, Whole)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("look_part", { window: "w1", look: "k1", part: 1 }, Whole)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(await run("look_part", { look: "k1", part: 1 }, Whole)).toMatchObject({ outcome: "refused", code: "not_found" });
    // A connection below minor 42 has no parts: its look rides in the result, and look_part is no op of its.
    const inline = String((await run("look", { window: "w2", parts: true }, 41)).text);
    expect(readBoxLook(inline)?.data.length).toBeLessThanOrEqual(14_000);
    expect(await run("look_part", { window: "w2", look: "k1", part: 1 }, 41)).toMatchObject({ outcome: "refused", code: "unsupported" });
  });

  it("keeps only the newest few pictures, so a task that looks often holds no more of the box's memory", async () => {
    const { chrome, run } = await box();
    scanning(chrome);
    chrome.shotBytes = () => 20_000;
    for (let take = 0; take < 6; take++) {
      await run("look", { parts: true }, Whole);
    }
    expect(await run("look_part", { look: "k1", part: 1 }, Whole)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(base64urlBytes(String((await run("look_part", { look: "k6", part: 2 }, Whole)).text))).toBe(5000);
  });
});
