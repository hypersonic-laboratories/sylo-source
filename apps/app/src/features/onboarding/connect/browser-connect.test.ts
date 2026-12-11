// A browser's connect screens: the held accounts listed, Connect pressable at Read only, and the words for a connection that takes a while.
import { PROVIDERS } from "@sylo/connectors/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heldView } from "@/core/connect/companion-connections";
import { mailboxOf } from "../../chat/onboarding/view";
import { account, DEV_OFFERED, FakeConnectCore } from "./fake-core";
import { LiveConnectors, tableProviders } from "./live";
import { connectorDetail, connectorsNote, connectorsView, connectWords, heldLine, phaseWords } from "./view";

const TABLE = tableProviders(PROVIDERS);
const MAIL = heldView({ id: "h-1", connector: "gmail", backend: "native", lapsed: false }, 0);
const LAPSED = heldView({ id: "h-2", connector: "notion", backend: "composio", lapsed: true }, 1);

function browser(core: FakeConnectCore) {
  const source = new LiveConnectors(core, TABLE);
  source.subscribe(() => undefined);
  return source;
}

describe("a browser's connected accounts", () => {
  it("lists each with its connector and says it is changed on a phone or the desktop app, with no command to press", () => {
    const source = browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [MAIL, LAPSED], offered: DEV_OFFERED }));
    const view = connectorsView(source.getState());
    expect(view.accounts.map(({ name, address, state, line, held, reconnect }) => ({ name, address, state, line, held, reconnect }))).toEqual([
      { name: "Gmail", address: "Account", state: "connected", line: heldLine(), held: true, reconnect: false },
      { name: "Notion", address: "Account", state: "lapsed", line: "Needs connecting again. Remove it on your phone or desktop", held: true, reconnect: false },
    ]);
    expect(view.connected.map((row) => row.provider)).toEqual(["gmail", "notion"]);
    expect(view.empty).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/@/);
  });

  it("offers Connect on every provider, not held back for there being no key here", () => {
    const source = browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [MAIL], offered: DEV_OFFERED }));
    const view = connectorsView(source.getState());
    expect(view.notice).toBeUndefined();
    const rows = view.available.flatMap((group) => group.rows);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.filter((row) => row.state === "waiting")).toEqual([]);
    expect(rows.find((row) => row.provider === "slack")).toMatchObject({ action: "Connect", state: "idle" });
  });

  it("offers Read alone, whatever levels the connector has, and leaves out a connector with no Read", () => {
    const source = browser(new FakeConnectCore({ status: "ready", companion: true, offered: DEV_OFFERED }));
    const providers = source.getState().providers;
    expect(providers.length).toBeGreaterThan(5);
    expect(providers.every((provider) => provider.levels.length === 1 && provider.levels[0] === "read")).toBe(true);
    const device = new LiveConnectors(new FakeConnectCore({ status: "ready", offered: DEV_OFFERED }), TABLE);
    device.subscribe(() => undefined);
    expect(device.getState().providers.some((provider) => provider.levels.length > 1)).toBe(true);
  });

  it("says on the connect sheet that a browser can only read, and not on a device's", () => {
    const gmail = browser(new FakeConnectCore({ status: "ready", companion: true, offered: DEV_OFFERED }))
      .getState()
      .providers.find((p) => p.id === "gmail");
    expect(gmail).toBeDefined();
    if (gmail === undefined) return;
    expect(connectWords(gmail, "Sylo", undefined, true).small).toContain(
      "From a browser Sylo can only read. To let it do more, raise it on your phone or desktop.",
    );
    expect(connectWords(gmail, "Sylo").small).not.toContain("From a browser");
  });

  it("tells Chat's Connect card whether a mailbox is held, from the accounts your Sylo lists for the browser", () => {
    expect(mailboxOf(browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [MAIL], offered: DEV_OFFERED })).getState())).toBe("held");
    expect(mailboxOf(browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [LAPSED], offered: DEV_OFFERED })).getState())).toBe("none");
  });

  it("never asks the core to remove a listed account, and shows no permissions for it", () => {
    const core = new FakeConnectCore({ status: "ready", companion: true, accounts: [MAIL] });
    const source = browser(core);
    source.disconnect(MAIL.id);
    expect(core.disconnects).toEqual([]);
    expect(source.getState().removals).toEqual({});
  });

  it("says in the page's note that changing and removing are for a phone or the desktop app", () => {
    expect(connectorsNote("Your Sylo", false, true)).toContain("on your phone or desktop");
    expect(connectorsNote("Your Sylo", false)).toContain("disconnect it here");
    expect(connectorsNote("Your Sylo", true, true)).toBe(connectorsNote("Your Sylo", true));
  });

  it("gives a connector with a listed, working account the detail with its accounts and no way to connect it again from a browser, which reads and changes nothing the person already allowed", () => {
    const source = browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [MAIL], offered: DEV_OFFERED }));
    const detail = connectorDetail(source.getState(), "gmail");
    expect(detail.accounts.map((row) => row.held)).toEqual([true]);
    expect(detail.add).toBeUndefined();
    // with none listed it connects the first
    const none = browser(new FakeConnectCore({ status: "ready", companion: true, accounts: [], offered: DEV_OFFERED }));
    expect(connectorDetail(none.getState(), "gmail").add).toMatchObject({ label: "Connect Gmail", state: "idle" });
  });
});

describe("a browser's connection that waits", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("says it is still connecting only once finishing has taken a while", () => {
    const core = new FakeConnectCore({ status: "ready", companion: true, offered: DEV_OFFERED });
    const source = browser(core);
    void source.connect("gmail", "read");
    core.phase("connecting");
    const row = () =>
      connectorsView(source.getState())
        .available.flatMap((g) => g.rows)
        .find((r) => r.provider === "gmail");
    expect(row()?.line).toBe("Connecting…");
    vi.advanceTimersByTime(7_000);
    expect(row()?.line).toBe("Connecting…");
    vi.advanceTimersByTime(2_000);
    expect(row()?.line).toBe("Still connecting…");
    expect(connectorsView(source.getState()).live).toContain("Still connecting…");
    // another phase ends it, and a later connection starts again from plain words
    core.endConnect({ kind: "cancelled" });
    expect(source.getState().slow).toBeUndefined();
  });

  it("never says it of a full device's connection", () => {
    const core = new FakeConnectCore({ status: "ready", offered: DEV_OFFERED });
    const source = browser(core);
    void source.connect("gmail", "read");
    core.phase("connecting");
    vi.advanceTimersByTime(60_000);
    expect(source.getState().slow).toBeUndefined();
    expect(phaseWords("connecting", "Google")).toBe("Connecting…");
  });
});

describe("a full device's accounts", () => {
  it("are as they were: an address, what each allows, and commands", () => {
    const source = browser(new FakeConnectCore({ status: "ready", accounts: [account("a", "gmail", "you@example.com", { level: "draft" })] }));
    const [row] = connectorsView(source.getState()).accounts;
    expect(row).toMatchObject({ address: "you@example.com", line: "Read and draft" });
    expect(row?.held).toBeUndefined();
  });
});
