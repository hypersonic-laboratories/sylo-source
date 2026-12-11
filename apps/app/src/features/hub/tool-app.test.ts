// A Hub app that runs in a sandbox, as this build reads it from the seed (the hub spec, rule 27): its code and manifest checked by their hashes, its page, and what
// the shelves do with it.
import { describe, expect, test, vi } from "vitest";

import { pastOf, readSeed, type SeedBundle } from "./catalogue";
import { compareVersions } from "./code-diff";
import { sha256Hex } from "./hash";
import { permissionRows } from "./how";
import type { PinnedKey } from "./pinned-keys";
import { hashesOf, infoOf } from "./safety";
import seedFile from "./seed/tool-app.fixture.json";
import versionsFile from "./seed/tool-app-versions.fixture.json";
import { shelvesOf } from "./shelves";
import { at } from "./sign.testing";

// `readSeed` reads the build's pin and takes no keys: the fixtures are signed under a test key of their own, which stands in for the pin here (the pinned-keys module is replaced).
const pin = vi.hoisted(() => ({ staging: [] as readonly PinnedKey[], production: [] as readonly PinnedKey[] }));
vi.mock("./pinned-keys", () => ({ PINNED_KEYS: pin }));

const seed = seedFile as unknown as SeedBundle;
// The same app at version 2, listing its first version as its earlier one (apps/hub builds it from real files).
const twice = versionsFile as unknown as SeedBundle;
const NOW = seed.issued + 86_400_000;
const OFFER = { calendar: true, remote: true };

async function read(bundle: SeedBundle) {
  pin.staging = bundle.keys;
  const catalogue = await at(NOW, () => readSeed(bundle, "staging"));
  if ("ok" in catalogue) {
    throw new Error(`refused: ${catalogue.code}`);
  }
  return catalogue;
}

