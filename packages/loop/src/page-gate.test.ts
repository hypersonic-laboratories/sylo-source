// The page gate, rule by rule, on a room of the tests' own: each refusal with its code, what each writer may do, the pins, the addresses,
// and the forget cascade.
import { ARTICLE_MAX_BYTES, ARTICLE_NOTICE_BYTES } from "@sylo/mepedia/limits";
import { describe, expect, it } from "vitest";
import { isOurs } from "./page-articles.ts";
import {
  addressFor,
  forgetNotes,
  type GateNote,
  type GateWriter,
  gatePageWrite,
  importanceSet,
  type PageRoom,
  planPageRemoval,
  planPageWrite,
  readPage,
  unsourcedRefs,
  withImportance,
} from "./page-gate.ts";
import {
  type KeepingRead,
  MAX_PAGE_PINS,
  MAX_PAGES,
  type Note,
  type NoteSubject,
  type Page,
  PageRefused,
  type PageWriter,
  type SubjectInUse,
  subjectKey,
} from "./store.ts";

const ana: NoteSubject = { name: "Ana", kind: "person" };
const tom: NoteSubject = { name: "Tom", kind: "person" };
const sylo: PageWriter = { outside: false, by: "sylo" };
const you: PageWriter = { outside: false, by: "you" };
const inTurn: PageWriter = { outside: false, by: "sylo", ownersTurn: true };
const importer: PageWriter = { outside: false, by: "import" };

interface RoomSetup {
  readonly notes?: Record<number, GateNote>;
  readonly messages?: readonly number[];
  readonly keeping?: KeepingRead;
  readonly pages?: Page[];
  readonly count?: number;
}

/** A room as a store would hand it: notes 1 to 3 about Ana, 4 about Tom, 5 about nobody, 6 the person's about Tom; message 1. */
function room(setup: RoomSetup = {}): PageRoom & { readonly pages: () => Page[] } {
  const notes: Record<number, GateNote> = setup.notes ?? {
    1: { by: "sylo", about: [ana] },
    2: { by: "sylo", about: [{ name: "ANA", kind: "person" }, tom] },
    3: { by: "you", about: [ana] },
    4: { by: "sylo", about: [tom] },
    5: { by: "sylo" },
    6: { by: "you", about: [tom] },
    7: { by: "sylo", about: [tom], ofPerson: true },
    8: { by: "sylo", about: [tom], tiedToPerson: true },
  };
  const pages = setup.pages ?? [];
  let ids = 0;
  const named = new Map<string, SubjectInUse>();
  for (const note of Object.values(notes)) {
    for (const subject of note.about ?? []) {
      const key = subjectKey(subject.name);
      named.set(key, { ...(named.get(key) ?? subject), notes: (named.get(key)?.notes ?? 0) + 1 });
    }
  }
  return {
    pages: () => pages,
    identities: () => pages,
    page: (id) => pages.find((page) => page.id === id),
    count: () => setup.count ?? pages.length,
    named: () => named,
    note: (id) => notes[id],
    message: (seq) => (setup.messages ?? [1]).includes(seq),
    keeping: () => setup.keeping ?? { state: "default" },
    newId: () => `page${String(++ids).padStart(18, "0")}`,
  };
}

function pageOf(extra: Partial<Page> = {}): Page {
  return {
    id: "pageana000000000000001",
    address: "person/ana",
    title: "Ana",
    article: "Ana is a designer.[^n1]",
    version: 1,
    by: "sylo",
    at: 1000,
    pins: [],
    conflicts: 0,
    ...extra,
  };
}

/** The gate on Ana's page as it is in `current`, for `writer`. */
function gate(article: string, writer: PageWriter = sylo, current?: Pick<Page, "article" | "pins">, setup: RoomSetup = {}) {
  const r = room(setup);
  return gatePageWrite({
    article,
    writer: { by: writer.by, ownersTurn: writer.ownersTurn === true },
    page: { address: "person/ana", title: "Ana" },
    current,
    note: r.note,
    message: r.message,
    keeping: r.keeping(),
  });
}

function refusal(run: () => unknown): { code: string; line?: number; ref?: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof PageRefused) {
      return { code: error.code, ...(error.line === undefined ? {} : { line: error.line }), ...(error.ref === undefined ? {} : { ref: error.ref }) };
    }
    throw error;
  }
  throw new Error("the write went through");
}

const set = (keeping: { remember?: boolean; leaveOut?: string[] }): KeepingRead => ({
  state: "set",
  keeping: { remember: keeping.remember ?? true, say: false, leaveOut: keeping.leaveOut ?? [], at: 1, version: 1 },
});

describe("the text of an article", () => {
  it("refuses one that is empty, white space, not text, or over the limit, and keeps one at the limit", () => {
    expect(refusal(() => gate(""))).toEqual({ code: "article_empty" });
    expect(refusal(() => gate(" \n\t \n"))).toEqual({ code: "article_empty" });
    expect(refusal(() => gate("Ana is here.[^n1]\u0007"))).toEqual({ code: "article_not_text" });
    expect(refusal(() => gate("Ana is here.[^n1] \ud800"))).toEqual({ code: "article_not_text" });
    expect(refusal(() => gate(`Ana.[^n1] ${"é".repeat(ARTICLE_MAX_BYTES / 2)}`))).toEqual({ code: "article_too_large" });
    expect(refusal(() => gate("x".repeat(ARTICLE_MAX_BYTES + 1)))).toEqual({ code: "article_too_large" });
    const lead = "Ana is a designer.[^n1]\n\n";
    const atLimit = `${lead}${"a".repeat(ARTICLE_MAX_BYTES - lead.length - 7)} [^n1]`;
    expect(gate(atLimit, you).long).toBe(true);
  });

  it("reads Windows line ends as line ends, and keeps the canonical article", () => {
    const kept = gate("Ana is a designer.[^n1]\r\n[fact role]: <Designer> [^n1]\r\n");
    expect(kept.article).toBe("[fact role]: <Designer [^n1]>\n\nAna is a designer.[^n1]");
  });

  it("refuses an article that doesn't parse, naming the line, and says when one is long", () => {
    expect(refusal(() => gate("Ana.[^n1]\n\n[fact Role!]: <x [^n1]>"))).toEqual({ code: "article_unparsed", line: 3 });
    expect(gate("Ana is a designer.[^n1]").long).toBe(false);
    expect(gate(`Ana is a designer.[^n1] ${"a".repeat(ARTICLE_NOTICE_BYTES)}`, you).long).toBe(true);
  });
});

