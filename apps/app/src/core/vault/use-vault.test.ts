// The vault the app builds for a session holds the person's own list of sites never filled and no list of ours (the commands spec, rule 105): a login for a
// bank's site, a payment provider's or Google's sign-in host is kept, offered and sealed like any other site's, and once the person lists a site, no login is
// offered or sealed for it, whatever a request names, and none is kept for it here.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { deviceVault } from "./use-vault.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const BANK = "https://secure.chase.com";
const SHOP = "https://login.example.com";
const GOOGLE = "https://accounts.google.com";
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };

function rig() {
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const clock = { now: NOW };
  const keys = fakeVaultKeys(account);
  const vault = deviceVault({ keys: async () => keys, records: vaultRecords(backend.target), target: backend.target, store: memoryStore() });
  const filler = fakeFiller();
  const chat = sessionChat(clock);
  const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now });
  const request = (requestId: string, origin: string): SigninFrame => ({
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: encodeBase64url(new Uint8Array(16).fill(3)),
    key: encodeBase64url(filler.key("run-7")),
    origin,
    top: origin,
    field: "password",
    username: true,
    expires: clock.now + 540_000,
  });
  return { vault, keys, chat, core, filler, request };
}

describe("the vault a session's device builds", () => {
  it("keeps, offers and seals a login for a bank's site and for Google's sign-in host like any other, since no list of ours stands in the way", async () => {
    const { vault, chat, core, request } = rig();
    await vault.refresh();
    for (const site of [BANK, GOOGLE, "https://www.paypal.com", "https://vault.bitwarden.com", SHOP]) {
      expect(vault.neverFilled(site), site).toBe(false);
    }
    const bank = await vault.addLogin({ origin: BANK }, LOGIN);
    const google = await vault.addLogin({ origin: GOOGLE }, LOGIN);
    expect(bank).toMatchObject({ ok: true });
    expect(google).toMatchObject({ ok: true });
    expect(await vault.addLogin({ site: "paypal.com" }, LOGIN)).toMatchObject({ ok: true });
    expect(vault.loginsFor(BANK, BANK)).toHaveLength(1);
    // (a task has one open request at a time: the second ends the first)
    chat.feed(request("req-bank", BANK));
    expect(core.card("req-bank")?.offers.saved).toHaveLength(1);
    chat.feed(request("req-google", GOOGLE));
    expect(core.card("req-google")?.offers.saved).toHaveLength(1);
  });

  it("offers or seals no login for a site the person never fills, even one another device kept, and keeps none for one", async () => {
    const { vault, keys, chat, core, filler, request } = rig();
    await vault.refresh();
    const bank = await vault.addLogin({ origin: BANK }, LOGIN);
    expect(bank).toMatchObject({ ok: true });
    expect(await vault.addLogin({ origin: SHOP }, LOGIN)).toMatchObject({ ok: true });
    // the person lists the bank's site: a login kept before is never offered or sealed for it again, and none is kept
    expect(await vault.addNeverFill("chase.com")).toMatchObject({ ok: true });
    expect(vault.neverFilled(BANK)).toBe(true);
    expect(vault.loginsFor(BANK, BANK)).toEqual([]);
    expect(vault.loginsFor(SHOP, SHOP)).toHaveLength(1);
    expect(await vault.addLogin({ site: "chase.com" }, LOGIN)).toEqual({ ok: false, code: "never_fill" });

    chat.feed(request("req-bank", BANK));
    expect(core.card("req-bank")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: true });
    const bankId = bank.ok ? bank.login.id : "";
    await core.useSaved("req-bank", bankId);
    const target = {
      key: filler.key("run-7"),
      run: "run-7",
      fill: new Uint8Array(16),
      field: "password" as const,
      origin: BANK,
      top: BANK,
      exp: NOW + 60_000,
      now: NOW,
    };
    expect(vault.sealLogin(bankId, target)).toBeUndefined();
    expect(vault.sealLogin(bankId, { ...target, origin: SHOP })).toBeUndefined();
    expect(keys.fillsSealed).toEqual([]);
    expect(chat.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
  });
});
