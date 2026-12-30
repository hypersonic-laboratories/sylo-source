// A browser's chats in its key page (client protocol rule 1176; crypto objects rules 389 and 390; the chats spec, rule 55): the talk wraps read and opened
// at the unlock and kept sealed under the purpose `talk`; every op of the closed list through the frame, and nothing off it; the app's origin alone; no
// answer that carries `t`; the drop at every lock; and, after the chats are taken back, the wipe and the refusal for good of that device's id, which a
// new pairing doesn't inherit. The core is core.fixture.ts's fake, whose handles and results carry `t` on purpose, so a page that passed one on whole
// would be caught.

import { describe, expect, it } from "vitest";
import { NEWEST_REUSE_MS } from "./chats.ts";
import { b64, OPEN_MOST, readChats } from "./chats-protocol.ts";
import { FakeTalk, fakeCard, fakeCore, fakeTalkCore, fakeWrap, splitSigned } from "./core.fixture.ts";
import { STORED } from "./device.ts";
import { type FrameWindow, listen } from "./frame.ts";
import { harness, type MemoryStore } from "./harness.fixture.ts";
import { readRequest } from "./protocol.ts";

const APP = "https://app.sylo.im";
const T1 = new Uint8Array(32).fill(0xa1);
const T2 = new Uint8Array(32).fill(0xa2);
const HASH = b64(new Uint8Array(32).fill(3));
const OTHER_CARD = b64(new TextEncoder().encode("the other person's card"));
const BEN = b64(new Uint8Array(32).fill(8));
const CHAT = `d.${"A".repeat(43)}`;
const GROUP = `g.${"B".repeat(22)}`;

async function page(options: { readonly cache?: boolean; readonly talkCore?: false } = {}) {
  const talk = new FakeTalk();
  const core = fakeCore(undefined, options.talkCore === false ? undefined : fakeTalkCore(talk, options.cache === false ? { cache: false } : {}));
  const h = await harness({ core });
  expect((await h.page.join("Chrome on MacBook Pro")).ok).toBe(true);
  const vault = h.page.vault;
  if (vault === undefined) {
    throw new Error("the join unlocks");
  }
  talk.device = vault.device;
  talk.account = vault.account;
  return { ...h, talk, device: vault.device, account: vault.account };
}

type Rig = Awaited<ReturnType<typeof page>>;

