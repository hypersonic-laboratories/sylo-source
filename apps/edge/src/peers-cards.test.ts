// What comes from another person with words (./peers-cards.ts), over a real object's storage, the real desk and the real crypto core (./test-peers-rig.ts): an item
// opens into a sealed record and only then leaves what waits, and what an answer, a withdrawal, the clock and the person's lists do to it (the people spec,
// rules 43, 64, 65, 68, 69 and 73).
import type { ItemBody } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import type { CameRecord, RequestActFrame, RequestResultFrame, RequestsServerFrame, SentRecord } from "@sylo/protocol/client/requests";
import { describe, expect, it, vi } from "vitest";
import { PeerPerson, testBuild } from "./test-peers.ts";
import {
  b64,
  cardsOf,
  clear,
  comes,
  DAY,
  HOUR,
  MINUTE,
  pinned,
  type Rig,
  recordsOf,
  release,
  remove,
  rigged,
  session,
  stateOf,
  tell,
  WORDS,
} from "./test-peers-rig.ts";

const ASKED = "Could you feed the heron on Sunday";
const unb64 = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();
const count = (rig: Rig, table: string): number => Number(rig.storage.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n);
const came = (rig: Rig): CameRecord[] => [...recordsOf(rig).values()].filter((record): record is CameRecord => record.way === "in");
const sent = (rig: Rig, record: string): SentRecord => recordsOf(rig).get(record) as SentRecord;
const people = async (): Promise<[PeerPerson, PeerPerson]> => [await PeerPerson.make(), await PeerPerson.make()];

describe.skipIf(testBuild() === undefined)("opening an item with words", { timeout: 120_000 }, () => {
  it("keeps a request and an ask in sealed records with the signed item, and deletes the envelope; the words are nowhere in the clear", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      rig.seq = 12;
      const at = rig.clock.now;
      const id = await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await comes(rig, ana, ben, { kind: "ask", members: { text: "Is the gate locked" } });
      expect(came(rig)).toEqual([]);
      expect(rig.desk.waits()).toMatchObject({ open: true });
      rig.clock.now += MINUTE;
      await release(rig, ana, "open");
      expect(count(rig, "peer_items")).toBe(0);
      const records = came(rig);
      expect(records.map((record) => record.item.kind).sort()).toEqual(["ask", "request"]);
      const request = records.find((record) => record.item.kind === "request");
      expect(request).toMatchObject({ state: "open", account: ben.id, made: rig.clock.now, after: 12, item: { id: b64(id), at, exp: at + 7 * DAY } });
      const signed = unb64(request?.item.signed ?? "");
      expect(ana.person.crypto.checkPeerItem({ item: signed, card: ben.card() })).toMatchObject({ ok: true, kind: "request" });
      expect(clear(rig)).not.toContain("heron");
      expect(JSON.stringify(rig.logs)).not.toMatch(/heron|request|"ask"/u);
      // The same item put again is known by its id and makes nothing.
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } }, { id });
      await release(rig, ana, "open");
      expect(came(rig)).toHaveLength(2);
    });
  });

  it("reaches no id and opens nothing without `core` or while the records are still to be read back, and runs once they came", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      rig.clock.now += 2 * HOUR;
      expect(rig.desk.waits()).toMatchObject({ open: false });
      await release(rig, ana, "open");
      expect(count(rig, "peer_items")).toBe(1);
      expect(rig.storage.sql.exec("SELECT held FROM peer_seen").toArray()).toEqual([{ held: 1 }]);
      rig.owes = true;
      await session(rig, ana);
      await rig.desk.recordsCame();
      expect(came(rig)).toEqual([]);
      expect(count(rig, "peer_items")).toBe(1);
      rig.owes = false;
      await rig.desk.recordsCame();
      expect(came(rig)).toHaveLength(1);
      expect(count(rig, "peer_items")).toBe(0);
      expect(rig.keys.peersHeld()).toBeUndefined();
    });
  });

  it("loses nothing and doubles nothing when the object stops while a record is written", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      rig.storage.sql.exec("CREATE TRIGGER stops BEFORE DELETE ON peer_items BEGIN SELECT RAISE(ABORT, 'stopped'); END");
      await release(rig, ana, "open").catch(() => undefined);
      expect(came(rig)).toEqual([]);
      expect(count(rig, "peer_opened")).toBe(0);
      expect(count(rig, "peer_items")).toBe(1);
      rig.storage.sql.exec("DROP TRIGGER stops");
      rig.restart();
      await release(rig, ana, "open");
      expect(came(rig)).toHaveLength(1);
      expect(count(rig, "peer_items")).toBe(0);
    });
  });

  it("drops and counts a body no item with words has, and one from somebody who is no contact any more", async () => {
    const [ana, ben] = await people();
    const cat = await PeerPerson.make();
    await rigged(ana, [ben, cat], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } }, { body: new Uint8Array([1, 2, 3]) });
      await release(rig, ana, "open");
      expect(came(rig)).toEqual([]);
      expect(rig.desk.frame()).toMatchObject({ notOpened: 1, openable: 0 });
      await comes(rig, ana, cat, { kind: "request", members: { text: ASKED } });
      await remove(rig, cat);
      await release(rig, ana, "open");
      expect(came(rig)).toEqual([]);
    });
  });
});

