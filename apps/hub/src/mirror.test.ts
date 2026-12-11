import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGING_APP_HOST } from "@sylo/protocol/deployments";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { hashesOf, sha256 } from "./build.ts";
import { readContent, type Source } from "./content.ts";
import { core } from "./core.ts";
import { buildCurrent } from "./current.ts";
import { audit, type MirrorItem, plan, sync, verify } from "./mirror.ts";
import { MIRROR_BASE, MIRROR_FOLDER, mirrorAddress, mirrorProblem } from "./mirror-address.ts";
import { inCi, loadRecord, type PublishedRecord, readRecord, recordProblem, recordText, rewrittenSince, withItems } from "./mirror-record.ts";
import { isPrivateHost, looksLikeKey, scan, TOKEN_SHAPES } from "./mirror-scan.ts";
import { SEEDS } from "./seed.ts";

type Entry = { [member: string]: unknown };

let indexEntries: Entry[];
let indexHash: string;
beforeAll(async () => {
  const built = await buildCurrent(await core());
  if (!built.ok) {
    throw new Error(built.problems.join("\n"));
  }
  // An unlisted entry (the hub spec, rule 29) is not in the public mirror: its source is its zip's address on the Hub.
  indexEntries = (JSON.parse(built.index) as { entries: Entry[] }).entries.filter((each) => each.listed !== false);
  indexHash = built.indexHash;
});

const scratch: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "hub-mirror-"));
  scratch.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
/** The armor line of a private key, assembled here so that no line of source holds one for a secret scanner to take for the start of a key. */
const armor = (name: string): string => ["-----", "BEGIN ", name, "-----"].join("");
/** A WebP of the given size: its chunk, zeros for pixels. */
const riff = (chunk: string, size = 24): Uint8Array => {
  const body = new Uint8Array(size);
  body.set(bytes("RIFF"), 0);
  new DataView(body.buffer).setUint32(4, body.length - 8, true);
  body.set(bytes("WEBP"), 8);
  body.set(bytes(chunk), 12);
  new DataView(body.buffer).setUint32(16, size - 20, true);
  return body;
};
/** The size of a WebP whose only chunk is `tag`: the format fixes the size of these chunks, and the others are free. */
const FIXED_CHUNK = new Map([
  ["VP8X", 10],
  ["ANIM", 6],
]);
const exactly = (tag: string): number => 20 + (FIXED_CHUNK.get(tag) ?? 4);
const PICTURE = riff("VP8 ");
const none: PublishedRecord = { versions: [] };
const real = () => audit(indexEntries, readContent().sources, loadRecord());
const written = (root: string, items: readonly MirrorItem[], record: PublishedRecord, refused: ReadonlyMap<string, string> = new Map()) =>
  sync(root, { items, refused, record, indexHash, withdrawn: new Set() });

describe("an entry's address in the public mirror", () => {
  test("is the mirror's folder of the entry's own kind, id and version", () => {
    expect(mirrorAddress("skill", "audit", 3)).toBe(`${MIRROR_BASE}/skills/audit/v3`);
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 3, source: `${MIRROR_BASE}/skills/audit/v3` })).toBeUndefined();
  });

  test("fails an entry with no address", () => {
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 3 })).toMatch(/no mirror address/);
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 3, source: "" })).toMatch(/no mirror address/);
  });

  test("fails an address of another version than the entry's", () => {
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 4, source: `${MIRROR_BASE}/skills/audit/v3` })).toMatch(/version 4 .* of version 3/);
  });

  test("fails an address outside the mirror, another entry's address, and another kind's folder", () => {
    const old = "https://github.com/hypersonic-laboratories/sylo-cloud/tree/main/apps/hub/content/skills/audit";
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 1, source: old })).toMatch(/outside the public mirror/);
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 1, source: `${MIRROR_BASE}/skills/remind-me/v1` })).toMatch(/is the one of this entry/);
    expect(mirrorProblem({ id: "audit", kind: "skill", version: 1, source: `${MIRROR_BASE}/souls/audit/v1` })).toMatch(/is the one of this entry/);
  });

  test("is what every entry of the catalogue carries, and of the signed seed every build ships", () => {
    expect(indexEntries.length).toBeGreaterThan(0);
    for (const entry of indexEntries) {
      expect(mirrorProblem(entry), `${String(entry.id)} ${String(mirrorProblem(entry))}`).toBeUndefined();
    }
    const indexDir = join(fileURLToPath(SEEDS), "staging", "index");
    const [name, ...others] = readdirSync(indexDir);
    expect(others).toEqual([]);
    const seed = JSON.parse(readFileSync(join(indexDir, name ?? ""), "utf8")) as { entries: Entry[] };
    const listedEntries = seed.entries.filter((each) => each.listed !== false);
    expect(listedEntries.map((each) => each.id)).toEqual(indexEntries.map((each) => each.id));
    for (const entry of listedEntries) {
      expect(mirrorProblem(entry), `the seed's ${String(entry.id)} ${String(mirrorProblem(entry))}`).toBeUndefined();
    }
  });

  test("is a folder the mirror's record lists, for every item of every seed a build ships: a link to the mirror cannot be a link to nothing", () => {
    const listed = new Set(loadRecord().versions.map((each) => `${MIRROR_FOLDER[each.kind]}/${each.id}/v${each.version}`));
    const shipped = {
      "the Hub's own seed": join(fileURLToPath(SEEDS), "staging", "index", readdirSync(join(fileURLToPath(SEEDS), "staging", "index"))[0] ?? ""),
      "the app's seed": fileURLToPath(new URL("../../app/src/features/hub/seed/staging.seed", import.meta.url)),
      "the edge's seed": fileURLToPath(new URL("../../edge/src/skills/seed-staging.ts", import.meta.url)),
    };
    for (const [name, file] of Object.entries(shipped)) {
      const folders = [...readFileSync(file, "utf8").matchAll(/sylo-hub-source\/tree\/main\/([a-z]+\/[a-z0-9-]+\/v\d+)/g)].map((each) => each[1] ?? "");
      expect(folders.length, `${name} carries a source for each of the ${indexEntries.length} items`).toBe(indexEntries.length);
      for (const folder of folders) {
        expect(listed.has(folder), `${name}: ${folder} is a folder of the mirror's record`).toBe(true);
      }
    }
  });

  test("is the address the app opens out for: its allow-list names this mirror", () => {
    const link = readFileSync(fileURLToPath(new URL("../../app/src/features/hub/source.ts", import.meta.url)), "utf8");
    expect(link).toContain(`"${MIRROR_BASE}/"`);
  });
});

