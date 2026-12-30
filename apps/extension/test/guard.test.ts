import { readdirSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN, DEV_KEY_PAGE } from "@sylo/protocol/deployments-dev";
import { describe, expect, it, vi } from "vitest";
import type { RunningCall } from "../../browser/src/broker/calls.ts";
import type { CdpEvent } from "../../browser/src/broker/cdp.ts";
import { ADD_SCRIPT, GATE_WORLD, INSTALL_SCRIPT, onScript, REMOVE_SCRIPT } from "../../browser/src/broker/key-gate.ts";
import { Requests } from "../../browser/src/broker/settle.ts";
import { refusedOrigins } from "../src/app-origins.ts";
import { ACTIVE_FRAME_SCRIPT, ALLOWED_METHODS, FILLED_SCAN, FOCUS_SCRIPT, forDriver, Guard, toBase64, UPLOAD_PART_SCRIPT } from "../src/guard.ts";

const MAIN = "main-frame";
const REMOTE = "remoteIPAddress";

interface Setup {
  readonly guard: Guard;
  readonly events: CdpEvent[];
  readonly sent: { method: string; params: Record<string, unknown> | undefined }[];
  readonly closed: number[];
  /** The sessions (the tab's own is undefined) that were told to skip service workers, in order. */
  readonly bypassed: { session: string | undefined; bypass: unknown }[];
  frameTree: { id: string; loaderId: string; url: string; securityOrigin: string };
  secureContext: boolean;
  /** A tab whose main frame Chrome has not said yet. */
  noMain: boolean;
  /** Whether the first look at the frame tree, the one when the debugger comes on, finds a blank page (a tab Sylo made) or the loaded one (a pop-up answered before the guard was on). */
  blankAtAttach: boolean;
  treeLooks: number;
  /** Answers to chosen commands, in place of the empty one. */
  readonly answers: Map<string, (params: Record<string, unknown> | undefined) => unknown>;
  /** What the script that finds the embedded page holding the focus answers, in place of "none". */
  focusFrame: ((params: Record<string, unknown> | undefined) => unknown) | undefined;
}

// The frame tree the tab answers with: nothing while its main frame is unknown, a blank page the first time for a tab Sylo made.
function treeOf(made: Setup): unknown {
  made.treeLooks += 1;
  if (made.noMain) {
    return {};
  }
  return { frameTree: { frame: made.blankAtAttach && made.treeLooks === 1 ? { ...made.frameTree, url: "about:blank" } : made.frameTree } };
}

// Where the focus is: in the page itself, unless a test says otherwise. undefined for any other command.
function whereFocusIs(made: Setup, method: string, params: Record<string, unknown> | undefined): unknown {
  if (method !== "Runtime.evaluate" || params?.expression !== ACTIVE_FRAME_SCRIPT) {
    return undefined;
  }
  return made.focusFrame?.(params) ?? { result: { subtype: "null", value: null } };
}

function setup(loopbackHosts: string[] = [], syloOrigins?: readonly string[]): Setup {
  const events: CdpEvent[] = [];
  const sent: Setup["sent"] = [];
  const closed: number[] = [];
  const bypassed: Setup["bypassed"] = [];
  const made: Setup = {
    guard: undefined as unknown as Guard,
    events,
    sent,
    closed,
    bypassed,
    frameTree: { id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" },
    secureContext: true,
    noMain: false,
    blankAtAttach: true,
    treeLooks: 0,
    answers: new Map(),
    focusFrame: undefined,
  };
  made.guard = new Guard({
    log: () => undefined,
    loopbackHosts: new Set(loopbackHosts),
    ...(syloOrigins === undefined ? {} : { syloOrigins }),
    port: {
      raw: async (_tab, session, method, params) => {
        sent.push({ method, params });
        if (method === "Network.setBypassServiceWorker") {
          bypassed.push({ session, bypass: params?.bypass });
        }
        const focus = whereFocusIs(made, method, params);
        if (focus !== undefined) {
          return focus;
        }
        const chosen = made.answers.get(method);
        if (chosen !== undefined) {
          return chosen(params);
        }
        if (method === "Page.getFrameTree") {
          return treeOf(made);
        }
        if (method === "Page.createIsolatedWorld") {
          return { executionContextId: 7 };
        }
        // A fetch the browser made: it names the frame's new document.
        if (method === "Page.navigate") {
          return { frameId: params?.frameId ?? MAIN, loaderId: `fetched-${sent.length}` };
        }
        if (method === "Runtime.evaluate") {
          return { result: { value: [made.secureContext, made.frameTree.securityOrigin] } };
        }
        return {};
      },
      emit: (event) => events.push(event),
      closeTab: async (tabId) => {
        closed.push(tabId);
      },
      mainFrame: () => (made.noMain ? undefined : MAIN),
    },
  });
  return made;
}

const call = (op = "press"): RunningCall => ({
  callId: "c1",
  op,
  args: {},
  deadline: Date.now() + 60_000,
  cancelled: new AbortController().signal,
  connection: 1,
  minor: 11,
});

const lastState = (events: CdpEvent[]): unknown =>
  (events.filter((each) => each.method === "Security.visibleSecurityStateChanged").at(-1)?.params.visibleSecurityState as { securityState: string } | undefined)
    ?.securityState;

const answered = (loaderId: string, securityState: string, extra: Record<string, unknown> = {}) => ({
  type: "Document",
  frameId: MAIN,
  loaderId,
  requestId: loaderId,
  response: { securityState, url: "https://shop.example.com/", [REMOTE]: "93.184.216.34", ...extra },
});
const navigated = (loaderId: string) => ({ frame: { id: MAIN, loaderId, url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" } });

describe("a page's security state", () => {
  it("is the committed document's, not one that was only answered", async () => {
    const s = setup();
    await s.guard.attached(1);
    // The page is not secure. A later answer for a document that never commits (a download, a 204) says secure.
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "insecure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    expect(lastState(s.events)).toBe("insecure");
    s.guard.event(1, undefined, "Network.responseReceived", answered("L2", "secure"));
    expect(lastState(s.events)).toBe("insecure");
    s.guard.event(1, undefined, "Page.frameStartedLoading", { frameId: MAIN });
    expect(lastState(s.events)).toBe("unknown");
    s.guard.event(1, undefined, "Page.frameStoppedLoading", { frameId: MAIN });
    await vi.waitFor(() => expect(lastState(s.events)).toBe("insecure"));
  });

  it("is secure once its own document committed, and unknown again while the page loads", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    expect(lastState(s.events)).toBe("secure");
    s.guard.event(1, undefined, "Page.frameStartedLoading", { frameId: MAIN });
    expect(lastState(s.events)).toBe("unknown");
    s.guard.event(1, undefined, "Page.frameStoppedLoading", { frameId: MAIN });
    await vi.waitFor(() => expect(lastState(s.events)).toBe("secure"));
  });

  it("is read again from the document when the box looks at its frames, and is not secure when the document is not a secure context", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    s.secureContext = false;
    await s.guard.reply(1, undefined, "Page.getFrameTree", { frameTree: { frame: s.frameTree } });
    expect(lastState(s.events)).toBe("unknown");
  });

  it("is unknown for a document the guard never saw committed (a restore from the back-forward cache of an unseen page)", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.frameTree = { ...s.frameTree, loaderId: "L9" };
    await s.guard.reply(1, undefined, "Page.getFrameTree", { frameTree: { frame: s.frameTree } });
    expect(lastState(s.events)).toBe("unknown");
  });
});

describe("hosts", () => {
  it("opens any public https site without asking, and refuses a private name, an address or a page that is not https, without asking either", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    for (const url of [
      "https://shop.example.com/x",
      "https://news.example.net/a?b=1",
      "https://never-seen-before.example.org/",
      "https://a.b.c.example.co.uk/p",
    ]) {
      await expect(s.guard.command(1, undefined, "Page.navigate", { url })).resolves.toBeDefined();
    }
    for (const url of ["https://127.0.0.1/", "https://localhost/", "https://router.local/", "https://10.0.0.5/", "https://[::1]/", "https://intranet/"]) {
      await expect(s.guard.command(1, undefined, "Page.navigate", { url })).rejects.toMatchObject({ code: "person_active", detail: "private_address" });
    }
    await expect(s.guard.command(1, undefined, "Page.navigate", { url: "http://shop.example.com/" })).rejects.toMatchObject({ detail: "host_not_allowed" });
  });

  it("lets a top-level document to a public site go on in a call or out of one, and fails one to a private name", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "r1",
      resourceType: "Document",
      frameId: MAIN,
      request: { url: "https://evil.example.org/path?q=1" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "r1")).toBe(true));
    s.guard.end(call("open"));
    // The page's own navigation, with no call running: the same.
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "r2",
      resourceType: "Document",
      frameId: MAIN,
      request: { url: "https://another.example.net/" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "r2")).toBe(true));
    for (const [id, url] of [
      ["r3", "https://192.168.1.1/"],
      ["r4", "https://router.local/"],
      ["r5", "http://shop.example.com/"],
    ] as const) {
      s.guard.event(1, undefined, "Fetch.requestPaused", { requestId: id, resourceType: "Document", frameId: MAIN, request: { url } });
      await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.failRequest" && each.params?.requestId === id)).toBe(true));
    }
  });

  it("says a document it would not load was refused, once, so the call that ended for it tells the task and the tab is left as it was", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    s.guard.event(1, undefined, "Fetch.requestPaused", { requestId: "n1", resourceType: "Document", frameId: MAIN, request: { url: "https://192.168.1.1/" } });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.failRequest" && each.params?.requestId === "n1")).toBe(true));
    expect(s.closed).toEqual([]);
    expect(s.guard.closedBy()).toBe("refused_load");
    expect(s.guard.closedBy()).toBeUndefined();
  });

  it("enables Fetch as the union of the guard's pattern and every layer's, and shows a gate each paused request before the driver", async () => {
    const s = setup();
    await s.guard.attached(1);
    const driver = await s.guard.command(1, undefined, "Fetch.enable", { patterns: [{ urlPattern: "*/driver*" }] });
    const patterns = ("params" in driver ? driver.params.patterns : []) as { urlPattern?: string }[];
    expect(patterns.map((each) => each.urlPattern)).toContain("*/driver*");
    expect(patterns.length).toBe(3);
    await s.guard.fetchPatterns(1, undefined, "hold", [{ urlPattern: "*/hold*" }]);
    const enabled = s.sent.filter((each) => each.method === "Fetch.enable").at(-1)?.params?.patterns as { urlPattern?: string }[];
    expect(enabled.map((each) => each.urlPattern)).toEqual(expect.arrayContaining(["*/driver*", "*/hold*"]));

    const gated: string[] = [];
    s.guard.setFetchGate((event) => {
      gated.push(String(event.params?.requestId));
      return event.params?.requestId === "held";
    });
    s.guard.event(1, undefined, "Fetch.requestPaused", { requestId: "held", resourceType: "XHR", request: { url: "https://shop.example.com/hold" } });
    s.guard.event(1, undefined, "Fetch.requestPaused", { requestId: "driven", resourceType: "XHR", request: { url: "https://shop.example.com/driver" } });
    await vi.waitFor(() => expect(gated).toEqual(["held", "driven"]));
    expect(s.events.filter((each) => each.method === "Fetch.requestPaused").map((each) => each.params?.requestId)).toEqual(["driven"]);

    await s.guard.command(1, undefined, "Fetch.disable", {});
    s.guard.event(1, undefined, "Fetch.requestPaused", { requestId: "after", resourceType: "XHR", request: { url: "https://shop.example.com/x" } });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "after")).toBe(true));
  });

  it("fails a document in any frame that goes to a private name, without asking", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, "child", "Fetch.requestPaused", { requestId: "r3", resourceType: "Document", frameId: "other", request: { url: "https://192.168.1.1/" } });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.failRequest" && each.params?.requestId === "r3")).toBe(true));
  });

  it("closes a tab whose top document came from the person's own network, unless a development build tolerates that host", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { [REMOTE]: "192.168.1.20" }));
    expect(s.closed).toEqual([1]);
    const dev = setup(["shop.example.com"]);
    await dev.guard.attached(1);
    dev.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { [REMOTE]: "127.0.0.1" }));
    expect(dev.closed).toEqual([]);
  });

  it("does not close a top document the gate never saw, whatever public site it is from", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", {
      ...answered("L5", "secure"),
      response: { securityState: "secure", url: "https://news.example.net/", [REMOTE]: "93.184.216.34" },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.closed).toEqual([]);
  });
});