/** Serves wraps of `ts` (number 1 up) for the page's device and unlocks again, so the page reads them. */
async function given(rig: Rig, ts: readonly Uint8Array[] = [T1], device: Uint8Array = rig.device): Promise<void> {
  rig.world.talkWraps = ts.map((t, index) => ({ rotations: 0, n: index + 1, envelope: fakeWrap({ device, rotations: 0, n: index + 1, t }) }));
  rig.page.lock();
  expect(await rig.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
}

const card = (rig: Rig, t: Uint8Array = T1, n = 1) => b64(fakeCard({ account: rig.account, rotations: 0, n, t }));

/** The page in its frame: what the app's window sends, and every message the page posts back. */
function framed(rig: Rig) {
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  const posted: { message: unknown; origin: string }[] = [];
  const parent = { postMessage: (message: unknown, origin: string) => posted.push({ message, origin }) };
  const win: FrameWindow = {
    parent,
    addEventListener: (type, listener) => windowTarget.addEventListener(type, listener as unknown as EventListener),
    document: { addEventListener: (type, listener) => documentTarget.addEventListener(type, listener as unknown as EventListener) },
  };
  listen(win, rig.page, APP);
  let next = 0;
  const send = async (data: Record<string, unknown>, from: { origin?: string; source?: unknown } = {}) => {
    next += 1;
    const id = `r${next}`;
    windowTarget.dispatchEvent(Object.assign(new Event("message"), { origin: from.origin ?? APP, source: from.source ?? parent, data: { v: 1, id, ...data } }));
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return posted
      .map(({ message }) => message as { id?: string; ok?: boolean; code?: string; result?: Record<string, unknown> })
      .find((each) => each.id === id);
  };
  return { send, posted, parent };
}

/** Every op of rule 1176's list, as the app's chat engine would send it. */
function everyOp(rig: Rig): Record<string, unknown>[] {
  const own = b64(rig.account);
  const talk = { rotations: 0, n: 1 };
  const log = { n: 2, id: HASH };
  const seen = { seq: 0, run: HASH };
  const named = { n: 1, hash: HASH };
  return [
    { op: "talk_numbers" },
    {
      op: "talk_open",
      talk,
      items: [
        { kind: "key_set", chat: CHAT, epoch: 1, set: HASH, card: OTHER_CARD },
        { kind: "key_set", chat: GROUP, epoch: 2, set: HASH, card: OTHER_CARD, checks: [{ epoch: 1, check: HASH }] },
        { kind: "message", chat: CHAT, epoch: 1, from: BEN, id: b64(new Uint8Array(16)), envelope: HASH, card: OTHER_CARD },
        { kind: "invite", chat: GROUP, invite: 4, box: HASH, named },
        { kind: "group_name", chat: GROUP, epoch: 2, set: HASH, card: OTHER_CARD, named, people: [{ account: BEN, name: named }] },
        { kind: "member_name", chat: GROUP, account: BEN, n: 5, sealed: HASH, me: HASH, epoch: 2, invite: 4 },
      ],
    },
    { op: "talk_make", card: card(rig), make: { kind: "key_set", chat: CHAT, epoch: 1, others: [OTHER_CARD], log, at: 5 } },
    {
      op: "talk_make",
      card: card(rig),
      make: {
        kind: "key_set",
        chat: GROUP,
        epoch: 3,
        others: [OTHER_CARD],
        log,
        at: 5,
        group: { out: [], missed: [{ account: BEN, epoch: 2 }], names: { name: "Friday", salt: HASH, n: 1, people: [] } },
      },
    },
    {
      op: "talk_make",
      card: card(rig),
      make: { kind: "message", chat: CHAT, epoch: 1, id: null, count: 1, prev: HASH, words: "Hi Ben", seen, log, at: 6 },
    },
    {
      op: "talk_make",
      card: card(rig),
      make: {
        kind: "message",
        chat: GROUP,
        epoch: 3,
        id: null,
        count: 2,
        prev: HASH,
        words: "Hi all",
        reply: b64(new Uint8Array(16)),
        seen,
        log,
        at: 6,
        mentions: [BEN],
      },
    },
    { op: "talk_make", card: card(rig), make: { kind: "removal", chat: CHAT, id: b64(new Uint8Array(16)), at: 7 } },
    { op: "talk_make", card: card(rig), make: { kind: "card_entries", chat: CHAT, log, brings: OTHER_CARD, line: [HASH], cut: seen, at: 8 } },
    { op: "talk_make", card: card(rig), make: { kind: "alert", chat: CHAT, id: b64(new Uint8Array(16)), words: "Hi Ben", to: OTHER_CARD, at: 9 } },
    { op: "talk_make", card: card(rig), make: { kind: "group_alert", chat: GROUP, id: b64(new Uint8Array(16)), words: "Hi all", to: [OTHER_CARD], at: 9 } },
    { op: "chats_seal", slot: "chat:1", plaintext: b64(new TextEncoder().encode("what waits to be sent")) },
    { op: "chats_open", slot: "#index", envelope: b64(new TextEncoder().encode("#index\nsealed")) },
    { op: "chat_proof", method: "POST", target: `/chats/${own}/pass`, body: b64(new TextEncoder().encode('{"with":"x"}')) },
    { op: "chat_proof", method: "GET", target: `/chats/${own}/list?after=abc&kinds=group`, body: "" },
    { op: "chat_proof", method: "POST", target: `/chats/${own}/set`, body: b64(new TextEncoder().encode('{"fresh":true}')) },
    { op: "chat_proof", method: "GET", target: `/chats/${own}/live?kinds=group`, body: "" },
  ];
}

describe("the talk wraps at the unlock", () => {
  it("opens each wrap, keeps the secrets sealed under the purpose talk, and opens them again from the store at the next unlock", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    expect(rig.talk.opened).toEqual(["0/1", "0/2"]);
    expect(rig.world.asked).toContain("get_talk_wraps 200");
    const sealed = await rig.store.get(STORED.talk);
    expect(sealed).toBeDefined();
    for (const t of [T1, T2]) {
      expect(Buffer.from(sealed ?? new Uint8Array()).includes(Buffer.from(t))).toBe(false);
      expect(
        Buffer.from(sealed ?? new Uint8Array())
          .toString()
          .includes(b64(t)),
      ).toBe(false);
    }
    // From the store, with no wrap opened again: the same numbers.
    rig.talk.opened.length = 0;
    rig.page.lock();
    await rig.page.unlock();
    expect(rig.talk.opened).toEqual([]);
    const numbers = await framed(rig).send({ op: "talk_numbers" });
    expect(numbers?.result?.chats).toEqual({
      numbers: [1, 2].map((n) => ({ rotations: 0, n, pk: expect.any(String), spk: expect.any(String) })),
    });
  });

  it("takes no wrap for another device, and holds no chats then", async () => {
    const rig = await page();
    await given(rig, [T1], new Uint8Array(16).fill(0xee));
    expect(rig.talk.opened).toEqual([]);
    expect(await rig.store.get(STORED.talk)).toBeUndefined();
    expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "no_chats" });
  });

  it("changes nothing on an answer that isn't one: the network down, or production's closed routes", async () => {
    const rig = await page();
    await given(rig, [T1]);
    for (const failing of ["closed", "network"]) {
      rig.world.talkRefusal = failing;
      rig.page.lock();
      await rig.page.unlock();
      expect(await rig.store.get(STORED.talk)).toBeDefined();
      expect(await rig.store.get(STORED.talkRefused)).toBeUndefined();
      expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: true });
    }
  });

  it("a module without chats unlocks as before and answers every chat op no_chats", async () => {
    const rig = await page({ talkCore: false });
    rig.page.lock();
    expect(await rig.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    expect(rig.world.asked).not.toContain("get_talk_wraps 200");
    const frame = framed(rig);
    for (const data of everyOp(rig)) {
      expect(await frame.send(data)).toMatchObject({ ok: false, code: "no_chats" });
    }
  });
});

