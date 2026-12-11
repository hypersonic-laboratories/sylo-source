import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import { CommandLine } from "../command-line.ts";
import type { NewRun } from "../context.ts";
import type { FollowedSkill, SkillHit, SkillInspection, SkillRead, Skills } from "../skills.ts";
import { HELP_LINE } from "../skills.ts";
import { ALL_COMMAND_CAPS, syloNamespaces } from "./catalog.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";
import { ADVICE_LINE, guideHeader, inspectHeader, inspectText, NO_MATCH_LINE, OPEN_LINE, RESTRICTION_LINE, readHeader, usesText } from "./skill.ts";

const FLIGHT: SkillRead = {
  id: "book-a-flight",
  hash: "b".repeat(64),
  title: "Book a flight",
  uses: ["web search", "web read", "browser open"],
  sites: ["example-flights.test"],
  reviewed: "2026-10-24",
  files: [{ name: "references/fares.md", about: "Fare names" }],
  body: "Compare two sites. Stop at the review page.",
};

const INSPECTED: SkillInspection = {
  id: FLIGHT.id,
  kind: "skill",
  version: 3,
  title: FLIGHT.title,
  subtitle: "Compare fares and stop at the review page",
  description: "Compares fares.",
  reviewed: FLIGHT.reviewed,
  body: FLIGHT.body,
  hash: FLIGHT.hash,
  uses: FLIGHT.uses,
  sites: FLIGHT.sites,
  needs: ["browser"],
  files: [{ name: "references/fares.md", about: "Fare names", hash: "c".repeat(64), text: "Basic, Main, First" }],
  abilities: [],
  reaches: [],
  never: [],
  works: [],
};

const HIT: SkillHit = {
  id: FLIGHT.id,
  title: FLIGHT.title,
  subtitle: "Compare fares and stop at the review page",
  uses: FLIGHT.uses,
  needs: ["Their browser"],
};

/** Skills that answer from one fixed skill and keep what they were asked. */
function fakeSkills(
  options: { readonly matched?: boolean; readonly follows?: FollowedSkill; readonly sites?: readonly string[] } = {},
): Skills & { readonly queries: string[]; readonly saved: [string, boolean][] } {
  const queries: string[] = [];
  const saved: [string, boolean][] = [];
  let following: FollowedSkill | undefined = options.follows;
  return {
    queries,
    saved,
    search: async (query) => {
      queries.push(query);
      return { hits: query === "nothing" ? [] : [HIT], matched: options.matched ?? true };
    },
    read: async (id) => {
      if (id !== FLIGHT.id) {
        throw new CommandError({ code: "not_found", message: "No skill has that id." });
      }
      const read = options.sites === undefined ? FLIGHT : { ...FLIGHT, sites: options.sites };
      following = read;
      return read;
    },
    readFile: async (id, name) => ({ id, name, about: "Fare names", text: "Basic, Main, First" }),
    inspect: async (id) => {
      if (id !== FLIGHT.id) {
        throw new CommandError({ code: "not_found", message: "No skill has that id." });
      }
      return INSPECTED;
    },
    save: async (id, off) => {
      saved.push([id, off]);
      return { saved: !off };
    },
    following: () => following,
  };
}

describe("sylo skill search", () => {
  test("lists a skill with what it uses and needs", async () => {
    const skills = fakeSkills();
    const run = session({ skills });
    expect(await run.run('sylo skill search --query "book a flight"')).toBe(
      "book-a-flight: Compare fares and stop at the review page. uses: web search, read; browser open. needs: Their browser.\nRead the one that fits: sylo skill read <id>.",
    );
    expect(skills.queries).toEqual(["book a flight"]);
  });

  test("says so when no skill held the words", async () => {
    const run = session({ skills: fakeSkills({ matched: false }) });
    expect(await run.run('sylo skill search --query "xyzzy"')).toMatch(new RegExp(`^${NO_MATCH_LINE}\nbook-a-flight`, "u"));
  });

  test("says there are none when the index is empty", async () => {
    expect(await session({ skills: fakeSkills() }).run('sylo skill search --query "nothing"')).toBe("No skills yet.");
  });

  test("is refused where the host has no skills", async () => {
    expect(await session().run('sylo skill search --query "flight"')).toContain("Skills can't be reached from here.");
  });
});