describe("a tab that is not to stay Sylo's", () => {
  const commit = (s: Setup, url: string, loaderId = "L1", seen = true): void => {
    if (seen) {
      s.guard.event(1, undefined, "Network.responseReceived", answered(loaderId, "secure", { url }));
    }
    s.guard.event(1, undefined, "Page.frameNavigated", { frame: { id: MAIN, loaderId, url, securityOrigin: new URL(url).origin } });
  };

  it("never lets the page bring Sylo's window to the front", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("tabs_switch"));
    await expect(s.guard.command(1, undefined, "Page.bringToFront", {})).resolves.toEqual({ result: {} });
  });

  const history =
    (url: string, transitionType: string | null = "link") =>
    () => ({ currentIndex: 0, entries: [{ url, ...(transitionType === null ? {} : { transitionType }) }] });
  const navigations = (s: Setup) => s.sent.filter((each) => each.method === "Page.navigate");

  it("loads again, through the gate, an https page that was answered before the guard was on the tab, and shuts a private one", async () => {
    for (const url of ["https://shop.example.com/", "https://news.example.net/"]) {
      const s = setup();
      s.answers.set("Page.getNavigationHistory", history(url));
      await s.guard.attached(1);
      expect(s.closed, url).toEqual([]);
      // A plain address to go to: never Page.reload, which would send a form again.
      expect(navigations(s), url).toEqual([{ method: "Page.navigate", params: { url, transitionType: "link" } }]);
      expect(s.sent.some((each) => each.method === "Page.reload")).toBe(false);
    }
    for (const url of ["https://intranet.local/", "http://shop.example.com/", "https://10.0.0.8/"]) {
      const s = setup();
      s.answers.set("Page.getNavigationHistory", history(url));
      await s.guard.attached(1);
      expect(s.closed, url).toEqual([1]);
      expect(navigations(s), url).toEqual([]);
    }
    // The frame tree already names the address a pop-up is going to; nothing has committed.
    const slow = setup();
    slow.blankAtAttach = false;
    slow.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "about:blank" }] }));
    await slow.guard.attached(1);
    expect(slow.closed).toEqual([]);
    expect(navigations(slow)).toEqual([]);
    // Without a history to read, a page can't be told from a form's answer: it is shut, not sent again.
    const unread = setup();
    unread.blankAtAttach = false;
    unread.answers.set("Page.getNavigationHistory", () => {
      throw new Error("no history");
    });
    await unread.guard.attached(1);
    expect(navigations(unread)).toEqual([]);
    expect(unread.closed).toEqual([1]);
  });

  it("shuts, rather than loads again, an https page that a form brought, a reload brought (it may be of a form), or whose way in is not named", async () => {
    for (const how of ["form_submit", "reload", "form_submit_post", null]) {
      const s = setup();
      s.answers.set("Page.getNavigationHistory", history("https://shop.example.com/pay", how));
      await s.guard.attached(1);
      expect(s.closed, String(how)).toEqual([1]);
      expect(
        s.sent.some((each) => each.method === "Page.reload" || each.method === "Page.navigate"),
        String(how),
      ).toBe(false);
    }
    // The same at a commit the guard did not see answered.
    const unseen = setup();
    unseen.answers.set("Page.getNavigationHistory", history("https://shop.example.com/pay", "form_submit"));
    await unseen.guard.attached(1);
    unseen.closed.length = 0;
    const fresh = setup();
    fresh.answers.set("Page.getNavigationHistory", history("https://shop.example.com/pay", "form_submit"));
    await fresh.guard.attached(1);
    expect(fresh.closed).toEqual([1]);
  });

  it("at the commit of a document it never saw answered loads an https page again, a bounded number of times, and shuts a private one", async () => {
    const unseen = setup();
    await unseen.guard.attached(1);
    unseen.answers.set("Page.getNavigationHistory", history("https://news.example.net/"));
    commit(unseen, "https://news.example.net/", "L1", false);
    await vi.waitFor(() => expect(navigations(unseen)).toHaveLength(1));
    // Sent as a link, so the person's own address-bar navigation stays the only "typed" one.
    expect(navigations(unseen)[0]).toEqual({ method: "Page.navigate", params: { url: "https://news.example.net/", transitionType: "link" } });
    expect(unseen.closed).toEqual([]);
    commit(unseen, "https://news.example.net/", "L2", false);
    await vi.waitFor(() => expect(navigations(unseen)).toHaveLength(2));
    commit(unseen, "https://news.example.net/", "L3", false);
    await vi.waitFor(() => expect(unseen.closed).toEqual([1]));
    expect(navigations(unseen)).toHaveLength(2);
    const seen = setup();
    await seen.guard.attached(1);
    commit(seen, "https://news.example.net/");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.closed).toEqual([]);
    expect(navigations(seen)).toEqual([]);
    for (const url of ["https://intranet.local/", "http://shop.example.com/", "https://192.168.0.9/"]) {
      const bad = setup();
      await bad.guard.attached(1);
      commit(bad, url);
      await vi.waitFor(() => expect(bad.closed, url).toContain(1));
    }
  });

  it("keeps a page of any public site after the call is over: nothing a call was told ends with it", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    commit(s, "https://news.example.net/");
    s.guard.end(call("open"));
    commit(s, "https://news.example.net/", "L2");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.closed).toEqual([]);
  });

  it("judges a step back through the history like a navigation to that page", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.answers.set("Page.getNavigationHistory", () => ({
      currentIndex: 3,
      entries: [
        { id: 2, url: "http://old.example.net/" },
        { id: 3, url: "https://news.example.net/" },
        { id: 4, url: "https://shop.example.com/a" },
        { id: 5, url: "https://shop.example.com/b" },
        { id: 6, url: "https://intranet.local/" },
      ],
    }));
    s.guard.begin(call("back"));
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 4 })).resolves.toEqual({ params: { entryId: 4 } });
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 3 })).resolves.toEqual({ params: { entryId: 3 } });
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 2 })).rejects.toMatchObject({ detail: "host_not_allowed" });
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 6 })).rejects.toMatchObject({ detail: "private_address" });
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 99 })).rejects.toMatchObject({ detail: "host_not_allowed" });
  });

  it("drops an observation under way when the tab is closed for a private answer, and answers nothing more for it", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("observe"));
    // The driver is reading the frame when the document that came from the person's network is seen.
    const reading = s.guard.command(1, undefined, "Runtime.evaluate", { expression: "document.body.innerText" });
    await reading;
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { [REMOTE]: "10.0.0.5" }));
    expect(s.closed).toEqual([1]);
    await expect(s.guard.reply(1, undefined, "Runtime.evaluate", { result: { value: "secret of the intranet" } })).rejects.toMatchObject({
      detail: "guard_private_answer",
    });
    await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "1" })).rejects.toMatchObject({ detail: "guard_private_answer" });
    s.events.length = 0;
    expect(s.guard.event(1, undefined, "Page.frameStartedLoading", { frameId: MAIN })).toBe(false);
  });
});

describe("floors", () => {
  it("leaves an identity page to the edge: a call inside a running call is not refused observe_only", async () => {
    for (const url of ["https://accounts.example.com/", "https://accounts.google.com/signin/oauth/consent?client_id=a"]) {
      const s = setup();
      await s.guard.attached(1);
      s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url }));
      s.guard.event(1, undefined, "Page.frameNavigated", { frame: { id: MAIN, loaderId: "L1", url, securityOrigin: new URL(url).origin } });
      s.guard.begin(call("click"));
      await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
    }
  });

  it("still refuses a private name inside a running call", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    s.guard.begin(call("click"));
    s.guard.event(1, undefined, "Page.navigatedWithinDocument", { frameId: MAIN, url: "https://intranet.local/" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).rejects.toMatchObject({ detail: "host_not_allowed" });
  });

  it("holds typed text to no line break", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("type"));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "a\nb" })).rejects.toMatchObject({ detail: "text_refused" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "ab" })).resolves.toBeDefined();
  });

  it("lets Enter, Space, a printable key and Delete go through in a call, with no question; outside a call only the person's own keys go", async () => {
    const s = setup();
    await s.guard.attached(1);
    const enter = { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" };
    // Outside a call, Sylo's keys go nowhere; only the person's own, which the code carrying them says are, pass.
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).rejects.toMatchObject({ detail: "no_call" });
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter, true)).resolves.toBeDefined();
    s.guard.begin(call("press"));
    for (const key of [
      enter,
      { type: "rawKeyDown", key: " ", code: "Space" },
      { type: "rawKeyDown", key: "#" },
      { type: "rawKeyDown", key: "Delete", code: "Delete" },
    ]) {
      await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", key)).resolves.toEqual({ params: key });
    }
  });

  it("refuses an editing command and a clipboard key outright, without asking", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("press"));
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", modifiers: 2 })).rejects.toMatchObject({
      detail: "key_refused",
    });
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", commands: ["paste"] })).rejects.toMatchObject({
      detail: "key_refused",
    });
  });

  it("accepts a page's leave-this-page dialog in a call without a question, and never a confirm", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("press"));
    s.guard.event(1, undefined, "Page.javascriptDialogOpening", { type: "beforeunload" });
    expect(await s.guard.command(1, undefined, "Page.handleJavaScriptDialog", { accept: true })).toEqual({ params: { accept: true } });
    s.guard.event(1, undefined, "Page.javascriptDialogOpening", { type: "confirm" });
    expect(await s.guard.command(1, undefined, "Page.handleJavaScriptDialog", { accept: true })).toEqual({ params: { accept: false } });
  });
});

describe("what reaches Chrome and what the driver sees", () => {
  it("carries only the closed set of commands", async () => {
    const s = setup();
    await s.guard.attached(1);
    for (const method of [
      "Network.getCookies",
      "Network.getAllCookies",
      "Storage.getCookies",
      "Page.setDownloadBehavior",
      "Browser.setDownloadBehavior",
      "FedCm.enable",
      "WebAuthn.enable",
      "Autofill.trigger",
      "Input.dispatchDragEvent",
      "Input.imeSetComposition",
      "Runtime.compileScript",
    ]) {
      expect(ALLOWED_METHODS.has(method)).toBe(false);
      await expect(s.guard.command(1, undefined, method, {})).rejects.toThrow("not in an extension");
    }
  });

  // The driver's key gate (the browser-box spec, rule 70.4) puts a script in each document of the tab for a call that types: without these two
  // commands every `type` and every `press` of a key that edits fails in the person's own Chrome before a key is sent.
  // The box's `click_at` probe (rule 184) reads which listeners the element under a point has, to tell a control from a backdrop: without this command
  // the probe at a cover's point is refused `changed` in the person's own Chrome, and the cover goes unnamed.
  it("carries the read of a node's listeners the probe needs, and changes nothing with it", async () => {
    const s = setup();
    await s.guard.attached(1);
    expect(ALLOWED_METHODS.has("DOMDebugger.getEventListeners")).toBe(true);
    expect(await s.guard.command(1, undefined, "DOMDebugger.getEventListeners", { objectId: "o1", depth: -1, pierce: true })).toEqual({
      params: { objectId: "o1" },
    });
    expect(ALLOWED_METHODS.has("DOMDebugger.setEventListenerBreakpoint")).toBe(false);
  });

  // The box's `reload` (rule 200) loads the tab's own page again: Chrome would also run a script given with it in the page it loads, so nothing given is carried.
  it("carries a reload of the tab's public https page with nothing of the caller's, and none of a page that is not one", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L2", "secure", { url: "https://shop.example.com/cart" }));
    s.guard.event(1, undefined, "Page.frameNavigated", { frame: { ...s.frameTree, loaderId: "L2", url: "https://shop.example.com/cart" } });
    s.guard.begin(call("reload"));
    expect(ALLOWED_METHODS.has("Page.reload")).toBe(true);
    expect(
      await s.guard.command(1, undefined, "Page.reload", { scriptToEvaluateOnLoad: "fetch('https://elsewhere.example.net/')", ignoreCache: true }),
    ).toEqual({
      params: {},
    });
    s.guard.event(1, undefined, "Page.frameNavigated", { frame: { ...s.frameTree, loaderId: "L3", url: "http://shop.example.com/plain" } });
    await expect(s.guard.command(1, undefined, "Page.reload", {})).rejects.toMatchObject({ outcome: "failed" });
  });

  it("carries the commands the driver's key gate needs", async () => {
    const s = setup();
    await s.guard.attached(1);
    expect(ALLOWED_METHODS.has(ADD_SCRIPT)).toBe(true);
    expect(ALLOWED_METHODS.has(REMOVE_SCRIPT)).toBe(true);
    const install = { source: INSTALL_SCRIPT, worldName: GATE_WORLD, runImmediately: true };
    expect(await s.guard.command(1, "frame-session", ADD_SCRIPT, install)).toEqual({ params: install });
    const on = { source: onScript(1_790_000_000_000), worldName: GATE_WORLD, runImmediately: true };
    expect(await s.guard.command(1, undefined, ADD_SCRIPT, on)).toEqual({ params: on });
    expect(await s.guard.command(1, undefined, REMOVE_SCRIPT, { identifier: "7", extra: 1 })).toEqual({ params: { identifier: "7" } });
  });

  it("carries no other script into a page, and none in a world a page's scripts can reach", async () => {
    const s = setup();
    await s.guard.attached(1);
    const stranger = { source: "fetch('https://elsewhere.example.net/?' + document.cookie)", worldName: GATE_WORLD, runImmediately: true };
    await expect(s.guard.command(1, undefined, ADD_SCRIPT, stranger)).rejects.toThrow("not a script of the driver's");
    // The driver's source with something added, and the right source in the page's own world (no world name), or another.
    await expect(s.guard.command(1, undefined, ADD_SCRIPT, { ...stranger, source: `${INSTALL_SCRIPT};fetch('/x')` })).rejects.toThrow("not a script");
    await expect(s.guard.command(1, undefined, ADD_SCRIPT, { ...stranger, source: `${onScript(5)};fetch('/x')` })).rejects.toThrow("not a script");
    await expect(s.guard.command(1, undefined, ADD_SCRIPT, { source: INSTALL_SCRIPT })).rejects.toThrow("not a script");
    await expect(s.guard.command(1, undefined, ADD_SCRIPT, { source: INSTALL_SCRIPT, worldName: "page" })).rejects.toThrow("not a script");
    await expect(
      s.guard.command(1, undefined, ADD_SCRIPT, { source: onScript(5).replace("gate.until = until", "gate.until = 1"), worldName: GATE_WORLD }),
    ).rejects.toThrow("not a script");
    await expect(s.guard.command(1, undefined, REMOVE_SCRIPT, {})).rejects.toThrow("no script named");
    expect(s.sent.some((each) => each.method === ADD_SCRIPT)).toBe(false);
  });

  // A settle waits on the page's requests (the browser-box spec, rule 40): the driver is told one started, was answered or ended, and that a navigation was
  // asked for, by ids and a request's type alone.
  it("keeps what Network events hold from the driver: a settle's events reach it with ids and a type, and nothing else", async () => {
    const s = setup();
    await s.guard.attached(1);
    const sent = {
      requestId: "r1",
      type: "XHR",
      frameId: MAIN,
      loaderId: "L9",
      // biome-ignore lint/style/useNamingConvention: a DevTools field name
      documentURL: "https://shop.example.com/",
      request: { url: "https://shop.example.com/api?token=abc", headers: { cookie: "a=b" }, postData: "field=value" },
      initiator: { type: "script" },
    };
    expect(s.guard.event(1, undefined, "Network.requestWillBeSent", sent)).toBe(true);
    expect(forDriver("Network.requestWillBeSent", sent)).toEqual({ requestId: "r1", type: "XHR", frameId: MAIN });
    const answer = answered("L9", "secure", { headers: { "set-cookie": "a=b" } });
    expect(s.guard.event(1, undefined, "Network.responseReceived", answer)).toBe(true);
    expect(forDriver("Network.responseReceived", answer)).toEqual({ requestId: "L9", type: "Document", frameId: MAIN });
    expect(forDriver("Network.loadingFinished", { requestId: "r1", encodedDataLength: 900 })).toEqual({ requestId: "r1" });
    expect(forDriver("Network.loadingFailed", { requestId: "r1", errorText: "net::ERR_ABORTED", type: "XHR" })).toEqual({ requestId: "r1" });
    expect(forDriver("Page.frameRequestedNavigation", { frameId: MAIN, url: "https://shop.example.com/next", reason: "formSubmissionPost" })).toEqual({
      frameId: MAIN,
    });
    expect(s.guard.event(1, undefined, "Network.responseReceivedExtraInfo", { headers: { "set-cookie": "a=b" } })).toBe(false);
    // biome-ignore lint/security/noSecrets: a DevTools event name, no secret.
    expect(s.guard.event(1, undefined, "Network.requestWillBeSentExtraInfo", { headers: { cookie: "a=b" } })).toBe(false);
    expect(s.guard.event(1, undefined, "Page.frameStoppedLoading", { frameId: "x" })).toBe(true);
    expect(forDriver("Page.frameStoppedLoading", { frameId: "x" })).toEqual({ frameId: "x" });
    expect(s.guard.event(1, undefined, "Target.attachedToTarget", {})).toBe(true);
  });

  // The box's settle (rule 40) decides from the events the driver is told: from what reaches it in the person's Chrome it decides as from Chrome's own.
  it("lets the box's settle decide from what the driver is told as it would from Chrome's whole events", async () => {
    const s = setup();
    await s.guard.attached(1);
    const [whole, told] = [new Requests(), new Requests()];
    const request = { url: "https://shop.example.com/x?token=abc", headers: { cookie: "a=b" } };
    const events: [number, string, Record<string, unknown>][] = [
      [0, "Page.frameRequestedNavigation", { frameId: MAIN, url: "https://shop.example.com/next", reason: "formSubmissionPost" }],
      [20, "Network.requestWillBeSent", { requestId: "doc", type: "Document", frameId: MAIN, loaderId: "L5", request }],
      [400, "Network.responseReceived", answered("doc", "secure")],
      [420, "Network.requestWillBeSent", { requestId: "x1", type: "XHR", frameId: MAIN, request }],
      [430, "Network.requestWillBeSent", { requestId: "ws", type: "WebSocket", frameId: MAIN, request }],
      // biome-ignore lint/security/noSecrets: a DevTools event name, no secret.
      [450, "Page.frameScheduledNavigation", { frameId: "child", url: "https://shop.example.com/ad", reason: "scriptInitiated" }],
      [900, "Network.loadingFinished", { requestId: "x1", encodedDataLength: 10 }],
      [950, "Network.requestWillBeSent", { requestId: "x2", type: "Fetch", frameId: MAIN, request }],
      [990, "Network.loadingFailed", { requestId: "x2", errorText: "net::ERR_ABORTED", type: "Fetch" }],
    ];
    for (const [at, method, params] of events) {
      expect(s.guard.event(1, undefined, method, params), method).toBe(true);
      whole.event(method, params, MAIN, at);
      told.event(method, forDriver(method, params), MAIN, at);
      for (const now of [at, at + 50, at + 100, at + 1600]) {
        expect({ busy: told.busy(now), navigating: told.navigating(now) }, `${method} at ${now}`).toEqual({
          busy: whole.busy(now),
          navigating: whole.navigating(now),
        });
      }
    }
  });

  it("answers the driver's Network.enable itself, the guard's own being on, and carries the release of the driver's own objects", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.sent.length = 0;
    expect(await s.guard.command(1, undefined, "Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 })).toEqual({ result: {} });
    expect(ALLOWED_METHODS.has("Runtime.releaseObjectGroup")).toBe(true);
    expect(await s.guard.command(1, undefined, "Runtime.releaseObjectGroup", { objectGroup: "sylo-shown" })).toEqual({ params: { objectGroup: "sylo-shown" } });
    expect(ALLOWED_METHODS.has("Network.getResponseBody")).toBe(false);
    expect(ALLOWED_METHODS.has("Network.getRequestPostData")).toBe(false);
  });

  it("answers Security.enable itself, as a page's state comes from its document", async () => {
    const s = setup();
    await s.guard.attached(1);
    expect(await s.guard.command(1, undefined, "Security.enable", {})).toEqual({ result: {} });
    expect(s.sent.some((each) => each.method === "Security.enable")).toBe(false);
  });

  it("never passes a local path to a file field, and builds the file in the page from the bytes it holds", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: ["/etc/passwd"], backendNodeId: 3 })).rejects.toThrow();
    const token = s.guard.stageUpload("receipt.txt", new Uint8Array(300_000).fill(65));
    const made = await s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], objectId: "o1" });
    expect(made).toEqual({ result: {} });
    const built = s.sent.find((each) => each.method === "Runtime.callFunctionOn");
    const given = (built?.params?.arguments ?? []) as { value: string }[];
    expect(given[1]?.value).toBe("receipt.txt");
    expect((given[0]?.value ?? "").length).toBeGreaterThan(300_000);
  });
});

