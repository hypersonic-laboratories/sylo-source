// The connect screens on a signed-in build: what the live source shows for each snapshot the connect core can give, and what it asks of the
// core. The core here is a stand-in whose snapshots and outcomes the test sets (./fake-core); the source and the words are the real ones.
import { PROVIDERS } from "@sylo/connectors/providers";
import { describe, expect, it, vi } from "vitest";

import { account, DEV_OFFERED, FakeConnectCore } from "./fake-core";
import { LiveConnectors, type Telling, tableProviders } from "./live";
import type { ConnectorsState } from "./source";
import { type AccountRowView, type ConnectRowView, connectorDetail, connectorsNote, connectorsSummary, connectorsView } from "./view";

const TABLE = tableProviders(PROVIDERS);
const YOU = account("conn-you", "gmail", "you@example.com", { level: "draft", connectedAt: 10 });
const WORK = account("conn-work", "gmail", "work@example.com", { level: "act", connectedAt: 20 });

function live(core: FakeConnectCore | undefined) {
  const told: Telling[] = [];
  const source = new LiveConnectors(core, TABLE, (telling) => told.push(telling));
  const changes = vi.fn();
  source.subscribe(changes);
  return { source, told, changes, view: () => connectorsView(source.getState()) };
}

const rows = (state: ConnectorsState) => {
  const view = connectorsView(state);
  return [...view.accounts, ...view.available.flatMap((s) => s.rows)];
};
const accounts = (state: ConnectorsState) => rows(state).filter((r): r is AccountRowView => r.kind === "account");
const provider = (state: ConnectorsState, id = "gmail") => rows(state).find((r): r is ConnectRowView => r.kind === "connect" && r.provider === id);
/** Lets the promises a connect or a disconnect settled run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("what a signed-in build can connect", () => {
  it("is this build's provider table and nothing else: Gmail, Google Calendar, Outlook and Notion with their levels, and no provider the sample shows", () => {
    expect(TABLE.map((p) => p.id)).toEqual([...PROVIDERS.keys()]);
    expect(TABLE).toEqual([
      { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"], revokes: true, mail: true, calendar: false, family: "google" },
      { id: "google-calendar", name: "Google Calendar", levels: ["read", "act"], revokes: true, mail: false, calendar: true, family: "google" },
      { id: "outlook", name: "Outlook", levels: ["read", "draft", "act"], revokes: false, mail: true, calendar: true },
      { id: "notion", name: "Notion", levels: ["read", "draft"], revokes: true, mail: false, calendar: false },
    ]);
    const { source } = live(new FakeConnectCore({ status: "ready" }));
    const all = rows(source.getState());
    expect(all.map((r) => r.key)).toEqual(["connect:gmail", "connect:outlook", "connect:google-calendar", "connect:notion"]);
    expect(JSON.stringify(connectorsView(source.getState()))).not.toMatch(/arbourstudio|sample/i);
  });

  it("offers only the levels a provider's row offers, and says whether a disconnect reaches the provider", () => {
    const table = new Map([
      ["notes", { id: "notes", name: "Notes", namespaces: ["notes"], scopes: { read: ["r"] } }],
      ["post", { id: "post", name: "Post", namespaces: ["mail"], revoke: "https://example.invalid/revoke", scopes: { read: ["r"], act: ["r", "s"] } }],
    ]);
    expect(tableProviders(table)).toEqual([
      { id: "notes", name: "Notes", levels: ["read"], revokes: false, mail: false, calendar: false },
      { id: "post", name: "Post", levels: ["read", "act"], revokes: true, mail: true, calendar: false },
    ]);
  });
});

describe("what your Sylo offers", () => {
  it("replaces this build's table once it says, in its order, with where new connections go and whose name the page shows", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, changes } = live(core);
    core.set({ offered: DEV_OFFERED });
    expect(changes).toHaveBeenCalled();
    const { providers } = source.getState();
    expect(providers.map((p) => p.id)).toEqual(DEV_OFFERED.map((c) => c.id));
    expect(providers.find((p) => p.id === "outlook")).toEqual({
      id: "outlook",
      name: "Outlook",
      levels: ["read", "draft", "act"],
      revokes: true,
      mail: true,
      calendar: true,
      backend: "composio",
      namesComposio: true,
    });
    expect(providers.find((p) => p.id === "github")).toMatchObject({ levels: ["read", "act"], mail: false, calendar: false });
    // the same offer gives the same list, so the screens don't redraw it for nothing
    core.set({ status: "ready" });
    expect(source.getState().providers).toBe(providers);
  });

  it("offers nothing when your Sylo offers nothing, and falls back to this build's table only while it hasn't said", () => {
    const core = new FakeConnectCore({ status: "ready", offered: [] });
    const { source } = live(core);
    expect(source.getState().providers).toEqual([]);
    core.set({ offered: undefined });
    expect(source.getState().providers).toBe(TABLE);
  });

  it("connects a lapsed account again as that account when asked at its own level, and as a new one at another", () => {
    const lapsed = account("conn-repos", "github", "you-example", { level: "act", lapsed: true, backend: "composio" });
    const core = new FakeConnectCore({ status: "ready", offered: DEV_OFFERED, accounts: [lapsed] });
    const { source } = live(core);
    source.connect("github", "act", 0, lapsed.id);
    expect(core.reconnects).toEqual([lapsed.id]);
    expect(core.connects).toEqual([{ provider: "github", level: "act" }]);
    core.endConnect({ kind: "declined" });
    source.connect("github", "read", 0, lapsed.id);
    expect(core.reconnects).toEqual([lapsed.id]);
    expect(core.connects.at(-1)).toEqual({ provider: "github", level: "read" });
  });
});

describe("the person's accounts, as the core read them", () => {
  it("says they are being read, and still offers each provider", () => {
    const { source, view } = live(new FakeConnectCore({ status: "loading" }));
    expect(view().notice).toEqual({ kind: "loading", text: "Reading your accounts…" });
    expect(provider(source.getState())).toMatchObject({ state: "idle", action: "Connect", title: "Gmail", line: "Gmail and Google Workspace" });
    expect(view().empty).toBe(false);
    expect(connectorsSummary(source.getState())).toBeUndefined();
  });

  it("says when they couldn't be read, keeps the ones last read, and reads again when asked", async () => {
    const core = new FakeConnectCore({ status: "unavailable", accounts: [YOU] });
    const { source, view } = live(core);
    expect(view().notice).toEqual({ kind: "unavailable", text: "Couldn’t read your accounts." });
    expect(accounts(source.getState()).map((r) => r.address)).toEqual(["you@example.com"]);
    await source.refresh();
    expect(core.refreshes).toBe(1);
    core.set({ status: "ready" });
    expect(view().notice).toBeUndefined();
  });

  it("says where accounts can't be connected yet, offers nothing to press, and asks nothing of a core that isn't there", async () => {
    const { source, view, told } = live(undefined);
    expect(view().notice).toEqual({ kind: "off", text: "Accounts can’t be connected from this device yet." });
    expect(provider(source.getState())).toMatchObject({ state: "waiting" });
    source.connect("gmail", "draft");
    source.disconnect("conn-you");
    await source.refresh();
    expect(source.getState().attempt).toBeUndefined();
    expect(told).toEqual([]);
  });

  it("with none connected, shows the provider alone and says nothing is connected", () => {
    const { source, view } = live(new FakeConnectCore({ status: "ready" }));
    expect(view().notice).toBeUndefined();
    expect(view().empty).toBe(true);
    expect(view().available.map((s) => s.title)).toEqual(["Email", "Calendar", "Notes and to-dos"]);
    expect(view().connected).toEqual([]);
    expect(connectorsSummary(source.getState())).toBe("None");
    expect(connectorsNote("Sylo", true)).toMatch(/^Sylo never sees your passwords/);
  });

  it("shows one Gmail account as its own row: the whole address, what it allows, and a way to disconnect", () => {
    const { source } = live(new FakeConnectCore({ status: "ready", accounts: [YOU] }));
    expect(accounts(source.getState())).toEqual([
      {
        kind: "account",
        key: "conn-you",
        id: "conn-you",
        provider: "gmail",
        name: "Gmail",
        address: "you@example.com",
        state: "connected",
        line: "Read and draft",
        tone: "secondary",
        reconnect: false,
        waiting: false,
        label: "Gmail, you@example.com, connected. Read and draft",
      },
    ]);
    // the provider says how many accounts it has, and its button is View, which opens them and a way to connect another
    expect(provider(source.getState())).toMatchObject({
      title: "Gmail",
      line: "1 account connected",
      label: "Gmail. 1 account connected",
      action: "View",
      count: 1,
      state: "idle",
    });
    expect(connectorsSummary(source.getState())).toBe("Gmail");
  });

  it("shows several accounts of one provider each on its own row, oldest first, each at its own level", () => {
    const { source } = live(
      new FakeConnectCore({ status: "ready", accounts: [WORK, YOU, account("conn-read", "gmail", "read@example.com", { level: "read", connectedAt: 30 })] }),
    );
    expect(accounts(source.getState()).map((r) => [r.address, r.line])).toEqual([
      ["you@example.com", "Read and draft"],
      ["work@example.com", "Read, draft and send"],
      ["read@example.com", "Read only"],
    ]);
    expect(rows(source.getState()).filter((r) => r.kind === "connect" && r.provider === "gmail")).toHaveLength(1);
    expect(provider(source.getState())).toMatchObject({ line: "3 accounts connected", action: "View", count: 3 });
    expect(connectorsSummary(source.getState())).toBe("Gmail");
  });

  it("says a lapsed account needs connecting again, and offers that", () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [{ ...YOU, lapsed: true }] });
    const { source } = live(core);
    expect(accounts(source.getState())[0]).toMatchObject({
      state: "lapsed",
      line: "Needs connecting again",
      tone: "danger",
      reconnect: true,
      waiting: false,
      label: "Gmail, you@example.com. Needs connecting again",
    });
    // one connection at a time: while another is under way, Connect again waits as the provider's row does
    source.connect("gmail", "draft");
    expect(accounts(source.getState())[0]).toMatchObject({ reconnect: true, waiting: true });
    core.endConnect({ kind: "declined" });
    expect(accounts(source.getState())[0]).toMatchObject({ reconnect: true, waiting: false });
  });

  it("lists an account whose provider this build doesn't have among the connected, to disconnect but not to connect", () => {
    const other = account("conn-post", "fastpost", "you@example.invalid", { level: "act", connectedAt: 5 });
    const { source, view } = live(
      new FakeConnectCore({
        status: "ready",
        accounts: [YOU, other, { ...other, id: "conn-old", label: "old@example.invalid", lapsed: true, connectedAt: 6 }],
      }),
    );
    expect(view().available.map((s) => [s.title, s.rows.map((r) => r.key)])).toEqual([
      ["Email", ["connect:gmail", "connect:outlook"]],
      ["Calendar", ["connect:google-calendar"]],
      ["Notes and to-dos", ["connect:notion"]],
    ]);
    // the Connected tab has a row for it too, saying its accounts, with View to disconnect them
    expect(view().connected.map((r) => [r.key, r.line, r.action])).toEqual([
      ["connect:gmail", "1 account connected", "View"],
      ["connect:fastpost", "1 account connected, 1 needs connecting again", "View"],
    ]);
    expect(view().accounts.map((r) => r.id)).toEqual(["conn-you", "conn-post", "conn-old"]);
    const [kept, lapsed] = accounts(source.getState()).filter((r) => r.provider === "fastpost");
    // nothing is said of sending for a provider this build knows nothing about
    expect(kept).toMatchObject({ name: "fastpost", state: "connected", line: "Read and write" });
    expect(lapsed).toMatchObject({ state: "lapsed", reconnect: false, line: "Needs connecting again, which this version of the app can’t do" });
    expect(rows(source.getState()).some((r) => r.kind === "connect" && r.provider === "fastpost")).toBe(false);
  });
});

describe("connecting", () => {
  it("asks the core in the same call, at the level chosen, and says each phase on the provider's row", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, changes, view } = live(core);
    source.connect("gmail", "act");
    // before anything waits: the core readies the sign-in window inside the press
    expect(core.connects).toEqual([{ provider: "gmail", level: "act" }]);
    expect(changes).toHaveBeenCalled();
    expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Getting ready…", label: "Gmail. Getting ready…" });
    core.phase("consent");
    expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Waiting for you on Google’s page…" });
    expect(view().live).toBe("Gmail. Waiting for you on Google’s page…");
    core.phase("connecting");
    expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Connecting…" });
  });

  it("starts one at a time: a second press while one is under way asks the core for nothing", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    const asked = vi.spyOn(core, "connect");
    source.connect("gmail", "draft");
    source.connect("gmail", "act");
    expect(asked).toHaveBeenCalledTimes(1);
    expect(core.connects).toEqual([{ provider: "gmail", level: "draft" }]);
  });

  it("a connection waiting on the provider's page holds nothing back: its row offers Cancel and every other Connect stays pressable", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    source.connect("notion", "read");
    // getting ready: nothing else starts, and nothing can be cancelled yet by the row
    expect(provider(source.getState(), "notion")).toMatchObject({ state: "busy", cancel: false });
    expect(provider(source.getState(), "gmail")).toMatchObject({ state: "waiting" });
    core.phase("consent");
    expect(provider(source.getState(), "notion")).toMatchObject({ state: "busy", cancel: true, line: "Waiting for you on Notion’s page…" });
    expect(provider(source.getState(), "gmail")).toMatchObject({ state: "idle", action: "Connect" });
    expect(provider(source.getState(), "outlook")).toMatchObject({ state: "idle", action: "Connect" });
  });

  it("after about a minute with nothing back the waiting row says the page may be closed, offers Cancel and Connect again, and goes back when the person is back", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, view } = live(core);
    source.connect("gmail", "read");
    core.phase("consent");
    expect(provider(source.getState())).toMatchObject({ cancel: true, again: false, line: "Waiting for you on Google’s page…" });
    core.quiet();
    const quiet = "You may have closed the page. Cancel, or connect again.";
    expect(provider(source.getState())).toMatchObject({ state: "busy", cancel: true, again: true, line: quiet, lineKey: "consent:quiet" });
    expect(view().live).toBe(`Gmail. ${quiet}`);
    expect(connectorDetail(source.getState(), "gmail").add).toMatchObject({ state: "busy", cancel: true, again: true, note: quiet });
    // another provider's row is untouched, and the person back from the page is no longer quiet
    expect(provider(source.getState(), "outlook")).toMatchObject({ again: false });
    core.phase("connecting");
    expect(provider(source.getState())).toMatchObject({ again: false, line: "Connecting…" });
  });

  it("another Connect while one waits ends it and goes ahead, and the one put aside says nothing", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    source.connect("gmail", "draft");
    core.phase("consent");
    source.connect("outlook", "read");
    expect(core.connects).toEqual([
      { provider: "gmail", level: "draft" },
      { provider: "outlook", level: "read" },
    ]);
    expect(core.cancels).toBe(1);
    await settled();
    expect(told).toEqual([]);
    expect(provider(source.getState(), "outlook")).toMatchObject({ state: "busy" });
    expect(provider(source.getState(), "gmail")).toMatchObject({ line: expect.not.stringMatching(/took too long|Nothing was connected/) });
  });

  it("cancel() ends the one waiting, says nothing was connected, and frees every row", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    source.connect("notion", "read");
    core.phase("consent");
    source.cancel();
    await settled();
    expect(core.cancels).toBe(1);
    expect(told).toEqual([{ words: "Nothing was connected.", tone: "plain" }]);
    expect(source.getState().attempt).toBeUndefined();
    expect(provider(source.getState(), "notion")).toMatchObject({ state: "idle", line: "Nothing was connected." });
    source.cancel();
    expect(core.cancels).toBe(1);
  });

  it("a connection held back for a sheet to go down is cancelled by cancel() without ever starting", () => {
    vi.useFakeTimers();
    try {
      const core = new FakeConnectCore({ status: "ready" });
      const { source } = live(core);
      source.connect("gmail", "read", 500);
      expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Getting ready…" });
      source.cancel();
      vi.advanceTimersByTime(1000);
      expect(core.connects).toEqual([]);
      expect(source.getState().attempt).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("an end because no browser could be opened is said at once, with Try again", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    source.connect("notion", "read");
    core.endConnect({ kind: "failed", code: "browser_unopened" });
    await settled();
    expect(told).toEqual([{ words: "Couldn’t open your browser. Try again.", tone: "bad" }]);
    expect(provider(source.getState(), "notion")).toMatchObject({
      state: "idle",
      action: "Try again",
      line: "Couldn’t open your browser. Try again.",
      tone: "danger",
    });
  });

  it("connected: tells it, and the account's own row is the news once it is read", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    source.connect("gmail", "draft");
    // your Sylo answered before the list was read again
    core.endConnect({ kind: "connected", connection: "conn-you", level: "draft" });
    await settled();
    expect(told).toEqual([{ words: "Gmail connected.", tone: "good" }]);
    expect(provider(source.getState())).toMatchObject({ state: "idle", line: "Connected.", action: "Connect" });
    core.set({ accounts: [YOU] });
    expect(accounts(source.getState()).map((r) => r.address)).toEqual(["you@example.com"]);
    expect(provider(source.getState())).toMatchObject({ title: "Gmail", line: "1 account connected", action: "View" });
  });

  it("connected with less than was chosen: the account shows what was allowed, and the connector's detail says less was", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    source.connect("gmail", "act");
    core.endConnect({ kind: "connected", connection: "conn-you", level: "read" }, [{ ...YOU, level: "read" }]);
    await settled();
    expect(accounts(source.getState())[0]).toMatchObject({ line: "Read only" });
    expect(provider(source.getState())).toMatchObject({ line: "1 account connected", action: "View" });
    expect(connectorDetail(source.getState(), "gmail").add).toMatchObject({ note: "Connected. Google’s page allowed less than you chose.", tone: "secondary" });
  });

  it.each([
    [{ kind: "declined" }, "Nothing was connected.", "secondary", "Connect", { words: "Nothing was connected.", tone: "plain" }],
    [{ kind: "cancelled" }, "Nothing was connected.", "secondary", "Connect", { words: "Nothing was connected.", tone: "plain" }],
    [
      { kind: "expired" },
      "That took too long, so nothing was connected.",
      "secondary",
      "Try again",
      { words: "That took too long, so nothing was connected.", tone: "plain" },
    ],
    [
      { kind: "failed", code: "unavailable" },
      "Couldn’t connect. Try again.",
      "danger",
      "Try again",
      { words: "Couldn’t connect Gmail. Try again.", tone: "bad" },
    ],
    [
      { kind: "failed", code: "exchange_failed" },
      "Couldn’t connect. Try again.",
      "danger",
      "Try again",
      { words: "Couldn’t connect Gmail. Try again.", tone: "bad" },
    ],
    [
      { kind: "failed", code: "scopes_missing" },
      "Nothing was connected: reading wasn’t allowed on Google’s page.",
      "danger",
      "Try again",
      { words: "Nothing was connected: reading wasn’t allowed on Google’s page.", tone: "bad" },
    ],
    [
      { kind: "failed", code: "wrong_redirect" },
      "The sign-in link didn’t pass this app’s check, so it wasn’t opened.",
      "danger",
      "Try again",
      { words: "The sign-in link didn’t pass this app’s check, so it wasn’t opened.", tone: "bad" },
    ],
    [
      { kind: "failed", code: "wrong_endpoint" },
      "The sign-in link didn’t pass this app’s check, so it wasn’t opened.",
      "danger",
      "Try again",
      { words: "The sign-in link didn’t pass this app’s check, so it wasn’t opened.", tone: "bad" },
    ],
  ] as const)("%j is said on the provider's row, and nothing is listed", async (outcome, line, tone, action, telling) => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told, view } = live(core);
    source.connect("gmail", "draft");
    core.endConnect(outcome);
    await settled();
    expect(provider(source.getState())).toMatchObject({ state: "idle", line, tone, action, label: `Gmail. ${line}` });
    expect(accounts(source.getState())).toEqual([]);
    expect(told).toEqual([telling]);
    expect(view().live).toBe(telling.words);
    // the next try clears it
    source.connect("gmail", "draft");
    expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Getting ready…" });
  });

  it('a connection made here stops being the news once its account has gone: no "Connected." beside an account that isn\'t', async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    source.connect("gmail", "draft");
    core.endConnect({ kind: "connected", connection: "conn-you", level: "draft" }, [YOU]);
    await settled();
    expect(provider(source.getState())).toMatchObject({ title: "Gmail", line: "1 account connected", action: "View" });
    // disconnected here
    source.disconnect("conn-you");
    core.endDisconnect("conn-you", { kind: "disconnected" });
    await settled();
    expect(accounts(source.getState())).toEqual([]);
    expect(provider(source.getState())).toMatchObject({
      title: "Gmail",
      line: "Gmail and Google Workspace",
      label: "Connect Gmail, Gmail and Google Workspace",
    });
    expect(JSON.stringify(rows(source.getState()))).not.toContain("Connected");
  });

  it("nor when it was allowed less than chosen, or was removed on another device", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    source.connect("gmail", "act");
    core.endConnect({ kind: "connected", connection: "conn-you", level: "read" }, [{ ...YOU, level: "read" }]);
    await settled();
    expect(connectorDetail(source.getState(), "gmail").add).toMatchObject({ note: "Connected. Google’s page allowed less than you chose." });
    core.set({ accounts: [] });
    expect(provider(source.getState())).toMatchObject({ line: "Gmail and Google Workspace" });
    // and it doesn't come back with a later read
    core.set({ accounts: [] });
    expect(JSON.stringify(rows(source.getState()))).not.toContain("Connected");
  });

  it("says a core that threw couldn't connect, instead of saying nothing", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    core.connect = () => Promise.reject(new Error("no window"));
    source.connect("gmail", "draft");
    await settled();
    expect(told).toEqual([{ words: "Couldn’t connect Gmail. Try again.", tone: "bad" }]);
    expect(provider(source.getState())).toMatchObject({ line: "Couldn’t connect. Try again.", action: "Try again" });
  });

  it("says nothing of an end that isn't its own: the core was already connecting", async () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source, told } = live(core);
    core.connect = () => Promise.resolve({ kind: "failed", code: "busy" });
    source.connect("gmail", "draft");
    await settled();
    expect(told).toEqual([]);
    expect(source.getState().ended).toBeUndefined();
  });
});

describe("connecting from a sheet that has to go down first (a phone)", () => {
  const WAIT = 500;

  it("holds the connection, shows it as getting ready at once, and asks the core once the wait is over, at the level and provider chosen", () => {
    vi.useFakeTimers();
    try {
      const core = new FakeConnectCore({ status: "ready", accounts: [{ ...YOU, lapsed: true }] });
      const { source, changes, view } = live(core);
      source.connect("gmail", "act", WAIT);
      expect(core.connects).toEqual([]);
      expect(changes).toHaveBeenCalled();
      // under way as far as the page can tell: the provider's row is busy, and Connect again waits
      expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Getting ready…" });
      expect(accounts(source.getState())[0]).toMatchObject({ reconnect: true, waiting: true });
      expect(view().live).toBe("Gmail. Getting ready…");
      vi.advanceTimersByTime(WAIT - 1);
      expect(core.connects).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(core.connects).toEqual([{ provider: "gmail", level: "act" }]);
      expect(provider(source.getState())).toMatchObject({ state: "busy", line: "Getting ready…" });
      vi.advanceTimersByTime(10 * WAIT);
      expect(core.connects).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts one, whatever is pressed during the wait: a second sheet's Continue, at once or held, asks the core for nothing", () => {
    vi.useFakeTimers();
    try {
      const core = new FakeConnectCore({ status: "ready" });
      const { source } = live(core);
      source.connect("gmail", "read", WAIT);
      source.connect("gmail", "act", WAIT);
      source.connect("gmail", "act");
      expect(core.connects).toEqual([]);
      vi.advanceTimersByTime(5 * WAIT);
      expect(core.connects).toEqual([{ provider: "gmail", level: "read" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts nothing when nobody is watching any more: no sign-in page rises over another screen", () => {
    vi.useFakeTimers();
    try {
      const core = new FakeConnectCore({ status: "ready" });
      const source = new LiveConnectors(core, TABLE);
      const stop = source.subscribe(() => {});
      source.connect("gmail", "draft", WAIT);
      expect(provider(source.getState())).toMatchObject({ state: "busy" });
      // Settings was closed during the wait
      stop();
      vi.advanceTimersByTime(5 * WAIT);
      expect(core.connects).toEqual([]);
      // and nothing is left looking under way
      expect(source.getState().attempt).toBeUndefined();
      expect(provider(source.getState())).toMatchObject({ state: "idle", action: "Connect" });
      // the next press connects as usual
      source.subscribe(() => {});
      source.connect("gmail", "draft");
      expect(core.connects).toEqual([{ provider: "gmail", level: "draft" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without a wait, nothing is held: the core is asked in the same call", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const { source } = live(core);
    source.connect("gmail", "draft", 0);
    expect(core.connects).toEqual([{ provider: "gmail", level: "draft" }]);
  });
});

describe("disconnecting", () => {
  it("asks the core once, says so on the account's row, and the account is gone when your Sylo says it is", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU, WORK] });
    const { source, told, view } = live(core);
    source.disconnect("conn-you");
    source.disconnect("conn-you");
    expect(core.disconnects).toEqual(["conn-you"]);
    expect(accounts(source.getState())[0]).toMatchObject({ state: "removing", line: "Disconnecting…", label: "Gmail, you@example.com. Disconnecting" });
    expect(view().live).toBe("Disconnecting Gmail…");
    // the other account is untouched
    expect(accounts(source.getState())[1]).toMatchObject({ state: "connected", address: "work@example.com" });
    core.endDisconnect("conn-you", { kind: "disconnected" });
    await settled();
    // gone at once, though the core's list still names it until it is read again
    expect(core.getSnapshot().accounts.map((a) => a.id)).toContain("conn-you");
    expect(accounts(source.getState()).map((r) => r.address)).toEqual(["work@example.com"]);
    expect(told).toEqual([{ words: "Gmail disconnected.", tone: "plain" }]);
    expect(view().live).toBe("Gmail disconnected.");
    expect(core.refreshes).toBe(1);
  });

  it("when your Sylo refused it, the account stays and its row says so, until it is tried again", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source, told, view } = live(core);
    source.disconnect("conn-you");
    core.endDisconnect("conn-you", { kind: "failed", code: "declined" });
    await settled();
    expect(accounts(source.getState())[0]).toMatchObject({
      state: "connected",
      line: "Couldn’t disconnect. Try again.",
      tone: "danger",
      label: "Gmail, you@example.com, connected. Couldn’t disconnect. Try again.",
    });
    expect(told).toEqual([{ words: "Couldn’t disconnect Gmail. Try again.", tone: "bad" }]);
    expect(view().live).toBe("Couldn’t disconnect Gmail. Try again.");
    // nothing was removed, so there is nothing new to read
    expect(core.refreshes).toBe(0);
    source.disconnect("conn-you");
    expect(core.disconnects).toEqual(["conn-you", "conn-you"]);
    expect(accounts(source.getState())[0]).toMatchObject({ state: "removing" });
  });

  it("when no answer came, it says only that: the removal may still land, so the account is called neither connected nor gone", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU, WORK] });
    const { source, told, view } = live(core);
    source.disconnect("conn-you");
    // the core's word for a request that couldn't be sent, and for one your Sylo didn't answer in time
    core.endDisconnect("conn-you", { kind: "failed", code: "unavailable" });
    await settled();
    const row = accounts(source.getState())[0];
    expect(row).toMatchObject({ state: "unsure", line: "Couldn’t confirm it was disconnected. Try again.", tone: "danger" });
    expect(row?.label).toBe("Gmail, you@example.com. Couldn’t confirm it was disconnected. Try again.");
    expect(row?.label).not.toMatch(/, connected|Couldn’t disconnect/);
    expect(told).toEqual([{ words: "Couldn’t confirm Gmail was disconnected. Try again.", tone: "bad" }]);
    expect(view().live).toBe("Couldn’t confirm Gmail was disconnected. Try again.");
    // the list is read again, in case the removal landed
    expect(core.refreshes).toBe(1);
    // it did, later: the row goes, and the line that said it wasn't confirmed goes with it
    core.set({ accounts: [WORK] });
    expect(accounts(source.getState()).map((r) => r.address)).toEqual(["work@example.com"]);
    expect(view().live).toBe("");
  });

  it("when the core's own promise fails, the row stops spinning and says it wasn't confirmed", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source } = live(core);
    core.disconnect = () => Promise.reject(new Error("the chat went away"));
    source.disconnect("conn-you");
    expect(accounts(source.getState())[0]).toMatchObject({ state: "removing" });
    await settled();
    expect(accounts(source.getState())[0]).toMatchObject({ state: "unsure" });
  });

  it("an account your Sylo says it doesn't have is gone once the person's records, read again, agree", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU, WORK] });
    const { source, told } = live(core);
    // another device removed it; this device's list was read before that
    core.onRefresh = async () => core.set({ status: "ready", accounts: [WORK] });
    source.disconnect("conn-you");
    core.endDisconnect("conn-you", { kind: "failed", code: "not_found" });
    await settled();
    expect(accounts(source.getState()).map((r) => r.address)).toEqual(["work@example.com"]);
    expect(told).toEqual([{ words: "Gmail disconnected.", tone: "plain" }]);
  });

  it("is not called disconnected on your Sylo's `not_found` alone: records that still list it say it wasn't", async () => {
    // a Sylo that couldn't read the person's records answers `not_found` too, and the account's access is still kept
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source, told, view } = live(core);
    source.disconnect("conn-you");
    core.endDisconnect("conn-you", { kind: "failed", code: "not_found" });
    await settled();
    expect(core.refreshes).toBe(1);
    expect(accounts(source.getState())[0]).toMatchObject({ state: "connected", address: "you@example.com", line: "Couldn’t disconnect. Try again." });
    expect(told).toEqual([{ words: "Couldn’t disconnect Gmail. Try again.", tone: "bad" }]);
    expect(view().live).not.toMatch(/disconnected\./);
  });

  it("and when the records can't be read either, it says only that it wasn't confirmed", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source, told } = live(core);
    core.onRefresh = async () => core.set({ status: "unavailable" });
    source.disconnect("conn-you");
    core.endDisconnect("conn-you", { kind: "failed", code: "not_found" });
    await settled();
    expect(accounts(source.getState())[0]).toMatchObject({ state: "unsure" });
    expect(told).toEqual([{ words: "Couldn’t confirm Gmail was disconnected. Try again.", tone: "bad" }]);
  });

  it("the live line says the latest thing only: a disconnect after a connection is not told as that connection again", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [WORK] });
    const { source, view } = live(core);
    source.connect("gmail", "draft");
    core.endConnect({ kind: "connected", connection: "conn-you", level: "draft" }, [WORK, YOU]);
    await settled();
    expect(view().live).toBe("Gmail connected.");
    source.disconnect("conn-work");
    expect(view().live).toBe("Disconnecting Gmail…");
    core.endDisconnect("conn-work", { kind: "disconnected" });
    await settled();
    expect(view().live).toBe("Gmail disconnected.");
    // and a new connection clears it
    source.connect("gmail", "draft");
    expect(view().live).toBe("Gmail. Getting ready…");
  });

  it("a disconnect under way never leaves the last connection's words on the live line, even if the account goes elsewhere first", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [WORK] });
    const { source, view } = live(core);
    source.connect("gmail", "draft");
    core.endConnect({ kind: "connected", connection: "conn-you", level: "draft" }, [WORK, YOU]);
    await settled();
    source.disconnect("conn-work");
    // another device removed it before your Sylo answered this one
    core.set({ accounts: [YOU] });
    expect(view().live).toBe("");
  });

  it("leaves how the last connection ended on its connector's detail: a disconnect is not a new try", async () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [WORK] });
    const { source } = live(core);
    source.connect("gmail", "draft");
    core.endConnect({ kind: "failed", code: "exchange_failed" });
    await settled();
    source.disconnect("conn-work");
    // the row says its accounts; the button that failed says so, and offers Try again
    expect(provider(source.getState())).toMatchObject({ line: "1 account connected", action: "View" });
    expect(connectorDetail(source.getState(), "gmail").add).toMatchObject({ label: "Try again", note: "Couldn’t connect. Try again." });
    core.endDisconnect("conn-work", { kind: "disconnected" });
    await settled();
    expect(provider(source.getState())).toMatchObject({ line: "Couldn’t connect. Try again.", action: "Try again" });
  });

  it("asks nothing for an account that isn't the person's", () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source } = live(core);
    source.disconnect("conn-someone-else");
    expect(core.disconnects).toEqual([]);
  });

  it("never disconnects by itself: reading, connecting and every snapshot leave the core's disconnect uncalled", async () => {
    const core = new FakeConnectCore({ status: "loading" });
    const { source } = live(core);
    core.set({ status: "ready", accounts: [YOU, { ...WORK, lapsed: true }] });
    source.connect("gmail", "draft");
    core.endConnect({ kind: "declined" });
    await settled();
    await source.refresh();
    core.set({ status: "unavailable" });
    connectorsView(source.getState());
    expect(core.disconnects).toEqual([]);
  });
});

describe("the source as a store", () => {
  it("gives the same state until something changes, and a new one when the core or a disconnect does", () => {
    const core = new FakeConnectCore({ status: "ready", accounts: [YOU] });
    const { source, changes } = live(core);
    const first = source.getState();
    expect(source.getState()).toBe(first);
    core.set({ status: "unavailable" });
    expect(changes).toHaveBeenCalledTimes(1);
    expect(source.getState()).not.toBe(first);
    expect(source.getState().status).toBe("unavailable");
  });

  it("hears the core only while a screen is watching", () => {
    const core = new FakeConnectCore({ status: "ready" });
    const source = new LiveConnectors(core, TABLE);
    expect(core.listeners).toBe(0);
    const stop = source.subscribe(() => {});
    const stopOther = source.subscribe(() => {});
    expect(core.listeners).toBe(1);
    stop();
    expect(core.listeners).toBe(1);
    stopOther();
    expect(core.listeners).toBe(0);
    // and still reads the core's latest when asked
    core.set({ accounts: [YOU] });
    expect(source.getState().accounts).toHaveLength(1);
  });
});