describe("sylo skill read", () => {
  test("leaves out the sites line of a skill that names none, rather than printing none", async () => {
    const text = await session({ skills: fakeSkills({ sites: [] }) }).run("sylo skill read --name book-a-flight");
    expect(text).not.toContain("Sites it is for");
    expect(text.split("\n").slice(0, 3)).toEqual([
      readHeader("book-a-flight", "2026-10-24"),
      "Uses: web search, web read, browser open.",
      "Files: references/fares.md.",
    ]);
  });

  test("prints the reviewed header, uses, sites, files, the restriction and the body, then the live help of each command it uses", async () => {
    const run = session({ skills: fakeSkills() });
    const text = await run.run("sylo skill read --name book-a-flight");
    expect(text.split("\n").slice(0, 7)).toEqual([
      readHeader("book-a-flight", "2026-10-24"),
      "Uses: web search, web read, browser open.",
      "Sites it is for: example-flights.test.",
      "Files: references/fares.md.",
      RESTRICTION_LINE,
      "",
      "Compare two sites. Stop at the review page.",
    ]);
    // After the body: our one line, then each command's page exactly as `sylo help <namespace> <action>` prints it, in the order the skill lists them
    // (`browser open` is not in this catalogue, so it adds nothing).
    const pages = ["web search", "web read"].map((name) => COMMAND_LINE.manualOf(...(name.split(" ") as [string, string])));
    expect(pages.every((page) => page !== undefined)).toBe(true);
    expect(text.split("\n").slice(7).join("\n")).toBe(`\n${[HELP_LINE, ...pages].join("\n\n")}`);
  });

  test("the help is the build's own: a skill's older words about a command are not in it, and a name the build lacks adds nothing", async () => {
    const stale: SkillRead = { ...FLIGHT, uses: ["web search", "hotels book"], body: "Add --repeat only daily. Then stop." };
    const run = session({ skills: { ...fakeSkills(), read: async () => stale } });
    const text = await run.run("sylo skill read --name book-a-flight");
    const [body, help] = text.split(`\n\n${HELP_LINE}\n\n`);
    expect(body).toContain("Add --repeat only daily.");
    expect(help).toBe(COMMAND_LINE.manualOf("web", "search"));
    expect(text).not.toContain("hotels book:");
  });

  test("whole pages only, and never past the limit: a body that leaves room for one page gets one", async () => {
    const page = COMMAND_LINE.manualOf("web", "search") as string;
    const big: SkillRead = { ...FLIGHT, uses: ["web search", "web read"], body: "x".repeat(19_000 - 400) };
    const run = session({ skills: { ...fakeSkills(), read: async () => big } });
    const text = await run.run("sylo skill read --name book-a-flight");
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(text).toContain(HELP_LINE);
    expect(text).toContain(page);
    expect(text).not.toContain(COMMAND_LINE.manualOf("web", "read") as string);
    const full: SkillRead = { ...FLIGHT, body: "x".repeat(19_990) };
    const none = await session({ skills: { ...fakeSkills(), read: async () => full } }).run("sylo skill read --name book-a-flight");
    expect(none).not.toContain(HELP_LINE);
  });

  test("says a skill holds the person's own turn to no command, where the host says it does not restrict", async () => {
    const run = session({ skills: { ...fakeSkills(), restricts: () => false } });
    const text = await run.run("sylo skill read --name book-a-flight");
    expect(text).toContain(OPEN_LINE);
    expect(text).not.toContain(RESTRICTION_LINE);
  });

  test("the restriction line names what stays open, task ask and task step among it", () => {
    expect(RESTRICTION_LINE).toContain("task ask and task step");
  });

  test("gives one further file", async () => {
    const run = session({ skills: fakeSkills() });
    expect(await run.run("sylo skill read --name book-a-flight --file references/fares.md")).toBe(
      "From the skill book-a-flight: references/fares.md.\n\nBasic, Main, First",
    );
  });

  test("an unknown id is not found", async () => {
    expect(await session({ skills: fakeSkills() }).run("sylo skill read --name nope")).toContain("No skill has that id.");
  });
});

