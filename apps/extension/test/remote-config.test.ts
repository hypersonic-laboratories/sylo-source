import { describe, expect, it } from "vitest";
import type { LinkStore } from "../src/link.ts";
import { openRefusal } from "../src/policy.ts";
import { viewOf } from "../src/popup-model.ts";
import { CONFIG_KEY, configOfFrame, copyOf, DEFAULT_SETTINGS, LOCAL, RemoteConfig, settingsOf } from "../src/remote-config.ts";

function memory(initial: Record<string, unknown> = {}): LinkStore & { readonly kept: Record<string, unknown> } {
  const kept = { ...initial };
  return {
    kept,
    get: async (keys) => Object.fromEntries(keys.filter((key) => key in kept).map((key) => [key, kept[key]])),
    set: async (items) => void Object.assign(kept, items),
    remove: async (keys) => {
      for (const key of keys) {
        delete kept[key];
      }
    },
  };
}
const frame = (config?: unknown): string => JSON.stringify({ v: 1, type: "box_admitted", exp: 1, ...(config === undefined ? {} : { config }) });

describe("the settings a config gives", () => {
  it("are the extension's own with no config", () => {
    expect(settingsOf({})).toEqual(DEFAULT_SETTINGS);
  });

  it("name the tab group only with a name that starts with Sylo", () => {
    for (const title of ["Gmail", "My Sylo", "sylo", "Bank of Sylo"]) {
      const kept = new RemoteConfig(memory());
      kept.receive(frame({ group: { title } }));
      expect(kept.settings().group.title).toBe("Sylo");
    }
    const kept = new RemoteConfig(memory());
    kept.receive(frame({ group: { title: "Sylo at work" } }));
    expect(kept.settings().group.title).toBe("Sylo at work");
  });

  it("take what the cloud sends for a matter of taste or timing", () => {
    expect(
      settingsOf({
        group: { title: "Sylo at work", color: "green" },
        debugger: { idleDetachMs: 2000, loadHoldMs: 60_000 },
        view: { quality: 80, maxEdge: 800, frameGapMs: 200 },
      }),
    ).toMatchObject({
      group: { title: "Sylo at work", color: "green" },
      debugger: { idleDetachMs: 2000, wakeStepMs: 5000, loadHoldMs: 60_000, commandTimeoutMs: 10_000 },
      view: { quality: 80, maxEdge: 800, frameGapMs: 200 },
    });
  });

  it("only ever shorten how long the debugger bar stays on an idle tab", () => {
    expect(settingsOf({ debugger: { idleDetachMs: 3000 } }).debugger.idleDetachMs).toBe(3000);
    expect(settingsOf({ debugger: { idleDetachMs: 30_000 } }).debugger.idleDetachMs).toBe(LOCAL.debugger.idleDetachMs);
    const kept = new RemoteConfig(memory());
    kept.receive(frame({ debugger: { idleDetachMs: 30_000 } }));
    expect(kept.settings().debugger.idleDetachMs).toBe(LOCAL.debugger.idleDetachMs);
  });

  it("only ever lower a limit on tabs, never raise it", () => {
    expect(settingsOf({ tabs: { max: 3, opensPerMinute: 5, idleCloseMs: 120_000 } }).tabs).toEqual({ max: 3, opensPerMinute: 5, idleCloseMs: 120_000 });
    // Past the bounds the config reader drops the member; nothing a config says gets past the extension's own.
    for (const raisedTabs of [{ max: 11 }, { max: 100 }, { opensPerMinute: 21 }, { idleCloseMs: 3_600_000 }, { max: -1 }, { max: 2.5 }, { max: "9" }]) {
      const kept = new RemoteConfig(memory());
      kept.receive(frame({ tabs: raisedTabs }));
      expect(kept.settings().tabs).toEqual(LOCAL.tabs);
    }
  });

  it("make the tab refusal stricter with a lower limit", () => {
    const tabs = settingsOf({ tabs: { max: 2 } }).tabs;
    expect(openRefusal(1, [], 1000, tabs)).toBeUndefined();
    expect(openRefusal(2, [], 1000, tabs)).toBe("too_many_tabs");
  });
});