describe("rule 1176's list, through the frame", () => {
  it("answers every op on the list, each with what the core gave", async () => {
    const rig = await page();
    await given(rig);
    const frame = framed(rig);
    for (const data of everyOp(rig)) {
      const answer = await frame.send(data);
      expect(answer, JSON.stringify(data)).toMatchObject({ ok: true, result: { state: "unlocked" } });
      const chats = answer?.result?.chats as Record<string, unknown>;
      expect(Object.keys(chats), JSON.stringify(data)).not.toContain("refused");
    }
    // The opens, each answered on its own.
    const opened = (await frame.send(everyOp(rig)[1] ?? {}))?.result?.chats as { opened: { ok: boolean; kind: string }[] };
    expect(opened.opened.map((one) => [one.ok, one.kind])).toEqual([
      [true, "key_set"],
      [true, "key_set"],
      [true, "message"],
      [true, "invite"],
      [true, "group_name"],
      [true, "member_name"],
    ]);
    expect(opened.opened[2]).toMatchObject({ message: { words: "hello from a phone", from: BEN, card: { rotations: 0, n: 1 } } });
    // A make is under the page's own chain and the card the page checked, and the handle of that card's number.
    const handle = rig.talk.handles.find((each) => each.n === 1 && !each.dropped);
    const made = handle?.calls.find((call) => call.call === "sealMessage");
    expect(made?.input.chain).toBe(rig.page.vault?.chain());
    expect(b64(made?.input.newest as Uint8Array)).toBe(card(rig));
    // The proof is the background key's, over exactly the method, target and body the app gave.
    const target = `/chats/${b64(rig.account)}/list?after=abc&kinds=group`;
    const proof = (await frame.send({ op: "chat_proof", method: "GET", target, body: "" }))?.result?.chats as { proof: string };
    const digest = rig.crypto.requestDigest({ method: "GET", target, body: new Uint8Array() });
    expect(Buffer.from(splitSigned(new Uint8Array(Buffer.from(proof.proof, "base64url"))).body).includes(Buffer.from(digest))).toBe(true);
  });

  it("answers an open of a number it doesn't hold, and a make under a card it can't use, with the code alone", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    const make = { kind: "removal", chat: CHAT, id: b64(new Uint8Array(16)), at: 7 };
    expect(
      (await frame.send({ op: "talk_open", talk: { rotations: 0, n: 9 }, items: [{ kind: "key_set", chat: CHAT, epoch: 1, set: HASH, card: OTHER_CARD }] }))
        ?.result?.chats,
    ).toEqual({
      refused: "unknown_key",
    });
    // Another account's card, as the app might say it: checked on the page's own chain and refused.
    const theirs = b64(fakeCard({ account: new Uint8Array(32).fill(4), rotations: 0, n: 1, t: T1 }));
    expect((await frame.send({ op: "talk_make", card: theirs, make }))?.result?.chats).toEqual({ refused: "wrong_account" });
    // A card of the number held whose keys aren't the held secret's: a planted wrap, or a card for another secret, signs nothing.
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 1), make }))?.result?.chats).toEqual({ refused: "unknown_key" });
    // Once the newest card is checked, an older one makes nothing more.
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    // A card of a number it doesn't hold: the page reads its wraps once more, and still has none. The card passed the check, so it is the mark now.
    const asked = rig.world.asked.filter((each) => each.startsWith("get_talk_wraps")).length;
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 7), make }))?.result?.chats).toEqual({ refused: "unknown_key" });
    expect(rig.world.asked.filter((each) => each.startsWith("get_talk_wraps")).length).toBe(asked + 1);
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toEqual({ refused: "stale_card" });
  });

  it("refuses every op off the list, and every member off an op's", async () => {
    const rig = await page();
    await given(rig);
    const frame = framed(rig);
    const own = b64(rig.account);
    const log = { n: 2, id: HASH };
    const seen = { seq: 0, run: HASH };
    const offList: Record<string, unknown>[] = [
      // ops that aren't on it
      { op: "talk_seal_alert_keys", card: card(rig) },
      { op: "talk_secret", talk: { rotations: 0, n: 1 } },
      { op: "talk_wrap", talk: { rotations: 0, n: 1 } },
      { op: "chat_make_group", card: card(rig) },
      // makes that aren't on it: an own card entry, a group's beginning, a member entry, the phone's alert keys
      { op: "talk_make", card: card(rig), make: { kind: "card_entries", chat: CHAT, log, brings: null, line: [], cut: seen, at: 8 } },
      { op: "talk_make", card: card(rig), make: { kind: "card_entries", chat: CHAT, log, brings: OTHER_CARD, line: [], cut: seen, at: 8, other: HASH } },
      { op: "talk_make", card: card(rig), make: { kind: "group", chat: GROUP, line: [], name: "x", me: "y", at: 1 } },
      { op: "talk_make", card: card(rig), make: { kind: "member_entry", chat: GROUP, log, of: BEN, at: 1 } },
      { op: "talk_make", card: card(rig), make: { kind: "alert_keys", alertPk: HASH, people: [] } },
      { op: "talk_make", card: card(rig), make: { kind: "__proto__" } },
      // the right op with a member too many, or one missing
      { op: "talk_numbers", talk: { rotations: 0, n: 1 } },
      { op: "talk_make", card: card(rig), make: { kind: "removal", chat: CHAT, id: HASH, at: 7, secret: HASH } },
      { op: "talk_make", make: { kind: "removal", chat: CHAT, id: HASH, at: 7 } },
      { op: "talk_open", talk: { rotations: 0, n: 1 }, items: [] },
      {
        op: "talk_open",
        talk: { rotations: 0, n: 1 },
        items: Array.from({ length: OPEN_MOST + 1 }, () => ({ kind: "key_set", chat: CHAT, epoch: 1, set: HASH, card: OTHER_CARD })),
      },
      { op: "talk_open", talk: { rotations: 0, n: 1 }, items: [{ kind: "alert", chat: CHAT, epoch: 1, sealed: HASH }] },
      {
        op: "talk_open",
        talk: { rotations: 0, n: 1 },
        items: [{ kind: "message", chat: "not a chat", epoch: 1, from: BEN, id: HASH, envelope: HASH, card: OTHER_CARD }],
      },
      { op: "chats_seal", slot: "a slot with spaces", plaintext: HASH },
      { op: "chats_seal", slot: "x".repeat(227), plaintext: HASH },
      // proofs for anything but the four routes of this account's own object
      { op: "chat_proof", method: "GET", target: `/chats/${BEN}/list`, body: "" },
      { op: "chat_proof", method: "POST", target: `/chats/${own}/list`, body: "" },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/pass`, body: "" },
      { op: "chat_proof", method: "PUT", target: `/chats/${own}/set`, body: "" },
      { op: "chat_proof", method: "POST", target: `/chat/${CHAT}/messages`, body: "" },
      { op: "chat_proof", method: "GET", target: `/v1/talk-wraps/${b64(rig.device)}`, body: "" },
      // biome-ignore lint/security/noSecrets: a route's path, not a secret.
      { op: "chat_proof", method: "GET", target: "/v1/bundle?from=0", body: "" },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/list?page=2`, body: "" },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/live?kinds=direct`, body: "" },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/list?after=a&after=b`, body: "" },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/list`, body: HASH },
      { op: "chat_proof", method: "GET", target: `/chats/${own}/list/more`, body: "" },
      { op: "chat_proof", method: "GET", target: `//chats/${own}/list`, body: "" },
      { op: "chat_proof", method: "POST", target: `/chats/${own}/pass`, body: b64(new Uint8Array(1025)) },
    ];
    for (const data of offList) {
      expect(await frame.send(data), JSON.stringify(data).slice(0, 200)).toMatchObject({ ok: false, code: "bad_request" });
    }
    // Nothing off the list reached a handle.
    expect(rig.talk.handles.flatMap((each) => each.calls)).toEqual([]);
  });

  it("answers no other origin and no other window", async () => {
    const rig = await page();
    await given(rig);
    const frame = framed(rig);
    expect(await frame.send({ op: "talk_numbers" }, { origin: "https://evil.example" })).toBeUndefined();
    expect(await frame.send({ op: "talk_numbers" }, { origin: "https://keys.sylo.im" })).toBeUndefined();
    expect(await frame.send({ op: "talk_numbers" }, { source: { postMessage: () => undefined } })).toBeUndefined();
    const own = b64(rig.account);
    expect(
      await frame.send({ op: "chat_proof", method: "GET", target: `/chats/${own}/list`, body: "" }, { origin: "https://app.sylo.im.evil.example" }),
    ).toBeUndefined();
    expect(frame.posted.map(({ message }) => message)).toEqual([]);
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: true });
    expect(new Set(frame.posted.map(({ origin }) => origin))).toEqual(new Set([APP]));
  });

  it("never sends t, a handle or any bytes but base64url in any message, whatever the core's results carry", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    for (const data of everyOp(rig)) {
      await frame.send(data);
    }
    rig.page.lock();
    await frame.send({ op: "talk_numbers" });
    // The core's results carried `t` beside each member, its handles too: none of it crossed.
    const sent = JSON.stringify(frame.posted.map(({ message }) => message));
    for (const t of [T1, T2]) {
      expect(sent).not.toContain(b64(t));
      expect(sent).not.toContain(Buffer.from(t).toString("hex"));
      expect(sent).not.toContain(Buffer.from(t).toString("base64"));
    }
    const walk = (value: unknown): void => {
      expect(value instanceof Uint8Array || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || typeof value === "function").toBe(false);
      if (typeof value === "object" && value !== null) {
        expect([Object.prototype, Array.prototype, null]).toContain(Object.getPrototypeOf(value));
        for (const member of Object.values(value)) {
          walk(member);
        }
      }
    };
    for (const { message } of frame.posted) {
      walk(message);
    }
    expect(frame.posted.length).toBeGreaterThan(everyOp(rig).length);
  });
});