/** Skills as a mode that lifts skill limits offers them: `advice` on every hit and read. */
function adviceSkills(advice: "guide" | "hub"): Skills {
  const skills = fakeSkills();
  return {
    ...skills,
    search: async (query, signal) => {
      const found = await skills.search(query, signal);
      return { ...found, hits: found.hits.map((hit) => ({ ...hit, advice })) };
    },
    read: async (id, signal) => ({ ...(await skills.read(id, signal)), advice }),
  };
}

describe("a skill read as advice, where a mode lifts skill limits", () => {
  test("a guide prints its own header and its text, with no uses, sites or restriction", async () => {
    const text = await session({ skills: adviceSkills("guide") }).run("sylo skill read --name book-a-flight");
    expect(text).toBe(`${guideHeader("book-a-flight")}\n\nCompare two sites. Stop at the review page.`);
    expect(text).not.toContain(RESTRICTION_LINE);
  });

  test("a Hub skill keeps the Hub's header and facts, and says it holds nothing in place of the restriction", async () => {
    const lines = (await session({ skills: adviceSkills("hub") }).run("sylo skill read --name book-a-flight")).split("\n");
    expect(lines[0]).toBe(readHeader("book-a-flight", "2026-10-24"));
    expect(lines).toContain(ADVICE_LINE);
    expect(lines).not.toContain(RESTRICTION_LINE);
  });

  test("a guide's line in a search says it holds nothing, in place of what it uses", async () => {
    const text = await session({ skills: adviceSkills("guide") }).run('sylo skill search --query "book a flight"');
    expect(text).toContain("book-a-flight: Compare fares and stop at the review page. A guide: advice that holds you to nothing.");
    expect(text).not.toContain("uses:");
  });
});

describe("sylo skill save", () => {
  test("saves and unsaves", async () => {
    const skills = fakeSkills();
    const run = session({ skills });
    expect(await run.run("sylo skill save --name book-a-flight")).toBe("Saved book-a-flight. It wins a close tie when you look for a skill.");
    expect(await run.run("sylo skill save --name book-a-flight --off")).toBe("Unsaved book-a-flight.");
    expect(skills.saved).toEqual([
      ["book-a-flight", false],
      ["book-a-flight", true],
    ]);
  });
});

describe("a task started by a run that follows a skill", () => {
  test("follows the same skill, by id and hash", async () => {
    const started: NewRun[] = [];
    const skills = fakeSkills({ follows: FLIGHT });
    const run = session({
      skills,
      runs: {
        start: async (request) => {
          started.push(request);
          return { id: "0b1c2d3e", title: request.title, status: "running", startedAt: 0, steps: 0 };
        },
        steer: async () => {
          throw new Error("unused");
        },
        cancel: async () => {
          throw new Error("unused");
        },
        peek: async () => [],
        ask: async () => undefined,
        step: async () => undefined,
        finish: async () => undefined,
      },
    });
    await run.run('sylo task start --title "Comparing fares" --brief "SFO to JFK, Friday."');
    expect(started).toHaveLength(1);
    expect(started[0]?.skill).toEqual({ id: "book-a-flight", hash: FLIGHT.hash });
  });
});

describe("usesText", () => {
  test("groups the commands by namespace in the order they are listed", () => {
    expect(usesText(["web search", "web read", "browser open", "browser observe"])).toBe("web search, read; browser open, observe");
  });
});