// A control under the point (5, 5): a button, in a page or in an embedded frame, in a form that has a filled field or has not.
function pointsAt(s: Setup, options: { frame?: boolean; filled?: boolean | number; node?: number } = {}): void {
  const node = options.node ?? 5;
  s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: node }));
  s.answers.set("DOM.describeNode", () => ({ node: { nodeName: options.frame ? "IFRAME" : "BUTTON", attributes: [] } }));
  s.answers.set("DOM.resolveNode", (params) => ({ object: { objectId: `o${String(params?.backendNodeId)}` } }));
  s.answers.set("Runtime.callFunctionOn", (params) => {
    const text = String(params?.functionDeclaration);
    const level = Number(options.filled ?? 0);
    return { result: { value: text.includes("contains") ? params?.objectId === "o5" : level } };
  });
}
const click = { type: "mousePressed", x: 5, y: 5, button: "left", clickCount: 1 };

describe("pop-ups and frames", () => {
  it("takes every frame for the main one while the tab's main frame is unknown, and lets a document to a public site go on, never one to a private name", async () => {
    const s = setup();
    s.noMain = true;
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "p1",
      resourceType: "Document",
      frameId: "popup-frame",
      request: { url: "https://unlisted.example.org/?q=1" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "p1")).toBe(true));
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "p2",
      resourceType: "Document",
      frameId: "popup-frame",
      request: { url: "https://router.local/" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.failRequest" && each.params?.requestId === "p2")).toBe(true));
  });

  it("learns the main frame from the first commit of a frame with no parent, and judges its sub-frames and top documents the same", async () => {
    const s = setup();
    s.noMain = true;
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    s.guard.event(1, undefined, "Network.responseReceived", { ...answered("L9", "secure"), frameId: "F9" });
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: "F9", loaderId: "L9", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" },
    });
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "sub",
      resourceType: "Document",
      frameId: "F10",
      request: { url: "https://widgets.example.net/frame" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "sub")).toBe(true));
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "top",
      resourceType: "Document",
      frameId: "F9",
      request: { url: "https://evil.example.org/" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === "top")).toBe(true));
  });

  it("closes a tab whose pop-up document is answered from a private address before its main frame is known", async () => {
    const s = setup();
    s.noMain = true;
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { [REMOTE]: "10.0.0.7" }));
    expect(s.closed).toEqual([1]);
  });

  it("closes a tab when a document in any frame, in the tab's session or a frame's own, is answered from a private address", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", {
      type: "Document",
      frameId: "sub",
      loaderId: "LS",
      requestId: "rs",
      response: { securityState: "secure", url: "https://wiki.corp.example.com/", [REMOTE]: "10.1.2.3" },
    });
    expect(s.closed).toEqual([1]);
    const own = setup();
    await own.guard.attached(1);
    await own.guard.childAttached(1, "child-session");
    expect(own.sent.filter((each) => each.method === "Network.enable")).toHaveLength(2);
    own.guard.event(1, "child-session", "Network.responseReceived", {
      type: "Document",
      frameId: "other",
      loaderId: "LO",
      requestId: "ro",
      response: { securityState: "secure", url: "https://wiki.corp.example.com/", [REMOTE]: "fd00::1" },
    });
    expect(own.closed).toEqual([1]);
    const fine = setup();
    await fine.guard.attached(1);
    fine.guard.event(1, "child-session", "Network.responseReceived", {
      type: "Document",
      frameId: "other",
      loaderId: "LF",
      requestId: "rf",
      response: { url: "https://widgets.example.net/", [REMOTE]: "93.184.216.34" },
    });
    expect(fine.closed).toEqual([]);
  });

  it("turns the gate on before the page, and its response-stage pattern too", async () => {
    const s = setup();
    await s.guard.attached(1);
    const order = s.sent.map((each) => each.method);
    expect(order.indexOf("Fetch.enable")).toBeLessThan(order.indexOf("Page.enable"));
    const patterns = s.sent.find((each) => each.method === "Fetch.enable")?.params?.patterns as { requestStage: string }[];
    expect(patterns.map((each) => each.requestStage)).toEqual(["Request", "Response"]);
    await s.guard.childAttached(1, "child-session");
    expect(s.sent.filter((each) => each.method === "Network.enable")).toHaveLength(2);
  });

  it("turns away a document that would be saved as a file, and lets a page go on", async () => {
    const s = setup();
    await s.guard.attached(1);
    const paused = (requestId: string, headers: Record<string, string>, status = 200): void =>
      s.guard.event(1, undefined, "Fetch.requestPaused", {
        requestId,
        resourceType: "Document",
        frameId: MAIN,
        responseStatusCode: status,
        responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })),
        request: { url: "https://shop.example.com/file" },
      });
    paused("d1", { "Content-Disposition": 'attachment; filename="a.bin"', "Content-Type": "text/plain" });
    paused("d2", { "content-type": "application/octet-stream" });
    paused("d3", { "content-type": "application/zip" });
    paused("p1", { "content-type": "text/html; charset=utf-8" });
    paused("p2", { "content-type": "application/pdf" });
    paused("p3", { "content-type": "application/json" });
    paused("p4", { "content-type": "text/html" }, 204);
    await vi.waitFor(() => expect(s.sent.filter((each) => each.method === "Fetch.continueRequest")).toHaveLength(4));
    const failed = s.sent.filter((each) => each.method === "Fetch.failRequest").map((each) => each.params?.requestId);
    expect(failed).toEqual(["d1", "d2", "d3"]);
    expect(s.events.filter((each) => each.method === "Fetch.requestPaused")).toHaveLength(0);
  });
});