describe("the lock", () => {
  it("drops every talk handle at a lock, and answers locked until the next unlock", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: true });
    const live = rig.talk.handles.filter((each) => !each.dropped);
    expect(live).toHaveLength(2);
    rig.page.lock();
    expect(live.every((each) => each.dropped)).toBe(true);
    for (const data of everyOp(rig)) {
      expect(await frame.send(data)).toMatchObject({ ok: false, code: "locked" });
    }
    // The idle lock too: past the deadline the page locks before it answers.
    await rig.page.unlock();
    rig.clock.pass(16 * 60 * 1000);
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "locked" });
    expect(rig.talk.handles.every((each) => each.dropped)).toBe(true);
  });

  it("wipes the talk secrets with the rest at sign-out and when the device was removed", async () => {
    for (const end of ["retire", "removed"] as const) {
      const rig = await page();
      await given(rig);
      if (end === "retire") {
        await rig.page.retire();
      } else {
        await rig.page.removed();
      }
      expect(rig.talk.handles.every((each) => each.dropped)).toBe(true);
      expect(await rig.store.get(STORED.talk)).toBeUndefined();
      expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "no_chats" });
    }
  });

  it("a lock that comes while the wraps are read holds nothing of them", async () => {
    const rig = await page();
    rig.world.talkWraps = [{ rotations: 0, n: 1, envelope: fakeWrap({ device: rig.device, rotations: 0, n: 1, t: T1 }) }];
    rig.page.lock();
    const relay = rig.world.relay;
    const getTalkWraps = relay.getTalkWraps.bind(relay);
    (relay as { getTalkWraps: typeof relay.getTalkWraps }).getTalkWraps = async (...args) => {
      rig.page.lock();
      return getTalkWraps(...args);
    };
    expect(await rig.page.unlock()).toMatchObject({ ok: false, code: "locked" });
    expect(rig.talk.handles.every((each) => each.dropped)).toBe(true);
    expect(rig.page.vault).toBeUndefined();
  });
});

