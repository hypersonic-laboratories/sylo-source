// One date format across Mepedia: month first ("Oct 20, 2026"), the year left out only for the year it is read in. Every place Mepedia
// writes a day or a time comes through the one formatter (`formatDate`), so these read each of them in the same year, a later year and
// an earlier one, for a source older than a week, a time of day, and a date written inside a fact.
import { describe, expect, it } from "vitest";

import { date, dayWords, inSentence, moment, short } from "../things/time";
import { factFace } from "./front/new-view";
import { rowsOf } from "./noted/view";
import { derivedEntries } from "./pages/derived";
import { runsOf } from "./pages/written-view";
import { excerptOf, factSources, sourceDetail, whenWords } from "./sources/view";
import { ago, factWords } from "./words";

const NBSP = "\u00A0";
/** A local time, so the day is the same whatever the zone the tests run in. */
const at = (y: number, m: number, d: number, h = 13, min = 21) => new Date(y, m - 1, d, h, min).getTime();
const TODAY = at(2026, 10, 20, 15, 0);
const NEXT_YEAR = at(2027, 3, 15, 15, 0);
const plain = (words: string) => words.replaceAll(NBSP, " ");

describe("a day, month first", () => {
  it("leaves the year out for the year it is read in, and keeps it otherwise", () => {
    expect(plain(dayWords(at(2026, 10, 20), TODAY))).toBe("Oct 20");
    expect(plain(dayWords(at(2026, 10, 20), NEXT_YEAR))).toBe("Oct 20, 2026");
    expect(plain(dayWords(at(2025, 12, 31), TODAY))).toBe("Dec 31, 2025");
    expect(plain(dayWords(at(2027, 1, 2), TODAY))).toBe("Jan 2, 2027");
  });

  it("is how Things' rows write one too", () => {
    expect(plain(short(at(2026, 10, 3), TODAY))).toBe("Oct 3");
    expect(plain(short(at(2026, 10, 3), NEXT_YEAR))).toBe("Oct 3, 2026");
    expect(plain(inSentence(at(2026, 10, 3), NEXT_YEAR))).toBe("on Oct 3, 2026");
    expect(plain(date(at(2026, 10, 3), TODAY))).toBe("Sat, Oct 3");
    expect(plain(date(at(2026, 10, 3), NEXT_YEAR))).toBe("Sat, Oct 3, 2026");
    expect(plain(moment(at(2026, 10, 3), NEXT_YEAR))).toBe("Oct 3, 2026, 1:21 PM");
    expect(plain(moment(at(2026, 10, 3), TODAY))).toBe("Oct 3, 1:21 PM");
  });
});

describe("how long ago, then the day", () => {
  const written = at(2026, 10, 3, 9, 0);

  it("says the day month first once it is a week old, with its year when it is another year's", () => {
    expect(plain(ago(written, TODAY))).toBe("Oct 3");
    expect(plain(ago(written, NEXT_YEAR))).toBe("Oct 3, 2026");
    expect(plain(ago(TODAY - 60_000 * 5, TODAY))).toBe("5 min ago");
  });

  it("is what 'Last updated' and 'Last noted' say a year on", () => {
    // the owner's finding: "Last updated Oct 20" read in a later year dropped the year it needed
    expect(plain(`Last updated ${ago(at(2026, 10, 14), NEXT_YEAR)}`)).toBe("Last updated Oct 14, 2026");
    expect(plain(`Last noted ${ago(at(2026, 10, 14), at(2026, 10, 30))}`)).toBe("Last noted Oct 14");
  });
});

describe("Sources", () => {
  const source = (when: number) => ({ source: "s", kind: "message", at: when, version: 1, state: "kept", facts: 2 }) as never;

  it("writes a source from the last week as a weekday, and an older one month first, with its time", () => {
    expect(whenWords(at(2026, 10, 17), TODAY)).toMatch(/^(Sat|Sun|Mon|Tue|Wed|Thu|Fri)$/);
    expect(plain(whenWords(at(2026, 10, 13), TODAY))).toBe("Oct 13");
    expect(plain(sourceDetail(source(at(2026, 10, 13)), TODAY))).toBe("Message · Oct 13, 1:21 PM · 2 facts");
  });

  it("never writes a day first, in the same year or any other", () => {
    for (const [then, now] of [
      [at(2026, 10, 2), TODAY],
      [at(2025, 10, 2), TODAY],
      [at(2026, 10, 2), NEXT_YEAR],
      [at(2026, 3, 9), at(2026, 10, 20)],
    ] as const) {
      expect(plain(whenWords(then, now)), String(then)).toMatch(/^[A-Z][a-z]{2} \d{1,2}(, \d{4})?$/);
    }
    expect(plain(whenWords(at(2025, 10, 2), TODAY))).toBe("Oct 2, 2025");
    expect(plain(whenWords(at(2026, 10, 2), NEXT_YEAR))).toBe("Oct 2, 2026");
  });
});

