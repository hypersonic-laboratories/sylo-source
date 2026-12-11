import { readObservation, readTabLines, withoutHiddenMarks } from "@sylo/protocol/box/observation";
import { describe, expect, it, vi } from "vitest";
import { BrowserDriver } from "./browser.ts";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import { hiddenLocalDetail, isLocalAddress, localTitle, withoutLocalDetail } from "./local-pages.ts";
import { FakeChrome } from "./windows.fixtures.ts";

// The driver's own waits (`delay` of node:timers/promises) run on the global timers here, as in the other scripted-Chrome tests.
vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises));

describe("an address on the box's own loopback", () => {
  it.each([
    "http://localhost:3334/oauth/callback?code=abc",
    "http://LOCALHOST:3334/",
    "http://localhost.:3334/",
    "http://app.localhost:3000/",
    "http://127.0.0.1:3000/",
    "http://127.0.0.2:3000/",
    "http://[::1]:3000/",
    "https://localhost:8443/",
  ])("is %s", (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    "https://example.com/",
    "http://localhost.example.com:3000/",
    "http://notlocalhost:3000/",
    "http://10.0.0.1/",
    "about:blank",
    "",
    "chrome-error://chromewebdata/",
    "no address",
  ])("is not %s", (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });
});

describe("a tab's address as a result reports it", () => {
  it.each([
    // biome-ignore lint/security/noSecrets: a made-up address, not a secret
    ["http://localhost:3334/oauth/callback?code=abc&state=s#more", "http://localhost:3334/oauth/callback"],
    ["http://127.0.0.1:3334/cb?code=abc", "http://127.0.0.1:3334/cb"],
    ["http://[::1]:3334/cb?code=abc", "http://[::1]:3334/cb"],
    // biome-ignore lint/security/noSecrets: a made-up address, not a secret
    ["http://user:secret@localhost:3334/cb?code=abc", "http://localhost:3334/cb"],
    ["http://localhost:3000/", "http://localhost:3000/"],
  ])("loses what follows a local page's path: %s", (address, reported) => {
    expect(withoutLocalDetail(address)).toBe(reported);
  });

  it.each(["https://shop.example.com/a?b=c#d", "http://shop.example.com/a?code=abc", "about:blank", "", "chrome-error://chromewebdata/"])(
    "stays as it is anywhere else: %s",
    (address) => {
      expect(withoutLocalDetail(address)).toBe(address);
    },
  );
});

describe("what a local page's address as the model reads it says was hidden", () => {
  it.each([
    ["http://localhost:8000/?code=abc", "?[hidden]"],
    ["http://localhost:8000/cb#access_token=abc", "#[hidden]"],
    // biome-ignore lint/security/noSecrets: a made-up address, not a secret
    ["http://127.0.0.1:3334/cb?code=abc&state=s#more", "?[hidden]#[hidden]"],
    ["http://localhost:8000/", ""],
    ["http://localhost:8000/?", ""],
    ["https://shop.example.com/a?code=abc#d", ""],
    ["about:blank", ""],
    ["", ""],
  ])("%s: %j", (address, marks) => {
    expect(hiddenLocalDetail(address)).toBe(marks);
  });

  it("holds none of what was hidden", () => {
    // biome-ignore lint/security/noSecrets: a made-up code, not a secret
    const code = "4/0AbCdEfGhIjKlMnOp";
    expect(hiddenLocalDetail(`http://localhost:8000/cb?code=${code}#${code}`)).not.toContain(code);
  });

  it("comes off again, whole, for whatever keeps or opens the address", () => {
    expect(withoutHiddenMarks("http://localhost:8000/?[hidden]")).toBe("http://localhost:8000/");
    expect(withoutHiddenMarks("http://localhost:8000/cb?[hidden]#[hidden]")).toBe("http://localhost:8000/cb");
    expect(withoutHiddenMarks("http://localhost:8000/cb#[hidden]")).toBe("http://localhost:8000/cb");
    expect(withoutHiddenMarks("http://localhost:8000/")).toBe("http://localhost:8000/");
  });
});

