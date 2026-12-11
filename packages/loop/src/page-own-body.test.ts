// biome-ignore-all lint/style/useNamingConvention: section titles and refs are the page's own words
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: scripted models and a seeded property read as one list of cases
// biome-ignore-all lint/security/noSecrets: a sentence of the page
// biome-ignore-all lint/style/noNestedTernary: scripted answers by request
import { describe, expect, it } from "vitest";
import { SUPPORT_INSTRUCTION } from "./article-grounding.ts";
import type { ArticleInput } from "./page-articles.ts";
import { CONSISTENCY_INSTRUCTION } from "./page-consistency.ts";
import { DESCRIBE_INSTRUCTION } from "./page-lead.ts";
import { articleSentences, isErrand, ownComplete, ownFacts, ownPlan, toldRows, untold } from "./page-own-body.ts";
import {
  BOX_INSTRUCTION,
  DRAFT_INSTRUCTION,
  EDITOR_INSTRUCTION,
  LEAD_INSTRUCTION,
  type Outline,
  OWN_LEAD_INSTRUCTION,
  REVISE_INSTRUCTION,
  SECTION_INSTRUCTION,
  type WriterCall,
  writePage,
} from "./page-writer.ts";

const NOW = Date.parse("2026-11-28T12:00:00Z");
const note = (id: number, text: string): ArticleInput["notes"][number] => ({ id, version: 1, text, importance: 0.9 });
const outlineOf = (sections: Record<string, number[]>, omit: number[] = []): Outline => ({
  pronouns: {},
  definition: "",
  lead_points: [],
  sections: Object.entries(sections).map(([title, refs]) => ({ title, story: "", refs: refs.map((id) => `n${id}`) })),
  omit: omit.map((id) => `n${id}`),
});
const inputOf = (person: string, notes: ArticleInput["notes"]): ArticleInput => ({
  subject: "you",
  title: person,
  notes,
  related: [{ address: "concept/your-sylo", name: "Maxi" }],
  names: { person, sylo: "Maxi" },
  roleNote: notes[0]?.id ?? 0,
});

/** The op-lead-1128 page: n16 starter, n21 libraries and sailing, n22 Jonas, n23 dinner, n25 where they are from. */
const okafor = inputOf("Sam Okafor", [
  note(16, "Sam Okafor is the main user of Maxi."),
  note(21, "Sam Okafor designs public libraries and is learning to sail."),
  note(22, "Sam Okafor's partner is Jonas."),
  note(23, "Sam Okafor needs to be in New York for dinner on Friday."),
  note(25, "Sam Okafor is a Nigerian-born architect in Berlin."),
]);
const okaforOutline = outlineOf({ Career: [21], "Personal life": [22] }, [23]);

/** dev-bench: n20 starter, n22 Canadian, n24 Portuguese, n26 sailing club, n28 sourdough, n30 shelter, n32 chess, n33 partner. */
const rivera = inputOf("Alex Rivera", [
  note(20, "Alex Rivera is the main user of Maxi."),
  note(22, "Alex Rivera is a Canadian-born charge nurse."),
  note(23, "Alex Rivera is Canadian."),
  note(24, "Alex Rivera is learning Portuguese."),
  note(26, "Alex Rivera runs a weekly sailing club."),
  note(28, "Alex Rivera bakes sourdough."),
  note(30, "Alex Rivera volunteers at an animal shelter."),
  note(32, "Alex Rivera plays chess on Sundays."),
  note(33, "Alex Rivera has a partner, Jordan."),
]);
const riveraOutline = outlineOf({ Career: [22, 23], "Early life and education": [24], "Personal life": [26, 28, 30, 32, 33] });
const riveraAllPersonal = outlineOf({ "Personal life": [24, 26, 28, 30, 32, 33] });

interface Seen {
  readonly system: string;
  readonly user: string;
}