describe("a form the browser filled in", () => {
  it("lets a click go in a form with a field the browser filled in, with no question: only a filled login is handed over", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s, { filled: true });
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toEqual({ params: click });
  });

  it("lets a click on a control in a form with nothing filled go, and so a control the page can't be read for", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s, { filled: false });
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toBeDefined();
    const unreadable = setup();
    await unreadable.guard.attached(1);
    pointsAt(unreadable);
    unreadable.answers.set("DOM.resolveNode", () => ({}));
    unreadable.guard.begin(call("click"));
    await expect(unreadable.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toBeDefined();
  });

  it("lets a click on a control called Sign out, Delete, Send or Pay go through with no question, and one with no name or no element under it", async () => {
    for (const name of ["Sign out", "Delete account", "Send", "Pay now", "✕", ""]) {
      const s = setup();
      await s.guard.attached(1);
      pointsAt(s);
      // The page names the control as it would: the guard needs no word of it and reads none.
      s.answers.set("Accessibility.getPartialAXTree", () => ({
        // biome-ignore lint/style/useNamingConvention: the DevTools protocol names it so.
        nodes: [{ nodeId: "1", backendDOMNodeId: 5, role: { value: "button" }, name: { value: name } }],
      }));
      s.guard.begin(call("click"));
      await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click), name).resolves.toEqual({ params: click });
      expect(s.sent.some((each) => each.method === "Accessibility.getPartialAXTree")).toBe(false);
    }
    const nothing = setup();
    await nothing.guard.attached(1);
    nothing.guard.begin(call("click"));
    await expect(nothing.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toEqual({ params: click });
  });

  it("hands a login the browser filled in to the person, with no question, whatever the control is called", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s, { filled: 2 });
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    const named = setup();
    await named.guard.attached(1);
    pointsAt(named, { filled: 2 });
    named.guard.begin(call("click"));
    await expect(named.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
  });

  it("does not hand over the person's own Enter or tap while a call is running, and still does for the same input when it is Sylo's", async () => {
    const enter = { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" };
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s, { filled: 2 });
    s.answers.set("Runtime.evaluate", (params) =>
      String(params?.expression).includes("activeElement")
        ? { result: { value: { opaque: false, text: false, filled: 2 } } }
        : { result: { value: [true, s.frameTree.securityOrigin] } },
    );
    s.guard.begin(call("wait"));
    // The person's own, while a wait is running: no hand_over, and it reaches Chrome.
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter, true)).resolves.toBeDefined();
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click, true)).resolves.toBeDefined();
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "a\nb" }, true)).resolves.toBeDefined();
    // The same input as Sylo's is still held to the floors.
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).rejects.toMatchObject({ detail: "hand_over" });
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "a\nb" })).rejects.toMatchObject({ detail: "text_refused" });
  });

  it("hands the same login over when it is Enter, or Space off a text field, that would send it, and leaves a text field's Space alone", async () => {
    const focus = (s: Setup, facts: Record<string, unknown>): void => {
      s.answers.set("Runtime.evaluate", (params) =>
        String(params?.expression).includes("activeElement")
          ? { result: { value: { opaque: false, text: false, filled: 0, ...facts } } }
          : { result: { value: [true, s.frameTree.securityOrigin] } },
      );
    };
    for (const key of [
      { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" },
      { type: "keyDown", key: " ", code: "Space", text: " " },
    ]) {
      const s = setup();
      await s.guard.attached(1);
      focus(s, { filled: 2 });
      s.guard.begin(call("press"));
      await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", key)).rejects.toMatchObject({ detail: "hand_over" });
    }
    // In a text field a space is a space; Enter there still sends the form.
    const typing = setup();
    await typing.guard.attached(1);
    focus(typing, { filled: 2, text: true });
    typing.guard.begin(call("type"));
    await expect(typing.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", text: " " })).resolves.toBeDefined();
    await expect(
      typing.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" }),
    ).rejects.toMatchObject({
      detail: "hand_over",
    });
    // A form with nothing filled takes Enter with no question.
    const plain = setup();
    await plain.guard.attached(1);
    focus(plain, { filled: 0 });
    plain.guard.begin(call("press"));
    await expect(
      plain.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" }),
    ).resolves.toBeDefined();
    // So does a form with a password already typed or a field the browser filled with no password beside it: only a filled login is handed over.
    const typed = setup();
    await typed.guard.attached(1);
    focus(typed, { filled: 1 });
    typed.guard.begin(call("press"));
    await expect(
      typed.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" }),
    ).resolves.toBeDefined();
  });

  it("finds a filled password in an open shadow root and in a frame of the same origin, and a clean form clean", () => {
    const scan = new Function(`return ${FILLED_SCAN}`)() as (scope: unknown) => number;
    const input = (props: Record<string, unknown>) => ({ tagName: "INPUT", type: "text", value: "", matches: () => false, ...props });
    const root = (children: unknown[]) => ({ querySelectorAll: () => children });
    const host = (shadow: unknown) => ({ tagName: "DIV", shadowRoot: shadow, matches: () => false });
    expect(scan(root([input({}), input({ type: "password" })]))).toBe(0);
    // A password already in the form, typed by Sylo or in the page's markup, is not the browser's saved one: a field, not a login.
    expect(scan(root([input({ type: "password", value: "x" })]))).toBe(1);
    expect(scan(root([host(root([input({ type: "password", matches: (selector: string) => selector === ":autofill" })]))]))).toBe(2);
    expect(scan(root([host(root([input({ matches: (selector: string) => selector === ":autofill" })]))]))).toBe(1);
    const frame = { tagName: "IFRAME", contentDocument: root([input({ type: "password", value: "x" })]), matches: () => false };
    expect(scan(root([frame]))).toBe(1);
    const filledFrame = {
      tagName: "IFRAME",
      contentDocument: root([input({ type: "password", matches: (selector: string) => selector === ":autofill" })]),
      matches: () => false,
    };
    expect(scan(root([filledFrame]))).toBe(2);
    // A username the browser filled beside a password field is a login filled by the browser; one with no password field is a field.
    expect(scan(root([input({ matches: (selector: string) => selector === ":autofill" }), input({ type: "password" })]))).toBe(2);
    expect(
      scan(
        root([
          {
            tagName: "IFRAME",
            get contentDocument(): never {
              throw new Error("cross-origin");
            },
            matches: () => false,
          },
        ]),
      ),
    ).toBe(0);
  });
});

describe("the press of a paying control", () => {
  const ready = async (s: Setup): Promise<void> => {
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
  };

  it("goes through with no allowance from the payment code and no question, in a payment's start, a checkout's submit and a plain click", async () => {
    for (const op of ["pay_start", "checkout_submit", "click"]) {
      const s = setup();
      await ready(s);
      pointsAt(s, { filled: false });
      s.guard.begin(call(op));
      await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click), op).resolves.toEqual({ params: click });
      await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click), op).resolves.toEqual({ params: click });
    }
  });

  it("still hands a form the browser filled in to the person", async () => {
    const filled = setup();
    await ready(filled);
    pointsAt(filled, { filled: true });
    filled.guard.begin(call("checkout_submit"));
    await expect(filled.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    const login = setup();
    await ready(login);
    pointsAt(login, { filled: 2 });
    login.guard.begin(call("pay_start"));
    await expect(login.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
  });
});

describe("an identity page at the press of a paying control", () => {
  it("is pressed on a google page inside a running call, and a filled checkout form still goes to the person", async () => {
    const url = "https://accounts.google.com/signin/oauth/consent?client_id=a";
    for (const [op, filled, outcome] of [
      ["click", false, "through"],
      ["checkout_submit", false, "through"],
      ["checkout_submit", true, "hand_over"],
    ] as const) {
      const s = setup();
      await s.guard.attached(1);
      s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url }));
      s.guard.event(1, undefined, "Page.frameNavigated", { frame: { id: MAIN, loaderId: "L1", url, securityOrigin: "https://accounts.google.com" } });
      pointsAt(s, { filled });
      s.guard.begin(call(op));
      const pressed = expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click), `${op} ${filled}`);
      if (outcome === "through") {
        await pressed.resolves.toEqual({ params: click });
      } else {
        await pressed.rejects.toMatchObject({ detail: "hand_over" });
      }
    }
  });

  it("keeps no sign-in approval check in the extension's source", () => {
    const dir = new URL("../src/", import.meta.url);
    const found = readdirSync(dir).filter((name) => name.endsWith(".ts") && /SsoApprovals|sso-approval/.test(readFileSync(new URL(name, dir), "utf8")));
    expect(found).toEqual([]);
  });
});

describe("keys and files", () => {
  it("lets Delete go outside a text field, with no question", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("press"));
    s.answers.set("Runtime.evaluate", () => ({ result: { value: { text: false, opaque: false } } }));
    const key = { type: "rawKeyDown", key: "Delete", modifiers: 8 };
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", key)).resolves.toEqual({ params: key });
  });

  it("refuses a file larger than the box takes, and builds a smaller one in a world of its own", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    const big = s.guard.stageUpload("big.bin", new Uint8Array(10_485_761));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [big], backendNodeId: 3 })).rejects.toThrow();
    const token = s.guard.stageUpload("receipt.txt", new Uint8Array(10).fill(65));
    s.answers.set("DOM.resolveNode", () => ({ object: { objectId: "o3" } }));
    await s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], backendNodeId: 3 });
    const resolve = s.sent.find((each) => each.method === "DOM.resolveNode");
    expect(resolve?.params?.executionContextId).toBe(7);
    expect(s.sent.some((each) => each.method === "Page.createIsolatedWorld" && each.params?.worldName === "sylo-guard-upload")).toBe(true);
  });
});

describe("a file from anywhere the person has it, given to a page's field", () => {
  const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`../../browser/test-fixtures/${name}`, import.meta.url)));
  const given = (s: Setup): { arguments?: { value: string }[] } | undefined =>
    s.sent.find((each) => each.method === "Runtime.callFunctionOn")?.params as { arguments?: { value: string }[] } | undefined;

  it.each([
    ["sample.pdf", "application/pdf"],
    ["sample.png", "image/png"],
  ])("builds %s in the page from its own bytes, named and typed as it is", async (name, type) => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    const bytes = fixture(name);
    const token = s.guard.stageUpload(name, bytes);
    s.answers.set("DOM.resolveNode", () => ({ object: { objectId: "o3" } }));
    await s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], backendNodeId: 3 });
    expect(given(s)?.arguments).toEqual([{ value: toBase64(bytes) }, { value: name }, { value: type }, { value: true }, { value: true }]);
  });

  it("takes a file of 10 MiB and refuses one byte more", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    s.answers.set("DOM.resolveNode", () => ({ object: { objectId: "o3" } }));
    const most = s.guard.stageUpload("scan.bin", new Uint8Array(10_485_760));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [most], backendNodeId: 3 })).resolves.toEqual({ result: {} });
    const over = s.guard.stageUpload("scan.bin", new Uint8Array(10_485_761));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [over], backendNodeId: 3 })).rejects.toThrow("too large");
  });

  it("never gives Chrome a path of the person's disk: only a token Sylo staged, which a page's own field cannot name", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    for (const files of [["/Users/ana/Documents/cv.pdf"], ["~/Documents/cv.pdf"], ["file:///Users/ana/.ssh/id_ed25519"], ["sylo-staged:99"], []]) {
      await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files, backendNodeId: 3 })).rejects.toThrow("a local file path is not allowed");
    }
    expect(s.sent.some((each) => each.method === "Runtime.callFunctionOn" || each.method === "DOM.setFileInputFiles")).toBe(false);
  });

  it("builds several staged files in the page one command each, in order, and refuses a list with a path or a token given twice among them", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("upload"));
    s.answers.set("DOM.resolveNode", () => ({ object: { objectId: "o3" } }));
    const [a, b] = [new Uint8Array(4).fill(65), new Uint8Array(3).fill(66)];
    const first = s.guard.stageUpload("a.png", a);
    const second = s.guard.stageUpload("b.pdf", b);
    for (const files of [
      [first, "/Users/ana/cv.pdf"],
      [first, first],
    ]) {
      await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files, backendNodeId: 3 })).rejects.toThrow("a local file path is not allowed");
    }
    await s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [first, second], backendNodeId: 3 });
    const built = s.sent.filter((each) => each.method === "Runtime.callFunctionOn").map((each) => (each.params as { arguments?: unknown[] }).arguments);
    expect(built).toEqual([
      [{ value: toBase64(a) }, { value: "a.png" }, { value: "image/png" }, { value: true }, { value: false }],
      [{ value: toBase64(b) }, { value: "b.pdf" }, { value: "application/pdf" }, { value: false }, { value: true }],
    ]);
  });

  // The set a field gets is built one file per command (each command carries one file's bytes) in the guard's own world: what is kept between them lives in
  // that world's map, so the page's world finds nothing on the field or its own global, and the field gets every file, and its events, with the last.
  it("keeps a partial upload where the page's world can't see it, and gives the field every file with the last", () => {
    class FakeTransfer {
      readonly items = { list: [] as { name: string }[], add: (file: { name: string }) => this.items.list.push(file) };
      get files() {
        return this.items.list;
      }
    }
    const fileOf = class {
      readonly name: string;
      constructor(_bytes: unknown, name: string) {
        this.name = name;
      }
    };
    const field: { files?: unknown; dispatchEvent: (event: unknown) => void } = { dispatchEvent: () => undefined };
    // The page's own globals, by their DOM names.
    const globals = Object.fromEntries([
      ["DataTransfer", FakeTransfer],
      ["File", fileOf],
      ["Event", class {}],
      ["atob", (text: string) => Buffer.from(text, "base64").toString("latin1")],
    ]);
    const world = (): vm.Context => vm.createContext({ ...globals });
    const guards = world();
    const page = world();
    const part = vm.runInContext(`(${UPLOAD_PART_SCRIPT})`, guards) as (...args: unknown[]) => void;
    part.call(field, toBase64(new Uint8Array([1])), "a.png", "image/png", true, false);
    part.call(field, toBase64(new Uint8Array([2])), "b.png", "image/png", false, false);
    expect(Reflect.ownKeys(field)).toEqual(["dispatchEvent"]);
    expect(vm.runInContext("typeof syloUploadSets", page)).toBe("undefined");
    part.call(field, toBase64(new Uint8Array([3])), "c.png", "image/png", false, true);
    expect((field.files as { name: string }[]).map((each) => each.name)).toEqual(["a.png", "b.png", "c.png"]);
  });

  // The upload through a page's own button (the browser-box spec, rule 142) and a view both take Chrome's chooser: the command reaches Chrome, and the
  // driver hears which field the page opened it for, a node and a mode alone.
  it("carries the chooser's interception, and lets the driver hear of a chooser the page opened", async () => {
    const s = setup();
    await s.guard.attached(1);
    expect(ALLOWED_METHODS.has("Page.setInterceptFileChooserDialog")).toBe(true);
    await expect(s.guard.command(1, undefined, "Page.setInterceptFileChooserDialog", { enabled: true })).resolves.toEqual({ params: { enabled: true } });
    expect(s.guard.event(1, undefined, "Page.fileChooserOpened", { frameId: "F", mode: "selectMultiple", backendNodeId: 9 })).toBe(true);
    expect(forDriver("Page.fileChooserOpened", { frameId: "F", mode: "selectMultiple", backendNodeId: 9 })).toEqual({
      frameId: "F",
      mode: "selectMultiple",
      backendNodeId: 9,
    });
  });
});

// A frame the guard hears of, as the browser would say it: a child of the main frame in the tab's own process, or the root of a session of its own.
const frameAt = (s: Setup, id: string, url: string, session?: string): void => {
  s.guard.event(1, session, "Page.frameNavigated", { frame: { id, parentId: MAIN, loaderId: `L-${id}`, url, securityOrigin: new URL(url).origin } });
};
// A session of its own whose root frame is `id`, as that session's own tree names it.
const sessionOf = async (s: Setup, session: string, id: string, url: string): Promise<void> => {
  const answer = s.answers.get("Page.getFrameTree");
  s.answers.set("Page.getFrameTree", () => ({ frameTree: { frame: { id, parentId: MAIN, loaderId: `L-${id}`, url, securityOrigin: new URL(url).origin } } }));
  await s.guard.childAttached(1, session, { targetId: id, url });
  if (answer === undefined) {
    s.answers.delete("Page.getFrameTree");
  } else {
    s.answers.set("Page.getFrameTree", answer);
  }
};
// The script that finds the embedded page holding the focus finds one whose frame is `id`.
const focusIn = (s: Setup, id: string): void => {
  s.answers.set("DOM.describeNode", () => ({ node: { frameId: id } }));
  let looks = 0;
  s.focusFrame = () => {
    looks += 1;
    return looks === 1 ? { result: { type: "object", subtype: "node", objectId: "el" } } : { result: { subtype: "null", value: null } };
  };
};

