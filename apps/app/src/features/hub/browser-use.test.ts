// Use on a soul in a browser logged in through a phone: the page says to use it from the phone or computer app, and Use is off. The browser here is the
// one the web build makes (a chat under a login a device signed), and `why` is what the Hub's page reads from it.
import { describe, expect, it, vi } from "vitest";

import { ChatStore } from "../../core/chat/store.ts";
import { CompanionCore } from "../../core/companion/companion-core.ts";
import { indexedDbShelf } from "../../core/companion/session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, HOURS_12, T0 } from "../../core/companion/test-companion.ts";
import { FakeSylo } from "../../core/companion/test-sylo.ts";
import { memoryStore } from "../../core/platform/device-store.ts";
import { whyUseIsOff } from "./soul-use";
import { HUB_LINES, whyNotLine } from "./words";

async function pairedBrowserChat() {
  const now = () => T0 + 60_000;
  const core = new CompanionCore({
    store: memoryStore(),
    shelf: indexedDbShelf(fakeIndexedDb().factory),
    crypto: browserCrypto,
    subtle: globalThis.crypto.subtle,
    now,
  });
  const key = await core.newSessionKey();
  const account = accountAndSylo();
  await core.keep(account.login(account.grant(key.publicKey), T0 + HOURS_12));
  const sylo = new FakeSylo(account, now);
  return new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    companion: { prove: (activationKey, challenge) => core.prove(activationKey, challenge), ended: (how) => void core.end(how) },
    socket: sylo.socket,
    random: () => 0.5,
    now,
  });
}

describe("a soul's page in a paired browser", () => {
  it("says to use a soul from the phone or computer app, and has no working Use", async () => {
    const chat = await pairedBrowserChat();
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot()).toMatchObject({ isOpen: true, isSynced: true, isCompanion: true }));
    // everything else about the browser is ready: it is the browser that turns Use off
    const why = whyUseIsOff({ signedIn: true, isCompanion: chat.getSnapshot().isCompanion === true, ready: true });
    expect(why).toBe("browser");
    expect(whyNotLine(why)).toBe("Use a soul from your phone or computer app.");
    expect(whyNotLine(why)).toBe(HUB_LINES.phoneOnly);
    chat.stop();
  });

  it("is told so before it is told anything else, and a phone is not told so", () => {
    expect(whyUseIsOff({ signedIn: true, isCompanion: true, ready: false })).toBe("browser");
    expect(whyUseIsOff({ signedIn: false, isCompanion: false, ready: false })).toBe("signed_out");
    expect(whyUseIsOff({ signedIn: true, isCompanion: false, ready: false })).toBe("waiting");
    expect(whyUseIsOff({ signedIn: true, isCompanion: false, ready: true })).toBeUndefined();
    expect(whyNotLine(undefined)).toBeUndefined();
  });
});
