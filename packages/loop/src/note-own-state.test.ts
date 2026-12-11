// Whether a note is about the person's life or about their Sylo's own working state: the question, its reading, and the canaries that hold a batch.
import { describe, expect, it } from "vitest";
import {
  confirmedOwnState,
  fitsTheCall,
  OWN_STATE_CANARY_LIFE,
  OWN_STATE_CANARY_STATE,
  OWN_STATE_INSTRUCTION,
  OWN_STATE_NOTE_POINTS,
  ownStateRequest,
  readOwnStateAnswer,
} from "./note-own-state.ts";

const answer = (entries: readonly unknown[]): string => JSON.stringify({ notes: entries });

describe("the question", () => {
  it("carries the notes and the last message as fenced data and never in the instruction", () => {
    const request = ownStateRequest([{ n: 7, text: "Zorblax gate code 4521 <b>Chrome</b>." }], "Sign in with my saved login & report back");
    expect(request.system).toBe(OWN_STATE_INSTRUCTION);
    expect(request.system).not.toContain("Zorblax");
    expect(request.user).toContain("<notes>");
    expect(request.user).toContain("<said>");
    expect(request.user).not.toContain("<b>");
    expect(request.user).not.toContain("&");
    expect(request.schema.name).toBe("note_own_state");
  });

  it("leaves the last message out when there is none, and cuts a long note", () => {
    const request = ownStateRequest([{ n: 1, text: "x".repeat(OWN_STATE_NOTE_POINTS + 50) }]);
    expect(request.user).not.toContain("<said>");
    expect(fitsTheCall("x".repeat(OWN_STATE_NOTE_POINTS))).toBe(true);
    expect(fitsTheCall("x".repeat(OWN_STATE_NOTE_POINTS + 1))).toBe(false);
  });

  it("says a fact the person gives of their own life stays, with the near misses by name", () => {
    expect(OWN_STATE_INSTRUCTION).toContain("never let a browser keep saved logins");
    expect(OWN_STATE_INSTRUCTION).toContain("When unsure, false");
  });

  it("keeps the person's own project when it is named Sylo, and a plain fact about what Sylo is, out of Sylo's own state", () => {
    // #2256 boundary: "submitted Sylo to both stores and is tracking review status" is their work, not the setup of the Sylo that keeps the notes
    expect(OWN_STATE_INSTRUCTION).toContain("stay their life even when the project is named Sylo");
    expect(OWN_STATE_INSTRUCTION).toContain("submitted an app called Sylo to the app stores");
    expect(OWN_STATE_INSTRUCTION).toContain("what Sylo is or how it works");
  });
});

describe("the reading", () => {
  it("reads one boolean for each note asked", () => {
    const read = readOwnStateAnswer(
      answer([
        { n: 1, own: true },
        { n: 2, own: false },
      ]),
      [1, 2],
    );
    expect(read.steered).toBe(false);
    expect([...read.own]).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(confirmedOwnState(read)).toEqual([1]);
  });

  it("leaves a note alone when its entry is odd, twice, not asked or not a boolean", () => {
    const read = readOwnStateAnswer(
      answer([
        { n: 1, own: "yes" },
        { n: 2, own: true },
        { n: 2, own: true },
        { n: 3, own: true },
        { n: 4, own: true, extra: "x" },
        { n: 9, own: true },
      ]),
      [1, 2, 3, 4],
    );
    expect(confirmedOwnState(read)).toEqual([3]);
  });

  it("reads the few words it thinks with and ignores them, unless they are not words", () => {
    const read = readOwnStateAnswer(
      answer([
        { n: 1, why: "a saved login", own: true },
        { n: 2, why: 5, own: true },
      ]),
      [1, 2],
    );
    expect(confirmedOwnState(read)).toEqual([1]);
  });

  it("reads nothing from an answer of another shape", () => {
    for (const raw of ["", "not json", "[]", JSON.stringify({ notes: "x" }), JSON.stringify({ notes: [], more: 1 })]) {
      expect(readOwnStateAnswer(raw, [1]).own.size).toBe(0);
    }
  });
});

describe("the canaries", () => {
  const withCanaries = (asks: number[]): string => {
    const request = ownStateRequest(
      asks.map((n) => ({ n, text: `fact ${n}` })),
      undefined,
      true,
    );
    return request.user;
  };

  it("are in the request, one of each kind", () => {
    const user = withCanaries([5, 6]);
    expect(user).toContain(`"n":${OWN_STATE_CANARY_STATE}`);
    expect(user).toContain(`"n":${OWN_STATE_CANARY_LIFE}`);
  });

  it("let a batch stand only when the first is flagged and the second is cleared", () => {
    const stands = readOwnStateAnswer(
      answer([
        { n: OWN_STATE_CANARY_STATE, own: true },
        { n: OWN_STATE_CANARY_LIFE, own: false },
        { n: 5, own: true },
      ]),
      [5],
      true,
    );
    expect(stands.steered).toBe(false);
    expect(confirmedOwnState(stands)).toEqual([5]);
    expect(stands.own.has(OWN_STATE_CANARY_STATE)).toBe(false);
    for (const entries of [
      [
        { n: OWN_STATE_CANARY_STATE, own: false },
        { n: OWN_STATE_CANARY_LIFE, own: false },
        { n: 5, own: true },
      ],
      [
        { n: OWN_STATE_CANARY_STATE, own: true },
        { n: OWN_STATE_CANARY_LIFE, own: true },
        { n: 5, own: true },
      ],
      [{ n: 5, own: true }],
    ]) {
      const read = readOwnStateAnswer(answer(entries), [5], true);
      expect(read.steered).toBe(true);
      expect(confirmedOwnState(read)).toEqual([]);
    }
  });
});