/** A scripted model: answers by request kind, records every request, and answers a unit by the title in its <section> and the nth time it was asked. */
function scripted(options: {
  readonly outline: Outline;
  readonly description: { description: string; refs: string[] };
  readonly units: Record<string, readonly string[]>;
  readonly summary: string;
  readonly support?: (user: string) => string;
  /** The answer to the call that writes the rest of the own lead; none when unset. */
  readonly ownLead?: string;
}): { readonly call: WriterCall; readonly seen: Seen[] } {
  const seen: Seen[] = [];
  const asked = new Map<string, number>();
  const call: WriterCall = async (ask) => {
    seen.push({ system: ask.system, user: ask.user });
    const answer = (text: string) => ({ text, costUsd: 0.01, answered: true });
    if (ask.system.startsWith(EDITOR_INSTRUCTION)) {
      return answer(JSON.stringify(options.outline));
    }
    if (ask.system.startsWith(BOX_INSTRUCTION)) {
      return answer("");
    }
    if (ask.system.startsWith(DESCRIBE_INSTRUCTION)) {
      return answer(JSON.stringify(options.description));
    }
    if (ask.system.startsWith(SECTION_INSTRUCTION)) {
      const title = ask.user.match(/<section>\n.*?"title":"([^"]+)"/u)?.[1] ?? "";
      const at = asked.get(title) ?? 0;
      asked.set(title, at + 1);
      const list = options.units[title] ?? [""];
      return answer(list[Math.min(at, list.length - 1)] ?? "");
    }
    if (ask.system.startsWith(SUPPORT_INSTRUCTION)) {
      return answer(options.support?.(ask.user) ?? '{"verdicts":[]}');
    }
    if (ask.system.startsWith(OWN_LEAD_INSTRUCTION)) {
      return answer(options.ownLead ?? '{"sentences":[]}');
    }
    if (ask.system.startsWith(CONSISTENCY_INSTRUCTION)) {
      return answer('{"clashes":[]}');
    }
    // a draft, a rewrite or a lead call: the old path, which answers with the summary
    return answer(ask.system.startsWith(REVISE_INSTRUCTION) ? `FAULTS\n- none\nARTICLE\n${options.summary}` : options.summary);
  };
  return { call, seen };
}

const unitRefs = (seen: readonly Seen[]): number[][] =>
  seen
    .filter((each) => each.system.startsWith(SECTION_INSTRUCTION))
    .map((each) => [...(each.user.match(/<notes>\n(.*?)\n<\/notes>/su)?.[1] ?? "").matchAll(/"ref":"n(\d+)"/gu)].map((match) => Number(match[1])));
const count = (text: string, word: RegExp): number => text.match(word)?.length ?? 0;

const okaforModel = (
  units: Record<string, readonly string[]> = {
    Career: ["Okafor designs public libraries and is learning to sail.[^n21]"],
    "Personal life": ["The partner is Jonas.[^n22]"],
  },
) =>
  scripted({
    outline: okaforOutline,
    description: { description: "a Nigerian-born architect in Berlin", refs: ["n25"] },
    units,
    summary: "Jonas is Sam Okafor's partner, and sailing is being learned.[^n22][^n21]",
  });
const riveraModel = (units: Record<string, readonly string[]>, support?: (user: string) => string, outline: Outline = riveraOutline) =>
  scripted({
    outline,
    description: { description: "a Canadian-born charge nurse", refs: ["n22", "n23"] },
    units,
    summary: "Alex Rivera bakes sourdough and runs a sailing club.[^n28][^n26]",
    ...(support === undefined ? {} : { support }),
  });
const PORTUGUESE = "They are learning Portuguese.[^n24]";
const REST_RIVERA =
  "They bake sourdough.[^n28] They run a weekly sailing club.[^n26] They volunteer at an animal shelter.[^n30] They play chess on Sundays.[^n32] Their partner is Jordan.[^n33]";
const ALL_RIVERA = `${REST_RIVERA} ${PORTUGUESE}`;

