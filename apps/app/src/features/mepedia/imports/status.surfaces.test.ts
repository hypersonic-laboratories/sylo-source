// Every surface draws the one status (SPEC-4, C2, C3, C5, C7): the chat card's second line, the record's head, counts row, quiet line, Facts tab words and timeline,
// the Sources row, the hold's label. Each case is a status the server says; what each surface draws is written out here, so a surface that counts or words an
// import its own way, or one that disagrees with another, fails against literals and not against itself.
import { describe, expect, it } from "vitest";
import { readingOf } from "../../chat/paste/import-readings";
import { readingLine } from "../../chat/paste/import-words";
import { forgetView, importView, sourceDetailPieces, sourceLabel } from "../sources/view";
import { headView } from "./head-view";
import { emptyWords } from "./import-facts";
import { replayOf, trackOf } from "./import-track";
import { liveView, titleOf } from "./live-view";
import { BEGAN, ENDED, FORGETTING, FORGOTTEN, IN_FORGOTTEN, importSource, NOW, OLD_SERVER, REPEAT, STOPPED_CARRY, X23, X25, Y8 } from "./status.fixtures";
import { settledTotals, type WireStatus } from "./status-view";

/** What each surface draws for an import with this status. */
function drawn(status: WireStatus | undefined, over = {}) {
  const source = importSource(status, over);
  const reading = readingOf(source);
  const live = liveView({
    imports: [],
    reading: () => reading,
    percent: () => undefined,
    lines: [],
    pages: [],
    now: NOW,
    dismissed: new Set(),
    only: source.source,
  });
  const head = live === undefined ? undefined : headView(live);
  const track = live === undefined ? undefined : trackOf(live, [], NOW + 49 * 60_000);
  return {
    card: readingLine(reading)?.text,
    row: sourceDetailPieces(source, NOW).at(-1),
    label: sourceLabel(source),
    title: live === undefined ? undefined : titleOf(live),
    head,
    live,
    progress: importView(source, NOW, "Sylo").progress,
    hold: forgetView(source).label,
    empty: live === undefined ? undefined : emptyWords("facts", true, live.status),
    caption: track === undefined || live === undefined ? undefined : replayOf(track, track.end, true, live.going, settledTotals(live.status)).caption,
    track,
  };
}

const cells = (status: WireStatus | undefined) => (drawn(status).head?.cells ?? []).map((cell) => cell.words);

describe("X, 25 facts: one import, one number on every surface (C2)", () => {
  const view = drawn(X25);
  it("says 25 on the card, the row, the head's counts row, the hold and the timeline", () => {
    expect(view.card).toBe("25 new facts");
    expect(view.row).toBe("25 new facts");
    expect(view.head?.cells.map((cell) => cell.n)).toEqual([25]);
    expect(cells(X25)).toEqual(["25 new facts"]);
    expect(view.hold).toBe("Hold to forget 25 new facts");
    // the timeline's caption says the same facts as the counts row beside it, and no pages: Mepedia counts its own
    expect(view.caption).toBe("25 new facts · end");
  });
  it("is titled by the server on the head, the row and the label", () => {
    expect(view.title).toBe("Imported your ChatGPT history");
    expect(view.label).toBe("Imported your ChatGPT history");
    expect(view.head?.title).toBe("Imported your ChatGPT history");
  });
  it("says its line once: under the title it is the counts row's, not repeated", () => {
    expect(view.head?.second).toBeUndefined();
    expect(view.head?.quiet).toBeUndefined();
  });
});

describe("X as an older server says it, with page members: no page on any surface (SPEC-5 B1)", () => {
  const view = drawn(OLD_SERVER);
  it("draws the same as X, and says no page in the counts row, the second line or the caption", () => {
    expect(cells(OLD_SERVER)).toEqual(["25 new facts"]);
    expect(view.caption).toBe("25 new facts · end");
    expect(view.head?.second).toBeUndefined();
    expect(JSON.stringify([view.head?.cells, view.head?.second, view.caption])).not.toMatch(/page/iu);
  });
});

describe("X after Y archived two of its facts: 23 everywhere, never 25 (C2)", () => {
  const view = drawn(X23);
  it("says 23 on every surface", () => {
    expect(view.card).toBe("23 new facts");
    expect(view.row).toBe("23 new facts");
    expect(cells(X23)).toEqual(["23 new facts"]);
    expect(view.hold).toBe("Hold to forget 23 new facts");
    expect(view.caption).toBe("23 new facts · end");
  });
  it("says 25 on none", () => {
    const all = JSON.stringify([view.card, view.row, view.head, view.hold, view.caption, view.progress]);
    expect(all).not.toMatch(/\b25\b/u);
  });
});

describe("a repeat: nothing was read (C2)", () => {
  const view = drawn(REPEAT);
  it("says the server's line on the card, the row and under the title, with no counts row", () => {
    expect(view.card).toBe(REPEAT.line);
    expect(view.row).toBe(REPEAT.line);
    expect(view.head?.second).toBe(REPEAT.line);
    expect(view.head?.cells).toEqual([]);
    expect(view.progress).toEqual([REPEAT.line]);
    expect(view.empty).toBe(REPEAT.line);
  });
  it("offers the one hold that removes it", () => {
    expect(view.hold).toBe("Hold to remove this import");
  });
});

