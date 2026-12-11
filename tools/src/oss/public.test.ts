import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asList, asObj, asStr, jobsOf, parseYaml } from "../ci/stages.ts";
import { licenceFiles } from "./licences.ts";
import { classifyPath } from "./paths.ts";
import { PUBLIC_CI, PUBLIC_DIR, PUBLIC_FILES, PUBLIC_README, PUBLIC_SECURITY, publicFiles } from "./public.ts";
import { BUILD, type CopyCommand, INSTALL, TYPECHECK_HEAP, testCommand } from "./standalone.ts";

// The public copy's own CI, read where this repository keeps it; the copy carries that file too, so this holds there as it does here.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ciSource = PUBLIC_FILES[PUBLIC_CI];
if (ciSource === undefined) {
  throw new Error(`${PUBLIC_CI} is no file the copy adds`);
}
const text = readFileSync(join(REPO_ROOT, ciSource), "utf8");
const workflow = asObj(parseYaml(text));
const jobs = Object.values(jobsOf(workflow));
const steps = jobs.flatMap((job) => asList(job.steps).map(asObj));
const usesOf = (action: string) => steps.find((step) => asStr(step.uses)?.startsWith(`${action}@`));

describe("the files the copy adds from this repository's public folder", () => {
  it("go where the copy takes nothing from here, come from files it carries too, and are all the folder holds", () => {
    for (const [path, source] of Object.entries(PUBLIC_FILES)) {
      expect(classifyPath(path).included, path).toBe(false);
      expect(classifyPath(source).included, source).toBe(true);
      expect(source.startsWith(PUBLIC_DIR), source).toBe(true);
    }
    const held = readdirSync(join(REPO_ROOT, PUBLIC_DIR), { withFileTypes: true });
    expect(held.every((entry) => entry.isFile())).toBe(true);
    expect(held.map((entry) => `${PUBLIC_DIR}${entry.name}`).sort()).toEqual(Object.values(PUBLIC_FILES).sort());
  });

  it("are read byte for byte, and none takes the path of a licence file", () => {
    const files = publicFiles(REPO_ROOT);
    expect([...files.keys()]).toEqual(Object.keys(PUBLIC_FILES));
    for (const [path, source] of Object.entries(PUBLIC_FILES)) {
      expect(Buffer.from(files.get(path) ?? []).equals(readFileSync(join(REPO_ROOT, source))), path).toBe(true);
    }
    const licences = licenceFiles(REPO_ROOT, 2026);
    expect([...files.keys()].filter((path) => licences.has(path))).toEqual([]);
  });
});

describe("how the copy says to report a security problem", () => {
  const read = (path: string) => readFileSync(join(REPO_ROOT, PUBLIC_FILES[path] ?? ""), "utf8");
  const security = read(PUBLIC_SECURITY);

  it("asks for a private report, by GitHub's own private reporting or by the address the README gives, and names no person", () => {
    expect(security).toMatch(/Don't open a public issue/);
    expect(security).toContain("**Report a vulnerability**");
    const addresses = [...security.matchAll(/[\w.+-]+@[\w.-]+\.\w+/g)].map((match) => match[0]);
    expect(addresses).toHaveLength(1);
    expect(read(PUBLIC_README)).toContain(addresses[0] ?? "no address");
  });

  it("links only to files the copy holds", () => {
    const links = [...security.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1] ?? "");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(classifyPath(link).included, link).toBe(true);
    }
  });
});

describe("the copy's CI", () => {
  it("runs on a push to main and on every pull request, reads the repository only, and cancels a run a newer push supersedes", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main"] }, pull_request: null });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(jobs.map((job) => job.permissions)).toEqual(jobs.map(() => undefined));
    const concurrency = asObj(workflow.concurrency);
    expect(concurrency["cancel-in-progress"]).toBe(true);
    expect(asStr(concurrency.group)).toMatch(/github\.workflow.*github\.event\.pull_request\.number \|\| github\.ref/);
  });

  it("runs on GitHub's hosted runners, with no secret, variable, environment or runner of ours", () => {
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.map((job) => job["runs-on"])).toEqual(jobs.map(() => "ubuntu-latest"));
    expect(jobs.map((job) => job.environment)).toEqual(jobs.map(() => undefined));
    expect(text).not.toMatch(/\b(?:secrets|vars)\.|self-hosted/);
  });

  it("takes each action at a full commit with its version beside it, Node from .nvmrc and pnpm from package.json's packageManager", () => {
    const uses = text.split("\n").filter((line) => /^\s*(?:- )?uses:/.test(line));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      expect(line).toMatch(/^\s*(?:- )?uses: [\w-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*$/);
    }
    expect(asObj(usesOf("actions/checkout")?.with)["persist-credentials"]).toBe(false);
    expect(asObj(usesOf("actions/setup-node")?.with)["node-version-file"]).toBe(".nvmrc");
    // With no version of its own, the action takes the one packageManager names.
    expect(usesOf("pnpm/action-setup")).toBeDefined();
    expect(usesOf("pnpm/action-setup")?.with).toBeUndefined();
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { readonly packageManager?: string };
    expect(manifest.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
  });

  // pnpm oss:standalone's commands as a shell runs them; a change to either fails here until the other follows.
  it("runs what pnpm oss:standalone runs in a written copy, in its order, with the crypto module built before the tests", () => {
    const shown = (args: readonly string[]): string => args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ");
    const asRun = (command: CopyCommand) => ({ run: `pnpm ${shown(command.args)}`, heap: command.heap });
    // A fresh runner has no store to install from offline: the same frozen lockfile, fetched.
    const install: CopyCommand = { ...INSTALL, args: INSTALL.args.filter((arg) => arg !== "--offline") };
    const runs = steps
      .filter((step) => step.run !== undefined)
      .map((step) => ({ run: asStr(step.run) ?? "", heap: asObj(step.env).NODE_OPTIONS === TYPECHECK_HEAP }));
    const module = runs.filter((step) => !step.run.startsWith("pnpm "));
    expect(runs).toEqual([asRun(install), ...BUILD.map(asRun), ...module, asRun(testCommand("tools"))]);
    // The module's steps are the gate's own (standalone.test.ts holds them to it), and take no heap.
    expect(module.length).toBeGreaterThan(0);
    expect(module.every((step) => step.run.startsWith("tools/ci/") && !step.heap)).toBe(true);
    // A command takes no expression, so nothing a pull request names (its branch, its title) is ever run as shell.
    expect(runs.filter((step) => step.run.includes("${{"))).toEqual([]);
    // The heap is the only environment a step is given.
    expect(steps.flatMap((step) => Object.keys(asObj(step.env)))).toEqual(BUILD.filter((command) => command.heap).map(() => "NODE_OPTIONS"));
  });
});
