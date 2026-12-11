import { fareLabel, stayLabel, uiPlainText } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";

import { choiceKey, readBlock, spends, type Tap, tapFor } from "./blocks";
import { airlineLetters, amountOf, fareRows, minutesOf, passedOpacity, photoSource, picksOf, readStayNote, rowAccess, splitPrice, stayRows } from "./picks";
import { SAMPLE_BLOCKS } from "./samples";
import { choiceState, tapOnce } from "./tap";
import type { Choice } from "./UiChoices";

function read(block: string) {
  const reading = readBlock(block, false);
  if (reading.kind !== "ui") throw new Error(`read as ${reading.kind}`);
  return reading.root.children;
}

function picks(name: keyof typeof SAMPLE_BLOCKS, index = 0) {
  const [node] = read(SAMPLE_BLOCKS[name]);
  if (node?.type !== "Fares" && node?.type !== "Stays") throw new Error("not picks");
  return picksOf(node, index);
}

const fareOf = (over: Partial<Parameters<typeof fareRows>[0][number]> = {}) => ({
  airline: "JetBlue",
  from: "SFO",
  to: "JFK",
  departs: "12:30pm",
  arrives: "9:06pm",
  duration: "5h 36m",
  stops: "Nonstop",
  price: "$313",
  action: { kind: "reply" as const, text: "x" },
  ...over,
});

describe("a fare as a row", () => {
  const [node] = read(SAMPLE_BLOCKS.fares);
  const fares = node?.type === "Fares" ? node.fares : [];

  it("keeps the airline, the airports, the times, the duration and the price", () => {
    const [row] = fareRows(fares, 0);
    expect(row).toMatchObject({
      key: "0:0",
      airline: "JetBlue",
      letters: "B6",
      from: "SFO",
      to: "JFK",
      departs: "12:30pm",
      arrives: "9:06pm",
      duration: "5h 36m",
      stops: "Nonstop",
      price: "$313",
    });
  });

  it("puts what the fare includes and where its price is from on one line, and invents nothing", () => {
    expect(fareRows(fares, 0)[0]?.line).toBe("Bag extra \u00b7 Kayak");
    expect(fareRows([fareOf()], 0)[0]?.line).toBe("");
  });

  it("keeps a stop as the words say it, with where", () => {
    expect(fareRows(fares, 0)[2]?.stops).toBe("1 stop \u00b7 DEN");
  });

  it("gives the airline's disc the code on its boarding pass, or two letters of its name", () => {
    expect(airlineLetters("JetBlue")).toBe("B6");
    expect(airlineLetters("American Airlines")).toBe("AA");
    expect(airlineLetters("Delta")).toBe("DL");
    expect(airlineLetters("Scandinavian Airlines")).toBe("SK");
    expect(airlineLetters("Norwegian")).toBe("NO");
    expect(airlineLetters("Air Zealand")).toBe("AZ");
    expect(airlineLetters("")).toBe("?");
  });

  it("says the whole row to a screen reader, with the airports and the call-outs", () => {
    const [cheap] = fareRows([fareOf({ note: "Bag extra", source: "Kayak" }), fareOf({ price: "$400", duration: "7h 0m" })], 0);
    expect(cheap?.spoken).toBe("JetBlue, 12:30pm SFO to 9:06pm JFK, 5h 36m, Nonstop, $313, Lowest fare, Fastest, Bag extra, from Kayak");
  });
});

