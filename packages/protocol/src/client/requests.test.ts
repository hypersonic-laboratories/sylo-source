// A to-do and a reminder made from a contact's card on the wire (rule 1173): the fixed words with the record's id beside them, the id left out of every
// connection that did not say `requests`, and what a row made of either tells its reader.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, OWN_SPEECH } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { REQUEST_ID, REQUEST_TITLE } from "./requests.ts";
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
