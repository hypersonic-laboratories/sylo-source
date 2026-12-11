// A pod app in the Hub, as the build makes it and as a person's Sylo reads it (the hub spec, rule 29): a real `.sylo` zip built, signed with a test key and written as the
// seeds the edge's tests read (`apps/edge/src/pod-bundles/pod-seeds.fixture.json`), so what those tests read is what the build makes. `UPDATE_HUB_FIXTURES=1 pnpm vitest run
// src/pod-seed.test.ts` writes them again; any other run checks they are current.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TEMPLATES } from "@sylo/bundle/templates";
import { writeZip } from "@sylo/bundle/zip";
import { beforeAll, describe, expect, test } from "vitest";
import { type BuildInput, build, sha256 } from "./build.ts";
import { appFilesOf, edgeFilesOf } from "./bundle.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent, type Source } from "./content.ts";
import { core } from "./core.ts";
import { DAY_MS, signHead } from "./head.ts";
import { hex, testKey, unhex } from "./keys.ts";
import { audit, plan } from "./mirror.ts";
import { openPods } from "./pod.ts";

const FIXTURE = fileURLToPath(new URL("../../edge/src/pod-bundles/pod-seeds.fixture.json", import.meta.url));
const ISSUED = Date.UTC(2026, 10, 4);
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const ID = "pod-demo-k7q2m9x4p3";

let base: Omit<BuildInput, "sources" | "withdrawn" | "pods">;
let picture: Uint8Array;

beforeAll(async () => {
  base = { catalogue: loadCatalogue(), crypto: await core(), clay: clayNames() };
  picture = readContent()
    .sources.find((each) => each.name === "meeting-notes")
    ?.files.get("picture.webp") as Uint8Array;
});

interface PodChange {
  readonly version?: number;
  readonly id?: string;
  readonly net?: string[];
  readonly keyOrigins?: string[];
  readonly capabilities?: { api: string; why: string; origins?: string[] }[];
  readonly secrets?: Record<string, unknown>[] | undefined;
  readonly schedule?: Record<string, unknown>[];
  readonly subtitle?: string;
  readonly code?: string;
  readonly kind?: "skill";
}

/** The `.sylo` of a small pod app that reaches example.com with a key, as a person would have it. */
async function zipOf(change: PodChange = {}): Promise<Uint8Array> {
  const net = change.net ?? ["https://example.com"];
  const manifest = {
    sylo: 1,
    kind: "app",
    id: change.id ?? "pod-demo",
    version: change.version ?? 1,
    title: "Pod demo",
    subtitle: change.subtitle ?? "Reads one page and keeps a list",
    description: "Reads one public page with your own key and keeps a list of what it finds, sealed on your Sylo.",
    by: "Your Sylo",
    can: ["Read one public page"],
    cannot: ["Reach anything else"],
    app: {
      view: "view/index.html",
      place: "sidebar",
      glyph: "gauge",
      capabilities: change.capabilities ?? [{ api: "net", why: "Read one public page", origins: net }],
      actions: { read: { says: "Reads the page and says what changed.", kind: "read" } },
      server: { entry: "server/index.js", functions: ["read"], ...(change.schedule === undefined ? {} : { schedule: change.schedule }) },
      secrets: change.secrets === undefined ? [{ name: "api", label: "Page key", origins: change.keyOrigins ?? net }] : change.secrets,
    },
  };
  return writeZip(
    {
      "sylo.json": text(JSON.stringify(manifest)),
      "view/index.html": text("<!doctype html><html><head><title>Pod demo</title></head><body><p>Pod demo</p></body></html>"),
      "server/index.js": text(change.code ?? "export async function read() { return { ok: true }; }"),
    },
    { stored: true },
  );
}

async function sourceOf(change: PodChange = {}, entry: Record<string, unknown> = {}, folder = ID): Promise<Source> {
  const zip = await zipOf(change);
  return {
    folder: "apps",
    name: folder,
    authored: {
      id: folder,
      kind: "app",
      version: change.version ?? 1,
      title: "Pod demo",
      subtitle: change.subtitle ?? "Reads one page and keeps a list",
      description: "Reads one public page with your own key and keeps a list of what it finds, sealed on your Sylo.",
      reviewed: "2026-11-18",
      rank: 900,
      app: change.id ?? "pod-demo",
      pod: "app.sylo",
      listed: false,
      works: ["phone", "desktop", "web"],
      ...entry,
    },
    files: new Map([
      ["app.sylo", zip],
      ["picture.webp", picture],
    ]),
  };
}

async function built(sources: Source[], withdrawn: unknown[] = []) {
  return build({ ...base, sources, withdrawn, pods: await openPods(sources) });
}