const BACK_TO_THE_PROGRAM = "http://localhost:8000/?code=abc123";

describe("a tab on a local page with a query", () => {
  let calls = 0;
  const call = (op: string, args: Record<string, unknown> = {}): RunningCall => {
    calls += 1;
    return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 7 };
  };

  it("is written with the mark where the model reads it, and kept and opened again without it", async () => {
    const chrome = new FakeChrome();
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    const opened = await driver.act(call("open", { url: BACK_TO_THE_PROGRAM }));
    const observed = await driver.observe({}, call("observe"));
    // (the action line repeats the address the call asked for; the page's own address line says its query was hidden)
    for (const text of [opened, observed]) {
      expect(text).toContain("\nURL: http://localhost:8000/?[hidden]\n");
    }
    expect(observed).not.toContain("abc123");
    const listed = await driver.tabs(call("tabs_list"));
    expect(listed).toMatch(/ http:\/\/localhost:8000\/\?\[hidden\]$/u);

    // Every reader of the box's words keeps the address without the mark; the edge's merged listing writes the line again as the box wrote it.
    const read = readObservation(observed);
    expect(read.ok && read.observation.url).toBe("http://localhost:8000/");
    const [line] = readTabLines(listed);
    expect(line?.url).toBe("http://localhost:8000/");
    expect(line?.rest.endsWith("http://localhost:8000/?[hidden]")).toBe(true);

    // The tab goes, and a take-over opens the window's last page again: at the address the box keeps, never the marked one.
    chrome.destroy("T1");
    await driver.reopenForTakeover("w1");
    const navigated = chrome.sentOf("Page.navigate").map((each) => each.params.url);
    expect(navigated.at(-1)).toBe("http://localhost:8000/");
    expect(navigated.some((url) => String(url).includes("[hidden]"))).toBe(false);
  });

  it("is written with no mark when its address has no query", async () => {
    const chrome = new FakeChrome();
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    await driver.act(call("open", { url: "http://localhost:8000/preview" }));
    const observed = await driver.observe({}, call("observe"));
    expect(observed).toContain("\nURL: http://localhost:8000/preview\n");
    expect(observed).not.toContain("[hidden]");
  });
});

describe("a local page's title as a result writes it", () => {
  it.each([
    ["localhost:8000/?code=abc", "http://localhost:8000/?code=abc", "localhost:8000/?[hidden]"],
    ["http://localhost:8000/?code=abc", "http://localhost:8000/?code=abc", "http://localhost:8000/?[hidden]"],
    ["localhost:8000?code=abc", "http://localhost:8000/?code=abc", "localhost:8000?[hidden]"],
    ["127.0.0.1:3334/cb#access_token=abc", "http://127.0.0.1:3334/cb#access_token=abc", "127.0.0.1:3334/cb#[hidden]"],
    // biome-ignore lint/security/noSecrets: a made-up address, not a secret
    ["[::1]:3000/cb?code=abc&state=s#more", "http://[::1]:3000/cb?code=abc&state=s#more", "[::1]:3000/cb?[hidden]#[hidden]"],
    ["https://localhost:8443/cb?code=abc", "https://localhost:8443/cb?code=abc", "https://localhost:8443/cb?[hidden]"],
    ["localhost:8000/cb?code=abc", "http://localhost:8000/cb", "localhost:8000/cb?[hidden]"],
    ["localhost:8000/", "http://localhost:8000/", "localhost:8000/"],
  ])("hides what the address does when it is the page's own address: %s at %s", (title, address, written) => {
    expect(localTitle(title, address)).toBe(written);
  });

  it.each([
    ["Signed in", "http://localhost:8000/?code=abc"],
    ["", "http://localhost:8000/?code=abc"],
    ["localhost:8000/other?code=abc", "http://localhost:8000/cb?code=abc"],
    ["127.0.0.1:8000/?code=abc", "http://localhost:8000/?code=abc"],
    ["shop.example.com/a?code=abc", "http://localhost:8000/"],
    ["localhost:8000/?code=abc", "https://shop.example.com/a?code=abc"],
    ["shop.example.com/a?code=abc", "https://shop.example.com/a?code=abc"],
  ])("is as it is otherwise: %s at %s", (title, address) => {
    expect(localTitle(title, address)).toBe(title);
  });
});