describe("the call-outs on a list of fares", () => {
  const tagsOf = (fares: ReturnType<typeof fareOf>[]) => fareRows(fares, 0).map((r) => r.tags);

  it("calls the lowest fare and the fastest in words, each on its own row", () => {
    expect(
      tagsOf([fareOf({ price: "$352", duration: "5h 45m" }), fareOf({ price: "$313", duration: "5h 36m" }), fareOf({ price: "$264", duration: "8h 32m" })]),
    ).toEqual([[], ["Fastest"], ["Lowest fare"]]);
  });

  it("puts both on a row that is both, and a tie on every row that ties", () => {
    expect(tagsOf([fareOf({ price: "$300", duration: "5h 0m" }), fareOf({ price: "$400", duration: "6h 0m" })])).toEqual([["Lowest fare", "Fastest"], []]);
    expect(tagsOf([fareOf({ price: "$313" }), fareOf({ price: "$313", duration: "6h 0m" }), fareOf({ price: "$400", duration: "7h 0m" })])).toEqual([
      ["Lowest fare", "Fastest"],
      ["Lowest fare"],
      [],
    ]);
  });

  it("calls nothing on a lone result or on a list of equals", () => {
    expect(tagsOf([fareOf()])).toEqual([[]]);
    expect(tagsOf([fareOf(), fareOf()])).toEqual([[], []]);
  });

  it("never sets a total against a plain price, or one currency against another, or a duration it cannot read", () => {
    expect(tagsOf([fareOf({ price: "$1,313.99 total with taxes" }), fareOf({ price: "$313" })]).map((t) => t.includes("Lowest fare"))).toEqual([false, false]);
    expect(tagsOf([fareOf({ price: "\u20ac200" }), fareOf({ price: "$313" })]).map((t) => t.includes("Lowest fare"))).toEqual([false, false]);
    expect(tagsOf([fareOf({ price: "Was $400, now $289" }), fareOf({ price: "$313" })]).map((t) => t.includes("Lowest fare"))).toEqual([false, false]);
    expect(tagsOf([fareOf({ duration: "overnight" }), fareOf({ duration: "5h 0m" })]).map((t) => t.includes("Fastest"))).toEqual([false, false]);
  });

  it("reads a price and a duration only when they are exactly that", () => {
    expect(amountOf("$1,313.99")).toEqual({ value: 1313.99, unit: "$" });
    expect(amountOf("180 EUR")).toEqual({ value: 180, unit: "EUR" });
    expect(amountOf("$578 total")).toBeUndefined();
    expect(amountOf("From $289")).toBeUndefined();
    expect(minutesOf("5h 36m")).toBe(336);
    expect(minutesOf("2h")).toBe(120);
    expect(minutesOf("45m")).toBe(45);
    expect(minutesOf("a long day")).toBeUndefined();
  });

  it("heads the list with its route and count, and the lowest price only where it is proved", () => {
    const p = picks("fares");
    expect(p).toMatchObject({ kind: "fares", head: "SFO to JFK, Friday Nov 6", sub: "4 flights \u00b7 from $264" });
    const long = picks("faresLong");
    expect(long.sub).toBe("3 flights");
    const [node] = read(SAMPLE_BLOCKS.fares);
    if (node?.type !== "Fares") throw new Error("not fares");
    const untitled = { type: "Fares" as const, fares: [fareOf(), fareOf({ price: "$400" })] };
    expect(picksOf(untitled, 0)).toMatchObject({ head: "SFO to JFK", sub: "2 flights \u00b7 from $313" });
  });
});