describe.skipIf(testBuild() === undefined)("an answer and a withdrawal that came", { timeout: 120_000 }, () => {
  it("closes the item the person sent with the first answer, and an answer to anything else changes nothing", async () => {
    const [ana, ben] = await people();
    const cat = await PeerPerson.make();
    await rigged(ana, [ben, cat], async (rig) => {
      const record = await tell(rig, ben);
      await release(rig, ana);
      const re = unb64(sent(rig, record).item.id);
      // Cat answers an item that was never hers, and Ben one that doesn't exist.
      await comes(rig, ana, cat, { kind: "answer", members: { re, did: "on_it" } });
      await comes(rig, ana, ben, { kind: "answer", members: { re: new Uint8Array(16), did: "on_it" } });
      await release(rig, ana, "open");
      expect(sent(rig, record)).toMatchObject({ state: "sent" });
      const first = await comes(rig, ana, ben, { kind: "answer", members: { re, text: "Yes, before the heron wakes" } });
      await release(rig, ana, "open");
      rig.clock.now += MINUTE;
      await comes(rig, ana, ben, { kind: "answer", members: { re, did: "seen" } });
      await release(rig, ana, "open");
      expect(sent(rig, record)).toMatchObject({ state: "answered", closed: rig.clock.now - MINUTE, answer: { id: b64(first) } });
      expect(clear(rig)).not.toContain("heron");
      expect(rig.desk.frame()).toMatchObject({ notOpened: 0 });
    });
  });

  it("counts an answer by when it was stored: up to 24 hours past the item's `exp`, one that came to an expired card among them", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const [early, late] = [await tell(rig, ben), await tell(rig, ben, "And the second heron")];
      await release(rig, ana);
      const re = (record: string) => unb64(sent(rig, record).item.id);
      const exp = sent(rig, early).item.exp ?? 0;
      rig.clock.now = exp + DAY - 1;
      await session(rig, ana);
      await rig.desk.outbox.run();
      expect(sent(rig, early).state).toBe("expired");
      await comes(rig, ana, ben, { kind: "answer", members: { re: re(early), did: "on_it" } });
      rig.clock.now = exp + DAY;
      await comes(rig, ana, ben, { kind: "answer", members: { re: re(late), did: "on_it" } });
      rig.clock.now += HOUR / 2;
      await release(rig, ana, "open");
      expect(sent(rig, early).state).toBe("answered");
      expect(sent(rig, late).state).toBe("expired");
    });
  });

  it("closes the item it takes back, and is remembered for one that has not opened yet", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const id = await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      rig.clock.now += MINUTE;
      await comes(rig, ana, ben, { kind: "withdraw", members: { re: id } });
      await release(rig, ana, "open");
      expect(came(rig)).toMatchObject([{ state: "withdrawn", closed: rig.clock.now }]);
      const second = crypto.getRandomValues(new Uint8Array(16));
      await comes(rig, ana, ben, { kind: "withdraw", members: { re: second } });
      await release(rig, ana, "open");
      expect(count(rig, "peer_withdrawn")).toBe(1);
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } }, { id: second });
      await release(rig, ana, "open");
      expect(came(rig)).toHaveLength(1);
      expect(rig.desk.frame()).toMatchObject({ notOpened: 0 });
      rig.clock.now += 8 * DAY;
      rig.desk.frame();
      expect(count(rig, "peer_withdrawn")).toBe(0);
    });
  });
});

/** The frames told since the last call, each checked against the wire. */
function told(rig: Rig): RequestsServerFrame[] {
  const frames = rig.frames.splice(0);
  for (const frame of frames) {
    encodeServerFrame(frame, { minor: PROTOCOL_MINOR, caps: new Set(["contacts", "requests"]) });
  }
  return frames;
}