describe("a local page's title", () => {
  // biome-ignore lint/security/noSecrets: a made-up code, not a secret
  const code = "4/0AbCdEfGhIjKlMnOp";
  let calls = 0;
  const call = (op: string, args: Record<string, unknown> = {}): RunningCall => {
    calls += 1;
    return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 7 };
  };
  const everything = async (driver: BrowserDriver): Promise<string[]> => [await driver.observe({}, call("observe")), await driver.tabs(call("tabs_list"))];

  it.each([
    [
      "as Chrome writes an address, without http://",
      (url: string) => url.replace(/^http:\/\//u, ""),
      "localhost:8000/?[hidden]",
      "127.0.0.1:3334/cb?[hidden]#[hidden]",
    ],
    ["whole", (url: string) => url, "", ""],
  ])("hides what its address does when Chrome names a page with no title of its own by its address, %s", async (_, titleOf, first, second) => {
    const chrome = new FakeChrome();
    chrome.titleOf = titleOf;
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    const opened = await driver.act(call("open", { url: `http://localhost:8000/?code=${code}` }));
    const added = await driver.act(call("tabs_new", { url: `http://127.0.0.1:3334/cb?code=${code}&state=s#${code}` }));
    const [observed = "", listed = ""] = await everything(driver);
    // (an action line repeats the address its call asked for, which the model wrote; the page's own lines are what Chrome reported)
    for (const text of [opened.split("\n").slice(1).join("\n"), added.split("\n").slice(1).join("\n"), observed, listed]) {
      expect(text).not.toContain(code);
    }
    // the page's title is its accessibility root's name, which the fake gives as Chrome's title
    expect(observed).toContain(
      `Page: ${JSON.stringify(titleOf("http://127.0.0.1:3334/cb?[hidden]#[hidden]"))}\nURL: http://127.0.0.1:3334/cb?[hidden]#[hidden]\n`,
    );
    expect(observed).toContain(`\n  t1 ${JSON.stringify(first)} http://localhost:8000/?[hidden]\n`);
    expect(listed).toContain(` ${JSON.stringify(first)} http://localhost:8000/?[hidden]`);
    expect(listed).toContain(` ${JSON.stringify(second)} http://127.0.0.1:3334/cb?[hidden]#[hidden]`);
    expect((await driver.tabList()).map((tab) => tab.title)).toEqual([first, second]);
  });

  it("is kept when the page has one of its own", async () => {
    const chrome = new FakeChrome();
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    await driver.act(call("open", { url: `http://localhost:8000/signed-in?code=${code}` }));
    const [observed = "", listed = ""] = await everything(driver);
    expect(observed).toContain('Page: "signed-in"\nURL: http://localhost:8000/signed-in?[hidden]\n');
    expect(listed).toContain(' "signed-in" http://localhost:8000/signed-in?[hidden]');
  });

  it("is left as it is on a page anywhere else, an address as Chrome writes it too", async () => {
    const chrome = new FakeChrome();
    chrome.titleOf = (url) => url.replace(/^https:\/\//u, "");
    const driver = await BrowserDriver.attach(chrome as unknown as Cdp);
    await driver.act(call("open", { url: "https://shop.example.com/find?q=lamps" }));
    const [observed = "", listed = ""] = await everything(driver);
    // biome-ignore lint/security/noSecrets: a made-up address, not a secret
    expect(observed).toContain('Page: "shop.example.com/find?q=lamps"\nURL: https://shop.example.com/find?q=lamps\n');
    expect(listed).toContain(' "shop.example.com/find?q=lamps" https://shop.example.com/find?q=lamps');
  });
});
