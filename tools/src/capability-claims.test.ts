import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Text the model reads, and copy the person reads, must not tell your Sylo what it cannot do when it can, nor that every send waits for a tap
// (docs/specs/commands/v1.md, rules 37 and 72: from 1.260 only a payment, a call and an action shown first wait for the person). The words
// that say what a Sylo can do are made by code from the person's own command line (`CAN`, `canDo`); a stale sentence anywhere else was the
// reason a Sylo once told its owner it could not buy, call or touch contacts. This reads every such sentence in the shipped text and fails on a
// denial, so a stale claim cannot come back by a reword, a copy or a revert.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Where each kind of text lives. Store-build text keeps every card, so the "a send waits" check does not apply to it. */
interface Piece {
  readonly file: string;
  readonly sentence: string;
}

const TRACKED = (...paths: string[]): string[] =>
  execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter((name) => name !== "");

// Tests, fixtures, fakes and snapshots hold sample words, not what ships.
const NOT_SHIPPED =
  /(\.test\.tsx?$|\.live\.|\.fixtures?\.|\.testing\.|\.guard\.|(^|\/)fake-|(^|\/)(__snapshots__|__fixtures__|fixtures|test-support|testing)\/|\.d\.ts$)/;

/** Whole sentences: split at sentence ends and line breaks, white space made single. */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((each) => each.replace(/\s+/gu, " ").trim())
    .filter((each) => each !== "");
}

