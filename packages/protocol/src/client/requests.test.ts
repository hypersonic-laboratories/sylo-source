// A to-do and a reminder made from a contact's card on the wire (rule 1173): the fixed words with the record's id beside them, the id left out of every
// connection that did not say `requests`, and what a row made of either tells its reader.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeClientFrame, encodeServerFrame, OWN_SPEECH, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { peerItemRecordSchema, REQUEST_ID, REQUEST_TITLE } from "./requests.ts";
import { ChatSession, type SessionSigner } from "./session.ts";
import { type ToDoItem, toDoOf } from "./to-do.ts";

const CARD = "AAAAAAAAAAAAAAAAAAAAAA";
const OTHER = "BBBBBBBBBBBBBBBBBBBBBB";
const AT = Date.UTC(2026, 11, 22, 9);
const item = { id: "t-aaaaaaaaaa", title: REQUEST_TITLE, addedAt: AT, state: "todo" as const, request: CARD };
const reminder = { id: "m-aaaaaaaaaa", at: AT, zone: "UTC", text: REQUEST_TITLE, request: CARD };
const todos = (items: readonly object[]): ServerFrame => ({ type: "todos", items, order: [], offered: [] }) as unknown as ServerFrame;
const reminders = (each: readonly object[]): ServerFrame => ({ type: "reminders", reminders: each }) as unknown as ServerFrame;
const speaking = { minor: PROTOCOL_MINOR, caps: new Set([...ADVERTISED_CAPS, "requests"]) };

/** The frame as a connection that speaks `speech` reads it. */
function read(frame: ServerFrame, speech: Parameters<typeof encodeServerFrame>[1]): unknown {
  const decoded = decodeServerFrame(encodeServerFrame(frame, speech));
  expect(decoded.ok).toBe(true);
  return decoded.ok ? decoded.frame : undefined;
}

describe("a to-do and a reminder made from a contact's card, on the wire", () => {
  it("carry the record's id to a connection that speaks `requests`", () => {
    expect(REQUEST_TITLE).toBe("A contact's request");
    expect(read(todos([item]), speaking)).toEqual(todos([item]));
    expect(read(reminders([reminder]), speaking)).toEqual(reminders([reminder]));
  });

  it("reach every other connection as the fixed words, without the member, whatever else it speaks", () => {
    const { request: _item, ...plainItem } = item;
    const { request: _reminder, ...plainReminder } = reminder;
    const own = { id: "t-bbbbbbbbbb", title: "Buy oat milk", addedAt: AT, state: "todo" };
    for (const speech of [{ minor: PROTOCOL_MINOR, caps: new Set<string>(ADVERTISED_CAPS) }, OWN_SPEECH, { minor: CAPS_MINOR, caps: new Set<string>() }, 200]) {
      expect(read(todos([item, own]), speech)).toEqual(todos([plainItem, own]));
      expect(read(reminders([reminder]), speech)).toEqual(reminders([plainReminder]));
      expect(encodeServerFrame(todos([item]), speech)).not.toContain(CARD);
      expect(encodeServerFrame(reminders([reminder]), speech)).not.toContain(CARD);
    }
  });

  it("keep the person's own name for the to-do beside the id", () => {
    expect(read(todos([{ ...item, name: "Call back" }]), speaking)).toEqual(todos([{ ...item, name: "Call back" }]));
  });

  it("take no id that is not a record's", () => {
    for (const request of ["", "short", `${CARD}A`, `${CARD.slice(1)}=`, 7]) {
      expect(typeof request === "string" && REQUEST_ID.test(request)).toBe(false);
      expect(() => read(todos([{ ...item, request }]), speaking)).toThrow();
      expect(() => read(reminders([{ ...reminder, request }]), speaking)).toThrow();
    }
  });
});

describe("the record of an item the person sent", () => {
  const sent = { id: CARD, kind: "request", at: AT, exp: AT + 1 };
  const record = (part: object, withdraw?: object) =>
    peerItemRecordSchema.safeParse({
      v: 1,
      way: "out",
      made: AT,
      account: "A".repeat(43),
      item: { ...sent, ...part },
      state: "sent",
      after: 0,
      ...(withdraw === undefined ? {} : { withdraw: { id: OTHER, made: AT, ...withdraw } }),
    }).success;

  it("holds the signed item or the body, one of the two, for the item and for a `withdraw`", () => {
    expect(record({ body: "AAAA" })).toBe(true);
    expect(record({ signed: "AAAA" })).toBe(true);
    expect(record({ signed: "AAAA" }, { body: "AAAA" })).toBe(true);
    expect(record({ signed: "AAAA" }, { signed: "AAAA" })).toBe(true);
    for (const part of [{}, { body: "AAAA", signed: "AAAA" }]) {
      expect(record(part)).toBe(false);
      expect(record({ body: "AAAA" }, part)).toBe(false);
    }
  });

  it("takes a signed item of 61424 bytes in base64url, and no longer one, no empty one and no other text", () => {
    expect(record({ signed: "A".repeat(81_899) })).toBe(true);
    for (const signed of ["A".repeat(81_900), "", "AA==", "A+/A", 7]) {
      expect(record({ signed })).toBe(false);
    }
  });
});

