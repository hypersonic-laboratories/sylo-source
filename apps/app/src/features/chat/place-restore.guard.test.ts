import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

// Coming back to a conversation left part way up lands on the rows that were on screen, at the same place, in the first frame it is seen, and nothing moves it
// after (emulator, Remote twin of 20,000 lines each: a session left with a fling came back several messages nearer the end). Two things carry it, each in one place:
//   - the place is where the list stands when it is left: kept as the reader's finger, its fling and anything that carries the list on after them move it
//     (Transcript's onScroll tells the screen's `onScrolled` for a reader who is away, not only while a finger is down);
//   - the list is put there once, hidden, by Transcript itself (`placedAtPlace`: the row read against where it was left whenever the rows around it have been
//     quiet, the list shown when it stands there), so no screen aims it again on a timer.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("a place is kept where the list stands when it is left", () => {
  it("tells the screen of every scroll of a reader who is away, and of one at the end, not only of a finger's", () => {
    const src = code(read("./Transcript.tsx"));
    expect(src).toMatch(
      /\(gap <= PIN_SLOP \|\| touching\(\) \|\| awayRef\.current\) && \(startAt === undefined \|\| placing\.current\.placed\)\) onScrolled\?\.\(\)/,
    );
  });
});

describe("a place is restored by the Transcript, once, hidden, and read from the rows as they are", () => {
  it("puts a list that opens at a place at it before the list is shown, and at the end the way it did", () => {
    const src = code(read("./Transcript.tsx"));
    // the error is read from the list's own rows and the room above them as they are now, by the row's id (rows may have come above it)
    expect(src).toMatch(/nextAim\(placing\.current, state, aimAt\(at\), padTop\.current\)/);
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*padTop\.current = restingTop\(topInset\);\s*\}\);/);
  });

  it("is placed afresh for each list: switching to another thread (main chat, a side chat) swaps the rows in one render and remounts the list under the same Transcript", () => {
    const src = code(read("./Transcript.tsx"));
    // hidden from the first frame of the other thread's list when it opens at a place
    expect(src).toMatch(/if \(listShownFor !== listKey\) \{\s*setListShownFor\(listKey\);\s*if \(startAt !== undefined\) setListShown\(false\);\s*\}/);
    // and its placing starts over (unless it opens at its end after a list that was put): without it `watchPlace` returns at `placed` and the list shows at the place as laid out from guessed heights,
    // and a beat armed for the list before (it holds that thread's `startAt`) runs into the new one
    // (a list that opens at its end after one that was put keeps it: the follower holds it, and checking it again moved a Remote session left at its end 1,400 pt)
    expect(src).toMatch(
      /useLayoutEffect\(\(\) => \{\s*if \(startAt === undefined && placing\.current\.placed\) return;\s*resetPlacing\(placing\.current\);\s*setPlaced\(false\);\s*\}, \[listKey\]\);/,
    );
    // every beat is of the list it is for: where the list opens is read through a ref set by each render, never from the closure of the render that armed the beat
    expect(src).toMatch(/useLayoutEffect\(\(\) => \{\s*startAtRef\.current = startAt;\s*\}\);/);
    expect(src).toMatch(/atPlace: startAtRef\.current !== undefined,\s*put: startAtRef\.current === undefined \? placedAtEnd : placedAtPlace,/);
    expect(src).toMatch(/watchPlace\(\s*placing\.current,/);
  });

  it("stops aiming when an aim moved nothing and left the error where it was, so a place out of the list's reach shows at once and never sits blank", () => {
    const src = code(read("./place-watch.ts"));
    expect(src).toMatch(/Math\.abs\(view\.scroll - last\.scroll\) <= AIM_SLOP && Math\.abs\(off - last\.off\) <= AIM_SLOP\) return undefined/);
    expect(src).toMatch(/placing\.aimed = \{ off, scroll: view\.scroll \}/);
  });

  it("is not aimed again by a screen on a timer (the second aim at 450 ms was a visible move, and aimed at rows as guessed)", () => {
    for (const file of ["../../apps/code/thread/ThreadView.tsx", "../../app/(app)/chat/index.tsx"]) {
      const src = code(read(file));
      expect(src, file).not.toMatch(/AIM_MS/);
      expect(src, file).not.toMatch(/setTimeout\([^)]*scrollToIndex/);
      expect(src, file).not.toMatch(/keepHidden|aimedFor/);
    }
  });
});