/** The string, template and JSX text literals of a source file; never its comments. A template's holes read as ` _ `. */
function literalsOf(source: string, file: string): string[] {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      found.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      found.push([node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" _ "));
      node.templateSpans.forEach((span) => {
        visit(span.expression);
      });
      return;
    } else if (ts.isJsxText(node)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const ABILITY = ["buy", "pay", "purchase", "call", "phone", "text", "contacts", "sign in", "log in"].join("|");
const DENIES = ["can['’]t", "cannot", "can not", "won['’]t", "will not", "don['’]t", "do not", "are not able to", "have no way to", "never"].join("|");

/** What a sentence must not say. Each check names the claim, so a failure says what to fix. */
const CLAIMS: readonly { readonly name: string; readonly test: RegExp; readonly withNext?: true }[] = [
  {
    name: "Sylo or the model denied an ability the command line states (buy, pay, call, text, contacts, sign in)",
    test: new RegExp(String.raw`\b(?:I|you|Sylo|your Sylo)\s+(?:${DENIES})\s+(?:\S+\s+){0,4}?(?:${ABILITY})\b`, "iu"),
  },
  {
    name: "a limit said as 'not yet' beside contacts, buying or calls",
    test: /\bnot yet\b.*\b(?:contacts|buy|buying|calls?|phone)\b|\b(?:contacts|buy|buying|calls?|phone)\b.*\bnot yet\b/iu,
    withNext: true,
  },
  {
    name: "a send said to wait for a tap or a yes",
    test: /\bsends?\b.*\bwaits? for (?:their|your) (?:tap|yes|OK)\b|\bsends, pays\b.*\bneeds? (?:their|your) yes\b|\bnothing is sent\b.*\bwithout (?:their|your) (?:tap|yes|OK)\b/iu,
  },
];

/** The claims a sentence makes that it should not, by name. Two sentences are read as one for "not yet", which often stands alone. */
function falseClaims(sentence: string, next = ""): string[] {
  const hits: string[] = [];
  for (const claim of CLAIMS) {
    if (claim.test.test(sentence) || (claim.withNext === true && /^not yet\b/iu.test(sentence) && claim.test.test(`${sentence} ${next}`))) {
      hits.push(claim.name);
    }
  }
  return hits;
}

/**
 * Sentences that match a claim and are true, each with the reason. A sentence is excused when it contains an entry (white space made single); keep
 * the list short and review every entry. A test below fails when an entry no longer occurs, so this list cannot outlive the sentence it excuses.
 */
const ALLOWED: ReadonlyMap<string, string> = new Map<string, string>([
  [
    "Sylo can\u2019t text numbers in that country yet.",
    "true: it is the sign-in code by text message, which some countries do not receive; it is no claim about Sylo texting people",
  ],
  ["You can\u2019t request it from the phone apps.", "true: it is about asking another service for an export, which its phone apps do not offer"],
  ["so I can\u2019t call the day clear.", "true: 'call' is the idiom for judging the day, not a phone call"],
  [
    "A 20% APR on \u00a31,000 costs you about \u00a3200 over a year if you don\u2019t pay it down.",
    "true: a loan example in a sample chat, where 'you' is the person owing money",
  ],
  // Draft-only promises: a draft goes to no one, and a send goes only on the person's own say (rule 72), so these hold. Worth a reword to 'nothing goes until you say'.
  ["Nothing is sent without your yes.", "true for drafts as the starter idea words it: a send goes only when the person's own words ask for it (rule 72)"],
  ["Nothing is sent without your OK.", "true: a morning brief is read by the person, and a send to others goes only on their own words (rule 72)"],
]);

function read(file: string): string {
  return readFileSync(`${ROOT}${file}`, "utf8");
}

/** Every sentence of the shipped text, with where it came from. */
function corpus(): Piece[] {
  const pieces: Piece[] = [];
  const add = (file: string, text: string): void => {
    sentences(text).forEach((sentence) => {
      pieces.push({ file, sentence });
    });
  };
  for (const file of TRACKED("packages/loop/prompt").filter((name) => name.endsWith(".md"))) {
    add(file, read(file));
  }
  const sources = [
    ...TRACKED("packages/loop/src", "packages/cli/src", "apps/edge/src").filter((name) => /\.ts$/u.test(name)),
    ...TRACKED("apps/app/src").filter((name) => /\.tsx?$/u.test(name)),
  ].filter((name) => !NOT_SHIPPED.test(name));
  for (const file of sources) {
    literalsOf(read(file), file).forEach((text) => {
      add(file, text);
    });
  }
  return pieces;
}

interface Guide {
  readonly ABOUT_TOPIC_NAMES: readonly string[];
  readonly aboutTopic: (name: string, offered: unknown) => string;
  readonly canDo?: (offered: unknown) => string;
  readonly canSay?: (offered: unknown) => string;
  readonly limitsSay?: (offered: unknown) => string;
  readonly abilitySay?: (ability: string, offered: unknown) => string;
  readonly abilityOffered?: (ability: string, offered: unknown) => boolean;
  readonly ABILITY_TELLS?: readonly string[];
}
const guide = (await import(new URL("../../packages/cli/src/about.ts", import.meta.url).href)) as Guide;
const { syloCommandLine, ADDABLE } = (await import(new URL("../../packages/cli/src/namespaces/catalog.ts", import.meta.url).href)) as {
  syloCommandLine: (options: Record<string, unknown>) => { offered: () => { actions: ReadonlySet<string>; hubApps: readonly string[] } };
  ADDABLE: readonly { app: string }[];
};
const FULL_OFFER = {
  ...syloCommandLine({ testActions: true, hands: true, sandbox: true, ledger: true, apps: ADDABLE.map((each) => each.app) }).offered(),
  hubApps: ["Meeting notes", "Recipe box"],
};
const EMPTY_OFFER = { actions: new Set<string>(), hubApps: [] as string[] };

/** The guide as a person reads it, for a full and an empty offer, with the overview and its summary when the module has them. */
function rendered(): Piece[] {
  const pieces: Piece[] = [];
  for (const [label, offered] of [
    ["full", FULL_OFFER],
    ["empty", EMPTY_OFFER],
  ] as const) {
    for (const name of guide.ABOUT_TOPIC_NAMES) {
      sentences(guide.aboutTopic(name, offered)).forEach((sentence) => {
        pieces.push({ file: `about guide: ${name} (${label} offer)`, sentence });
      });
    }
    // each ability's own yes, for the abilities the line offers, and the limits: the words code writes for `sylo about show --tell`
    const abilities = (guide.ABILITY_TELLS ?? [])
      .filter((ability) => guide.abilityOffered?.(ability, offered) === true)
      .map((ability) => guide.abilitySay?.(ability, offered));
    for (const words of [guide.canDo?.(offered), guide.canSay?.(offered), guide.limitsSay?.(offered), ...abilities]) {
      if (words !== undefined) {
        sentences(words).forEach((sentence) => {
          pieces.push({ file: `what I can do (${label} offer)`, sentence });
        });
      }
    }
  }
  return pieces;
}

const PERSONA_FILES = ["packages/loop/prompt/core.md"] as const;
const PRIVACY_AS_LIMIT = /stays private|keeps? [^.]*private|won['’]t share|never share/iu;
const firstParagraph = (text: string): string => text.split(/\n\s*\n/u)[0] ?? "";

const norm = (sentence: string): string => sentence.replace(/\s+/gu, " ").trim();

/** Each failing sentence as `file: sentence (claim)`; the next sentence of the same file is read with it. */
function failures(pieces: readonly Piece[]): string[] {
  return pieces.flatMap((piece, index) => {
    const text = norm(piece.sentence);
    if ([...ALLOWED.keys()].some((entry) => text.includes(entry))) {
      return [];
    }
    const next = pieces[index + 1]?.file === piece.file ? (pieces[index + 1]?.sentence ?? "") : "";
    return falseClaims(piece.sentence, next).map((claim) => `${piece.file}: "${piece.sentence}" (${claim})`);
  });
}

describe("capability claims in shipped text", () => {
  const all = [...corpus(), ...rendered()];

  it("reads the prompts, the source text and the rendered guide", () => {
    const files = new Set(all.map((piece) => piece.file));
    expect(files.has("packages/loop/prompt/core.md")).toBe(true);
    expect(files.has("packages/loop/src/idea-choose.ts")).toBe(true);
    expect(files.has("packages/cli/src/about.ts")).toBe(true);
    expect([...files].some((file) => file.startsWith("apps/app/src/"))).toBe(true);
    expect([...files].some((file) => file.startsWith("apps/edge/src/"))).toBe(true);
    expect(files.has("about guide: sylo (full offer)")).toBe(true);
    expect(all.length).toBeGreaterThan(1000);
  });

  it("does not deny an ability your Sylo has, nor say a send waits for a tap", () => {
    expect(failures(all)).toEqual([]);
  });

  it("renders the ability and limits words for every offer, so a denial in them fails above", () => {
    const files = new Set(all.map((piece) => piece.file));
    expect(files.has("what I can do (full offer)")).toBe(true);
    expect(guide.ABILITY_TELLS).toEqual(["buying", "sign-ins", "contacts", "calls"]);
    const said = all.filter((piece) => piece.file.startsWith("what I can do (")).map((piece) => piece.sentence);
    expect(said).toContain("Not much: I do what you ask, except what's unlawful or hurts anyone.");
    expect(said.some((sentence) => sentence.startsWith("Yes, I phone businesses for you"))).toBe(true);
    expect(said.some((sentence) => sentence.startsWith("Yes, I sign in to sites for you"))).toBe(true);
  });

  // A prompt's first paragraph is what the model restates as a limit when it answers "what won't you do" from memory instead of from `sylo about show`.
  // Sylo emails, books, fills forms and calls with the person's details whenever they ask, so "what's theirs stays private" read as a limit is false.
  it("leaves 'stays private', 'keeps ... private' and 'won't/never share' out of the first paragraph of the lab conversation cores", () => {
    for (const file of PERSONA_FILES) {
      expect(firstParagraph(read(file)), file).not.toMatch(PRIVACY_AS_LIMIT);
    }
  });

  it("allows only sentences that still exist", () => {
    const present = all.map((piece) => norm(piece.sentence));
    expect([...ALLOWED.keys()].filter((entry) => !present.some((sentence) => sentence.includes(entry)))).toEqual([]);
  });

  it("does not read comments, only the literals of code", () => {
    const source = ["// You cannot call or text anyone.", "/* I can't buy */", 'const a = "fine";', "const b = `I $" + '{"x"} ok`;'].join("\n");
    expect(literalsOf(source, "x.ts")).toEqual(["fine", "I  _  ok", "x"]);
  });
});

// Each stale claim this test was made for, as it stood: the matcher must catch it, so putting one back fails the test above.
describe("the matcher catches each claim it was made for", () => {
  const old: readonly { readonly where: string; readonly text: string; readonly claim: RegExp }[] = [
    {
      where: "idea-choose.ts (the ideas prompt)",
      text: "You cannot call or text anyone, use a calendar, pay or buy.",
      claim: /denied an ability/u,
    },
    {
      where: "lab/core.md",
      text: "A send to other people or a payment waits for their tap on their device, which the command asks for itself: never ask first.",
      claim: /send said to wait/u,
    },
    {
      where: "about.ts, the sylo topic",
      text: "Anything that sends, pays or signs needs your yes on your device: nothing I write can give it.",
      claim: /send said to wait/u,
    },
    {
      where: "about.ts, the connectors topic",
      text: "Nothing is sent or added without your yes.",
      claim: /send said to wait/u,
    },
    {
      where: "the old overview line",
      text: "Not yet: contacts, buying things, phone calls, or anything outside what I just listed.",
      claim: /not yet/u,
    },
    {
      where: "the old overview line, two sentences",
      text: "Not yet. Contacts and buying are not something I do.",
      claim: /not yet/u,
    },
  ];
  for (const each of old) {
    it(`catches ${each.where}`, () => {
      const hits = sentences(each.text).flatMap((sentence, index, list) => falseClaims(sentence, list[index + 1] ?? ""));
      expect(hits.some((hit) => each.claim.test(hit))).toBe(true);
    });
  }

  // the old first line of each core, put back into the real file: the test above fails on it
  for (const [file, now, was] of [
    ["packages/loop/prompt/core.md", "use what's theirs only for them.", "what's theirs stays private, used only for them."],
  ] as const) {
    it(`catches the old privacy line of ${file}`, () => {
      const text = read(file);
      expect(text).toContain(now);
      expect(firstParagraph(text.replace(now, was))).toMatch(PRIVACY_AS_LIMIT);
    });
  }

  it("does not catch the new privacy lines", () => {
    for (const text of ["Be proactive, never intrusive: use what's theirs only for them."]) {
      expect(text).not.toMatch(PRIVACY_AS_LIMIT);
    }
  });

  it("does not flag what is true", () => {
    for (const sentence of [
      "I buy things for you, sign in to sites for you and make calls for you.",
      "A payment needs your yes on your device, and nothing I write can give it.",
      "I never see your passwords, codes or card numbers.",
      "I send and add what you ask; an email you want to see first, or didn't word yourself, waits for you on a card.",
      "What needs their tap, such as a payment, the command asks for itself: never ask first.",
    ]) {
      expect(falseClaims(sentence), sentence).toEqual([]);
    }
  });
});
