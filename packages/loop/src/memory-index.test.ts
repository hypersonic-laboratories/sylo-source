import { describe, expect, test } from "vitest";
import {
  COSINE_FLOOR,
  decodePayload,
  encodePayload,
  INDEX_DIM,
  MAX_PARTS,
  mergeNoteHits,
  PART_POINTS,
  partsOf,
  quantize,
  queryPartOf,
  RECENCY_NEAR,
  RECENCY_POOL,
  RECENCY_SHARE,
  RRF_K,
  Scan,
  stem,
  termsOf,
  WORD_FLOOR,
  WORD_MIN,
  withRecency,
} from "./memory-index.ts";

/** A unit-ish vector pointing mostly along `axis`, with `spill` of the next axis, so cosines between two are known. */
function along(axis: number, spill = 0): number[] {
  const vector = new Array<number>(INDEX_DIM).fill(0);
  vector[axis] = 1;
  vector[(axis + 1) % INDEX_DIM] = spill;
  return vector;
}

function payload(axis: number, text: string, spill = 0): { vector: Int8Array; terms: number[] } {
  const vector = quantize(along(axis, spill));
  if (vector === undefined) {
    throw new Error("no vector");
  }
  return { vector, terms: termsOf(text) };
}

describe("what is embedded", () => {
  test("a message of words is one part, with links and marks taken out", () => {
    expect(partsOf("see https://example.com/a?b=1   my   sister's​ birthday plans")).toEqual(["see my sister's birthday plans"]);
  });

  test("too little to find is not embedded", () => {
    expect(partsOf("ok")).toEqual([]);
    expect(partsOf("👍👍👍")).toEqual([]);
    expect(partsOf("https://example.com/only-a-link")).toEqual([]);
  });

  test("a long message is cut into parts at a space, to a few", () => {
    const words = Array.from({ length: 2000 }, (_, at) => `word${at}`).join(" ");
    const parts = partsOf(words);
    expect(parts).toHaveLength(MAX_PARTS);
    for (const part of parts) {
      expect(Array.from(part).length).toBeLessThanOrEqual(PART_POINTS);
      expect(part.startsWith("word")).toBe(true);
    }
  });

  test("terms are the stems of the words, once each, without little words", () => {
    expect(termsOf("The dentist renews renewing renewed")).toEqual(termsOf("dentist renew"));
    expect(stem("renewing")).toBe("renew");
    expect(termsOf("of the and")).toEqual([]);
  });
});

describe("a payload", () => {
  test("goes to bytes and back", () => {
    const made = payload(3, "Ana's birthday dinner at Osteria Lupo");
    const decoded = decodePayload(encodePayload(made));
    expect(decoded?.terms).toBeInstanceOf(Uint32Array);
    expect([...(decoded?.terms ?? [])]).toEqual([...made.terms]);
    expect([...(decoded?.vector ?? [])]).toEqual([...made.vector]);
  });

  test("anything else is not read", () => {
    expect(decodePayload(new Uint8Array(10))).toBeUndefined();
    const bytes = encodePayload(payload(0, "birthday dinner plans"));
    expect(decodePayload(bytes.slice(0, bytes.length - 1))).toBeUndefined();
    expect(decodePayload(Uint8Array.of(2, ...bytes.slice(1)))).toBeUndefined();
  });

  test("a vector of the wrong length or of nothing is refused", () => {
    expect(quantize([1, 2, 3])).toBeUndefined();
    expect(quantize(new Array<number>(INDEX_DIM).fill(0))).toBeUndefined();
    expect(quantize(new Array<number>(INDEX_DIM).fill(Number.NaN))).toBeUndefined();
  });
});

/** Payloads of unrelated texts, so a word held by few is rare among them. */
function crowd(scan: Scan<number>, from: number): void {
  for (let at = 0; at < 60; at++) {
    scan.add(from + at, payload(20 + at, `filler message number ${at} about nothing in particular`));
  }
}