describe("the rows of To Do made from a contact's card", () => {
  const rowsOf = (items: readonly ToDoItem[]) => toDoOf({ reminders: [reminder], list: { items, order: [], offered: [] } });

  it("say where they are from and never hold the record's id", () => {
    const board = rowsOf([item, { ...item, id: "t-cccccccccc", request: OTHER, state: "done", doneAt: AT }]);
    expect(board.rows.map((row) => [row.kind, row.title, row.fromRequest])).toEqual([
      ["reminder", REQUEST_TITLE, true],
      ["item", REQUEST_TITLE, true],
    ]);
    expect(board.done.map((row) => [row.title, row.fromRequest])).toEqual([[REQUEST_TITLE, true]]);
    expect(JSON.stringify(board)).not.toMatch(new RegExp(`${CARD}|${OTHER}`));
  });

  it("read the person's own name alone where they gave one, and an ordinary item of the same words as theirs", () => {
    const { request: _request, ...same } = { ...item, id: "t-dddddddddd" };
    const board = rowsOf([{ ...item, name: "Call back" }, same]);
    const items = board.rows.filter((row) => row.kind === "item");
    expect(items.map((row) => [row.title, row.fromRequest]).sort()).toEqual([
      [REQUEST_TITLE, undefined],
      ["Call back", undefined],
    ]);
  });
});

describe("why the `peers` secret is asked for (rule 1170)", () => {
  const ask = (scope: string, reason: string, state = "open", requestId = "r-1"): ServerFrame =>
    ({ type: "intent_request", requestId, state, scope, reason }) as unknown as ServerFrame;
  const session = (extra: object = {}): ClientFrame => ({ type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw", ...extra }) as ClientFrame;

  it("names `send` or `open` for the scope `peers` and for no other, and `peers` takes no other reason", () => {
    for (const reason of ["send", "open"]) {
      expect(read(ask("peers", reason), speaking)).toEqual(ask("peers", reason));
      expect(() => read(ask("connectors", reason), speaking)).toThrow();
    }
    for (const reason of ["connect", "use", "disconnect"]) {
      expect(() => read(ask("peers", reason), speaking)).toThrow();
      expect(read(ask("connectors", reason), speaking)).toEqual(ask("connectors", reason));
    }
  });

  it("is taken back in a `session` from a connection that speaks `requests`, and refused from any other", () => {
    const from = (frame: ClientFrame, caps: ReadonlySet<string>) =>
      receiveClientFrame("open", encodeClientFrame(frame), { role: "client", minor: PROTOCOL_MINOR, caps } as Parameters<typeof receiveClientFrame>[2]);
    for (const reason of ["send", "open"]) {
      expect(from(session({ reason }), speaking.caps)).toMatchObject({ ok: true, frame: { type: "session", reason } });
      expect(from(session({ reason }), new Set(ADVERTISED_CAPS))).toMatchObject({ ok: false, code: "invalid_frame" });
    }
    expect(from(session(), new Set(ADVERTISED_CAPS))).toMatchObject({ ok: true });
  });

  /** A phone in sync whose signer answers what `answers` says, with every ask it was given. */
  function phone(answers: (reason: string | undefined) => boolean) {
    const asked: (string | undefined)[] = [];
    const signer: SessionSigner = {
      session: () => undefined,
      subIntent: (_key, scope, _confirmed, reason) => {
        if (scope !== "peers") {
          return undefined;
        }
        asked.push(reason);
        return answers(reason) ? { type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw" } : undefined;
      },
    };
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "id", now: () => AT });
    const hear = (...frames: ServerFrame[]) =>
      frames.flatMap((frame) => chat.received(encodeServerFrame(frame, speaking)).frames.map((text) => JSON.parse(String(text)) as { type: string }));
    chat.connected();
    hear({ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: [], activationKey: "key-1" } as ServerFrame);
    return { chat, asked, hear };
  }

  it("is told to the signer, and said with the sub-intent it signed", () => {
    const { asked, hear } = phone(() => true);
    expect(hear(ask("peers", "send"))).toEqual([{ v: 1, type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw", reason: "send" }]);
    expect(hear(ask("peers", "open", "open", "r-2"))).toEqual([{ v: 1, type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw", reason: "open" }]);
    expect(asked).toEqual(["send", "open"]);
  });

  it("stays open where the device doesn't sign yet, with no decline, and is answered once when it is tried again", () => {
    let signs = false;
    const { chat, asked, hear } = phone(() => signs);
    expect(hear(ask("peers", "send"))).toEqual([]);
    signs = true;
    const again = () => chat.answerPeers().frames.map((text) => JSON.parse(String(text)));
    expect(again()).toEqual([{ v: 1, type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw", reason: "send" }]);
    expect(again()).toEqual([]);
    expect(asked).toEqual(["send", "send"]);
  });

  it("is tried no more once the request closed, or the connection ended", () => {
    const { chat, asked, hear } = phone(() => false);
    hear(ask("peers", "send"), ask("peers", "open", "open", "r-2"), ask("peers", "send", "closed"));
    chat.answerPeers();
    expect(asked).toEqual(["send", "open", "open"]);
    chat.disconnected();
    chat.answerPeers();
    expect(asked).toHaveLength(3);
  });
});