describe("after the chats are taken back (crypto objects rule 389)", () => {
  it("wipes what it held on an answer with no wrap at all, and refuses for good any wrap for that device's id", async () => {
    const rig = await page();
    await given(rig, [T1]);
    const frame = framed(rig);
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: true });
    await given(rig, []);
    expect(await rig.store.get(STORED.talk)).toBeUndefined();
    expect(await rig.store.get(STORED.talkRefused)).toEqual(rig.device);
    expect(rig.talk.handles.every((each) => each.dropped)).toBe(true);
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "no_chats" });
    // A server that serves wraps again hands it nothing: it opens none.
    rig.talk.opened.length = 0;
    await given(rig, [T1, T2]);
    expect(rig.talk.opened).toEqual([]);
    expect(await rig.store.get(STORED.talk)).toBeUndefined();
    for (const data of everyOp(rig)) {
      expect(await frame.send(data)).toMatchObject({ ok: false, code: "no_chats" });
    }
    // Locked, it says so too: no unlock gives it chats again.
    rig.page.lock();
    expect(await frame.send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "no_chats" });
  });

  it("a browser never given chats refuses nothing: an empty answer leaves no refusal, and it takes the first wraps it is served", async () => {
    const rig = await page();
    await given(rig, []);
    await given(rig, []);
    expect(await rig.store.get(STORED.talkRefused)).toBeUndefined();
    expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: false, code: "no_chats" });
    await given(rig, [T1]);
    expect(rig.talk.opened).toEqual(["0/1"]);
    expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: true });
  });

  it("the refusal is the device id's: the same browser paired again, as a new device, takes its chats anew", async () => {
    const rig = await page();
    await given(rig, [T1]);
    await given(rig, []);
    expect(await rig.store.get(STORED.talkRefused)).toEqual(rig.device);
    const old = rig.device;
    // Signed out, then paired again: a new device, with a new id.
    await rig.page.retire();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await rig.page.join("Chrome on MacBook Pro")).toMatchObject({ ok: true, result: { state: "unlocked" } });
    const vault = rig.page.vault;
    expect(vault).toBeDefined();
    const device = vault?.device ?? new Uint8Array();
    expect(Buffer.from(device).equals(Buffer.from(old))).toBe(false);
    rig.talk.device = device;
    // Even with the old id's refusal still lying in the store, it isn't this device's.
    await rig.store.replace({ [STORED.talkRefused]: old });
    await given({ ...rig, device }, [T2], device);
    expect(await framed(rig).send({ op: "talk_numbers" })).toMatchObject({ ok: true, result: { chats: { numbers: [{ rotations: 0, n: 1 }] } } });
    expect(await rig.store.get(STORED.talk)).toBeDefined();
  });
});

