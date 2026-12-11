// Paying from the card store on a device (client protocol, rules 655 to 664; crypto objects spec, rules 152 to 161): a payment request's card
// written from the request alone; the code taken into the core at the person's yes and held nowhere in JavaScript; the approval signed with
// the biometric key and refused on a passcode device; the held request checked for its host before the core sees it, sent once and never
// again; another device's approval closing the card; and the stop, under which nothing is approved.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import type { PayFrame, PayRequestFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { CardStore } from "./card-store.ts";
import type { PresenceClass } from "./keys.ts";
import { money, PayCore, REFRESH_AFTER_MS } from "./pay-core.ts";
import { vaultRecords } from "./records.ts";
import { ANSWER_BODY, type FakeCardKeys, fakeCardKeys, fakeCards, payChat, TEST_RECOGNISER } from "./test-cards.ts";
import { fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const CODE = "737";
const DIGITS = "5555555555554444";

const request = (state: PayFrame["state"] = "open", more: Partial<PayFrame> = {}): PayFrame => ({
  type: "pay",
  requestId: "pay-1",
  state,
  runId: "run-7",
  top: "https://shop.example.com",
  merchant: "example.com",
  amount: 4599,
  currency: "USD",
  recogniser: "pay-example",
  host: "api.pay.example",
  expires: NOW + 600_000,
  ...more,
});
const held = (url = "https://api.pay.example/v1/intents/pi_1/confirm"): PayRequestFrame => ({
  type: "pay_request",
  requestId: "pay-1",
  method: "POST",
  url,
  headers: [["content-type", "application/x-www-form-urlencoded"]],
  body: encodeBase64url(new TextEncoder().encode("card[number]=4242424242424242")),
});

/** Lets a send the core settled off the JavaScript thread reach your Sylo. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A phone with one card kept, its payments over the real session, and the timers it set. */
async function phone(options: { readonly presence?: PresenceClass; readonly sends?: boolean; readonly recognisers?: readonly Recogniser[] } = {}) {
  const clock = { now: NOW };
  const backend = fakeVaultBackend(fakeAccount(1));
  const keys: FakeCardKeys = fakeCardKeys(fakeCards(), options);
  const records = vaultRecords(backend.target);
  const vault = new VaultCore({ keys: async () => fakeVaultKeys(fakeAccount(1)), records, target: backend.target, store: memoryStore(), now: () => clock.now });
  const cards = new CardStore({ keys: async () => keys, vault, records, store: memoryStore(), now: () => clock.now });
  const added = await cards.addCard({ number: DIGITS, month: 8, year: 2031, name: "Ana Lopez" });
  const cardId = added.ok ? added.card.id : "";
  const chat = payChat(clock);
  const recognisers = options.recognisers ?? [TEST_RECOGNISER];
  const core = new PayCore({ chat: chat.chat, cards, recognisers, now: () => clock.now, later: () => () => undefined });
  return { clock, keys, cards, cardId, chat, core };
}

/** Everything JavaScript holds of the payment here: the card's state, and every frame this device sent. */
function seen(core: PayCore, sent: readonly unknown[]): string {
  return JSON.stringify({ cards: core.getSnapshot(), sent });
}

describe("a request reaching the device", () => {
  // pay-fix-8: the read of the card store is the JavaScript thread's work, and the sheet is what the person waits for.
  it("reads the card store again only after the sheet's turn, never in the request's own frame", async () => {
    const { clock, cards, chat } = await phone();
    const timers: { readonly ms: number; readonly run: () => void }[] = [];
    const refresh = vi.spyOn(cards, "refresh");
    const core = new PayCore({
      chat: chat.chat,
      cards,
      recognisers: [TEST_RECOGNISER],
      now: () => clock.now,
      later: (ms, run) => {
        timers.push({ ms, run });
        return () => undefined;
      },
    });
    chat.feed(request());
    expect(core.card("pay-1")?.phase).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
    const read = timers.find((timer) => timer.ms === REFRESH_AFTER_MS);
    expect(read).toBeDefined();
    read?.run();
    expect(refresh).toHaveBeenCalledTimes(1);
    core.dispose();
  });

  it("does not read the card store under an approval already on its way", async () => {
    const { clock, cards, chat } = await phone();
    const timers: { readonly ms: number; readonly run: () => void }[] = [];
    const refresh = vi.spyOn(cards, "refresh");
    const core = new PayCore({
      chat: chat.chat,
      cards,
      recognisers: [TEST_RECOGNISER],
      now: () => clock.now,
      later: (ms, run) => {
        timers.push({ ms, run });
        return () => undefined;
      },
    });
    chat.feed(request("paying", { mine: true }));
    timers.find((timer) => timer.ms === REFRESH_AFTER_MS)?.run();
    expect(refresh).not.toHaveBeenCalled();
    core.dispose();
  });
});

describe("paying from the card store", () => {
  it("writes the card from the request alone, and offers the cards by their labels", async () => {
    const { chat, core, cardId } = await phone();
    chat.feed(request());
    expect(core.card("pay-1")).toMatchObject({
      phase: "open",
      site: "shop.example.com",
      merchant: "example.com",
      amount: 4599,
      currency: "USD",
      cards: [{ id: cardId, last4: "4444", brand: "mastercard" }],
    });
    expect(core.card("pay-1")?.withheld).toBeUndefined();
    expect(money({ amount: 4599, currency: "USD" })).toBe("$45.99");
    expect(money({ amount: 4599, currency: "JPY" })).toBe("¥4,599");
  });

  // pay-diag-7: the card carries what the edge says of how often the task asked and whether the Chrome link is there, as it says it.
  it("carries how many times the task asked and whether the Chrome link is away, and moves with each frame", async () => {
    const { chat, core } = await phone();
    chat.feed(request());
    expect(core.card("pay-1")).toMatchObject({ phase: "open", asked: 1, link: "up" });
    chat.feed(request("open", { asked: 2 }));
    expect(core.card("pay-1")).toMatchObject({ phase: "open", asked: 2, link: "up" });
    chat.feed(request("open", { asked: 2, link: "away" }));
    expect(core.card("pay-1")).toMatchObject({ phase: "open", asked: 2, link: "away" });
    chat.feed(request("open", { asked: 2 }));
    expect(core.card("pay-1")).toMatchObject({ link: "up" });
    chat.feed(request("ended", { asked: 2 }));
    expect(core.card("pay-1")?.phase).toBe("ended");
  });

  // owner-pay-9: every device says a second payment from what the server knows, not from what one phone happened to see.
  it("carries when the earlier purchase this one repeats ended, as your Sylo says it, and nothing for a first one", async () => {
    const { chat, core } = await phone();
    chat.feed(request());
    expect(core.card("pay-1")).not.toHaveProperty("repeat");
    chat.feed(request("open", { repeat: 1_791_000_000_000 }));
    expect(core.card("pay-1")).toMatchObject({ phase: "open", repeat: 1_791_000_000_000 });
  });

  it("takes the code into the core once, signs with the presence key, and holds neither the code nor the number in JavaScript", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    expect(keys.codes.map((given) => given.code)).toEqual([CODE]);
    expect(keys.actions).toEqual([
      {
        card: cardId,
        exp: NOW + 600_000,
        request: {
          id: "pay-1",
          run: "run-7",
          merchant: "example.com",
          amount: 4599,
          currency: "USD",
          top: "https://shop.example.com",
          recogniser: "pay-example",
          host: "api.pay.example",
          expires: NOW + 600_000,
        },
      },
    ]);
    expect(keys.prompts).toEqual(["Pay $45.99 at shop.example.com"]);
    const approved = chat.sent.find((frame) => frame.type === "pay_approve");
    expect(approved?.type === "pay_approve" && new TextDecoder().decode(decodeBase64url(approved.action))).toBe("action:pay-1:4599");
    expect(core.card("pay-1")).toMatchObject({ phase: "sent", picked: cardId });
    // nothing JavaScript holds of it, nor anything sent, has the code or the card: the seam's stand-in saw no full open
    expect(seen(core, chat.sent)).not.toContain(CODE);
    expect(seen(core, chat.sent)).not.toContain(DIGITS);
    // nor which card it was: only this device knows which one the person picked
    expect(JSON.stringify(chat.sent)).not.toContain(cardId);
    expect(keys.openedWhole).toEqual([]);
  });

  it("sends the held request once from the core, to the recogniser's host, and hands back only the processor's answer", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("approved", { mine: true }), request("paying", { mine: true }), held());
    await settle();
    expect(keys.sends).toHaveLength(1);
    const [send] = keys.sends;
    expect(send?.recogniser).toBe(TEST_RECOGNISER);
    expect(send?.request.url).toBe("https://api.pay.example/v1/intents/pi_1/confirm");
    expect(send?.code.used).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "pay_answer")).toEqual([
      {
        type: "pay_answer",
        requestId: "pay-1",
        status: 200,
        headers: [["content-type", "application/json"]],
        body: expect.any(String),
      },
    ]);
    const answer = chat.sent.find((frame) => frame.type === "pay_answer");
    expect(answer?.type === "pay_answer" && decodeBase64url(answer.body ?? "")).toEqual(ANSWER_BODY);
    // the sync holds the request again after a reconnect: never sent again
    chat.disconnect();
    chat.connect(request("paying", { mine: true }), held());
    expect(keys.sends).toHaveLength(1);
    expect(chat.sent.filter((frame) => frame.type === "pay_answer" || frame.type === "pay_failed")).toHaveLength(1);
    chat.feed(request("paid", { mine: true }));
    expect(core.card("pay-1")?.phase).toBe("paid");
    expect(seen(core, chat.sent)).not.toContain(CODE);
  });

  it("leaves the thread free while the card is sent: the code is used up at once, nothing is sent twice, and the answer goes once it comes", async () => {
    const { chat, core, cardId, keys } = await phone();
    let answer = (): void => undefined;
    keys.processor = new Promise<void>((resolve) => {
      answer = resolve;
    });
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("paying", { mine: true }), held());
    await settle();
    expect(keys.sends).toHaveLength(1);
    expect(keys.codes[0]?.used).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "pay_answer" || frame.type === "pay_failed")).toEqual([]);
    chat.feed(held());
    expect(core.card("pay-1")).toBeDefined();
    answer();
    await settle();
    expect(keys.payCalls).toBe(1);
    expect(chat.sent.filter((frame) => frame.type === "pay_answer")).toHaveLength(1);
  });

  it("refuses a held request naming another host than its recogniser's, and sends nothing", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("paying", { mine: true }), held("https://api.pay.example.evil.example/v1/intents/pi_1/confirm"));
    // refused on the phone before its core is asked: the core's own check is the second, never the only one
    expect(keys.payCalls).toBe(0);
    expect(keys.sends).toEqual([]);
    expect(keys.codes[0]?.dropped).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "pay_failed")).toEqual([{ type: "pay_failed", requestId: "pay-1", code: "wrong_host", sent: false }]);
  });

  it("refuses a held request for a payment whose host isn't the recogniser's, even at the recogniser's own address", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request("open", { host: "api.other.example" }));
    expect(core.card("pay-1")).toMatchObject({ cards: [], withheld: "processor" });
    await core.approve("pay-1", cardId, CODE);
    expect(keys.codes).toEqual([]);
    expect(chat.sent.filter((frame) => frame.type === "pay_approve")).toEqual([]);
  });

  it("never sends again once the card may have gone: the outcome is unknown", async () => {
    const { chat, core, cardId, keys } = await phone();
    keys.outcomes.push({ sent: true });
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("paying", { mine: true }), held());
    await settle();
    expect(chat.sent.filter((frame) => frame.type === "pay_failed")).toEqual([{ type: "pay_failed", requestId: "pay-1", code: "outcome_unknown", sent: true }]);
    chat.feed(held());
    chat.disconnect();
    chat.connect(request("paying", { mine: true }), held());
    expect(keys.sends).toHaveLength(1);
    expect(chat.sent.filter((frame) => frame.type === "pay_failed" || frame.type === "pay_answer")).toHaveLength(1);
  });

  it("tells a card that went with an answer the core won't hand back by the core's exact code, as sent, never sent again", async () => {
    const { chat, core, cardId, keys } = await phone();
    keys.outcomes.push({ sent: true, refused: "answer_holds_card" });
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("paying", { mine: true }), held());
    await settle();
    expect(chat.sent.filter((frame) => frame.type === "pay_failed")).toEqual([
      { type: "pay_failed", requestId: "pay-1", code: "answer_holds_card", sent: true },
    ]);
    chat.feed(held());
    expect(keys.sends).toHaveLength(1);
  });

  it("offers the cards and approves on a device that checks with a passcode, or Windows Hello before a TPM key, as with a biometric one", async () => {
    for (const presence of ["passcode", "passkey"] as const) {
      const { chat, core, cardId, keys } = await phone({ presence });
      chat.feed(request());
      expect(core.card("pay-1")?.withheld, presence).toBeUndefined();
      expect(core.card("pay-1")?.cards.map((card) => card.id)).toEqual([cardId]);
      await core.approve("pay-1", cardId, CODE);
      expect(core.card("pay-1"), presence).toMatchObject({ phase: "sent", picked: cardId });
      expect(keys.codes.map((given) => given.code)).toEqual([CODE]);
      expect(keys.prompts).toEqual(["Pay $45.99 at shop.example.com"]);
      expect(chat.sent.filter((frame) => frame.type === "pay_approve")).toHaveLength(1);
    }
  });

  it("offers no card and approves nothing on a device with no check", async () => {
    const { chat, core, cardId, keys } = await phone({ presence: "none" });
    chat.feed(request());
    expect(core.card("pay-1")).toMatchObject({ cards: [], withheld: "no_check" });
    await core.approve("pay-1", cardId, CODE);
    expect(core.card("pay-1")).toMatchObject({ phase: "open", problem: "no_check" });
    expect(keys.codes).toEqual([]);
    expect(chat.sent.filter((frame) => frame.type === "pay_approve")).toEqual([]);
  });

  it("approves nothing while payments are stopped, even when they stop while the check is up", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request(), { type: "pay_stop", on: true, at: NOW });
    expect(core.stop).toEqual({ on: true, pending: false, at: NOW });
    expect(core.card("pay-1")).toMatchObject({ cards: [], withheld: "stopped" });
    await core.approve("pay-1", cardId, CODE);
    expect(core.card("pay-1")?.problem).toBe("stopped");
    expect(keys.codes).toEqual([]);
    chat.feed({ type: "pay_stop", on: false, at: NOW + 1 });
    keys.duringCheck = () => chat.chat.setPayStop(true);
    await core.approve("pay-1", cardId, CODE);
    expect(core.card("pay-1")).toMatchObject({ phase: "open", problem: "stopped" });
    expect(keys.codes[0]?.dropped).toBe(true);
    expect(chat.sent.filter((frame) => frame.type === "pay_approve")).toEqual([]);
    expect(chat.sent).toContainEqual({ type: "pay_stop_set", on: true });
  });

  it("closes the card and drops the code when another device's approval is taken", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed(request("approved"));
    expect(core.card("pay-1")?.phase).toBe("elsewhere");
    expect(keys.codes[0]?.dropped).toBe(true);
    chat.feed(request("paying"), held());
    expect(keys.sends).toEqual([]);
  });

  it("drops the code of an approval your Sylo refused, so the person types it again to approve again", async () => {
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, CODE);
    chat.feed({ type: "pay_refused", requestId: "pay-1", code: "expired" });
    expect(core.card("pay-1")).toMatchObject({ phase: "open", problem: "refused" });
    expect(keys.codes[0]?.dropped).toBe(true);
    await core.approve("pay-1", cardId, "1234");
    expect(keys.codes.map((given) => given.code)).toEqual([CODE, "1234"]);
    expect(chat.sent.filter((frame) => frame.type === "pay_approve")).toHaveLength(2);
  });

  it("answers a held request it holds no code for with nothing sent, and declines as the person closes the card", async () => {
    const { chat, core, keys } = await phone();
    chat.feed(request("paying", { mine: true }), held());
    expect(keys.sends).toEqual([]);
    expect(chat.sent.filter((frame) => frame.type === "pay_failed")).toEqual([{ type: "pay_failed", requestId: "pay-1", code: "no_code", sent: false }]);
    chat.feed(request("open", { requestId: "pay-2", runId: "run-8" }));
    expect(core.decline("pay-2")).toBe(true);
    expect(core.decline("pay-2")).toBe(false);
    expect(chat.sent).toContainEqual({ type: "pay_decline", requestId: "pay-2" });
    expect(core.card("pay-2")?.phase).toBe("declined");
  });

  it("offers no card where the device can't send one, nor a code that isn't 3 or 4 digits", async () => {
    const none = await phone({ sends: false });
    none.chat.feed(request());
    expect(none.core.card("pay-1")).toMatchObject({ cards: [], withheld: "unavailable" });
    const { chat, core, cardId, keys } = await phone();
    chat.feed(request());
    await core.approve("pay-1", cardId, "12");
    expect(core.card("pay-1")?.problem).toBe("code");
    expect(keys.codes).toEqual([]);
  });

  it("says a token recogniser's amount is the page's, carries a follow-up's request, and ends a submitted one (rules 753 to 755)", async () => {
    const { amount: _amount, ...rest } = TEST_RECOGNISER;
    const token: Recogniser = { ...rest, id: "pay-example-token", kind: "token", token: "/id" };
    const { chat, core, cardId } = await phone({ recognisers: [TEST_RECOGNISER, token] });
    chat.feed(request("open", { recogniser: "pay-example-token" }));
    expect(core.card("pay-1")).toMatchObject({ phase: "open", amountFrom: "page", cards: [{ id: cardId }] });
    chat.feed(request("submitted", { recogniser: "pay-example-token" }));
    expect(core.card("pay-1")?.phase).toBe("submitted");
    chat.feed(request("open", { requestId: "pay-2", recogniser: "pay-example-token", follows: "pay-1" }));
    expect(core.card("pay-2")).toMatchObject({ phase: "open", amountFrom: "page", follows: "pay-1" });
    chat.feed(request("open", { requestId: "pay-3", runId: "run-8" }));
    expect(core.card("pay-3")).toMatchObject({ amountFrom: "processor" });
    expect(core.card("pay-3")?.follows).toBeUndefined();
  });
});