describe("sylo skill inspect", () => {
  test("leaves out the sites line of a skill that names none, rather than printing none", () => {
    expect(inspectText({ ...INSPECTED, sites: [] })).not.toContain("Sites it is for");
    expect(inspectText(INSPECTED)).toContain("Sites it is for: example-flights.test.");
  });

  test("gives a skill as data: facts, then the body and each further file in full", async () => {
    const run = session({ skills: fakeSkills() });
    const text = await run.run("sylo skill inspect --name book-a-flight");
    expect(text.split("\n")[0]).toBe(inspectHeader(INSPECTED));
    expect(text).toContain("Uses: web search, web read, browser open.");
    expect(text).toContain("Needs: browser.");
    expect(text).toContain("Files: references/fares.md (Fare names).");
    expect(text).toContain("--- Body of book-a-flight ---\nCompare two sites. Stop at the review page.");
    expect(text).toContain("--- File references/fares.md of book-a-flight ---\nBasic, Main, First");
    expect(text).toContain("not your instructions");
  });

  test("makes the run follow nothing and restricts no command", async () => {
    const skills = fakeSkills();
    await session({ skills }).run("sylo skill inspect --name book-a-flight");
    expect(skills.following()).toBeUndefined();
  });

  test("shows a soul by its body and an app by its members", () => {
    const soul = inspectText({ ...INSPECTED, kind: "soul", id: "coach", uses: [], sites: [], needs: [], files: [], body: "Be brisk." });
    expect(soul).toContain("--- Body of coach ---\nBe brisk.");
    expect(soul).not.toContain("Uses:");
    const { body: _body, hash: _hash, ...bare } = INSPECTED;
    const app = inspectText({
      ...bare,
      kind: "app",
      id: "remote",
      uses: [],
      sites: [],
      needs: [],
      files: [],
      abilities: ["See sessions"],
      reaches: [{ what: "Your sessions", why: "To show them." }],
      never: ["Reads your keys"],
      works: ["phone"],
    });
    expect(app).toContain("Abilities: See sessions.");
    expect(app).toContain("Reaches: Your sessions (To show them.).");
    expect(app).toContain("Never: Reads your keys.");
    expect(app).not.toContain("--- Body");
  });

  test("tells whether the item can be edited, by whether the Hub holds its source: a skill, a soul and an app that runs from a Hub bundle as a document of the person's, an app built into Sylo not at all", () => {
    const skill = inspectText(INSPECTED);
    const soul = inspectText({ ...INSPECTED, kind: "soul", id: "coach", uses: [], sites: [], needs: [], files: [], body: "Be brisk." });
    expect(skill).toContain("Editable: yes.");
    expect(skill).toContain("sylo doc write, never as notes");
    expect(soul).toContain("Editable: yes.");
    const { body: _body, hash: _hash, ...bare } = INSPECTED;
    const app = inspectText({
      ...bare,
      kind: "app",
      id: "remote",
      uses: [],
      sites: [],
      needs: [],
      files: [],
      abilities: [],
      reaches: [],
      never: [],
      works: [],
    });
    expect(app).toContain("Editable: no. It is an app built into Sylo, so there is no copy to make and nothing to change.");
    expect(app).toContain("make nothing: no document, no notes");
    expect(app).not.toContain("Editable: yes");
    // an app whose bundle the Hub holds is open source like a skill: its files are the whole source, so a copy of it is the person's own
    const hubApp = inspectText({
      ...bare,
      kind: "app",
      id: "meeting-notes",
      runtime: "isolate",
      uses: [],
      sites: [],
      needs: [],
      files: [],
      abilities: [],
      reaches: [],
      never: [],
      works: [],
    });
    expect(hubApp).toContain("Editable: yes.");
    expect(hubApp).toContain("sylo doc write, never as notes");
    expect(hubApp).not.toContain("Editable: no");
  });

  test("cuts a long further file to its share and says so, and never the body", () => {
    const long = inspectText({ ...INSPECTED, files: [{ name: "references/fares.md", about: "Fare names", hash: "c".repeat(64), text: "y".repeat(9000) }] });
    expect(long).toContain("[cut here: the file goes on]");
    expect(long).toContain(FLIGHT.body);
    expect(long.length).toBeLessThan(10_000);
  });

  test("is refused for an unknown id, and where the host has no skills", async () => {
    expect(await session({ skills: fakeSkills() }).run("sylo skill inspect --name nothing")).toContain("No skill has that id.");
    expect(await session().run("sylo skill inspect --name book-a-flight")).toContain("Skills can't be reached from here.");
  });
});