describe("a scan", () => {
  const query = quantize(along(0));

  test("finds what is near by meaning when no word is shared", () => {
    const scan = new Scan<number>(query, "which pet do I have");
    scan.add(1, payload(0, "we adopted a beagle named biscuit", 0.2));
    scan.add(2, payload(7, "the quarterly deck is due friday"));
    scan.add(3, payload(9, "tickets for the concert on saturday"));
    expect(scan.rank(6).map((hit) => hit.key)).toEqual([1]);
  });

  test("finds a name by its words alone, and not a common word by itself", () => {
    const scan = new Scan<number>(undefined, "what did Gerald do");
    scan.add(1, payload(1, "my sourdough starter is called Gerald"));
    scan.add(2, payload(2, "what do you do on weekends"));
    scan.add(3, payload(3, "weekend plans with the neighbours"));
    crowd(scan, 100);
    expect(scan.rank(6).map((hit) => hit.key)).toEqual([1]);
    // A question with one content word is read by that word (docs/architecture/memory-search.md, "Short queries"), so the row that holds it is found, with or
    // without a vector to be near by. Before, it needed two of the question's words or a name and found nothing.
    for (const vector of [undefined, quantize(along(0))]) {
      const plain = new Scan<number>(vector, "what did the capital do");
      plain.add(1, payload(1, "the capital of texas is austin"));
      crowd(plain, 100);
      expect(plain.rank(6).map((hit) => hit.key)).toEqual([1]);
    }
    // Two content words, one held by a row that has neither the other nor a name: not enough, however many words the query brings.
    const partial = new Scan<number>(undefined, "what is the capital of Texas and the best food there");
    partial.add(1, payload(1, "the capital of france is paris"));
    crowd(partial, 100);
    expect(partial.rank(6)).toEqual([]);
  });

  test("a question nothing speaks to finds nothing", () => {
    const scan = new Scan<number>(quantize(along(100)), "tell me a joke about penguins");
    scan.add(1, payload(0, "my sister lives in denver"));
    scan.add(2, payload(5, "booked the dentist for friday"));
    expect(scan.rank(6)).toEqual([]);
  });

  test("the nearest by meaning and the best by words take the first two places, each marked with what found it", () => {
    const scan = new Scan<number>(query, "Biscuit the beagle");
    scan.add(1, payload(0, "something else entirely about gardens", 0.1));
    scan.add(2, payload(0, "we adopted a beagle named Biscuit", 0.9));
    crowd(scan, 100);
    const [first, second] = scan.rank(6);
    expect(first).toMatchObject({ key: 1, byMeaning: true, byWords: false });
    expect(second).toMatchObject({ key: 2, byMeaning: true, byWords: true });
  });

  test("a caller's own matches by words take the words side's places, never the meaning side's, and are shown once", () => {
    // Eight notes the caller matched by the start of a word (none held by the scan), and three the scan finds by meaning alone.
    const scan = new Scan<number>(query, "birthday");
    scan.add(91, payload(0, "was born in the spring of ninety", 0.1));
    scan.add(92, payload(0, "came into the world in march", 0.4));
    scan.add(93, payload(0, "my mother says it was raining", 0.7));
    const prefix = [1, 2, 3, 4, 5, 6, 7, 8];
    expect(scan.rank(6, prefix).map((hit) => hit.key)).toEqual([91, 1, 92, 2, 93, 3]);
    expect(scan.rank(6, prefix)[1]).toMatchObject({ key: 1, byMeaning: false, byWords: true, words: 0 });
    // Without them the scan's own order is what it was.
    expect(scan.rank(6).map((hit) => hit.key)).toEqual([91, 92, 93]);
    // A key both lists name is placed once, where it comes first, and keeps its cosine.
    const both = scan.rank(6, [92, 1]);
    expect(both.map((hit) => hit.key)).toEqual([91, 92, 1, 93]);
    expect(both[1]).toMatchObject({ key: 92, byMeaning: true, byWords: true });
    expect(both[1]?.cosine).toBeGreaterThan(COSINE_FLOOR);
  });

  test("keeps the closest by meaning when more than the pool are near", () => {
    const scan = new Scan<number>(query, "zzzz");
    for (let at = 0; at < 200; at++) {
      scan.add(at, payload(0, "plain", 0.02 + at / 100));
    }
    const ranked = scan.rank(3);
    expect(ranked.map((hit) => hit.key)).toEqual([0, 1, 2]);
    expect(ranked[0]?.cosine ?? 0).toBeGreaterThan(COSINE_FLOOR);
  });
});

