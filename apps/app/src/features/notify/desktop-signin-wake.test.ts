// A woken desktop app at Transcendence, with no lease or tap to wait for, whose vault is still being read when the sync brings an open request.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { PREFS_CHROMES_MINOR } from "@sylo/protocol/client/prefs";
import { describe, expect, it, vi } from "vitest";
import type { DesktopNotice } from "../../core/desktop/hands-commands";
import { memoryStore } from "../../core/platform/device-store";
import { vaultRecords } from "../../core/vault/records";
import { SigninCore } from "../../core/vault/signin-core";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "../../core/vault/test-vault";
import { VaultCore } from "../../core/vault/vault-core";
import { linkDesktopNotices } from "./desktop-link";
import { BURST_MS } from "./desktop-notices";

const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const ORIGIN = "https://login.example.com";
const STORE = "UlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlI";

describe("a woken desktop app at Transcendence", () => {
  it("a Transcendence by-itself fill on a woken app, vault read finishing after the burst, tells nothing", async () => {
    const clock = { now: NOW };
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account, { now: () => clock.now });
    let id = 0;
    const mk = () =>
      new VaultCore({
        keys: async () => keys,
        records: vaultRecords(backend.target),
        target: backend.target,
        store: memoryStore(),
        now: () => clock.now,
        newId: () => encodeBase64url(new Uint8Array(16).fill(++id)),
      });
    // the login was saved earlier (another launch)
    const earlier = mk();
    await earlier.refresh();
    await earlier.addLogin({ origin: ORIGIN }, { username: "ana@example.com", password: "pw" });
    const vault = mk(); // this launch: not read yet ("loading")
    const chat = sessionChat(clock, Math.max(64, PREFS_CHROMES_MINOR));
    chat.feed({ type: "prefs", at: 0 });
    const heldChat = Object.create(chat.chat, { placeOf: { value: () => ({ kind: "cloud" }) } }) as typeof chat.chat;
    const core = new SigninCore({ chat: heldChat, vault, now: () => clock.now, later: () => () => undefined });
    await new Promise((r) => setTimeout(r, 0));
    const filler = fakeFiller();
    chat.feed({ type: "autonomy", version: 1, store: STORE, level: "transcendence", acts: "transcendence", at: clock.now, actsFirst: true });
    const shown: DesktopNotice[] = [];
    const profile = {
      subscribe: () => () => undefined,
      getSnapshot: () => ({ items: [], approvals: [], runs: [], isSynced: true, profile: { name: "Hedgie" } }),
    } as never;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    linkDesktopNotices(profile, {
      show: (n) => shown.push(n),
      looking: () => false,
      signins: core,
    });
    chat.feed({
      type: "signin",
      requestId: "req-1",
      state: "open",
      runId: "run-7",
      fill: encodeBase64url(Uint8Array.from({ length: 16 }, (_, i) => i)),
      key: encodeBase64url(filler.key("run-7")),
      origin: ORIGIN,
      top: ORIGIN,
      field: "password",
      username: true,
      expires: clock.now + 86_400_000,
    } as never);
    expect(core.card("req-1")?.phase).toBe("open");
    vi.advanceTimersByTime(BURST_MS);
    vi.useRealTimers();
    await vault.refresh();
    await new Promise((r) => setTimeout(r, 0));
    expect(core.card("req-1")).toMatchObject({ byItself: true });
    expect(shown, "a by-itself fill at Transcendence is never told as waiting on the person").toEqual([]);
  });
});