describe("the store of chats", () => {
  it("seals and opens a slot's envelope for the app, and is unsupported where the core has no such seal for a web device", async () => {
    const rig = await page();
    await given(rig);
    const frame = framed(rig);
    const sealed = await frame.send({ op: "chats_seal", slot: "chat:1", plaintext: b64(new TextEncoder().encode("hi")) });
    expect(sealed).toMatchObject({ ok: true, result: { chats: { sealed: expect.any(String) } } });
    const envelope = (sealed?.result?.chats as { sealed?: string } | undefined)?.sealed ?? "";
    expect(await frame.send({ op: "chats_open", slot: "chat:1", envelope })).toMatchObject({
      ok: true,
      result: { chats: { plaintext: b64(new TextEncoder().encode("kept")) } },
    });
    // One slot's envelope never opens as another's.
    expect(await frame.send({ op: "chats_open", slot: "chat:2", envelope })).toMatchObject({ ok: true, result: { chats: { refused: "wrong_context" } } });

    const bare = await page({ cache: false });
    await given(bare);
    const plain = framed(bare);
    expect(await plain.send({ op: "chats_seal", slot: "chat:1", plaintext: HASH })).toMatchObject({ ok: false, code: "unsupported" });
    expect(await plain.send({ op: "chats_open", slot: "chat:1", envelope: HASH })).toMatchObject({ ok: false, code: "unsupported" });
  });
});

describe("the reader", () => {
  it("reads each op of the list from the app's window alone, and nothing from anyone else", () => {
    const parent = { name: "the app's window" };
    const expected = { origin: APP, source: parent };
    expect(readRequest({ origin: APP, source: parent, data: { v: 1, id: "a", op: "talk_numbers" } }, expected)).toEqual({
      v: 1,
      id: "a",
      op: "talk_numbers",
      chats: { op: "talk_numbers" },
    });
    expect(readRequest({ origin: "https://evil.example", source: parent, data: { v: 1, id: "a", op: "talk_numbers" } }, expected)).toBeUndefined();
    const read = readRequest({ origin: APP, source: parent, data: { v: 1, id: "b", op: "chats_seal", slot: "#index", plaintext: HASH } }, expected) as {
      chats?: { plaintext?: Uint8Array };
    };
    expect(read.chats?.plaintext).toEqual(new Uint8Array(32).fill(3));
  });
});