describe("the recency list of the merge", () => {
  const top = 1 / (RRF_K + 1);
  const rank = (at: number) => 1 / (RRF_K + at + 1);
  /** Keys 10 and up are versions of one thing (cosine 0.9 to each other), the rest are unrelated (0.3). */
  const similar = (a: number, b: number) => (a >= 10 && b >= 10 ? 0.9 : 0.3);

  test("puts the newer version of a fact before the older when the older leads it by less than a quarter of a top rank", () => {
    const hits = [
      { key: 10, score: rank(0) },
      { key: 11, score: rank(1) },
    ];
    expect(withRecency(hits, (key) => (key === 11 ? 2000 : 1000), similar).map((hit) => hit.key)).toEqual([11, 10]);
  });

  test("keeps an older match ahead whose lead is greater than that: here half a top rank (a scan's places never lead by so much, see the next test)", () => {
    const hits = [
      { key: 10, score: rank(0) + 0.5 * top },
      { key: 11, score: rank(1) },
    ];
    expect(RECENCY_SHARE).toBe(0.25);
    expect(withRecency(hits, (key) => (key === 11 ? 2000 : 1000), similar).map((hit) => hit.key)).toEqual([10, 11]);
  });

  test("moves nothing outside a group of versions for another's date: unrelated matches keep the order of the other lists, versions keep the places they held", () => {
    const hits = [
      { key: 1, score: rank(0) },
      { key: 10, score: rank(1) },
      { key: 2, score: rank(2) },
      { key: 11, score: rank(3) },
      { key: 3, score: rank(4) },
    ];
    const at = (key: number) => ({ 1: 1, 2: 2, 3: 3, 10: 100, 11: 200 })[key as 1];
    expect(withRecency(hits, at, similar).map((hit) => hit.key)).toEqual([1, 11, 2, 10, 3]);
    // the newest unrelated match is no better off for being new
    expect(
      withRecency(
        hits,
        (key) => (key === 3 ? 9999 : 1),
        () => 0.1,
      ).map((hit) => hit.key),
    ).toEqual([1, 10, 2, 11, 3]);
  });

  test("looks only at the best RECENCY_POOL, leaves a lower hit where it was, and keeps the order with no time or no vector", () => {
    const hits = Array.from({ length: RECENCY_POOL + 2 }, (_, at) => ({ key: 10 + at, score: rank(at) }));
    const newest = (key: number) => key;
    const lifted = withRecency(hits, newest, similar).map((hit) => hit.key);
    expect(lifted.slice(RECENCY_POOL)).toEqual([10 + RECENCY_POOL, 11 + RECENCY_POOL]);
    expect(withRecency(hits, () => undefined, similar).map((hit) => hit.key)).toEqual(hits.map((hit) => hit.key));
    expect(withRecency(hits, newest, () => undefined).map((hit) => hit.key)).toEqual(hits.map((hit) => hit.key));
    expect(withRecency([], newest, similar)).toEqual([]);
    expect(RECENCY_NEAR).toBeGreaterThan(0.6);
  });

  test("over a scan's places the newer version goes first outright, from any place in the pool, and one below the pool keeps its place", () => {
    // `Scan.rank` scores a place `1 / (RRF_K + place + 1)`: the ten places of the pool span 0.0021, under a quarter of a top rank (0.0041).
    // Keys 1 to 9 are unrelated; 10, 11 and 12 are versions, at the first place, the last of the pool and the first below it.
    const keys = [10, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12];
    const places = keys.map((key, at) => ({ key, score: rank(at) }));
    const when = (key: number) => ({ 10: 100, 11: 200, 12: 300 })[key as 10] ?? 1;
    const lifted = withRecency(places, when, similar).map((hit) => hit.key);
    // 11, the newest of the three versions, takes the first place and 10 the last of the pool's two it held; 12 is below the pool and stays where it was.
    expect(lifted[0]).toBe(11);
    expect(lifted[RECENCY_POOL - 1]).toBe(10);
    expect(lifted[RECENCY_POOL]).toBe(12);
  });

  test("merges the notes as the scan ordered them when no two stand near in meaning, and brings in no note the scan did not find", () => {
    const scanned = [{ key: 5 }, { key: 6 }, { key: 7 }];
    expect(
      mergeNoteHits(
        scanned,
        (id) => 1000 - id,
        () => 0.1,
        10,
      ),
    ).toEqual([5, 6, 7]);
    expect(
      mergeNoteHits(
        scanned,
        (id) => (id === 99 ? 10_000 : 1000 - id),
        () => 0.1,
        10,
      ),
    ).toEqual([5, 6, 7]);
    expect(
      mergeNoteHits(
        scanned,
        () => 1,
        () => 0.1,
        2,
      ),
    ).toEqual([5, 6]);
  });

  test("puts the newer version of a note first, though the older held the first place", () => {
    const at = (id: number) => (id === 11 ? 5000 : 1000);
    expect(mergeNoteHits([{ key: 10 }, { key: 11 }], at, similar, 10)).toEqual([11, 10]);
    expect(mergeNoteHits([{ key: 10 }, { key: 1 }, { key: 2 }, { key: 11 }], at, similar, 10)).toEqual([11, 1, 2, 10]);
  });
});

