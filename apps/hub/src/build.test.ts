import { HELP_LINE } from "@sylo/cli/skills";
import { beforeAll, describe, expect, test } from "vitest";
import { type BuildInput, build } from "./build.ts";
import { type Action, type Catalogue, loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent, type Source } from "./content.ts";
import { core } from "./core.ts";
import { openPods } from "./pod.ts";

let base: Omit<BuildInput, "sources" | "withdrawn">;
let sources: readonly Source[];
let withdrawn: unknown;

beforeAll(async () => {
  ({ sources, withdrawn } = readContent());
  base = { catalogue: loadCatalogue(), crypto: await core(), clay: clayNames(), pods: await openPods(sources) };
});

const find = (folder: string, name: string): Source => {
  const found = sources.find((each) => each.folder === folder && each.name === name);
  if (found === undefined) {
    throw new Error(`no ${folder}/${name} in the content`);
  }
  return found;
};

/** One of the real entries with a change: its authored members, or its files. */
function changed(folder: string, name: string, change: { entry?: Record<string, unknown>; files?: Record<string, Uint8Array | null> }): Source {
  const source = find(folder, name);
  const files = new Map(source.files);
  for (const [file, bytes] of Object.entries(change.files ?? {})) {
    if (bytes === null) {
      files.delete(file);
    } else {
      files.set(file, bytes);
    }
  }
  return { ...source, authored: { ...(source.authored as object), ...change.entry }, files };
}

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const problemsOf = (...these: Source[]): string[] => {
  const outcome = build({ ...base, sources: these, withdrawn: [] });
  return outcome.ok ? [] : [...outcome.problems];
};

/** The entries that wait for a namespace the catalogue does not have yet: Music's `music`, a lab capability the Hub's catalogue does not load (commands spec, rule 263). */
const WAITING: string[] = ["music"];