describe("a date inside a fact, drawn", () => {
  it("is said month first wherever a fact is drawn", () => {
    expect(factWords("Lena was born 12 May 1990", TODAY)).toBe("Lena was born May 12, 1990");
    expect(factWords("Started at Northwind on 14 September 2026", TODAY)).toBe("Started at Northwind on Sep 14");
    expect(factWords("Started at Northwind on 14 September 2026", NEXT_YEAR)).toBe("Started at Northwind on Sep 14, 2026");
    expect(factWords("Likes the back room at Casa Lume", TODAY)).toBe("Likes the back room at Casa Lume");
  });

  it("reaches Just learned and the Facts list, and leaves the kept words alone", () => {
    const fact = { key: "k", lineId: "1", text: "Your sister was born 12 May 1990.", at: TODAY, sensitive: false } as never;
    expect(factFace(fact, TODAY).words).toBe("Your sister was born May 12, 1990.");
    const line = { id: "1", text: "Beagle born on 3 March 2019 who hates the vet", at: TODAY, by: "sylo" } as never;
    const [row] = rowsOf([line], TODAY, "Sylo");
    expect(row?.text).toBe("Beagle born on Mar 3, 2019 who hates the vet");
    expect(row?.line).toBe(line);
    expect((line as { text: string }).text).toBe("Beagle born on 3 March 2019 who hates the vet");
  });

  it("does not touch a sensitive fact's hidden words", () => {
    const fact = { key: "k", lineId: "1", text: "Takes it on 3 March 2019", at: TODAY, sensitive: true } as never;
    expect(factFace(fact, TODAY).words).toBe("A sensitive fact");
  });
});

describe("a date inside what a reference, a page and a source say", () => {
  it("is said month first in a source's row", () => {
    const message = { source: "s", kind: "message", anchor: { seq: 4 }, at: TODAY, version: 1, state: "kept", facts: 1 } as never;
    const [view] = factSources({ at: TODAY, sources: [{ source: "s", quote: "my anniversary is 14 June." }] } as never, () => message, TODAY);
    expect(view?.quote).toBe("my anniversary is Jun 14.");
  });

  it("is said month first in the model's prose, and a page named for a date", () => {
    const runs = runsOf("Lena was born on 12 May 1990 and renewed on October 20, 2026.", { targets: new Map() }, () => undefined, TODAY);
    expect(runs.map((run) => run.text).join("")).toBe("Lena was born on May 12, 1990 and renewed on Oct 20.");
    // without a clock the prose is left as written (a draft being edited is shown as typed)
    expect(runsOf("born on 12 May 1990", { targets: new Map() }, () => undefined)[0]?.text).toBe("born on 12 May 1990");
    // an event the person made themselves is a page from two notes
    const about = [{ name: "14 June", kind: "event" }];
    const notes = [
      { id: "1", text: "Your anniversary is 14 June each year.", at: TODAY, about, by: "you" },
      { id: "2", text: "You book the table a week before.", at: TODAY - 1, about, by: "you" },
    ] as never;
    const pages = derivedEntries(notes, TODAY);
    expect(pages.map((page) => page.name)).toContain("Jun 14");
    expect(pages.flatMap((page) => page.lines.map((line) => line.text))).toContain("Your anniversary is 14 June each year.");
  });
});

describe("a title cut short", () => {
  it("keeps the year of a day it was cut after", () => {
    expect(excerptOf("I renewed my gym card on Oct 20, 2026 and it lapses on Feb 3, 2027")).toBe("I renewed my gym card on Oct 20, 2026…");
    expect(excerptOf("I renewed my gym card on Oct 20 then it lapses")).toBe("I renewed my gym card on Oct 20…");
    expect(excerptOf("short words")).toBe("short words");
  });
});
