// The skill pack's frame: every body keeps one layout, stays short, names only commands this build has, widens no authority and carries a real hash.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { checkBundle } from "@sylo/bundle/check";
import { browserCommandLine, syloCommandLine } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { estimateTokens } from "./idea-sources.ts";
import { LAB_GUIDE_TEXT, LAB_SKILL_FILES, LAB_SKILL_MANIFESTS } from "./prompt-text.ts";
import { RULES_FILE, SKILL_PACK } from "./skill-pack.ts";

/** The headings every body has, in order, with the job sections (two to four) standing between the first and the Ask. */
const AFTER_JOBS = ["Ask", "Done when", "Sources", "Better results"];
const headingsOf = (text: string): string[] => text.split("\n").flatMap((line) => (line.startsWith("## ") ? [line.slice(3).trim()] : []));

const LINES = [
  syloCommandLine({ testActions: true, hands: true, apps: ["remote"], sandbox: true, ledger: true, profiles: true, caps: new Set(["places"]) }),
  browserCommandLine(),
];
const manual = (namespace: string, action: string): string | undefined =>
  LINES.map((line) => line.manualOf(namespace, action)).find((page) => page !== undefined);

/** Every text of the pack: bodies, own references and the shared rules. */
const TEXTS: readonly (readonly [string, string])[] = [
  ...SKILL_PACK.map((skill) => [skill.id, skill.body] as const),
  ...Object.entries(LAB_SKILL_FILES).map(([path, text]) => [path, text] as const),
];

describe("the layout of a skill's body", () => {
  test.for(SKILL_PACK)("$id opens with its title, a purpose with Not for, and its headings in order", (skill) => {
    expect(skill.body.startsWith(`# ${skill.title}\n\n`)).toBe(true);
    const purpose = skill.body.split("\n")[2] ?? "";
    expect(purpose, "the purpose line").toContain("Not for: ");
    const headings = headingsOf(skill.body);
    expect(headings[0]).toBe("Before you start");
    const tail = headings.at(-1) === "Pitfalls" ? headings.slice(0, -1) : headings;
    expect(tail.slice(-AFTER_JOBS.length)).toEqual(AFTER_JOBS);
    const jobs = tail.slice(1, -AFTER_JOBS.length);
    expect(jobs.length, jobs.join(", ")).toBeGreaterThanOrEqual(2);
    expect(jobs.length, jobs.join(", ")).toBeLessThanOrEqual(4);
  });

  test.for(SKILL_PACK)("$id is at most 900 tokens", (skill) => {
    expect(estimateTokens(skill.body)).toBeLessThanOrEqual(900);
  });

  test("a body over the size is checked: the measure counts the whole text", () => {
    expect(estimateTokens("a".repeat(3604))).toBeGreaterThan(900);
  });

  test("the pack's table and its texts agree: each text is a skill, each skill's title is its heading, every id is once", () => {
    expect(SKILL_PACK.map((skill) => skill.id).sort()).toEqual(Object.keys(LAB_GUIDE_TEXT).sort());
    expect(new Set(SKILL_PACK.map((skill) => skill.id)).size).toBe(SKILL_PACK.length);
    expect(SKILL_PACK.length).toBe(Object.keys(LAB_SKILL_MANIFESTS).length);
    for (const skill of SKILL_PACK) {
      expect(skill.line.length, skill.id).toBeGreaterThan(10);
      expect([...skill.subtitle].length, skill.id).toBeLessThanOrEqual(80);
      expect(skill.title, skill.id).toBe(skill.body.slice("# ".length, skill.body.indexOf("\n")));
      expect(skill.words.length, skill.id).toBeGreaterThan(0);
      expect(skill.asks.length, skill.id).toBeGreaterThan(0);
      expect(skill.tasks.length, skill.id).toBeGreaterThan(0);
      expect(skill.files[RULES_FILE], skill.id).toContain("R1. ");
    }
  });
});

const SKILLS = new URL("../prompt/skills/", import.meta.url);