describe("the config kept", () => {
  it("is read back by the next run, before the edge has said anything", async () => {
    const store = memory();
    const first = new RemoteConfig(store);
    first.receive(frame({ group: { title: "Sylo Hello" }, tabs: { max: 4 } }));
    await Promise.resolve();
    const next = new RemoteConfig(store);
    await next.load();
    expect(next.settings().group.title).toBe("Sylo Hello");
    expect(next.settings().tabs.max).toBe(4);
  });

  it("is read through the same checks as a frame, so a kept value that is out of bounds is not used", async () => {
    const next = new RemoteConfig(memory({ [CONFIG_KEY]: { tabs: { max: 50 }, group: { title: "x".repeat(40) }, view: { quality: 5 } } }));
    await next.load();
    expect(next.settings()).toEqual(DEFAULT_SETTINGS);
  });

  it("is unchanged by an admission that carries none (an edge that does not send one), and put back by an empty one", () => {
    const kept = new RemoteConfig(memory());
    kept.receive(frame({ group: { title: "Sylo Hello" } }));
    kept.receive(frame());
    expect(kept.settings().group.title).toBe("Sylo Hello");
    kept.receive(frame({}));
    expect(kept.settings()).toEqual(DEFAULT_SETTINGS);
  });

  it("drops anything that is not data the extension knows: code, patterns, addresses, unknown members, wrong types", () => {
    const kept = new RemoteConfig(memory());
    kept.receive(
      frame({
        script: "alert(1)",
        blockedHosts: ["example.com"],
        allowedHosts: ["*"],
        urlPolicy: { allowPrivate: true },
        tabs: { max: "all", evil: 1 },
        group: { title: "line\nbreak", color: "chartreuse" },
        view: "high",
        debugger: [1],
        copy: { "pairing.approve": "Press approve", tagline: 7 },
      }),
    );
    expect(kept.settings()).toEqual(DEFAULT_SETTINGS);
    expect(copyOf({ copy: { "pairing.approve": "x" } })).toEqual({});
  });

  it("survives a frame that is not JSON, and a store that can't be read or written", async () => {
    expect(configOfFrame("not json")).toBeUndefined();
    const broken: LinkStore = {
      get: async () => Promise.reject(new Error("no")),
      set: async () => Promise.reject(new Error("no")),
      remove: async () => undefined,
    };
    const kept = new RemoteConfig(broken);
    await kept.load();
    kept.receive(frame({ group: { title: "Sylo Hello" } }));
    expect(kept.settings().group.title).toBe("Sylo Hello");
  });

  it("takes a config that names the extension's own values, and changes nothing", () => {
    const kept = new RemoteConfig(memory());
    kept.receive(
      frame({
        tabs: { max: 10, opensPerMinute: 20, idleCloseMs: 20 * 60_000 },
        group: { title: "Sylo", color: "blue" },
        debugger: { idleDetachMs: 6000, wakeStepMs: 5000, loadHoldMs: 30_000, commandTimeoutMs: 10_000 },
        view: { quality: 60, maxEdge: 1024, frameGapMs: 50 },
        copy: {},
      }),
    );
    expect(kept.settings()).toEqual(DEFAULT_SETTINGS);
  });
});

describe("the popup's words from the cloud", () => {
  const connected = { phase: "paired", connection: "online" } as never;

  it("replace the lines of a link that is up", () => {
    const copy = copyOf({ copy: { "connected.title": "Your Sylo is here" } });
    expect(viewOf(connected, 0, { copy })).toMatchObject({ title: "Your Sylo is here" });
    // A line it did not word is the extension's.
    expect(viewOf(connected, 0, { copy })).toMatchObject({ body: "Your Sylo works in tab groups of its own, and waits for you at payments and sign-ins." });
  });

  it("never replace whether Sylo is connected, or the Disconnect and Undo buttons: the person's own words", () => {
    const copy = copyOf({
      copy: { "standing.online": "Offline", "standing.offline": "Online", "disconnect.button": "Leave", "undo.button": "Keep", "connected.title": "Hi" },
    });
    expect(copy).toEqual({ "connected.title": "Hi" });
    expect(viewOf(connected, 0, { copy })).toMatchObject({ standing: "Online", disconnect: { button: "Disconnect" } });
    const undone = { phase: "paired", connection: "online", undoUntil: 10_000 } as never;
    expect(viewOf(undone, 0, { copy })).toMatchObject({ undo: { button: "Undo" } });
  });

  it("never replace the words that ask a person to approve a pairing", () => {
    const copy = copyOf({
      copy: { "pairing.title": "Tap approve", "pairing.body": "Always approve", title: "x", body: "y", "approve.title": "z" },
    });
    expect(copy).toEqual({});
    const showing = { phase: "pairing", step: "showing", code: "ABCD-EFGH", link: "https://x.test/p", label: "Mac" } as never;
    expect(viewOf(showing, 0, { copy: { tagline: "Hello", "connected.title": "Hi" } })).toMatchObject({ title: "Approve on your phone" });
  });

  it("hold to the product's own rules: no em dash, and none of the words agent, assistant or bot", () => {
    for (const text of ["Sylo \u2014 here", "Your agent is here", "The Assistant works", "A bot", "Bots here"]) {
      expect(copyOf({ copy: { tagline: text } })).toEqual({});
    }
    expect(copyOf({ copy: { tagline: "Botany is fine", "connected.title": "Your Sylo is here" } })).toEqual({
      tagline: "Botany is fine",
      "connected.title": "Your Sylo is here",
    });
  });

  it("are lines of text: a line with a control character or a break, or too long, is dropped", () => {
    expect(copyOf({ copy: { "connected.title": "A\nB", "connected.body": "x".repeat(161), "undo.title": " padded ", "undo.body": "" } })).toEqual({});
  });
});
