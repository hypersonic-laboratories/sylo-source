// What Remote does for the person's own sessions that another program runs: the one act a session offers (a move, where its owner can release it), the menu's Move
// here row, and the ended note. There is no copy: words to a live session go where it runs, and one that ended resumes in place.
import { describe, expect, it } from "vitest";

import { endedNoteShows, isOwn, sessionAct } from "./existing";
import { sessionMenuKeys } from "./menuItems";

const base = { run: undefined, session: "a" } as const;
const live = { ...base, elsewhere: { program: "terminal" as const } };

describe("the one act a session offers", () => {
  it("is a move where the owner releases and the connection moves, and none otherwise: there is no copy", () => {
    expect(sessionAct({ ...live, release: true }, { moves: true })).toBe("move");
    expect(sessionAct({ ...live, release: true }, { moves: false })).toBe("none");
    expect(sessionAct(live, { moves: true })).toBe("none");
    expect(sessionAct({ ...live, deliver: true } as typeof live, { moves: true })).toBe("none");
    expect(sessionAct({ ...live, run: "r", release: true }, { moves: true })).toBe("none");
    expect(sessionAct({ ...base, elsewhere: undefined }, { moves: true })).toBe("none");
  });
  it("is for the person's own session only, never a run of Sylo's", () => {
    expect(isOwn(base)).toBe(true);
    expect(isOwn({ run: "r", session: "a" })).toBe(false);
  });
});

describe("the ended note", () => {
  const ended = { ...base, state: "ended" as const, elsewhere: undefined, deliver: undefined };
  it("shows for an ended session of the person's own", () => {
    expect(endedNoteShows(ended, false)).toBe(true);
  });
  it("does not show for a run of Sylo's, one that runs, or one the live card already speaks for", () => {
    expect(endedNoteShows({ ...ended, run: "r" }, false)).toBe(false);
    expect(endedNoteShows({ ...ended, state: "working" }, false)).toBe(false);
    expect(endedNoteShows({ ...ended, elsewhere: { program: "terminal" } }, false)).toBe(false);
    expect(endedNoteShows(ended, true)).toBe(false);
  });
});

describe("Move here in the session menu", () => {
  it("is offered only where the menu is given a move", () => {
    expect(sessionMenuKeys({ needsYou: false, move: true })).toEqual(["rename", "move", "archive", "delete"]);
    expect(sessionMenuKeys({ needsYou: false })).not.toContain("move");
  });
});