describe.skipIf(testBuild() === undefined)("the cards the devices are sent", { timeout: 120_000 }, () => {
  it("tells one card for an item that came, with its words, and again as it is taken back, without them", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      rig.seq = 5;
      const at = rig.clock.now;
      const id = await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      const [card, ...rest] = told(rig);
      expect(rest).toEqual([]);
      const shown = { type: "request_card", way: "in", account: ben.id, kind: "request", made: at, after: 5, at, exp: at + 7 * DAY };
      expect(card).toEqual({ ...shown, id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u), state: "open", text: ASKED });
      await comes(rig, ana, ben, { kind: "withdraw", members: { re: id } });
      await release(rig, ana, "open");
      expect(told(rig)).toEqual([{ ...shown, id: (card as { id: string }).id, state: "withdrawn" }]);
    });
  });

  it("follows a card the person sent: sending, sent, and the words of the answer right after it", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const record = await tell(rig, ben);
      expect(told(rig)).toMatchObject([{ id: record, way: "out", state: "sending", text: WORDS, after: 7 }]);
      await release(rig, ana);
      expect(told(rig).at(-1)).toMatchObject({ id: record, state: "sent", at: rig.clock.now });
      await comes(rig, ana, ben, { kind: "answer", members: { re: unb64(sent(rig, record).item.id), text: "Yes, at noon" } });
      await release(rig, ana, "open");
      expect(told(rig)).toMatchObject([
        { type: "request_card", id: record, state: "answered", answer: { long: true, at: rig.clock.now } },
        { type: "request_answer", id: record, text: "Yes, at noon" },
      ]);
      expect(clear(rig)).not.toContain("noon");
      expect(JSON.stringify(rig.logs)).not.toContain("noon");
    });
  });

  it("reads them again by page, newest first, and from the newest where `before` names none it holds", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const texts = ["one", "two", "three"];
      for (const text of texts) {
        await comes(rig, ana, ben, { kind: "ask", members: { text } });
        await release(rig, ana, "open");
        rig.clock.now += 1000;
      }
      const get = (limit: number, before?: string) =>
        rig.desk.cards.page({ type: "requests_get", requestId: "rq", limit, ...(before === undefined ? {} : { before }) }) ?? [];
      const words = (frames: readonly RequestsServerFrame[]) => frames.flatMap((frame) => (frame.type === "request_card" ? [frame.text] : []));
      const first = get(2);
      expect(words(first)).toEqual(["three", "two"]);
      expect(first.at(-1)).toEqual({ type: "requests_end", requestId: "rq", more: true });
      const older = get(2, first[1]?.type === "request_card" ? first[1].id : "");
      expect(words(older)).toEqual(["one"]);
      expect(older.at(-1)).toEqual({ type: "requests_end", requestId: "rq", more: false });
      expect(words(get(1, "A".repeat(22)))).toEqual(["three"]);
      expect(rig.desk.cards.page()?.at(-1)).toEqual({ type: "requests_end", more: false });
    });
  });

  it("come back from the records after a move or a reinstall, an expired one as expired", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      rig.clock.now += DAY;
      await session(rig, ana);
      await comes(rig, ana, ben, { kind: "ask", members: { text: "Is it raining" } });
      await release(rig, ana, "open");
      const records = rig.storage.sql.exec("SELECT id, version, sealed FROM people_items").toArray();
      rig.storage.sql.exec("DELETE FROM people_items");
      rig.storage.sql.exec("DELETE FROM peer_cards");
      rig.clock.now += 6 * DAY;
      rig.restart();
      await session(rig, ana);
      expect(cardsOf(rig)).toEqual([]);
      const envelope = (sealed: unknown) => new Uint8Array(sealed as ArrayBuffer);
      rig.desk.outbox.restore(records.map((row) => ({ record: String(row.id), version: Number(row.version), envelope: envelope(row.sealed) })));
      expect(cardsOf(rig)).toMatchObject([
        { state: "open", text: "Is it raining" },
        { state: "expired", text: ASKED },
      ]);
    });
  });

  it("wait for a key to read them, and a record that goes is told with no key", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      const [card] = told(rig);
      const id = card?.type === "request_card" ? card.id : "";
      rig.clock.now += 7 * DAY;
      expect(rig.desk.cards.page()).toBeUndefined();
      await rig.desk.outbox.run();
      expect(told(rig)).toEqual([]);
      await session(rig, ana);
      await rig.desk.recordsCame();
      expect(told(rig)).toMatchObject([{ id, state: "expired" }]);
      rig.clock.now += 30 * DAY;
      await rig.desk.outbox.run();
      expect(told(rig)).toEqual([{ type: "request_gone", ids: [id] }]);
    });
  });

  it("give a report the signed items between the two people, the one reported first and then the newest before it", async () => {
    const [ana, ben] = await people();
    const cat = await PeerPerson.make();
    await rigged(ana, [ben, cat], async (rig) => {
      for (let n = 0; n < 23; n += 1) {
        await comes(rig, ana, ben, { kind: "request", members: { text: `${n}` } });
        await release(rig, ana, "open");
        rig.clock.now += 1000;
      }
      await comes(rig, ana, cat, { kind: "request", members: { text: "from another" } });
      await release(rig, ana, "open");
      const words = (item: string | undefined): string => new TextDecoder().decode(rig.keys.keptItemBody(unb64(item ?? "")));
      const [, reported] = cardsOf(rig).filter((card) => card.account === ben.id);
      const frames = rig.desk.cards.evidence({ type: "request_evidence_get", requestId: "rq", id: reported?.id ?? "", part: "item" }) ?? [];
      expect(frames).toHaveLength(21);
      expect(frames.map((frame) => frame.n)).toEqual(Array.from({ length: 21 }, (_, n) => n));
      expect(frames.map((frame) => frame.last)).toEqual([...Array.from({ length: 20 }, () => false), true]);
      expect(words(frames[0]?.item)).toContain("21");
      expect(words(frames[20]?.item)).toContain("1");
      expect(frames.some((frame) => words(frame.item).includes("another"))).toBe(false);
      const none = rig.desk.cards.evidence({ type: "request_evidence_get", requestId: "rq", id: reported?.id ?? "", part: "answer" });
      expect(none).toEqual([{ type: "request_evidence", requestId: "rq", code: "not_held" }]);
    });
  });
});