/** A store of `size` unrelated rows where `held` of them carry `word`, so the word's rarity is known. */
function store(scan: Scan<number>, word: string, held: number, size = 200): void {
  for (let at = 0; at < size; at++) {
    scan.add(1000 + at, payload(20 + (at % 300), at < held ? `${word} number ${at} placeholder${at}` : `unrelated placeholder${at} chatter`));
  }
}

describe("a query of its own weight", () => {
  const hotel = (query: string, held = 3): number[] => {
    const scan = new Scan<number>(undefined, query);
    scan.add(1, payload(1, "booked a hotel in the old town for friday"));
    scan.add(2, payload(2, "the quarterly deck is due friday morning"));
    store(scan, "hotel", held - 1);
    return scan.rank(10).map((hit) => hit.key);
  };

  test("one word is enough when the row holds all the query's words", () => {
    expect(hotel("hotel")).toContain(1);
    expect(hotel("hotel")).not.toContain(2);
    expect(hotel("hotel")).toHaveLength(3);
  });

  test("a one-word query is the same in any case, and a name leading the query needs no capital after it", () => {
    for (const query of ["Hotel", "HOTEL", "hotel", "hotels", "Hotel?"]) {
      expect(hotel(query)).toContain(1);
    }
    const named = new Scan<number>(undefined, "Gerald");
    named.add(1, payload(1, "my sourdough starter is called Gerald"));
    store(named, "gerald", 0);
    expect(named.rank(6).map((hit) => hit.key)).toEqual([1]);
  });

  test("two words qualify when one row holds both, even when together they weigh less than the usual floor", () => {
    const scan = new Scan<number>(undefined, "hotel flight");
    scan.add(1, payload(1, "hotel and flight both booked"));
    for (let at = 0; at < 59; at++) {
      scan.add(10 + at, payload(20 + at, `hotel only message ${at}`));
      scan.add(100 + at, payload(120 + at, `flight only message ${at}`));
    }
    for (let at = 0; at < 80; at++) {
      scan.add(300 + at, payload(200 + (at % 150), `unrelated chatter ${at}`));
    }
    const ranked = scan.rank(5);
    expect(ranked[0]?.key).toBe(1);
    expect(ranked[0]?.words ?? 99).toBeLessThan(WORD_FLOOR);
    // The rows with only one of the two are not matches by words.
    expect(ranked).toHaveLength(1);
  });

  test("a word nearly every row holds finds nothing alone", () => {
    const scan = new Scan<number>(undefined, "message");
    store(scan, "message", 180);
    expect(WORD_MIN).toBeGreaterThan(0);
    expect(scan.rank(10)).toEqual([]);
  });

  test("a long query is not matched by one coincidental word, however many words the query brings", () => {
    const query = "which hotel did we pick for the offsite in Lisbon next spring and what did it cost";
    const scan = new Scan<number>(undefined, query);
    scan.add(1, payload(1, "the hotel parking is expensive"));
    scan.add(2, payload(2, "the spring cleaning is overdue"));
    store(scan, "hotel", 3);
    expect(scan.rank(10)).toEqual([]);
  });

  test("a long query that a row says in full still finds it", () => {
    const query = "where is the Memmo hotel";
    const scan = new Scan<number>(undefined, query);
    scan.add(1, payload(1, "the Memmo hotel is in Alfama"));
    store(scan, "hotel", 3);
    expect(scan.rank(10).map((hit) => hit.key)).toContain(1);
  });

  test("a row that has the very words asked for is not pushed out by rows that are only near in meaning", () => {
    const scan = new Scan<number>(quantize(along(0)), "fig");
    for (let at = 0; at < 8; at++) {
      scan.add(10 + at, payload(0, `something about chat line number ${at}`, 1 - at / 20));
    }
    scan.add(1, payload(150, "remind me to water the fig"));
    crowd(scan, 100);
    expect(scan.rank(6).map((hit) => hit.key)).toContain(1);
  });

  test("a row with only some of a long query's words holds the words list's place, after the nearest by meaning", () => {
    const query = "water the fig tree by the window before the frost";
    const scan = new Scan<number>(quantize(along(0)), query);
    for (let at = 0; at < 8; at++) {
      scan.add(10 + at, payload(0, `something about chat line number ${at}`, 1 - at / 20));
    }
    scan.add(1, payload(150, "remind me to water the fig tree"));
    crowd(scan, 100);
    const ranked = scan.rank(9);
    expect(ranked[0]?.key).not.toBe(1);
    expect(ranked[1]?.key).toBe(1);
  });

  test("the meaning list is untouched by the word rule: a near row is found and ranked as before", () => {
    const query = quantize(along(0));
    const scan = new Scan<number>(query, "hotel");
    scan.add(1, payload(0, "somewhere to sleep in the old town", 0.2));
    scan.add(2, payload(0, "booked a hotel in the old town", 0.2));
    store(scan, "hotel", 0);
    const ranked = scan.rank(5);
    expect(ranked.map((hit) => hit.key).sort()).toEqual([1, 2]);
    expect(ranked.find((hit) => hit.key === 1)?.byMeaning).toBe(true);
    expect(ranked.find((hit) => hit.key === 1)?.byWords).toBe(false);
  });
});