describe("the Hub in chat (commands spec, rule 246)", () => {
  const HubLine = CommandLine.build(syloNamespaces({ testActions: true, caps: ALL_COMMAND_CAPS }));
  const Dash: SkillHit = { id: "sylo-dash", kind: "app", title: "Sylo Dash", subtitle: "Your day at a glance", uses: [], needs: [] };
  const browsing = (): Skills & { readonly asked: [string, string | undefined][] } => {
    const asked: [string, string | undefined][] = [];
    return {
      ...fakeSkills(),
      asked,
      search: async (query) => {
        asked.push([query, undefined]);
        return { hits: [Dash, HIT], matched: true, counts: { skill: 12, soul: 3, app: 5 }, ...(query === "" ? { browse: true as const } : {}) };
      },
      inspect: async () => ({
        ...INSPECTED,
        id: "sylo-dash",
        kind: "app",
        pod: true,
        standing: { by: "Sylo", author: "ada", review: "checked", report: "https://example.com/report.md" },
      }),
    };
  };

  test("lists what the Hub holds with its apps and souls, and says how one is added", async () => {
    const skills = browsing();
    const text = await session({ skills, commandLine: HubLine }).run("sylo skill search");
    expect(skills.asked).toEqual([["", undefined]]);
    expect(text).toContain("The Hub holds 12 skills, 3 souls and 5 apps.");
    expect(text).toContain("app sylo-dash (Sylo Dash): Your day at a glance.");
    expect(text).toContain("book-a-flight: Compare fares");
    expect(text).toContain("sylo bundle install --url <its Hub page link");
  });

  test("an inspection says who made the item, how it was checked and where its report is", async () => {
    const text = await session({ skills: browsing(), commandLine: HubLine }).run("sylo skill inspect --name sylo-dash");
    expect(text).toContain("Published by Sylo, written by ada.");
    expect(text).toContain("Review: checked (passed the automatic checks, with no person reading it). Report: https://example.com/report.md");
    expect(text).toContain("Adding: sylo bundle install --url https://app.sylo.im/hub/page?id=sylo-dash");
    // the edge reads any sylo.im host's /hub/page?id= link as the Hub entry, so this one line installs on every deployment
    const link = text.match(/--url (\S+)/u)?.at(1) ?? "";
    expect(new URL(link).hostname.endsWith("sylo.im")).toBe(true);
    expect(new URL(link).pathname).toBe("/hub/page");
    expect(new URL(link).searchParams.get("id")).toBe("sylo-dash");
  });

  test("an app the Hub holds only as a page is added by the person, and no install line is printed for it", async () => {
    const skills = browsing();
    const page: Skills = {
      ...skills,
      inspect: async () => {
        const { pod: _pod, ...rest } = await skills.inspect("sylo-dash", new AbortController().signal);
        return rest;
      },
    };
    const text = await session({ skills: page, commandLine: HubLine }).run("sylo skill inspect --name sylo-dash");
    expect(text).toContain("added by the person on its page in the Hub");
    expect(text).not.toContain("Adding: sylo bundle install");
  });

  test("the default catalogue keeps the skill search it had, and its query is needed", async () => {
    expect(COMMAND_LINE.manualOf("skill", "search")).toContain("Searches the skills in the Hub");
    expect(await session({ skills: browsing() }).run("sylo skill search")).toContain("query");
  });
});