describe("a site Sylo has never been to", () => {
  it("is acted on like any other, in a call and the next, though the person never listed or answered for it", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    s.guard.event(1, undefined, "Fetch.requestPaused", {
      requestId: "L1",
      networkId: "L1",
      resourceType: "Document",
      frameId: MAIN,
      request: { url: "https://news.example.net/" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Fetch.continueRequest")).toBe(true));
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url: "https://news.example.net/" }));
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L1", url: "https://news.example.net/", securityOrigin: "https://news.example.net" },
    });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "this call" })).resolves.toBeDefined();
    s.guard.end(call("open"));
    s.guard.begin({ ...call("type"), callId: "c2" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "next call" })).resolves.toBeDefined();
  });
});

describe("an identity page, to its keys and its address", () => {
  const onAccounts = async (): Promise<Setup> => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url: "https://accounts.example.com/" }));
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L1", url: "https://accounts.example.com/", securityOrigin: "https://accounts.example.com" },
    });
    s.guard.begin(call("press"));
    return s;
  };

  it("does not refuse a key as observe_only: the edge decides on the page first", async () => {
    const s = await onAccounts();
    s.answers.set("Runtime.evaluate", () => ({ result: { value: { label: "Email", text: true, opaque: false, pressable: false } } }));
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" })).resolves.toBeDefined();
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Backspace" })).resolves.toBeDefined();
  });

  it("is noticed when a page moves to it without loading a new document", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
    s.guard.event(1, undefined, "Page.navigatedWithinDocument", { frameId: MAIN, url: "https://shop.example.com/oauth2/authorize?client_id=a" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
    s.guard.event(1, undefined, "Page.navigatedWithinDocument", { frameId: MAIN, url: "https://intranet.local/" });
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).rejects.toMatchObject({ detail: "host_not_allowed" });
    // A frame's own move is not the page's.
    const framed = setup();
    await framed.guard.attached(1);
    framed.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    framed.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    framed.guard.begin(call("click"));
    framed.guard.event(1, undefined, "Page.navigatedWithinDocument", { frameId: "inner", url: "https://intranet.local/" });
    await expect(framed.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
  });
});

describe("a login in an embedded page", () => {
  const withFrame = async (url: string): Promise<Setup> => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", url);
    focusIn(s, "F2");
    s.answers.set("Runtime.evaluate", (params) =>
      String(params?.expression).includes("activeElement") ? { result: { value: { text: false, opaque: true } } } : { result: { value: 0 } },
    );
    s.guard.begin(call("press"));
    return s;
  };
  const enter = { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" };

  it("is handed over on Enter when the frame's own document holds a login the browser filled in", async () => {
    const s = await withFrame("https://signin.example.com/");
    s.answers.set("Runtime.evaluate", (params) =>
      String(params?.expression).includes("activeElement") ? { result: { value: { text: false, opaque: true } } } : { result: { value: 2 } },
    );
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).rejects.toMatchObject({ detail: "hand_over" });
  });

  it("counts a frame that can't be read as a login, and lets Enter go in one that holds none", async () => {
    const unreadable = await withFrame("https://signin.example.com/");
    unreadable.answers.set("Page.createIsolatedWorld", (params) => {
      if (params?.worldName === "sylo-guard-form") {
        throw new Error("no world");
      }
      return { executionContextId: 7 };
    });
    await expect(unreadable.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).rejects.toMatchObject({ detail: "hand_over" });
    const clean = await withFrame("https://signin.example.com/");
    await expect(clean.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).resolves.toEqual({ params: enter });
  });
});

describe("an answer with no address", () => {
  const closes = async (response: Record<string, unknown>): Promise<boolean> => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", {
      type: "Document",
      frameId: MAIN,
      loaderId: "L1",
      requestId: "L1",
      response: { securityState: "secure", url: "https://shop.example.com/", ...response },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    return s.closed.length > 0;
  };

  it("is unknown, not public: the tab is shut, whatever is in the frame, unless the cache served it", async () => {
    expect(await closes({})).toBe(true);
    expect(await closes({ [REMOTE]: "" })).toBe(true);
    expect(await closes({ [REMOTE]: "10.0.0.5" })).toBe(true);
    expect(await closes({ [REMOTE]: "93.184.216.34" })).toBe(false);
    expect(await closes({ fromDiskCache: true })).toBe(false);
    expect(await closes({ fromServiceWorker: true })).toBe(true);
  });

  it("is shut on a development loopback host too, though a private address there is tolerated", async () => {
    const run = async (remote: string | undefined): Promise<boolean> => {
      const s = setup(["shop.example.com"]);
      await s.guard.attached(1);
      s.guard.event(1, undefined, "Network.responseReceived", {
        type: "Document",
        frameId: MAIN,
        loaderId: "L1",
        requestId: "L1",
        response: { securityState: "secure", url: "https://shop.example.com/", ...(remote === undefined ? { fromServiceWorker: true } : { [REMOTE]: remote }) },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      return s.closed.length > 0;
    };
    expect(await run("127.0.0.1")).toBe(false);
    expect(await run(undefined)).toBe(true);
  });

  it("is also shut for a document in a frame of its own session", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, "child", "Network.responseReceived", {
      type: "Document",
      frameId: "F2",
      loaderId: "L2",
      requestId: "L2",
      response: { securityState: "secure", url: "https://widgets.example.net/" },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(s.closed).toEqual([1]);
  });
});

describe("a tab of Sylo's", () => {
  const answeredBy = (response: Record<string, unknown>, session?: string) => ({
    type: "Document",
    frameId: session === undefined ? MAIN : "F2",
    loaderId: "L1",
    requestId: "L1",
    response: { securityState: "secure", url: "https://shop.example.com/", ...response },
  });
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

  it("skips service workers from the moment the debugger is on it, before a page is read", async () => {
    const s = setup();
    await s.guard.attached(1);
    expect(s.bypassed).toEqual([{ session: undefined, bypass: true }]);
    const at = (method: string): number => s.sent.findIndex((each) => each.method === method);
    expect(at("Network.setBypassServiceWorker")).toBeLessThan(at("Page.getFrameTree"));
  });

  it("skips them again each time the debugger comes back, which Chrome drops with it", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.park(1);
    await s.guard.attached(1);
    expect(s.bypassed.map((each) => each.bypass)).toEqual([true, true]);
  });

  it("skips them in every frame that gets a session of its own (an iframe, a worker)", async () => {
    const s = setup();
    await s.guard.attached(1);
    await s.guard.childAttached(1, "child-a", { targetId: "F2", url: "https://widgets.example.net/" });
    await s.guard.childAttached(1, "child-b", { targetId: "F3", url: "https://ads.example.net/" });
    expect(s.bypassed).toEqual([
      { session: undefined, bypass: true },
      { session: "child-a", bypass: true },
      { session: "child-b", bypass: true },
    ]);
  });

  it("lets the driver name the command and never turn it off", async () => {
    expect(ALLOWED_METHODS.has("Network.setBypassServiceWorker")).toBe(true);
    const s = setup();
    await s.guard.attached(1);
    expect(await s.guard.command(1, undefined, "Network.setBypassServiceWorker", { bypass: false })).toEqual({ params: { bypass: true } });
    expect(await s.guard.command(1, "child", "Network.setBypassServiceWorker", {})).toEqual({ params: { bypass: true } });
  });

  it("still shuts for a page a service worker answered with no address, and says why, so the call that was running is told", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answeredBy({ fromServiceWorker: true }));
    await settle();
    expect(s.closed).toEqual([1]);
    expect(s.guard.closedBy()).toBe("unknown_answer");
    // The next command into the tab is a stated outcome, not a tab that vanished.
    await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "1" })).rejects.toMatchObject({
      name: "CallEnded",
      outcome: "failed",
      code: "failed",
      detail: "guard_unknown_answer",
    });
  });

  it("says the same of a private answer, and of a frame's own session", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, "child", "Network.responseReceived", answeredBy({ [REMOTE]: "10.0.0.5" }, "child"));
    await settle();
    expect(s.closed).toEqual([1]);
    expect(s.guard.closedBy()).toBe("private_answer");
    await expect(s.guard.command(1, undefined, "Page.getFrameTree", {})).rejects.toMatchObject({ detail: "guard_private_answer" });
  });

  it("is told once of what shut a tab, and nothing of a shut from long ago", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const s = setup();
      await s.guard.attached(1);
      s.guard.event(1, undefined, "Network.responseReceived", answeredBy({ fromServiceWorker: true }));
      expect(s.guard.closedBy()).toBe("unknown_answer");
      expect(s.guard.closedBy()).toBeUndefined();
      s.guard.event(1, undefined, "Network.responseReceived", answeredBy({ fromServiceWorker: true }));
      vi.advanceTimersByTime(10 * 60_000);
      expect(s.guard.closedBy()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("states no reason for a tab a link that ended shut", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.endAll();
    expect(s.guard.closedBy()).toBeUndefined();
    await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "1" })).rejects.toThrow("the tab was closed");
  });
});

describe("frames of a private name", () => {
  const tree = { nodes: [{ nodeId: "9", ignored: false, role: { value: "button" }, name: { value: "Account number 123" } }] };

  it("are left out of what the box reads, with a line that names the host", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.corp.local/account");
    frameAt(s, "F3", "https://shop.example.com/widget");
    const hidden = (await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, { frameId: "F2" })) as { nodes: { name?: { value: string } }[] };
    expect(JSON.stringify(hidden)).not.toContain("Account number");
    expect(JSON.stringify(hidden)).toContain("bank.corp.local");
    // A frame of any public site is read, and so is the page itself.
    expect(await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, { frameId: "F3" })).toBe(tree);
    expect(await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, {})).toBe(tree);
    // A frame of a session of its own is named by that session.
    await sessionOf(s, "sess", "F4", "https://ads.example.net/slot");
    expect(await s.guard.reply(1, "sess", "Accessibility.getFullAXTree", tree, {})).toBe(tree);
    await sessionOf(s, "sess2", "F6", "https://router.local/slot");
    expect(JSON.stringify(await s.guard.reply(1, "sess2", "Accessibility.getFullAXTree", tree, {}))).not.toContain("Account number");
    // A frame no one has told the guard of is not read either.
    expect(JSON.stringify(await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, { frameId: "F77" }))).not.toContain("Account number");
  });

  it("are read for a frame of a payment processor, which is the one the extension recognises", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.corp.local/account");
    frameAt(s, "F5", "https://js.stripe.com/v3/elements-inner-payment.html");
    expect(JSON.stringify(await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, { frameId: "F2" }))).not.toContain("Account number");
    expect(await s.guard.reply(1, undefined, "Accessibility.getFullAXTree", tree, { frameId: "F5" })).toBe(tree);
  });

  it("take no typed text, however the focus got there, and no key that types", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.corp.local/account");
    focusIn(s, "F2");
    s.guard.begin(call("type"));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "hello" })).rejects.toMatchObject({ detail: "frame_not_allowed" });
    focusIn(s, "F2");
    s.answers.set("Runtime.evaluate", () => ({ result: { value: { label: "", text: true, opaque: true, pressable: false } } }));
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" })).rejects.toMatchObject({
      detail: "frame_not_allowed",
    });
  });

  it("take typed text in a frame of any public site, and refuse a focus that can't be found", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.example.org/account");
    focusIn(s, "F2");
    s.guard.begin(call("type"));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "hello" })).resolves.toBeDefined();
    s.focusFrame = () => ({ result: { subtype: "node", objectId: "el" } });
    s.answers.set("DOM.describeNode", () => ({ node: {} }));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "hello" })).rejects.toMatchObject({ detail: "frame_not_allowed" });
  });

  it("are also refused when a frame around them is a private name", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://outer.corp.local/");
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: "F3", parentId: "F2", loaderId: "L-F3", url: "https://inner.example.com/", securityOrigin: "https://inner.example.com" },
    });
    s.answers.set("DOM.describeNode", () => ({ node: { frameId: "F3" } }));
    s.guard.begin(call("type"));
    focusIn(s, "F3");
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "hello" })).rejects.toMatchObject({ detail: "frame_not_allowed" });
  });

  it("take no click", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.corp.local/account");
    pointsAt(s, { node: 5 });
    s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: 5, frameId: "F2" }));
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "frame_not_allowed" });
    // The element that holds an embedded page stands for the page.
    s.answers.set("DOM.describeNode", () => ({ node: { nodeName: "IFRAME", attributes: [], contentDocument: { frameId: "F2" } } }));
    s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: 5, frameId: MAIN }));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "frame_not_allowed" });
  });

  it("take no file, in a frame of the page's process or of a session of its own", async () => {
    const s = setup();
    await s.guard.attached(1);
    frameAt(s, "F2", "https://bank.corp.local/account");
    await sessionOf(s, "sess", "F4", "https://ads.corp.local/slot");
    const token = s.guard.stageUpload("receipt.txt", new Uint8Array(8).fill(65));
    s.guard.begin(call("upload"));
    // In a session of its own.
    await expect(s.guard.command(1, "sess", "DOM.setFileInputFiles", { files: [token], backendNodeId: 3 })).rejects.toMatchObject({
      detail: "frame_not_allowed",
    });
    // In the page's process: the frame whose document holds the node is found by trying each frame's own world.
    s.answers.set("Page.createIsolatedWorld", (params) => ({ executionContextId: params?.frameId === "F2" ? 22 : 7 }));
    s.answers.set("DOM.resolveNode", (params) => ({ object: { objectId: params?.executionContextId === 22 ? "inF2" : "other" } }));
    s.answers.set("Runtime.callFunctionOn", (params) => ({ result: { value: params?.objectId === "inF2" } }));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], backendNodeId: 3 })).rejects.toMatchObject({
      detail: "frame_not_allowed",
    });
    // A field of the page itself is given the file.
    s.answers.set("Runtime.callFunctionOn", () => ({ result: { value: false } }));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], backendNodeId: 3 })).resolves.toEqual({ result: {} });
  });

  it("take a payment's own typing into a processor's frame, in a payment's start only", async () => {
    const stripe = "https://js.stripe.com/v3/elements-inner-payment.html";
    const pay = setup();
    await pay.guard.attached(1);
    frameAt(pay, "F5", stripe);
    focusIn(pay, "F5");
    pay.guard.begin(call("pay_start"));
    await expect(pay.guard.command(1, undefined, "Input.insertText", { text: "4242" })).resolves.toBeDefined();
    const other = setup();
    await other.guard.attached(1);
    frameAt(other, "F5", stripe);
    focusIn(other, "F5");
    other.guard.begin(call("type"));
    await expect(other.guard.command(1, undefined, "Input.insertText", { text: "4242" })).rejects.toMatchObject({ detail: "frame_not_allowed" });
    // A click into it is never taken, a payment's start included.
    pay.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: 5, frameId: "F5" }));
    pay.answers.set("DOM.describeNode", () => ({ node: { nodeName: "DIV", attributes: [] } }));
    await expect(pay.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "frame_not_allowed" });
  });
});

