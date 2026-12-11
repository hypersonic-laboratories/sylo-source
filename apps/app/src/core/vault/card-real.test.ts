// The card store against the real crypto core: a card kept on the phone listed from its labels alone on another device of the account, and
// never at the backend, which holds only ciphertext; a purchase's action object made on the phone and approved with its presence key, which
// your Sylo's check of the approval takes for the request and no other, a phone left with its passcode key included; keys kept in software
// sign none (crypto objects spec, rules 148 to 155). Sending the card is a phone's native core alone: the WebAssembly module here holds no code and sends no card.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { type FakeKeysOptions, fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { CardKeys, PaymentRequest } from "./card-keys.ts";
import { CardStore } from "./card-store.ts";
import { vaultRecords } from "./records.ts";
import { fakeAccount, fakeVaultBackend } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const DIGITS = "5555555555554444";
const NAME = "Ana Lopez";

/** A desktop's dev device of an account, a phone that joined it with the recovery words, and their backend. */
async function account(options: FakeKeysOptions = {}) {
  const clock = { now: NOW };
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: ["connectors", "conversation", "core", "profile"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const desktop = await AppDevice.open(store, "staging", { now: () => clock.now, crypto, keys: null });
  const server = fakeBackend(checker, made.head);
  const words = desktop.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const keys = fakeKeys(options);
  const joined = await AppDevice.join(
    memoryStore(),
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    { now: () => clock.now, crypto, keys },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  await desktop.adoptChain([...server.heads]);
  const records = fakeVaultBackend(fakeAccount(1));
  const fetch: FetchFn = (url, init) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch };
  const storeOf = (device: AppDevice, wrap: (held: CardKeys) => CardKeys = (held) => held) => {
    const vault = new VaultCore({ keys: async () => device.vaultKeys(), records: vaultRecords(target), target, store: memoryStore(), now: () => clock.now });
    return new CardStore({ keys: async () => wrap(device.cardKeys()), vault, records: vaultRecords(target), store: memoryStore(), now: () => clock.now });
  };
  return { clock, dev, desktop, phone, keys, server, records, storeOf };
}

/** A device's card keys with every value they hand back kept: what JavaScript got of the cards. */
function recorded() {
  const given: unknown[] = [];
  const wrap = (keys: CardKeys): CardKeys => {
    const calls = keys as unknown as Record<string, (...args: unknown[]) => unknown>;
    const kept = Object.entries(calls).map(([name, call]) => [
      name,
      (...args: unknown[]) => {
        const value = call(...args);
        given.push(value);
        return value;
      },
    ]);
    return Object.fromEntries(kept) as unknown as CardKeys;
  };
  return { wrap, given };
}

function holds(value: unknown, secret: string): boolean {
  if (typeof value === "string") {
    return value.includes(secret);
  }
  if (value instanceof Uint8Array) {
    return new TextDecoder("utf-8", { fatal: false }).decode(value).includes(secret);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((member) => holds(member, secret));
  }
  return false;
}

const request: PaymentRequest = {
  id: "pay-1",
  run: "run-7",
  merchant: "example.com",
  amount: 4599,
  currency: "USD",
  top: "https://shop.example.com",
  recogniser: "pay-example",
  host: "api.pay.example",
  expires: NOW + 600_000,
};

describe("the card store, against the crypto core", () => {
  it("keeps a card on the phone that another device lists from its labels alone, and the backend never opens", async () => {
    const { desktop, phone, records, storeOf } = await account();
    const onPhone = storeOf(phone);
    const kept = await onPhone.addCard({ number: DIGITS, month: 8, year: 2031, name: NAME, title: "Everyday" });
    expect(kept).toMatchObject({ ok: true, card: { brand: "mastercard", last4: "4444", name: NAME, title: "Everyday" } });
    const seen = recorded();
    const onDesktop = storeOf(desktop, seen.wrap);
    await onDesktop.refresh();
    expect(onDesktop.getSnapshot()).toMatchObject({ status: "ready", cards: [{ last4: "4444", month: 8, year: 2031, name: NAME }], sends: false });
    expect(seen.given.length).toBeGreaterThan(0);
    expect(seen.given.some((value) => holds(value, DIGITS))).toBe(false);
    for (const envelope of records.envelopes()) {
      const text = new TextDecoder().decode(envelope);
      expect(text.includes(DIGITS) || text.includes(NAME) || text.includes("4444")).toBe(false);
    }
    // shown whole on the phone alone, after its biometric check
    expect(await onPhone.reveal(kept.ok ? kept.card.id : "", "Show your card")).toMatchObject({ ok: true, card: { number: DIGITS } });
  });

  it("adds an address to a card without the number or the name: the card opens to the same number and name, and still makes a purchase", async () => {
    const { desktop, phone, records, storeOf } = await account();
    const onPhone = storeOf(phone);
    const kept = await onPhone.addCard({ number: DIGITS, month: 8, year: 2031, name: NAME, title: "Everyday" });
    const id = kept.ok ? kept.card.id : "";
    const address = { line1: "9 Elm Ave", city: "Portland", region: "OR", postal: "97201", country: "US" };
    expect(await onPhone.editCard(id, { month: 8, year: 2031, title: "Everyday", address })).toMatchObject({
      ok: true,
      card: { id, last4: "4444", name: NAME },
    });
    expect(await onPhone.reveal(id, "Show your card")).toMatchObject({
      ok: true,
      card: { number: DIGITS, name: NAME, month: 8, year: 2031, address: { line1: "9 Elm Ave", country: "US" } },
    });
    // the next version is what another device lists, and the backend holds nothing of the card
    const onDesktop = storeOf(desktop);
    await onDesktop.refresh();
    expect(onDesktop.getSnapshot()).toMatchObject({ cards: [{ id, last4: "4444", name: NAME, title: "Everyday" }] });
    for (const envelope of records.envelopes()) {
      const text = new TextDecoder().decode(envelope);
      expect(text.includes(DIGITS) || text.includes(NAME) || text.includes("9 Elm")).toBe(false);
    }
    // still a card that pays: its action object is made from the edited record
    expect(onPhone.action(id, request, request.expires)).toMatchObject({ ok: true });
  });

  it("makes the purchase on the phone and approves it with the biometric key, which your Sylo's check takes for that request alone", async () => {
    const { clock, phone, keys, server, storeOf } = await account();
    const cards = storeOf(phone);
    const kept = await cards.addCard({ number: DIGITS, month: 8, year: 2031, name: NAME });
    const id = kept.ok ? kept.card.id : "";
    const made = cards.action(id, request, request.expires);
    if (made === undefined || !made.ok) {
      throw new Error("no action");
    }
    const signed = await phone.cardKeys().approvePurchase({ id: made.id, exp: request.expires, prompt: "Pay $45.99 at shop.example.com" });
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(keys.prompts).toContain("Pay $45.99 at shop.example.com");
    const chain = checker.openChain({ heads: [...server.heads], pinned: null });
    if (!chain.ok) {
      throw new Error(chain.code);
    }
    const check = (asked: PaymentRequest) =>
      chain.chain.verifyCardApproval({ approval: signed.approval, action: made.action, request: asked, now: clock.now + 1000, used: 0, since: null });
    expect(check(request)).toMatchObject({ ok: true, role: "biometric", count: 1 });
    expect(check({ ...request, amount: 4600 })).toEqual({ ok: false, code: "wrong_action" });
    // the action names the card blinded: your Sylo never learns which card it was
    expect(new TextDecoder("utf-8", { fatal: false }).decode(made.action)).not.toContain(id);
    expect(holds(decodeBase64url(encodeBase64url(made.action)), DIGITS)).toBe(false);
    // the module here holds no code and sends no card: only a phone's native core does
    expect(() => phone.cardKeys().holdCode("737")).toThrow();
  });

  it("signs a purchase with the passcode key on a phone whose biometrics went, and your Sylo takes it", async () => {
    const { clock, phone, keys, server, storeOf } = await account();
    const cards = storeOf(phone);
    const kept = await cards.addCard({ number: DIGITS, month: 8, year: 2031, name: NAME });
    const made = cards.action(kept.ok ? kept.card.id : "", request, request.expires);
    if (made === undefined || !made.ok) {
      throw new Error("no action");
    }
    keys.options.biometrics = "not-enrolled";
    const signed = await phone.cardKeys().approvePurchase({ id: made.id, exp: request.expires, prompt: "Pay" });
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(keys.prompts.at(-1)).toBe("Pay");
    const chain = checker.openChain({ heads: [...server.heads], pinned: null });
    if (!chain.ok) {
      throw new Error(chain.code);
    }
    const verified = chain.chain.verifyCardApproval({ approval: signed.approval, action: made.action, request, now: clock.now + 1000, used: 0, since: null });
    expect(verified).toMatchObject({ ok: true, role: "passcode", count: 1 });
  });

  it("offers no card and signs no purchase where the key asks nobody, and your Sylo refuses a software key's approval", async () => {
    const { clock, dev, desktop, phone, keys, server, storeOf } = await account({ asksPerson: false });
    const cards = storeOf(phone);
    const kept = await cards.addCard({ number: DIGITS, month: 8, year: 2031, name: NAME });
    const made = cards.action(kept.ok ? kept.card.id : "", request, request.expires);
    if (made === undefined || !made.ok) {
      throw new Error("no action");
    }
    // a key the platform says asks nobody (a simulator's or an emulator's fallback)
    expect(phone.cardKeys().presence()).toBe("none");
    const prompts = keys.prompts.length;
    expect(await phone.cardKeys().approvePurchase({ id: made.id, exp: request.expires, prompt: "Pay" })).toEqual({ ok: false, reason: "unavailable" });
    expect(keys.prompts.length).toBe(prompts);
    // the desktop's dev device keeps its keys in software: the app offers it no card, and its passcode key's approval is refused all the same
    expect(desktop.cardKeys().presence()).toBe("none");
    expect(await desktop.cardKeys().approvePurchase({ id: made.id, exp: request.expires, prompt: "Pay" })).toEqual({ ok: false, reason: "unavailable" });
    const chain = checker.openChain({ heads: [...server.heads], pinned: null });
    if (!chain.ok) {
      throw new Error(chain.code);
    }
    const last = chain.chain.last();
    const members = { account: last.account, bundle: last.head, action: made.id, count: 1, nbf: clock.now, exp: request.expires };
    const signed = dev.sign("approval", members, "passcode");
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    const verified = chain.chain.verifyCardApproval({ approval: signed.signed, action: made.action, request, now: clock.now + 1000, used: 0, since: null });
    expect(verified).toEqual({ ok: false, code: "wrong_device" });
  });
});