describe("what the mirror holds for the catalogue", () => {
  test("is every entry of every kind, a folder per version, whose files are exactly the bytes the entry's hashes cover, and nothing is refused", () => {
    const audited = real();
    expect(audited.problems).toEqual([]);
    expect([...audited.refused]).toEqual([]);
    for (const entry of indexEntries) {
      const item = audited.items.find((each) => each.kind === entry.kind && each.id === entry.id && each.version === entry.version);
      expect(item, `${String(entry.id)} is in the mirror`).toBeDefined();
      expect(entry.source).toBe(`${MIRROR_BASE}/${item?.path}`);
      const held = new Set([...(item?.files.values() ?? [])].map((file) => sha256(file)));
      for (const hash of hashesOf(entry)) {
        expect(held.has(hash), `${String(entry.id)}: ${hash} is a file of ${item?.path}`).toBe(true);
      }
    }
    expect([...new Set(audited.items.map((each) => each.kind))].sort()).toEqual(["app", "skill", "soul"]);
  });

  test("holds a native app's page as it holds a bundled app's code", () => {
    const { items } = real();
    expect([...(items.find((each) => each.id === "remote")?.files.keys() ?? [])]).toContain("entry.json");
    expect([...(items.find((each) => each.id === "meeting-notes")?.files.keys() ?? [])]).toEqual(expect.arrayContaining(["app.js", "manifest.json"]));
  });

  test("refuses an entry whose address is not its own, a hash no file has, and a file no hash covers", () => {
    const source: Source = {
      folder: "skills",
      name: "x",
      authored: {},
      entry: bytes("{}"),
      files: new Map([
        ["body.md", bytes("body")],
        ["stray.md", bytes("stray")],
      ]),
    };
    const entry = { id: "x", kind: "skill", version: 2, source: `${MIRROR_BASE}/skills/x/v2`, body: sha256(bytes("body")) };
    expect(plan([entry], [source], none).problems).toEqual([expect.stringMatching(/stray\.md is not covered by any hash/)]);
    expect(plan([{ ...entry, body: sha256(bytes("other")) }], [source], none).problems.join("\n")).toMatch(/no file of its folder has those bytes/);
    expect(plan([{ ...entry, source: `${MIRROR_BASE}/skills/x/v1` }], [source], none).problems.join("\n")).toMatch(/version 2 .* of version 1/);
    expect(plan([entry], [], none).problems.join("\n")).toMatch(/no folder of content/);
  });
});

/** An app of one version whose code and manifest are given, and the entry that names them. */
function app(version: number, code: string, manifest: string, earlier: { version: number; code: string; manifest: string }[] = []) {
  const files = new Map<string, Uint8Array>([
    ["app.js", bytes(code)],
    ["manifest.json", bytes(manifest)],
    ["picture.webp", PICTURE],
  ]);
  for (const each of earlier) {
    files.set(`v${each.version}.js`, bytes(each.code));
    files.set(`v${each.version}.json`, bytes(each.manifest));
  }
  const source: Source = {
    folder: "apps",
    name: "tool",
    authored: { past: earlier.map((each) => ({ version: each.version, bundle: `v${each.version}.js`, manifest: `v${each.version}.json` })) },
    entry: bytes(`{"version":${version}}`),
    files,
  };
  const entry = {
    id: "tool",
    kind: "app",
    version,
    source: mirrorAddress("app", "tool", version),
    picture: sha256(PICTURE),
    bundle: sha256(bytes(code)),
    manifest: sha256(bytes(manifest)),
    ...(earlier.length === 0
      ? {}
      : { past: earlier.map((each) => ({ version: each.version, bundle: sha256(bytes(each.code)), manifest: sha256(bytes(each.manifest)) })) }),
  };
  return { source, entry };
}

describe("a published version is never planned again", () => {
  test("an app's first version bump publishes the new folder and leaves the published one as it is, though the manifest did not change", () => {
    // The real mirror's layout: every version of the real catalogue, written once.
    const root = temp();
    const first = real();
    written(root, first.items, loadRecord());
    const code = readFileSync(join(root, "apps/meeting-notes/v1/app.js"), "utf8");
    const manifest = readFileSync(join(root, "apps/meeting-notes/v1/manifest.json"), "utf8");
    // v2 changes the code only: its manifest has the very bytes of v1's, which the content folder holds twice (as manifest.json and as v1.json).
    const next = app(2, `${code}\n// v2\n`, manifest, [{ version: 1, code, manifest }]);
    const record = loadRecord();
    // The real app: its v1 is in the record, so v1 is checked and not planned.
    const asReal = { ...next, source: { ...next.source, name: "meeting-notes" } };
    const entry = {
      ...next.entry,
      id: "meeting-notes",
      source: mirrorAddress("app", "meeting-notes", 2),
      picture: sha256(readFileSync(join(root, "apps/meeting-notes/v1/picture.webp"))),
    };
    const files = new Map(asReal.source.files);
    files.set("picture.webp", readFileSync(join(root, "apps/meeting-notes/v1/picture.webp")));
    const recorded = readRecord(recordText(record));
    const planned = plan([entry], [{ ...asReal.source, files }], recorded);
    expect(planned.problems).toEqual([]);
    expect(planned.items.map((each) => each.path)).toEqual(["apps/meeting-notes/v2"]);
    const [v2] = planned.items;
    expect([...(v2?.files.keys() ?? [])].sort()).toEqual(["app.js", "entry.json", "manifest.json", "picture.webp"]);
    expect(sha256(v2?.files.get("manifest.json") ?? new Uint8Array())).toBe(sha256(bytes(manifest)));

    // Recorded, it is written beside v1, and v1 is untouched; the root lists both.
    const withV2 = withItems(recorded, planned.items);
    const again = audit([entry], [{ ...asReal.source, files }], withV2);
    expect([...again.refused]).toEqual([]);
    const before = readFileSync(join(root, "apps/meeting-notes/v1/app.js"));
    const result = written(root, again.items, withV2);
    expect(result).toMatchObject({ added: ["apps/meeting-notes/v2"], kept: [], conflicts: [] });
    expect(readFileSync(join(root, "apps/meeting-notes/v1/app.js"))).toEqual(before);
    expect(readdirSync(join(root, "apps/meeting-notes/v1")).sort()).toEqual(["app.js", "entry.json", "manifest.json", "picture.webp"]);
    expect(readFileSync(join(root, "apps/meeting-notes/v2/manifest.json"))).toEqual(Buffer.from(bytes(manifest)));
    expect(verify(root, planned.items)).toEqual([]);
    const listed = (JSON.parse(readFileSync(join(root, "catalogue.json"), "utf8")) as { items: { path: string }[] }).items.map((each) => each.path);
    expect(listed).toEqual(expect.arrayContaining(["apps/meeting-notes/v1", "apps/meeting-notes/v2"]));
    expect(readFileSync(join(root, "LICENSE"), "utf8")).toMatch(/^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/);
  });

  test("an earlier version the record has never seen is published once, its files named as they sit beside the entry", () => {
    const next = app(2, "code two", "manifest", [{ version: 1, code: "code one", manifest: "manifest" }]);
    const planned = plan([next.entry], [next.source], none);
    expect(planned.problems).toEqual([]);
    expect(planned.items.map((each) => [each.path, [...each.files.keys()].sort()])).toEqual([
      ["apps/tool/v2", ["app.js", "entry.json", "manifest.json", "picture.webp"]],
      ["apps/tool/v1", ["v1.js", "v1.json"]],
    ]);
  });

  test("an earlier version whose record lacks the code the index names is a problem", () => {
    const next = app(2, "code two", "manifest", [{ version: 1, code: "code one", manifest: "manifest" }]);
    const other = app(1, "other code", "manifest");
    const record = withItems(none, plan([other.entry], [other.source], none).items);
    expect(plan([next.entry], [next.source], record).problems.join("\n")).toMatch(/version 1 is in the record without the code or manifest/);
  });
});

