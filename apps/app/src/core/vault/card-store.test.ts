// The card store on a device (crypto objects spec, rules 148 to 150): a card typed on the Add a card form sealed in the core and kept as a
// `vault` record of the kind `card`, listed on every device of the account from its labels alone, never its number; each part checked before
// anything is sealed; removed on every device; shown whole only after the biometric check, never on a passcode device.
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import type { CardFields } from "./card-items.ts";
import { CardStore } from "./card-store.ts";
import type { PageCheck } from "./keys.ts";
import type { VaultRecords } from "./records.ts";
import { vaultRecords } from "./records.ts";
import { type FakeCardKeys, fakeCardKeys, fakeCards } from "./test-cards.ts";
import { fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const NUMBER = "5555 5555 5555 4444";
const DIGITS = "5555555555554444";
const CARD: CardFields = {
  number: NUMBER,
  month: 8,
  year: 31,
  name: "Ana Lopez",
  address: { line1: "1 Main St", city: "Springfield", country: "us", postal: "12345" },
  title: "Everyday",
};

/** An account's vault, backend and shared cards, and a device's card store on them with keys of its own. */
function account(security = 1) {
  const vaultAccount = fakeAccount(security);
  const backend = fakeVaultBackend(vaultAccount);
  const cards = fakeCards();
  const device = (keys: FakeCardKeys = fakeCardKeys(cards), audit: AuditEvent[] = [], pageCheck?: (prompt: string) => Promise<PageCheck>) => {
    const records: VaultRecords = vaultRecords(backend.target);
    const vault = new VaultCore({ keys: async () => fakeVaultKeys(vaultAccount), records, target: backend.target, store: memoryStore(), now: () => NOW });
    const store = new CardStore({
      keys: async () => keys,
      vault,
      records,
      store: memoryStore(),
      now: () => NOW,
      audit: { emit: (event) => audit.push(event) },
      ...(pageCheck === undefined ? {} : { pageCheck }),
    });
    return { store, vault, keys, audit };
  };
  return { backend, cards, device };
}

describe("the card store", () => {
  it("keeps a card sealed, lists it from its labels alone, and holds its number nowhere once it is sealed", async () => {
    const { backend, device } = account();
    const { store, keys, audit } = device();
    await store.refresh();
    expect(store.getSnapshot()).toMatchObject({ status: "ready", cards: [], presence: "biometric", sends: true });
    const added = await store.addCard(CARD);
    expect(added).toMatchObject({ ok: true, card: { brand: "mastercard", last4: "4444", month: 8, year: 2031, name: "Ana Lopez", title: "Everyday" } });
    expect(store.getSnapshot().cards).toHaveLength(1);
    // the store and what it shows hold the labels alone; the backend holds an envelope with nothing of the card
    expect(JSON.stringify(store.getSnapshot())).not.toContain("4444 ");
    expect(JSON.stringify(store.getSnapshot())).not.toContain(DIGITS);
    expect(JSON.stringify(added)).not.toContain(DIGITS);
    for (const envelope of backend.envelopes()) {
      expect(new TextDecoder().decode(envelope)).not.toContain(DIGITS);
    }
    expect(backend.requests).toContain("POST /v1/changesets");
    expect([...backend.records.keys()].every((key) => key.startsWith("card "))).toBe(true);
    // listing and adding opened no card whole: the seam's stand-in saw no full open
    expect(keys.openedWhole).toEqual([]);
    expect(audit).toEqual([{ at: NOW, actor: "person", action: "vault.add", kind: "card", outcome: "done", item: added.ok ? added.card.id : "" }]);
  });

  it("lists a card kept on one device on another of the account's devices", async () => {
    const { device } = account();
    const phone = device();
    await phone.store.addCard(CARD);
    const other = device();
    await other.store.refresh();
    expect(other.store.getSnapshot().cards).toMatchObject([{ last4: "4444", name: "Ana Lopez" }]);
    expect(other.keys.openedWhole).toEqual([]);
  });

  it("says which part is wrong before anything is sealed or sent, and takes no card's code", async () => {
    const { backend, cards, device } = account();
    const { store } = device();
    await store.refresh();
    const before = backend.requests.length;
    expect(await store.addCard({ ...CARD, number: "5555 5555 5555 4445" })).toEqual({ ok: false, code: "number" });
    expect(await store.addCard({ ...CARD, month: 13 })).toEqual({ ok: false, code: "expiry" });
    expect(await store.addCard({ ...CARD, name: " " })).toEqual({ ok: false, code: "name" });
    expect(await store.addCard({ ...CARD, address: { line1: "1 Main St", city: "Springfield", country: "USA" } })).toEqual({ ok: false, code: "address" });
    expect(backend.requests.length).toBe(before);
    expect(cards.sealed.size).toBe(0);
    // what the form gives has no place for a code, and an extra member is never sealed
    await store.addCard({ ...CARD, cvv: "737" } as CardFields);
    const [sealed] = [...cards.sealed.values()];
    expect(Object.keys(sealed?.contents ?? {}).sort()).toEqual(["address", "month", "name", "number", "title", "year"]);
  });

  it("edits a card into its next version from the details retyped, on every device", async () => {
    const { backend, cards, device } = account();
    const phone = device();
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    const retyped: CardFields = { number: "4242 4242 4242 4242", month: 2, year: 32, name: "Ana L Lopez", title: "Work Visa" };
    const edited = await phone.store.editCard(id, retyped);
    expect(edited).toMatchObject({ ok: true, card: { id, brand: "visa", last4: "4242", month: 2, year: 2032, name: "Ana L Lopez", title: "Work Visa" } });
    expect(phone.store.getSnapshot().cards).toHaveLength(1);
    expect([...backend.records.keys()]).toEqual([`card ${id}`]);
    expect(backend.records.get(`card ${id}`)?.version).toBe(2);
    expect(cards.sealed.size).toBe(2);
    expect(JSON.stringify(edited)).not.toContain("4242424242424242");
    const other = device();
    await other.store.refresh();
    expect(other.store.getSnapshot().cards).toMatchObject([{ id, last4: "4242", title: "Work Visa" }]);
    expect(phone.audit.map((event) => [event.action, event.outcome])).toEqual([
      ["vault.add", "done"],
      ["vault.edit", "done"],
    ]);
  });

  it("keeps what the form doesn't show through an edit: the billing address, unless the person typed another", async () => {
    const { cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["passed", "passed"] }));
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    const retyped: CardFields = { number: "4242 4242 4242 4242", month: 2, year: 32, name: "Ana L Lopez", title: "Work Visa" };
    expect(await phone.store.editCard(id, retyped)).toMatchObject({ ok: true });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({
      ok: true,
      card: {
        number: "4242424242424242",
        month: 2,
        year: 2032,
        name: "Ana L Lopez",
        address: { line1: "1 Main St", city: "Springfield", postal: "12345", country: "US" },
      },
    });
    // an address the person typed takes the old one's place
    const moved = { line1: "9 Elm Rd", city: "Shelbyville", country: "us" };
    expect(await phone.store.editCard(id, { ...retyped, address: moved })).toMatchObject({ ok: true });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { address: { ...moved, country: "US" } } });
  });

  it("takes the billing address away on an edit that says null, and adds one to a card that had none", async () => {
    const { cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["passed", "passed", "passed"] }));
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    const retyped: CardFields = { number: "4242 4242 4242 4242", month: 2, year: 32, name: "Ana Lopez" };
    expect(await phone.store.editCard(id, { ...retyped, address: null })).toMatchObject({ ok: true });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { address: null } });
    // a card kept without one takes one later, and a country that isn't two letters is refused
    expect(await phone.store.editCard(id, { ...retyped, address: { line1: "1 Main St", city: "Springfield", country: "USA" } })).toEqual({
      ok: false,
      code: "address",
    });
    expect(await phone.store.editCard(id, { ...retyped, address: { line1: "1 Main St", city: "Springfield", country: "us" } })).toMatchObject({ ok: true });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { address: { line1: "1 Main St", country: "US" } } });
  });

  it("keeps the number and the name held when an edit leaves them out, and takes the ones typed otherwise", async () => {
    const { backend, cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["passed", "passed", "passed"] }));
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    // only the expiry and the nickname change
    expect(await phone.store.editCard(id, { month: 2, year: 32, title: "Work" })).toMatchObject({
      ok: true,
      card: { id, last4: NUMBER.slice(-4), month: 2, year: 2032, title: "Work" },
    });
    expect(await phone.store.editCard(id, { month: 3, year: 32 })).toMatchObject({
      ok: true,
      card: { last4: NUMBER.slice(-4), name: "Ana Lopez" },
    });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({
      ok: true,
      card: { number: NUMBER.replaceAll(" ", ""), name: "Ana Lopez", month: 3 },
    });
    expect(backend.records.get(`card ${id}`)?.version).toBe(3);
    // a number typed is checked and replaces the one held; a bad one changes nothing
    expect(await phone.store.editCard(id, { number: "5555 5555 5555 4445", month: 3, year: 32 })).toEqual({ ok: false, code: "number" });
    expect(await phone.store.editCard(id, { number: "4242 4242 4242 4242", month: 3, year: 32 })).toMatchObject({ ok: true, card: { last4: "4242" } });
  });

  it("refuses an edit whose typed number or name breaks its rule, a blank one included, and changes nothing", async () => {
    const { backend, cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["passed", "passed", "passed"] }));
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    const version = () => backend.records.get(`card ${id}`)?.version;
    const opened = phone.keys.openedWhole.length;
    // a number or a name that is given is a replacement: blank is not "keep", it is refused as an Add refuses it
    expect(await phone.store.editCard(id, { number: "", month: 8, year: 31 })).toEqual({ ok: false, code: "number" });
    expect(await phone.store.editCard(id, { number: " - - ", month: 8, year: 31 })).toEqual({ ok: false, code: "number" });
    expect(await phone.store.editCard(id, { name: "  ", month: 8, year: 31 })).toEqual({ ok: false, code: "name" });
    expect(await phone.store.editCard(id, { name: "x".repeat(201), month: 8, year: 31 })).toEqual({ ok: false, code: "name" });
    expect(await phone.store.editCard(id, { number: "5555 5555 5555 4445", month: 8, year: 31 })).toEqual({ ok: false, code: "number" });
    expect(version()).toBe(1);
    // refused before the old card was opened
    expect(phone.keys.openedWhole.length).toBe(opened);
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { number: DIGITS, name: "Ana Lopez" } });
  });

  it("adds or changes only the billing address without the number or the name: the card stays usable and its number and name are the same", async () => {
    const { backend, cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["passed", "passed", "passed"] }));
    const { address: _none, ...noAddress } = CARD;
    const added = await phone.store.addCard(noAddress);
    const id = added.ok ? added.card.id : "";
    const before = backend.records.get(`card ${id}`);
    // no address yet: add one, saying nothing of the number or the name
    const address = { line1: "9 Elm Ave", city: "Portland", region: "OR", postal: "97201", country: "us" };
    expect(await phone.store.editCard(id, { month: 8, year: 31, title: "Everyday", address })).toMatchObject({
      ok: true,
      card: { id, last4: "4444", name: "Ana Lopez", title: "Everyday" },
    });
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({
      ok: true,
      card: { number: DIGITS, name: "Ana Lopez", month: 8, year: 2031, address: { line1: "9 Elm Ave", city: "Portland", country: "US" } },
    });
    // a second change of the address alone, on another device of the account
    const other = device(fakeCardKeys(cards, { checks: ["passed"] }));
    await other.store.refresh();
    expect(await other.store.editCard(id, { month: 8, year: 31, address: { line1: "1 Oak Rd", city: "Salem", country: "us" } })).toMatchObject({
      ok: true,
      card: { last4: "4444" },
    });
    expect(await other.store.reveal(id, "Show your card")).toMatchObject({
      ok: true,
      card: { number: DIGITS, name: "Ana Lopez", address: { line1: "1 Oak Rd" } },
    });
    expect(backend.records.get(`card ${id}`)?.version).toBe((before?.version ?? 0) + 2);
    // the backend still holds nothing of the number
    for (const envelope of backend.envelopes()) {
      expect(new TextDecoder().decode(envelope)).not.toContain(DIGITS);
    }
  });

  it("edits nothing for a card it doesn't hold, or a part that breaks its rule", async () => {
    const { backend, device } = account();
    const { store, audit } = device();
    const added = await store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    expect(await store.editCard("AAAAAAAAAAAAAAAAAAAAAA", CARD)).toEqual({ ok: false, code: "gone" });
    expect(await store.editCard(id, { ...CARD, number: "5555 5555 5555 4445" })).toEqual({ ok: false, code: "number" });
    expect(backend.records.get(`card ${id}`)?.version).toBe(1);
    expect(audit.map((event) => [event.action, event.outcome])).toEqual([
      ["vault.add", "done"],
      ["vault.edit", "failed"],
      ["vault.edit", "refused"],
    ]);
  });

  it("removes a card on every device", async () => {
    const { device } = account();
    const phone = device();
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    expect(await phone.store.remove(id)).toEqual({ ok: true });
    expect(phone.store.getSnapshot().cards).toEqual([]);
    const other = device();
    await other.store.refresh();
    expect(other.store.getSnapshot().cards).toEqual([]);
    expect(phone.audit.map((event) => event.action)).toEqual(["vault.add", "vault.delete"]);
  });

  it("shows a card whole only after the biometric check, and never on a passcode device", async () => {
    const { cards, device } = account();
    const phone = device(fakeCardKeys(cards, { checks: ["cancelled"] }));
    const added = await phone.store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    expect(await phone.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "cancelled" });
    expect(phone.keys.openedWhole).toEqual([]);
    expect(await phone.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { number: DIGITS, month: 8, year: 2031 } });
    expect(phone.keys.prompts).toEqual(["Show your card", "Show your card"]);
    const passcode = device(fakeCardKeys(cards, { presence: "passcode" }));
    await passcode.store.refresh();
    expect(await passcode.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "passcode" });
    expect(passcode.keys.openedWhole).toEqual([]);
  });

  it("shows a card on software keys after the page's own check, and says why when it is missing, dismissed or refused", async () => {
    const { cards, device } = account();
    const added = await device().store.addCard(CARD);
    const id = added.ok ? added.card.id : "";
    const answers: PageCheck[] = ["passed", "cancelled", "failed", "unavailable"];
    const asked: string[] = [];
    const software = device(fakeCardKeys(cards, { presence: "none", family: "dev" }), [], async (prompt) => {
      asked.push(prompt);
      return answers.shift() ?? "unavailable";
    });
    await software.store.refresh();
    expect(await software.store.reveal(id, "Show your card")).toMatchObject({ ok: true, card: { number: DIGITS } });
    expect(asked).toEqual(["Show your card"]);
    expect(await software.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "cancelled" });
    expect(await software.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "failed" });
    expect(await software.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "no_check" });
    // a phone without a check set up is no software device: the page's check does not stand in for hardware
    const phone = device(fakeCardKeys(cards, { presence: "none", family: "platform" }), [], async () => "passed");
    await phone.store.refresh();
    expect(await phone.store.reveal(id, "Show your card")).toEqual({ ok: false, code: "no_check" });
  });

  it("adds the vault to an older account's chain before its first card, and keeps nothing where the vault can't be read", async () => {
    const older = account(0);
    const { store } = older.device();
    expect(await store.addCard(CARD)).toMatchObject({ ok: true });
    expect(older.backend.requests).toContain("POST /v1/bundle");
    const down = account();
    down.backend.offline = true;
    const offline = down.device();
    expect(await offline.store.addCard(CARD)).toEqual({ ok: false, code: "offline" });
    expect(down.cards.sealed.size).toBe(0);
  });
});