describe("citations", () => {
  it("takes only [^n<id>] and [^t<seq>], spelled exactly, naming the line of any other", () => {
    for (const bad of ["[ ^n1 ]", "[^N1]", "[^1]", "[^x1]", "[^n0]", "[^n01]", "[^ n1]", "[^t-1]"]) {
      expect(refusal(() => gate(`Ana is a designer.[^n1]\n\nShe draws. ${bad}`))).toEqual({ code: "citation_malformed", line: 3 });
    }
    expect(gate("Ana is a designer.[^n1] She draws.[^t1]", inTurn).article).toBe("Ana is a designer.[^n1] She draws.[^t1]");
  });

  it("takes a message cited only in the person's own turn: out of it, and from an import, what is added cites notes", () => {
    for (const writer of [sylo, importer]) {
      expect(refusal(() => gate("Ana is a designer.[^n1] She draws.[^t1]", writer))).toEqual({ code: "citation_foreign", ref: "t1", line: 1 });
      // One the page cites already is no source for new words either: a message carries no subject to check.
      const current = { article: "Ana is a designer.[^n1] She draws.[^t1]", pins: [] };
      expect(refusal(() => gate(`${current.article}\n\nTom's birthday is on 3 May.[^t1]`, writer, current))).toEqual({
        code: "citation_foreign",
        ref: "t1",
        line: 3,
      });
      expect(gate(`${current.article}\n\nShe paints.[^n1]`, writer, current).article).toContain("She draws.[^t1]");
    }
    expect(gate("Ana draws.[^t1]", you).article).toBe("Ana draws.[^t1]");
  });

  it("refuses a note that isn't kept, and a seq that isn't one of the person's messages in the main thread", () => {
    expect(refusal(() => gate("Ana is a designer.[^n9]"))).toEqual({ code: "citation_unknown", ref: "n9" });
    expect(refusal(() => gate("Ana is a designer.[^t2]"))).toEqual({ code: "citation_unknown", ref: "t2" });
    expect(refusal(() => gate("Ana is a designer.[^n1] Hi.[^t1]", sylo, undefined, { messages: [] }))).toEqual({ code: "citation_unknown", ref: "t1" });
  });

  it("refuses a note that names another subject, for every writer, and takes one that names the page's in another spelling", () => {
    expect(refusal(() => gate("Ana likes Tom.[^n4]"))).toEqual({ code: "citation_foreign", ref: "n4" });
    expect(refusal(() => gate("Ana likes Tom.[^n4]", you))).toEqual({ code: "citation_foreign", ref: "n4" });
    expect(refusal(() => gate("Ana is here.[^n5]"))).toEqual({ code: "citation_foreign", ref: "n5" });
    expect(gate("Ana and Tom met.[^n2]").article).toBe("Ana and Tom met.[^n2]");
  });

  it("takes a note the pass was handed for the page though it names another spelling, and still refuses one it was not handed", () => {
    const r = room({});
    const input = (article: string, writtenFrom: readonly { readonly id: number }[]) =>
      gatePageWrite({
        article,
        writer: { by: "sylo", ownersTurn: false, writtenFrom },
        page: { address: "person/ana", title: "Ana" },
        current: undefined,
        note: r.note,
        message: r.message,
        keeping: r.keeping(),
      });
    expect(input("Ana is here.[^n5]", [{ id: 5 }]).article).toBe("Ana is here.[^n5]");
    expect(refusal(() => input("Ana is here.[^n5]", [{ id: 2 }]))).toEqual({ code: "citation_foreign", ref: "n5" });
    expect(refusal(() => input("Ana is here.[^n5]", []))).toEqual({ code: "citation_foreign", ref: "n5" });
  });

  it("on the person's own page takes a note about nobody, or one the person wrote, and no other", () => {
    const onYou = (article: string, writer: PageWriter = sylo) =>
      gatePageWrite({
        article,
        writer: { by: writer.by, ownersTurn: false },
        page: { address: "person/you", title: "You" },
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    expect(onYou("You live in Porto.[^n5]").article).toBe("You live in Porto.[^n5]");
    expect(onYou("You know Tom.[^n6]").article).toBe("You know Tom.[^n6]");
    expect(refusal(() => onYou("You know Tom.[^n4]"))).toEqual({ code: "citation_foreign", ref: "n4" });
  });

  it("also takes a note that states something of the person though it names a subject, the one fact cited on both pages", () => {
    const onYou = (article: string) =>
      gatePageWrite({
        article,
        writer: { by: "sylo", ownersTurn: false },
        page: { address: "person/you", title: "You" },
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    expect(onYou("You run Tom's company.[^n7]").article).toBe("You run Tom's company.[^n7]");
    // the subject's own page is held to its subject as it was: the note names Tom, not Ana
    expect(refusal(() => gate("Ana is a designer.[^n7]"))).toEqual({ code: "citation_foreign", ref: "n7" });
  });

  it("takes a note only part of which is the person's from the pass that read that part alone, and from no other writer", () => {
    const onYou = (article: string, writer: GateWriter) =>
      gatePageWrite({
        article,
        writer,
        page: { address: "person/you", title: "You" },
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    expect(onYou("You run Lumen.[^n8]", { by: "sylo", ownersTurn: false, writtenFrom: [{ id: 8 }] }).article).toBe("You run Lumen.[^n8]");
    // a writer that read the whole note could carry the rest of it, somebody else's, onto the person's page
    for (const writer of [
      { by: "sylo", ownersTurn: true },
      { by: "sylo", ownersTurn: false },
      { by: "import", ownersTurn: false },
      { by: "sylo", ownersTurn: false, writtenFrom: [{ id: 7 }] },
    ] as const) {
      expect(refusal(() => onYou("You run Lumen.[^n8]", writer))).toEqual({ code: "citation_foreign", ref: "n8" });
    }
  });

  it("holds a note only partly the person's to the pass that read it even where the page cited it before", () => {
    const current = { article: "You run Lumen.[^n8]", pins: [] };
    const onYou = (article: string, writer: GateWriter) =>
      gatePageWrite({
        article,
        writer,
        page: { address: "person/you", title: "You" },
        current,
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    // the sentence the pass wrote stays; another writer may not add the rest of the note under the same citation
    expect(onYou("You run Lumen.[^n8] You like tea.[^n5]", { by: "sylo", ownersTurn: true }).article).toBe("You run Lumen.[^n8] You like tea.[^n5]");
    expect(refusal(() => onYou("You run Lumen.[^n8] Tom is in rehab.[^n8]", { by: "sylo", ownersTurn: true }))).toEqual({
      code: "citation_foreign",
      ref: "n8",
    });
    expect(onYou("You run Lumen, a studio.[^n8]", { by: "sylo", ownersTurn: false, writtenFrom: [{ id: 8 }] }).article).toBe("You run Lumen, a studio.[^n8]");
  });

  it("takes a sensitive note newly cited only by the person's own edit, never in your Sylo's prose, in their turn or out of it", () => {
    const notes = { 1: { by: "sylo" as const, about: [ana] }, 2: { by: "sylo" as const, about: [ana], sensitive: true as const } };
    for (const writer of [sylo, inTurn, importer]) {
      expect(refusal(() => gate("Ana takes insulin.[^n2]", writer, undefined, { notes }))).toEqual({ code: "citation_foreign", ref: "n2" });
    }
    expect(gate("Ana takes insulin.[^n2]", you, undefined, { notes }).article).toBe("Ana takes insulin.[^n2]");
    expect(gate("Ana is a designer.[^n1]", sylo, undefined, { notes }).article).toBe("Ana is a designer.[^n1]");
    // A page that cited it before the mark is not kept by a writer that is not the person: the citation is refused though the page had it.
    const current = { article: "Ana takes insulin.[^n2]", pins: [] };
    for (const writer of [sylo, inTurn, importer]) {
      expect(refusal(() => gate("Ana takes insulin.[^n2] She draws.[^n1]", writer, current, { notes }))).toEqual({ code: "citation_foreign", ref: "n2" });
    }
    expect(gate("Ana takes insulin.[^n2] She draws.[^n1]", you, current, { notes }).article).toContain("[^n2]");
    expect(gate("Ana is a designer.[^n1] She draws.[^n1]", sylo, current, { notes }).article).not.toContain("[^n2]");
  });

  it("checks a citation the page had when it came, so a later change of that note's subjects doesn't lock the page; a removed one still refuses", () => {
    const current = { article: "Ana is a designer.[^n4]", pins: [] };
    expect(gate("Ana is a designer.[^n4] She draws.[^n1]", sylo, current).article).toBe("Ana is a designer.[^n4] She draws.[^n1]");
    const gone = { 1: { by: "sylo" as const, about: [ana] } };
    expect(refusal(() => gate("Ana is a designer.[^n4] She draws.[^n1]", sylo, current, { notes: gone }))).toEqual({ code: "citation_unknown", ref: "n4" });
  });
});

describe("the notes a pass wrote from", () => {
  const notes = { 1: { by: "sylo" as const, about: [ana] }, 2: { by: "sylo" as const, about: [ana], changed: 2000 }, 3: { by: "sylo" as const, about: [ana] } };
  const article = "Ana is a designer.[^n1] She lives in Porto.[^n2]";
  const plan = (writtenFrom: unknown, setup: RoomSetup = { notes }) =>
    planPageWrite(room(setup), { subject: ana }, article, 0, { outside: false, by: "sylo", writtenFrom: writtenFrom as never }, 5000);

  it("takes a write whose notes are worded as its writer read them, cited or not", () => {
    expect(plan([{ id: 1 }, { id: 2, changed: 2000 }, { id: 3 }]).outcome).toBe("write");
  });

  it("refuses one whose note was corrected, forgotten or marked sensitive since, naming it, so a correction made meanwhile stands", () => {
    expect(refusal(() => plan([{ id: 1 }, { id: 2, changed: 1000 }]))).toEqual({ code: "citation_unknown", ref: "n2" });
    expect(refusal(() => plan([{ id: 1 }, { id: 2 }]))).toEqual({ code: "citation_unknown", ref: "n2" });
    // a note it read but didn't cite counts all the same: the article was written knowing it
    expect(refusal(() => plan([{ id: 1 }, { id: 2, changed: 2000 }, { id: 3, changed: 1500 }]))).toEqual({ code: "citation_unknown", ref: "n3" });
    expect(refusal(() => plan([{ id: 1 }, { id: 9 }]))).toEqual({ code: "citation_unknown", ref: "n9" });
    const sensitive = { notes: { ...notes, 1: { ...notes[1], sensitive: true as const } } };
    expect(refusal(() => plan([{ id: 1 }, { id: 2, changed: 2000 }], sensitive))).toEqual({ code: "citation_unknown", ref: "n1" });
  });

  it("reads only notes named by a whole id and a whole time: anything else is no claim", () => {
    expect(plan([{ id: 1.5 }, { id: "2" }, null, { id: 2, changed: "2000" }]).outcome).toBe("write");
    expect(plan("n2").outcome).toBe("write");
  });
});

describe("what your Sylo or an import adds", () => {
  it("is cited, row by row and block by block, naming the line; a heading claims nothing", () => {
    expect(refusal(() => gate("Ana is a designer.[^n1]\n\nShe lives in Porto."))).toEqual({ code: "uncited", line: 3 });
    expect(refusal(() => gate("[fact role]: <Designer>\n\nAna is a designer.[^n1]"))).toEqual({ code: "uncited", line: 1 });
    expect(refusal(() => gate("Ana is a designer.[^n1]\n\n- draws\n- paints", importer))).toEqual({ code: "uncited", line: 3 });
    expect(gate("Ana is a designer.[^n1]\n\n## Work\n\nShe draws.[^n1]\n\n---").article).toContain("## Work");
  });

  it("takes a heading only over something cited: a heading alone, or over uncited words, is uncited words of its own", () => {
    expect(refusal(() => gate("Ana is a designer.[^n1]\n\n## Ana keeps a secret"))).toEqual({ code: "uncited", line: 3 });
    expect(refusal(() => gate("Ana is a designer.[^n1]\n\n## Ana keeps a secret\n\n---", importer))).toEqual({ code: "uncited", line: 3 });
    expect(refusal(() => gate("Ana is a designer.[^n1]\n\n## Ana keeps a secret\n\n## Work\n\nShe draws.[^n1]"))).toEqual({
      code: "uncited",
      line: 3,
    });
    const current = { article: "Ana is my sister.[^n1]\n\nShe is kind.", pins: [] };
    expect(refusal(() => gate("Ana is my sister.[^n1]\n\n## Ana keeps a secret\n\nShe is kind.", sylo, current))).toEqual({
      code: "uncited",
      line: 3,
    });
    // Over a deeper heading over something cited: forgetting that takes all three.
    expect(gate("Ana is a designer.[^n1]\n\n## Work\n\n### Lamps\n\nShe draws.[^n1]").article).toContain("## Work");
    const over = pageOf({ article: "Ana is a designer.[^n3]\n\n## Work\n\n### Lamps\n\nShe draws.[^n1]" });
    expect(forgetNotes(over, new Set([1]), 2000)).toMatchObject({ outcome: "kept", page: { article: "Ana is a designer.[^n3]" } });
    expect(gate("Ana is a designer.[^n1]\n\n## Ana keeps a secret", you).article).toContain("## Ana keeps a secret");
  });

  it("leaves what the person wrote, uncited, as it is, and lets the person write uncited words", () => {
    const current = { article: "Ana is my sister.\n\nShe is kind.", pins: [] };
    expect(gate("Ana is my sister.\n\nShe is kind.\n\nShe draws.[^n1]", sylo, current).article).toContain("She draws.");
    expect(gate("Ana is my sister. She sings.", you, current).article).toBe("Ana is my sister. She sings.");
  });

  it("states nothing personal of somebody else on a person's page", () => {
    const foreign = [
      // biome-ignore lint/security/noSecrets: an article of the tests' own.
      "Ana is my sister.[^n1]\n\nTom's birthday is on 3 October.[^n2]",
      "Ana is my sister.[^n1]\n\n[[person/tom|Tom]] is vegan.[^n2]",
      "Ana is my sister.[^n1]\n\n[[person/tom]]'s allergy is shellfish.[^n2]",
      "Ana is my sister.[^n1]\n\nTom is her brother. He is pescatarian.[^n2]",
      "Ana is my sister.[^n1]\n\n- Tom lives in Lisbon.[^n2]",
    ];
    for (const article of foreign) {
      expect(refusal(() => gate(article))).toEqual({ code: "foreign_subject", line: 3 });
    }
    expect(refusal(() => gate("[fact diet]: <[[person/tom|Tom]] is vegan [^n2]>\n\nAna.[^n1]"))).toEqual({ code: "foreign_subject", line: 1 });
    const fine = [
      "Ana's brother is [[person/tom|Tom]].[^n2]",
      "Ana and Tom are vegan.[^n2]",
      "Tom is Ana's brother.[^n2]",
      "Ana's birthday is on 3 May.[^n1] She is vegan.[^n1]",
      "[fact based_in]: <[[place/lisbon|Lisbon]] [^n1]>\n\nAna lives in Lisbon.[^n1]",
      "Ana met Tom in May.[^n2] The two of them like jazz.[^n2]",
    ];
    for (const article of fine) {
      expect(gate(article).article).not.toBe("");
    }
  });

  it("lets the person say anything of anyone, and holds no other kind of page to it", () => {
    expect(gate("Tom's birthday is on 3 October.[^n2]", you).article).toContain("Tom's birthday");
    const onConcept = gatePageWrite({
      article: "Tom's favourite record is Kind of Blue.[^n7]",
      writer: { by: "sylo", ownersTurn: false },
      page: { address: "interest/jazz", title: "Jazz" },
      note: () => ({ by: "sylo", about: [{ name: "jazz", kind: "interest" }] }),
      message: () => false,
      keeping: { state: "default" },
    });
    expect(onConcept.article).toBe("Tom's favourite record is Kind of Blue.[^n7]");
  });

  it("on the person's page, refuses somebody else's personal facts unless they name the person", () => {
    const onYou = (article: string) =>
      gatePageWrite({
        article,
        writer: { by: "sylo", ownersTurn: false },
        page: { address: "person/you", title: "You" },
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    expect(refusal(() => onYou("Tom is vegan.[^n5]"))).toEqual({ code: "foreign_subject", line: 1 });
    expect(onYou("Tom and you are vegan.[^n5]").article).toContain("vegan");
  });

  it("on the person's page, the name the host gives is the person: an article about them by name is theirs, and no one else's", () => {
    const onYou = (article: string, names?: readonly string[]) =>
      gatePageWrite({
        article,
        writer: { by: "sylo", ownersTurn: false, ...(names === undefined ? {} : { names }) },
        page: { address: "person/you", title: "You" },
        note: room().note,
        message: room().message,
        keeping: { state: "default" },
      });
    // without the name, the person's own name reads as somebody else's: what an article by name could not say
    expect(refusal(() => onYou("Jack's favourite beer is Guinness.[^n5]"))).toEqual({ code: "foreign_subject", line: 1 });
    expect(onYou("Jack's favourite beer is Guinness.[^n5]", ["Jack"]).article).toContain("Guinness");
    expect(onYou("Jack Kim is vegan.[^n5]", ["Jack Kim"]).article).toContain("vegan");
    expect(onYou("Jack likes jazz.[^n5] He is vegan.[^n5]", ["Jack Kim"]).article).toContain("vegan");
    // the name makes the person, and only the person: another one is still refused
    expect(refusal(() => onYou("Tom is vegan.[^n5]", ["Jack"]))).toEqual({ code: "foreign_subject", line: 1 });
    // not by a surname, which a relative shares, nor by a word the rule reads as no name
    expect(refusal(() => onYou("Kim Lee is pregnant.[^n5]", ["Jack Kim"]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => onYou("Tom is diabetic, Kim says.[^n5]", ["Jack Kim"]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => onYou("Tom is diabetic, de facto.[^n5]", ["Ana de Souza"]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => onYou("Tom is diabetic, the end.[^n5]", ["The"]))).toEqual({ code: "foreign_subject", line: 1 });
  });

  it("takes the person's name as the writer's, through the store's plan: at most four, of 80 letters, as text", () => {
    const planOnYou = (article: string, names: unknown) =>
      planPageWrite(room(), { subject: "you" }, article, 0, { outside: false, by: "sylo", names: names as never }, 5000);
    expect(planOnYou("Jack likes jazz.[^n5]", ["Jack"]).outcome).toBe("write");
    expect(refusal(() => planOnYou("Tom is vegan.[^n5]", ["", "  ", "x".repeat(200)]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => planOnYou("Jack likes jazz.[^n5]", ["J".repeat(81)]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => planOnYou("Jack likes jazz.[^n5]", ["Tom", "Ann", "Bob", "Sue", "Jack"]))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => planOnYou("Jack likes jazz.[^n5]", "Jack"))).toEqual({ code: "foreign_subject", line: 1 });
    expect(refusal(() => planOnYou("Jack likes jazz.[^n5]", [5, null, {}]))).toEqual({ code: "foreign_subject", line: 1 });
  });
});

describe("the person's setting for what your Sylo keeps", () => {
  it("with remembering off, your Sylo writes no page, in the person's turn or not; an import and the person do", () => {
    const off = set({ remember: false });
    expect(refusal(() => gate("Ana is a designer.[^n1]", sylo, undefined, { keeping: off }))).toEqual({ code: "remember_off" });
    expect(refusal(() => gate("Ana is a designer.[^n1]", inTurn, undefined, { keeping: off }))).toEqual({ code: "remember_off" });
    expect(gate("Ana is a designer.[^n1]", importer, undefined, { keeping: off }).article).toBeTruthy();
    expect(gate("Ana is a designer.[^n1]", you, undefined, { keeping: off }).article).toBeTruthy();
  });

  it("a setting that can't be read refuses your Sylo and an import, never the person", () => {
    const unread: KeepingRead = { state: "unavailable", version: 3 };
    expect(refusal(() => gate("Ana is a designer.[^n1]", sylo, undefined, { keeping: unread }))).toEqual({ code: "keeping_unavailable" });
    expect(refusal(() => gate("Ana is a designer.[^n1]", importer, undefined, { keeping: unread }))).toEqual({ code: "keeping_unavailable" });
    expect(gate("Ana is a designer.[^n1]", you, undefined, { keeping: unread }).article).toBeTruthy();
  });

  it("refuses new words of your Sylo's or an import's that match a left-out topic, and a new page's title; words already there stay", () => {
    const leaveOut = set({ leaveOut: ["health"] });
    expect(refusal(() => gate("Ana's health is good.[^n1]", sylo, undefined, { keeping: leaveOut }))).toEqual({ code: "left_out" });
    expect(refusal(() => gate("[fact topic]: <Health [^n1]>\n\nAna.[^n1]", importer, undefined, { keeping: leaveOut }))).toEqual({ code: "left_out" });
    const current = { article: "Ana's health is good.[^n1]", pins: [] };
    expect(gate("Ana's health is good.[^n1]\n\nShe draws.[^n1]", sylo, current, { keeping: leaveOut }).article).toContain("She draws.");
    expect(gate("Ana's health is good.[^n1]", you, undefined, { keeping: leaveOut }).article).toContain("health");
    const titled = set({ leaveOut: ["ana"] });
    expect(refusal(() => gate("She draws.[^n1]", sylo, undefined, { keeping: titled }))).toEqual({ code: "left_out" });
    expect(gate("She draws more.[^n1]", sylo, { article: "She draws.[^n1]", pins: [] }, { keeping: titled }).article).toContain("more");
  });
});

describe("pins", () => {
  const base =
    "[fact role]: <Designer [^n1]>\n[fact allergy]: <shellfish [^n1]>\n[link sibling-of]: <person/tom [^n2]>\n\nAna is a designer.[^n1]\n\n## Work\n\nShe draws.[^n1]";

  it("a write of the person's pins each claim it changes, and nothing it left as it was", () => {
    const after = base.replace("<Designer [^n1]>", "<Painter [^n1]>").replace("She draws.[^n1]", "She paints.[^n1]");
    expect(gate(after, you, { article: base, pins: [] }).pins).toEqual(["fact:role", "section:work"]);
    const removed = base.replace("[link sibling-of]: <person/tom [^n2]>\n", "").replace("Ana is a designer.[^n1]\n\n", "");
    expect(gate(removed, you, { article: base, pins: ["fact:role"] }).pins).toEqual(["fact:role", "link:sibling-of person/tom", "lead"]);
    expect(gate(after, inTurn, { article: base, pins: [] }).pins).toEqual(["fact:role", "section:work"]);
    expect(gate(after, sylo, { article: base, pins: [] }).pins).toEqual([]);
  });

  it("a page made by the person is pinned whole", () => {
    expect(gate(base, you).pins).toEqual(["fact:role", "fact:allergy", "link:sibling-of person/tom", "lead", "section:work"]);
  });

  it("holds your Sylo's write to the person's facts and links, counting each place, and keeps what the person took away away", () => {
    const pins = ["fact:role", "fact:age", "link:sibling-of person/tom", "link:owns pet/rex"];
    const proposed = base
      .replace("<Designer [^n1]>", "<Painter [^n1]>")
      .replace("[link sibling-of]: <person/tom [^n2]>", "[fact age]: <30 [^n1]>\n[link owns]: <pet/rex [^n1]>");
    const kept = gate(proposed, sylo, { article: base, pins });
    expect(kept.article).toBe(
      "[fact role]: <Designer [^n1]>\n[fact allergy]: <shellfish [^n1]>\n[link sibling-of]: <person/tom [^n2]>\n\nAna is a designer.[^n1]\n\n## Work\n\nShe draws.[^n1]",
    );
    expect(kept.held).toEqual([
      { kind: "fact", key: "role" },
      { kind: "fact", key: "age" },
      { kind: "link", key: "sibling-of person/tom" },
      { kind: "link", key: "owns pet/rex" },
    ]);
    expect(kept.pins).toEqual(pins);
  });

  it("puts back a pinned fact your Sylo dropped, and lets it add to a pinned list or cite a pinned fact anew", () => {
    const dropped = gate(base.replace("[fact role]: <Designer [^n1]>\n", ""), sylo, { article: base, pins: ["fact:role"] });
    expect(dropped.article).toContain("[fact role]: <Designer [^n1]>");
    expect(dropped.held).toEqual([{ kind: "fact", key: "role" }]);
    const added = gate(base.replace("<shellfish [^n1]>", "<shellfish; peanuts [^n1]>"), sylo, { article: base, pins: ["fact:allergy"] });
    expect(added.article).toContain("<shellfish; peanuts [^n1]>");
    expect(added.held).toEqual([]);
    const cited = gate(base.replace("<Designer [^n1]>", "<Designer [^n1] [^n3]>"), sylo, { article: base, pins: ["fact:role"] });
    expect(cited.held).toEqual([]);
    const narrowed = gate(base.replace("<shellfish [^n1]>", "<peanuts [^n1]>"), sylo, { article: base, pins: ["fact:allergy"] });
    expect(narrowed.article).toContain("<shellfish [^n1]>");
  });

  it("keeps a pinned section's words, takes what is written after them, and puts back a pinned section or lead your Sylo took away", () => {
    const pins = ["section:work", "lead"];
    const after = gate(`${base}\n\nShe also paints.[^n1]`, sylo, { article: base, pins });
    expect(after.article.endsWith("She draws.[^n1]\n\nShe also paints.[^n1]")).toBe(true);
    expect(after.held).toEqual([]);
    const rewritten = gate(base.replace("She draws.[^n1]", "She paints.[^n1]"), sylo, { article: base, pins });
    expect(rewritten.article).toBe(base);
    expect(rewritten.held).toEqual([{ kind: "section", key: "work" }]);
    const taken = gate(base.replace("\n\n## Work\n\nShe draws.[^n1]", "").replace("Ana is a designer.[^n1]", "Ana designs.[^n1]"), sylo, {
      article: base,
      pins,
    });
    expect(taken.article).toBe(base);
    expect(taken.held).toEqual([
      { kind: "section", key: "work" },
      { kind: "section", key: "" },
    ]);
    const leadless = gate(base.replace("Ana is a designer.[^n1]\n\n", ""), sylo, { article: base, pins });
    expect(leadless.article).toBe(base);
    expect(leadless.held).toEqual([{ kind: "section", key: "" }]);
  });

  it("drops a section the person took away when your Sylo writes it again", () => {
    const without = base.replace("\n\n## Work\n\nShe draws.[^n1]", "");
    const kept = gate(base, sylo, { article: without, pins: ["section:work"] });
    expect(kept.article).toBe(without);
    expect(kept.held).toEqual([{ kind: "section", key: "work" }]);
  });

  it("keeps a section the person took away away however many times your Sylo writes it, and a second of two away too", () => {
    const without = base.replace("\n\n## Work\n\nShe draws.[^n1]", "");
    const twice = `${without}\n\n## Work\n\nShe draws.[^n1]\n\n## work\n\nShe paints.[^n1]\n\n## Work\n\nShe sings.[^n1]`;
    const kept = gate(twice, sylo, { article: without, pins: ["section:work"] });
    expect(kept.article).toBe(without);
    expect(kept.held).toEqual([{ kind: "section", key: "work" }]);
    const one = `${without}\n\n## Work\n\nShe draws.[^n1]`;
    const second = gate(`${one}\n\n## Work\n\nShe paints.[^n1]\n\n## Work\n\nShe sings.[^n1]`, sylo, { article: one, pins: ["section:work#2"] });
    expect(second.article).toBe(one);
  });

  it("refuses a link or a fact written twice, so a claim the person took away can't come back as a second row", () => {
    const without = base.replace("[link sibling-of]: <person/tom [^n2]>\n", "");
    const links = base.replace("[link sibling-of]: <person/tom [^n2]>", "[link sibling-of]: <person/tom [^n2]>\n[link sibling-of]: <person/tom [^n1]>");
    expect(refusal(() => gate(links, sylo, { article: without, pins: ["link:sibling-of person/tom"] }))).toMatchObject({ code: "article_unparsed" });
    const facts = base.replace("[fact role]: <Designer [^n1]>", "[fact role]: <Designer [^n1]>\n[fact role]: <Painter [^n1]>");
    expect(refusal(() => gate(facts, sylo, { article: base, pins: ["fact:role"] }))).toMatchObject({ code: "article_unparsed" });
  });

  it("refuses a write of the person's that would hold more pins than a page keeps", () => {
    const many = Array.from({ length: MAX_PAGE_PINS }, (_, index) => `fact:old_${index}`);
    expect(refusal(() => gate(base, you, { article: "Ana.[^n1]", pins: many }))).toEqual({ code: "too_many_pins" });
  });
});

describe("planning a write", () => {
  it("makes a subject's page under the spelling and kind the kept notes have, at the lowest free address", () => {
    const r = room();
    const made = planPageWrite(r, { subject: { name: "ana", kind: "pet" } }, "Ana is a designer.[^n1]", 0, sylo, 5000);
    expect(made).toMatchObject({
      outcome: "write",
      made: true,
      page: { address: "person/ana", title: "Ana", version: 1, by: "sylo", at: 5000, pins: [], conflicts: 0 },
    });
    expect(refusal(() => planPageWrite(r, { subject: { name: "Zoe", kind: "person" } }, "Zoe.[^n1]", 0, sylo, 1))).toEqual({ code: "subject_unknown" });
    expect(refusal(() => planPageWrite(r, { subject: { name: "me", kind: "person" } }, "x.[^n1]", 0, sylo, 1))).toEqual({ code: "subject_malformed" });
    expect(refusal(() => planPageWrite(r, { subject: ana }, "Ana.[^n1]", 0, { outside: false, by: "robot" as never }, 1))).toEqual({ code: "bad_author" });
  });

  it("numbers addresses deterministically when names fold alike, and never gives a subject the person's", () => {
    expect(addressFor("person", "José", new Set())).toBe("person/jose");
    expect(addressFor("person", "Jose", new Set(["person/jose"]))).toBe("person/jose-2");
    expect(addressFor("person", "JOSÉ", new Set(["person/jose", "person/jose-2"]))).toBe("person/jose-3");
    expect(addressFor("person", "Jose", new Set(["person/jose-2"]))).toBe("person/jose");
    expect(addressFor("person", "Yóu", new Set())).toBe("person/you-2");
    expect(addressFor("place", "You", new Set())).toBe("place/you");
    const long = "a".repeat(90);
    expect(addressFor("concept", long, new Set([`concept/${"a".repeat(80)}`]))).toBe(`concept/${"a".repeat(78)}-2`);
  });

  it("makes the person's page at person/you, titled You, from no note", () => {
    const made = planPageWrite(room(), { subject: "you" }, "You live in Porto.[^n5]", 0, sylo, 1);
    expect(made).toMatchObject({ outcome: "write", page: { address: "person/you", title: "You" } });
  });

  it("answers changed for another version, gone for no page, and writes nothing for the same words", () => {
    const kept = pageOf();
    const r = room({ pages: [kept] });
    expect(planPageWrite(r, { id: kept.id }, "Ana.[^n1]", 2, sylo, 1)).toEqual({ outcome: "answer", answer: { outcome: "changed", page: kept } });
    expect(planPageWrite(r, { subject: ana }, "Ana.[^n1]", 0, sylo, 1)).toEqual({ outcome: "answer", answer: { outcome: "changed", page: kept } });
    expect(planPageWrite(r, { id: "nopagenopagenopage0000" }, "Ana.[^n1]", 1, sylo, 1)).toEqual({ outcome: "answer", answer: { outcome: "gone" } });
    expect(planPageWrite(r, { subject: tom }, "Tom.[^n4]", 3, sylo, 1)).toEqual({ outcome: "answer", answer: { outcome: "gone" } });
    expect(planPageWrite(r, { id: kept.id }, kept.article, 1, sylo, 9)).toEqual({
      outcome: "answer",
      answer: { outcome: "done", page: kept, held: [], long: false },
    });
    expect(planPageWrite(r, { subject: { name: "ANA", kind: "person" } }, "Ana draws.[^n1]", 1, sylo, 9)).toMatchObject({
      outcome: "write",
      made: false,
      page: { id: kept.id, version: 2, article: "Ana draws.[^n1]", at: 9 },
    });
  });

  it("refuses a page past the most a store keeps, and still writes a page that is kept", () => {
    const kept = pageOf();
    const r = room({ pages: [kept], count: MAX_PAGES });
    expect(refusal(() => planPageWrite(r, { subject: tom }, "Tom.[^n4]", 0, sylo, 1))).toEqual({ code: "pages_full" });
    expect(planPageWrite(r, { id: kept.id }, "Ana draws.[^n1]", 1, sylo, 2)).toMatchObject({ outcome: "write" });
  });

  it("keeps a write held to a pin even when the article comes out the same, so the count holds it", () => {
    const kept = pageOf({ pins: ["lead"] });
    const plan = planPageWrite(room({ pages: [kept] }), { id: kept.id }, "Ana paints.[^n1]", 1, sylo, 2);
    expect(plan).toMatchObject({
      outcome: "write",
      page: { article: kept.article, version: 2, conflicts: 1 },
      answer: { held: [{ kind: "section", key: "" }] },
    });
  });

  it("removes a pinned page only on the person's word", () => {
    const pinned = pageOf({ pins: ["lead"] });
    const r = room({ pages: [pinned] });
    expect(refusal(() => planPageRemoval(r, pinned.id, 1, sylo))).toEqual({ code: "pinned" });
    expect(planPageRemoval(r, pinned.id, 1, inTurn)).toEqual({ outcome: "remove", page: pinned });
    expect(planPageRemoval(r, pinned.id, 1, you)).toEqual({ outcome: "remove", page: pinned });
    expect(planPageRemoval(r, pinned.id, 2, you)).toEqual({ outcome: "answer", answer: { outcome: "changed", page: pinned } });
    expect(planPageRemoval(r, "nopagenopagenopage0000", 1, you)).toEqual({ outcome: "answer", answer: { outcome: "gone" } });
    expect(planPageRemoval(room({ pages: [pageOf()] }), pinned.id, 1, sylo)).toMatchObject({ outcome: "remove" });
  });
});

describe("the forget cascade", () => {
  it("cuts what cites a forgotten note, takes the next version, and keeps who wrote the page", () => {
    const kept = pageOf({ article: "[fact role]: <Designer [^n1]>\n\nAna is a designer.[^n1] She lives in Porto.[^n3]", by: "you" });
    expect(forgetNotes(kept, new Set([1]), 7000)).toEqual({
      outcome: "kept",
      page: { ...kept, article: "She lives in Porto.[^n3]", version: 2, at: 7000 },
    });
    expect(forgetNotes(kept, new Set([2]), 7000)).toBeUndefined();
  });

  it("drops the pins of the claims it cut, keeps those that hold a claim away, and removes a page left with nothing and no pin", () => {
    const kept = pageOf({
      article: "[fact role]: <Designer [^n1]>\n\nAna is a designer.[^n1]\n\n## Work\n\nShe draws.[^n3]",
      pins: ["fact:role", "lead", "section:work", "fact:age"],
    });
    expect(forgetNotes(kept, new Set([1]), 2)).toMatchObject({ outcome: "kept", page: { pins: ["section:work", "fact:age"] } });
    expect(forgetNotes(kept, new Set([1, 3]), 2)).toMatchObject({ outcome: "kept", page: { article: "", pins: ["fact:age"] } });
    expect(forgetNotes({ ...kept, pins: ["lead"] }, new Set([1, 3]), 2)).toMatchObject({ outcome: "gone", page: { article: "", pins: [] } });
  });
});

describe("a page read back", () => {
  it("names each citation that leans on nothing kept now: a note gone, corrected since the page, off its subject; a message not there", () => {
    const notes: Record<number, Pick<Note, "by" | "about" | "changed">> = {
      1: { by: "sylo", about: [ana] },
      2: { by: "sylo", about: [ana], changed: 1000 },
      3: { by: "sylo", about: [ana], changed: 1001 },
      4: { by: "sylo", about: [tom] },
      5: { by: "sylo" },
    };
    const article = "A.[^n1] B.[^n2] C.[^n3] D.[^n4] E.[^n5] F.[^n9] G.[^t1] H.[^t2] I.[ ^N3 ]";
    const note = (id: number) => notes[id];
    const message = (seq: number) => seq === 1;
    expect([...unsourcedRefs(pageOf({ article, at: 1000 }), note, message)].sort()).toEqual(["n3", "n4", "n5", "n9", "t2"]);
    // The person's page: whom a note is about doesn't matter there.
    const yours = pageOf({ address: "person/you", title: "You", article, at: 1000 });
    expect([...unsourcedRefs(yours, note, message)].sort()).toEqual(["n3", "n9", "t2"]);
  });
});

describe("reading a kept page", () => {
  it("reads a payload whole or not at all", () => {
    const payload = { address: "person/ana", title: "Ana", article: "Ana.[^n1]", by: "sylo", at: 1, pins: ["lead"], conflicts: 2 };
    expect(readPage(payload, "id", 3)).toEqual({ id: "id", version: 3, ...payload });
    expect(readPage({ ...payload, address: "person/you", title: "You" }, "id", 3)).toMatchObject({ title: "You" });
    for (const broken of [
      { address: "nobody/ana" },
      { title: "" },
      { title: "Two\nlines" },
      { address: "person/you" },
      { by: "robot" },
      { pins: [1] },
      { pins: "lead" },
      { conflicts: -1 },
      { article: 3 },
    ]) {
      expect(readPage({ ...payload, ...broken }, "id", 3)).toBeUndefined();
    }
  });
});

describe("web sources", () => {
  const sickKids: NoteSubject = { name: "SickKids Hospital", kind: "place" };
  const notes = { 1: { by: "sylo" as const, about: [sickKids] }, 2: { by: "sylo" as const, about: [ana] } };
  const UrlOne = "https://www.sickkids.ca/en/about/";
  const UrlTwo = "https://en.wikipedia.org/wiki/The_Hospital_for_Sick_Children";
  const source = (ref: string, url: string): string => `[web ${ref}]: <${url}> "About | site.example | 2026-10-19"`;
  const lines = (...text: string[]): string => text.join("\n");
  const About = lines(
    source("w1", UrlOne),
    source("w2", UrlTwo),
    "",
    "SickKids Hospital is where Maya was treated.[^n1]",
    "",
    "## About",
    "",
    "It is a paediatric hospital in Toronto.[^w1] It opened in 1875.[^w2]",
  );

  /** The gate on a page at `address` titled `title`, for `writer` with the addresses it read. */
  function on(address: string, title: string, article: string, writer: PageWriter, current?: Pick<Page, "article" | "pins">) {
    const r = room({ notes: address === "person/you" ? { 1: { by: "you" } } : notes });
    return gatePageWrite({
      article,
      writer: {
        by: writer.by,
        ownersTurn: writer.ownersTurn === true,
        ...(writer.aboutAsked === undefined ? {} : { aboutAsked: writer.aboutAsked }),
        ...(writer.web === undefined ? {} : { web: writer.web }),
      },
      page: { address, title },
      current,
      note: r.note,
      message: r.message,
      keeping: r.keeping(),
    });
  }
  // the page's About is the person's to ask for: it is written in their own turn, as theirs
  const reader: PageWriter = { outside: false, by: "sylo", ownersTurn: true, web: [UrlOne, UrlTwo] };
  const automated: PageWriter = { outside: false, by: "sylo", web: [UrlOne, UrlTwo] };
  const place = (article: string, writer: PageWriter = reader, current?: Pick<Page, "article" | "pins">) =>
    on("place/sickkids-hospital", "SickKids Hospital", article, writer, current);

  it("takes a web source cited in the About section of a public page, by your Sylo when it read the address", () => {
    expect(place(About).article).toBe(About);
  });

  it("takes them on a place, an organisation, a work, an interest and a concept; never a person, a pet, a project, a decision, an event or the person", () => {
    for (const kind of ["place", "org", "work", "interest", "concept"]) {
      const subject = { name: "SickKids Hospital", kind } as NoteSubject;
      const r = room({ notes: { 1: { by: "sylo", about: [subject] } } });
      const gated = gatePageWrite({
        article: About,
        writer: { by: "sylo", ownersTurn: true, web: [UrlOne, UrlTwo] },
        page: { address: `${kind}/sickkids-hospital`, title: "SickKids Hospital" },
        note: r.note,
        message: r.message,
        keeping: r.keeping(),
      });
      expect(gated.article, kind).toBe(About);
    }
    for (const kind of ["person", "pet", "project", "decision", "event"]) {
      expect(
        refusal(() => on(`${kind}/sickkids-hospital`, "SickKids Hospital", About, reader)),
        kind,
      ).toMatchObject({ code: "citation_malformed", line: 8 });
    }
    const own = lines(source("w1", UrlOne), "", "You like hospitals.[^n1]", "", "## About", "", "It is big.[^w1]");
    expect(refusal(() => on("person/you", "You", own, { outside: false, by: "you" }))).toMatchObject({ code: "citation_malformed" });
  });

  it("takes a web citation in the About section alone: never the lead, another section, a row, or a block that also cites a note", () => {
    const inLead = lines(source("w1", UrlOne), "", "SickKids Hospital is a hospital.[^w1] Maya went.[^n1]");
    expect(refusal(() => place(inLead))).toMatchObject({ code: "citation_malformed", line: 3 });
    const elsewhere = lines(source("w1", UrlOne), "", "Maya went.[^n1]", "", "## Visits", "", "It is a hospital.[^w1]");
    expect(refusal(() => place(elsewhere))).toMatchObject({ code: "citation_malformed", line: 7 });
    const mixed = lines(source("w1", UrlOne), "", "Maya went.[^n1]", "", "## About", "", "It is where Maya went.[^w1][^n1]");
    expect(refusal(() => place(mixed))).toMatchObject({ code: "citation_malformed", line: 7 });
    const inRow = lines("[fact founded]: <1875 [^w1]>", source("w1", UrlOne), "", "Maya went.[^n1]");
    expect(refusal(() => place(inRow))).toMatchObject({ code: "citation_malformed", line: 1 });
    // the person is held to it too: web text never lands in a part of the page that is theirs
    expect(refusal(() => place(elsewhere, { outside: false, by: "you" }))).toMatchObject({ code: "citation_malformed", line: 7 });
  });

  it("refuses a web citation that names no source of the article, and a row that isn't https", () => {
    const unnamed = lines(source("w1", UrlOne), "", "Maya went.[^n1]", "", "## About", "", "It is a hospital.[^w1] It is old.[^w3]");
    expect(refusal(() => place(unnamed))).toMatchObject({ code: "citation_malformed", line: 7 });
    const http = lines(source("w1", "http://www.sickkids.ca/"), "", "Maya went.[^n1]", "", "## About", "", "It is a hospital.[^w1]");
    expect(refusal(() => place(http))).toMatchObject({ code: "article_unparsed", line: 1 });
  });

  it("refuses your Sylo's web text on a page with nothing of the person's, and lets the person keep it", () => {
    const alone = lines(source("w1", UrlOne), "", "## About", "", "It is a hospital.[^w1]");
    expect(refusal(() => place(alone, automated))).toMatchObject({ code: "citation_malformed", line: 5 });
    expect(place(alone, { outside: false, by: "you" }).article).toBe(alone);
  });

  it("refuses a web citation from a pass of its own, whatever it read: only the person, or your Sylo in their turn, brings the web in", () => {
    expect(refusal(() => place(About, automated))).toMatchObject({ code: "uncited", line: 1 });
    expect(refusal(() => place(About, { outside: false, by: "import", web: [UrlOne, UrlTwo] }))).toMatchObject({ code: "uncited" });
    expect(place(About, reader).article).toBe(About);
    expect(place(About, { outside: false, by: "sylo", aboutAsked: "place/sickkids-hospital", web: [UrlOne, UrlTwo] }).article).toBe(About);
    // an ask is for one page: it opens no other
    expect(refusal(() => place(About, { outside: false, by: "sylo", aboutAsked: "place/another-hospital", web: [UrlOne, UrlTwo] }))).toMatchObject({
      code: "uncited",
    });
    expect(refusal(() => place(About, { outside: false, by: "import", aboutAsked: "place/sickkids-hospital", web: [UrlOne, UrlTwo] }))).toMatchObject({
      code: "uncited",
    });
    expect(place(About, { outside: false, by: "you" }).article).toBe(About);
  });

  it("takes from your Sylo or an import only what leans on an address it read for this write", () => {
    expect(refusal(() => place(About, { outside: false, by: "sylo" }))).toMatchObject({ code: "uncited", line: 1 });
    expect(refusal(() => place(About, { outside: false, by: "sylo", ownersTurn: true, web: [UrlOne] }))).toMatchObject({ code: "uncited", line: 2 });
    expect(refusal(() => place(About, { outside: false, by: "import" }))).toMatchObject({ code: "uncited" });
    expect(refusal(() => place(About, { outside: false, by: "sylo", ownersTurn: true }))).toMatchObject({ code: "uncited" });
    // a new sentence citing a source the page already had needs the address read for this write too
    const more = `${About} It has 600 beds.[^w1]`;
    expect(refusal(() => place(more, { outside: false, by: "sylo" }, { article: About, pins: [] }))).toMatchObject({ code: "uncited", line: 8 });
    // the person writes what they like within the rules above, and what was there stays for any writer
    expect(place(About, { outside: false, by: "you" }).article).toBe(About);
    const below = `${About}\n\n## Visits\n\nMaya stayed a week.[^n1]`;
    expect(place(below, { outside: false, by: "sylo" }, { article: About, pins: [] }).article).toBe(below);
  });

  it("holds a web title or sentence to a left-out topic as any word your Sylo adds", () => {
    const r = room({ notes, keeping: set({ leaveOut: ["paediatric"] }) });
    const run = () =>
      gatePageWrite({
        article: About,
        writer: { by: "sylo", ownersTurn: true, web: [UrlOne, UrlTwo] },
        page: { address: "place/sickkids-hospital", title: "SickKids Hospital" },
        note: r.note,
        message: r.message,
        keeping: r.keeping(),
      });
    expect(refusal(run)).toMatchObject({ code: "left_out" });
  });

  it("keeps a source a pinned About section cites when your Sylo writes the page again without it", () => {
    const rewrite = lines("SickKids Hospital is where Maya was treated twice.[^n1]");
    const gated = place(rewrite, { outside: false, by: "sylo" }, { article: About, pins: ["section:about"] });
    expect(gated.article).toBe(
      lines(
        source("w1", UrlOne),
        source("w2", UrlTwo),
        "",
        rewrite,
        "",
        "## About",
        "",
        "It is a paediatric hospital in Toronto.[^w1] It opened in 1875.[^w2]",
      ),
    );
    expect(gated.held).toEqual([{ kind: "section", key: "about" }]);
  });

  it("forgets the web with the page: forgetting every note it cites removes the About section and its sources", () => {
    const kept = pageOf({ address: "place/sickkids-hospital", title: "SickKids Hospital", article: About });
    expect(forgetNotes(kept, new Set([1]), 9000)).toMatchObject({ outcome: "gone", page: { article: "" } });
    // the person's own words left keep the About section with them
    const theirs = pageOf({ ...kept, article: `${About.replace("## About", "Maya loved the garden.\n\n## About")}` });
    const after = forgetNotes(theirs, new Set([1]), 9000);
    expect(after?.outcome).toBe("kept");
    expect(after?.page.article).toContain("[web w1]");
    expect(after?.page.article).not.toContain("[^n1]");
  });
});

describe("how much a page matters", () => {
  const faint = { by: "sylo" as const, importance: 0.2 };

  it("is the most for the person's own page and their Sylo's, whatever the facts they cite say", () => {
    for (const address of ["person/you", "concept/your-sylo"]) {
      const page = pageOf({ address, title: address === "person/you" ? "You" : "Your Sylo", article: "A lead.[^n1]" });
      expect(withImportance(page, (id) => (id === 1 ? faint : undefined)).importance).toBe(100);
      // with no fact kept at all
      expect(withImportance(page, () => undefined).importance).toBe(100);
    }
  });

  it("works every other page out from the facts it cites, as it always did", () => {
    const page = pageOf({ address: "person/ana", title: "Ana", article: "A lead.[^n1]" });
    expect(withImportance(page, () => faint).importance).toBe(20);
    expect(withImportance(page, () => undefined).importance).toBe(50);
  });

  it("leaves the person's own setting of their page as they set it", () => {
    const page = pageOf({ address: "person/you", title: "You", article: "A lead.[^n1]", importance: 30, importanceBy: "you" });
    expect(withImportance(page, () => undefined).importance).toBe(30);
  });
});

describe("the person setting how much a page matters", () => {
  it("is not the person writing it: the page keeps its author and its time, and your Sylo goes on keeping it up", () => {
    const written = pageOf({ address: "person/ana", title: "Ana", article: "A lead.[^n1]", by: "sylo", at: 1000, version: 3 });
    const weighed = importanceSet(written, 85);
    expect(weighed).toMatchObject({ by: "sylo", at: 1000, version: 4, importance: 85, importanceBy: "you", article: "A lead.[^n1]" });
    expect(isOurs(weighed)).toBe(true);
  });

  it("leaves a page the person wrote theirs", () => {
    expect(isOurs(importanceSet(pageOf({ by: "you" }), 20))).toBe(false);
  });
});