describe.skipIf(testBuild() === undefined)("what the person presses on a card", { timeout: 120_000 }, () => {
  /** Ana's Sylo with one item of Ben's opened, and the act a device sends for it. */
  async function carded(
    kind: "request" | "ask",
    run: (
      rig: Rig,
      ben: PeerPerson,
      id: string,
      act: (act: Omit<RequestActFrame, "type" | "id" | "opId">, opId?: string) => Promise<RequestResultFrame>,
      ana: PeerPerson,
    ) => Promise<void>,
  ): Promise<void> {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind, members: { text: ASKED } });
      await release(rig, ana, "open");
      const [card] = told(rig);
      const id = card?.type === "request_card" ? card.id : "";
      await run(rig, ben, id, (act, opId = "op-1") => rig.desk.cards.act({ type: "request_act", id, opId, ...act }), ana);
    });
  }
  const made = (rig: Rig) => rig.storage.sql.exec("SELECT * FROM test_made").toArray();
  const waiting = (rig: Rig) => rig.storage.sql.exec("SELECT record FROM peer_outbox").toArray();
  const cameAs = (rig: Rig, id: string): CameRecord => recordsOf(rig).get(id) as CameRecord;
  const said = (rig: Rig, id: string): ItemBody | undefined => {
    const { answer } = cameAs(rig, id);
    const read = answer?.body === undefined ? undefined : rig.keys.readPeerBody({ kind: "answer", body: unb64(answer.body) });
    return read?.ok === true ? read : undefined;
  };

  it("adds a to-do, closes the card with it and answers on it, and the same act again does nothing", async () => {
    await carded("request", async (rig, _ben, id, act) => {
      expect(await act({ act: "todo" })).toEqual({ type: "request_result", opId: "op-1", ok: true });
      expect(made(rig)).toEqual([{ request: id, kind: "todo", at: null, zone: null }]);
      expect(rig.toldMade).toEqual([id]);
      expect(told(rig)).toMatchObject([{ id, state: "answered", linked: "todo", answer: { did: "on_it", state: "sending" } }]);
      expect(said(rig, id)).toMatchObject({ members: { did: "on_it", re: unb64(cameAs(rig, id).item.id) } });
      expect(waiting(rig)).toEqual([{ record: id }]);
      expect(await act({ act: "todo" })).toMatchObject({ ok: true });
      expect(await act({ act: "not_now" }, "op-2")).toMatchObject({ code: "closed" });
      expect(made(rig)).toHaveLength(1);
      expect(waiting(rig)).toHaveLength(1);
      expect(told(rig)).toEqual([]);
    });
  });

  it("sets a reminder at the time given, answers words, and answers seen", async () => {
    await carded("request", async (rig, _ben, id, act) => {
      const at = rig.clock.now + DAY;
      expect(await act({ act: "remind", at, zone: "Europe/London" })).toMatchObject({ ok: true });
      expect(made(rig)).toEqual([{ request: id, kind: "reminder", at, zone: "Europe/London" }]);
      expect(told(rig)).toMatchObject([{ linked: "reminder", answer: { did: "on_it" } }]);
    });
    await carded("ask", async (rig, _ben, id, act) => {
      expect(await act({ act: "reply", text: "At noon" })).toMatchObject({ ok: true });
      expect(told(rig)).toMatchObject([
        { id, state: "answered", answer: { long: true, state: "sending" } },
        { type: "request_answer", id, text: "At noon" },
      ]);
    });
    await carded("ask", async (rig, _ben, id, act) => {
      expect(await act({ act: "not_now" })).toMatchObject({ ok: true });
      expect(said(rig, id)).toMatchObject({ members: { did: "seen" } });
      expect(made(rig)).toEqual([]);
    });
  });

  it("sends the answer when a phone gives the secret, and the card follows it", async () => {
    await carded("ask", async (rig, _ben, id, act, ana) => {
      await act({ act: "reply", text: "At noon" });
      told(rig);
      await release(rig, ana);
      expect(rig.calls).toHaveLength(1);
      expect(told(rig).at(-2)).toMatchObject({ id, answer: { long: true, state: "sent" } });
    });
  });

  it("takes the first of two devices, with the second told closed after the new card", async () => {
    await carded("ask", async (rig, _ben, id, act) => {
      const [first, second] = await Promise.all([act({ act: "reply", text: "Yes" }), act({ act: "not_now" }, "op-2")]);
      expect(first).toMatchObject({ ok: true });
      expect(second).toMatchObject({ opId: "op-2", code: "busy" });
      expect(await act({ act: "not_now" }, "op-2")).toMatchObject({ code: "closed" });
      expect(cardsOf(rig)).toMatchObject([{ id, answer: { long: true } }]);
    });
  });

  it("refuses what is no act for the card, and changes nothing", async () => {
    await carded("ask", async (rig, ben, id, act) => {
      const at = rig.clock.now + DAY;
      expect(await act({ act: "todo" })).toMatchObject({ code: "invalid_act" });
      expect(await act({ act: "remind", at, zone: "UTC" })).toMatchObject({ code: "invalid_act" });
      expect(await act({ act: "withdraw" })).toMatchObject({ code: "invalid_act" });
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: "A".repeat(22), act: "not_now" })).toMatchObject({ code: "unknown" });
      expect(await act({ act: "reply", text: "x".repeat(59_990) })).toEqual({
        type: "request_result",
        opId: "op-1",
        code: "invalid_text",
        detail: "too_large",
      });
      const sentOne = await tell(rig, ben);
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: sentOne, act: "not_now" })).toMatchObject({ code: "invalid_act" });
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: sentOne, act: "withdraw" })).toMatchObject({ ok: true });
      expect(stateOf(rig, sentOne)).toBe("withdrawn");
      expect(stateOf(rig, id)).toBe("open");
    });
    await carded("request", async (rig, _ben, id, act) => {
      const { now } = rig.clock;
      for (const [at, zone] of [
        [now, "UTC"],
        [now + 366 * DAY + 1, "UTC"],
        [now + DAY, "Nowhere/Land"],
      ] as const) {
        expect(await act({ act: "remind", at, zone })).toMatchObject({ code: "invalid_act" });
      }
      rig.full = true;
      expect(await act({ act: "todo" })).toMatchObject({ code: "list_full" });
      expect(stateOf(rig, id)).toBe("open");
      rig.clock.now += 7 * DAY;
      expect(await act({ act: "not_now" })).toMatchObject({ code: "no_keys" });
    });
  });

  it("closes the card with a failed answer where none can be sent, and refuses a reply there, which leaves it open", async () => {
    for (const [change, code] of [
      [(rig: Rig) => Object.assign(rig.self, { restricted: true }), "restricted"],
      [(rig: Rig) => Object.assign(rig.self, { termsOk: false }), "terms_required"],
      [(rig: Rig) => Object.assign(rig, { refuses: true }), "not_available"],
    ] as const) {
      await carded("request", async (rig, _ben, id, act) => {
        change(rig);
        rig.restart();
        expect(await act({ act: "reply", text: "Yes" })).toMatchObject({ code });
        expect(stateOf(rig, id)).toBe("open");
        expect(await act({ act: "todo" }, "op-2")).toMatchObject({ ok: true });
        expect(cameAs(rig, id)).toMatchObject({ state: "answered", answer: { state: "failed" } });
        expect(made(rig)).toHaveLength(1);
        expect(waiting(rig)).toEqual([]);
      });
    }
  });

  it("undoes the to-do with the card where the record can't be written, and tells nobody", async () => {
    await carded("request", async (rig, _ben, id, act) => {
      rig.storage.sql.exec("CREATE TRIGGER broken BEFORE INSERT ON peer_outbox BEGIN SELECT RAISE(ABORT, 'no'); END");
      expect(await act({ act: "todo" })).toMatchObject({ code: "unavailable" });
      expect(made(rig)).toEqual([]);
      expect(rig.toldMade).toEqual([]);
      expect(stateOf(rig, id)).toBe("open");
      expect(told(rig)).toEqual([]);
      rig.storage.sql.exec("DROP TRIGGER broken");
      expect(await act({ act: "todo" })).toMatchObject({ ok: true });
      expect(made(rig)).toHaveLength(1);
    });
  });
});