describe("a change to a published version fails before it merges", () => {
  test("the version of the real catalogue are all recorded, byte for byte", () => {
    const record = loadRecord();
    expect(record.versions.length).toBeGreaterThanOrEqual(indexEntries.length);
    for (const item of real().items) {
      expect(recordProblem(item, record), item.path).toBeUndefined();
    }
  });

  test("an edit without a new version is refused for that version alone, naming the file and what to do", () => {
    const one = app(1, "code", "manifest");
    const record = withItems(none, plan([one.entry], [one.source], none).items);
    const edited = app(1, "code, edited", "manifest");
    const audited = audit([edited.entry], [edited.source], record);
    expect([...audited.refused.keys()]).toEqual(["apps/tool/v1"]);
    expect(audited.refused.get("apps/tool/v1")).toMatch(/has changed \(app\.js\).*bump its `version`/);
  });

  test("a version the record lacks is refused until it is recorded, which is the one thing that adds to the record", () => {
    const one = app(1, "code", "manifest");
    const audited = audit([one.entry], [one.source], none);
    expect(audited.refused.get("apps/tool/v1")).toMatch(/not in the record.*mirror --record/);
    const next = withItems(none, audited.items);
    expect([...audit([one.entry], [one.source], next).refused]).toEqual([]);
  });

  test("the record never changes a version in it, keeps its order, and refuses a duplicate or disorder", () => {
    const one = app(1, "code", "manifest");
    const two = app(2, "code two", "manifest");
    const record = withItems(none, plan([one.entry], [one.source], none).items);
    const edited = app(1, "code, edited", "manifest");
    expect(withItems(record, plan([edited.entry], [edited.source], none).items)).toEqual(record);
    const both = withItems(record, plan([two.entry], [two.source], record).items);
    expect(both.versions.map((each) => each.version)).toEqual([1, 2]);
    expect(() => readRecord(JSON.stringify({ versions: [both.versions[1], both.versions[0]] }))).toThrow(/not in order/);
    expect(() => readRecord(JSON.stringify({ versions: [both.versions[0], both.versions[0]] }))).toThrow(/twice|not in order/);
  });

  test("a record that gives up or rewrites what main holds is refused", () => {
    const repo = temp();
    mkdirSync(join(repo, "apps/hub"), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    const one = app(1, "code", "manifest");
    const record = withItems(none, plan([one.entry], [one.source], none).items);
    git("init", "--quiet", "-b", "main");
    writeFileSync(join(repo, "apps/hub/mirror-record.json"), recordText(record));
    git("add", ".");
    git("commit", "--quiet", "-m", "record");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    const cwd = join(repo, "apps/hub");
    expect(rewrittenSince(record, cwd, false)).toEqual([]);
    const first = record.versions[0];
    if (first === undefined) {
      throw new Error("no version");
    }
    expect(rewrittenSince({ versions: [{ ...first, files: { ...first.files, "app.js": "0".repeat(64) } }] }, cwd, false).join("\n")).toMatch(/other hashes/);
    expect(rewrittenSince({ versions: [] }, cwd, false).join("\n")).toMatch(/gone from the record/);
    const grown = withItems(record, plan([app(2, "two", "manifest").entry], [app(2, "two", "manifest").source], record).items);
    expect(rewrittenSince(grown, cwd, false)).toEqual([]);
    // Not a checkout with a main to compare to: nothing to say.
    expect(rewrittenSince({ versions: [] }, tmpdir(), false)).toEqual([]);
  });

  test("the record committed in this checkout is not a rewrite of the one on main", () => {
    expect(rewrittenSince(loadRecord())).toEqual([]);
  });

  describe("in a pull request's merge checkout, which has no origin/main", () => {
    const gitIn = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    /** `main` holds v1 and its record; a branch edits v1 WITHOUT a new version and edits the record to match; the checkout is their merge, like CI's. */
    const mergeCheckout = () => {
      const repo = temp();
      const git = (...args: string[]) => gitIn(repo, ...args);
      const record = join(repo, "apps/hub/mirror-record.json");
      mkdirSync(join(repo, "apps/hub"), { recursive: true });
      const published = app(1, "code", "manifest");
      const before = withItems(none, plan([published.entry], [published.source], none).items);
      git("init", "--quiet", "-b", "main");
      writeFileSync(record, recordText(before));
      git("add", ".");
      git("commit", "--quiet", "-m", "main has the record");
      git("checkout", "--quiet", "-b", "pr");
      const edited = app(1, "code, edited", "manifest");
      const rewritten = withItems(none, plan([edited.entry], [edited.source], none).items);
      writeFileSync(record, recordText(rewritten));
      git("commit", "--quiet", "-am", "the same version, other bytes, and a record that agrees");
      git("checkout", "--quiet", "main");
      writeFileSync(join(repo, "other.txt"), "main moved on\n");
      git("add", ".");
      git("commit", "--quiet", "-m", "main moves");
      git("merge", "--quiet", "--no-ff", "pr", "-m", "merge ref");
      return { repo, published, edited, before, rewritten };
    };

    test("an un-bumped edit of a published version with its record hash edited to match is refused", () => {
      const { repo, edited, before, rewritten } = mergeCheckout();
      // Alone, the record cannot tell: the edited record agrees with the edited bytes.
      expect([...audit([edited.entry], [edited.source], rewritten).refused.keys()]).toEqual([]);
      expect(audit([edited.entry], [edited.source], rewritten).problems).toEqual([]);
      // Against main's record, which is the merge's first parent, it is a rewrite, in CI and out of it.
      const cwd = join(repo, "apps/hub");
      for (const strict of [true, false]) {
        expect(rewrittenSince(rewritten, cwd, strict).join("\n"), `strict ${strict}`).toMatch(/app\/tool\/v1 has other hashes/);
      }
      expect(rewrittenSince(before, cwd, true)).toEqual([]);
    });

    test("fails when there is no base to compare with in CI, and passes only outside it", () => {
      const { repo, rewritten } = mergeCheckout();
      const shallow = join(temp(), "clone");
      execFileSync("git", ["clone", "--quiet", "--depth", "1", `file://${repo}`, shallow], { stdio: "ignore" });
      gitIn(shallow, "remote", "remove", "origin");
      const cwd = join(shallow, "apps/hub");
      expect(rewrittenSince(rewritten, cwd, true).join("\n")).toMatch(/no commit to compare.*fetch-depth: 2/);
      expect(rewrittenSince(rewritten, cwd, false)).toEqual([]);
      // Not a git checkout at all.
      expect(rewrittenSince(rewritten, tmpdir(), true)).toHaveLength(1);
    });

    test("fails, in CI, when the base lists the record but its bytes cannot be read (a checkout without blobs)", () => {
      const { repo, before, rewritten } = mergeCheckout();
      gitIn(repo, "config", "uploadpack.allowFilter", "true");
      const blobless = join(temp(), "clone");
      execFileSync("git", ["clone", "--quiet", "--depth", "2", "--filter=blob:none", `file://${repo}`, blobless], { stdio: "ignore" });
      gitIn(blobless, "remote", "remove", "origin");
      const cwd = join(blobless, "apps/hub");
      // The base's record is listed, and its blob is not here and cannot be fetched.
      expect(gitIn(blobless, "ls-tree", "--name-only", "HEAD^1", "apps/hub/mirror-record.json").trim()).toBe("apps/hub/mirror-record.json");
      expect(() => gitIn(blobless, "show", "HEAD^1:apps/hub/mirror-record.json")).toThrow();
      for (const record of [rewritten, before]) {
        expect(rewrittenSince(record, cwd, true).join("\n")).toMatch(/record of published versions cannot be read from HEAD\^1/);
      }
      expect(rewrittenSince(rewritten, cwd, false)).toEqual([]);
    });

    test("a first run, when main has no record yet, compares with an empty one", () => {
      const repo = temp();
      const git = (...args: string[]) => gitIn(repo, ...args);
      mkdirSync(join(repo, "apps/hub"), { recursive: true });
      git("init", "--quiet", "-b", "main");
      writeFileSync(join(repo, "README"), "x");
      git("add", ".");
      git("commit", "--quiet", "-m", "main, no record");
      git("checkout", "--quiet", "-b", "pr");
      const one = app(1, "code", "manifest");
      const added = withItems(none, plan([one.entry], [one.source], none).items);
      writeFileSync(join(repo, "apps/hub/mirror-record.json"), recordText(added));
      git("add", ".");
      git("commit", "--quiet", "-m", "record");
      git("checkout", "--quiet", "main");
      writeFileSync(join(repo, "other.txt"), "x");
      git("add", ".");
      git("commit", "--quiet", "-m", "main moves");
      git("merge", "--quiet", "--no-ff", "pr", "-m", "merge ref");
      expect(rewrittenSince(added, join(repo, "apps/hub"), true)).toEqual([]);
    });

    test("the environment decides whether a missing base is a failure", () => {
      expect(inCi({ SYLO_TESTS: "pull-request" })).toBe(true);
      expect(inCi({ CI: "true" })).toBe(true);
      expect(inCi({})).toBe(false);
    });
  });
});

describe("what is not public source", () => {
  const found = (name: string, text: string) => scan(new Map([[name, bytes(text)]])).map((each) => each.rule);

  test("is nothing in the Hub's content", () => {
    const files = new Map<string, Uint8Array>();
    for (const item of real().items) {
      for (const [name, file] of item.files) {
        files.set(`${item.path}/${name}`, file);
      }
    }
    expect(scan(files)).toEqual([]);
  });

  test("is found by what it is, and a finding never holds the text", () => {
    expect(found("body.md", armor("OPENSSH PRIVATE KEY"))).toEqual(["a private key"]);
    expect(found("body.md", `token ghp_${"a1".repeat(12)}`)).toContain("a token or API key");
    expect(found("body.md", `key sk-${"Ab3".repeat(10)}`)).toContain("a token or API key");
    expect(found("body.md", `key AKIA${"AB12".repeat(4)} and ASIA${"AB12".repeat(4)}`)).toContain("a token or API key");
    expect(found("entry.json", '{"password": "hunter2hunter2hunter2"}')).toContain("a secret assigned to a name");
    expect(found("body.md", "mail maya@example.com")).toContain("an email address");
    expect(found("body.md", "at 10.0.0.12")).toContain("an IP address");
    expect(found("app.js", 'const p = "/Users/maya/x"')).toContain("a path on someone's machine");
    expect(JSON.stringify(scan(new Map([["a.md", bytes("token ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaa")]])))).not.toContain("ghp_");
  });

  test("includes the shapes of a Cloudflare token, an AWS secret key and a hex id of any long length", () => {
    expect(found("body.md", `CLOUDFLARE ${"Ab3dE".repeat(8)}`)).toContain("a long mixed-case secret");
    expect(found("body.md", `aws ${"aB3/".repeat(10)}`)).toContain("a long mixed-case secret");
    for (const length of [24, 32, 40, 64, 96]) {
      expect(found("body.md", `id ${"a1b2c3d4".repeat(12).slice(0, length)}`), `${length} hex`).toContain("a hex id (24 or more hex digits)");
    }
    expect(found("body.md", "the-quick-brown-fox-jumps-over-the-lazy-dog-again")).toEqual([]);
  });

  test("is an email address in text, in any case and with a one-letter domain label", () => {
    for (const address of [
      "maya@example.com",
      "a.b@sylo.im",
      "jo@sylo.im",
      "MAYA@EXAMPLE.COM",
      "Jack@Sylo.Com",
      "ops@Sylo.Io",
      "jo@Sylo.Io",
      "jack@x.com",
      "Jim@x.Com",
      "maya@mail.x.com",
      "me@163.com",
      "a.b@example.co.uk",
    ]) {
      expect(found("body.md", `write to ${address} now`), address).toEqual(["an email address"]);
      expect(found("body.md", `<a href="mailto:${address}">`), address).toEqual(["an email address"]);
    }
    // As written in markdown, a URL, HTML, a string or by an input method: the address a reader sees is the one that counts.
    // biome-ignore-start lint/security/noSecrets: escaped forms of a made-up address, never a secret.
    for (const form of [
      "_jack@sylo.im_",
      "__jack@sylo.im__",
      "bob@x.com",
      "_bob@x.com_",
      "https://cal.com/book?to=jack%40sylo.im",
      "jack&#64;sylo.im",
      "jack&#x40;sylo.im",
      "jack&commat;sylo.im",
      "jack\\@sylo.im",
      '{"to":"jack\\u0040sylo.im"}',
      "jack\uFF20sylo.im",
      "\uFF4A\uFF41\uFF43\uFF4B@sylo.im",
      "jack\u200B@sylo.im",
      "jack@sylo\u00AD.im",
    ]) {
      expect(found("body.md", `write to ${form} now`), form).toEqual(["an email address"]);
    }
    // biome-ignore-end lint/security/noSecrets: escaped forms.
    // Any letter counts in written text: an IDN address, and a Cyrillic lookalike (\u0443 and \u0430 are Cyrillic) in the domain or the local part.
    for (const address of ["jack@b\u00FCcher.de", "j\u00E4ck@sylo.im", "jack@s\u0443lo.im", "j\u0430ck@sylo.im", "_jack@b\u00FCcher.de_"]) {
      expect(found("body.md", `write to ${address} now`), address).toEqual(["an email address"]);
    }
    // Pictures keep the ASCII rule: a non-ASCII letter among bytes is no address.
    expect(scan(new Map([["p.webp", bytes("jack@b\u00FCcher.de")]])).map((each) => each.rule)).not.toContain("an email address");
    for (const notAddress of ["the @mention of a name", "a@b", "name@", "see x.com for more"]) {
      expect(found("body.md", notAddress), notAddress).toEqual([]);
    }
  });

  // One synthetic sample per row of TOKEN_SHAPES, built from repeats so none is a credential. A provider added to the table without a sample fails the first test.
  const grow = (stem: string, body: string, length: number): string => stem + body.repeat(Math.ceil(length / body.length)).slice(0, length);
  // biome-ignore-start lint/security/noSecrets: synthetic samples built from repeats, never a credential.
  const TokenSamples = new Map<string, string>([
    ["GitHub", grow("ghp_", "aB3dE5", 36)],
    ["GitLab", grow("glpat-", "xY7kQ9_", 20)],
    ["Hugging Face", grow("hf_", "aB3dE5fG", 34)],
    ["OpenAI, Anthropic and OpenRouter", grow("sk-ant-api03-", "xY7kQ9", 40)],
    ["Stripe", grow("sk_live_", "aB3dE5", 24)],
    ["Slack", grow("xoxb-", "1234567890-", 24)],
    ["AWS access key id", grow("AKIA", "AB12", 16)],
    ["Google", grow("AIza", "xY7kQ9mN", 35)],
    ["npm", grow("npm_", "aB3dE5", 36)],
    ["Telegram", grow("123456789:AA", "xY7kQ9_", 35)],
    ["Discord", `${grow("M", "TA1xY7", 24)}.${grow("", "Gabc", 6)}.${grow("", "xY7kQ9mN", 30)}`],
    ["Resend", grow("re_", "xY7kQ9_", 32)],
    ["SendGrid", `SG.${grow("", "xY7kQ9", 22)}.${grow("", "aB3dE5", 43)}`],
    ["a signed token (JWT)", `eyJ${grow("", "hbGciOi", 20)}.eyJ${grow("", "zdWIiOi", 20)}.${grow("", "dozjgNr", 20)}`],
  ]);
  // biome-ignore-end lint/security/noSecrets: synthetic samples.

  test("holds a sample for every provider of the token table, and each sample is found by its own row", () => {
    expect([...TokenSamples.keys()].sort()).toEqual(TOKEN_SHAPES.map((shape) => shape.provider).sort());
    for (const { provider, pattern } of TOKEN_SHAPES) {
      const sample = TokenSamples.get(provider) ?? "";
      expect(pattern.test(sample), `${provider}'s row finds its sample`).toBe(true);
      expect(found("body.md", `the key is ${sample} here`), provider).toContain("a token or API key");
      expect(found("body.md", `key=${sample}`), provider).toContain("a token or API key");
      // A sample cut short is a word, not a credential.
      expect(pattern.test(sample.slice(0, Math.min(8, sample.length - 1))), `${provider} cut short`).toBe(false);
    }
  });

  test("is not a token when it is a word that happens to start like one", () => {
    for (const text of [
      "the hf_model name",
      "glpat-short",
      "re_enable",
      "pre_enable_every_feature_flag_here",
      "12345678:AAshort",
      "chef_the_long_name_of_a_kitchen_tool_x",
    ]) {
      expect(found("body.md", text), text).toEqual([]);
    }
  });

  test("is every kind of private key armor, the PGP one included", () => {
    for (const kind of ["RSA PRIVATE KEY", "OPENSSH PRIVATE KEY", "EC PRIVATE KEY", "PRIVATE KEY", "ENCRYPTED PRIVATE KEY", "PGP PRIVATE KEY BLOCK"]) {
      expect(found("body.md", armor(kind)), kind).toEqual(["a private key"]);
    }
    expect(found("body.md", armor("PUBLIC KEY"))).toEqual([]);
    expect(found("body.md", armor("PGP PUBLIC KEY BLOCK"))).toEqual([]);
  });

  test("is a base64 key of 16 or 24 bytes, and no name of the same length", () => {
    // 22 and 32 characters, drawn from the alphabet; and a run of 40 or more is a key whatever it looks like.
    // biome-ignore lint/security/noSecrets: synthetic keys, never real.
    for (const key of ["q83vEjRWeJq83vEjRWeJqw", "k3J9x0Qm1uV2aB7cD4eF5gA", "q83vEjRWeJq83vEjRWeJq83vEjRWeJq8", "Zp8Lq2Rw5nT0yH6sJ1kM3a"]) {
      expect(looksLikeKey(key), key).toBe(true);
      expect(found("body.md", `secret ${key} end`), key).toEqual(["a long mixed-case secret"]);
    }
    expect(looksLikeKey(`${"abcdefghij".repeat(4)}1A`)).toBe(true);
    for (const name of [
      "reactNativeReanimated4Native",
      "Ai_Cf_Baai_Bge_Base_En_V1_5_Input",
      "UseSyncExternalStore2",
      "the-Quick-Brown-Fox-Jumps-Over-2",
      "HttpRequestHandler2",
      "docs/Getting-Started/Step2/Intro",
    ]) {
      expect(looksLikeKey(name), name).toBe(false);
      expect(found("body.md", `see ${name} here`), name).toEqual([]);
    }
  });

  test("is a private host when a hyphen joins a private label to a word", () => {
    for (const host of ["staging-api.sylo.im", "dev-app.example.com", "api-staging.example.com", "hub-preview.sylo.im", "my-internal-tools.example.com"]) {
      expect(isPrivateHost(host), host).toBe(true);
      expect(found("body.md", `open https://${host}/x`), host).toContain("a private, staging or internal host");
      expect(found("body.md", `open ${host} now`), host).toContain("a private, staging or internal host");
    }
    for (const host of ["web-development.example.com", "my-hub.sylo.im", "devices.sylo.im", "lancaster-news.example.com"]) {
      expect(isPrivateHost(host), host).toBe(false);
    }
  });

  test("refuses a private, staging or internal host and no public one", () => {
    for (const host of [
      STAGING_APP_HOST,
      "hub.example.workers.dev",
      "localhost",
      "intranet.corp.example.com",
      "build.dev.example.com",
      "10.0.0.1",
      "box.local",
    ]) {
      expect(isPrivateHost(host), host).toBe(true);
      expect(found("app.js", `fetch('https://${host}/x')`), host).toContain("a private, staging or internal host");
    }
    for (const host of ["www.united.com", "github.com", "web.dev", "api.opentable.com", "sylo.im", "hub.sylo.im"]) {
      expect(isPrivateHost(host), host).toBe(false);
      expect(found("body.md", `Open https://${host}/page and read it. Dev tools help.`), host).toEqual([]);
    }
    expect(found("body.md", "http://localhost:3000/x")).toContain("a private, staging or internal host");
  });

  test("is not a hash a file has, or a word in a sentence", () => {
    expect(found("body.md", "Open https://github.com/hypersonic-laboratories/sylo-hub-source and read it. Dev tools help.")).toEqual([]);
  });

  test("is also a picture that carries metadata, and a file that is not text or a picture", () => {
    expect(scan(new Map([["a.webp", riff("VP8 ")]]))).toEqual([]);
    expect(scan(new Map([["a.webp", riff("EXIF")]])).map((each) => each.rule)).toEqual(["a picture that carries EXIF or XMP metadata"]);
    expect(scan(new Map([["a.webp", bytes("not a picture")]])).map((each) => each.rule)).toEqual(["a .webp that is not a WebP"]);
    expect(scan(new Map([["a.exe", bytes("MZ")]])).map((each) => each.rule)).toEqual(["a file that is neither text nor a WebP"]);
  });

  test("reads a picture of the largest size the build allows (512 KB) without failing, and finds a string hidden in it", () => {
    const large = riff("VP8 ", 512 * 1024);
    expect(scan(new Map([["story.webp", large]]))).toEqual([]);
    const hidden = riff("VP8 ", 512 * 1024);
    hidden.set(bytes("\nsend to maya@example.com or https://app.staging.example.com/x\n"), 300_000);
    const rules = scan(new Map([["story.webp", hidden]])).map((each) => each.rule);
    expect(rules).toEqual(expect.arrayContaining(["an email address", "a private, staging or internal host"]));
    const key = riff("VP8 ", 512 * 1024);
    key.set(bytes(`\n${armor("PRIVATE KEY")}\n`), 400_000);
    expect(scan(new Map([["story.webp", key]])).map((each) => each.rule)).toEqual(["a private key"]);
  });

  describe("a picture's bytes that are not image data are read as text, never as pixels", () => {
    const pictures = (): Uint8Array[] =>
      readContent().sources.flatMap((source) => [...source.files].filter(([name]) => name.endsWith(".webp")).map(([, file]) => file));
    const firstPicture = (): Uint8Array => {
      const first = pictures()[0];
      if (first === undefined) {
        throw new Error("the content has no picture");
      }
      return first;
    };
    /** The five shapes that the relaxed picture rules once let through, synthetic and never real secrets. */
    const Shapes: Record<string, string> = {
      // biome-ignore lint/security/noSecrets: a synthetic token shape, never a real secret.
      "a Cloudflare token": `Ab3${"xY7kQ9mN2pR5tV8wZ1cF4hJ6".repeat(2).slice(0, 37)}`,
      // biome-ignore lint/security/noSecrets: the documented example key of AWS, not a secret.
      "an AWS secret": "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      // biome-ignore lint/security/noSecrets: a synthetic account id.
      "a 32-hex id": "0123456789abcdef".repeat(2),
      "a UUID": "123e4567-e89b-12d3-a456-426614174000",
      "an IP": "10.1.2.3",
    };
    const withChunk = (picture: Uint8Array, tag: string, text: string): Uint8Array => {
      const payload = bytes(` ${text} `);
      const pad = payload.length % 2;
      const out = new Uint8Array(picture.length + 8 + payload.length + pad);
      out.set(picture, 0);
      out.set(bytes(tag), picture.length);
      new DataView(out.buffer).setUint32(picture.length + 4, payload.length, true);
      out.set(payload, picture.length + 8);
      new DataView(out.buffer).setUint32(4, out.length - 8, true);
      return out;
    };
    const withTrailing = (picture: Uint8Array, text: string): Uint8Array => {
      const out = new Uint8Array(picture.length + text.length + 2);
      out.set(picture, 0);
      out.set(bytes(`\n${text}\n`), picture.length);
      return out;
    };

    test("the pictures of the Hub's content are all image data to the byte", () => {
      const all = pictures();
      expect(all.length).toBeGreaterThanOrEqual(32);
      for (const [index, picture] of all.entries()) {
        expect(scan(new Map([[`picture-${index}.webp`, picture]])), `picture ${index}`).toEqual([]);
      }
    });

    for (const [name, text] of Object.entries(Shapes)) {
      test(`${name} in an extra chunk, and in trailing bytes, is found`, () => {
        expect(
          scan(new Map([["p.webp", withChunk(firstPicture(), "JUNK", text)]])).map((each) => each.rule),
          "chunk",
        ).toContain("a picture with bytes that are not image data");
        expect(
          scan(new Map([["p.webp", withTrailing(firstPicture(), text)]])).map((each) => each.rule),
          "trailing",
        ).toContain("a picture with bytes that are not image data");
        // The relaxed rules are off for a clean picture only: the same text is a finding of its own, by what it is, wherever it is hidden.
        const otherRules = (picture: Uint8Array) =>
          scan(new Map([["p.webp", picture]]))
            .map((each) => each.rule)
            .filter((rule) => rule !== "a picture with bytes that are not image data");
        expect(otherRules(withChunk(firstPicture(), "JUNK", text)), "chunk text").not.toEqual([]);
        expect(otherRules(withTrailing(firstPicture(), text)), "trailing text").not.toEqual([]);
      });
    }

    /** The picture with `text` written inside its last chunk's own payload, after the frame the decoder reads, the chunk and the RIFF sizes grown to match. */
    const insideLastChunk = (picture: Uint8Array, text: string): Uint8Array => {
      const view = new DataView(picture.buffer, picture.byteOffset, picture.byteLength);
      let at = 12;
      let last = at;
      for (; at + 8 <= picture.length; at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2)) {
        last = at;
      }
      const size = view.getUint32(last + 4, true);
      const payload = bytes(` ${text} `);
      const grown = size + payload.length;
      const out = new Uint8Array(last + 8 + grown + (grown % 2));
      out.set(picture.subarray(0, last + 8 + size), 0);
      out.set(payload, last + 8 + size);
      new DataView(out.buffer).setUint32(last + 4, grown, true);
      new DataView(out.buffer).setUint32(4, out.length - 8, true);
      return out;
    };

    for (const [name, text] of Object.entries(Shapes)) {
      test(`${name} written inside a real picture's VP8 chunk is found, though the picture is still a well-formed one`, () => {
        const picture = firstPicture();
        expect(scan(new Map([["p.webp", picture]]))).toEqual([]);
        const hidden = insideLastChunk(picture, text);
        expect(String.fromCharCode(...hidden.subarray(12, 16))).not.toBe("");
        // Its chunks are the same, whole and exact: only the rules that read the bytes can tell.
        const rules = scan(new Map([["p.webp", hidden]])).map((each) => each.rule);
        expect(rules, name).not.toEqual([]);
        expect(rules, name).not.toContain("a picture with bytes that are not image data");
      });
    }

    test("is not a hex id when it has fewer than six different digits, in a picture or in text", () => {
      expect(scan(new Map([["a.webp", insideLastChunk(firstPicture(), "c".repeat(60))]]))).toEqual([]);
      expect(scan(new Map([["a.webp", insideLastChunk(firstPicture(), "3f".repeat(30))]]))).toEqual([]);
      expect(scan(new Map([["a.md", bytes(`${"a1".repeat(20)}\n`)]]))).toEqual([]);
      // biome-ignore lint/security/noSecrets: a synthetic id.
      expect(scan(new Map([["a.md", bytes("0123456789abcdef0123456789abcdef\n")]])).map((each) => each.rule)).toEqual(["a hex id (24 or more hex digits)"]);
    });

    test("is not an email address when it is a few lossless pixels that spell one", () => {
      // A local part of one or two characters and a one-letter label, in any case: what a few bytes of lossless pixels look like, and no address anyone has.
      for (const shape of ["T@B.Bzs", "KL@r.cb", "4p@f.iGh", "I@C.wU"]) {
        expect(scan(new Map([["a.webp", insideLastChunk(firstPicture(), `x ${shape} x`)]])), shape).toEqual([]);
      }
      for (const address of ["maya@example.com", "a.b@sylo.im", "jo@sylo.im", "MAYA@EXAMPLE.COM", "abc@de.fGh"]) {
        expect(
          scan(new Map([["a.webp", insideLastChunk(firstPicture(), address)]])).map((each) => each.rule),
          address,
        ).toEqual(["an email address"]);
      }
    });

    test("only the chunks that carry image data are accepted, whole and exactly", () => {
      for (const tag of ["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]) {
        expect(scan(new Map([["a.webp", riff(tag, exactly(tag))]])), tag).toEqual([]);
      }
      // A VP8X chunk is 10 bytes and an ANIM chunk 6: more is room for text, and is no picture.
      for (const tag of ["VP8X", "ANIM"]) {
        for (const size of [exactly(tag) - 2, exactly(tag) + 2, exactly(tag) + 200]) {
          expect(
            scan(new Map([["a.webp", riff(tag, size)]])).map((each) => each.rule),
            `${tag} ${size}`,
          ).toEqual(["a picture with bytes that are not image data"]);
        }
      }
      for (const tag of ["ICCP", "JUNK", "RIFF", "abcd"]) {
        expect(
          scan(new Map([["a.webp", riff(tag)]])).map((each) => each.rule),
          tag,
        ).toEqual(["a picture with bytes that are not image data"]);
      }
      const short = riff("VP8 ");
      new DataView(short.buffer).setUint32(4, short.length - 10, true);
      expect(scan(new Map([["a.webp", short]])).map((each) => each.rule)).toEqual(["a picture with bytes that are not image data"]);
      const longer = riff("VP8 ");
      new DataView(longer.buffer).setUint32(16, 400, true);
      expect(scan(new Map([["a.webp", longer]])).map((each) => each.rule)).toEqual(["a picture with bytes that are not image data"]);
    });
  });

  test("is a text file with a control character, which hides UTF-16 or NUL-spaced text from every rule", () => {
    const utf16 = (text: string) => Uint8Array.from([...text].flatMap((char) => [char.charCodeAt(0), 0]));
    const rules = (name: string, file: Uint8Array) => scan(new Map([[name, file]])).map((each) => each.rule);
    expect(rules("a.md", utf16(armor("PRIVATE KEY")))).toEqual(["a control character in a text file"]);
    expect(rules("a.js", bytes("const a = 1;\u0000\n"))).toEqual(["a control character in a text file"]);
    expect(rules("a.json", bytes("{\u0007}"))).toEqual(["a control character in a text file"]);
    expect(rules("a.md", bytes("a\tb\r\nc\n"))).toEqual([]);
  });

  test("reads the path of every file, which is where the item and file names are", () => {
    const rules = (path: string) => scan(new Map([[path, bytes("fine\n")]])).map((each) => each.rule);
    expect(rules("apps/staging.example.com/v1/body.md")).toEqual(["a private, staging or internal host"]);
    expect(rules(`apps/ghp_${"aB3".repeat(12)}/v1/body.md`)).toContain("a token or API key");
    // biome-ignore lint/security/noSecrets: a synthetic id.
    expect(rules(`skills/${"0123456789abcdef".repeat(2)}/v1/body.md`)).toEqual(["a hex id (24 or more hex digits)"]);
    expect(rules("apps/dev/v1/dev.md")).toEqual([]);
    expect(rules("apps/meeting-notes/v1/manifest.json")).toEqual([]);
  });

  test("does not read flat pixels in a picture as an id", () => {
    const flat = riff("VP8 ", 4096);
    flat.fill(0x63, 100, 160);
    expect(scan(new Map([["a.webp", flat]]))).toEqual([]);
  });
});

describe("keeping the mirror in step with the catalogue", () => {
  const items = (): MirrorItem[] => real().items.slice();

  test("writes every version, and writing again changes nothing", () => {
    const root = temp();
    const record = loadRecord();
    const first = written(root, items(), record);
    expect(first.added).toHaveLength(items().length);
    expect(first.conflicts).toEqual([]);
    expect(verify(root, items())).toEqual([]);
    const before = readFileSync(join(root, "catalogue.json"), "utf8");
    const second = written(root, items(), record);
    expect(second.added).toEqual([]);
    expect(second.kept).toHaveLength(items().length);
    expect(readFileSync(join(root, "catalogue.json"), "utf8")).toBe(before);
    expect(JSON.parse(before)).toMatchObject({ hub: 1, index: indexHash });
  });

  test("one version that cannot be published never keeps back another", () => {
    const root = temp();
    const record = loadRecord();
    const [one, two, three] = items();
    if (one === undefined || two === undefined || three === undefined) {
      throw new Error("no items");
    }
    written(root, [one], record);
    const changed: MirrorItem = { ...one, files: new Map([...one.files, ["entry.json", bytes("{}")]]) };
    const result = written(root, [changed, two, three], record, new Map([[three.path, "is refused for the test"]]));
    expect(result.added).toEqual([two.path]);
    expect(result.conflicts.join("\n")).toMatch(/is in the mirror with other bytes.*bump the version/);
    expect(result.conflicts.join("\n")).toContain(`${three.path} is refused for the test`);
    expect(existsSync(join(root, three.path))).toBe(false);
    expect(readFileSync(join(root, one.path, "entry.json"))).toEqual(Buffer.from(one.files.get("entry.json") ?? []));
    const listed = (JSON.parse(readFileSync(join(root, "catalogue.json"), "utf8")) as { items: { path: string }[] }).items.map((each) => each.path);
    expect(listed).toEqual(expect.arrayContaining([one.path, two.path]));
    expect(listed).not.toContain(three.path);
  });

  test("adds a new version beside the old one and leaves the old one as it was", () => {
    const root = temp();
    const [one] = items();
    if (one === undefined) {
      throw new Error("no items");
    }
    const record = loadRecord();
    written(root, [one], record);
    const next: MirrorItem = { ...one, version: one.version + 1, path: one.path.replace(/v\d+$/, `v${one.version + 1}`) };
    const result = written(root, [one, next], withItems(record, [next]));
    expect(result.added).toEqual([next.path]);
    expect(existsSync(join(root, one.path, "entry.json"))).toBe(true);
    expect(existsSync(join(root, next.path, "entry.json"))).toBe(true);
  });

  test("removes a version that holds a withdrawn file", () => {
    const root = temp();
    const all = items();
    const record = loadRecord();
    written(root, all, record);
    const [one] = all;
    const hash = sha256(one?.files.get("entry.json") ?? new Uint8Array());
    const result = sync(root, { items: all.slice(1), refused: new Map(), record, indexHash, withdrawn: new Set([hash]) });
    expect(result.removed).toEqual([one?.path]);
    expect(existsSync(join(root, one?.path ?? "x"))).toBe(false);
  });

  test("says what a checkout lacks or holds otherwise", () => {
    const root = temp();
    const [one, two] = items();
    if (one === undefined || two === undefined) {
      throw new Error("no items");
    }
    written(root, [one], loadRecord());
    writeFileSync(join(root, one.path, "extra.md"), "extra");
    writeFileSync(join(root, one.path, "entry.json"), "{}");
    const problems = verify(root, [one, two]).join("\n");
    expect(problems).toMatch(/entry\.json is not the audited file/);
    expect(problems).toMatch(/extra\.md is in the mirror and in no hash/);
    expect(problems).toMatch(new RegExp(`${two.path}/entry\\.json is not in the mirror`));
  });
});