describe("a stay as a row", () => {
  const [node] = read(SAMPLE_BLOCKS.stays);
  const stays = node?.type === "Stays" ? node.stays : [];

  it("keeps the name, the area and the price, and leaves out the room it was not told", () => {
    const [row] = stayRows(stays, 0);
    expect(row).toMatchObject({ key: "0:0", name: "Wythe Hotel", area: "Williamsburg, Brooklyn", price: "$289", priceNote: "a night" });
    expect(row).not.toHaveProperty("room");
    expect(row).not.toHaveProperty("bed");
  });

  it("keeps the cancellation terms in the note's words, as a part of the line under, and reads no word of them as a fact", () => {
    const rows = stayRows(stays, 0);
    expect(rows[0]).not.toHaveProperty("cancel");
    expect(rows[0]?.line).toBe("Free cancellation until Nov 4 \u00b7 Booking.com");
    expect(rows[1]?.line).toBe("Breakfast included \u00b7 Hotels.com");
    for (const row of rows) expect(row).not.toHaveProperty("cancel");
  });

  it("takes the dates, by their shape, from a note written the way a model writes it, and leaves every other word as written", () => {
    const stay = {
      name: "The Williamsburg Hotel",
      area: "Williamsburg",
      price: "$578 total for 2 nights ($289 a night)",
      note: "Nov 6 to 8 \u00b7 Free cancellation until Nov 4 \u00b7 Rooftop pool, a short walk to the L",
      source: "Booking.com",
      action: { kind: "reply" as const, text: "x" },
    };
    const [row] = stayRows([stay], 0);
    expect(row).toMatchObject({
      price: "$578",
      priceNote: "total for 2 nights ($289 a night)",
      dates: "Nov 6 to 8",
      line: "Free cancellation until Nov 4 \u00b7 Rooftop pool, a short walk to the L \u00b7 Booking.com",
    });
    expect(row).not.toHaveProperty("perNight");
  });

  it("draws no rating: a row shows one only where its site verifies its reviewers, which a block cannot say", () => {
    for (const row of stayRows(stays, 0)) expect(row).not.toHaveProperty("rating");
  });

  it("has no picture of its own: the block carries none", () => {
    for (const row of stayRows(stays, 0)) expect(row.photo).toBeUndefined();
  });

  it("never calls a stay the lowest price: what a price is for is in words, and no word is read", () => {
    const night = (price: string) => ({ name: "Inn", area: "Area", price, action: { kind: "reply" as const, text: "x" } });
    expect(stayRows(stays, 0).map((r) => r.tags)).toEqual([[], [], [], []]);
    expect(stayRows([night("$214/night"), night("$289 a night")], 0).map((r) => r.tags)).toEqual([[], []]);
    expect(stayRows([night("$100"), night("$289")], 0).map((r) => r.tags)).toEqual([[], []]);
    expect(stayRows([night("214 por noche"), night("289 por noche")], 0).map((r) => r.tags)).toEqual([[], []]);
  });

  it("heads the list with its title and count, and says no night's price it did not read", () => {
    expect(picks("stays")).toMatchObject({ kind: "stays", head: "Brooklyn, Nov 6 to 8", sub: "4 stays" });
    expect(picks("stayOne").sub).toBe("1 stay");
    expect(picks("staysLong").sub).toBe("3 stays");
  });

  it("reads the note's dates by their shape and leaves every other part, cancellation terms included, in the words it came in", () => {
    expect(readStayNote(undefined)).toEqual({ rest: "" });
    expect(readStayNote("Free cancellation")).toEqual({ rest: "Free cancellation" });
    expect(readStayNote("Non-refundable · Rooftop bar")).toEqual({ rest: "Non-refundable · Rooftop bar" });
    expect(readStayNote("Dec 24 to 26")).toEqual({ dates: "Dec 24 to 26", rest: "" });
    expect(readStayNote("Nov 6-8 · Breakfast included")).toEqual({ dates: "Nov 6-8", rest: "Breakfast included" });
    expect(readStayNote("Cancelación gratuita · 6 al 8 nov")).toEqual({ rest: "Cancelación gratuita · 6 al 8 nov" });
  });

  describe("keeps every word of a price as written", () => {
    const stay = (price: string) => ({ name: "Inn", area: "Area", price, action: { kind: "reply" as const, text: "x" } });

    it.each([
      ["$289 + $35/night resort fee", "$289", "+ $35/night resort fee"],
      ["$1,200 total, was $150 per night", "$1,200", "total, was $150 per night"],
      ["$578 total for 2 nights ($289 a night)", "$578", "total for 2 nights ($289 a night)"],
      ["$289 a night, then $35 a night resort fee", "$289", "a night, then $35 a night resort fee"],
    ])("makes no per-night price of %j: the amount, and the rest in its words", (price, display, note) => {
      const row = stayRows([stay(price)], 0)[0]!;
      expect(row).not.toHaveProperty("perNight");
      expect(row).toMatchObject({ price: display, priceNote: note });
    });

    it("keeps a price that is not led by the amount whole, a lead-in word included", () => {
      expect(splitPrice("Was $400, now $289")).toEqual({ display: "Was $400, now $289" });
      expect(splitPrice("Total $578")).toEqual({ display: "Total $578" });
      expect(splitPrice("Approx. $289 a night")).toEqual({ display: "Approx. $289 a night" });
      expect(splitPrice("From $289")).toEqual({ display: "From $289" });
      expect(splitPrice("about $289 a night")).toEqual({ display: "about $289 a night" });
      expect(splitPrice("~$289")).toEqual({ display: "~$289" });
      const row = stayRows([stay("Was $400, now $289")], 0)[0]!;
      expect(row.price).toBe("Was $400, now $289");
      expect(row.priceNote).toBeUndefined();
    });
  });
});

