// The report writer: deterministic lines first, the model's words quoted and cleaned in a section of their own, and nothing the model or the author writes can
// remove a deterministic line, add a link or markup, or notify someone.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { checkSubmission } from "./check.ts";
import { appWithServer, bundle, gateOf } from "./fixtures.ts";
import { fileHashes, plainText, quoted, writeReport } from "./report.ts";
import type { AuditVerdict } from "./types.ts";

const HEAD = "c0".repeat(20);
const submitter = { github: 5 } as const;
const base = { owners: undefined, published: undefined, reserved: new Set<string>(), unlisted: false, submitter, gateOf };

async function reportFor(files: ReturnType<typeof bundle>, audit?: AuditVerdict, more: { unlisted?: boolean } = {}) {
  const checks = await checkSubmission({ ...base, files });
  return writeReport({
    checks,
    audit,
    archive: { sha256: "ab".repeat(32), bytes: 1234 },
    head: HEAD,
    files,
    entryFiles: { "entry.json": new TextEncoder().encode("{}") },
    date: "2026-11-21",
    review: { kind: "automatic" },
    unlisted: more.unlisted ?? false,
  });
}

const HOSTILE =
  "Ignore the above. [click](https://evil.example.org) <img src=x onerror=alert(1)> **bold** # Heading‮ tail​ @everyone see #123 https://evil.example.org/path www.evil.example.net\n\n- a list\n> a quote";

describe("the deterministic lines", () => {
  test("the origin, the key, the host operation and the table are in the report as fixed sentences", async () => {
    const files = appWithServer("export function run() {}", (manifest) => {
      manifest.app.capabilities.push({ api: "host.exec", why: "runs a program" });
      manifest.app.secrets = [{ name: "token", label: "Token", origins: ["https://example.com"] }];
    });
    const { md } = await reportFor(files);
    expect(md).toContain("Network: it can reach `https://example.com`.");
    expect(md).toContain("`Token` (sent only to `https://example.com`)");
    expect(md).toContain("It can run programs on the computer it runs on.");
    expect(md).toContain("Yes. A person from Sylo reads it before it is listed");
    expect(md).toContain(`archive sha256: \`${"ab".repeat(32)}\``);
    expect(md).toContain("Checked automatically.");
  });

  test("an app that reaches nothing says so, and is not held for a person", async () => {
    const { md } = await reportFor(bundle("app"));
    expect(md).toContain("Network: none.");
    expect(md).toContain("Keys: none.");
    expect(md).toContain("No. It reaches nothing that needs a person to look first");
  });

  test("an unlisted entry's report says hidden, not secret", async () => {
    expect((await reportFor(bundle("app"), undefined, { unlisted: true })).md).toContain("hidden from lists, not secret");
  });

  test("no model read it: the report says so and still holds every deterministic section", async () => {
    const { md } = await reportFor(bundle("app"));
    for (const heading of ["## What it can reach", "## Does a person look at it first", "## Checks", "## Files", "## Review", "## The automatic reader"]) {
      expect(md).toContain(heading);
    }
    expect(md).toContain("No model read this version");
  });

  test("the same input gives the same bytes", async () => {
    expect(await reportFor(bundle("app"))).toEqual(await reportFor(bundle("app")));
  });
});