describe("the high-water mark of the newest card (rule 390)", () => {
  const make = { kind: "removal", chat: CHAT, id: b64(new Uint8Array(16)), at: 7 };
  const mark = (store: MemoryStore) => store.get(STORED.talkNewest);

  /** The same browser after a reload: a new page over the same store, backend and passkey, unlocked. */
  async function reloaded(rig: Rig): Promise<Rig> {
    const talk = new FakeTalk();
    talk.device = rig.device;
    talk.account = rig.account;
    const h = await harness({ core: fakeCore(undefined, fakeTalkCore(talk)), store: rig.store, world: rig.world });
    h.authenticator.credentials.push(...rig.authenticator.credentials);
    expect(await h.page.unlock()).toMatchObject({ ok: true, result: { state: "unlocked" } });
    return { ...h, talk, device: rig.device, account: rig.account };
  }

  it("refuses, after a reload, a card older than one checked before it, before the app says the newer one", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    expect((await framed(rig).send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    rig.page.lock();
    const again = await reloaded(rig);
    expect((await framed(again).send({ op: "talk_make", card: card(again, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(again.talk.handles.flatMap((each) => each.calls)).toEqual([]);
    expect((await framed(again).send({ op: "talk_make", card: card(again, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
  });

  it("keeps the mark across a lock and an unlock of the same page", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    rig.page.lock();
    expect(await rig.page.unlock()).toMatchObject({ ok: true });
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
  });

  it("is wiped with the rest at sign-out and when the device was removed, and the next device starts from none", async () => {
    for (const end of ["retire", "removed"] as const) {
      const rig = await page();
      await given(rig, [T1, T2]);
      await framed(rig).send({ op: "talk_make", card: card(rig, T2, 2), make });
      expect(await mark(rig.store)).toBeDefined();
      if (end === "retire") {
        await rig.page.retire();
      } else {
        await rig.page.removed();
      }
      expect(await mark(rig.store)).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect((await rig.page.join("Chrome on MacBook Pro")).ok).toBe(true);
      const device = rig.page.vault?.device ?? new Uint8Array();
      rig.talk.device = device;
      await given({ ...rig, device }, [T1], device);
      expect((await framed(rig).send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    }
  });

  it("moves the mark in memory only once the store took it: a write that failed is written again by the next make", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    const replace = rig.store.replace.bind(rig.store);
    const writes: { failing: boolean } = { failing: true };
    rig.store.replace = async (entries) => {
      if (writes.failing && STORED.talkNewest in entries) {
        throw new Error("the store is full");
      }
      await replace(entries);
    };
    expect(await frame.send({ op: "talk_make", card: card(rig, T2, 2), make })).toMatchObject({ ok: false, code: "damaged" });
    expect(await mark(rig.store)).toBeUndefined();
    writes.failing = false;
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect((await mark(rig.store))?.subarray(16)).toEqual(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 2));
  });

  it("refuses a make whose card was passed over by another make's raise while it waited", async () => {
    const rig = await page();
    // The page holds number 2 alone, so a make under card 1 reads the wraps again, and waits there.
    rig.world.talkWraps = [{ rotations: 0, n: 2, envelope: fakeWrap({ device: rig.device, rotations: 0, n: 2, t: T2 }) }];
    rig.page.lock();
    await rig.page.unlock();
    expect(rig.talk.opened).toEqual(["0/2"]);
    rig.world.talkWraps = [1, 2].map((n) => ({ rotations: 0, n, envelope: fakeWrap({ device: rig.device, rotations: 0, n, t: n === 1 ? T1 : T2 }) }));
    const relay = rig.world.relay;
    const getTalkWraps = relay.getTalkWraps.bind(relay);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    (relay as { getTalkWraps: typeof relay.getTalkWraps }).getTalkWraps = async (...args) => {
      await held;
      return getTalkWraps(...args);
    };
    const ask = (n: number, t: Uint8Array) => {
      const read = readChats("talk_make", { card: card(rig, t, n), make });
      if (read === undefined) {
        throw new Error("a make the reader takes");
      }
      return rig.page.chats(read);
    };
    const older = ask(1, T1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await ask(2, T2)).toMatchObject({ ok: true, result: { chats: { made: { kind: "removal" } } } });
    release();
    expect(await older).toMatchObject({ ok: true, result: { chats: { refused: "stale_card" } } });
    expect(rig.talk.handles.filter((each) => each.n === 1).flatMap((each) => each.calls)).toEqual([]);
  });

  it("is raised by a card that passed the check alone: never by one that didn't, nor by the number of a secret held", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    // Holding number 2 raises nothing.
    expect(await mark(rig.store)).toBeUndefined();
    // Another account's card of a far higher number is refused and leaves the mark where it was.
    const theirs = b64(fakeCard({ account: new Uint8Array(32).fill(4), rotations: 3, n: 50, t: T2 }));
    expect((await frame.send({ op: "talk_make", card: theirs, make }))?.result?.chats).toEqual({ refused: "wrong_account" });
    expect(await mark(rig.store)).toBeUndefined();
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    const kept = await mark(rig.store);
    expect(kept?.subarray(16)).toEqual(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 1));
    expect(kept?.subarray(0, 16)).toEqual(rig.device);
  });
});

describe("the newest card the page fetches itself (backend API rules 148 and 237)", () => {
  const make = { kind: "removal", chat: CHAT, id: b64(new Uint8Array(16)), at: 7 };
  const markOf = async (store: MemoryStore) => (await store.get(STORED.talkNewest))?.subarray(16);
  const number = (n: number) => Uint8Array.of(0, 0, 0, 0, 0, 0, 0, n);
  const stored = (rig: Rig, n: number, t: Uint8Array = T2) => fakeCard({ account: rig.account, rotations: 0, n, t });
  const madeUnder = (rig: Rig, n: number) => rig.talk.handles.filter((each) => each.n === n).flatMap((each) => each.calls);

  it("refuses a card older than the account's newest the first time it sees one, fetched at the unlock or just before the make", async () => {
    // The backend holds card 2 at the unlock: the page fetches it there, and a fetch that then fails, past the reuse, takes nothing back.
    const rig = await page();
    rig.world.ownTalkCard = stored(rig, 2);
    await given(rig, [T1, T2]);
    expect(await markOf(rig.store)).toEqual(number(2));
    rig.world.ownTalkRefusal = "rate_limited";
    rig.clock.pass(NEWEST_REUSE_MS);
    expect((await framed(rig).send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(madeUnder(rig, 1)).toEqual([]);
    expect(rig.world.asked.at(-1)).toBe("get_person rate_limited");
    // Card 2 is stored after the unlock, and the page has never seen it: the fetch before the make, past the reuse, finds it.
    const later = await page();
    await given(later, [T1, T2]);
    expect(await markOf(later.store)).toBeUndefined();
    later.world.ownTalkCard = stored(later, 2);
    later.clock.pass(NEWEST_REUSE_MS);
    const frame = framed(later);
    expect((await frame.send({ op: "talk_make", card: card(later, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(madeUnder(later, 1)).toEqual([]);
    expect(await markOf(later.store)).toEqual(number(2));
    expect((await frame.send({ op: "talk_make", card: card(later, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
  });

  it("a backend that serves a card older than the mark lowers nothing, in memory or in the store", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    // Card 3 is the account's newest by the next fetch: the page raises the mark to it, though it holds no secret of it yet.
    rig.world.ownTalkCard = stored(rig, 3, new Uint8Array(32).fill(0xa3));
    rig.clock.pass(NEWEST_REUSE_MS);
    const frame = framed(rig);
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(await markOf(rig.store)).toEqual(number(3));
    // Then it serves card 1, as a backend rolled back would: card 2 stays refused, and the mark stays at 3.
    rig.world.ownTalkCard = stored(rig, 1, T1);
    rig.clock.pass(NEWEST_REUSE_MS);
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(await markOf(rig.store)).toEqual(number(3));
    rig.page.lock();
    expect(await rig.page.unlock()).toMatchObject({ ok: true });
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(await markOf(rig.store)).toEqual(number(3));
    expect(madeUnder(rig, 2)).toEqual([]);
  });

  it("a fetch that fails, or a card that doesn't pass, leaves the page to the mark alone, as before it fetched", async () => {
    const rig = await page();
    rig.world.ownTalkCard = stored(rig, 2);
    rig.world.ownTalkRefusal = "rate_limited";
    await given(rig, [T1, T2]);
    const frame = framed(rig);
    // Refused at the unlock and before the make: with no mark yet, card 1 is made under, as it was before the page fetched.
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect(rig.world.asked.filter((each) => each.startsWith("get_person"))).toEqual(["get_person rate_limited", "get_person rate_limited"]);
    // A fetch that throws, as the network does, is the same; and the mark still refuses what is below it.
    const relay = rig.world.relay as { getOwnTalkCard: typeof rig.world.relay.getOwnTalkCard };
    const getOwnTalkCard = relay.getOwnTalkCard;
    relay.getOwnTalkCard = () => Promise.reject(new Error("offline"));
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    // A card served that doesn't pass the page's own check (another account's, of a far higher number) raises nothing.
    relay.getOwnTalkCard = getOwnTalkCard;
    rig.world.ownTalkRefusal = undefined;
    rig.world.ownTalkCard = fakeCard({ account: new Uint8Array(32).fill(4), rotations: 3, n: 50, t: T2 });
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect(rig.world.asked.at(-1)).toBe("get_person 200");
    expect(await markOf(rig.store)).toEqual(number(2));
  });

  it("reuses a fetched card for 10 s: several makes within it fetch once, and the next make after it fetches again", async () => {
    const rig = await page();
    await given(rig, [T1, T2]);
    const fetches = () => rig.world.asked.filter((each) => each.startsWith("get_person")).length;
    // The unlock fetched (the account had no card then); makes just under 10 s after it fetch nothing.
    expect(fetches()).toBe(1);
    rig.world.ownTalkCard = stored(rig, 2);
    const frame = framed(rig);
    for (const at of [0, 4_000, 4_000, NEWEST_REUSE_MS - 8_001]) {
      rig.clock.pass(at);
      expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    }
    expect(fetches()).toBe(1);
    // At 10 s the page fetches again, finds card 2, and refuses card 1 from then on; within the next 10 s it fetches no more.
    rig.clock.pass(1);
    expect((await frame.send({ op: "talk_make", card: card(rig, T1, 1), make }))?.result?.chats).toEqual({ refused: "stale_card" });
    expect(fetches()).toBe(2);
    rig.clock.pass(NEWEST_REUSE_MS - 1);
    expect((await frame.send({ op: "talk_make", card: card(rig, T2, 2), make }))?.result?.chats).toMatchObject({ made: { kind: "removal" } });
    expect(fetches()).toBe(2);
    // A fetch the backend didn't answer is no fetch to reuse: the next make tries again.
    rig.clock.pass(1);
    rig.world.ownTalkRefusal = "rate_limited";
    await frame.send({ op: "talk_make", card: card(rig, T2, 2), make });
    await frame.send({ op: "talk_make", card: card(rig, T2, 2), make });
    expect(fetches()).toBe(4);
  });
});