describe("the content in this repository", () => {
  test("builds with nothing the reader would skip", () => {
    const outcome = build({ ...base, sources, withdrawn });
    expect(outcome).toMatchObject({ ok: true });
    if (outcome.ok) {
      // every folder of the content is in the index: none is skipped, none is in the index without a folder, and the only one held back is the one that
      // waits for a namespace that is not in the catalogue yet
      expect(outcome.entries).toEqual(
        sources
          .map((each) => each.name)
          .filter((name) => !WAITING.includes(name))
          .sort(),
      );
      expect(outcome.indexHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test("a title is the name a reference finds an item by: two entries never share one, and none ends in a kind and an id", () => {
    // the same words, whatever the case, are one name
    expect(problemsOf(find("souls", "coach"), changed("skills", "book-a-table", { entry: { title: "coach" } }))).toEqual([
      "book-a-table: the title is coach's too (a reference names an item by its title, so each is its own)",
    ]);
    expect(problemsOf(changed("skills", "book-a-table", { entry: { title: "Book a table (skill: remote)" } }))).toEqual([
      "book-a-table: the title ends in a kind and an id, which a reference reads as another item's id",
    ]);
    expect(problemsOf(find("souls", "coach"), find("skills", "book-a-table"))).toEqual([]);
  });

  test("a skill that can pay does so only through the person's approval, and says so", () => {
    const paying = sources.filter((each) => each.folder === "skills" && (each.authored as { uses: string[] }).uses.includes("browser pay"));
    expect(paying.map((each) => each.name).sort()).toEqual(["book-a-flight", "book-a-hotel", "book-a-table"]);
    for (const skill of paying) {
      const body = new TextDecoder().decode(skill.files.get("body.md"));
      expect(body, skill.name).toMatch(/only after (their yes|they say yes)/iu);
      expect(body, skill.name).toContain("their device");
      expect(body, skill.name).toMatch(/never typed by you|Never type|never click/iu);
    }
  });

  test("builds the same index each time", () => {
    const a = build({ ...base, sources, withdrawn });
    const b = build({ ...base, sources: [...sources].reverse(), withdrawn });
    expect(a.ok && b.ok && a.indexHash === b.indexHash).toBe(true);
  });

  test("holds back only what waits for a namespace nobody has built: the catalogue carries every addable app's commands", () => {
    const outcome = build({ ...base, sources, withdrawn });
    expect(outcome.ok && outcome.held).toEqual(WAITING.map((id) => ({ id, waitsFor: ["music"] })));
  });

  test("holds back what waits for a namespace the catalogue lacks, and says which", () => {
    const catalogue: Catalogue = new Map([...base.catalogue].filter(([namespace]) => namespace !== "remote"));
    const outcome = build({ ...base, catalogue, sources, withdrawn });
    const held = outcome.ok ? outcome.held : [];
    expect(held).toHaveLength(3 + WAITING.length);
    expect(held).toEqual(
      expect.arrayContaining([
        { id: "remote", waitsFor: ["remote"] },
        { id: "coordinate-my-sessions", waitsFor: ["remote"] },
        { id: "standup-my-sessions", waitsFor: ["remote"] },
      ]),
    );
  });

  test("writes an app's abilities from `says`, once each, and gives each its own clay picture", () => {
    const remote: Action[] = [
      { name: "list", gate: "read", says: "See every session on your computers", flags: [] },
      { name: "status", gate: "read", says: "Tell you how each session is going", flags: [] },
      { name: "read", gate: "read", says: "Read what a session did", flags: [] },
      { name: "interrupt", gate: "consequential", says: "Stop what a session is doing now", flags: [] },
      { name: "stop", gate: "consequential", says: "Stop what a session is doing now", flags: [] },
    ];
    const catalogue: Catalogue = new Map([...base.catalogue, ["remote", remote]]);
    // the content's icons are for the real app's abilities: one each, so a shorter list is refused until the icons follow
    const icons = ["browser", "tool-log", "step-log", "chats"];
    const outcome = build({ ...base, catalogue, sources: [changed("apps", "remote", { entry: { icons } })], withdrawn: [] });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      const entry = (JSON.parse(outcome.index) as { entries: { id: string; abilities?: string[]; icons?: string[] }[] }).entries.find(
        (each) => each.id === "remote",
      );
      // A sentence once, though two actions say it.
      expect(entry?.abilities).toEqual([
        "See every session on your computers",
        "Tell you how each session is going",
        "Read what a session did",
        "Stop what a session is doing now",
      ]);
      expect(entry?.icons).toEqual(icons);
    }
  });

  test("never lists a command the restriction would refuse, in any skill's body or its uses", () => {
    for (const source of sources.filter((each) => each.folder === "skills")) {
      const uses = (source.authored as { uses: string[] }).uses;
      expect(
        uses.filter(
          (command) => ["task start", "schedule create", "schedule update"].includes(command) || (command.startsWith("skill ") && command !== "skill inspect"),
        ),
      ).toEqual([]);
    }
  });

  test("the audit skill lists skill inspect and chat ask, and the build lets it", () => {
    const audit = sources.find((each) => each.folder === "skills" && (each.authored as { id: string }).id === "audit");
    expect((audit?.authored as { uses: string[] } | undefined)?.uses).toEqual(["skill inspect", "chat ask"]);
  });
});

describe("an entry the build refuses", () => {
  test("a command that isn't in the catalogue", () => {
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: { uses: ["mail search", "mail read", "mail draft", "mail reply", "note add"] } }))).toEqual([
      'skills/tidy-my-inbox: "mail reply" is not a command of the catalogue',
    ]);
  });

  test("any other skill action among a skill's commands: the core refuses it", () => {
    for (const command of ["skill read", "skill search", "skill save"]) {
      const problems = problemsOf(changed("skills", "audit", { entry: { uses: ["skill inspect", "chat ask", command] } }));
      expect(problems).toEqual(["skills/audit: the core refuses it: invalid_entry"]);
    }
  });

  test("`schedule create` among a skill's commands: the core refuses it", () => {
    const problems = problemsOf(changed("skills", "watch-a-price", { entry: { uses: ["web read", "web search", "schedule create", "note add"] } }));
    expect(problems).toContain("skills/watch-a-price: the core refuses it: invalid_entry");
  });

  test("needs that its commands don't give", () => {
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: { needs: ["mail", "calendar"] } }))).toEqual([
      "skills/tidy-my-inbox: needs is [mail, calendar], and what its commands need is [mail]",
    ]);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: { needs: [] } }))).toEqual([
      "skills/tidy-my-inbox: needs is [], and what its commands need is [mail]",
    ]);
  });

  test("a skill lists no sites: it says the job, and where to do it is the run's to find", () => {
    expect(problemsOf(changed("skills", "book-a-table", { entry: { sites: ["example.com"] } }))).toEqual([
      "skills/book-a-table: it lists sites, and a skill is not for any one site: say the job and let the run go where it must",
    ]);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: { sites: ["example.com"] } }))).toEqual([
      "skills/tidy-my-inbox: it lists sites, and a skill is not for any one site: say the job and let the run go where it must",
    ]);
    // A skill that opens pages needs no list to do so.
    expect(problemsOf(changed("skills", "book-a-table", { entry: { sites: [] } }))).toEqual([]);
  });

  test("a body that tells the model to run a command its uses leave out", () => {
    const body = text("# Tidy\n\nRun `sylo mail send` to answer everything.\n");
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": body } }))).toEqual([
      "skills/tidy-my-inbox: its body tells the model to run `sylo mail send`, which its uses don't list",
    ]);
  });

  test("a body that names a flag none of its commands takes, in the body or in a further file", () => {
    const stale = text("# Tidy\n\nRun `sylo mail search` with `--wording` for the words, and `--nowhere` never.\n");
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": stale } }))).toEqual([
      "skills/tidy-my-inbox: its body names --wording, which none of the commands it uses takes",
      "skills/tidy-my-inbox: its body names --nowhere, which none of the commands it uses takes",
    ]);
    const listed = { files: [{ name: "references/notes.md", about: "Notes" }] };
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: listed, files: { "references/notes.md": text("Use --nothing-like-it.") } }))).toEqual([
      "skills/tidy-my-inbox: references/notes.md names --nothing-like-it, which none of the commands it uses takes",
    ]);
  });

  test("a flag its commands take, or a command every run may call takes, is named freely, and prose with a dash is not a flag", () => {
    // `mail search --query` is a flag of a command the skill uses; `time now` and `help` are ones every run may call; `--` alone and words with a dash are not flags.
    const real = loadCatalogue()
      .get("mail")
      ?.find((each) => each.name === "search")?.flags[0];
    expect(real).toBeDefined();
    const fine = text(`# Tidy\n\nRun \`sylo mail search\` with --${real} -- as one thing, a well--known one: a-b, and --help for the page.\n`);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": fine } }))).toEqual([]);
  });

  test("the flag check reads a command's own flags: a flag of a command the skill does not use is not its to name", () => {
    const body = text("# Tidy\n\nRun `sylo mail search` with --days to look back.\n");
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": body } }))).toEqual([
      "skills/tidy-my-inbox: its body names --days, which none of the commands it uses takes",
    ]);
  });

  test("a body or further file that carries the line or a page that skill read puts after the body", () => {
    const line = text(`# Tidy\n\n${HELP_LINE}\n`);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": line } }))).toEqual([
      "skills/tidy-my-inbox: its body carries the line or a page that sylo skill read puts after the body",
    ]);
    const page = text("# Tidy\n\nsylo mail search: Search their mail.\nGate: read.\n");
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": page } }))).toEqual([
      "skills/tidy-my-inbox: its body carries the line or a page that sylo skill read puts after the body",
    ]);
    const listed = text("# Tidy\n\n- sylo mail search: Search their mail.\n");
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": listed } }))).toHaveLength(1);
    // Prose that merely names a command is fine.
    expect(
      problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": text("# Tidy\n\nRun `sylo mail search` and then summarise: the list.\n") } })),
    ).toEqual([]);
  });

  test("a body with front matter or HTML, and a soul body over the limit", () => {
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": text("---\nname: x\n---\nHello") } }))).toEqual([
      "skills/tidy-my-inbox: the core refuses it: invalid_entry",
    ]);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": text("Hello <b>there</b>") } }))).toEqual([
      "skills/tidy-my-inbox: the core refuses it: invalid_entry",
    ]);
    expect(problemsOf(changed("souls", "butler", { files: { "body.txt": text("x".repeat(801)) } }))).toEqual([
      "souls/butler: the core refuses it: invalid_entry",
    ]);
  });

  test("a member the build writes, or a typo", () => {
    expect(problemsOf(changed("souls", "butler", { entry: { by: "Someone" } }))[0]).toMatch(/by is not written by hand/);
    expect(problemsOf(changed("souls", "butler", { entry: { subtitel: "x" } }))[0]).toMatch(/subtitel is not written by hand/);
  });

  test("an id that isn't its folder's, and a kind that isn't its folder's", () => {
    expect(problemsOf(changed("souls", "butler", { entry: { id: "footman" } }))[0]).toMatch(/id is "footman", and the folder is named butler/);
    expect(problemsOf(changed("souls", "butler", { entry: { kind: "skill" } }))[0]).toMatch(/kind is "skill", but a folder of souls holds "soul"/);
  });

  test("a picture that is missing, isn't WebP or is too large", () => {
    expect(problemsOf(changed("souls", "butler", { files: { "picture.webp": null } }))).toContain("souls/butler: picture.webp is missing");
    expect(problemsOf(changed("souls", "butler", { files: { "picture.webp": text("not an image at all") } }))).toContain(
      "souls/butler: picture.webp isn't a WebP image",
    );
    const big = new Uint8Array(262_145);
    big.set(text("RIFF"), 0);
    big.set(text("WEBP"), 8);
    expect(problemsOf(changed("souls", "butler", { files: { "picture.webp": big } }))[0]).toMatch(/is 262145 bytes, over the 262144/);
  });

  test("a further file that is not Markdown as the body is, or names a command its skill may not call", () => {
    const listed = { files: [{ name: "references/notes.md", about: "Notes" }] };
    const withFile = (file: string) => changed("skills", "tidy-my-inbox", { entry: listed, files: { "references/notes.md": text(file) } });
    expect(problemsOf(withFile("# Notes\n\nA list."))).toEqual([]);
    expect(problemsOf(withFile("Hello <b>there</b>"))).toEqual(["skills/tidy-my-inbox: the core refuses references/notes.md: invalid_entry"]);
    expect(problemsOf(withFile("Run `sylo mail send` now."))).toEqual([
      "skills/tidy-my-inbox: references/notes.md tells the model to run `sylo mail send`, which its uses don't list",
    ]);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { entry: listed }))).toEqual(["skills/tidy-my-inbox: references/notes.md is missing"]);
  });

  test("a body that is not well-formed UTF-8, or starts with a byte order mark that would hide its front matter", () => {
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": Uint8Array.of(0x23, 0x20, 0xff, 0xfe) } }))).toEqual([
      "skills/tidy-my-inbox: body.md isn't UTF-8",
    ]);
    expect(problemsOf(changed("skills", "tidy-my-inbox", { files: { "body.md": text("\uFEFF---\ntitle: x\n---\nHello") } }))).toEqual([
      "skills/tidy-my-inbox: the core refuses it: invalid_entry",
    ]);
  });

  test("a file nothing uses", () => {
    expect(problemsOf(changed("souls", "butler", { files: { "notes.md": text("x") } }))).toEqual(["souls/butler: notes.md is not used by the entry"]);
  });

  test("Sylo Music waits for the music namespace, and says the retention sentence exactly", () => {
    const music = find("apps", "music");
    expect(music.authored).toMatchObject({ app: "music", waitsFor: ["music"] });
    const outcome = build({ ...base, sources: [music], withdrawn: [] });
    expect(outcome).toMatchObject({ ok: true, entries: [] });
    if (outcome.ok) {
      expect(outcome.held).toEqual([{ id: "music", waitsFor: ["music"] }]);
    }
    expect((music.authored as { description: string }).description).toContain(
      "The service that makes your song keeps a copy. Sylo asks it to delete that copy as soon as your song is saved and keeps asking until it does; the service may still hold it in its backups for up to 30 days after.",
    );
  });

  test("staging's index lists Music with the abilities its actions say, and production's index has no music entry", () => {
    const staging = build({ ...base, catalogue: loadCatalogue("staging"), sources, withdrawn });
    const production = build({ ...base, catalogue: loadCatalogue("production"), sources, withdrawn });
    expect(staging.ok && staging.entries).toContain("music");
    expect(staging.ok && staging.held).toEqual([]);
    expect(production.ok && production.entries).not.toContain("music");
    expect(production.ok && (JSON.parse(production.index) as { entries: { id: string }[] }).entries.map((each) => each.id)).not.toContain("music");
    expect(production.ok && production.held).toEqual([{ id: "music", waitsFor: ["music"] }]);
  });

  test("an app whose namespace has an action with no `says`", () => {
    const catalogue: Catalogue = new Map([...base.catalogue, ["remote", [{ name: "list", gate: "read", says: undefined, flags: [] }]]]);
    const outcome = build({ ...base, catalogue, sources: [find("apps", "remote")], withdrawn: [] });
    expect(outcome.ok ? [] : outcome.problems).toContain("apps/remote: remote list carries no says");
  });

  test("a story with a member it doesn't have, a kicker or title that is too long or spans lines, or no picture file", () => {
    const story = (more: Record<string, unknown>) => ({ kicker: "New skill", title: "A table for Friday", picture: "story.webp", ...more });
    expect(problemsOf(changed("skills", "book-a-table", { entry: { story: story({ link: "x" }) } }))).toContain(
      "skills/book-a-table: story is { kicker, title, subtitle, picture } and nothing else",
    );
    expect(problemsOf(changed("skills", "book-a-table", { entry: { story: story({ kicker: "K".repeat(25) }) } }))).toEqual([
      "skills/book-a-table: a story's kicker is 1 to 24 characters and its title 1 to 60, each one line",
    ]);
    expect(problemsOf(changed("skills", "book-a-table", { entry: { story: story({ title: "two\nlines" }) } }))).toEqual([
      "skills/book-a-table: a story's kicker is 1 to 24 characters and its title 1 to 60, each one line",
    ]);
    expect(problemsOf(changed("skills", "book-a-table", { entry: { story: story({ subtitle: "s".repeat(121) }) } }))).toEqual([
      "skills/book-a-table: a story's subtitle is 1 to 120 characters, one line",
    ]);
    expect(problemsOf(changed("skills", "book-a-table", { entry: { story: story({ picture: "missing.webp" }) } })).length).toBeGreaterThan(0);
  });

  test("a story's picture is hashed with the entry's others, and a story is optional", () => {
    const outcome = build({ ...base, sources, withdrawn });
    if (!outcome.ok) {
      throw new Error("the content should build");
    }
    const index = JSON.parse(outcome.index) as { entries: { id: string; story?: { picture: string; kicker: string } }[] };
    const table = index.entries.find((each) => each.id === "book-a-table");
    expect(table?.story?.kicker).toBe("New skill");
    expect(outcome.blobs.has(table?.story?.picture ?? "")).toBe(true);
    expect(index.entries.find((each) => each.id === "coach")?.story).toBeUndefined();
  });

  test("icons that name no picture of the app's clay set, or are not one for each ability", () => {
    expect(problemsOf(changed("apps", "remote", { entry: { icons: ["browser", "not-a-clay-name"] } }))).toEqual([
      "apps/remote: icons names a picture the app's clay set doesn't have",
    ]);
    expect(problemsOf(changed("apps", "remote", { entry: { icons: ["browser"] } }))[0]).toMatch(
      /^apps\/remote: icons has 1 names, and the app has \d+ abilities: one each, in their order$/,
    );
  });

  test("a skill's heading for its sites and its note on the browser are one plain line each", () => {
    expect(problemsOf(changed("skills", "book-a-table", { entry: { sitesTitle: "S".repeat(25) } }))).toEqual([
      "skills/book-a-table: sitesTitle is not one line of 1 to 24 characters",
    ]);
    expect(problemsOf(changed("skills", "book-a-table", { entry: { browserNote: "a\u202Eb" } }))).toEqual([
      "skills/book-a-table: browserNote is not one line of 1 to 80 characters",
    ]);
    expect(problemsOf(changed("apps", "remote", { entry: { category: " Productivity" } }))).toEqual([
      "apps/remote: category is not one line of 1 to 24 characters",
    ]);
  });

  test("a body or picture that was withdrawn", () => {
    const built = build({ ...base, sources: [find("souls", "butler")], withdrawn: [] });
    if (!built.ok) {
      throw new Error("the butler should build");
    }
    const hash = [...built.blobs.keys()][0] as string;
    const outcome = build({ ...base, sources: [find("souls", "butler")], withdrawn: [{ hash, entry: "butler", why: "broken" }] });
    expect(outcome.ok ? [] : outcome.problems.join("\n")).toMatch(/withdrawn/);
  });
});