describe.skipIf(testBuild() === undefined)("telling the devices", { timeout: 120_000 }, () => {
  it.each(["the list", "the outbox", "the devices"] as const)("says an act was done though telling %s failed, and logs that", async (whom) => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      const [card] = cardsOf(rig);
      const id = card?.id ?? "";
      told(rig);
      rig.logs.length = 0;
      const fails = (): never => {
        throw new RangeError("no");
      };
      if (whom === "the list") {
        rig.toldMade.push = fails;
      } else if (whom === "the outbox") {
        vi.spyOn(rig.desk.outbox, "go").mockImplementationOnce(fails);
      } else {
        rig.frames.push = fails;
      }
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id, act: "todo" })).toEqual({ type: "request_result", opId: "op-1", ok: true });
      expect(stateOf(rig, id)).toBe("answered");
      expect(rig.logs).toContainEqual(["peers.cards", { ok: false, error: "RangeError" }]);
      if (whom !== "the devices") {
        expect(told(rig)).toMatchObject([{ id, state: "answered" }]);
      }
    });
  });

  it("takes an item back though no alarm could be set after it", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const id = await tell(rig, ben);
      vi.spyOn(rig.wakes, "push").mockImplementationOnce(() => {
        throw new RangeError("no");
      });
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id, act: "withdraw" })).toMatchObject({ ok: true });
      expect(stateOf(rig, id)).toBe("withdrawn");
      expect(rig.logs).toContainEqual(["peers.outbox", { step: "wake", ok: false, error: "RangeError" }]);
    });
  });

  it("goes on after a look that failed", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const first = await tell(rig, ben);
      await Promise.resolve();
      told(rig);
      vi.spyOn(rig.desk.outbox, "tend").mockImplementationOnce(() => {
        throw new RangeError("no");
      });
      rig.desk.outbox.left(ben.account);
      await Promise.resolve();
      expect(told(rig)).toEqual([]);
      expect(rig.logs).toContainEqual(["peers.cards", { ok: false, error: "RangeError" }]);
      const second = await tell(rig, ben);
      await Promise.resolve();
      const last = new Map(told(rig).flatMap((frame) => (frame.type === "request_card" ? [[frame.id, frame.state] as const] : [])));
      expect(last).toEqual(
        new Map([
          [first, "failed"],
          [second, "sending"],
        ]),
      );
    });
  });

  it("tells the devices the newest cards at the first look with the keys after a start: what was made from one may have gone meanwhile", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      const id = cardsOf(rig)[0]?.id ?? "";
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id, act: "remind", at: rig.clock.now + HOUR, zone: "UTC" })).toMatchObject({
        ok: true,
      });
      expect(told(rig).at(-1)).toMatchObject({ linked: "reminder" });
      rig.clock.now += 2 * HOUR;
      rig.restart();
      rig.storage.sql.exec("DELETE FROM test_made");
      rig.desk.cards.relinked();
      expect(told(rig)).toEqual([]);
      await session(rig, ana);
      await rig.desk.recordsCame();
      const page = told(rig);
      expect(page).toMatchObject([
        { type: "request_card", id },
        { type: "requests_end", more: false },
      ]);
      expect(page[0]).not.toHaveProperty("linked");
      await rig.desk.recordsCame();
      expect(told(rig)).toEqual([]);
    });
  });

  it("opens the person's lists for nobody with no cards: once to see that no id was left, and never again", async () => {
    const [ana, ben] = await people();
    await rigged(ana, [ben], async (rig) => {
      const goesOn = async (): Promise<void> => {
        await session(rig, ana);
        await rig.desk.recordsCame();
        rig.desk.cards.relinked();
        rig.desk.cards.page();
      };
      await goesOn();
      expect(rig.looks).toEqual({ linked: 0, drop: 1 });
      await goesOn();
      rig.restart();
      await goesOn();
      expect(rig.looks).toEqual({ linked: 0, drop: 1 });
      expect(told(rig)).toEqual([]);

      // With a card they are looked at again, and an id left when its record goes with no key held is still let go of.
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await release(rig, ana, "open");
      const id = cardsOf(rig)[0]?.id ?? "";
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id, act: "todo" })).toMatchObject({ ok: true });
      expect(rig.looks.linked).toBeGreaterThan(0);
      rig.storage.sql.exec("DELETE FROM people_items");
      rig.restart();
      await goesOn();
      expect(rig.storage.sql.exec("SELECT request FROM test_made").toArray()).toEqual([{ request: null }]);
      const { linked, drop } = rig.looks;
      await goesOn();
      expect(rig.looks).toEqual({ linked, drop });
    });
  });
});