async function problemsOf(...these: Source[]): Promise<string[]> {
  const outcome = await built(these);
  return outcome.ok ? [] : [...outcome.problems];
}

describe("a pod app as the build makes it", () => {
  test("is built with its page written from its manifest, its zip served by hash, and its source the zip's address", async () => {
    const outcome = await built([await sourceOf()]);
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    const entry = (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries[0] as Record<string, unknown>;
    const hash = sha256((await sourceOf()).files.get("app.sylo") as Uint8Array);
    expect(entry).toMatchObject({
      id: ID,
      app: "pod-demo",
      pod: hash,
      listed: false,
      abilities: ["Reads the page and says what changed."],
      reaches: [
        { what: "net: https://example.com", why: "Read one public page" },
        { what: "Your Page key key", why: "Sent only to https://example.com" },
      ],
      source: `https://hub.sylo.im/v1/blob/${hash}`,
    });
    expect(outcome.blobs.has(hash)).toBe(true);
  });

  test("is refused when the bundle's version or id is not the entry's, or the bundle is not an app or breaks the standard", async () => {
    expect(await problemsOf(await sourceOf({}, { version: 2 }))).toEqual([expect.stringContaining("the bundle is version 1 and the entry says 2")]);
    expect(await problemsOf(await sourceOf({}, { app: "other-app" }))).toEqual([
      expect.stringContaining("the bundle's id is pod-demo and the entry's app is other-app"),
    ]);
    expect(await problemsOf(await sourceOf({ capabilities: [{ api: "nothing", why: "x" }] }))).toEqual([
      expect.stringContaining("the bundle breaks the standard"),
    ]);
    const skill = await sourceOf();
    const skillZip = await writeZip(
      { "SKILL.md": text(TEMPLATES.skill["SKILL.md"] as string), "sylo.json": text(TEMPLATES.skill["sylo.json"] as string) },
      { stored: true },
    );
    expect(await problemsOf({ ...skill, files: new Map([...skill.files, ["app.sylo", skillZip]]) })).toEqual([
      expect.stringContaining("the bundle is a skill"),
    ]);
  });

  test("is refused when two entries install one app id", async () => {
    const one = await sourceOf();
    const two = await sourceOf({}, {}, "pod-demo-a1b2c3d4e5");
    expect(await problemsOf(one, two)).toEqual(expect.arrayContaining([expect.stringContaining("installs the app pod-demo that")]));
  });

  test("is refused unlisted with an id that is not a hyphen and ten random characters, or with a story", async () => {
    expect(await problemsOf(await sourceOf({}, {}, "pod-demo"))).toEqual([expect.stringContaining("ten random characters")]);
    expect(await problemsOf(await sourceOf({}, {}, "pod-demo-k7q2m9x4p"))).toEqual([expect.stringContaining("ten random characters")]);
    expect(await problemsOf(await sourceOf({}, { story: { kicker: "New", title: "A pod app", picture: "picture.webp" } }))).toEqual([
      expect.stringContaining("an unlisted entry has no story"),
    ]);
  });

  test("is a listed entry with no `listed` member, with no restriction on its id", async () => {
    const { listed: _gone, ...listedEntry } = (await sourceOf({}, {}, "pod-demo")).authored as Record<string, unknown>;
    const source = { ...(await sourceOf({}, {}, "pod-demo")), authored: listedEntry };
    expect(await problemsOf(source)).toEqual([]);
    const outcome = await built([source]);
    const entry = outcome.ok ? (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries[0] : undefined;
    expect(entry).not.toHaveProperty("listed");
  });

  test("is refused when the entry writes by hand what the manifest writes, or `listed` for an app that is not a pod app", async () => {
    expect(await problemsOf(await sourceOf({}, { reaches: [{ what: "X", why: "Y" }] }))).toEqual([
      expect.stringContaining("reaches is not written for an app that runs from a pod bundle"),
    ]);
    const meeting = readContent().sources.find((each) => each.name === "meeting-notes") as Source;
    expect(await problemsOf({ ...meeting, authored: { ...(meeting.authored as object), listed: false } })).toEqual([
      expect.stringContaining("listed is for an app that runs from a pod bundle"),
    ]);
  });

  test("is left out of the public mirror", async () => {
    const source = await sourceOf();
    const outcome = await built([source]);
    if (!outcome.ok) {
      throw new Error(outcome.problems.join("\n"));
    }
    const entries = (JSON.parse(outcome.index) as { entries: Record<string, unknown>[] }).entries;
    expect(plan(entries, [source], { versions: [] } as never)).toEqual({ items: [], problems: [] });
    expect(audit(entries, [source], { versions: [] } as never)).toBeDefined();
  });
});

const withIndex = (seed: { blobs: Record<string, string>; [member: string]: unknown }) => seed as { blobs: Record<string, string>; index: { text: string } };

describe("the seed with a pod entry", () => {
  test("is carried whole by the edge and without the zip by the app", async () => {
    const source = await sourceOf();
    const seed = (await seedOf([source], [])) as { blobs: Record<string, string>; [member: string]: unknown };
    const hash = sha256(source.files.get("app.sylo") as Uint8Array);
    expect(Object.keys(seed.blobs)).toContain(hash);
    expect(Object.keys(edgeFilesOf(withIndex(seed)).blobs)).toContain(hash);
    expect(Object.keys(appFilesOf(withIndex(seed)).blobs)).not.toContain(hash);
    expect(Object.keys(appFilesOf(withIndex(seed)).blobs).length).toBe(Object.keys(seed.blobs).length - 1);
  });
});

/** A publication of `sources`, signed by a test key, as the seed a build carries; `change` alters the index text before it is signed. */
async function seedOf(sources: Source[], withdrawn: unknown[], change: (indexText: string) => string = (same) => same): Promise<Record<string, unknown>> {
  const made = await built(sources, withdrawn);
  if (!made.ok) {
    throw new Error(made.problems.join("\n"));
  }
  const indexText = change(made.index);
  const indexHash = createHash("sha256").update(indexText).digest("hex");
  const key = testKey("pods", "staging", 1);
  const head = signHead({ key, env: "staging", seq: 1, issued: ISSUED, expires: ISSUED + 30 * DAY_MS, index: unhex(indexHash, 32, "the index hash") });
  return {
    env: "staging",
    keys: [{ generation: 1, publicKey: hex(key.publicKey) }],
    issued: ISSUED,
    head: Buffer.from(head).toString("base64"),
    index: { hash: indexHash, text: indexText },
    blobs: Object.fromEntries([...made.blobs].map(([hash, bytes]) => [hash, Buffer.from(bytes).toString("base64")])),
  };
}

async function seeds(): Promise<Record<string, unknown>> {
  const second = await sourceOf({
    version: 2,
    subtitle: "Reads one page, keeps a longer list",
    code: "export async function read() { return { ok: true, two: true }; }",
  });
  const secondHash = sha256(second.files.get("app.sylo") as Uint8Array);
  const widened = ["https://example.com", "https://api.example.org"];
  return {
    // The app as first published, and the next version with new words and new code and nothing more asked for.
    v1: await seedOf([await sourceOf()], []),
    v2: await seedOf([second], []),
    // The next asks to reach a second address and to send the key there too.
    v3: await seedOf([await sourceOf({ version: 3, net: widened, keyOrigins: widened })], []),
    // The next asks for a capability, and another for a schedule.
    v4: await seedOf(
      [
        await sourceOf({
          version: 4,
          capabilities: [
            { api: "net", why: "Read one public page", origins: ["https://example.com"] },
            { api: "notify", why: "Tell you what changed" },
          ],
        }),
      ],
      [],
    ),
    v5: await seedOf(
      [
        await sourceOf({
          version: 5,
          schedule: [{ run: "read", every: "6h" }],
          capabilities: [
            { api: "net", why: "Read one public page", origins: ["https://example.com"] },
            { api: "background", why: "Check the page on its own" },
          ],
        }),
      ],
      [],
    ),
    // The next asks for the key to be sent as a body too.
    v6: await seedOf([await sourceOf({ version: 6, secrets: [{ name: "api", label: "Page key", origins: ["https://example.com"], body: true }] })], []),
    // A version far ahead that asks for nothing the first did not.
    v7: await seedOf([await sourceOf({ version: 7, subtitle: "Reads one page, keeps a list, and says so" })], []),
    // The second version's zip withdrawn after it was signed: the index names it and lists its withdrawal, as a reader sees a hash taken back.
    withdrawn: await seedOf([second], [], (index) =>
      JSON.stringify({ ...(JSON.parse(index) as object), withdrawn: [{ hash: secondHash, entry: ID, why: "security" }] }),
    ),
  };
}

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
  test("are the ones the build makes now", async () => {
    const now = `${JSON.stringify(await seeds(), null, 2)}\n`;
    // biome-ignore lint/style/noProcessEnv: a maintainer asks for the fixtures to be written again with this variable; no test reads it otherwise.
    if (process.env.UPDATE_HUB_FIXTURES === "1" || !existsSync(FIXTURE)) {
      writeFileSync(FIXTURE, now);
    }
    expect(firstDifference(readFileSync(FIXTURE, "utf8"), now)).toBe("same");
  });
});