describe("a picture of a stay", () => {
  it("is drawn only from an https address, or this machine's own server while developing", () => {
    expect(photoSource("https://images.example.com/wythe.jpg")).toBe("https://images.example.com/wythe.jpg");
    expect(photoSource("http://images.example.com/wythe.jpg")).toBeUndefined();
    expect(photoSource("data:image/png;base64,AAAA")).toBeUndefined();
    expect(photoSource("file:///etc/passwd")).toBeUndefined();
    expect(photoSource("")).toBeUndefined();
    expect(photoSource(undefined)).toBeUndefined();
    expect(photoSource("http://127.0.0.1:4000/a.jpg")).toBeUndefined();
    (globalThis as { __DEV__?: boolean }).__DEV__ = true;
    try {
      expect(photoSource("http://127.0.0.1:4000/a.jpg")).toBe("http://127.0.0.1:4000/a.jpg");
      expect(photoSource("http://evil.example.com/a.jpg")).toBeUndefined();
    } finally {
      (globalThis as { __DEV__?: boolean }).__DEV__ = undefined;
    }
  });
});

describe("the tap on a pick", () => {
  it("sends the pick's words as the person's message, and spends the block", () => {
    const [fares, stays] = [read(SAMPLE_BLOCKS.fares)[0], read(SAMPLE_BLOCKS.stays)[0]];
    if (fares?.type !== "Fares" || stays?.type !== "Stays") throw new Error("not picks");
    const fare = fares.fares[1]!;
    const tap = tapFor(fare.action);
    expect(tap).toEqual({ kind: "send", text: fareLabel(fare) });
    expect(tap).toEqual({ kind: "send", text: "The Delta flight at 7:15am, SFO to JFK, $338" });
    expect(spends(tap)).toBe(true);
    expect(tapFor(stays.stays[0]!.action)).toEqual({ kind: "send", text: stayLabel(stays.stays[0]!) });
  });

  it("is a message and nothing else: no booking, no payment, no page", () => {
    for (const name of ["fares", "stays", "faresLong", "staysLong"] as const) {
      const [node] = read(SAMPLE_BLOCKS[name]);
      const actions = node?.type === "Fares" ? node.fares.map((f) => f.action) : node?.type === "Stays" ? node.stays.map((s) => s.action) : [];
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) expect(tapFor(action).kind).toBe("send");
    }
  });

  it("sends each pick's own words, from the row it is drawn on", () => {
    const p = picks("fares");
    expect(p.items.map((i) => i.title)).toEqual([
      "The JetBlue flight at 12:30pm, SFO to JFK, $313",
      "The Delta flight at 7:15am, SFO to JFK, $338",
      "The United flight at 9:40am, SFO to EWR, $264",
      "The American Airlines flight at 6:00am, SFO to JFK, $352",
    ]);
    expect(p.rows.map((r) => r.key)).toEqual(p.items.map((_, i) => choiceKey(0, i)));
  });
});