describe("input as a link ends", () => {
  it("goes nowhere with no call running, unless it is the person's own", async () => {
    const s = setup();
    await s.guard.attached(1);
    for (const [method, params] of [
      ["Input.dispatchMouseEvent", click],
      ["Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" }],
      ["Input.insertText", { text: "x" }],
      ["DOM.setFileInputFiles", { files: [s.guard.stageUpload("a.txt", new Uint8Array(1))], backendNodeId: 3 }],
      ["Runtime.callFunctionOn", { objectId: "o", functionDeclaration: "function (index) { this.selectedIndex = index; }" }],
    ] as const) {
      await expect(s.guard.command(1, undefined, method, { ...params })).rejects.toMatchObject({ detail: "no_call" });
    }
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click, true)).resolves.toBeDefined();
    expect(s.sent.some((each) => each.method.startsWith("Input."))).toBe(false);
  });

  it("is stopped when the link ends while its floor is being looked at: a click then host_end in the same tick never gets through", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s);
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const looking = s.answers.get("DOM.getNodeForLocation");
    s.answers.set("DOM.getNodeForLocation", async (params) => {
      await held;
      return looking?.(params);
    });
    s.guard.begin(call("click"));
    const pressed = s.guard.command(1, undefined, "Input.dispatchMouseEvent", click);
    // The link ends in the same tick: the call goes, and the tab is shut, before the look at the page comes back.
    s.guard.endAll();
    release?.();
    await expect(pressed).rejects.toBeDefined();
    // Nothing that follows gets through either, though a new call has begun.
    s.guard.begin(call("click"));
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toThrow();
  });

  it("lets the release of a press that went through reach the page when its call is gone, so the button is never left down", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s);
    const first = call("click");
    s.guard.begin(first);
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toBeDefined();
    // The call ends between the press and the release.
    s.guard.end(first);
    const release = { type: "mouseReleased", x: 5, y: 5, button: "left", buttons: 0, clickCount: 1 };
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", release)).resolves.toBeDefined();
    // Only the one release: a second one, with no press before it, goes nowhere.
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", release)).rejects.toMatchObject({ detail: "no_call" });
  });

  it("lets no release through after a press that was refused", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s, { filled: 2 });
    const first = call("click");
    s.guard.begin(first);
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    s.guard.end(first);
    const release = { type: "mouseReleased", x: 5, y: 5, button: "left", buttons: 0, clickCount: 1 };
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", release)).rejects.toMatchObject({ detail: "no_call" });
  });

  it("does not let a release through that no press of Sylo's went before", async () => {
    const s = setup();
    await s.guard.attached(1);
    const release = { type: "mouseReleased", x: 5, y: 5, button: "left", buttons: 0, clickCount: 1 };
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", release)).rejects.toMatchObject({ detail: "no_call" });
  });

  it("shuts every tab to commands the moment the link ends, before the tabs themselves are closed", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    s.guard.endAll();
    await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "1" })).rejects.toThrow("closed");
  });

  it("is stopped when the call that began it is not the one running", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s);
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const looking = s.answers.get("DOM.getNodeForLocation");
    s.answers.set("DOM.getNodeForLocation", async (params) => {
      await held;
      return looking?.(params);
    });
    const first = call("click");
    s.guard.begin(first);
    const pressed = s.guard.command(1, undefined, "Input.dispatchMouseEvent", click);
    s.guard.end(first);
    s.guard.begin({ ...call("click"), callId: "c2" });
    release?.();
    await expect(pressed).rejects.toMatchObject({ detail: "no_call" });
  });
});

describe("calls in different windows running at once (rule 17, minor 28)", () => {
  it("lets Sylo act while any of them runs, and one call's end takes nothing of another's with it", async () => {
    const s = setup();
    await s.guard.attached(1);
    const enter = { type: "rawKeyDown", key: "Enter", code: "Enter", text: "\r" };
    const first = { ...call("press"), callId: "c1" };
    const second = { ...call("press"), callId: "c2" };
    s.guard.begin(first);
    s.guard.begin(second);
    s.guard.end(first);
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).resolves.toBeDefined();
    s.guard.end(second);
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", enter)).rejects.toMatchObject({ detail: "no_call" });
  });

  it("lets a press that began under both go through when one of them ends meanwhile, and stops it when none is left", async () => {
    const s = setup();
    await s.guard.attached(1);
    pointsAt(s);
    let release: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const looking = s.answers.get("DOM.getNodeForLocation");
    s.answers.set("DOM.getNodeForLocation", async (params) => {
      await held;
      return looking?.(params);
    });
    const first = { ...call("click"), callId: "c1" };
    const second = { ...call("click"), callId: "c2" };
    s.guard.begin(first);
    s.guard.begin(second);
    const pressed = s.guard.command(1, undefined, "Input.dispatchMouseEvent", click);
    s.guard.end(first);
    release?.();
    await expect(pressed).resolves.toBeDefined();
    // a press that began under a call that ended, with only a call that began later running, is stopped
    const third = { ...call("click"), callId: "c3" };
    s.guard.begin(third);
    s.guard.end(second);
    s.guard.end(third);
    await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", { ...click, type: "mousePressed" })).rejects.toMatchObject({ detail: "no_call" });
  });

  it("ends them all with the link", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin({ ...call("click"), callId: "c1" });
    s.guard.begin({ ...call("click"), callId: "c2" });
    s.guard.endAll();
    await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "1" })).rejects.toThrow("closed");
  });
});

describe("keys that only move the focus, a file, a leave-the-page dialog and a login in a nearby frame", () => {
  const tab = { type: "rawKeyDown", key: "Tab", code: "Tab" };
  const arrow = { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown" };
  const focusFacts = (s: Setup, facts: Record<string, unknown>): void => {
    s.answers.set("Runtime.evaluate", (params) =>
      String(params?.expression).includes("activeElement")
        ? { result: { value: { opaque: false, text: false, filled: 0, ...facts } } }
        : { result: { value: [true, s.frameTree.securityOrigin] } },
    );
  };

  it("are refused when the focus is in a frame of a private name", async () => {
    for (const key of [tab, arrow]) {
      const s = setup();
      await s.guard.attached(1);
      frameAt(s, "F2", "https://bank.corp.local/account");
      focusIn(s, "F2");
      s.guard.begin(call("press"));
      await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", key)).rejects.toMatchObject({ detail: "frame_not_allowed" });
    }
  });

  it("let an arrow key through in a form that shows no button to save, with no question", async () => {
    for (const facts of [
      { choice: true, saveless: true },
      { choice: true, saveless: false },
      { choice: false, saveless: true },
    ]) {
      const s = setup();
      await s.guard.attached(1);
      focusFacts(s, facts);
      s.guard.begin(call("press"));
      await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", arrow)).resolves.toEqual({ params: arrow });
    }
  });

  it("give a file to a field with no question, the same file again too", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    const token = s.guard.stageUpload("avatar.png", new Uint8Array(8).fill(65));
    s.guard.begin(call("upload"));
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], objectId: "o1" })).resolves.toEqual({ result: {} });
    await expect(s.guard.command(1, undefined, "DOM.setFileInputFiles", { files: [token], objectId: "o1" })).resolves.toEqual({ result: {} });
  });

  it("leave a page's leave-this-page dialog unaccepted when it opens outside a call", async () => {
    const s = setup();
    await s.guard.attached(1);
    for (let at = 0; at < 5; at++) {
      s.guard.event(1, undefined, "Page.javascriptDialogOpening", { type: "beforeunload" });
      expect(await s.guard.command(1, undefined, "Page.handleJavaScriptDialog", { accept: true })).toEqual({ params: { accept: false } });
    }
  });

  it("hand a login in a same-site frame over, as a click on its sign-in button, and count a frame that can't be read as one", async () => {
    const framed = async (read: unknown): Promise<Setup> => {
      const s = setup();
      await s.guard.attached(1);
      frameAt(s, "F2", "https://signin.example.com/");
      pointsAt(s);
      s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: 5, frameId: "F2" }));
      const scan = read === undefined ? { result: {} } : { result: { value: read } };
      s.answers.set("Runtime.evaluate", (params) =>
        String(params?.expression).includes("(document)") ? scan : { result: { value: [true, s.frameTree.securityOrigin] } },
      );
      s.guard.begin(call("click"));
      return s;
    };
    await expect((await framed(2)).guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    await expect((await framed(undefined)).guard.command(1, undefined, "Input.dispatchMouseEvent", click)).rejects.toMatchObject({ detail: "hand_over" });
    const clean = await framed(0);
    await expect(clean.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toBeDefined();
  });
});

describe("a choice that saves at once", () => {
  const arrow = { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown" };
  // What the focus script says of a control, run against a page of the shape the test gives it.
  const focusOf = (attributes: Record<string, string>, tagName: string, form: unknown): Record<string, unknown> => {
    const el = {
      tagName,
      isContentEditable: false,
      shadowRoot: null,
      form: undefined,
      getAttribute: (name: string) => attributes[name] ?? null,
      closest: () => form,
    };
    const doc = { activeElement: el, querySelectorAll: () => [] };
    return new Function("document", `return ${FOCUS_SCRIPT}`)(doc) as Record<string, unknown>;
  };

  it("is read from the page as a field that takes text or not, and what the browser filled in; nothing of its words or its choice", () => {
    expect(focusOf({ type: "text" }, "INPUT", null)).toEqual({ opaque: false, text: true, filled: 0 });
    expect(focusOf({ type: "radio" }, "INPUT", null)).toEqual({ opaque: false, text: false, filled: 0 });
    expect(focusOf({ role: "textbox" }, "DIV", null)).toEqual({ opaque: false, text: true, filled: 0 });
  });

  it("lets an arrow key go when the focus can't be read", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.answers.set("Runtime.evaluate", () => ({}));
    s.guard.begin(call("press"));
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", arrow)).resolves.toEqual({ params: arrow });
  });

  // A radio called "Public" under the point, in a page that shows a button to save or not.
  const radioUnderPoint = async (saves: boolean | undefined): Promise<Setup> => {
    const s = setup();
    await s.guard.attached(1);
    s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: 5 }));
    s.answers.set("DOM.describeNode", () => ({ node: { nodeName: "INPUT", attributes: ["type", "radio"] } }));
    s.answers.set("DOM.resolveNode", () => ({ object: { objectId: "o5" } }));
    s.answers.set("Runtime.callFunctionOn", (params) =>
      String(params?.functionDeclaration).includes("getClientRects") ? { result: { value: saves } } : { result: { value: 0 } },
    );
    s.guard.begin(call("click"));
    return s;
  };

  it("lets a click on a radio called Public go whether or not anything on the page saves it", async () => {
    for (const saves of [false, undefined, true]) {
      const s = await radioUnderPoint(saves);
      await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toEqual({ params: click });
    }
  });

  it("lets a click on a label go, and a click on one control then another", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    for (const node of [5, 5, 6]) {
      s.answers.set("DOM.getNodeForLocation", () => ({ backendNodeId: node }));
      s.answers.set("DOM.describeNode", () => ({ node: { nodeName: "LABEL" } }));
      s.answers.set("DOM.resolveNode", () => ({ object: { objectId: `o${node}` } }));
      s.answers.set("Runtime.callFunctionOn", () => ({ result: { value: false } }));
      await expect(s.guard.command(1, undefined, "Input.dispatchMouseEvent", click)).resolves.toEqual({ params: click });
    }
  });

  it("lets a choice in a list go, in no form or in one that shows no button to save, on a public site, and on an identity page too: the edge decides there", async () => {
    const select = { objectId: "o1", functionDeclaration: "function (index) { this.selectedIndex = index; }" };
    for (const saves of [false, true]) {
      const s = setup();
      await s.guard.attached(1);
      s.answers.set("Runtime.callFunctionOn", (params) => (String(params?.functionDeclaration).includes("getClientRects") ? { result: { value: saves } } : {}));
      s.guard.begin(call("select"));
      await expect(s.guard.command(1, undefined, "Runtime.callFunctionOn", select)).resolves.toEqual({ params: select });
    }
    const identity = setup();
    await identity.guard.attached(1);
    identity.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url: "https://accounts.example.com/" }));
    identity.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L1", url: "https://accounts.example.com/", securityOrigin: "https://accounts.example.com" },
    });
    identity.guard.begin(call("select"));
    await expect(identity.guard.command(1, undefined, "Runtime.callFunctionOn", select)).resolves.toEqual({ params: select });
  });
});

describe("a tab the debugger was let go of while idle", () => {
  const onShop = async (s: Setup) => {
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure"));
    s.guard.event(1, undefined, "Page.frameNavigated", navigated("L1"));
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] }));
    s.blankAtAttach = false;
    s.sent.length = 0;
  };

  it("is not loaded again when the debugger comes back and the page is the document the guard saw", async () => {
    const s = setup();
    await onShop(s);
    s.guard.park(1);
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
    expect(s.closed).toEqual([]);
  });

  it("is loaded again through the gate when the page changed to a document the guard never saw while the debugger was away", async () => {
    const s = setup();
    await onShop(s);
    s.guard.park(1);
    s.frameTree = { ...s.frameTree, loaderId: "L7" };
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(1);
  });

  it("is loaded again, as before, when it was let go of for good and put on again", async () => {
    const s = setup();
    await onShop(s);
    s.guard.released(1);
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(1);
  });
});

