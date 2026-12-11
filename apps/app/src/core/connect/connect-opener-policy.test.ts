// The web connect flow against a provider that cuts the opener off (Slack answers `cross-origin-opener-policy: same-origin`): the window the app
// opened reads closed from the first look while the person is still signing in, and that alone must not end the attempt.
import type { AccountConsentFrame, AccountResultFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { AccountEvent } from "../chat/store.ts";
import type { ConnectDevice } from "./accounts.ts";
import { type ConnectChat, ConnectCore } from "./connect-core.ts";
import { type ConsentIo, consentBrowser } from "./consent-web.ts";

const CALLBACK = "https://edge.example.com/oauth/callback";
const NOW = Date.UTC(2026, 9, 11, 12, 0, 0);
const SLACK_URL = "https://connect.composio.dev/link/ln_example123";
const grace = 40;

function chatWith(script: (connectId: string, hear: (event: AccountEvent) => void) => void) {
  const listeners = new Set<(event: AccountEvent) => void>();
  const sent: string[] = [];
  const hear = (event: AccountEvent) => {
    for (const listener of [...listeners]) {
      listener(event);
    }
  };
  const chat: ConnectChat = {
    takesAccounts: true,
    connectAccount: (connectId) => {
      sent.push("connect");
      queueMicrotask(() => {
        const frame: AccountConsentFrame = { type: "account_consent", connectId, url: SLACK_URL, expires: NOW + 600_000 };
        hear({ kind: "account_consent", consent: frame });
        script(connectId, hear);
      });
    },
    cancelConnect: (connectId) => void sent.push(`cancel ${connectId}`),
    disconnectAccount: () => undefined,
    onAccounts: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { chat, sent };
}

/** The web's own consent browser over a popup whose `closed` the test sets. */
function webCore(chat: ConnectChat, popup: { closed: boolean; closes: number }) {
  const io: ConsentIo = {
    desktop: () => undefined,
    openWindow: () =>
      ({
        get closed() {
          return popup.closed;
        },
        location: { href: "" },
        close: () => {
          popup.closes += 1;
        },
      }) as unknown as Window,
    assign: () => undefined,
  };
  const device: ConnectDevice = { ensureEpoch: async () => true, list: async () => [], reads: undefined } as unknown as ConnectDevice;
  let next = 0;
  return new ConnectCore({
    chat,
    device,
    browser: consentBrowser(io),
    callback: CALLBACK,
    returnTo: "web",
    newId: () => `id-${++next}`,
    now: () => NOW,
    graceMs: grace,
    consentPatienceMs: 1_500,
  });
}

function connected(connectId: string): AccountEvent {
  const result: AccountResultFrame = { type: "account_result", connectId, outcome: "connected", connection: "conn-1", level: "read" };
  return { kind: "account_result", result };
}

describe("a provider page that cuts the opener off", () => {
  it("ends connected when the edge later reports connected, though the window reads closed from the first look", async () => {
    const popup = { closed: true, closes: 0 };
    // well past the old 500 ms look at the window plus the grace
    const { chat } = chatWith((connectId, hear) => void setTimeout(() => hear(connected(connectId)), 900));
    const connect = webCore(chat, popup);
    const phases: (string | undefined)[] = [];
    connect.subscribe(() => phases.push(connect.getSnapshot().attempt?.phase));
    expect(await connect.connect("slack", "read")).toEqual({ kind: "connected", connection: "conn-1", level: "read" });
    // it said it was waiting on the provider's page the whole time, never "connecting" (which is what a closed page moves to)
    expect([...new Set(phases)]).toEqual(["preparing", "consent", undefined]);
  });

  it("does not end the attempt while the provider's page is open and nothing has come back", async () => {
    const popup = { closed: true, closes: 0 };
    const { chat, sent } = chatWith(() => undefined);
    const connect = webCore(chat, popup);
    let ended = false;
    void connect.connect("slack", "read").then(() => {
      ended = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(ended).toBe(false);
    expect(connect.getSnapshot().attempt).toEqual({ provider: "slack", phase: "consent" });
    expect(sent).toEqual(["connect"]);
    connect.cancel();
  });

  it("still ends cancelled on a real Cancel: the flow is stopped at the edge and the window closed", async () => {
    const popup = { closed: true, closes: 0 };
    const { chat, sent } = chatWith(() => undefined);
    const connect = webCore(chat, popup);
    const ended = connect.connect("slack", "read");
    await new Promise((resolve) => setTimeout(resolve, 30));
    connect.cancel();
    expect(await ended).toEqual({ kind: "cancelled" });
    expect(sent).toEqual(["connect", "cancel id-1"]);
    expect(popup.closes).toBe(1);
  });

  it("ends expired, in plain terms, when the provider's page stays open with nothing coming back for the patience", async () => {
    const popup = { closed: true, closes: 0 };
    const { chat } = chatWith(() => undefined);
    expect(await webCore(chat, popup).connect("slack", "read")).toEqual({ kind: "expired" });
  });
});
