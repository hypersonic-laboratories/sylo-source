// The Hub apps that run from a bundle, as the build makes them and as the person's Sylo reads them (the hub spec, rule 27): the real meeting-notes content
// built, signed with a test key and written as the seeds the edge's tests read (`apps/edge/src/hub-apps/seeds.fixture.json`), so what those tests read is
// what the build makes. `UPDATE_HUB_FIXTURES=1 pnpm vitest run src/app-seed.test.ts` writes them again; any other run checks they are current.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { type BuildInput, build, sha256 } from "./build.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent, type Source } from "./content.ts";
import { core } from "./core.ts";
import { DAY_MS, signHead } from "./head.ts";
import { hex, testKey, unhex } from "./keys.ts";

const FIXTURE = fileURLToPath(new URL("../../edge/src/hub-apps/seeds.fixture.json", import.meta.url));
// The app's own tests read the published seed alone, so the client's reading of an app from the Hub is tested on what the build makes.
const APP_FIXTURE = fileURLToPath(new URL("../../app/src/features/hub/seed/tool-app.fixture.json", import.meta.url));
// The same app at its second version, with the first listed as its earlier one: the app's tests read the history and the change between the two from it.
const VERSIONS_FIXTURE = fileURLToPath(new URL("../../app/src/features/hub/seed/tool-app-versions.fixture.json", import.meta.url));
const ISSUED = Date.UTC(2026, 10, 4);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

let base: Omit<BuildInput, "sources" | "withdrawn">;
let app: Source;

beforeAll(async () => {
  base = { catalogue: loadCatalogue(), crypto: await core(), clay: clayNames() };
  const found = readContent().sources.find((each) => each.folder === "apps" && each.name === "meeting-notes");
  if (found === undefined) {
    throw new Error("no apps/meeting-notes in the content");
  }
  app = found;
});

/** The app with a change to its authored members or its files. */
function variant(change: { entry?: Record<string, unknown>; files?: Record<string, string> }): Source {
  const files = new Map(app.files);
  for (const [name, content] of Object.entries(change.files ?? {})) {
    files.set(name, text(content));
  }
  return { ...app, authored: { ...(app.authored as object), ...change.entry }, files };
}

const manifestText = (): string => new TextDecoder().decode(app.files.get("manifest.json"));
const problemsOf = (source: Source): string[] => {
  const outcome = build({ ...base, sources: [source], withdrawn: [] });
  return outcome.ok ? [] : [...outcome.problems];
};