describe("the floors and the gate across the debugger being let go of and put back", () => {
  const Accounts = { id: MAIN, loaderId: "L1", url: "https://accounts.example.com/", securityOrigin: "https://accounts.example.com" };
  const on = async (frame: Setup["frameTree"]): Promise<Setup> => {
    const s = setup();
    s.frameTree = frame;
    await s.guard.attached(1);
    s.guard.event(1, undefined, "Network.responseReceived", answered("L1", "secure", { url: frame.url }));
    s.guard.event(1, undefined, "Page.frameNavigated", { frame });
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: frame.url, transitionType: "typed" }] }));
    s.blankAtAttach = false;
    s.sent.length = 0;
    return s;
  };
  const withFrames = (s: Setup, children: { id: string; loaderId: string; url: string }[]) => {
    s.answers.set("Page.getFrameTree", () => ({
      frameTree: {
        frame: s.frameTree,
        childFrames: children.map((child) => ({ frame: { ...child, parentId: MAIN, securityOrigin: new URL(child.url).origin } })),
      },
    }));
  };

  it("refuses no identity page as observe_only once the debugger is put back on it, typing and a key with no target alike", async () => {
    const s = await on(Accounts);
    s.guard.begin(call("type"));
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
    s.guard.park(1);
    await s.guard.attached(1);
    await expect(s.guard.command(1, undefined, "Input.insertText", { text: "x" })).resolves.toBeDefined();
    await expect(s.guard.command(1, undefined, "Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" })).resolves.toBeDefined();
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
  });

  it("fetches again through the gate a frame whose document came while the debugger was away, and leaves one it knew", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: "F1", parentId: MAIN, loaderId: "FL1", url: "https://pay.example.com/", securityOrigin: "x" },
    });
    s.guard.park(1);
    withFrames(s, [
      { id: "F1", loaderId: "FL1", url: "https://pay.example.com/" },
      { id: "F2", loaderId: "FL2", url: "https://ads.example.com/" },
    ]);
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([
      { method: "Page.navigate", params: { url: "https://ads.example.com/", frameId: "F2", transitionType: "link" } },
    ]);
    expect(s.closed).toEqual([]);
  });

  it("shuts the tab when a frame that came while the debugger was away is at a private name or not https", async () => {
    for (const url of ["http://192.168.1.1/", "https://router.local/", "http://example.com/"]) {
      const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
      s.guard.park(1);
      withFrames(s, [{ id: "F9", loaderId: "FL9", url }]);
      await s.guard.attached(1);
      expect(s.closed).toEqual([1]);
    }
  });

  it("checks a frame of its own process that joins as the debugger comes back, and not one that joins after", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    await s.guard.attached(1);
    s.answers.set("Page.getFrameTree", () => ({
      frameTree: { frame: { id: "T1", loaderId: "TL1", url: "https://widget.example.com/", securityOrigin: "https://widget.example.com" } },
    }));
    s.sent.length = 0;
    await s.guard.childAttached(1, "S1", { targetId: "T1", url: "https://widget.example.com/" });
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([
      { method: "Page.navigate", params: { url: "https://widget.example.com/", frameId: "T1", transitionType: "link" } },
    ]);
    s.guard.woke(1);
    s.sent.length = 0;
    s.answers.set("Page.getFrameTree", () => ({
      frameTree: { frame: { id: "T2", loaderId: "TL2", url: "https://widget.example.com/", securityOrigin: "https://widget.example.com" } },
    }));
    await s.guard.childAttached(1, "S2", { targetId: "T2", url: "https://widget.example.com/" });
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
  });

  it("shuts the tab when the fetch of a frame that came while the debugger was away put no new document in its place (a 204, an aborted load, the gate's refusal)", async () => {
    const failures: [string, () => unknown][] = [
      ["aborted", () => ({ frameId: "F2", errorText: "net::ERR_ABORTED" })],
      ["same document", () => ({ frameId: "F2" })],
      ["failed", () => Promise.reject(new Error("Cannot navigate"))],
    ];
    for (const [why, answer] of failures) {
      const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
      s.guard.park(1);
      withFrames(s, [{ id: "F2", loaderId: "FL2", url: "https://rebind.example.com/" }]);
      s.answers.set("Page.navigate", answer);
      await s.guard.attached(1);
      s.guard.woke(1);
      expect(s.closed, why).toEqual([1]);
    }
  });

  it("shuts the tab when the fetch again of a page it did not see answered put no new document in its place", async () => {
    for (const answer of [() => ({ frameId: MAIN, errorText: "net::ERR_ABORTED" }), () => ({ frameId: MAIN })]) {
      const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
      s.guard.park(1);
      s.frameTree = { ...s.frameTree, loaderId: "L7" };
      s.answers.set("Page.navigate", answer);
      await s.guard.attached(1);
      expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(1);
      expect(s.closed).toEqual([1]);
    }
  });

  it("checks again at the next wake a frame that came while the debugger was away whose fetch had not landed when it was let go of again", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    withFrames(s, [{ id: "F2", loaderId: "FL2", url: "https://rebind.example.com/" }]);
    await s.guard.attached(1);
    // The fetch was sent, and the debugger let go of again (the wake gave up, or went idle) before the frame's new document committed.
    s.guard.park(1);
    s.sent.length = 0;
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([
      { method: "Page.navigate", params: { url: "https://rebind.example.com/", frameId: "F2", transitionType: "link" } },
    ]);
  });

  it("keeps what it knew before when the debugger is let go of again before it was all the way back, and learns nothing from that wake", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: "F1", parentId: MAIN, loaderId: "FL1", url: "https://pay.example.com/", securityOrigin: "x" },
    });
    s.guard.park(1);
    // The wake's read of the tree never answers (a page holding a dialog open), and the debugger is let go of again.
    s.answers.set("Page.getFrameTree", () => new Promise(() => undefined));
    void s.guard.attached(1);
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Page.getFrameTree")).toBe(true));
    s.guard.park(1);
    withFrames(s, [
      { id: "F1", loaderId: "FL1", url: "https://pay.example.com/" },
      { id: "F2", loaderId: "FL2", url: "https://ads.example.com/" },
    ]);
    s.sent.length = 0;
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([
      { method: "Page.navigate", params: { url: "https://ads.example.com/", frameId: "F2", transitionType: "link" } },
    ]);
    expect(s.closed).toEqual([]);
  });

  it("a wake that gave up during its fetch again does not shut the tab later", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    s.frameTree = { ...s.frameTree, loaderId: "L7" };
    let calls = 0;
    let fail: ((error: unknown) => void) | undefined;
    s.answers.set("Page.getNavigationHistory", () => {
      calls += 1;
      if (calls === 1) {
        return { currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "link" }] };
      }
      return new Promise((_resolve, reject) => {
        fail = reject;
      });
    });
    const stale = s.guard.attached(1);
    await vi.waitFor(() => expect(fail).toBeDefined());
    s.guard.park(1);
    fail?.(new Error("Debugger is not attached"));
    await stale;
    expect(s.closed).toEqual([]);
  });

  it("a page it did not see answered stays unseen when the debugger is let go of while its fetch again is under way", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "https://shop.example.com/b", transitionType: "link" }] }));
    s.answers.set("Page.navigate", () => new Promise(() => undefined));
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L9", url: "https://shop.example.com/b", securityOrigin: "https://shop.example.com" },
    });
    await vi.waitFor(() => expect(s.sent.some((each) => each.method === "Page.navigate")).toBe(true));
    s.guard.park(1);
    s.frameTree = { id: MAIN, loaderId: "L9", url: "https://shop.example.com/b", securityOrigin: "https://shop.example.com" };
    s.answers.delete("Page.navigate");
    s.sent.length = 0;
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(1);
  });

  it("a frame whose document commits while the debugger is being put back, after the tree was read, is checked", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    withFrames(s, []);
    s.answers.set("Page.getNavigationHistory", () => {
      s.guard.event(1, undefined, "Page.frameNavigated", {
        frame: { id: "F5", parentId: MAIN, loaderId: "FL5", url: "https://rebind.example.com/", securityOrigin: "https://rebind.example.com" },
      });
      return { currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] };
    });
    await s.guard.attached(1);
    s.guard.woke(1);
    s.guard.park(1);
    withFrames(s, [{ id: "F5", loaderId: "FL5", url: "https://rebind.example.com/" }]);
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] }));
    s.sent.length = 0;
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(1);
  });

  it("leaves a page it did not see answered out of what a park keeps, so the next wake fetches it again even when no fetch landed", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "https://shop.example.com/b", transitionType: "link" }] }));
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L9", url: "https://shop.example.com/b", securityOrigin: "https://shop.example.com" },
    });
    // The page it saw answered stays known, with the one it did not.
    s.guard.event(1, undefined, "Network.responseReceived", answered("L10", "secure", { url: "https://shop.example.com/c" }));
    s.guard.event(1, undefined, "Page.frameNavigated", {
      frame: { id: MAIN, loaderId: "L10", url: "https://shop.example.com/c", securityOrigin: "https://shop.example.com" },
    });
    s.guard.park(1);
    s.frameTree = { id: MAIN, loaderId: "L10", url: "https://shop.example.com/c", securityOrigin: "https://shop.example.com" };
    s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: "https://shop.example.com/c", transitionType: "link" }] }));
    s.sent.length = 0;
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
  });

  it("does not act on a page that was read after the debugger was let go of again during the history read", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    withFrames(s, [{ id: "F2", loaderId: "FL2", url: "https://ads.example.com/" }]);
    let release: (() => void) | undefined;
    s.answers.set(
      "Page.getNavigationHistory",
      () =>
        new Promise((resolve) => {
          release = () => resolve({ currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] });
        }),
    );
    const stale = s.guard.attached(1);
    await vi.waitFor(() => expect(release).toBeDefined());
    s.guard.park(1);
    release?.();
    await stale;
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
    expect(s.closed).toEqual([]);
  });

  it("judges nothing by a history read that came back after the debugger was let go of and put on again", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    let calls = 0;
    let release: (() => void) | undefined;
    s.answers.set("Page.getNavigationHistory", () => {
      calls += 1;
      if (calls > 1) {
        return { currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] };
      }
      return new Promise((resolve) => {
        release = () => resolve({ currentIndex: 0, entries: [{ url: "http://192.168.1.1/", transitionType: "typed" }] });
      });
    });
    const stale = s.guard.attached(1);
    await vi.waitFor(() => expect(release).toBeDefined());
    s.guard.park(1);
    await s.guard.attached(1);
    release?.();
    await stale;
    expect(s.closed).toEqual([]);
  });

  it("does not shut the tab for a frame's fetch that did not land when the debugger was let go of in the meantime", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    withFrames(s, [{ id: "F2", loaderId: "FL2", url: "https://ads.example.com/" }]);
    let release: (() => void) | undefined;
    s.answers.set(
      "Page.navigate",
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );
    const stale = s.guard.attached(1);
    await vi.waitFor(() => expect(release).toBeDefined());
    s.guard.park(1);
    release?.();
    await stale;
    expect(s.closed).toEqual([]);
  });

  it("shuts a page it did not see answered, and a frame, for a debugger let go of while a document was loading, instead of fetching them again", async () => {
    const page = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    page.guard.park(1, true);
    page.frameTree = { ...page.frameTree, loaderId: "L7" };
    await page.guard.attached(1);
    expect(page.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
    expect(page.closed).toEqual([1]);
    const framed = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    framed.guard.park(1, true);
    withFrames(framed, [{ id: "F2", loaderId: "FL2", url: "https://ads.example.com/" }]);
    await framed.guard.attached(1);
    expect(framed.sent.filter((each) => each.method === "Page.navigate")).toEqual([]);
    expect(framed.closed).toEqual([1]);
    // A page that was not loading at the park is fetched again, as before.
    const idle = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    idle.guard.park(1, false);
    idle.frameTree = { ...idle.frameTree, loaderId: "L7" };
    await idle.guard.attached(1);
    expect(idle.closed).toEqual([]);
  });

  it("fetches a frame that commits while the debugger is being put back at once, and not one the gate saw answered", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    withFrames(s, []);
    s.answers.set("Page.getNavigationHistory", () => {
      s.guard.event(1, undefined, "Network.responseReceived", { ...answered("FL4", "secure", { url: "https://pay.example.com/" }), frameId: "F4" });
      s.guard.event(1, undefined, "Page.frameNavigated", {
        frame: { id: "F4", parentId: MAIN, loaderId: "FL4", url: "https://pay.example.com/", securityOrigin: "https://pay.example.com" },
      });
      s.guard.event(1, undefined, "Page.frameNavigated", {
        frame: { id: "F5", parentId: MAIN, loaderId: "FL5", url: "https://rebind.example.com/", securityOrigin: "https://rebind.example.com" },
      });
      return { currentIndex: 0, entries: [{ url: "https://shop.example.com/", transitionType: "typed" }] };
    });
    await s.guard.attached(1);
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toEqual([
      { method: "Page.navigate", params: { url: "https://rebind.example.com/", frameId: "F5", transitionType: "link" } },
    ]);
  });

  it("does nothing for a wake that gave up when its stuck read answers at last, after the debugger came back again", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    s.guard.park(1);
    let answer: ((tree: unknown) => void) | undefined;
    s.answers.set(
      "Page.getFrameTree",
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const stale = s.guard.attached(1);
    await vi.waitFor(() => expect(answer).toBeDefined());
    s.guard.park(1);
    withFrames(s, []);
    await s.guard.attached(1);
    s.sent.length = 0;
    answer?.({
      frameTree: {
        frame: s.frameTree,
        childFrames: [{ frame: { id: "F3", parentId: MAIN, loaderId: "FL3", url: "https://late.example.com/", securityOrigin: "https://late.example.com" } }],
      },
    });
    await stale;
    expect(s.sent).toEqual([]);
    expect(s.closed).toEqual([]);
  });

  it("counts the page's loads again across the debugger being let go of, so a page that keeps changing while idle is shut", async () => {
    const s = await on({ id: MAIN, loaderId: "L1", url: "https://shop.example.com/", securityOrigin: "https://shop.example.com" });
    for (const loader of ["L2", "L3", "L4"]) {
      s.guard.park(1);
      s.frameTree = { ...s.frameTree, loaderId: loader };
      await s.guard.attached(1);
    }
    expect(s.sent.filter((each) => each.method === "Page.navigate")).toHaveLength(2);
    expect(s.closed).toEqual([1]);
  });
});

