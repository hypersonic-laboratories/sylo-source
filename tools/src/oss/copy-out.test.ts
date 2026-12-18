import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as table from "@sylo/protocol/deployments";
import * as devTable from "@sylo/protocol/deployments-dev";
import { expect, test } from "vitest";
import { blockers, checkTarget, planCopy, report, writeCopy } from "./copy-out.ts";
import { formatDangling } from "./dangling.ts";
import { MACHINES_FILE, NAMES_FILE, PEOPLE_FILE, readMachines, readOtherProducts, readPeople } from "./internal.ts";
import { AGPL_TEXT_PATH, contributing, MIT_PACKAGES, mitImportsOfAgpl, notice } from "./licences.ts";
import { hostOf, OWN_HOST_TABLES, readOwnHosts } from "./own-hosts.ts";
import { PUBLIC_CI, PUBLIC_CLA, PUBLIC_FILES, PUBLIC_IMAGE, PUBLIC_PR_FORM } from "./public.ts";
import { formatFinding } from "./scrub.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
// The SHA-256 of the GNU project's agpl-3.0.txt, so the copy's LICENSE is the official text and GitHub names the licence.
// biome-ignore lint/security/noSecrets: a public file's digest, not a secret.
const AGPL_SHA256 = "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0";
// What each made-up repository keeps where the copy's own files come from.
const PUBLIC_TEXT = "name: ci\n";

function fakeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "oss-repo-"));
  const all: Record<string, string> = {
    [AGPL_TEXT_PATH]: "GNU AFFERO GENERAL PUBLIC LICENSE\n",
    ...Object.fromEntries(Object.values(PUBLIC_FILES).map((source) => [source, PUBLIC_TEXT])),
    // The command line is AGPL, so its AGPL dependencies are no concern of the licence check.
    "packages/cli/package.json": JSON.stringify({ name: "@sylo/cli", dependencies: { "@sylo/protocol": "workspace:*", "@sylo/bundle": "workspace:*" } }),
    "packages/bundle/package.json": JSON.stringify({ name: "@sylo/bundle", dependencies: { zod: "catalog:" } }),
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("the repository's AGPL text is the official one", () => {
  expect(
    createHash("sha256")
      .update(readFileSync(join(REPO_ROOT, AGPL_TEXT_PATH)))
      .digest("hex"),
  ).toBe(AGPL_SHA256);
});

test("a copy takes only what the lists let through, adds the licence files and carries no git history", () => {
  const root = fakeRepo({ "packages/cli/src/run.sh": "echo hi\n", "docs/plan/x.md": "internal\n", "AGENTS.md": "rules\n" });
  chmodSync(join(root, "packages/cli/src/run.sh"), 0o755);
  const files = ["packages/cli/src/run.sh", "packages/cli/package.json", "packages/bundle/package.json", AGPL_TEXT_PATH, "docs/plan/x.md", "AGENTS.md"];
  const plan = planCopy(root, files, 2026);
  expect(plan.copied).toEqual(["packages/cli/src/run.sh", "packages/cli/package.json", "packages/bundle/package.json", AGPL_TEXT_PATH]);
  expect(plan.findings).toEqual([]);
  expect(plan.mitProblems).toEqual([]);
  expect(blockers(plan)).toEqual([]);

  const target = join(mkdtempSync(join(tmpdir(), "oss-out-")), "sylo-pod");
  writeCopy(root, plan, target);
  expect(readdirSync(target).sort()).toEqual([".github", "CLA.md", "CONTRIBUTING.md", "LICENSE", "NOTICE", "README.md", "SECURITY.md", "apps", "packages"]);
  expect(existsSync(join(target, ".git"))).toBe(false);
  expect(existsSync(join(target, "docs/plan/x.md"))).toBe(false);
  expect(readFileSync(join(target, "LICENSE"), "utf8")).toBe("GNU AFFERO GENERAL PUBLIC LICENSE\n");
  for (const dir of MIT_PACKAGES) {
    expect(readFileSync(join(target, dir, "LICENSE"), "utf8")).toMatch(/^MIT License\n\nCopyright \(c\) 2026 Hypersonic Laboratories\n/);
  }
  expect(existsSync(join(target, "packages/cli/LICENSE"))).toBe(false);
  const noticeText = readFileSync(join(target, "NOTICE"), "utf8");
  expect(noticeText).toContain(
    [
      "This part is licensed under the MIT License instead, so what others build on it isn't bound by the AGPL:",
      "",
      "- `packages/bundle`: MIT (`packages/bundle/LICENSE`)",
      "",
      "",
    ].join("\n"),
  );
  expect(noticeText).not.toContain("packages/cli");
  const contributingText = readFileSync(join(target, "CONTRIBUTING.md"), "utf8");
  expect(contributingText).toMatch(/Contributor License Agreement/);
  expect(contributingText).toContain("Sylo is licensed under AGPL-3.0, and `packages/bundle` under MIT (see NOTICE).");
  // Windows keeps no executable bit: a file there reads 0o666 whatever mode it is given.
  expect(statSync(join(target, "packages/cli/src/run.sh")).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o755);
});

test("the copy's .github/ holds its own workflows and form alone, byte for byte from where they are kept here, and nothing of this repository's", () => {
  // Made-up names: this repository's own are left out, so this file, which the copy carries, may not name them.
  const ours = { ".github/workflows/private.yml": "runs-on: ours\n", ".github/owners": "* someone\n" };
  const files = [...Object.keys(ours), AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json", ...Object.values(PUBLIC_FILES)];
  const root = fakeRepo(ours);
  const plan = planCopy(root, files, 2026);
  expect(plan.copied.filter((path) => path.startsWith(".github/"))).toEqual([]);
  expect([...plan.added.keys()].filter((path) => path.startsWith(".github/"))).toEqual([PUBLIC_CI, PUBLIC_IMAGE, PUBLIC_PR_FORM]);
  // The copy carries the file it is written from too, so a reader there finds where to change it.
  expect(plan.copied).toEqual(expect.arrayContaining(Object.values(PUBLIC_FILES)));

  const target = join(mkdtempSync(join(tmpdir(), "oss-out-")), "sylo-pod");
  writeCopy(root, plan, target);
  const held = readdirSync(join(target, ".github"), { recursive: true }).map(String).sort();
  expect(held).toEqual(["pull_request_template.md", "workflows", join("workflows", "ci.yml"), join("workflows", "image.yml")]);
  expect(readFileSync(join(target, PUBLIC_CI), "utf8")).toBe(PUBLIC_TEXT);
  expect(readFileSync(join(target, PUBLIC_IMAGE), "utf8")).toBe(PUBLIC_TEXT);
  expect(readFileSync(join(target, PUBLIC_PR_FORM), "utf8")).toBe(PUBLIC_TEXT);
  expect(readFileSync(join(target, PUBLIC_CLA), "utf8")).toBe(PUBLIC_TEXT);
});

test("a file the copy adds is judged as it will be written there, by its path in the copy, and stops the copy as any finding does", () => {
  const sources = Object.values(PUBLIC_FILES);
  const root = fakeRepo(Object.fromEntries(sources.map((source) => [source, "# from /Users/jdoe/x\n"])));
  const plan = planCopy(root, [AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"], 2026);
  expect(plan.findings.map(formatFinding)).toEqual(Object.keys(PUBLIC_FILES).map((path) => `${path}:1  personal-path  /Users/jdoe/`));
  expect(blockers(plan)).toEqual([`the scrubber found ${sources.length} things to fix first`]);
});

test("nothing is written while the scrubber finds anything, and the dry run's report names each finding", () => {
  const root = fakeRepo({ "apps/x/run.sh": "cd /Users/jdoe/code\n" });
  const plan = planCopy(root, ["apps/x/run.sh", AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"], 2026);
  expect(report(plan)).toContain("apps/x/run.sh:1  personal-path  /Users/jdoe/");
  expect(report(plan)).toContain("1 findings in 1 files (personal-path 1)");
  expect(blockers(plan)).toEqual(["the scrubber found 1 things to fix first"]);
  const target = join(mkdtempSync(join(tmpdir(), "oss-out-")), "sylo-pod");
  expect(() => writeCopy(root, plan, target)).toThrow(/found 1 things/);
  expect(existsSync(target)).toBe(false);
});

test("an MIT package depending on an AGPL one stops the copy and fails the dry run as a finding does, with no finding at all", () => {
  const root = fakeRepo({ "packages/bundle/package.json": JSON.stringify({ name: "@sylo/bundle", dependencies: { "@sylo/protocol": "workspace:*" } }) });
  const plan = planCopy(root, [AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"], 2026);
  expect([plan.findings, plan.mitProblems]).toEqual([[], ["packages/bundle depends on @sylo/protocol, which is AGPL-3.0"]]);
  expect(report(plan)).toContain("MIT: packages/bundle depends on @sylo/protocol, which is AGPL-3.0");
  expect(blockers(plan)).toEqual(["the licence check found 1 AGPL dependencies of MIT packages to fix first"]);
  const target = join(mkdtempSync(join(tmpdir(), "oss-out-")), "sylo-pod");
  expect(() => writeCopy(root, plan, target)).toThrow(/licence check found 1 AGPL dependencies/);
  expect(existsSync(target)).toBe(false);
});

test("the hosts of a deployment table the copy carries are no finding there, a longer name holding one is, and each table counts on its own", () => {
  const staging = "packages/protocol/src/deployments.ts";
  const files = {
    [staging]: '// Ours.\n\nexport const STAGING_SVC_ORIGIN = "https://svc.staging.sylo.im/v1";\n',
    "packages/protocol/src/deployments-dev.ts": 'export const DEV_SVC_HOST = "svc.dev.sylo.im";\n',
    "apps/x/wrangler.jsonc": '{ "routes": ["svc.staging.sylo.im", "svc.dev.sylo.im", "x.svc.staging.sylo.im"] }\n',
  };
  const root = fakeRepo(files);
  const plan = planCopy(root, [...Object.keys(files), AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"], 2026);
  expect(plan.findings.map(formatFinding)).toEqual(["apps/x/wrangler.jsonc:1  internal-host  x.svc.staging.sylo.im"]);
  expect([...readOwnHosts(root)]).toEqual(["svc.staging.sylo.im", "svc.dev.sylo.im"]);
  expect([...readOwnHosts(root, [staging])]).toEqual(["svc.staging.sylo.im"]);
  expect([...readOwnHosts(fakeRepo({}))]).toEqual([]);
});

test("a deployment table that isn't only comments and literal addresses is refused by its path, not read as far as it goes", () => {
  for (const text of [
    'export const STAGING_X = "a" + "b";\n',
    'export let STAGING_X = "https://x.staging.sylo.im";\n',
    'export const staging = "https://x.staging.sylo.im";\n',
    'export const STAGING_X = "https://x.staging.sylo.im:8443";\n',
    'export const STAGING_X = "https://x.staging.sylo.im?y";\n',
    "/* A note. */\n",
  ]) {
    expect(() => readOwnHosts(fakeRepo({ "packages/protocol/src/deployments.ts": text })), text).toThrow(/^packages\/protocol\/src\/deployments\.ts: /);
  }
});

// Allowing only the staging and production table is a line out of OWN_HOST_TABLES and its line out of here.
const ALLOWED_TABLES = {
  "packages/protocol/src/deployments.ts": table,
  "packages/protocol/src/deployments-dev.ts": devTable,
};

test("the copy's own hosts are those of the staging and production table and of the dev environment's, read from this repository", () => {
  expect(OWN_HOST_TABLES).toEqual(Object.keys(ALLOWED_TABLES));
  const hosts = Object.values(ALLOWED_TABLES).flatMap((each) => Object.values(each).map(hostOf));
  expect([...readOwnHosts(REPO_ROOT)].sort()).toEqual([...new Set(hosts)].sort());
});

test("another product's name is found only where the repository lists it, outside the paths it allows", () => {
  const names = [{ name: "Otherapp", notPartOf: [], allowed: [{ prefix: "apps/move/", reason: "moving data from it" }] }];
  const files = { "apps/x/a.ts": "// as Otherapp does\n", "apps/move/a.ts": "// from Otherapp\n" };
  const paths = ["apps/x/a.ts", "apps/move/a.ts", AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"];
  expect(planCopy(fakeRepo(files), paths, 2026).findings).toEqual([]);
  const plan = planCopy(fakeRepo({ ...files, [NAMES_FILE]: JSON.stringify(names) }), [...paths, NAMES_FILE], 2026);
  expect(plan.findings.map(formatFinding)).toEqual(["apps/x/a.ts:1  other-product  Otherapp"]);
  expect(plan.copied).not.toContain(NAMES_FILE);
});

test("a names file that is empty, isn't JSON or has the wrong shape is refused by its name", () => {
  for (const text of ["", "[{", '[{ "name": "a.b", "notPartOf": [], "allowed": [] }]', "{}"]) {
    expect(() => readOtherProducts(fakeRepo({ [NAMES_FILE]: text })), JSON.stringify(text)).toThrow(/tools\/src\/oss\/internal\/names\.json/);
  }
  expect(readOtherProducts(fakeRepo({}))).toEqual([]);
});

test("a team member's name is found only where the repository lists it, the dry run counts it, and the list stays out of the copy", () => {
  // An invented person, so this file names no real one.
  const people = [{ name: "Wren", what: "a maintainer's first name" }];
  const files = { "apps/x/a.ts": "// as Wren asked\n", "docs/x.md": "Wren's rule.\n" };
  const paths = ["apps/x/a.ts", "docs/x.md", AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"];
  expect(planCopy(fakeRepo(files), paths, 2026).findings).toEqual([]);
  const plan = planCopy(fakeRepo({ ...files, [PEOPLE_FILE]: JSON.stringify(people) }), [...paths, PEOPLE_FILE], 2026);
  expect(plan.findings.map(formatFinding)).toEqual(["apps/x/a.ts:1  person  Wren", "docs/x.md:1  person  Wren"]);
  expect(report(plan)).toContain("2 findings in 2 files (person 2)");
  expect(plan.copied).not.toContain(PEOPLE_FILE);
});

test("a people file that is empty, isn't JSON or has the wrong shape is refused by its name", () => {
  for (const text of [
    "",
    "[{",
    '[{ "name": "Wren", "what": "" }]',
    '[{ "name": "Wren" }]',
    '[{ "name": "Wren  Alder", "what": "x" }]',
    '[{ "name": " Wren", "what": "x" }]',
    '[{ "name": "Wren Alder ", "what": "x" }]',
    '[{ "name": "-wren", "what": "x" }]',
    '[{ "name": "wren.x", "what": "x" }]',
    "{}",
  ]) {
    expect(() => readPeople(fakeRepo({ [PEOPLE_FILE]: text })), JSON.stringify(text)).toThrow(/tools\/src\/oss\/internal\/people\.json/);
  }
  expect(readPeople(fakeRepo({ [PEOPLE_FILE]: '[{ "name": "team-Wren9", "what": "x" }]' }))).toEqual([{ name: "team-Wren9", what: "x" }]);
  expect(readPeople(fakeRepo({ [PEOPLE_FILE]: '[{ "name": "Wren Alder", "what": "x" }]' }))).toEqual([{ name: "Wren Alder", what: "x" }]);
  expect(readPeople(fakeRepo({}))).toEqual([]);
});

test("a machine's name is found only where the repository lists it, the list stays out of the copy, and a list of another shape is refused", () => {
  const machines = [{ name: "boxen1", what: "an invented box", allowed: [{ prefix: "tools/table.mjs", reason: "the table that names it" }] }];
  const files = { "apps/x/a.ts": "// runs on boxen1\n", "tools/table.mjs": 'export const HOST = "boxen1";\n' };
  expect(planCopy(fakeRepo(files), Object.keys(files), 2026).findings).toEqual([]);
  const plan = planCopy(fakeRepo({ ...files, [MACHINES_FILE]: JSON.stringify(machines) }), [...Object.keys(files), MACHINES_FILE], 2026);
  expect(plan.findings.map((found) => `${found.path}:${found.line} ${found.rule} ${found.match}`)).toEqual(["apps/x/a.ts:1 machine boxen1"]);
  expect(plan.copied).not.toContain(MACHINES_FILE);
  // A file the copy adds of its own (its README) is read with the same list.
  const withReadme = { ...files, [MACHINES_FILE]: JSON.stringify(machines), "tools/src/oss/public/README.md": "Built on boxen1.\n" };
  const added = planCopy(fakeRepo(withReadme), Object.keys(withReadme), 2026).findings.map((found) => `${found.path}:${found.line} ${found.rule}`);
  expect(added).toContain("README.md:1 machine");
  for (const text of [
    "{}",
    '[{ "name": "boxen1", "what": "x" }]',
    '[{ "name": "box en", "what": "x", "allowed": [] }]',
    '[{ "name": "boxen1", "what": "x", "allowed": [{ "prefix": "a" }] }]',
  ]) {
    expect(() => readMachines(fakeRepo({ [MACHINES_FILE]: text })), text).toThrow(/tools\/src\/oss\/internal\/machines\.json/);
  }
  expect(readMachines(fakeRepo({}))).toEqual([]);
});

test("a root file naming a path the copy leaves out goes pruned: judged as it is written, written so, and named by the report", () => {
  // Put together at run time, so this file holds no finding of its own; `private/` is under no root, so the copy leaves it out.
  const home = ["", "Users", "jdoe", ""].join("/");
  const vitest = `export default {\n  test: {\n    projects: [\n      "packages/cli",\n      "${home}x",\n    ],\n  },\n};\n`;
  const root = fakeRepo({
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n  - private/pkg\n",
    "private/pkg/package.json": JSON.stringify({ name: "@sylo/private" }),
    "vitest.config.ts": vitest,
    "packages/cli/notes.ts": `// "${home}x"\n`,
  });
  const files = [
    "pnpm-workspace.yaml",
    "private/pkg/package.json",
    "vitest.config.ts",
    "packages/cli/notes.ts",
    "packages/cli/package.json",
    "packages/bundle/package.json",
    AGPL_TEXT_PATH,
  ];
  const plan = planCopy(root, files, 2026);
  expect([...plan.pruned.keys()]).toEqual(["pnpm-workspace.yaml", "vitest.config.ts"]);
  expect(plan.findings.map((finding) => `${finding.path}:${finding.line} ${finding.rule}`)).toEqual(["packages/cli/notes.ts:1 personal-path"]);
  expect(report(plan)).toEqual(
    expect.arrayContaining(["  pruned pnpm-workspace.yaml: 1 lines naming what stays", "  pruned vitest.config.ts: 1 lines naming what stays"]),
  );

  const clean = planCopy(
    root,
    files.filter((path) => path !== "packages/cli/notes.ts"),
    2026,
  );
  const target = join(mkdtempSync(join(tmpdir(), "oss-out-")), "sylo-pod");
  writeCopy(root, clean, target);
  expect(readFileSync(join(target, "pnpm-workspace.yaml"), "utf8")).toBe("packages:\n  - packages/*\n");
  expect(readFileSync(join(target, "vitest.config.ts"), "utf8")).toBe(vitest.replace(`      "${home}x",\n`, ""));
  expect(readFileSync(join(target, "packages/cli/package.json"), "utf8")).toBe(readFileSync(join(root, "packages/cli/package.json"), "utf8"));
  expect(existsSync(join(target, "private"))).toBe(false);
});

test("a root file the copy prunes that is missing from the working tree is left to --to, which refuses it", () => {
  const plan = planCopy(fakeRepo({}), ["tsconfig.json", "packages/cli/package.json", "packages/bundle/package.json", AGPL_TEXT_PATH], 2026);
  expect(plan.copied).toContain("tsconfig.json");
  expect(plan.pruned.size).toBe(0);
});

test("a tracked file missing from the working tree has no findings rather than stopping the scan", () => {
  const root = fakeRepo({ "apps/x/a.ts": "/Users/jdoe/\n" });
  const plan = planCopy(root, ["apps/gone.ts", "apps/x/a.ts", AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"], 2026);
  expect(plan.findings.map((finding) => finding.path)).toEqual(["apps/x/a.ts"]);
});

test("the dry run lists a Markdown link to what the copy leaves out, and a copy goes on regardless", () => {
  const root = fakeRepo({ "docs/a.md": "Read [the plan](plan/x.md) and [the specs](specs/).\n", "docs/plan/x.md": "plan\n", "docs/specs/v1.md": "" });
  const files = ["docs/a.md", "docs/plan/x.md", "docs/specs/v1.md", AGPL_TEXT_PATH, "packages/cli/package.json", "packages/bundle/package.json"];
  const plan = planCopy(root, files, 2026);
  const listed = plan.links.map(formatDangling);
  expect(listed).toEqual(["docs/a.md:1: links docs/plan/x.md, which the copy leaves out; link what the copy holds, or say it in words"]);
  expect(report(plan)).toEqual(expect.arrayContaining(["1 links in Markdown files to what the copy leaves out (listed, not refused)", ...listed]));
  expect(blockers(plan)).toEqual([]);
});

test("the report counts what stays by its reason", () => {
  const root = fakeRepo({ "docs/plan/a.md": "", "docs/plan/b.md": "", "AGENTS.md": "" });
  const lines = report(planCopy(root, ["docs/plan/a.md", "docs/plan/b.md", "AGENTS.md"], 2026));
  const added = ["LICENSE", "NOTICE", "CONTRIBUTING.md", "packages/bundle/LICENSE", ".github/workflows/ci.yml", ".github/workflows/image.yml"];
  const own = ["README.md", "SECURITY.md", "CLA.md", ".github/pull_request_template.md"];
  expect(lines[0]).toBe(`3 tracked files: 0 go, 3 stay, 10 added (${[...added, ...own].join(", ")})`);
  expect(lines[1]).toBe("  stay     2  internal plans, launch checks and account details");
});

test("a copy goes only to an empty folder outside the repository", () => {
  const root = fakeRepo({});
  expect(checkTarget(root, root)).toMatch(/inside this repository/);
  expect(checkTarget(root, join(root, "out"))).toMatch(/inside this repository/);
  const full = mkdtempSync(join(tmpdir(), "oss-out-"));
  writeFileSync(join(full, "x"), "");
  expect(checkTarget(root, full)).toMatch(/isn't empty/);
  expect(checkTarget(root, mkdtempSync(join(tmpdir(), "oss-out-")))).toBeUndefined();
});

test("a file the copy adds can't overwrite one this repository tracks", () => {
  const root = fakeRepo({ "packages/bundle/LICENSE": "ours\n" });
  expect(() => planCopy(root, ["packages/bundle/LICENSE"], 2026)).toThrow(/already tracks: packages\/bundle\/LICENSE/);
});

test("an MIT package that depends on an AGPL workspace package is named, and the command line, which is AGPL, isn't checked", () => {
  const manifests: Record<string, string> = {
    "packages/cli": JSON.stringify({ name: "@sylo/cli", dependencies: { "@sylo/protocol": "workspace:*" } }),
    "packages/bundle": JSON.stringify({
      name: "@sylo/bundle",
      dependencies: { "@sylo/protocol": "workspace:*", zod: "catalog:" },
      peerDependencies: { "@sylo/loop": "workspace:*" },
    }),
  };
  expect(mitImportsOfAgpl((dir) => manifests[dir] ?? "{}")).toEqual([
    "packages/bundle depends on @sylo/protocol, which is AGPL-3.0",
    "packages/bundle depends on @sylo/loop, which is AGPL-3.0",
  ]);
});

test("with more than one MIT package, one depending on another is fine, and each AGPL dependency is named under its own package", () => {
  const manifests: Record<string, string> = {
    "packages/one": JSON.stringify({ name: "@sylo/one", dependencies: { "@sylo/protocol": "workspace:*", "@sylo/two": "workspace:*" } }),
    "packages/two": JSON.stringify({ name: "@sylo/two", peerDependencies: { "@sylo/loop": "workspace:*" } }),
  };
  expect(mitImportsOfAgpl((dir) => manifests[dir] ?? "{}", ["packages/one", "packages/two"])).toEqual([
    "packages/one depends on @sylo/protocol, which is AGPL-3.0",
    "packages/two depends on @sylo/loop, which is AGPL-3.0",
  ]);
});

test("the NOTICE and CONTRIBUTING.md still read right for more than one MIT package", () => {
  const three = ["packages/one", "packages/two", "packages/three"];
  expect(notice(2026, three)).toContain(
    [
      "These parts are licensed under the MIT License instead, so what others build on them isn't bound by the AGPL:",
      "",
      "- `packages/one`: MIT (`packages/one/LICENSE`)",
      "- `packages/two`: MIT (`packages/two/LICENSE`)",
      "- `packages/three`: MIT (`packages/three/LICENSE`)",
      "",
      "",
    ].join("\n"),
  );
  // The name, the logo and the character are no part of either licence, and other companies' marks stay their owners'.
  const brand = notice(2026).split("\n\n").at(-1) ?? "";
  expect(brand).toMatch(/^The name Sylo, the Sylo logo, the hedgehog character .* are not under either licence:/);
  expect(brand).toContain("Hypersonic Laboratories");
  expect(brand).toContain("Other companies' names and logos here");
  expect(
    Math.max(
      ...notice(2026)
        .split("\n")
        .map((line) => line.length),
    ),
  ).toBeLessThanOrEqual(160);
  expect(contributing(three.slice(0, 2))).toContain("Sylo is licensed under AGPL-3.0, and `packages/one` and `packages/two` under MIT (see NOTICE).");
  expect(contributing(three)).toContain("Sylo is licensed under AGPL-3.0, and `packages/one`, `packages/two` and `packages/three` under MIT (see NOTICE).");
});