describe("an app that runs from a bundle, as the build makes it", () => {
  test("is built, with its page written from its manifest and its code and manifest served by hash", () => {
    const outcome = build({ ...base, sources: [app], withdrawn: [] });
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    const entry = (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries[0] as Record<string, unknown>;
    expect(entry).toMatchObject({
      id: "meeting-notes",
      kind: "app",
      app: "meeting-notes",
      runtime: "isolate",
      abilities: ["Turn rough meeting notes into decisions, next steps and open questions"],
      reaches: [{ what: "Sylo's AI", why: "To read your notes and sort them. Uses Sparks." }],
      never: ["Reaches a website on its own", "Sees your messages, files or notes", "Keeps anything after it runs"],
    });
    expect(entry.bundle).toBe(sha256(app.files.get("app.js") as Uint8Array));
    expect(entry.manifest).toBe(sha256(app.files.get("manifest.json") as Uint8Array));
    expect(outcome.blobs.has(entry.bundle as string)).toBe(true);
    expect(outcome.blobs.has(entry.manifest as string)).toBe(true);
  });

  test("is refused when it is written by hand what the manifest writes, or says another id, or takes a namespace the catalogue has", () => {
    expect(problemsOf(variant({ entry: { reaches: [{ what: "X", why: "Y" }] } }))).toEqual([expect.stringContaining("reaches is written from the manifest")]);
    expect(problemsOf(variant({ entry: { never: ["Nothing"] } }))).toEqual([expect.stringContaining("never is written from the manifest")]);
    expect(problemsOf(variant({ entry: { app: "weather" } }))).toEqual(expect.arrayContaining([expect.stringContaining("is its id")]));
    expect(problemsOf(variant({ entry: { runtime: "container" } }))).toEqual(expect.arrayContaining([expect.stringContaining('runtime is not "isolate"')]));
  });

  test("is refused when its manifest or its code is wrong", () => {
    expect(problemsOf(variant({ files: { "manifest.json": "not json" } }))).toEqual([expect.stringContaining("isn't JSON")]);
    expect(problemsOf(variant({ files: { "manifest.json": manifestText().replace('"manifest": 1', '"manifest": 3') } }))).toEqual([
      expect.stringContaining("breaks its format"),
    ]);
    expect(problemsOf(variant({ files: { "manifest.json": manifestText().replace('"api": "ai"', '"api": "network"') } }))).toEqual([
      expect.stringContaining("breaks its format"),
    ]);
    expect(problemsOf(variant({ files: { "app.js": "x".repeat(131_073) } }))).toEqual([expect.stringContaining("over 131072 bytes")]);
    expect(problemsOf(variant({ entry: { bundle: "missing.js" } }))).toEqual([
      expect.stringContaining("missing.js is missing"),
      expect.stringContaining("is not used"),
    ]);
  });

  test("is refused once its code is withdrawn: a fixed file is a new file", () => {
    const outcome = build({
      ...base,
      sources: [app],
      withdrawn: [{ hash: sha256(app.files.get("app.js") as Uint8Array), entry: "meeting-notes", why: "security" }],
    });
    expect(outcome.ok).toBe(false);
  });
});

const codeText = (): string => new TextDecoder().decode(app.files.get("app.js"));

/** The app as it was at version 1 beside the entry, and what version 2 changed: a longer list, shorter words, a tool that takes a tone and a new permission. */
function twoVersions(change: { entry?: Record<string, unknown>; files?: Record<string, string> } = {}): Source {
  const second = codeText().replace("const LIMIT = 12;", "const LIMIT = 20;").replace("in these notes.", "here.");
  const asks = manifestText()
    .replace('"uses": [', '"uses": [{ "api": "task", "why": "To start a task for you when you ask." }, ')
    .replace('"required": true }', '"required": true }, { "name": "tone", "about": "How the summary should sound.", "max": 40 }');
  expect(second).not.toBe(codeText());
  expect(asks).not.toBe(manifestText());
  return variant({
    entry: { version: 2, past: [{ version: 1, bundle: "past/1/app.js", manifest: "past/1/manifest.json" }], ...change.entry },
    files: { "app.js": second, "manifest.json": asks, "past/1/app.js": codeText(), "past/1/manifest.json": manifestText(), ...change.files },
  });
}

describe("an app that lists its earlier versions", () => {
  test("serves each earlier version's code and manifest by hash and writes them into the entry", () => {
    const outcome = build({ ...base, sources: [twoVersions()], withdrawn: [] });
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    const entry = (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries[0] as Record<string, unknown>;
    const first = { version: 1, bundle: sha256(app.files.get("app.js") as Uint8Array), manifest: sha256(app.files.get("manifest.json") as Uint8Array) };
    expect(entry.version).toBe(2);
    expect(entry.past).toEqual([first]);
    expect(entry.bundle).not.toBe(first.bundle);
    expect(outcome.blobs.has(first.bundle)).toBe(true);
    expect(outcome.blobs.has(first.manifest)).toBe(true);
  });

  test("is built the same with no earlier version, and writes no list", () => {
    const outcome = build({ ...base, sources: [app], withdrawn: [] });
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    expect(Object.hasOwn((JSON.parse(outcome.index) as { entries: object[] }).entries[0] as object, "past")).toBe(false);
  });

  test.each([
    ["a list that is not a list", { past: "past/1" }, "past is a list of earlier versions"],
    ["a version that is not below this one", { version: 1 }, "each below the version after it"],
    ["a member it does not know", { past: [{ version: 1, bundle: "past/1/app.js", manifest: "past/1/manifest.json", why: "x" }] }, "and nothing else"],
    ["a version with no code", { past: [{ version: 1, manifest: "past/1/manifest.json" }] }, "names its code and its manifest"],
    [
      "more than sixteen",
      { version: 40, past: Array.from({ length: 17 }, (_, i) => ({ version: 17 - i, bundle: "past/1/app.js", manifest: "past/1/manifest.json" })) },
      "at most 16",
    ],
  ])("is refused with %s", (_what, entry, problem) => {
    expect(problemsOf(twoVersions({ entry }))).toEqual(expect.arrayContaining([expect.stringContaining(problem)]));
  });

  test("is refused when an earlier version's manifest breaks its format or its code is too long, and when a file of it is missing", () => {
    expect(problemsOf(twoVersions({ files: { "past/1/manifest.json": "not json" } }))).toEqual([expect.stringContaining("version 1: the manifest isn't JSON")]);
    expect(problemsOf(twoVersions({ files: { "past/1/app.js": "x".repeat(131_073) } }))).toEqual([
      expect.stringContaining("code of version 1 is over 131072 bytes"),
    ]);
    expect(problemsOf(twoVersions({ entry: { past: [{ version: 1, bundle: "past/9/app.js", manifest: "past/1/manifest.json" }] } }))).toEqual(
      expect.arrayContaining([expect.stringContaining("past/9/app.js is missing")]),
    );
  });

  test("is refused when an earlier version's code is withdrawn: the entry stops naming it first", () => {
    const outcome = build({
      ...base,
      sources: [twoVersions()],
      withdrawn: [{ hash: sha256(app.files.get("app.js") as Uint8Array), entry: "meeting-notes", why: "security" }],
    });
    expect(outcome.ok).toBe(false);
    expect(
      build({
        ...base,
        sources: [variant({ entry: { version: 2 }, files: { "app.js": `// 2\n${codeText()}` } })],
        withdrawn: [{ hash: sha256(app.files.get("app.js") as Uint8Array), entry: "meeting-notes", why: "security" }],
      }).ok,
    ).toBe(true);
  });

  test("is refused for an app that is not run from a bundle", () => {
    const { runtime: _r, bundle: _b, manifest: _m, ...plain } = { ...(app.authored as Record<string, unknown>) };
    const source: Source = {
      ...app,
      authored: { ...plain, past: [] },
      files: new Map([...app.files].filter(([name]) => name !== "app.js" && name !== "manifest.json")),
    };
    expect(problemsOf(source)).toEqual(expect.arrayContaining([expect.stringContaining("past is for an app that runs from a bundle")]));
  });
});

/** A publication of `sources` and `withdrawn`, signed by a test key, as the seed a build carries. */
function seedOf(sources: Source[], withdrawn: unknown[]): Record<string, unknown> {
  const built = build({ ...base, sources, withdrawn });
  if (!built.ok) {
    throw new Error(built.problems.join("\n"));
  }
  const key = testKey("apps", "staging", 1);
  const head = signHead({ key, env: "staging", seq: 1, issued: ISSUED, expires: ISSUED + 30 * DAY_MS, index: unhex(built.indexHash, 32, "the index hash") });
  return {
    env: "staging",
    keys: [{ generation: 1, publicKey: hex(key.publicKey) }],
    issued: ISSUED,
    head: Buffer.from(head).toString("base64"),
    index: { hash: built.indexHash, text: built.index },
    blobs: Object.fromEntries([...built.blobs].map(([hash, bytes]) => [hash, Buffer.from(bytes).toString("base64")])),
  };
}

function seeds(): Record<string, unknown> {
  const bundle = sha256(app.files.get("app.js") as Uint8Array);
  const manifest = sha256(app.files.get("manifest.json") as Uint8Array);
  const widened = manifestText().replace('"uses": [', '"uses": [{ "api": "task", "why": "To start a task for you when you ask." }, ');
  const fixed = `// fixed\n${new TextDecoder().decode(app.files.get("app.js"))}`;
  const starter = [
    'import { WorkerEntrypoint } from "cloudflare:workers";',
    "export default class Starter extends WorkerEntrypoint {",
    "  async run(tool, args, sylo) {",
    '    if (tool !== "summarize") {',
    '      throw new Error("unknown tool");',
    "    }",
    '    return await sylo.task(typeof args.notes === "string" ? args.notes : "");',
    "  }",
    "}",
    "",
  ].join("\n");
  const writes = manifestText().replace(
    '"uses": [',
    '"uses": [{ "api": "journal.write", "why": "To add a line about what it did." }, { "api": "memory.propose", "why": "To suggest a fact you can keep or drop." }, ',
  );
  // An app that writes a journal line and proposes a fact about the notes it is given: the edge's tests run where those writes land.
  const writer = [
    'import { WorkerEntrypoint } from "cloudflare:workers";',
    "export default class Writer extends WorkerEntrypoint {",
    "  async run(tool, args, sylo) {",
    '    if (tool !== "summarize") {',
    '      throw new Error("unknown tool");',
    "    }",
    '    const notes = typeof args.notes === "string" ? args.notes : "";',
    '    const line = await sylo.journal("Summarized " + notes, "Wrote the summary of " + notes);',
    '    const fact = await sylo.propose("Likes " + notes);',
    '    return "line " + line + ", fact " + fact;',
    "  }",
    "}",
    "",
  ].join("\n");
  return {
    // The app as published.
    published: seedOf([app], []),
    // An app that asks to write a journal line and propose a fact, and does both with the notes it is given.
    writer: seedOf([variant({ entry: { version: 2 }, files: { "manifest.json": writes, "app.js": writer } })], []),
    // The next version asks for tasks too: a person who added the first has not agreed to that.
    widened: seedOf([variant({ entry: { version: 2 }, files: { "manifest.json": widened } })], []),
    // An app that asks for tasks and starts one with the notes it is given: the edge's tests run what a task an app starts may do.
    tasker: seedOf([variant({ entry: { version: 2 }, files: { "manifest.json": widened, "app.js": starter } })], []),
    // The app taken out of the Hub, its code and manifest withdrawn for a reason.
    withdrawn: seedOf(
      [],
      [
        { hash: bundle, entry: "meeting-notes", why: "security" },
        { hash: manifest, entry: "meeting-notes", why: "security" },
      ],
    ),
    // The code withdrawn and fixed in a new file: the same app, a new bundle.
    fixed: seedOf([variant({ entry: { version: 2 }, files: { "app.js": fixed } })], [{ hash: bundle, entry: "meeting-notes", why: "broken" }]),
  };
}

/** "same", or where two texts first differ, so a fixture that is out of date says what changed. */
function firstDifference(kept: string, made: string): string {
  if (kept === made) {
    return "same";
  }
  let at = 0;
  while (at < kept.length && at < made.length && kept[at] === made[at]) {
    at += 1;
  }
  return `differs at ${at} (kept ${kept.length} long, made ${made.length}): kept ${JSON.stringify(kept.slice(Math.max(0, at - 60), at + 80))} made ${JSON.stringify(made.slice(Math.max(0, at - 60), at + 80))}`;
}

describe("the seeds the edge's tests read", () => {
  test("are the ones the build makes now", () => {
    const made = seeds();
    const now = `${JSON.stringify(made, null, 2)}\n`;
    const published = `${JSON.stringify(made.published, null, 2)}\n`;
    const versions = `${JSON.stringify(seedOf([twoVersions()], []), null, 2)}\n`;
    // biome-ignore lint/style/noProcessEnv: a maintainer asks for the fixtures to be written again with this variable; no test reads it otherwise.
    if (process.env.UPDATE_HUB_FIXTURES === "1" || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, now);
      writeFileSync(APP_FIXTURE, published);
      writeFileSync(VERSIONS_FIXTURE, versions);
    }
    expect(firstDifference(readFileSync(FIXTURE, "utf8"), now)).toBe("same");
    expect(firstDifference(readFileSync(APP_FIXTURE, "utf8"), published)).toBe("same");
    expect(existsSync(VERSIONS_FIXTURE) ? firstDifference(readFileSync(VERSIONS_FIXTURE, "utf8"), versions) : "missing").toBe("same");
  });
});