/**
 * `held` rows that carry `word`, said at times 1..held, among `filler` rows that do not. The rows are met in `order` (oldest first, newest first, or shuffled), so
 * what a scan returns must not depend on it. A row's key is its time.
 */
function crowded(scan: Scan<number>, word: string, held: number, order: "oldest first" | "newest first" | "shuffled", filler = 1000): void {
  const times = Array.from({ length: held }, (_, at) => at + 1);
  if (order === "newest first") {
    times.reverse();
  } else if (order === "shuffled") {
    times.sort((a, b) => ((a * 7919) % 211) - ((b * 7919) % 211));
  }
  for (const time of times) {
    scan.add(time, payload(20 + (time % 300), `${word} on day ${time} placeholder${time}`), time);
  }
  for (let at = 0; at < filler; at++) {
    scan.add(10_000 + at, payload(20 + (at % 300), `unrelated placeholder${at} chatter`), 10_000 + at);
  }
}

describe("rows the words rank alike", () => {
  const Orders = ["oldest first", "newest first", "shuffled"] as const;

  test("a word in hundreds of rows brings back the newest of them, whatever order the scan met them in", () => {
    for (const order of Orders) {
      const scan = new Scan<number>(quantize(along(0)), "gym");
      crowded(scan, "gym", 200, order);
      const ranked = scan.rank(36);
      expect(ranked).toHaveLength(36);
      expect(ranked.map((hit) => hit.key).slice(0, 3)).toEqual([200, 199, 198]);
      // Every row of the 60 that were kept is among the newest of the 200, not the first 60 met.
      expect(Math.min(...ranked.map((hit) => hit.key))).toBeGreaterThan(200 - 60);
    }
  });

  test("a word in hundreds of rows with no query vector at all is the same", () => {
    for (const order of Orders) {
      const scan = new Scan<number>(undefined, "gym");
      crowded(scan, "gym", 200, order);
      expect(scan.rank(36).map((hit) => hit.key)[0]).toBe(200);
      expect(scan.rank(36).map((hit) => hit.key)).toContain(190);
    }
  });

  test("a short query with one content word: its newest mention is found among hundreds", () => {
    for (const order of Orders) {
      const scan = new Scan<number>(quantize(along(0)), "birthday");
      crowded(scan, "birthday", 150, order);
      expect(scan.rank(36).map((hit) => hit.key)[0]).toBe(150);
    }
  });

  test("a question with no vector is searched by its words, one content word or not", () => {
    expect(termsOf("when is my birthday")).toEqual(termsOf("birthday"));
    for (const order of Orders) {
      const scan = new Scan<number>(undefined, "when is my birthday");
      crowded(scan, "birthday", 150, order);
      expect(scan.rank(36).map((hit) => hit.key)[0]).toBe(150);
    }
  });
});

