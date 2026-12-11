// The clients' session and a move to the person's computer (client protocol, rules 958 and 959): a begin or an end asked while the connection isn't
// open waits for its welcome, so a window reopened during a take-in begins its move on the connection it is opening rather than being refused at once.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ClientFrame, ServerFrame } from "./frames.ts";
import { HOME_MINOR } from "./home.ts";
import { ChatSession, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 7, 12, 0, 0);
const STATEMENT = "S".repeat(40);
const MOVE = "A".repeat(43);
const BEFORE = "B".repeat(43);

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function welcomed(chat: ChatSession, minor: number): Step {
  return chat.received(encodeServerFrame({ type: "welcome", minor, latestSeq: 0, serverMinor: minor } satisfies ServerFrame));
}

const moves = (step: Step) => sent(step).filter((frame) => frame.type === "home_move_begin" || frame.type === "home_move_abort");
const refusals = (step: Step) => step.events.filter((event) => event.kind === "home_move");

describe("a move begun on a connection that isn't open yet", () => {
  it("begins at once on an open connection of the home's minor", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    welcomed(chat, HOME_MINOR);
    expect(moves(chat.beginMove(STATEMENT))).toEqual([{ type: "home_move_begin", statement: STATEMENT }]);
  });

  it("waits for the welcome, the newest begin alone, rather than being refused while the window's connection opens", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    const early = chat.beginMove("b2xkZXI");
    expect(refusals(early)).toEqual([]);
    expect(moves(early)).toEqual([]);
    chat.connected();
    const during = chat.beginMove(STATEMENT);
    expect([...refusals(during), ...moves(during)]).toEqual([]);
    expect(moves(welcomed(chat, HOME_MINOR))).toEqual([{ type: "home_move_begin", statement: STATEMENT }]);
    expect(moves(chat.received(encodeServerFrame({ type: "pong" }))), "sent once").toEqual([]);
  });

  it("sends the ends first, then the begin asked after them, and an end drops a begin asked before it", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.abortMove(BEFORE);
    chat.beginMove(STATEMENT);
    chat.connected();
    expect(moves(welcomed(chat, HOME_MINOR))).toEqual([
      { type: "home_move_abort", move: BEFORE },
      { type: "home_move_begin", statement: STATEMENT },
    ]);
    chat.disconnected();
    chat.beginMove(STATEMENT);
    chat.abortMove(MOVE);
    chat.connected();
    expect(moves(welcomed(chat, HOME_MINOR))).toEqual([{ type: "home_move_abort", move: MOVE }]);
  });

  it("is refused old_connection once the connection opens below the home's minor, and an end then goes nowhere", () => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.beginMove(STATEMENT);
    chat.abortMove(BEFORE);
    chat.beginMove(STATEMENT);
    chat.connected();
    const opened = welcomed(chat, HOME_MINOR - 1);
    expect(moves(opened)).toEqual([]);
    expect(refusals(opened)).toEqual([{ kind: "home_move", frame: { type: "home_move", state: "refused", code: "old_connection" } }]);
    const again = chat.beginMove(STATEMENT);
    expect(refusals(again)).toEqual([{ kind: "home_move", frame: { type: "home_move", state: "refused", code: "old_connection" } }]);
  });
});