describe("the rows after a pick", () => {
  const choices = (name: keyof typeof SAMPLE_BLOCKS, index = 0): Choice[] =>
    picks(name, index).items.map((item, i) => ({ key: choiceKey(index, i), title: item.title, tap: tapFor(item.action) }));

  it("are all open before a pick", () => {
    expect(choices("fares").map((c) => choiceState(undefined, c))).toEqual(["open", "open", "open", "open"]);
  });

  it("keep the row picked as chosen and step every other back, for flights and for stays", () => {
    for (const name of ["fares", "stays"] as const) {
      const all = choices(name, 2);
      expect(all.map((c) => choiceState("2:1", c))).toEqual(all.map((_, i) => (i === 1 ? "chosen" : "passed")));
    }
  });

  it("step every other row back whichever row was picked, so one block can't send twice", () => {
    const all = choices("fares");
    for (const picked of all) {
      const states = all.map((c) => choiceState(picked.key, c));
      expect(states.filter((s) => s === "chosen")).toHaveLength(1);
      expect(states.filter((s) => s === "passed")).toHaveLength(all.length - 1);
    }
  });

  it("leaves a row that sends nothing as it was, and one that isn't on this device unavailable", () => {
    const link: Choice = { key: "0:9", title: "x", tap: { kind: "navigate", href: "/things/t1" } };
    const gone: Choice = { key: "0:8", title: "x", tap: { kind: "unavailable" } };
    expect(choiceState("0:1", link)).toBe("open");
    expect(choiceState("0:1", gone)).toBe("unavailable");
    expect(choiceState(undefined, gone)).toBe("unavailable");
  });

  it("are faded, and less far in the dark where faded words are harder to read", () => {
    expect(passedOpacity("open", false)).toBe(1);
    expect(passedOpacity("chosen", true)).toBe(1);
    expect(passedOpacity("passed", false)).toBe(0.5);
    expect(passedOpacity("unavailable", false)).toBe(0.5);
    expect(passedOpacity("passed", true)).toBe(0.7);
    expect(passedOpacity("passed", true)).toBeGreaterThan(passedOpacity("passed", false));
  });
});

describe("an older app", () => {
  it("gets one line a fare and one a stay as plain text", () => {
    const fares = uiPlainText(SAMPLE_BLOCKS.fares).split("\n");
    expect(fares[0]).toBe("SFO to JFK, Friday Nov 6");
    expect(fares[1]).toBe("\u2022 JetBlue: SFO 12:30pm \u2192 JFK 9:06pm, 5h 36m, Nonstop, $313 (Bag extra, Kayak)");
    expect(fares).toHaveLength(5);
    const stays = uiPlainText(SAMPLE_BLOCKS.stays).split("\n");
    expect(stays[1]).toBe("\u2022 Wythe Hotel, Williamsburg, Brooklyn: $289 a night (9.1, Free cancellation until Nov 4, Booking.com)");
    expect(stays).toHaveLength(5);
  });
});

describe("a price as a model writes it", () => {
  it("keeps the amount big and puts what it is for under it, so a long price never takes the name's room", () => {
    expect(splitPrice("$313")).toEqual({ display: "$313" });
    expect(splitPrice("$578 total for 2 nights")).toEqual({ display: "$578", note: "total for 2 nights" });
    expect(splitPrice("$1,313.99 total with taxes")).toEqual({ display: "$1,313.99", note: "total with taxes" });
    expect(splitPrice("$289 a night, taxes extra")).toEqual({ display: "$289", note: "a night, taxes extra" });
    expect(splitPrice("From $289 a night")).toEqual({ display: "From $289 a night" });
    expect(splitPrice("\u20ac180 a night")).toEqual({ display: "\u20ac180", note: "a night" });
    expect(splitPrice("180 EUR total")).toEqual({ display: "180 EUR", note: "total" });
  });

  it("keeps the first word big when there is no amount in it", () => {
    expect(splitPrice("Free")).toEqual({ display: "Free" });
    expect(splitPrice("Price on request, from the hotel")).toEqual({ display: "Price", note: "on request, from the hotel" });
  });

  it("never holds more than the amount on the price's line, at the longest price the protocol allows", () => {
    const longest = `$99 ${"total with taxes and fees ".repeat(3)}`.trim().slice(0, 48);
    const { display, note } = splitPrice(longest);
    expect(display).toBe("$99");
    expect(note?.length).toBeGreaterThan(30);
  });

  it("is on the fare's row as the amount and a note", () => {
    const [node] = read(SAMPLE_BLOCKS.faresLong);
    if (node?.type !== "Fares") throw new Error("not fares");
    expect(fareRows(node.fares, 0)[0]).toMatchObject({ price: "$1,313.99", priceNote: "total with taxes" });
  });
});