/**
 * The shape that lost an answer: `query` leaves one content word, the answer never uses it and is the nearest row in meaning, and `others` rows that do use
 * the word are near too, among filler. The answer's place in `rank(6)`, 1-based; 0 when it is not among them.
 */
function answerPlace(query: string, others: number, withVector = true): number {
  const scan = new Scan<number>(withVector ? quantize(along(0)) : undefined, query);
  scan.add(1, payload(0, "I was born on March 3rd, 1990"), 1);
  for (let at = 0; at < others; at++) {
    scan.add(10 + at, payload(0, `my birthday party is on saturday number ${at}`, 0.3 + at / 50), 10 + at);
  }
  for (let at = 0; at < 400; at++) {
    scan.add(1000 + at, payload(30 + (at % 200), `unrelated placeholder${at} chatter`), 1000 + at);
  }
  return scan.rank(6).findIndex((hit) => hit.key === 1) + 1;
}

describe("a question that leaves one content word", () => {
  test("the rows holding the word do not outrank the answer that never uses it (when is my birthday)", () => {
    expect(termsOf("when is my birthday")).toEqual(termsOf("birthday"));
    for (const others of [0, 5, 8, 30]) {
      expect(answerPlace("when is my birthday", others)).toBe(1);
    }
  });

  test("the same holds at four words, and a car for a driver (what do I drive)", () => {
    expect(answerPlace("what is my birthday", 8)).toBe(1);
    expect(answerPlace("what do I drive", 8)).toBe(1);
  });

  test("however it is typed, the answer holds a place the rows holding the word cannot take (my birthday, when's my birthday)", () => {
    for (const query of ["birthday", "my birthday", "is my birthday", "when's my birthday", "when is my birthday"]) {
      expect(termsOf(query)).toEqual(termsOf("birthday"));
      for (const others of [8, 30, 60]) {
        const place = answerPlace(query, others);
        expect(place, `${query} among ${others}`).toBeGreaterThan(0);
        expect(place).toBeLessThanOrEqual(2);
      }
    }
  });

  test("a bare word still brings the rows that hold it into the first six, beside the nearest by meaning", () => {
    const scan = new Scan<number>(quantize(along(0)), "birthday");
    scan.add(1, payload(0, "I was born on March 3rd, 1990"), 1);
    for (let at = 0; at < 8; at++) {
      scan.add(10 + at, payload(30 + at, `my birthday party number ${at}`), 10 + at);
    }
    for (let at = 0; at < 8; at++) {
      scan.add(100 + at, payload(0, `near line ${at}`, 0.2 + at / 40), 100 + at);
    }
    const first = scan.rank(6);
    expect(first.filter((hit) => hit.byWords)).toHaveLength(3);
    expect(first.filter((hit) => !hit.byWords && hit.byMeaning)).toHaveLength(3);
  });

  test("with no vector made, the words are all there is", () => {
    expect(answerPlace("when is my birthday", 8, false)).toBe(0);
  });
});

describe("how many rows hold the words", () => {
  test("every row that holds all of the query's words, however many the list keeps", () => {
    const scan = new Scan<number>(quantize(along(0)), "gym");
    crowded(scan, "gym", 200, "shuffled");
    expect(scan.holdingAll()).toHaveLength(200);
    expect(scan.rank(36)).toHaveLength(36);
    const long = new Scan<number>(quantize(along(0)), "when did I go to the gym");
    crowded(long, "gym", 200, "oldest first");
    expect(long.holdingAll()).toHaveLength(200);
  });

  test("only the rows that hold all of the words, none for a query without words or a word nothing holds", () => {
    const scan = new Scan<number>(undefined, "gym class");
    scan.add(1, payload(1, "gym class on monday"));
    scan.add(2, payload(2, "gym on friday"));
    scan.add(3, payload(3, "class notes"));
    crowd(scan, 100);
    expect(scan.holdingAll()).toEqual([1]);
    expect(new Scan<number>(undefined, "of the").holdingAll()).toEqual([]);
    expect(new Scan<number>(undefined, "gym").holdingAll()).toEqual([]);
  });
});