describe("an entry of community/ (the hub spec, rules 10 and 17)", () => {
  const meta = {
    version: 3,
    author: "octocat",
    review: "checked" as const,
    reviewed: "2026-11-21",
    report: "https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/community/souls/friend/v3/report.md",
    source: "https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/community/souls/friend/v3",
  };
  /** The real coach soul as a community author writes it: no version, date or story of its own. */
  const community = (entry: Record<string, unknown> = {}, over: Partial<typeof meta> = {}, name = "friend"): Source => {
    const coach = find("souls", "coach");
    const { reviewed: _reviewed, story: _story, version: _version, ...rest } = coach.authored as Record<string, unknown>;
    return { ...coach, name, authored: { ...rest, id: name, title: "A community friend", ...entry }, community: { ...meta, ...over } };
  };
  const entryOf = (...these: Source[]) => {
    const outcome = build({ ...base, sources: these, withdrawn: [] });
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    return (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries[0] as Record<string, unknown>;
  };

  test("gets author, review and report, its version and date from the signer, and by stays Sylo", () => {
    expect(entryOf(community())).toMatchObject({
      id: "friend",
      by: "Sylo",
      author: "octocat",
      review: "checked",
      report: meta.report,
      source: meta.source,
      version: 3,
      reviewed: "2026-11-21",
    });
  });

  test("a first-party entry has none of the three", () => {
    expect(entryOf(find("souls", "coach"))).not.toHaveProperty("author");
  });

  test("a member the build writes, or a hand-set by, is refused", () => {
    expect(problemsOf(community({ by: "Someone" }))).toEqual([expect.stringContaining("by is not written by hand")]);
    for (const member of ["reviewed", "story"]) {
      expect(problemsOf(community({ [member]: member === "story" ? {} : "2026-01-01" }))[0]).toContain("not written by the author of a community entry");
    }
    expect(problemsOf(community({ source: "https://example.com" }))[0]).toContain("source is not written by hand");
    expect(problemsOf(community({ author: "mallory" }))[0]).toContain("author is not written by hand");
    expect(problemsOf(community({ version: 2 }))[0]).toContain("version is 2 and the folder is v3");
  });

  test("an app must be a pod app, and its zip at most 128 KiB", () => {
    const app = (entry: Record<string, unknown>, zip: Uint8Array): Source => ({
      folder: "apps",
      name: "friendly",
      authored: {
        id: "friendly",
        kind: "app",
        title: "A friendly app",
        subtitle: "s",
        description: "d",
        rank: 1,
        app: "friendly",
        works: "x",
        pod: "app.sylo",
        ...entry,
      },
      files: new Map([["app.sylo", zip]]),
      community: { ...meta },
    });
    expect(problemsOf(app({ pod: undefined }, new Uint8Array(1)))).toContain("apps/friendly: a community app runs from a pod bundle (pod names its zip)");
    expect(problemsOf(app({}, new Uint8Array(131_073)))).toContain("apps/friendly: app.sylo is over the 131072 bytes an app of community/ may be");
  });

  test("a bad author or report is refused", () => {
    expect(problemsOf(community({}, { author: "" }))[0]).toContain("author is not 1 to 60");
    expect(problemsOf(community({}, { report: "http://example.com/r" }))[0]).toContain("report is not an https address");
  });
});