describe("a block's picks as rows and choices", () => {
  it("gives each row its choice's key, so a tap on a row finds its choice", () => {
    for (const name of ["fares", "stays", "faresLong", "staysLong"] as const) {
      const p = picks(name, 3);
      expect(p.rows.map((r) => r.key)).toEqual(p.rows.map((_, i) => choiceKey(3, i)));
      expect(p.items).toHaveLength(p.rows.length);
    }
  });

  it("marks no row as Sylo's pick: the model's words cannot make a row the best, only the numbers can", () => {
    const [node] = read(SAMPLE_BLOCKS.fares);
    if (node?.type !== "Fares") throw new Error("not fares");
    const named = { ...node, fares: node.fares.map((f, i) => (i === 3 ? { ...f, airline: "Lowest fare", note: "Fastest" } : f)) };
    const rows = picksOf(named, 0).rows as ReturnType<typeof fareRows>;
    expect(rows[3]?.tags).toEqual([]);
    expect(rows[2]?.tags).toEqual(["Lowest fare"]);
  });

  it("draws the first six and counts the rest, never dropping a row", () => {
    const many = picks("faresMany");
    expect(many.rows).toHaveLength(6);
    expect(many.items).toHaveLength(6);
    expect(many.more).toBe(2);
    expect(picks("fares").more).toBe(0);
    expect(picks("faresLong").more).toBe(0);
  });
});

describe("a second tap on a pick", () => {
  const choice = (key: string): Choice => ({ key, title: "x", tap: { kind: "send", text: "The JetBlue flight" } });

  it("sends nothing: the first send spends the block", () => {
    const sent: Tap[] = [];
    const run = (tap: Tap) => void sent.push(tap);
    const block = `test-block:${crypto.randomUUID()}`;
    expect(tapOnce(block, choice("0:0"), "open", run)).toBe(true);
    // the same row again before it has drawn its chosen state, and another row
    expect(tapOnce(block, choice("0:0"), "open", run)).toBe(false);
    expect(tapOnce(block, choice("0:1"), "open", run)).toBe(false);
    expect(sent).toEqual([{ kind: "send", text: "The JetBlue flight" }]);
  });

  it("sends nothing from a row that is chosen, passed over or unavailable", () => {
    const sent: Tap[] = [];
    for (const state of ["chosen", "passed", "unavailable"] as const) {
      expect(tapOnce(`test-block:${state}`, choice("0:0"), state, (tap) => void sent.push(tap))).toBe(false);
    }
    expect(sent).toEqual([]);
  });
});