describe("rows the words rank alike, ordered", () => {
  const Orders = ["oldest first", "newest first", "shuffled"] as const;

  test("of rows the words weigh alike, the nearer in meaning goes first and an older one that is nearer beats a newer one", () => {
    const scan = new Scan<number>(quantize(along(0)), "gym");
    // 0.2 is under the floor for meaning: only the tie-break sees it.
    scan.add(1, payload(0, "gym with sam", 0.2), 1);
    scan.add(2, payload(5, "gym on monday"), 2);
    scan.add(3, payload(6, "gym on friday"), 3);
    for (let at = 0; at < 300; at++) {
      scan.add(100 + at, payload(30 + (at % 200), `unrelated placeholder${at} chatter`), 100 + at);
    }
    expect(scan.rank(5).map((hit) => hit.key)).toEqual([1, 3, 2]);
  });

  test("rows of the same cosine are kept newest first, whatever order the scan met them in", () => {
    for (const order of Orders) {
      const scan = new Scan<number>(quantize(along(0)), "something unrelated");
      const times = Array.from({ length: 150 }, (_, at) => at + 1);
      if (order === "newest first") {
        times.reverse();
      } else if (order === "shuffled") {
        times.sort((x, y) => ((x * 7919) % 211) - ((y * 7919) % 211));
      }
      for (const time of times) {
        scan.add(time, payload(0, `line ${time} of chatter`), time);
      }
      const ranked = scan.rank(36);
      expect(ranked.map((hit) => hit.key).slice(0, 3)).toEqual([150, 149, 148]);
      expect(Math.min(...ranked.map((hit) => hit.key))).toBeGreaterThan(150 - 60);
    }
  });

  test("the two lists alternate, a row found by both once, and the score falls with the place", () => {
    const scan = new Scan<number>(quantize(along(0)), "gym");
    for (let time = 1; time <= 5; time++) {
      scan.add(time, payload(20 + time, `gym day ${time}`), time);
    }
    for (let at = 0; at < 5; at++) {
      scan.add(50 + at, payload(0, `near line ${at}`, 0.1 + at / 10), 50 + at);
    }
    scan.add(60, payload(0, "gym with sam", 0.05), 60);
    for (let at = 0; at < 300; at++) {
      scan.add(100 + at, payload(30 + (at % 200), `unrelated placeholder${at} chatter`), 100 + at);
    }
    const ranked = scan.rank(20);
    expect(new Set(ranked.map((hit) => hit.key)).size).toBe(ranked.length);
    // Row 60 leads both lists and is shown once, then the next by meaning, the next by words, and so on.
    expect(ranked.slice(0, 4).map((hit) => [hit.key, hit.byMeaning, hit.byWords])).toEqual([
      [60, true, true],
      [50, true, false],
      [5, false, true],
      [51, true, false],
    ]);
    for (const [at, hit] of ranked.entries()) {
      expect(hit.score).toBe(1 / (RRF_K + at + 1));
    }
  });
});

describe("the text a query is embedded as", () => {
  test("any query with a letter or a digit is embedded, however short", () => {
    expect(queryPartOf("hotel")).toBe("hotel");
    expect(queryPartOf("  Hotel ")).toBe("Hotel");
    expect(queryPartOf("a1")).toBe("a1");
    expect(queryPartOf("see https://example.com/x gym")).toBe("see gym");
  });

  test("a query of no letter or digit is not, and a stored text is still held to a minimum", () => {
    expect(queryPartOf("")).toBeUndefined();
    expect(queryPartOf("   ")).toBeUndefined();
    expect(queryPartOf("👍")).toBeUndefined();
    expect(partsOf("hotel")).toEqual([]);
  });

  test("a long query is cut as stored text is", () => {
    expect(Array.from(queryPartOf(Array.from({ length: 2000 }, (_, at) => `word${at}`).join(" ")) ?? "").length).toBeLessThanOrEqual(PART_POINTS);
  });
});