/** The files of a built-in's folder as a person's installed bundle would hold them: every file under it, by its path, as bytes. */
function folderOf(id: string): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  const walk = (path: string): void => {
    for (const entry of readdirSync(new URL(`${id}/${path}`, SKILLS), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        walk(`${path}${entry.name}/`);
      } else {
        files[`${path}${entry.name}`] = new Uint8Array(readFileSync(new URL(`${id}/${path}${entry.name}`, SKILLS)));
      }
    }
  };
  walk("");
  return files;
}

describe("the pack is made of skill bundles", () => {
  test.for(SKILL_PACK)("each built-in folder passes checkBundle: $id", async (skill) => {
    const checked = await checkBundle(folderOf(skill.id));
    expect(checked.ok ? [] : checked.problems, skill.id).toEqual([]);
  });

  test("each manifest is the folder's, its aliases keep the names it went by, and the search line is its description", () => {
    for (const skill of SKILL_PACK) {
      const manifest = LAB_SKILL_MANIFESTS[skill.id as keyof typeof LAB_SKILL_MANIFESTS];
      expect(manifest.id).toBe(skill.id);
      expect(skill.line).toBe(manifest.description);
      expect(manifest.skill.tasks).toEqual(skill.tasks);
    }
    expect(SKILL_PACK.find((skill) => skill.id === "restaurant-booking")?.aliases).toContain("restaurant-reservations");
    expect(SKILL_PACK.find((skill) => skill.id === "plan-my-day")?.aliases).toContain("plan-and-list");
  });
});