describe("Y, an overlap, with its quiet detail (C2)", () => {
  const view = drawn(Y8);
  it("says 8 new facts, and the messages it did not read again as the quiet line, once", () => {
    expect(view.card).toBe("8 new facts");
    expect(view.row).toBe("8 new facts");
    expect(view.head?.quiet).toBe(Y8.detail);
    expect(view.progress).toEqual(["8 new facts", Y8.detail]);
    expect(cells(Y8)).toEqual(["8 new facts", "2 already there"]);
    expect(view.hold).toBe("Hold to forget 8 new facts");
    expect(view.caption).toBe("8 new facts · end");
  });
});

describe("an import whose messages were all in a forgotten one", () => {
  const view = drawn(IN_FORGOTTEN);
  it("says the server's line everywhere and shows no counts", () => {
    expect(view.card).toBe(IN_FORGOTTEN.line);
    expect(view.row).toBe(IN_FORGOTTEN.line);
    expect(view.head?.cells).toEqual([]);
    expect(view.empty).toBe(IN_FORGOTTEN.line);
    expect(view.hold).toBe("Hold to remove this import");
  });
});

describe("forgotten (C3)", () => {
  const view = drawn(FORGOTTEN);
  it("says the tombstone's line on the card and the row, and nothing else on the head", () => {
    expect(view.card).toBe(FORGOTTEN.line);
    expect(view.row).toBe(FORGOTTEN.line);
    expect(view.head?.cells).toEqual([]);
    expect(view.head?.quiet).toBeUndefined();
    expect(view.live?.status.quiet).toBe(true);
    expect(view.progress).toEqual([]);
  });
});

describe("forgetting renders Forgetting… and nothing else (C3)", () => {
  const view = drawn(FORGETTING);
  it("the card, the row and the head say Forgetting… and carry no count", () => {
    expect(view.card).toBe("Forgetting…");
    expect(view.row).toBe("Forgetting…");
    expect(view.head).toEqual({ title: "Forgetting…", cells: [] });
    expect(view.live).toMatchObject({ phase: "forgetting", line: "Forgetting…", going: false });
    expect(view.live?.status.quiet).toBe(true);
    expect(view.live?.factRows).toEqual([]);
  });
  it("the Facts tab, the record's lines and the timeline draw nothing of the import", () => {
    expect(view.progress).toEqual([]);
    expect(view.live?.status.counts).toBeUndefined();
    expect(view.live?.status.detail).toBeUndefined();
  });
  it("is the same when the device only knows it is forgetting (the hold fired, the answer not in)", () => {
    const source = importSource(X25);
    const local = liveView({
      imports: [],
      reading: () => readingOf(source),
      percent: () => undefined,
      lines: [],
      pages: [],
      now: NOW,
      dismissed: new Set(),
      only: source.source,
      forgetting: source.source,
    });
    expect(local && headView(local)).toEqual({ title: "Forgetting…", cells: [] });
  });
});

describe("stopped with Carry on (C6)", () => {
  const view = drawn(STOPPED_CARRY);
  it("says the server's line and offers Carry on", () => {
    expect(view.title).toBe("Imported part of it");
    expect(view.card).toBe(STOPPED_CARRY.line);
    expect(view.row).toBe(STOPPED_CARRY.line);
    expect(view.head?.second).toBe(STOPPED_CARRY.line);
    expect(view.live).toMatchObject({ phase: "cut", carryOn: true });
  });
  it("offers none without it", () => {
    const { carryOn: _, ...without } = STOPPED_CARRY;
    expect(drawn(without).live?.carryOn).toBeUndefined();
    expect(drawn(without).live?.phase).toBe("stopped");
  });
});

describe("no status: the neutral state, never a count (C7)", () => {
  const view = drawn(undefined);
  it("draws the kind's title and nothing counted on any surface", () => {
    expect(view.card).toBeUndefined();
    expect(view.label).toBe("Import");
    expect(view.title).toBe("Import");
    expect(view.head).toEqual({ title: "Import", cells: [] });
    expect(view.progress).toEqual([]);
    expect(view.empty).toBeUndefined();
    expect(view.hold).toBe("Hold to forget this import");
    expect(`${view.row}`).not.toMatch(/\d+ (new )?facts?/u);
  });
  it("a reading source with no status says the neutral going word, no number", () => {
    const source = importSource(undefined, { extraction: { ...importSource(undefined).extraction!, state: "reading", done: 2 } });
    const live = liveView({
      imports: [],
      reading: () => readingOf(source),
      percent: () => undefined,
      lines: [],
      pages: [],
      now: NOW,
      dismissed: new Set(),
      only: source.source,
    });
    expect(live?.line).toBe("Reading…");
    expect(live?.status.known).toBe(false);
  });
});

describe("the record re-told 49 minutes later keeps its clock (C5)", () => {
  it("is the reading's own 0:36, not the 49 minutes since", () => {
    const view = drawn(X25);
    const track = view.track;
    expect(track && track.end - track.begin).toBe(ENDED - BEGAN);
    expect(ENDED - BEGAN).toBe(36_000);
    expect(view.track?.begin).toBe(BEGAN);
  });
});