describe.skipIf(testBuild() === undefined)("what changes under a card", { timeout: 120_000 }, () => {
  /** Ana's Sylo with one request of Ben's opened, one of Cat's, and one item of her own waiting for each. */
  async function between(
    run: (
      rig: Rig,
      one: { readonly ana: PeerPerson; readonly ben: PeerPerson; readonly from: string; readonly to: string; readonly others: readonly string[] },
    ) => Promise<void>,
  ): Promise<void> {
    const [ana, ben] = await people();
    const cat = await PeerPerson.make();
    await rigged(ana, [ben, cat], async (rig) => {
      await comes(rig, ana, ben, { kind: "request", members: { text: ASKED } });
      await comes(rig, ana, cat, { kind: "request", members: { text: "Water the ferns" } });
      await release(rig, ana, "open");
      const cards = cardsOf(rig);
      const by = (who: PeerPerson): string => cards.find((card) => card.account === who.id)?.id ?? "";
      const [to, other] = [await tell(rig, ben), await tell(rig, cat)];
      told(rig);
      await run(rig, { ana, ben, from: by(ben), to, others: [by(cat), other] });
    });
  }
  const forget = (rig: Rig, who: PeerPerson) =>
    rig.desk.set({ type: "contacts_set", requestId: "rq-f", list: "contacts", op: "remove", account: who.id, forget: true });

  it.each(["contacts", "blocked"] as const)("closes what came and fails what waits as the contact leaves (%s), and keeps the records", async (list) => {
    await between(async (rig, { ben, from, to, others }) => {
      await rig.desk.set({ type: "contacts_set", requestId: "rq-1", list, op: list === "contacts" ? "remove" : "add", account: ben.id });
      await Promise.resolve();
      const frames = told(rig).flatMap((frame) => (frame.type === "request_card" ? [[frame.id, frame.state, frame.text]] : []));
      expect(frames.sort()).toEqual(
        [
          [from, "closed", ASKED],
          [to, "failed", WORDS],
        ].sort(),
      );
      expect(others.map((id) => stateOf(rig, id))).toEqual(["open", "sending"]);
      expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: from, act: "todo" })).toMatchObject({ code: "closed" });
      expect(rig.desk.cards.evidence({ type: "request_evidence_get", requestId: "rq-2", id: from, part: "item" })).toMatchObject([{ n: 0, last: true }]);
      expect(recordsOf(rig).size).toBe(4);
    });
  });

  it("closes them with no key held, and the devices are told when one comes", async () => {
    await between(async (rig, { ana, ben, from }) => {
      rig.clock.now += 2 * HOUR;
      await remove(rig, ben);
      await Promise.resolve();
      expect(stateOf(rig, from)).toBe("closed");
      expect(told(rig)).toEqual([]);
      await session(rig, ana);
      await rig.desk.recordsCame();
      expect(told(rig)).toContainEqual(expect.objectContaining({ id: from, state: "closed" }));
    });
  });

  it.each(["contacts", "blocked"] as const)(
    "does the same to records with no row yet, and to those read back later, and touches nothing newer (%s)",
    async (list) => {
      await between(async (rig, { ana, ben, from, to, others }) => {
        const kept = rig.storage.sql.exec("SELECT id, version, sealed FROM people_items WHERE id = ?", to).toArray();
        rig.storage.sql.exec("DELETE FROM people_items WHERE id = ?", to);
        rig.storage.sql.exec("DELETE FROM peer_cards");
        rig.storage.sql.exec("DELETE FROM peer_outbox");
        rig.clock.now += 2 * HOUR;
        rig.owes = true;
        rig.restart();
        await rig.desk.set({ type: "contacts_set", requestId: "rq-1", list, op: list === "contacts" ? "remove" : "add", account: ben.id });
        // Linked again, and asked something new, before a key shows what was there.
        rig.clock.now += MINUTE;
        if (list === "blocked") {
          await rig.desk.set({ type: "contacts_set", requestId: "rq-2", list, op: "remove", account: ben.id });
        }
        await session(rig, ana);
        await pinned(rig, ana, ben);
        await comes(rig, ana, ben, { kind: "request", members: { text: "Bring the ladder" } });
        const later = await tell(rig, ben);
        await release(rig, ana, "open");
        expect(stateOf(rig, from)).toBe("closed");
        expect(await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: from, act: "todo" })).toMatchObject({ code: "closed" });
        rig.desk.outbox.restore(
          kept.map((row) => ({ record: String(row.id), version: Number(row.version), envelope: new Uint8Array(row.sealed as ArrayBuffer) })),
        );
        rig.owes = false;
        await rig.desk.recordsCame();
        await release(rig, ana);
        expect(stateOf(rig, to)).toBe("failed");
        expect([recordsOf(rig).get(from)?.state, recordsOf(rig).get(to)?.state]).toEqual(["closed", "failed"]);
        expect(rig.calls.map((call) => call.to).filter((account) => account === ben.id)).toHaveLength(1);
        expect(stateOf(rig, later)).toBe("sent");
        const newer = cardsOf(rig).filter((card) => card.account === ben.id && ![from, to].includes(card.id));
        expect(newer.map((card) => card.state).sort()).toEqual(["open", "sent"]);
        expect(others.map((id) => stateOf(rig, id))).not.toContain("closed");
        expect(count(rig, "peer_forgotten")).toBe(0);
      });
    },
  );

  it("keeps nothing beside a removal where every record has its row", async () => {
    await between(async (rig, { ben }) => {
      await remove(rig, ben);
      expect(count(rig, "peer_forgotten")).toBe(0);
    });
  });

  it("deletes every record from and to an account that is forgotten, lets go of what was made from it, and does it again for a retry", async () => {
    await between(async (rig, { ben, from, to, others }) => {
      await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: from, act: "todo" });
      told(rig);
      rig.copies.drops.length = 0;
      expect(await forget(rig, ben)).toMatchObject({ ok: true });
      await Promise.resolve();
      const [gone] = told(rig);
      expect(gone?.type === "request_gone" ? [...gone.ids].sort() : gone).toEqual([from, to].sort());
      expect([...recordsOf(rig).keys()].sort()).toEqual([...others].sort());
      expect([...rig.copies.drops].sort()).toEqual([from, to].sort());
      expect(rig.storage.sql.exec("SELECT request, kind FROM test_made").toArray()).toEqual([{ request: null, kind: "todo" }]);
      expect(count(rig, "peer_forgotten")).toBe(0);
      expect(await forget(rig, ben)).toMatchObject({ ok: true });
      expect(told(rig)).toEqual([]);
    });
  });

  it("deletes them with no key held, and those with no row yet or still to be read back once they can be read", async () => {
    await between(async (rig, { ana, ben, from, to }) => {
      const kept = rig.storage.sql.exec("SELECT id, version, sealed FROM people_items WHERE id = ?", to).toArray();
      rig.storage.sql.exec("DELETE FROM people_items WHERE id = ?", to);
      rig.storage.sql.exec("DELETE FROM peer_cards");
      rig.clock.now += 2 * HOUR;
      rig.owes = true;
      rig.restart();
      expect(await forget(rig, ben)).toMatchObject({ ok: true });
      expect(count(rig, "people_items")).toBe(3);
      await session(rig, ana);
      await rig.desk.recordsCame();
      expect([...recordsOf(rig).keys()]).not.toContain(from);
      expect(rig.storage.sql.exec("SELECT how FROM peer_forgotten ORDER BY how").toArray()).toEqual([{ how: "close" }, { how: "forget" }]);
      rig.desk.outbox.restore(
        kept.map((row) => ({ record: String(row.id), version: Number(row.version), envelope: new Uint8Array(row.sealed as ArrayBuffer) })),
      );
      rig.owes = false;
      await rig.desk.recordsCame();
      expect(count(rig, "people_items")).toBe(2);
      expect(cardsOf(rig).some((card) => card.account === ben.id)).toBe(false);
      expect(count(rig, "peer_forgotten")).toBe(0);
    });
  });

  it("lets go of what was made from a record that went while no key was held, and never while records may still be read back", async () => {
    await between(async (rig, { ana, from }) => {
      await rig.desk.cards.act({ type: "request_act", opId: "op-1", id: from, act: "todo" });
      rig.storage.sql.exec("DELETE FROM people_items WHERE id = ?", from);
      rig.owes = true;
      await session(rig, ana);
      await rig.desk.recordsCame();
      expect(rig.storage.sql.exec("SELECT request FROM test_made").toArray()).toEqual([{ request: from }]);
      rig.owes = false;
      await rig.desk.recordsCame();
      expect(rig.storage.sql.exec("SELECT request FROM test_made").toArray()).toEqual([{ request: null }]);
    });
  });
});