describe("call-outs over the whole block, not just the rows shown", () => {
  const prices = [400, 380, 360, 340, 320, 300, 280, 260];
  const eight = (over: (i: number) => Partial<ReturnType<typeof fareOf>> = () => ({})) => ({
    type: "Fares" as const,
    fares: prices.map((p, i) => fareOf({ price: `$${p}`, duration: `${9 - i}h 0m`, ...over(i) })),
  });
  const night = (price: string) => ({ name: "Inn", area: "Area", price, action: { kind: "reply" as const, text: "x" } });
  const inns = (nightly: number[]) => ({ type: "Stays" as const, stays: nightly.map((p) => night(`$${p} a night`)) });

  it("calls no lowest fare, no fastest and no 'from' when a cheaper, faster fare is behind 'and N more'", () => {
    const p = picksOf(eight(), 0);
    expect(p.rows).toHaveLength(6);
    expect(p.more).toBe(2);
    expect(p.rows.map((r) => r.tags)).toEqual([[], [], [], [], [], []]);
    expect(p.sub).toBe("6 flights");
  });

  it("still calls the lowest, the fastest and 'from' when the best row is one of those shown", () => {
    const rising = { type: "Fares" as const, fares: prices.map((p, i) => fareOf({ price: `$${660 - p}`, duration: `${3 + i}h 0m` })) };
    const p = picksOf(rising, 0);
    expect(p.more).toBe(2);
    expect(p.rows[0]?.tags).toEqual(["Lowest fare", "Fastest"]);
    expect(p.rows.slice(1).every((r) => r.tags.length === 0)).toBe(true);
    expect(p.sub).toBe("6 flights · from $260");
  });

  it("ranks fares past the shown ones when asked for fewer rows", () => {
    const rows = fareRows(eight().fares, 0, 6);
    expect(rows).toHaveLength(6);
    expect(rows.flatMap((r) => r.tags)).toEqual([]);
  });

  it("calls no stay the lowest price, shown or hidden, and says no 'from'", () => {
    const p = picksOf(inns([400, 380, 360, 340, 320, 300, 280, 260]), 0);
    expect(p.rows).toHaveLength(6);
    expect(p.more).toBe(2);
    expect(p.rows.flatMap((r) => r.tags)).toEqual([]);
    expect(p.sub).toBe("6 stays");
    const shown = picksOf(inns([260, 380, 360, 340, 320, 300, 280, 400]), 0);
    expect(shown.rows.flatMap((r) => r.tags)).toEqual([]);
    expect(shown.sub).toBe("6 stays");
  });

  it("calls nothing when a hidden fare's price cannot be read", () => {
    const p = picksOf(
      eight((i) => (i === 7 ? { price: "$260 total" } : {})),
      0,
    );
    expect(p.rows.flatMap((r) => r.tags.filter((t) => t === "Lowest fare"))).toEqual([]);
    expect(p.sub).toBe("6 flights");
  });
});

describe("a price with European digit grouping", () => {
  it("is no amount: '€1.299' is not 1.299", () => {
    expect(amountOf("€1.299")).toBeUndefined();
    expect(amountOf("1.299 EUR")).toBeUndefined();
    expect(amountOf("€1.299.000")).toBeUndefined();
    expect(amountOf("€1,299")).toEqual({ value: 1299, unit: "€" });
    expect(amountOf("€1,299.50")).toEqual({ value: 1299.5, unit: "€" });
    expect(amountOf("€12.50")).toEqual({ value: 12.5, unit: "€" });
    expect(amountOf("$1313.99")).toEqual({ value: 1313.99, unit: "$" });
  });

  it("never calls a fare or a stay lowest on it", () => {
    const tags = (a: string, b: string) => fareRows([fareOf({ price: a }), fareOf({ price: b })], 0).map((r) => r.tags.filter((t) => t === "Lowest fare"));
    expect(tags("€1.299", "€950")).toEqual([[], []]);
    expect(tags("1.299 EUR", "950 EUR")).toEqual([[], []]);
    expect(tags("€850", "€950")).toEqual([["Lowest fare"], []]);
    const night = (price: string) => ({ name: "Inn", area: "Area", price, action: { kind: "reply" as const, text: "x" } });
    expect(stayRows([night("€1.299 a night"), night("€950 a night")], 0).map((r) => r.tags)).toEqual([[], []]);
    const sub = picksOf({ type: "Fares", fares: [fareOf({ price: "€1.299" }), fareOf({ price: "€950" })] }, 0).sub;
    expect(sub).toBe("2 flights");
  });
});

describe("one duration that cannot be read", () => {
  it("leaves 'Fastest' off every row, even when the readable ones differ", () => {
    const rows = fareRows([fareOf({ duration: "5h" }), fareOf({ duration: "6h" }), fareOf({ duration: "overnight" })], 0);
    expect(rows.map((r) => r.tags.includes("Fastest"))).toEqual([false, false, false]);
  });
});

describe("how a row is announced", () => {
  it("calls the chosen row selected and not disabled", () => {
    expect(rowAccess("chosen")).toEqual({ disabled: false, selected: true });
  });

  it("calls an open row pickable with its hint, and a passed or unavailable row disabled", () => {
    expect(rowAccess("open")).toEqual({ disabled: false, selected: false, hint: "Picks this one" });
    expect(rowAccess("passed")).toEqual({ disabled: true, selected: false });
    expect(rowAccess("unavailable")).toEqual({ disabled: true, selected: false });
  });
});
