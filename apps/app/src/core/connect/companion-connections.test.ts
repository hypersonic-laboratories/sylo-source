// A browser's part in connecting accounts: the held list as the connect core's list, and a connection made through the core with no key in the
// browser.
import type { AccountConsentFrame, ConnectionsHeldFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { AccountEvent } from "../chat/store.ts";
import { companionConnectDevice, type HeldChat } from "./companion-connections.ts";
import { type ConnectChat, ConnectCore } from "./connect-core.ts";

const CALLBACK = "https://edge.example.com/oauth/callback";
const NOW = Date.UTC(2026, 10, 4, 12, 0, 0);
const GMAIL_URL = `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=c&redirect_uri=${encodeURIComponent(CALLBACK)}&state=s`;

const held = (listed: boolean, connections: ConnectionsHeldFrame["connections"]): ConnectionsHeldFrame => ({ type: "connections_held", listed, connections });

/** A chat as a browser's companion has it: the list your Sylo last told, and what it tells next. */
function chatWith(frame: ConnectionsHeldFrame | undefined) {
  const listeners = new Set<(event: AccountEvent) => void>();
  const sent: string[] = [];
  const state = { frame };
  const chat: HeldChat & ConnectChat = {
    takesAccounts: true,
    get heldConnections() {
      return state.frame;
    },
    connectAccount: (connectId, provider, level, returnTo) => {
      sent.push(`connect ${provider} ${level} ${returnTo}`);
      queueMicrotask(() => {
        const consent: AccountConsentFrame = { type: "account_consent", connectId, url: GMAIL_URL, expires: NOW + 600_000 };
        tell({ kind: "account_consent", consent });
        setTimeout(() => {
          // your Sylo holds the new connection before it says the flow ended
          state.frame = held(true, [{ id: "c-1", connector: "gmail", backend: "native", lapsed: false }]);
          tell({ kind: "connections_held", held: state.frame });
          tell({ kind: "account_result", result: { type: "account_result", connectId, outcome: "connected", connection: "c-1", level: "read" } });
        }, 5);
      });
    },
    disconnectAccount: () => undefined,
    onAccounts: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const tell = (event: AccountEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  return { chat, tell, sent, state, listening: () => listeners.size };
}

describe("a browser's list of connections", () => {
  it("lists what your Sylo holds, with no address or level, numbering accounts of one connector", async () => {
    const { chat } = chatWith(
      held(true, [
        { id: "a", connector: "gmail", backend: "native", lapsed: false },
        { id: "b", connector: "gmail", backend: "composio", lapsed: true },
        { id: "c", connector: "notion" },
        { id: "d" },
      ]),
    );
    const views = await companionConnectDevice(chat).list();
    expect(
      views.map(({ id, provider, providerName, label, lapsed, held: marked, backend }) => ({ id, provider, providerName, label, lapsed, marked, backend })),
    ).toEqual([
      { id: "a", provider: "gmail", providerName: "Gmail", label: "Account 1", lapsed: false, marked: true, backend: "native" },
      { id: "b", provider: "gmail", providerName: "Gmail", label: "Account 2", lapsed: true, marked: true, backend: "composio" },
      { id: "c", provider: "notion", providerName: "Notion", label: "Account", lapsed: false, marked: true, backend: undefined },
      { id: "d", provider: "unread", providerName: "Connected app", label: "Account", lapsed: false, marked: true, backend: undefined },
    ]);
  });

  it("waits for your Sylo to have read the connections, then lists them, and stops listening", async () => {
    const { chat, tell, state, listening } = chatWith(held(false, [{ id: "a" }]));
    const reading = companionConnectDevice(chat).list();
    let settled = false;
    void reading.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    state.frame = held(true, [{ id: "a", connector: "gmail" }]);
    tell({ kind: "connections_held", held: state.frame });
    expect((await reading).map((view) => view.provider)).toEqual(["gmail"]);
    expect(listening()).toBe(0);
  });

  it("fails when your Sylo never says, so the page can say it could not be read", async () => {
    const { chat, listening } = chatWith(undefined);
    await expect(companionConnectDevice(chat, 5).list()).rejects.toThrow();
    expect(listening()).toBe(0);
  });

  it("makes sure of no epoch itself: your Sylo answers when there is none", async () => {
    expect(await companionConnectDevice(chatWith(undefined).chat).ensureEpoch()).toBe(true);
  });
});

describe("connecting from a browser", () => {
  it("sends connect_account for the web, opens the checked page, and reads the list again when your Sylo tells it", async () => {
    const { chat, sent } = chatWith(held(true, []));
    const shown: string[] = [];
    let next = 0;
    const core = new ConnectCore({
      chat,
      device: companionConnectDevice(chat),
      browser: {
        begin: () => ({
          show: (url) => {
            shown.push(url);
            return new Promise(() => undefined);
          },
          close: () => undefined,
        }),
      },
      callback: CALLBACK,
      returnTo: "web",
      companion: true,
      newId: () => `id-${++next}`,
      now: () => NOW,
    });
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ companion: true, status: "ready", accounts: [] });
    expect(await core.connect("gmail", "read")).toEqual({ kind: "connected", connection: "c-1", level: "read" });
    expect(sent).toEqual(["connect gmail read web"]);
    expect(shown).toEqual([GMAIL_URL]);
    expect(core.getSnapshot().accounts.map((view) => view.id)).toEqual(["c-1"]);
    core.dispose();
  });

  it("reads the list again whenever your Sylo tells it, however the connection came", async () => {
    const { chat, tell, state } = chatWith(held(true, []));
    const core = new ConnectCore({
      chat,
      device: companionConnectDevice(chat),
      browser: { begin: () => ({ show: () => new Promise(() => undefined), close: () => undefined }) },
      callback: CALLBACK,
      returnTo: "web",
      companion: true,
      newId: () => "id-1",
    });
    await core.refresh();
    state.frame = held(true, [{ id: "z", connector: "slack", backend: "composio" }]);
    tell({ kind: "connections_held", held: state.frame });
    await core.refresh();
    expect(core.getSnapshot().accounts.map((view) => view.id)).toEqual(["z"]);
    core.dispose();
  });
});