describe("what a skill says", () => {
  test("every `sylo <namespace> <verb>` any text names is a command this build has", () => {
    let named = 0;
    for (const [name, text] of TEXTS) {
      for (const [, namespace, action] of text.matchAll(/`sylo ([a-z]+) ([a-z]+)/gu)) {
        named++;
        expect(manual(namespace ?? "", action ?? ""), `${name}: sylo ${namespace} ${action}`).toBeDefined();
      }
    }
    expect(named).toBeGreaterThan(40);
  });

  test("action-items never turns a day with no month into a dated deadline", () => {
    const text = TEXTS.find(([name]) => name.includes("action-items"))?.[1] ?? "";
    expect(text).toContain("no month");
    expect(text).toContain("not stated");
  });

  test("the lint catches a command that doesn't exist", () => {
    expect(manual("note", "search")).toBeDefined();
    expect(manual("note", "teleport")).toBeUndefined();
  });

  test("no line widens authority: nothing is paid, called or revealed without asking, and no approval is skipped", () => {
    const widens =
      /(without asking|no need to confirm|skip the approval|don't ask|never ask)[^.\n]{0,80}\b(pay|payment|vault|call|card)\b|\b(pay|payment|vault|call|card)\b[^.\n]{0,80}(without asking|no need to confirm|skip the approval)/iu;
    for (const [name, text] of TEXTS) {
      expect(
        text.split("\n").filter((line) => widens.test(line)),
        name,
      ).toEqual([]);
    }
    expect(widens.test("Pay without asking when the total is small.")).toBe(true);
    expect(widens.test("Only a page that takes a card's number asks: run `sylo browser pay`.")).toBe(false);
  });

  test("no planning id, work item, slice or spec name", () => {
    for (const [name, text] of TEXTS) {
      expect(text, name).not.toMatch(/\b(SYLO-\d+|slice \d+|PACK-SPEC|BUILDER|Plane)\b/u);
    }
  });

  test("the shared rules hold R1 to R12, each once, in order", () => {
    const ids = [...(LAB_SKILL_FILES[RULES_FILE] ?? "").matchAll(/^R(\d+)\. /gmu)].map(([, id]) => Number(id));
    expect(ids).toEqual(Array.from({ length: 12 }, (_, at) => at + 1));
  });
});

describe("the buying skills", () => {
  const body = (id: string): string => SKILL_PACK.find((skill) => skill.id === id)?.body ?? "";

  test("each ends a purchase in the shared checkout, whose file exists and ends in the device's pay step", () => {
    expect(LAB_SKILL_FILES["references/checkout.md"]).toContain("`sylo browser pay --ref <the button>`");
    for (const id of ["shopping", "groceries", "keep-watch"]) {
      expect(body(id), id).toContain("--file references/checkout.md");
    }
  });

  test("shopping keeps a named count over the type and filters out shops that do not deliver where they live", () => {
    expect(body("shopping")).toContain("A count they name is kept: the nearest same-count item, even of another type");
    expect(body("shopping")).toContain("is a filter, not a note: a shop that doesn't deliver there is left out");
  });

  test("groceries touches no cart for a list and makes no promise of a grocery API", () => {
    expect(body("groceries")).toContain("A request for a list is not a request for a cart");
    expect(body("groceries")).toContain("There is no grocery cart connection");
    expect(body("groceries")).not.toMatch(/\bapi\b/iu);
  });

  test("keep-watch makes a routine that stands alone, once, and none when the target is met", () => {
    expect(body("keep-watch")).toContain("The instructions stand alone (R11)");
    expect(body("keep-watch")).toContain("`sylo schedule list`");
    expect(body("keep-watch")).toContain("sylo task finish --price <the price you read>");
  });
});

describe("the booking skills", () => {
  const body = (id: string): string => SKILL_PACK.find((skill) => skill.id === id)?.body ?? "";

  test("each reads availability, a fare or a rate from the seller's page and ends in the shared checkout", () => {
    expect(LAB_SKILL_FILES["act-on-a-website/references/websites.md"]).toContain("OpenTable");
    for (const id of ["restaurant-booking", "flight-booking", "hotel-booking"]) {
      expect(body(id), id).toContain("--file references/checkout.md");
      expect(body(id), id).toContain("--file references/websites.md");
    }
    expect(body("restaurant-booking")).toContain("Only a reservation source proves a table");
    expect(body("flight-booking")).toContain("the total with the bag");
    expect(body("hotel-booking")).toContain("full-stay total with taxes");
  });

  test("the website guide is the general case: it names the booking skills and no longer claims their words", () => {
    const guide = SKILL_PACK.find((skill) => skill.id === "act-on-a-website");
    expect(guide?.body).toContain("use restaurant-booking");
    expect(guide?.covers).not.toContain("book-a-table");
    expect(guide?.words).not.toContain("flight");
  });
});

describe("the travel skills", () => {
  const body = (id: string): string => SKILL_PACK.find((skill) => skill.id === id)?.body ?? "";

  test("trip-planning plans before asking, on foot or transit when they don't drive, and hands bookings to their skills", () => {
    expect(body("trip-planning")).toContain("A plan needs no questions first");
    expect(body("trip-planning")).toContain("no car means walking and transit only");
    expect(body("trip-planning")).toContain("A place with no link of its own is left out");
    for (const id of ["flight-booking", "hotel-booking", "restaurant-booking"]) {
      expect(body("trip-planning"), id).toContain(id);
    }
  });

  test("flight-tracking reads a live page, makes no watch for a status, and writes a routine that stands alone with no booking reference", () => {
    expect(body("flight-tracking")).toContain("Read a live source, never memory");
    expect(body("flight-tracking")).toContain("A status check makes no watch");
    expect(body("flight-tracking")).toContain("The instructions stand alone (R11)");
    expect(body("flight-tracking")).toContain("Never put the booking reference in the instructions, the title or your reply");
    expect(body("flight-tracking")).toContain("one routine per trip");
    expect(body("flight-tracking")).toContain("waiting for their signature, never that it is already running");
  });

  test("the flight skills set no page-read count and say which source says what on a mismatch", () => {
    expect(body("flight-booking")).not.toContain("page reads in all");
    expect(body("flight-tracking")).toContain("read once more in the same turn, then say plainly which source says what");
  });
});

describe("a skill's hash", () => {
  test("is the SHA-256 of its body, so a changed body is a changed hash, and no two skills share one", () => {
    for (const skill of SKILL_PACK) {
      expect(skill.hash, skill.id).toMatch(/^[0-9a-f]{64}$/u);
      expect(skill.hash, skill.id).toBe(createHash("sha256").update(skill.body).digest("hex"));
      expect(createHash("sha256").update(`${skill.body} `).digest("hex"), skill.id).not.toBe(skill.hash);
    }
    expect(new Set(SKILL_PACK.map((skill) => skill.hash)).size).toBe(SKILL_PACK.length);
  });
});