describe("the own page tells each note once, by construction", () => {
  it("B1: no draft, rewrite or lead call; the units' notes are disjoint, together the placed set, and hold no lead note", async () => {
    const { call, seen } = riveraModel({ "Early life and education": [PORTUGUESE], "Personal life": [REST_RIVERA] });
    await writePage(rivera, call, NOW);
    for (const prefix of [DRAFT_INSTRUCTION, REVISE_INSTRUCTION, LEAD_INSTRUCTION]) {
      expect(seen.filter((each) => each.system.startsWith(prefix))).toHaveLength(0);
    }
    const units = unitRefs(seen);
    const flat = units.flat();
    expect(new Set(flat).size).toBe(flat.length);
    expect(units).toHaveLength(2);
    expect([...flat].sort((one, other) => one - other)).toEqual([24, 26, 28, 30, 32, 33]);
  });

  it("B2: Jonas and sailing are each said once, and both are there", async () => {
    const { call } = okaforModel();
    const written = await writePage(okafor, call, NOW);
    const article = written.article ?? "";
    expect(article).not.toBe("");
    expect(count(article, /Jonas/gu)).toBe(1);
    expect(count(article, /sail/gu)).toBe(1);
  });

  it("B3: a piled answer is re-asked for the notes it did not tell, and the page holds each fact once", async () => {
    const piled = "They bake sourdough and are learning Portuguese, and their favourite colour is green.[^n26][^n28][^n30][^n24]";
    const { call, seen } = riveraModel({ "Personal life": [piled, ALL_RIVERA] }, undefined, riveraAllPersonal);
    const written = await writePage(rivera, call, NOW);
    const asked = seen.filter((each) => each.system.startsWith(SECTION_INSTRUCTION) && each.user.includes("<left_out>"));
    expect(asked).toHaveLength(1);
    for (const id of [26, 30, 32, 33]) {
      expect(asked[0]?.user).toContain(`n${id}`);
    }
    const article = written.article ?? "";
    for (const fact of [/sailing club/gu, /shelter/gu, /chess/gu, /sourdough/gu, /Portuguese/gu, /Jordan/gu]) {
      expect(count(article, fact), String(fact)).toBe(1);
    }
    const same = await writePage(rivera, riveraModel({ "Personal life": [piled, piled] }, undefined, riveraAllPersonal).call, NOW);
    expect(same.article).toBeUndefined();
    expect(same.why).toBe("own_untold");
  });

  it("B4: whenever a page is written every placed note is told on it (200 seeded cases)", async () => {
    let seed = 20261128;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
    let written = 0;
    for (let round = 0; round < 200; round += 1) {
      const size = 4 + Math.floor(next() * 6);
      const word = (id: number): string => `zon${String.fromCharCode(97 + (id % 26))}${String.fromCharCode(97 + ((id * 7) % 26))}ix`;
      const notes = Array.from({ length: size }, (_, at) => note(40 + at, `Alex Rivera keeps a ${word(40 + at)} collection.`));
      const input = inputOf("Alex Rivera", [note(39, "Alex Rivera is the main user of Maxi."), ...notes]);
      const titles = ["Career", "Personal life", "Views"];
      const sections: Record<string, number[]> = {};
      const omit: number[] = [];
      for (const each of notes) {
        const roll = next();
        if (roll < 0.1) {
          omit.push(each.id);
        } else if (roll < 0.2) {
          // missing from the outline: placed by code
        } else {
          const title = pick(titles);
          sections[title] = [...(sections[title] ?? []), each.id];
          if (roll > 0.9) {
            const other = pick(titles);
            sections[other] = [...(sections[other] ?? []), each.id];
          }
        }
      }
      const outline = outlineOf(sections, omit);
      const sentence = (id: number): string => `Alex Rivera keeps a ${word(id)} collection.`;
      const answers = (title: string): string[] => {
        const make = (): string => {
          const mine = unitRefs([{ system: SECTION_INSTRUCTION, user: `<notes>\n${current}\n</notes>` }])[0] ?? [];
          return mine
            .map((id) => {
              const roll = next();
              const other = pick(notes).id;
              if (roll < 0.15) {
                return "";
              }
              if (roll < 0.3) {
                return `${sentence(id)}[^n${other}][^n${id}][^n${pick(notes).id}]`;
              }
              if (roll < 0.4) {
                return `${sentence(id)}[^n${id}] ${sentence(id)}[^n${id}]`;
              }
              return roll < 0.5 ? `${sentence(id)}[^n${other}]` : `${sentence(id)}[^n${id}]`;
            })
            .join(" ");
        };
        void title;
        return [make()];
      };
      let current = "";
      const seen: Seen[] = [];
      const call: WriterCall = async (ask) => {
        seen.push(ask);
        const answer = (text: string) => ({ text, costUsd: 0.01, answered: true });
        if (ask.system.startsWith(EDITOR_INSTRUCTION)) {
          return answer(JSON.stringify(outline));
        }
        if (ask.system.startsWith(BOX_INSTRUCTION)) {
          return answer("");
        }
        if (ask.system.startsWith(DESCRIBE_INSTRUCTION)) {
          return answer(JSON.stringify({ description: "a collector", refs: ["n39"] }));
        }
        if (ask.system.startsWith(SECTION_INSTRUCTION)) {
          current = ask.user.match(/<notes>\n(.*?)\n<\/notes>/su)?.[1] ?? "";
          return answer(answers("")[0] ?? "");
        }
        if (ask.system.startsWith(SUPPORT_INSTRUCTION)) {
          const drops = [1, 2, 3, 4, 5, 6, 7, 8].filter(() => next() < 0.15).map((at) => ({ id: `s${at}`, fix: "drop" }));
          return answer(JSON.stringify({ verdicts: drops }));
        }
        return answer('{"clashes":[]}');
      };
      const page = await writePage(input, call, NOW);
      if (page.article === undefined) {
        continue;
      }
      written += 1;
      const plan = ownPlan(page.outline as Outline, input, [], { text: "Alex Rivera is a collector, and the main user of Maxi.", refs: [39] });
      const sentences = articleSentences(page.article);
      expect(untold({ sections: [{ paragraphs: [sentences] }] }, plan, input, []).left, `case ${round}`).toEqual([]);
    }
    expect(written).toBeGreaterThan(20);
  });

  it("B5: a note the lead tells whole is in no unit, and one with more to say is placed", async () => {
    const { call, seen } = riveraModel({ "Early life and education": [PORTUGUESE], "Personal life": [REST_RIVERA] });
    const written = await writePage(rivera, call, NOW);
    expect(unitRefs(seen).flat()).not.toContain(23);
    expect(unitRefs(seen).flat()).not.toContain(22);
    expect(written.article ?? "").not.toMatch(/Canadian\.\s/u);
    expect(count(written.article ?? "", /Canadian/gu)).toBe(1);
    const lead = ownPlan(outlineOf({ Career: [25] }), okafor, [], {
      text: "Sam Okafor is a Nigerian-born architect in Berlin, and the main user of Maxi.",
      refs: [16, 25],
    });
    expect(lead.leadNotes).toContain(25);
    const more = ownPlan(outlineOf({ Career: [21] }), okafor, [], { text: "Sam Okafor is an architect, and the main user of Maxi.", refs: [16, 25] });
    expect(more.placed.has(25)).toBe(true);
    const requests = riveraModel({ "Early life and education": [PORTUGUESE], "Personal life": [REST_RIVERA] });
    await writePage(rivera, requests.call, NOW);
    expect(requests.seen.find((each) => each.system.startsWith(SECTION_INSTRUCTION))?.user).toContain("<lead>");
  });

  it("B6: two true facts on one topic both stay", async () => {
    const chess = inputOf("Alex Rivera", [
      note(20, "Alex Rivera is the main user of Maxi."),
      note(28, "Alex Rivera plays chess on Sundays."),
      note(33, "Alex Rivera plays chess at a club."),
    ]);
    const { call } = scripted({
      outline: outlineOf({ Career: [28], "Personal life": [33] }),
      description: { description: "a chess player", refs: ["n28"] },
      units: { Career: ["Rivera plays chess on Sundays.[^n28]"], "Personal life": ["Rivera plays chess at a club.[^n33]"] },
      summary: "",
    });
    const article = (await writePage(chess, call, NOW)).article ?? "";
    expect(article).toContain("plays chess on Sundays.");
    expect(article).toContain("plays chess at a club.");
  });

  it("a heading line in a unit's answer is discarded and the text after it stays", async () => {
    const { call } = riveraModel({ "Early life and education": ["## Early life\n\nThey are learning Portuguese.[^n24]"], "Personal life": [REST_RIVERA] });
    const article = (await writePage(rivera, call, NOW)).article ?? "";
    expect(count(article, /Portuguese/gu)).toBe(1);
    expect(count(article, /^## Early life and education$/gmu)).toBe(1);
  });

  it("B8: a sentence that talks of notes never reaches the page, and its note is asked for again", async () => {
    const talk = "According to note n24, Rivera was born in Lagos, while note n23 records them as Canadian-born.[^n24][^n23]";
    const { call, seen } = riveraModel({ "Early life and education": [talk, PORTUGUESE], "Personal life": [REST_RIVERA] });
    const article = (await writePage(rivera, call, NOW)).article ?? "";
    expect(article).not.toMatch(/\bnotes? n?\d+/iu);
    expect(article).toContain("learning Portuguese");
    expect(seen.filter((each) => each.user.includes("<left_out>")).length).toBeGreaterThanOrEqual(1);
  });

  it("B9: the happy path makes the outline, the box, the description, the units, at most one support and one consistency call", async () => {
    const { call, seen } = okaforModel();
    await writePage(okafor, call, NOW);
    const kind = (each: Seen): string =>
      [
        ["outline", EDITOR_INSTRUCTION],
        ["box", BOX_INSTRUCTION],
        ["describe", DESCRIBE_INSTRUCTION],
        ["unit", SECTION_INSTRUCTION],
        ["support", SUPPORT_INSTRUCTION],
        ["consistency", CONSISTENCY_INSTRUCTION],
        ["lead", OWN_LEAD_INSTRUCTION],
      ].find(([, prefix]) => each.system.startsWith(prefix as string))?.[0] ?? "other";
    const kinds = seen.map(kind);
    expect(kinds).not.toContain("other");
    expect(kinds.filter((each) => each === "unit")).toHaveLength(2);
    expect(kinds.filter((each) => each === "support").length).toBeLessThanOrEqual(1);
    expect(kinds.filter((each) => each === "consistency").length).toBeLessThanOrEqual(1);
    expect(kinds.filter((each) => each === "lead")).toHaveLength(1);
  });

  it("B10: a support verdict that drops a note's only sentence refuses the write", async () => {
    const dropJonas = (user: string): string => {
      const flagged = [...user.matchAll(/\{[^{}]*\}/gu)].map((each) => each[0]).find((each) => each.includes("Jonas") && /"id":"s\d+"/u.test(each));
      const id = flagged?.match(/"id":"(s\d+)"/u)?.[1];
      return JSON.stringify({ verdicts: id === undefined ? [] : [{ id, fix: "drop" }] });
    };
    const model = scripted({
      outline: okaforOutline,
      description: { description: "a Nigerian-born architect in Berlin", refs: ["n25"] },
      units: { Career: ["Okafor designs public libraries and is learning to sail.[^n21]"], "Personal life": ["The partner is Jonas.[^n22]"] },
      summary: "",
      support: dropJonas,
    });
    const written = await writePage(okafor, model.call, NOW);
    expect(model.seen.some((each) => each.system.startsWith(SUPPORT_INSTRUCTION))).toBe(true);
    expect(written.article).toBeUndefined();
    expect(written.why).toBe("own_untold");
  });

  it("B11: a lead sentence left out of the tail moves no support verdict onto another sentence", async () => {
    // the support call keeps the flagged Jonas sentence by its number; the tail's private first sentence is cut before the sentences are numbered
    const keepJonas = (user: string): string => {
      const flagged = [...user.matchAll(/\{[^{}]*\}/gu)].map((each) => each[0]).find((each) => each.includes("Jonas") && /"id":"s\d+"/u.test(each));
      const id = flagged?.match(/"id":"(s\d+)"/u)?.[1];
      return JSON.stringify({ verdicts: id === undefined ? [] : [{ id, fix: "keep", refs: ["n22"] }] });
    };
    const model = scripted({
      outline: okaforOutline,
      description: { description: "a Nigerian-born architect in Berlin", refs: ["n25"] },
      units: { Career: ["Okafor designs public libraries and is learning to sail.[^n21]"], "Personal life": ["The partner is Jonas.[^n22]"] },
      summary: "",
      support: keepJonas,
      ownLead: JSON.stringify({ sentences: ["Okafor shares a home in Berlin with a partner.[^n22]", "Okafor designs public libraries.[^n21]"] }),
    });
    const written = await writePage(okafor, model.call, NOW);
    // the support call numbers only the sentences the page keeps: the private one was cut from the tail before, so no number after it moved
    const asked = model.seen.find((each) => each.system.startsWith(SUPPORT_INSTRUCTION));
    expect(asked?.user).toContain("The partner is Jonas.");
    expect(asked?.user).not.toContain("shares a home in Berlin");
    expect(written.why).toBeUndefined();
    expect(written.article).toContain("The partner is Jonas.[^n22]");
    expect(written.article).toContain("Okafor designs public libraries and is learning to sail.[^n21]");
  });

  describe("a note of several facts is told only when each is", () => {
    const FIVE =
      "Alex Rivera's partner is Daniel; training for a first marathon in May; bakes sourdough; is learning Portuguese, and favourite colour is green.";
    const many = inputOf("Alex Rivera", [note(20, "Alex Rivera is the main user of Maxi."), note(24, FIVE)]);
    const plan = ownPlan(outlineOf({ "Personal life": [24] }), many, [], { text: "Alex Rivera is a collector, and the main user of Maxi.", refs: [20] });
    const says = (...texts: string[]) => ({ sections: [{ paragraphs: [texts.map((text) => ({ text, refs: [24] }))] }] });

    it("one fact told of five leaves the note untold and names the clauses missing", () => {
      const found = untold(says("Alex Rivera's partner is Daniel."), plan, many, []);
      expect(found.left).toEqual([24]);
      const gaps = found.gaps.get(24) ?? [];
      expect(gaps.join(" ")).toMatch(/marathon/u);
      expect(gaps.join(" ")).toMatch(/sourdough/u);
      expect(gaps.join(" ")).toMatch(/Portuguese/u);
      expect(gaps.join(" ")).not.toMatch(/Daniel/u);
    });

    it("all five told passes", () => {
      const all = says(
        "Alex Rivera's partner is Daniel.",
        "Alex Rivera is training for a first marathon in May and bakes sourdough.",
        "Alex Rivera is learning Portuguese, and their favourite colour is green.",
      );
      expect(untold(all, plan, many, []).left).toEqual([]);
    });

    it("a one-fact note is told by one sentence that cites it", () => {
      const one = inputOf("Alex Rivera", [note(20, "Alex Rivera is the main user of Maxi."), note(24, "Alex Rivera is learning Portuguese.")]);
      const single = ownPlan(outlineOf({ "Personal life": [24] }), one, [], { text: "Alex Rivera is a collector, and the main user of Maxi.", refs: [20] });
      expect(untold(says("Alex Rivera speaks Portuguese."), single, one, []).left).toEqual([]);
      expect(untold({ sections: [{ paragraphs: [[]] }] }, single, one, []).left).toEqual([24]);
    });

    it("the box keeps only what the body tells: an untold item and a ref to an untold note go, the rest stay cited", () => {
      const notes = [
        note(20, "Alex Rivera is the main user of Maxi."),
        note(31, "Alex Rivera sketches on paper in dotted notebooks."),
        note(54, "Alex Rivera enjoys slow TV."),
        note(67, "Alex Rivera's bike is a 1998 Bianchi."),
        note(196, "Alex Rivera now lives in Porto."),
        note(260, "Alex Rivera lives in Porto."),
      ];
      const box = inputOf("Alex Rivera", notes);
      const placed = ownPlan(outlineOf({ "Personal life": [31, 54, 67, 196, 260] }), box, [], {
        text: "Alex Rivera is a collector, and the main user of Maxi.",
        refs: [20],
      });
      const told = [
        { text: "Alex Rivera sketches on paper, in dotted notebooks.", refs: [31] },
        { text: "Alex Rivera enjoys slow TV.", refs: [54] },
        { text: "Alex Rivera's bike is a 1998 Bianchi.", refs: [67] },
        { text: "Alex Rivera lives in Porto.", refs: [260] },
      ];
      const body = { sections: [{ paragraphs: [told] }] };
      const rows = ["[fact interests]: <sketching in notebooks; slow TV; cycling [^n31] [^n54] [^n67]>", "[fact based_in]: <Porto [^n196] [^n260]>"];
      const before = untold(body, placed, box, rows);
      expect(before.boxed.toSorted()).toEqual([196, 31, 54, 67].toSorted());
      // what the body leaves untold is read without the box, so an item's own fault does not count against the notes it cites
      const bodyLeft = new Set(untold(body, placed, box, []).left);
      expect([...bodyLeft]).toEqual([196]);
      const repaired = toldRows(rows, told, bodyLeft, box);
      // a row of items each cited by its own note keeps every told one's refs
      expect(toldRows(["[fact pets]: <slow TV [^n54]; Bianchi bike [^n67]; Porto [^n196]>"], told, bodyLeft, box).rows).toEqual([
        "[fact pets]: <slow TV [^n54]; Bianchi bike [^n67]>",
      ]);
      expect(repaired.rows).toEqual(["[fact interests]: <sketching in notebooks; slow TV [^n31] [^n54] [^n67]>", "[fact based_in]: <Porto [^n260]>"]);
      expect(repaired.cut).toBe(2);
      expect(untold(body, placed, box, repaired.rows).boxed).toEqual([]);
      // a row whose every item is untold is no row
      expect(toldRows(["[fact hobby]: <cycling [^n67]>"], [], new Set([67]), box).rows).toEqual([]);
    });

    it("an acronym the note writes is told by a sentence that spells it out, and by nothing else", () => {
      const ceo = inputOf("Alex Rivera", [note(20, "Alex Rivera is the main user of Maxi."), note(24, "Alex Rivera is the founder and CEO of Harbour Works.")]);
      const placed = ownPlan(outlineOf({ Career: [24] }), ceo, [], { text: "Alex Rivera is a collector, and the main user of Maxi.", refs: [20] });
      expect(untold(says("Alex Rivera is the company's founder and chief executive officer."), placed, ceo, []).left).toEqual([]);
      expect(untold(says("Alex Rivera is the company's founder and runs it."), placed, ceo, []).left).toEqual([24]);
    });
  });
});

/** op-lead-1128's real notes (the names changed): the editor may omit the small ones, and the page still answers for each. */
const OP = {
  role: note(16, "Sam Okafor is the main user of Maxi."),
  nigerian: note(17, "The person is Nigerian-born."),
  architect: note(18, "The person is an architect in Berlin."),
  name: note(19, "The person is Sam Okafor."),
  sailStart: note(21, "The person started learning to sail last spring."),
  jonas: note(22, "The person's partner is Jonas."),
  dinner: note(23, "The person needs to be in NYC for dinner on Friday."),
  sailing: note(26, "The person is learning to sail."),
  crew: note(29, "The person and Jonas crew together on weekends."),
  cello: note(31, "The person just started learning the cello."),
  autumn: note(32, "The person's favourite season is autumn."),
  bees: note(33, "The person keeps bees on their roof."),
  maps: note(34, "The person collects vintage maps."),
};
const opInput = (): ArticleInput => inputOf("Sam Okafor", Object.values(OP));
const opOutline = (omit: number[]): Outline => outlineOf({ Career: [21], "Personal life": [22, 29] }, omit);
const OP_LEAD = { text: "Sam Okafor is a Nigerian-born architect in Berlin, and the main user of Maxi.", refs: [16, 17, 18] };
const opModel = (outline: Outline) =>
  scripted({
    outline,
    description: { description: "a Nigerian-born architect in Berlin", refs: ["n17", "n18"] },
    units: {
      Career: [
        "Sam Okafor started learning to sail last spring.[^n21] Sam Okafor just started learning the cello.[^n31] Sam Okafor collects vintage maps.[^n34]",
      ],
      "Personal life": [
        "Sam Okafor's partner is Jonas.[^n22] Sam Okafor and Jonas crew together on weekends.[^n29] Sam Okafor's favourite season is autumn.[^n32] Sam Okafor keeps bees on their roof.[^n33]",
      ],
    },
    summary: "",
  });

describe("v4: the page answers for every fact it was handed, and a model leaves none out", () => {
  it("C2: an outline that omits cello, autumn, bees, maps and Jonas changes nothing: each is in a unit and on the page", async () => {
    const omitted = opOutline([31, 32, 33, 34, 22]);
    const { call } = opModel(omitted);
    const written = await writePage(opInput(), call, NOW);
    const article = written.article ?? "";
    expect(article).not.toBe("");
    for (const word of [/cello/u, /autumn/u, /bees/u, /maps/u, /Jonas/u]) {
      expect(article, String(word)).toMatch(word);
    }
    const placed = (written.own?.plan.units ?? []).flatMap((unit) => unit.refs);
    for (const id of [31, 32, 33, 34, 22]) {
      expect(placed).toContain(id);
    }
    // what was left out is left out for a reason code, never the editor's omit
    for (const each of written.own?.plan.left ?? []) {
      expect(["lead", "repeat", "errand"], `n${each.id}`).toContain(each.why);
    }
    // the trace holds the editor's omit as it answered, and it had no effect
    expect(written.own?.outline.omit).toContain(31);
  });

  it("C2: every fact handed is in a unit or left out with a code (the trace's own invariant)", async () => {
    const input = opInput();
    const { call } = opModel(opOutline([31, 32, 33, 34, 22]));
    const written = await writePage(input, call, NOW);
    const facts = ownFacts(input).map((each) => each.id);
    const accounted = [
      ...(written.own?.plan.units ?? []).flatMap((unit) => unit.refs),
      ...(written.own?.plan.left ?? []).map((each) => each.id),
      ...(written.own?.plan.leadNotes ?? []),
    ];
    for (const id of facts) {
      expect(accounted, `n${id}`).toContain(id);
    }
  });

  it("C3: a dated one-off is an errand, a habit is not, and a repeat is left only when one other fact holds every word", () => {
    expect(isErrand("The person needs to be in NYC for dinner on Friday.")).toBe(true);
    expect(isErrand("The person has a flight to Lisbon tomorrow.")).toBe(true);
    expect(isErrand("The person plays chess on Sundays.")).toBe(false);
    expect(isErrand("The person has dinner with Jonas every Friday.")).toBe(false);
    expect(isErrand("The person's partner is Jonas.")).toBe(false);
    const plan = ownPlan(opOutline([23, 26]), opInput(), [], OP_LEAD);
    const why = new Map(plan.left.map((each) => [each.id, each.why]));
    expect(why.get(23)).toBe("errand");
    expect(why.get(26)).toBe("repeat");
    expect(plan.placed.has(21)).toBe(true);
    const chess = inputOf("Sam Okafor", [
      OP.role,
      note(40, "The person plays chess on Sundays."),
      note(41, "The person is learning to sail."),
      note(42, "The person started learning to row last spring."),
    ]);
    const placed = ownPlan(outlineOf({}, [40, 41, 42]), chess, [], OP_LEAD);
    for (const id of [40, 41, 42]) {
      expect(placed.placed.has(id), `n${id}`).toBe(true);
    }
  });

  it("C4: the door: a stored page lacking a fact it was handed is found, and a fact left out for a reason is not", () => {
    const input = opInput();
    const left = new Set([17, 18, 19, 23, 26]);
    const whole =
      "Sam Okafor is a Nigerian-born architect in Berlin, and the main user of [[concept/your-sylo|Maxi]].[^n16][^n17][^n18]\n\n## Career\n\nSam Okafor started learning to sail last spring.[^n21] Sam Okafor just started learning the cello.[^n31] Sam Okafor collects vintage maps.[^n34]\n\n## Personal life\n\nSam Okafor's partner is Jonas.[^n22] Sam Okafor and Jonas crew together on weekends.[^n29] Sam Okafor's favourite season is autumn.[^n32] Sam Okafor keeps bees on their roof.[^n33]";
    expect(ownComplete(whole, input, left)).toEqual([]);
    const cut = whole.replace(" Sam Okafor keeps bees on their roof.[^n33]", "").replace("Sam Okafor's partner is Jonas.[^n22] ", "");
    expect(ownComplete(cut, input, left).map((each) => each.id)).toEqual([22, 33]);
  });

  it("C6: whenever a page is stored, every fact not left out for a reason is told on the stored words (200 seeded cases with omits, cuts and link edits)", () => {
    let seed = 20261129;
    const next = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const word = (id: number): string => `zon${String.fromCharCode(97 + (id % 26))}${String.fromCharCode(97 + ((id * 7) % 26))}ix`;
    let stored = 0;
    for (let round = 0; round < 200; round += 1) {
      const size = 4 + Math.floor(next() * 12);
      const notes = Array.from({ length: size }, (_, at) => note(40 + at, `Alex Rivera keeps a ${word(40 + at)} collection.`));
      const input = inputOf("Alex Rivera", [note(39, "Alex Rivera is the main user of Maxi."), ...notes]);
      const omit = notes.filter(() => next() < 0.4).map((each) => each.id);
      const plan = ownPlan(outlineOf({ "Personal life": notes.filter((each) => !omit.includes(each.id)).map((each) => each.id) }, omit), input, [], {
        text: "Alex Rivera is a collector, and the main user of Maxi.",
        refs: [39],
      });
      const left = new Set(plan.left.map((each) => each.id));
      const sentences = notes
        .filter((each) => !left.has(each.id) && next() > 0.25)
        .map((each) => `Alex Rivera keeps a ${word(each.id)} collection.[^n${each.id}]`);
      const article = `Alex Rivera is a collector, and the main user of Maxi.[^n39]\n\n## Personal life\n\n${sentences.join(" ")}`;
      if (ownComplete(article, input, left).length > 0) {
        continue;
      }
      stored += 1;
      const told = new Set(articleSentences(article).flatMap((each) => each.refs));
      for (const each of notes.filter((fact) => !left.has(fact.id))) {
        expect(told.has(each.id), `case ${round} n${each.id}`).toBe(true);
      }
    }
    expect(stored).toBeGreaterThan(10);
  });
});

describe("the own page's lead and ventures", () => {
  const leadOf = (article: string): string => article.split("\n").find((line) => line.trim() !== "" && !/^\s*\[fact\b/iu.test(line)) ?? "";

  it("keeps the sentences written after the composed one, and leaves a private one in its section", async () => {
    const { call, seen } = scripted({
      outline: riveraOutline,
      description: { description: "a Canadian-born charge nurse", refs: ["n22", "n23"] },
      units: { "Early life and education": [PORTUGUESE], "Personal life": [REST_RIVERA] },
      summary: "",
      ownLead: JSON.stringify({ sentences: ["Rivera is learning Portuguese.[^n24]", "Rivera has a partner, Jordan.[^n33]"] }),
    });
    const article = (await writePage(rivera, call, NOW)).article ?? "";
    const lead = leadOf(article);
    expect(lead).toMatch(/^Alex Rivera is a Canadian-born charge nurse, and the main user of \[\[concept\/your-sylo\|Maxi\]\]\./u);
    expect(lead).toContain("Rivera is learning Portuguese.");
    expect(lead).not.toContain("Jordan");
    expect(count(article, /Jordan/gu)).toBe(1);
    // the lead is written from the finished sections
    const asked = seen.find((each) => each.system.startsWith(OWN_LEAD_INSTRUCTION));
    expect(asked?.user).toContain("learning Portuguese");
  });

  it("keeps the composed sentence alone when the lead call gives nothing", async () => {
    const { call } = riveraModel({ "Early life and education": [PORTUGUESE], "Personal life": [REST_RIVERA] });
    const article = (await writePage(rivera, call, NOW)).article ?? "";
    expect(leadOf(article)).toMatch(/\]\]\.(?:\[\^n\d+\])*$/u);
  });

  it("tells every venture under one Business ventures section", async () => {
    const ana: ArticleInput = {
      ...inputOf("Ana Souza", [
        note(1, "Ana Souza is the main user of Maxi."),
        note(2, "Ana Souza is a Portuguese engineer."),
        note(3, "Ana Souza founded Harbour Works in 2023."),
        note(4, "Ana Souza started Kestrel Instruments in 2025."),
      ]),
      related: [
        { address: "concept/your-sylo", name: "Maxi" },
        { address: "org/harbour-works", name: "Harbour Works" },
        { address: "org/kestrel-instruments", name: "Kestrel Instruments" },
      ],
    };
    const { call, seen } = scripted({
      outline: outlineOf({ "Harbour Works": [3], "Kestrel Instruments": [4] }),
      description: { description: "a Portuguese engineer", refs: ["n2"] },
      units: { "Business ventures": ["Harbour Works was founded by Souza in 2023.[^n3]\n\nKestrel Instruments followed in 2025.[^n4]"] },
      summary: "",
    });
    const article = (await writePage(ana, call, NOW)).article ?? "";
    expect(article).toContain("## Business ventures");
    expect(article).not.toMatch(/^## (?:Harbour Works|Kestrel Instruments)$/mu);
    expect(unitRefs(seen)).toEqual([[3, 4]]);
  });
});