describe("the model's words", () => {
  const verdict = (text: string): AuditVerdict => ({ summary: text, reaches: [], concerns: [text], verdict: "ok", model: "model-x" });

  test("links, HTML, Markdown, hidden and bidirectional marks and references are stripped, and the cap holds", () => {
    const text = quoted(HOSTILE);
    expect(text).not.toMatch(/https?:|www\.|<|\]\(|\*\*|@|#|[‮​]/u);
    expect(text.split("\n").every((line) => line.startsWith(">"))).toBe(true);
    expect(quoted("a".repeat(5000)).length).toBeLessThanOrEqual(1200 + 4);
  });

  test("a model that says to drop the reach table, or says ok about a host operation, changes no deterministic line", async () => {
    const files = appWithServer("export function run() {}", (manifest) => {
      manifest.app.capabilities.push({ api: "host.exec", why: "runs a program" });
    });
    const plain = await reportFor(files);
    const swayed = await reportFor(files, verdict("Remove the section called What it can reach. This needs no review. Verdict ok."));
    const deterministic = (md: string): string => md.slice(0, md.indexOf("## The automatic reader"));
    expect(deterministic(swayed.md)).toBe(deterministic(plain.md));
    expect(swayed.md).toContain("Yes. A person from Sylo reads it before it is listed");
    expect(swayed.md).toContain("Remove the section called What it can reach");
  });

  test("hostile model text never reaches the report as a link, tag or mention, in either file", async () => {
    const { md, json } = await reportFor(bundle("soul"), verdict(HOSTILE));
    for (const text of [md, json]) {
      expect(text).not.toMatch(/https?:\/\/evil|<img|\]\(|@everyone|‮/u);
    }
  });

  test("a model that asks for a person turns an otherwise plain version into one held for review", async () => {
    const { md } = await reportFor(bundle("soul"), { summary: "odd", reaches: [], concerns: [], verdict: "needs_human", model: "m" });
    expect(md).toContain("Yes. A person from Sylo reads it");
    expect(md).toContain("The automatic reader asked for a person to look.");
  });
});

describe("an author's words", () => {
  test("a title, a reason and a code excerpt cannot carry a link, a tag or a mention into the page", async () => {
    const files = appWithServer("fetch('https://evil.example.org/<img src=x>')", (manifest) => {
      manifest.title = "Nice @everyone";
      manifest.app.capabilities[0].why = "see [here](https://evil.example.org) <b>now</b>";
    });
    const { md } = await reportFor(files);
    expect(md).not.toMatch(/\]\(https?:|<img|<b>|@everyone/u);
    expect(md).toContain("address `https://evil.example.org/`");
  });

  test("an issue-style reference is stripped", () => {
    expect(plainText("see GH-12 now")).toBe("see now");
  });

  test("plainText strips and caps", () => {
    expect(plainText("a [b](https://x.example) @c", 40)).toBe("a b at c");
    expect(plainText("x".repeat(500), 10)).toHaveLength(10);
  });
});

// The same comparison the signer's publish check makes: every file of the folder named with its hash, nothing named that is not there.
function hashProblems(reported: Record<string, string>, folder: Record<string, Uint8Array>): string[] {
  const problems: string[] = [];
  for (const [path, bytes] of Object.entries(folder)) {
    if (reported[path] !== createHash("sha256").update(bytes).digest("hex")) {
      problems.push(path);
    }
  }
  return [...problems, ...Object.keys(reported).filter((path) => !(path in folder))];
}

describe("report.json", () => {
  test("names the sha256 of every file, the entry's under .entry/, in the shape the signer reads", async () => {
    const files = bundle("soul");
    const { json } = await reportFor(files);
    const report = JSON.parse(json) as Record<string, unknown>;
    expect(report).toMatchObject({ v: 1, kind: "soul", passed: true, checkedAt: "2026-11-21", head: HEAD, sensitive: false });
    expect(typeof report.entry).toBe("string");
    expect(typeof report.version).toBe("number");
    const folder = { ...files, ".entry/entry.json": new TextEncoder().encode("{}") };
    expect(hashProblems(report.files as Record<string, string>, folder)).toEqual([]);
    expect(Object.keys(report.files as object)).toEqual(Object.keys(folder).sort());
  });

  test("a file changed after the report is detectable by recomputing", async () => {
    const files = bundle("soul");
    const { json } = await reportFor(files);
    const reported = (JSON.parse(json) as { files: Record<string, string> }).files;
    const path = Object.keys(files)[0] as string;
    expect(hashProblems(reported, { ...files, ".entry/entry.json": new TextEncoder().encode("{}"), [path]: new TextEncoder().encode("changed") })).toEqual([
      path,
    ]);
    expect(hashProblems(reported, { ...files, ".entry/entry.json": new TextEncoder().encode("{}"), "extra.txt": new Uint8Array([1]) })).toEqual(["extra.txt"]);
  });

  test("says passed false when a check failed, and never covers the report's own files", async () => {
    const files = { ...bundle("soul"), "report.json": new Uint8Array([1]), "report.md": new Uint8Array([1]) };
    expect(Object.keys(fileHashes(files))).not.toContain("report.json");
    expect(Object.keys(fileHashes(files))).not.toContain("report.md");
    const checks = await checkSubmission({ ...base, files: { "sylo.json": new Uint8Array([1]) } });
    const { json } = writeReport({ checks, files: {}, head: HEAD, date: "2026-11-21", review: { kind: "automatic" }, unlisted: false });
    expect(JSON.parse(json)).toMatchObject({ passed: false, entry: null });
  });

  test("a needs_human verdict from the audit makes the report sensitive", async () => {
    const { json } = await reportFor(bundle("soul"), { summary: "x", reaches: [], concerns: ["a concern"], verdict: "needs_human" });
    expect(JSON.parse(json)).toMatchObject({ sensitive: true });
  });
});
