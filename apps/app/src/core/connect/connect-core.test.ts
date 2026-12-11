// The connect core against a scripted chat, device and browser: what it sends, when it opens the provider's page, and how each way a flow ends
// reaches the screen.
import type { AccountConsentFrame, AccountResultFrame, ListedConnector } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { AccountEvent } from "../chat/store.ts";
import type { ConnectDevice, ConnectionView } from "./accounts.ts";
import { type ConnectChat, ConnectCore, type ConsentBrowser, serverNamed } from "./connect-core.ts";

const CALLBACK = "https://edge.example.com/oauth/callback";
const NOW = Date.UTC(2026, 9, 11, 12, 0, 0);
const GMAIL_URL = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=c&redirect_uri=${encodeURIComponent(CALLBACK)}&state=s`;
const ACCOUNT: ConnectionView = {
  id: "conn-1",
  provider: "gmail",
  providerName: "Gmail",
  label: "ana@example.com",
  level: "draft",
  lapsed: false,
  connectedAt: NOW,
  backend: "native",
};

/** A chat that records what it's asked and answers as `script` says, once the frame went out. */
function scriptedChat(script: (sent: { readonly kind: string; readonly connectId: string }, hear: (event: AccountEvent) => void) => void) {
  const listeners = new Set<(event: AccountEvent) => void>();
  const sent: string[] = [];
  const hear = (event: AccountEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  const chat: ConnectChat = {
    takesAccounts: true,
    connectAccount: (connectId, provider, level, returnTo) => {
      sent.push(`connect ${provider} ${level} ${returnTo}`);
      queueMicrotask(() => script({ kind: "connect", connectId }, hear));
    },
    cancelConnect: (connectId) => {
      sent.push(`cancel ${connectId}`);
    },
    disconnectAccount: (connectId, connection) => {
      sent.push(`disconnect ${connection}`);
      queueMicrotask(() => script({ kind: "disconnect", connectId }, hear));
    },
    onAccounts: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { chat, sent, hear, listening: () => listeners.size };
}

function consent(connectId: string, url = GMAIL_URL): AccountEvent {
  const frame: AccountConsentFrame = { type: "account_consent", connectId, url, expires: NOW + 600_000 };
  return { kind: "account_consent", consent: frame };
}

function result(connectId: string, members: Omit<AccountResultFrame, "type" | "connectId">): AccountEvent {
  return { kind: "account_result", result: { type: "account_result", connectId, ...members } };
}

function device(accounts: readonly ConnectionView[] = [], epoch = true): ConnectDevice & { readonly reads: () => number } {
  let reads = 0;
  return {
    ensureEpoch: async () => epoch,
    list: async () => {
      reads += 1;
      return accounts;
    },
    reads: () => reads,
  };
}

/** A browser whose page the test drives: what it was shown, and whether it was closed. */
function browser(back: "returned" | "closed" | "unopened" | "never" = "returned") {
  const shown: string[] = [];
  let closed = 0;
  const pages: ConsentBrowser = {
    begin: () => ({
      show: (url) => {
        shown.push(url);
        return back === "never" ? new Promise(() => undefined) : Promise.resolve(back);
      },
      close: () => {
        closed += 1;
      },
    }),
  };
  return { pages, shown, closed: () => closed };
}

function core(
  chat: ConnectChat,
  pages: ConsentBrowser,
  connections: ConnectDevice = device(),
  graceMs = 50,
  consentPatienceMs?: number,
  quietMs?: number,
): ConnectCore {
  let next = 0;
  return new ConnectCore({
    chat,
    device: connections,
    browser: pages,
    callback: CALLBACK,
    returnTo: "web",
    newId: () => `id-${++next}`,
    now: () => NOW,
    graceMs,
    ...(consentPatienceMs === undefined ? {} : { consentPatienceMs }),
    ...(quietMs === undefined ? {} : { quietMs }),
  });
}

describe("a build with a scheme of its own", () => {
  /** A core whose page records the scheme it was told to wait for the return in. */
  const waitedBy = async (returnTo: "web" | "native", scheme: string | undefined) => {
    const waited: (string | undefined)[] = [];
    const { chat, sent } = scriptedChat(({ connectId }, hear) => {
      hear(consent(connectId));
      setTimeout(() => hear(result(connectId, { outcome: "connected", connection: "conn-1", level: "draft" })), 5);
    });
    const pages: ConsentBrowser = {
      begin: () => ({
        show: (_url, returnScheme) => {
          waited.push(returnScheme);
          return new Promise(() => undefined);
        },
        close: () => undefined,
      }),
    };
    const made = new ConnectCore({ chat, device: device(), browser: pages, callback: CALLBACK, returnTo, scheme, newId: () => "id-1", now: () => NOW });
    expect((await made.connect("gmail", "draft")).kind).toBe("connected");
    return { waited, sent };
  };

  it("waits for a phone's return in the build's own scheme, which its hello named, and asks as every build does", async () => {
    expect(await waitedBy("native", "sylo-staging")).toEqual({ waited: ["sylo-staging"], sent: ["connect gmail draft native"] });
  });

  it("waits in the app's own scheme when the build is the app itself, and never reads a scheme for the web", async () => {
    expect((await waitedBy("native", undefined)).waited).toEqual([undefined]);
    expect((await waitedBy("web", "sylo-staging")).waited).toEqual([undefined]);
  });
});

describe("connecting an account", () => {
  it("sends the request, opens the checked consent page, and ends connected, reading the accounts again", async () => {
    const { chat, sent } = scriptedChat(({ connectId }, hear) => {
      hear(consent(connectId));
      setTimeout(() => hear(result(connectId, { outcome: "connected", connection: "conn-1", level: "draft" })), 5);
    });
    const page = browser("never");
    const connections = device([ACCOUNT]);
    const connect = core(chat, page.pages, connections);
    const phases: (string | undefined)[] = [];
    connect.subscribe(() => phases.push(connect.getSnapshot().attempt?.phase));
    expect(await connect.connect("gmail", "draft")).toEqual({ kind: "connected", connection: "conn-1", level: "draft" });
    expect(sent).toEqual(["connect gmail draft web"]);
    expect(page.shown).toEqual([GMAIL_URL]);
    expect(page.closed()).toBe(1);
    expect([...new Set(phases)]).toEqual(["preparing", "consent", undefined]);
    expect(connect.getSnapshot()).toEqual({ attempt: undefined, accounts: [ACCOUNT], status: "ready", offered: undefined, preapprovals: [] });
    expect(connections.reads()).toBe(1);
  });

  it("never opens a consent page that sends the code anywhere but this build's edge, or another endpoint", async () => {
    for (const url of [GMAIL_URL.replace("edge.example.com", "evil.example.com"), GMAIL_URL.replace("accounts.google.com", "accounts.example.com")]) {
      const { chat } = scriptedChat(({ connectId }, hear) => hear(consent(connectId, url)));
      const page = browser();
      const outcome = await core(chat, page.pages).connect("gmail", "read");
      expect(outcome.kind).toBe("failed");
      expect(page.shown).toEqual([]);
      expect(page.closed()).toBe(1);
    }
  });

  it("ends declined, expired or failed as your Sylo's result says, before or after the page", async () => {
    const outcomes = [
      [{ outcome: "declined" }, { kind: "declined" }],
      [{ outcome: "expired" }, { kind: "expired" }],
      [
        { outcome: "failed", code: "unknown_provider" },
        { kind: "failed", code: "unknown_provider" },
      ],
    ] as const;
    for (const [members, outcome] of outcomes) {
      const { chat } = scriptedChat(({ connectId }, hear) => hear(result(connectId, members)));
      expect(await core(chat, browser().pages).connect("gmail", "read")).toEqual(outcome);
    }
    const { chat } = scriptedChat(({ connectId }, hear) => {
      hear(consent(connectId));
      setTimeout(() => hear(result(connectId, { outcome: "declined" })), 5);
    });
    expect(await core(chat, browser("returned").pages).connect("gmail", "read")).toEqual({ kind: "declined" });
  });

  it("counts a page closed with no result within the grace as cancelled, and stops listening", async () => {
    const { chat, listening } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const connect = core(chat, browser("closed").pages);
    expect(await connect.connect("gmail", "read")).toEqual({ kind: "cancelled" });
    expect(listening()).toBe(1);
  });

  it("connects one account at a time, and none without an epoch or a connection that takes accounts", async () => {
    const { chat } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const connect = core(chat, browser("never").pages);
    void connect.connect("gmail", "read");
    expect(await connect.connect("gmail", "act")).toEqual({ kind: "failed", code: "busy" });
    const noEpoch = core(scriptedChat(() => undefined).chat, browser().pages, device([], false));
    expect(await noEpoch.connect("gmail", "read")).toEqual({ kind: "failed", code: "no_current_epoch" });
    const closed = { ...scriptedChat(() => undefined).chat, takesAccounts: false };
    expect(await core(closed, browser().pages).connect("gmail", "read")).toEqual({ kind: "failed", code: "unavailable" });
  });
});

describe("a connection waiting on the provider's page", () => {
  /** Lets the chat, the timers and the core's own awaits run. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("ends at once, with no ten minutes of waiting, when the system could not open the browser", async () => {
    const { chat } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const page = browser("unopened");
    const connect = core(chat, page.pages);
    expect(await connect.connect("gmail", "read")).toEqual({ kind: "failed", code: "browser_unopened" });
    expect(page.shown).toEqual([GMAIL_URL]);
    expect(connect.getSnapshot().attempt).toBeUndefined();
  });

  it("ends expired once the page has been open for the patience with nothing back, and closes it", async () => {
    const { chat } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const page = browser("never");
    const connect = core(chat, page.pages, device(), 50, 30);
    const phases: (string | undefined)[] = [];
    connect.subscribe(() => phases.push(connect.getSnapshot().attempt?.phase));
    expect(await connect.connect("gmail", "read")).toEqual({ kind: "expired" });
    expect([...new Set(phases)]).toEqual(["preparing", "consent", undefined]);
    expect(page.closed()).toBe(1);
  });

  it("is ended cancelled by cancel(): the attempt is gone at once, its page closed, and nothing keeps listening", async () => {
    const { chat, listening } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const page = browser("never");
    const connect = core(chat, page.pages);
    const ended = connect.connect("gmail", "read");
    await settle();
    expect(connect.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "consent" });
    connect.cancel();
    expect(connect.getSnapshot().attempt).toBeUndefined();
    expect(page.closed()).toBe(1);
    expect(await ended).toEqual({ kind: "cancelled" });
    expect(listening()).toBe(1);
    connect.cancel();
    expect(page.closed()).toBe(1);
  });

  it("tells your Sylo to stop the flow when the person cancels, starts another, or closes the page and nothing comes back, and when it runs out of patience (an expired attempt is cancelled at the edge, so it never completes later)", async () => {
    // Cancel: the flow is named, once
    const first = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const connect = core(first.chat, browser("never").pages);
    const ended = connect.connect("gmail", "read");
    await settle();
    connect.cancel();
    connect.cancel();
    expect(await ended).toEqual({ kind: "cancelled" });
    expect(first.sent).toEqual(["connect gmail read web", "cancel id-1"]);
    // another connection started: the one it ended is stopped too
    const second = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const next = core(second.chat, browser("never").pages);
    const old = next.connect("gmail", "read");
    await settle();
    const newer = next.connect("gmail", "read");
    await settle();
    expect(await old).toEqual({ kind: "cancelled" });
    expect(second.sent).toEqual(["connect gmail read web", "cancel id-1", "connect gmail read web"]);
    next.cancel();
    await newer;
    // the page closed and nothing came back within the grace
    const closed = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    expect(await core(closed.chat, browser("closed").pages).connect("gmail", "read")).toEqual({ kind: "cancelled" });
    expect(closed.sent).toEqual(["connect gmail read web", "cancel id-1"]);
    // patience out with the page still open: the flow is stopped at the edge, so finishing at the provider later connects nothing
    const patient = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    expect(await core(patient.chat, browser("never").pages, device(), 50, 20).connect("gmail", "read")).toEqual({ kind: "expired" });
    expect(patient.sent).toEqual(["connect gmail read web", "cancel id-1"]);
    // the person came back through the return address and nothing finished before the flow lapsed: stopped too
    const lapsed = scriptedChat(({ connectId }, hear) =>
      hear({ kind: "account_consent", consent: { type: "account_consent", connectId, url: GMAIL_URL, expires: NOW } }),
    );
    expect(await core(lapsed.chat, browser("returned").pages).connect("gmail", "read")).toEqual({ kind: "expired" });
    expect(lapsed.sent).toEqual(["connect gmail read web", "cancel id-1"]);
    // the edge itself said the flow expired: it is over already, nothing more is sent
    const told = scriptedChat(({ connectId }, hear) => {
      hear(consent(connectId));
      setTimeout(() => hear(result(connectId, { outcome: "expired" })), 5);
    });
    expect(await core(told.chat, browser("never").pages).connect("gmail", "read")).toEqual({ kind: "expired" });
    expect(told.sent).toEqual(["connect gmail read web"]);
  });

  it("marks a wait quiet once nothing has come back for the quiet time, only while the provider's page is waited on, and never after it ends", async () => {
    const { chat, hear } = scriptedChat(({ connectId }, h) => h(consent(connectId)));
    const connect = core(chat, browser("never").pages, device(), 50, 5_000, 30);
    const ended = connect.connect("gmail", "read");
    await settle();
    expect(connect.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "consent" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(connect.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "consent", quiet: true });
    // a result still ends it as ever
    hear(result("id-1", { outcome: "connected", connection: "conn-1", level: "read" }));
    expect(await ended).toEqual({ kind: "connected", connection: "conn-1", level: "read" });
    expect(connect.getSnapshot().attempt).toBeUndefined();
    // cancelled before the quiet time: the timer is gone, nothing marks the next attempt
    const again = scriptedChat(({ connectId }, h) => h(consent(connectId)));
    const next = core(again.chat, browser("never").pages, device(), 50, 5_000, 30);
    const cut = next.connect("gmail", "read");
    await settle();
    next.cancel();
    expect(await cut).toEqual({ kind: "cancelled" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(next.getSnapshot().attempt).toBeUndefined();
    // a new attempt begins unmarked
    const fresh = next.connect("gmail", "read");
    await settle();
    expect(next.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "consent" });
    next.cancel();
    await fresh;
  });

  it("holds back no other connection: a new one ends it cancelled and goes ahead, closing the old page once", async () => {
    const { chat, sent } = scriptedChat(({ connectId }, hear) => hear(consent(connectId)));
    const page = browser("never");
    const connect = core(chat, page.pages);
    const first = connect.connect("gmail", "read");
    await settle();
    const second = connect.connect("gmail", "act");
    expect(connect.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "preparing" });
    expect(await first).toEqual({ kind: "cancelled" });
    await settle();
    // the old attempt's end must not clear the new one's
    expect(connect.getSnapshot().attempt).toEqual({ provider: "gmail", phase: "consent" });
    expect(sent).toEqual(["connect gmail read web", "cancel id-1", "connect gmail act web"]);
    expect(page.closed()).toBe(1);
    connect.cancel();
    expect(await second).toEqual({ kind: "cancelled" });
    expect(page.closed()).toBe(2);
  });

  it("holds the next connection back only while it is still getting ready", async () => {
    const { chat } = scriptedChat(() => undefined);
    const connect = core(chat, browser("never").pages);
    void connect.connect("gmail", "read");
    expect(connect.getSnapshot().attempt?.phase).toBe("preparing");
    expect(await connect.connect("outlook", "read")).toEqual({ kind: "failed", code: "busy" });
    // a cancel while getting ready ends it, and the epoch that finishes after sends nothing
    connect.cancel();
    expect(connect.getSnapshot().attempt).toBeUndefined();
  });

  it("sends nothing for an attempt cancelled before its epoch was ready", async () => {
    const { chat, sent } = scriptedChat(() => undefined);
    let ready: (ok: boolean) => void = () => undefined;
    const slow: ConnectDevice = { ensureEpoch: () => new Promise((resolve) => (ready = resolve)), list: async () => [] };
    const connect = core(chat, browser("never").pages, slow);
    const ended = connect.connect("gmail", "read");
    connect.cancel();
    ready(true);
    expect(await ended).toEqual({ kind: "cancelled" });
    await settle();
    expect(sent).toEqual([]);
  });

  it("still lists an account a cancelled attempt's page connected after all", async () => {
    const { chat, hear } = scriptedChat(({ connectId }, say) => say(consent(connectId)));
    const connections = device([ACCOUNT]);
    const connect = core(chat, browser("never").pages, connections);
    const ended = connect.connect("gmail", "read");
    await settle();
    connect.cancel();
    await ended;
    expect(connect.getSnapshot().accounts).toEqual([]);
    hear(result("id-1", { outcome: "connected", connection: "conn-1", level: "read" }));
    await settle();
    expect(connect.getSnapshot()).toMatchObject({ accounts: [ACCOUNT], status: "ready" });
    expect(connections.reads()).toBe(1);
  });
});

describe("removing an account", () => {
  it("sends disconnect_account and says how it ended", async () => {
    const { chat, sent } = scriptedChat(({ connectId }, hear) => hear(result(connectId, { outcome: "disconnected", connection: "conn-1" })));
    expect(await core(chat, browser().pages).disconnect("conn-1")).toEqual({ kind: "disconnected" });
    expect(sent).toEqual(["disconnect conn-1"]);
    const missing = scriptedChat(({ connectId }, hear) => hear(result(connectId, { outcome: "failed", code: "not_found" })));
    expect(await core(missing.chat, browser().pages).disconnect("conn-9")).toEqual({ kind: "failed", code: "not_found" });
  });
});

describe("the person's connections", () => {
  it("reads them, says when they can't be read, and reads again when another device connects one", async () => {
    const backend: { reachable: boolean } = { reachable: false };
    const connections: ConnectDevice = {
      ensureEpoch: async () => true,
      list: async () => {
        if (!backend.reachable) {
          throw new Error("offline");
        }
        return [ACCOUNT];
      },
    };
    const { chat, hear } = scriptedChat(() => undefined);
    const connect = core(chat, browser().pages, connections);
    expect(connect.getSnapshot().status).toBe("loading");
    await connect.refresh();
    expect(connect.getSnapshot().status).toBe("unavailable");
    backend.reachable = true;
    hear(result("elsewhere", { outcome: "connected", connection: "conn-1", level: "read" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(connect.getSnapshot()).toMatchObject({ accounts: [ACCOUNT], status: "ready" });
  });
});

describe("a connection whose connector this build lacks", () => {
  const unknown: ConnectionView = { ...ACCOUNT, id: "conn-9", provider: "notes-later", providerName: "notes-later" };
  const listed: ListedConnector[] = [
    { id: "gmail", offered: true, backend: "native", levels: ["read"], move: "off", name: "Mail from the server" },
    { id: "notes-later", offered: false, move: "off", name: "Notes Later" },
  ];

  it("is named as your Sylo's connectors frame names it, a known one keeps this build's name, and without a name the id stays", () => {
    expect(serverNamed([ACCOUNT, unknown], listed)).toEqual([ACCOUNT, { ...unknown, providerName: "Notes Later" }]);
    expect(serverNamed([ACCOUNT, unknown], [{ id: "notes-later", offered: false, move: "off" }])).toEqual([ACCOUNT, unknown]);
    expect(serverNamed([ACCOUNT, unknown], undefined)).toEqual([ACCOUNT, unknown]);
  });

  it("takes the name when the connections are read and when a later sync names it", async () => {
    const { chat, hear } = scriptedChat(() => undefined);
    const connect = core({ ...chat, connectors: [] }, browser().pages, device([ACCOUNT, unknown]));
    await connect.refresh();
    expect(connect.getSnapshot().accounts.map((account) => account.providerName)).toEqual(["Gmail", "notes-later"]);
    hear({ kind: "connectors", connectors: [...listed] });
    expect(connect.getSnapshot().accounts.map((account) => account.providerName)).toEqual(["Gmail", "Notes Later"]);
    const named = core({ ...chat, connectors: [...listed] }, browser().pages, device([unknown]));
    await named.refresh();
    expect(named.getSnapshot().accounts[0]?.providerName).toBe("Notes Later");
  });
});

describe("connecting through Composio", () => {
  const Link = "https://connect.composio.dev/link/ln_example123";

  it("opens the Connect Link of a connector this build lets connect through Composio, and nothing on another host", async () => {
    const { chat } = scriptedChat(({ connectId }, hear) => {
      hear(consent(connectId, Link));
      setTimeout(() => hear(result(connectId, { outcome: "connected", connection: "conn-2", level: "read" })), 5);
    });
    const page = browser("never");
    expect(await core(chat, page.pages).connect("gmail", "read")).toEqual({ kind: "connected", connection: "conn-2", level: "read" });
    expect(page.shown).toEqual([Link]);
    const elsewhere = scriptedChat(({ connectId }, hear) => hear(consent(connectId, Link.replace("composio.dev", "composio.example.com"))));
    const other = browser();
    expect(await core(elsewhere.chat, other.pages).connect("gmail", "read")).toEqual({ kind: "failed", code: "wrong_endpoint" });
    expect(other.shown).toEqual([]);
  });

  it("offers what your Sylo says each connector offers here, by this build's names, and follows a later sync", () => {
    const { chat, hear } = scriptedChat(() => undefined);
    const told: ConnectChat = {
      ...chat,
      connectors: [
        { id: "gmail", offered: true, backend: "composio", levels: ["read", "draft"], move: "off" },
        { id: "outlook", offered: false, move: "off" },
        { id: "not-in-this-build", offered: true, backend: "native", levels: ["read"], move: "off" },
      ],
    };
    const connect = core(told, browser().pages);
    expect(connect.getSnapshot().offered).toEqual([
      { id: "gmail", name: "Gmail", backend: "composio", levels: ["read", "draft"], namesComposio: true, moving: false },
    ]);
    hear({ kind: "connectors", connectors: [{ id: "outlook", offered: true, backend: "composio", levels: ["read"], move: "off" }] });
    expect(connect.getSnapshot().offered).toEqual([
      { id: "outlook", name: "Outlook", backend: "composio", levels: ["read"], namesComposio: true, moving: false },
    ]);
    expect(core(chat, browser().pages).getSnapshot().offered).toBeUndefined();
  });

  it("connects a lapsed connection again at its own level", async () => {
    const { chat, sent } = scriptedChat(({ connectId }, hear) => hear(result(connectId, { outcome: "failed", code: "unavailable" })));
    const lapsed: ConnectionView = { ...ACCOUNT, id: "conn-3", lapsed: true, backend: "composio" };
    const connect = core(chat, browser().pages, device([lapsed]));
    await connect.refresh();
    expect(await connect.reconnect("conn-3")).toEqual({ kind: "failed", code: "unavailable" });
    expect(sent).toEqual(["connect gmail draft web"]);
    expect(await connect.reconnect("conn-unknown")).toEqual({ kind: "failed", code: "not_found" });
  });
});

describe("changing an account's permissions", () => {
  const Permitted: ConnectionView = { ...ACCOUNT, offered: ["read", "draft", "act"], allow: ["read", "draft"], permissionsVersion: 2 };
  const Words = { prompt: "Confirm it’s you", label: (cls: string) => cls };

  /** A chat that takes permissions and answers each change as `answer` says. */
  function permissionsChat(answer: (requestId: string, allow: readonly string[], from: number, signed: boolean) => AccountEvent | undefined) {
    const listeners = new Set<(event: AccountEvent) => void>();
    const sent: { allow: readonly string[]; from: number; signed: boolean }[] = [];
    const wire: ({ action: string; approval: string } | undefined)[] = [];
    const chat: ConnectChat = {
      takesAccounts: true,
      takesPermissions: true,
      connectAccount: () => undefined,
      disconnectAccount: () => undefined,
      changePermissions: (requestId, _connection, allow, from, signed) => {
        sent.push({ allow, from, signed: signed !== undefined });
        wire.push(signed);
        const event = answer(requestId, allow, from, signed !== undefined);
        if (event !== undefined) {
          queueMicrotask(() => {
            for (const listener of [...listeners]) {
              listener(event);
            }
          });
        }
      },
      onAccounts: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return { chat, sent, wire };
  }

  function changed(requestId: string, allow: readonly ("read" | "draft" | "act")[], version: number): AccountEvent {
    return {
      kind: "permissions_result",
      result: { type: "permissions_result", requestId, connection: "conn-1", outcome: "changed", allow: [...allow], version },
    };
  }

  function signingDevice(signed: "ok" | "cancelled") {
    const asks: { wanted: readonly string[]; from: number; prompt: string }[] = [];
    const base = device([Permitted]);
    const connections: ConnectDevice = {
      ...base,
      signPermissions: async (ask) => {
        asks.push({ wanted: ask.wanted, from: ask.from, prompt: ask.prompt });
        return signed === "ok" ? { ok: true, action: "YWN0aW9u", approval: "YXBwcm92YWw" } : { ok: false, reason: "cancelled" };
      },
    };
    return { connections, asks };
  }

  it("turns a class off with no signature, from the version it read", async () => {
    const { chat, sent } = permissionsChat((requestId, allow) => changed(requestId, allow as ("read" | "draft")[], 3));
    const { connections, asks } = signingDevice("ok");
    const connect = core(chat, browser().pages, connections);
    await connect.refresh();
    expect(await connect.setPermissions("conn-1", ["draft"], Words)).toEqual({ kind: "changed", allow: ["draft"], version: 3 });
    expect(sent).toEqual([{ allow: ["draft"], from: 2, signed: false }]);
    expect(asks).toEqual([]);
  });

  it("signs a class turned on with this device's presence check before it sends, and sends nothing when the check is cancelled", async () => {
    const { chat, sent, wire } = permissionsChat((requestId, allow) => changed(requestId, allow as ("read" | "draft" | "act")[], 3));
    const signing = signingDevice("ok");
    const connect = core(chat, browser().pages, signing.connections);
    await connect.refresh();
    expect(await connect.setPermissions("conn-1", ["read", "draft", "act"], Words)).toMatchObject({ kind: "changed", version: 3 });
    expect(signing.asks).toEqual([{ wanted: ["read", "draft", "act"], from: 2, prompt: "Confirm it’s you" }]);
    expect(sent).toEqual([{ allow: ["read", "draft", "act"], from: 2, signed: true }]);
    // the chat's frame is strict: what it is handed carries the action and the approval and nothing of the signing result's own (`ok`)
    expect(wire).toEqual([{ action: "YWN0aW9u", approval: "YXBwcm92YWw" }]);

    const refused = signingDevice("cancelled");
    const again = core(chat, browser().pages, refused.connections);
    await again.refresh();
    expect(await again.setPermissions("conn-1", ["read", "draft", "act"], Words)).toEqual({ kind: "failed", code: "cancelled" });
    expect(sent).toHaveLength(1);
  });

  it("says your Sylo's code, and fails unavailable on a chat that takes no permissions", async () => {
    const { chat } = permissionsChat((requestId) => ({
      kind: "permissions_result",
      result: { type: "permissions_result", requestId, connection: "conn-1", outcome: "failed", code: "grant_lacks" },
    }));
    const signing = signingDevice("ok");
    const connect = core(chat, browser().pages, signing.connections);
    await connect.refresh();
    expect(await connect.setPermissions("conn-1", ["read", "draft", "act"], Words)).toEqual({ kind: "failed", code: "grant_lacks" });
    const older = core({ ...chat, takesPermissions: false }, browser().pages, signing.connections);
    await older.refresh();
    expect(await older.setPermissions("conn-1", ["draft"], Words)).toEqual({ kind: "failed", code: "unavailable" });
  });
});

describe("a connection's pre-approval", () => {
  const Sending: ConnectionView = { ...ACCOUNT, level: "act", offered: ["read", "draft", "act"], allow: ["read", "draft", "act"], permissionsVersion: 4 };
  const Id = "A".repeat(43);
  const Day = 86_400_000;
  const Hour = 3_600_000;

  /** A chat that takes pre-approvals, records what it's sent, and answers a set or a dismissal with `outcome`. */
  function preapprovalChat(outcome: "set" | "failed" = "set") {
    const listeners = new Set<(event: AccountEvent) => void>();
    const sent: string[] = [];
    const hear = (event: AccountEvent) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    };
    const answer = (requestId: string, connection: string, done: "set" | "dismissed") =>
      queueMicrotask(() =>
        hear({
          kind: "preapproval_result",
          result:
            outcome === "failed"
              ? { type: "preapproval_result", requestId, connection, outcome: "failed", code: "stale" }
              : { type: "preapproval_result", requestId, connection, outcome: done },
        }),
      );
    const chat: ConnectChat = {
      takesAccounts: true,
      takesPreapprovals: true,
      connectAccount: () => undefined,
      disconnectAccount: () => undefined,
      setPreapproval: (requestId, connection, preapproval) => {
        sent.push(`set ${connection} ${preapproval}`);
        answer(requestId, connection, "set");
      },
      renewPreapproval: (_requestId, connection, renewal) => {
        sent.push(`renew ${connection} ${renewal}`);
      },
      dismissPreapproval: (requestId, connection) => {
        sent.push(`dismiss ${connection}`);
        answer(requestId, connection, "dismissed");
      },
      onAccounts: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return { chat, sent, hear };
  }

  function signing(at: () => number) {
    const asks: string[] = [];
    const connections: ConnectDevice = {
      ...device([Sending]),
      signPreapproval: async (ask) => {
        asks.push(`sign ${ask.connection} perms ${ask.perms} ${ask.days} days ${ask.perDay} a day`);
        return { ok: true, preapproval: "cHJl" };
      },
      signPreapprovalRenewal: async (ask) => {
        asks.push(`renew ${ask.parent} until ${Math.min(at() + ask.period, ask.ceiling) - NOW}`);
        return { ok: true, renewal: "cmVu" };
      },
    };
    return { connections, asks };
  }

  it("is signed by the device for the version it read, the days and the cap picked, then sent; a dismissal signs nothing", async () => {
    const { chat, sent } = preapprovalChat();
    const { connections, asks } = signing(() => NOW);
    const connect = core(chat, browser().pages, connections);
    await connect.refresh();
    expect(await connect.setPreapproval("conn-1", { days: 3, perDay: 20 }, "Confirm it’s you")).toEqual({ kind: "done" });
    expect(asks).toEqual(["sign conn-1 perms 4 3 days 20 a day"]);
    expect(await connect.dismissPreapproval("conn-1")).toEqual({ kind: "done" });
    expect(sent).toEqual(["set conn-1 cHJl", "dismiss conn-1"]);
    expect(asks).toHaveLength(1);
  });

  it("says your Sylo's code for a set it refused", async () => {
    const { chat } = preapprovalChat("failed");
    const connect = core(chat, browser().pages, signing(() => NOW).connections);
    await connect.refresh();
    expect(await connect.setPreapproval("conn-1", { days: 1, perDay: 20 }, "Confirm it’s you")).toEqual({ kind: "failed", code: "stale" });
  });

  it("renews each one the server lists while its window holds, once an hour at most, only when it would end later, never past its ceiling", async () => {
    const { chat, sent, hear } = preapprovalChat();
    let now = NOW;
    const { connections, asks } = signing(() => now);
    const connect = new ConnectCore({
      chat,
      device: connections,
      browser: browser().pages,
      callback: CALLBACK,
      returnTo: "web",
      newId: () => "r",
      now: () => now,
    });
    const item = {
      connection: "conn-1",
      id: Id,
      perDay: 20,
      used: 0,
      perms: 4,
      first: NOW - Day,
      period: 3 * Day,
      ceiling: NOW + 29 * Day,
      exp: NOW + 2 * Day,
    };
    const listed = (items: readonly (typeof item)[]) => hear({ kind: "preapprovals", items });
    listed([item]);
    await Promise.resolve();
    await Promise.resolve();
    expect(connect.getSnapshot().preapprovals).toEqual([item]);
    expect(asks).toEqual([`renew ${Id} until ${3 * Day}`]);
    expect(sent).toEqual(["renew conn-1 cmVu"]);
    // within the hour, nothing more
    now = NOW + 10 * 60_000;
    listed([{ ...item, exp: NOW + 3 * Day }]);
    await Promise.resolve();
    expect(asks).toHaveLength(1);
    // an hour on, renewed again; near the ceiling, held to it
    now = NOW + 28 * Day;
    listed([{ ...item, exp: NOW + 28 * Day + Hour }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(asks.at(-1)).toBe(`renew ${Id} until ${29 * Day}`);
    // a window that ended, or a ceiling that passed, is never renewed
    const before = asks.length;
    now = NOW + 30 * Day;
    listed([{ ...item, exp: NOW + 29 * Day }]);
    await Promise.resolve();
    expect(asks).toHaveLength(before);
  });
});