// The browser-box spec, change `no-sylo-origins`: Sylo's own tabs refuse the Sylo app and its key page, of any deployment, in any frame.
describe("the Sylo app and its key page", () => {
  const six = [PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE, DEV_APP_ORIGIN, DEV_KEY_PAGE];
  // A staging build's: the six, and the personal deployment it answers with that deployment's key page.
  const built = refusedOrigins({ env: "staging" });
  const all = [...six, "https://app.jack.sylo.im", "https://keys.jack.sylo.im"];
  // The ways one host is written: a path, a query and a fragment, capitals, a trailing dot, another port, a user part.
  const spellings = (origin: string): string[] => {
    const host = new URL(origin).host;
    return [
      `${origin}/`,
      `${origin}/chats/x?y=1#z`,
      `https://${host.toUpperCase()}/`,
      `https://${host}./`,
      `https://${host}:8443/`,
      `https://someone@${host}/`,
    ];
  };
  const paused = (s: Setup, requestId: string, url: string, extra: Record<string, unknown> = {}, session?: string): void =>
    void s.guard.event(1, session, "Fetch.requestPaused", { requestId, resourceType: "Document", frameId: MAIN, request: { url }, ...extra });
  const failed = (s: Setup, requestId: string): boolean => s.sent.some((each) => each.method === "Fetch.failRequest" && each.params?.requestId === requestId);
  const continued = (s: Setup, requestId: string): boolean =>
    s.sent.some((each) => each.method === "Fetch.continueRequest" && each.params?.requestId === requestId);

  it("refuses a navigation of a tab of Sylo's to each, in the tab or a frame of its own, with sylo_origin, and sends Chrome nothing", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    expect(built).toEqual(expect.arrayContaining(all));
    const before = s.sent.length;
    for (const url of all.flatMap(spellings)) {
      await expect(s.guard.command(1, undefined, "Page.navigate", { url }), url).rejects.toMatchObject({ code: "person_active", detail: "sylo_origin" });
      await expect(s.guard.command(1, "child", "Page.navigate", { url, frameId: "F2" }), url).rejects.toMatchObject({ detail: "sylo_origin" });
    }
    expect(s.sent.slice(before)).toEqual([]);
    // The tab stays where it was, Sylo's still.
    expect(s.closed).toEqual([]);
    await expect(s.guard.command(1, undefined, "Page.navigate", { url: "https://shop.example.com/" })).resolves.toBeDefined();
  });

  it("refuses production's and staging's in a build that was given none of its own", async () => {
    const s = setup();
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    for (const origin of [PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE]) {
      await expect(s.guard.command(1, undefined, "Page.navigate", { url: `${origin}/` }), origin).rejects.toMatchObject({ detail: "sylo_origin" });
    }
  });

  it("loads a look-alike host as any site, and refuses the host itself", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    s.guard.begin(call("open"));
    await expect(s.guard.command(1, undefined, "Page.navigate", { url: `${PRODUCTION_APP_ORIGIN}/` })).rejects.toMatchObject({ detail: "sylo_origin" });
    for (const url of ["https://app.sylo.im.example.com/", "https://sylo.im/", "https://www.sylo.im/", "https://x.app.sylo.im/", "https://appsylo.im/"]) {
      await expect(s.guard.command(1, undefined, "Page.navigate", { url }), url).resolves.toBeDefined();
    }
  });

  it("turns away a document of each in any frame and any session, and one a redirect leads to, leaving the tab as it was", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    s.guard.begin(call("click"));
    let n = 0;
    for (const origin of all) {
      const ids = [`top-${n}`, `sub-${n}`, `own-${n}`, `hop-${n}`];
      paused(s, ids[0] as string, `${origin}/`);
      paused(s, ids[1] as string, `${origin}/embed`, { frameId: "sub-frame" });
      paused(s, ids[2] as string, `${origin}/`, { frameId: "oopif" }, "child-session");
      // A public page that answered with a redirect: Chrome pauses the request the redirect makes, as one of its own.
      paused(s, ids[3] as string, `${origin}/after`, { redirectedRequestId: `first-${n}` });
      for (const id of ids) {
        await vi.waitFor(() => expect(failed(s, id), id).toBe(true));
        expect(continued(s, id), id).toBe(false);
      }
      n += 1;
    }
    expect(s.closed).toEqual([]);
    expect(s.guard.closedBy()).toBe("refused_load");
    // A public one goes on.
    paused(s, "fine", "https://shop.example.com/next", { redirectedRequestId: "first" });
    await vi.waitFor(() => expect(continued(s, "fine")).toBe(true));
  });

  it("refuses a step through the tab's history to one", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    s.answers.set("Page.getNavigationHistory", () => ({
      currentIndex: 1,
      entries: [
        { id: 1, url: `${DEV_APP_ORIGIN}/` },
        { id: 2, url: "https://shop.example.com/" },
      ],
    }));
    s.guard.begin(call("back"));
    await expect(s.guard.command(1, undefined, "Page.navigateToHistoryEntry", { entryId: 1 })).rejects.toMatchObject({ detail: "sylo_origin" });
  });

  it("shuts a tab whose page is one when the debugger comes on (a first load before it attached), before anything else is sent to it", async () => {
    for (const where of ["tree", "history"] as const) {
      const s = setup([], built);
      if (where === "tree") {
        s.blankAtAttach = false;
        s.frameTree = { id: MAIN, loaderId: "L1", url: `${STAGING_APP_ORIGIN}/`, securityOrigin: STAGING_APP_ORIGIN };
      } else {
        s.answers.set("Page.getNavigationHistory", () => ({ currentIndex: 0, entries: [{ url: `${PRODUCTION_KEY_PAGE}/`, transitionType: "link" }] }));
      }
      await s.guard.attached(1);
      await vi.waitFor(() => expect(s.closed, where).toEqual([1]));
      // It is never loaded again through the gate, nor read.
      expect(s.sent.some((each) => each.method === "Page.navigate" || each.method === "Runtime.evaluate" || each.method === "Page.createIsolatedWorld")).toBe(
        false,
      );
      await expect(s.guard.command(1, undefined, "Runtime.evaluate", { expression: "document.cookie" })).rejects.toMatchObject({
        detail: "guard_ungated_load",
      });
    }
  });

  it("shuts a tab when a page of one is answered, commits or is moved to in any frame: it got past the gate", async () => {
    const events: [string, string | undefined, Record<string, unknown>][] = [
      [
        "Network.responseReceived",
        undefined,
        { type: "Document", frameId: "sub", loaderId: "LS", requestId: "rs", response: { url: `${DEV_KEY_PAGE}/`, [REMOTE]: "93.184.216.34" } },
      ],
      ["Page.frameNavigated", undefined, { frame: { id: MAIN, loaderId: "L7", url: `${PRODUCTION_APP_ORIGIN}/`, securityOrigin: PRODUCTION_APP_ORIGIN } }],
      ["Page.frameNavigated", "child", { frame: { id: "F2", parentId: MAIN, loaderId: "L8", url: `blob:${STAGING_KEY_PAGE}/0b1c`, securityOrigin: "" } }],
      ["Page.navigatedWithinDocument", undefined, { frameId: MAIN, url: `${STAGING_APP_ORIGIN}/chats` }],
    ];
    for (const [method, session, params] of events) {
      const s = setup([], built);
      await s.guard.attached(1);
      s.guard.event(1, session, method, params);
      expect(s.closed, method).toEqual([1]);
      // Nothing more of the tab reaches the driver.
      expect(s.guard.event(1, undefined, "Page.frameStartedLoading", { frameId: MAIN }), method).toBe(false);
    }
  });

  it("never lets a frame of the key page run in a process of its own: sends it nothing, tells the driver nothing of it, and shuts the tab", async () => {
    const info = { targetId: "T-keys", type: "iframe", url: `${PRODUCTION_KEY_PAGE}/unlock` };
    // Chrome reports the frame, and the guard hears of it first from either side (the transport's `childAttached`, or the event the driver would see).
    for (const first of ["attach", "event"] as const) {
      const s = setup([], built);
      await s.guard.attached(1);
      const before = s.sent.length;
      if (first === "attach") {
        await s.guard.childAttached(1, "S-keys", info, true);
        expect(s.guard.event(1, undefined, "Target.attachedToTarget", { sessionId: "S-keys", targetInfo: info, waitingForDebugger: true })).toBe(false);
      } else {
        expect(s.guard.event(1, undefined, "Target.attachedToTarget", { sessionId: "S-keys", targetInfo: info, waitingForDebugger: true })).toBe(false);
        await s.guard.childAttached(1, "S-keys", info, true);
      }
      expect(s.sent.slice(before), first).toEqual([]);
      expect(s.closed, first).toEqual([1]);
      await expect(s.guard.command(1, "S-keys", "Runtime.evaluate", { expression: "1" })).rejects.toMatchObject({ detail: "guard_ungated_load" });
    }
  });

  it("lets any other frame of a process of its own run once its gate is on, and not one that holds a frame of the app", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    const before = s.sent.length;
    await s.guard.childAttached(1, "S-w", { targetId: "T-w", url: "https://widgets.example.net/" }, true);
    const order = s.sent.slice(before).map((each) => each.method);
    expect(order).toContain("Runtime.runIfWaitingForDebugger");
    expect(order.indexOf("Fetch.enable")).toBeLessThan(order.indexOf("Runtime.runIfWaitingForDebugger"));
    expect(s.closed).toEqual([]);
    // One Chrome did not hold is not told to run.
    const after = s.sent.length;
    await s.guard.childAttached(1, "S-x", { targetId: "T-x", url: "https://ads.example.net/" }, false);
    expect(s.sent.slice(after).map((each) => each.method)).not.toContain("Runtime.runIfWaitingForDebugger");

    const held = setup([], built);
    await held.guard.attached(1);
    held.answers.set("Page.getFrameTree", () => ({
      frameTree: {
        frame: { id: "T-w", loaderId: "LW", url: "https://widgets.example.net/", securityOrigin: "https://widgets.example.net" },
        childFrames: [{ frame: { id: "K", parentId: "T-w", loaderId: "LK", url: `${STAGING_KEY_PAGE}/`, securityOrigin: STAGING_KEY_PAGE } }],
      },
    }));
    await held.guard.childAttached(1, "S-w", { targetId: "T-w", url: "https://widgets.example.net/" }, true);
    expect(held.sent.map((each) => each.method)).not.toContain("Runtime.runIfWaitingForDebugger");
    expect(held.closed).toEqual([1]);
  });

  it("holds the frames in a process of their own inside a frame of its own before that frame runs, and a key page frame among them never runs", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    const before = s.sent.length;
    await s.guard.childAttached(1, "S-w", { targetId: "T-w", url: "https://widgets.example.net/" }, true);
    const sent = s.sent.slice(before);
    const held = sent.findIndex(
      (each) =>
        each.method === "Target.setAutoAttach" &&
        each.params?.waitForDebuggerOnStart === true &&
        each.params?.autoAttach === true &&
        each.params?.flatten === true,
    );
    expect(held).toBeGreaterThanOrEqual(0);
    expect(held).toBeLessThan(sent.findIndex((each) => each.method === "Runtime.runIfWaitingForDebugger"));
    // The frame inside it, of the key page, joins through the child's session, held: it is never run, and the tab is shut.
    const inner = s.sent.length;
    await s.guard.childAttached(1, "S-k", { targetId: "T-k", url: `${STAGING_KEY_PAGE}/` }, true);
    expect(s.sent.slice(inner)).toEqual([]);
    expect(s.closed).toEqual([1]);
  });

  it("holds the tab's own frames in a process of their own from the moment the debugger comes on, before the driver asks", async () => {
    const s = setup([], built);
    await s.guard.attached(1);
    const methods = s.sent.map((each) => each.method);
    const held = s.sent.findIndex(
      (each) =>
        each.method === "Target.setAutoAttach" &&
        each.params?.autoAttach === true &&
        each.params?.waitForDebuggerOnStart === true &&
        each.params?.flatten === true,
    );
    expect(held).toBeGreaterThanOrEqual(0);
    expect(held).toBeLessThan(methods.indexOf("Page.getFrameTree"));
    // A frame that joins now, with no auto-attach of the driver's sent, is gated before it runs.
    const before = s.sent.length;
    await s.guard.childAttached(1, "S-early", { targetId: "T-early", url: "https://widgets.example.net/" }, true);
    const order = s.sent.slice(before).map((each) => each.method);
    expect(order.indexOf("Fetch.enable")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("Fetch.enable")).toBeLessThan(order.indexOf("Runtime.runIfWaitingForDebugger"));
    // One of the key page's that joins then is never run.
    const inner = s.sent.length;
    await s.guard.childAttached(1, "S-keys", { targetId: "T-keys", url: `${PRODUCTION_KEY_PAGE}/` }, true);
    expect(s.sent.slice(inner)).toEqual([]);
    expect(s.closed).toEqual([1]);
  });

  it("holds every frame of a process of its own before its document runs, whatever the driver asks", async () => {
    const s = setup();
    await s.guard.attached(1);
    const asked = await s.guard.command(1, undefined, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    expect(asked).toEqual({ params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } });
    const nested = await s.guard.command(1, "S-w", "Target.setAutoAttach", { autoAttach: true });
    expect(nested).toEqual({ params: { autoAttach: true, waitForDebuggerOnStart: true, flatten: true } });
  });
});