describe("a Hub tool app in the seed", () => {
  test("is read with its manifest and its code, each by its hash", async () => {
    const entry = (await read(seed)).apps.find((each) => each.id === "meeting-notes");
    expect(entry?.isolate?.manifest.tools.map((tool) => tool.name)).toEqual(["summarize"]);
    expect(entry?.isolate?.code).toContain("class MeetingNotes");
    expect(entry?.isolate?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(entry?.isolate?.bytes).toBeGreaterThan(100);
    expect(entry?.abilities.length).toBeGreaterThan(0);
    expect(entry?.reaches.map((reach) => reach.what)).toEqual(["Sylo's AI"]);
  });

  test("is left out when its code is not the file its hash names", async () => {
    const entry = (JSON.parse(seed.index.text) as { entries: { id: string; bundle: string }[] }).entries.find((each) => each.id === "meeting-notes");
    const changed: SeedBundle = { ...seed, blobs: { ...seed.blobs, [entry?.bundle ?? ""]: btoa("export default {}") } };
    const catalogue = await read(changed);
    expect(catalogue.apps.map((each) => each.id)).not.toContain("meeting-notes");
    expect(catalogue.skipped.some((each) => each.id === "meeting-notes")).toBe(true);
  });

  test("is listed on the shelves although this build ships no screen for it", async () => {
    const catalogue = await read(seed);
    const shelves = shelvesOf(catalogue, () => false, OFFER);
    expect(shelves.apps.map((each) => each.id)).toEqual(["meeting-notes"]);
  });

  test("an app of the build's own kind is still listed only while the build ships it", async () => {
    const catalogue = await read(seed);
    const plain = { ...catalogue.apps[0]!, id: "other", app: "other" } as (typeof catalogue.apps)[number];
    const { isolate: _, ...without } = plain;
    const shelves = shelvesOf({ ...catalogue, apps: [without as typeof plain] }, () => false, OFFER);
    expect(shelves.apps).toEqual([]);
  });

  test("lists nothing a skill's rows would, since it asks for no commands", async () => {
    expect(permissionRows([])).toEqual([]);
  });

  test("shows its code and tools hashes beside its picture's, and its size and sandbox with the facts of its page", async () => {
    const entry = (await read(seed)).apps.find((each) => each.id === "meeting-notes");
    const isolate = entry?.isolate;
    expect(entry && isolate).toBeTruthy();
    if (entry === undefined || isolate === undefined) return;
    const hashes = hashesOf(entry).map((row) => row.value);
    expect(hashes).toContain(isolate.codeHash);
    expect(hashes).toContain(isolate.manifestHash);
    const facts = infoOf(entry).map(([label, value]) => `${label}: ${value}`);
    expect(facts.some((line) => /^Size: \d+ KB$/.test(line))).toBe(true);
    expect(facts).toContain("Runs: In a sandbox");
  });
});

describe("a Hub tool app that lists its earlier versions", () => {
  const entryOf = async (bundle: SeedBundle) => (await read(bundle)).apps.find((each) => each.id === "meeting-notes");
  const listed = () =>
    (JSON.parse(twice.index.text) as { entries: { past: { version: number; bundle: string; manifest: string }[] }[] }).entries[0]?.past ?? [];

  test("is read with each earlier version's code and manifest, each by its hash", async () => {
    const entry = await entryOf(twice);
    expect(entry?.version).toBe(2);
    expect(entry?.isolate?.past.map((past) => past.version)).toEqual([1]);
    const first = entry?.isolate?.past[0];
    expect(first?.codeHash).toBe(listed()[0]?.bundle);
    expect(first?.manifestHash).toBe(listed()[0]?.manifest);
    expect(first?.code).toContain("const LIMIT = 12;");
    expect(entry?.isolate?.code).toContain("const LIMIT = 20;");
    expect(first?.manifest.uses.map((use) => use.api)).toEqual(["ai"]);
  });

  test("has no history when the app has one version", async () => {
    expect((await entryOf(seed))?.isolate?.past).toEqual([]);
    expect(compareVersions(1, (await entryOf(seed))?.isolate as never)).toBeUndefined();
  });

  describe("the earlier versions as the page reads them from a seed", () => {
    const text = (value: string) => new TextEncoder().encode(value);
    const manifest = JSON.stringify({ manifest: 1, tools: [{ name: "go", says: "Do it", about: "Does it.", takes: [], output: 10 }], uses: [] });
    const code = "export default class {}\n";
    const files = { code: sha256Hex(text(code)), manifest: sha256Hex(text(manifest)) };
    const bundle = (blobs: Record<string, string>): SeedBundle => ({ ...seed, blobs });
    const whole = { [files.code]: btoa(code), [files.manifest]: btoa(manifest) };
    const entry = (past: unknown) => ({ version: 3, past });
    const one = { version: 2, bundle: files.code, manifest: files.manifest };
    const none = new Set<string>();

    test("reads a version whose files are the ones their hashes name", async () => {
      expect(pastOf(bundle(whole), entry([one]), none)).toMatchObject([{ version: 2, codeHash: files.code, manifestHash: files.manifest, code }]);
    });

    test("leaves out a version whose code is not the file its hash names", async () => {
      expect(pastOf(bundle({ ...whole, [files.code]: btoa("export default {}") }), entry([one]), none)).toEqual([]);
    });

    test("leaves out a version whose manifest does not read, and one whose file the seed lacks", async () => {
      expect(pastOf(bundle({ ...whole, [files.manifest]: btoa("not json") }), entry([one]), none)).toEqual([]);
      expect(pastOf(bundle({ [files.code]: whole[files.code] as string }), entry([one]), none)).toEqual([]);
    });

    test("leaves out a version that was withdrawn, and keeps the others", async () => {
      const older = "export default class Older {}\n";
      const olderHash = sha256Hex(text(older));
      const blobs = bundle({ ...whole, [olderHash]: btoa(older) });
      const past = [one, { version: 1, bundle: olderHash, manifest: files.manifest }];
      expect(pastOf(blobs, entry(past), none).map((each) => each.version)).toEqual([2, 1]);
      expect(pastOf(blobs, entry(past), new Set([files.code])).map((each) => each.version)).toEqual([1]);
      expect(pastOf(blobs, entry(past), new Set([olderHash])).map((each) => each.version)).toEqual([2]);
      expect(pastOf(blobs, entry(past), new Set([files.manifest]))).toEqual([]);
    });

    test("shows no history from a list that breaks the rule", async () => {
      for (const past of [[{ ...one, version: 3 }], "past", [{ version: 1 }], [{ ...one, extra: 1 }], [one, one]]) {
        expect(pastOf(bundle(whole), entry(past), none)).toEqual([]);
      }
    });

    test("shows nothing for an entry with no list", async () => {
      expect(pastOf(bundle(whole), { version: 3 }, none)).toEqual([]);
    });
  });

  test("sets the version on the page against the one before: lines added and removed, and what it now asks for", async () => {
    const entry = await entryOf(twice);
    const isolate = entry?.isolate;
    if (entry === undefined || isolate === undefined) throw new Error("no app");
    const compared = compareVersions(entry.version, isolate);
    expect(compared?.since).toBe(1);
    expect(compared?.rows).toEqual([
      { version: 2, hash: isolate.codeHash.slice(0, 8), current: true },
      { version: 1, hash: isolate.past[0]?.codeHash.slice(0, 8), current: false },
    ]);
    expect(compared?.code).toMatchObject({ added: 2, removed: 2 });
    expect(
      compared?.code?.file.hunks
        .flatMap((hunk) => hunk.lines)
        .filter((line) => line.kind !== "ctx")
        .map((line) => `${line.kind}:${line.text}`),
    ).toEqual(["del:const LIMIT = 12;", "add:const LIMIT = 20;", expect.stringMatching(/^del:.*in these notes\."/), expect.stringMatching(/^add:.*here\."/)]);
    expect(compared?.asks).toEqual([
      { text: "The tool summarize now takes --tone" },
      { text: "Now asks for Your tasks", note: "To start a task for you when you ask.", care: true },
    ]);
  });

  test("lists the earlier versions' hashes among the page's hashes", async () => {
    const entry = await entryOf(twice);
    if (entry === undefined) throw new Error("no app");
    const rows = hashesOf(entry);
    expect(rows.map((row) => row.label)).toEqual(expect.arrayContaining(["Code", "Tools", "Code, version 1", "Tools, version 1"]));
    expect(rows.find((row) => row.label === "Code, version 1")?.value).toBe(listed()[0]?.bundle);
  });
});
