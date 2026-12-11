// The manifest of a Hub tool app (the apps spec, rules 15 and 16) and what the page says from it (the hub spec, rule 17).
import { describe, expect, it } from "vitest";
import {
  abilitiesOfManifest,
  apiOf,
  appUses,
  HUB_APP_MANIFEST,
  isReviewedDay,
  neverOfManifest,
  reachesOfManifest,
  readAppManifest,
  readAppPast,
  utf8Length,
  WRITE_USES,
  writes,
} from "./hub-app.ts";

const tool = {
  name: "summarize",
  says: "Turn rough notes into decisions",
  about: "Lists what was decided",
  takes: [{ name: "notes", about: "The notes", max: 4000, required: true }],
  output: 2000,
};
const text = (patch: Record<string, unknown> = {}) => JSON.stringify({ manifest: 1, tools: [tool], uses: [{ api: "ai", why: "To read the notes" }], ...patch });

describe("readAppManifest", () => {
  it("reads a manifest and says its page from it", () => {
    const read = readAppManifest(text());
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(abilitiesOfManifest(read.manifest)).toEqual(["Turn rough notes into decisions"]);
    expect(reachesOfManifest(read.manifest)).toEqual([{ what: "Sylo's AI", why: "To read the notes" }]);
    expect(writes(read.manifest)).toBe(false);
  });

  it("calls an app that asks for tasks a writer", () => {
    const read = readAppManifest(text({ uses: [{ api: "task", why: "To start a follow up" }] }));
    expect(read.ok && writes(read.manifest)).toBe(true);
  });

  it("reads the three writes to the person's account, says each on the page, and calls the app a writer", () => {
    const read = readAppManifest(
      text({
        uses: [
          { api: "journal.write", why: "To note what it read" },
          { api: "todo.write", why: "To add next steps" },
          { api: "memory.propose", why: "To suggest what it learned" },
        ],
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(writes(read.manifest)).toBe(true);
    expect(reachesOfManifest(read.manifest).map((each) => each.what)).toEqual([
      "Your journal, to add a line",
      "Your to-dos, to add one",
      "Your Mepedia, to suggest a fact you can keep or drop",
    ]);
    // The page's "never" says the app keeps only what it writes where the person allowed it.
    expect(neverOfManifest(read.manifest)).toEqual([
      "Reaches a website on its own",
      "Sees your messages, files or notes",
      "Keeps anything beyond what it writes where you allowed it",
    ]);
  });

  it("kv.stays-read: an app that only keeps its own items is no writer, says so on the page, and does not claim to keep nothing", () => {
    const read = readAppManifest(
      text({
        uses: [
          { api: "ai", why: "To read" },
          { api: "kv", why: "To remember the last price" },
        ],
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(writes(read.manifest)).toBe(false);
    expect(WRITE_USES).not.toContain("kv");
    expect(reachesOfManifest(read.manifest).map((each) => each.what)).toEqual(["Sylo's AI", "Keeps its own saved items in your Drive"]);
    expect(neverOfManifest(read.manifest)).toEqual([
      "Reaches a website on its own",
      "Sees your messages, files or notes",
      "Keeps anything beyond what it writes where you allowed it",
    ]);
  });

  it("notify.stays-read: an app that only sends a notice is no writer, says so on the page in the words of Add, and keeps nothing beyond the notice", () => {
    const read = readAppManifest(
      text({
        uses: [
          { api: "ai", why: "To read" },
          { api: "notify", why: "To tell you when the price drops" },
        ],
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(writes(read.manifest)).toBe(false);
    expect(WRITE_USES).not.toContain("notify");
    expect(reachesOfManifest(read.manifest).map((each) => each.what)).toEqual(["Sylo's AI", "Sends you a notice, at most 10 a day"]);
    expect(neverOfManifest(read.manifest)).toEqual(["Reaches a website on its own", "Sees your messages, files or notes", "Keeps anything after it runs"]);
  });

  it("files.stays-read: an app that keeps its own files is no writer, says what it reads on the page, and does not claim to see every file", () => {
    const read = readAppManifest(
      text({
        tools: [{ ...tool, takes: [{ name: "doc", about: "A file", max: 40, file: true }] }],
        uses: [
          { api: "ai", why: "To read" },
          { api: "files", why: "To keep the scans it makes" },
        ],
      }),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) {
      return;
    }
    expect(writes(read.manifest)).toBe(false);
    expect(WRITE_USES).not.toContain("files");
    expect(reachesOfManifest(read.manifest).map((each) => each.what)).toEqual(["Sylo's AI", "Keeps its own files in your Drive, reads ones you hand it"]);
    // The Hub's core refuses a page whose reach is over 60 characters, so every use's words fit.
    const every = reachesOfManifest({ ...read.manifest, uses: appUses.map((api) => ({ api, why: "x" })) });
    expect(every.map((each) => each.what.length).filter((length) => length > 60)).toEqual([]);
    expect(neverOfManifest(read.manifest)).toEqual([
      "Reaches a website on its own",
      "Sees your messages or notes, or a file you did not hand it",
      "Keeps anything beyond what it writes where you allowed it",
    ]);
  });

  it("files.flag: a flag may say it carries a file only in an app that uses files, and only as a plain true or false", () => {
    const takes = (file: unknown) => [{ name: "doc", about: "A file", max: 40, file }];
    const without = readAppManifest(text({ tools: [{ ...tool, takes: takes(true) }] }));
    expect(without).toEqual({ ok: false, problem: "the tool summarize takes a file but the manifest does not use files" });
    expect(readAppManifest(text({ tools: [{ ...tool, takes: takes(false) }] })).ok).toBe(true);
    expect(readAppManifest(text({ tools: [{ ...tool, takes: takes("yes") }], uses: [{ api: "files", why: "x" }] })).ok).toBe(false);
    const read = readAppManifest(text({ tools: [{ ...tool, takes: takes(true) }], uses: [{ api: "files", why: "To read the scan" }] }));
    expect(read.ok && read.manifest.tools[0]?.takes[0]?.file).toBe(true);
    // A reader that does not know the member (or the use) leaves the entry out, which is the rollback-safe path.
    expect(
      readAppManifest(
        text({
          uses: [
            { api: "files", why: "x" },
            { api: "kv", why: "y" },
          ],
        }),
      ).ok,
    ).toBe(true);
  });

  it("keeps the same three lines of never for an app that writes nothing of its own", () => {
    const read = readAppManifest(text());
    expect(read.ok && neverOfManifest(read.manifest)).toEqual([
      "Reaches a website on its own",
      "Sees your messages, files or notes",
      "Keeps anything after it runs",
    ]);
  });

  it.each([
    ["a read of the journal", "journal.read"],
    ["a read of the facts", "memory.read"],
    ["a read of the to-dos", "todo.read"],
    ["a payment", "pay"],
    ["a send as the person", "send"],
    ["the Vault", "vault"],
    ["a key", "keys"],
    ["a write the list does not have", "memory.write"],
  ])("refuses an app that asks for %s: nothing of that kind is ever offered", (_what, api) => {
    expect(readAppManifest(text({ uses: [{ api, why: "To try" }] })).ok).toBe(false);
  });

  it("reads a day as a reviewed one, and nothing else", () => {
    expect(isReviewedDay("2026-11-04")).toBe(true);
    for (const not of [undefined, null, "", "2026-11", "soon", "2026-11-04T00:00", 20261104, true]) {
      expect(isReviewedDay(not), String(not)).toBe(false);
    }
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown member", text({ extra: 1 })],
    ["another version", text({ manifest: 3 })],
    ["no tools", text({ tools: [] })],
    ["an unknown use", text({ uses: [{ api: "web", why: "To look" }] })],
    [
      "a use twice",
      text({
        uses: [
          { api: "ai", why: "a" },
          { api: "ai", why: "b" },
        ],
      }),
    ],
    ["a tool twice", text({ tools: [tool, tool] })],
    ["a flag twice", text({ tools: [{ ...tool, takes: [tool.takes[0], tool.takes[0]] }] })],
    ["a tool name with capitals", text({ tools: [{ ...tool, name: "Summarize" }] })],
    ["a line break in the words", text({ tools: [{ ...tool, says: "Two\nlines" }] })],
    ["a flag with no room", text({ tools: [{ ...tool, takes: [{ name: "notes", about: "x", max: 0 }] }] })],
  ])("refuses %s", (_what, source) => {
    expect(readAppManifest(source).ok).toBe(false);
  });

  it("refuses a manifest over its size", () => {
    expect(readAppManifest(text({ pad: "x".repeat(17_000) })).ok).toBe(false);
  });
});

describe("utf8Length", () => {
  it("counts bytes the way an encoder would", () => {
    const sample = "a é 漢 😀";
    expect(utf8Length(sample)).toBe(new TextEncoder().encode(sample).length);
  });
});

describe("readAppPast", () => {
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  const earlier = (version: number) => ({ version, bundle: a, manifest: b });

  it("reads no list as no earlier version", () => {
    expect(readAppPast(undefined, 3)).toEqual({ ok: true, past: [] });
    expect(readAppPast([], 3)).toEqual({ ok: true, past: [] });
  });

  it("reads earlier versions newest first, each below the one before and below the entry's", () => {
    expect(readAppPast([earlier(2), earlier(1)], 3)).toEqual({ ok: true, past: [earlier(2), earlier(1)] });
  });

  it.each([
    ["not a list", { 0: earlier(1) }],
    ["an oldest version first", [earlier(1), earlier(2)]],
    ["a version the entry's own", [earlier(20)]],
    ["a version twice", [earlier(2), earlier(2)]],
    ["version zero", [earlier(0)]],
    ["a version that is not whole", [earlier(1.5)]],
    ["a member it does not know", [{ ...earlier(1), why: "x" }]],
    ["no manifest", [{ version: 1, bundle: a }]],
    ["a hash in capitals", [{ version: 1, bundle: "A".repeat(64), manifest: b }]],
    ["a short hash", [{ version: 1, bundle: a, manifest: "abc" }]],
    ["an item that is not an object", ["1"]],
    ["seventeen versions", Array.from({ length: 17 }, (_, i) => earlier(17 - i))],
  ])("refuses %s", (_what, value) => {
    expect(readAppPast(value, 20).ok).toBe(false);
  });
});

describe("manifest.v2-reads: the manifest number is the API an app is given (the apps spec, rule 15)", () => {
  it("reads manifest 1 and manifest 2, refuses 3 and anything that is not a whole 1 or 2, and says the API from the number", () => {
    expect(HUB_APP_MANIFEST).toBe(2);
    const one = readAppManifest(text());
    const two = readAppManifest(text({ manifest: 2 }));
    expect(one.ok && apiOf(one.manifest)).toBe(1);
    expect(two.ok && apiOf(two.manifest)).toBe(2);
    for (const manifest of [0, 3, "2", 1.5, null]) {
      expect(readAppManifest(text({ manifest })), String(manifest)).toMatchObject({ ok: false, problem: expect.stringContaining("breaks its format") });
    }
  });

  it("reads a manifest 2 with the members of manifest 1, and nothing more: the rest of its format arrives with the slices that need it", () => {
    const read = readAppManifest(text({ manifest: 2 }));
    expect(read.ok && abilitiesOfManifest(read.manifest)).toEqual(["Turn rough notes into decisions"]);
    expect(readAppManifest(text({ manifest: 2, tables: [] })).ok).toBe(false);
  });

  it("is skipped by a build that reads only 1: its reader refuses the number, which is the rollback-safe path (apps/hub/SIGNING.md)", () => {
    // A reader pinned to 1 is this reader with the literal 1; the vector is the manifest text it must refuse, byte for byte.
    const vector = '{"manifest":2,"tools":[{"name":"go","says":"Do it","about":"Does it.","takes":[],"output":10}],"uses":[]}';
    expect(readAppManifest(vector).ok).toBe(true);
    const pinned = (source: string) => (JSON.parse(source) as { manifest: unknown }).manifest === 1;
    expect(pinned(vector)).toBe(false);
    expect(pinned(text())).toBe(true);
  });
});
