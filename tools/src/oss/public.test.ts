// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the breakages are workflow text, whose GitHub Actions expressions look like template strings.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asList, asObj, asStr, jobsOf, parseYaml, runWorkflow } from "../ci/stages.ts";
import { CLA_VERSION } from "./agreement.ts";
import { imageWorkflowProblems, PUBLIC_ONLY, RELEASE_REF, RUNNERS, STORE_IF, STORE_RUNNER } from "./image-workflow.ts";
import { COPYRIGHT_HOLDER, contributing, licenceFiles } from "./licences.ts";
import { classifyPath } from "./paths.ts";
import { PUBLIC_CI, PUBLIC_CLA, PUBLIC_DIR, PUBLIC_FILES, PUBLIC_IMAGE, PUBLIC_PR_FORM, PUBLIC_README, PUBLIC_SECURITY, publicFiles } from "./public.ts";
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

describe("how the copy's README says to run a server of one's own", () => {
  const readme = readFileSync(join(REPO_ROOT, PUBLIC_FILES[PUBLIC_README] ?? ""), "utf8");
  const workflowText = readFileSync(join(REPO_ROOT, PUBLIC_FILES[PUBLIC_IMAGE] ?? ""), "utf8");

  it("names the image the copy's own workflow stores: GitHub's registry, the repository's owner in lower case, sylo-server", () => {
    // The workflow's name for what it stores, from the owner GitHub gives the run.
    expect(workflowText).toContain("          OWNER: ${{ github.repository_owner }}\n");
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(workflowText).toContain('          repository="${OWNER,,}/sylo-server"\n          name="ghcr.io/${repository}"\n');
    // The owner the README's own links name is the owner of the repository that workflow runs in.
    const [, owner] = readme.match(/https:\/\/github\.com\/([\w-]+)\/[\w.-]+\/actions\//) ?? [];
    expect(owner).toBeDefined();
    const [, command = ""] = readme.match(/```sh\n((?:.*\n)*?.*docker run (?:.*\\\n)*.*)\n```/) ?? [];
    expect(command.split(/\s+/).at(-1)).toBe(`ghcr.io/${owner?.toLowerCase()}/sylo-server`);
    expect([...readme.matchAll(/ghcr\.io\/\S+/g)].map((match) => match[0])).toEqual([`ghcr.io/${owner?.toLowerCase()}/sylo-server`]);
  });

  it("links the server's own page, which the copy holds, from the section its first row of links names", () => {
    expect(readme).toContain("[Run your own server](#run-your-own-server)");
    expect(readme).toContain("\n## Run your own server\n");
    expect(readme).toContain("[`apps/selfhost`](apps/selfhost/README.md)");
    expect(classifyPath("apps/selfhost/README.md").included).toBe(true);
  });
});

describe("the copy's contributor agreement and the form that agrees to it", () => {
  const read = (path: string) => readFileSync(join(REPO_ROOT, PUBLIC_FILES[path] ?? ""), "utf8");
  const cla = read(PUBLIC_CLA);
  const form = read(PUBLIC_PR_FORM);
  const sentence = /^- \[ \] I have read \[CLA\.md\]\((\S+)\) \(version (\d+)\) and agree to it for this and my future contributions\.$/m;

  it("are carried at the copy's root and as the form GitHub opens a pull request with, byte for byte from this repository's public folder", () => {
    expect([PUBLIC_CLA, PUBLIC_PR_FORM]).toEqual(["CLA.md", ".github/pull_request_template.md"]);
    expect(PUBLIC_FILES[PUBLIC_CLA]).toBe("tools/src/oss/public/CLA.md");
    expect(PUBLIC_FILES[PUBLIC_PR_FORM]).toBe("tools/src/oss/public/pull_request_template.md");
    const files = publicFiles(REPO_ROOT);
    for (const path of [PUBLIC_CLA, PUBLIC_PR_FORM]) {
      const carried = files.get(path);
      expect(carried, path).toBeDefined();
      expect(Buffer.from(carried ?? []).equals(readFileSync(join(REPO_ROOT, PUBLIC_FILES[path] ?? ""))), path).toBe(true);
    }
  });

  it("starts the agreement with its title and its version, the one the code holds an author's record to", () => {
    expect(cla.split("\n").slice(0, 4)).toEqual(["# Sylo Contributor License Agreement", "", `Version ${CLA_VERSION}`, ""]);
    expect([...cla.matchAll(/\bversion \d+/gi)].map((match) => match[0])).toEqual([`Version ${CLA_VERSION}`]);
  });

  it("names the party the licence files name, grants a licence that may be passed on under other terms, and keeps the copyright with the author", () => {
    expect(cla).toContain(`${COPYRIGHT_HOLDER} (the "Company")`);
    const plain = cla.replace(/\s+/g, " ");
    expect(plain).toContain("You hereby grant to the Company and to recipients of software distributed by the Company a perpetual, worldwide, non-exclusive");
    expect(plain).toContain(
      "under license terms of its choice, including terms other than those of the open source licenses under which the Work is published",
    );
    expect(plain).toContain("You reserve all right, title, and interest in and to Your Contributions");
    expect(plain).toContain("it does not assign or transfer ownership of Your Contributions");
    expect(plain).toContain("by ticking the box that names it and its version in the form of a pull request");
    // A text still to be approved is a draft pull request here, never a word in what the copy publishes.
    expect(cla).not.toMatch(/draft|todo|tbd/i);
    expect(Math.max(...cla.split("\n").map((line) => line.length))).toBeLessThanOrEqual(160);
    expect([...cla.matchAll(/\]\(([^)]+)\)/g)]).toEqual([]);
  });

  it("gives the form one box, whose sentence names the agreement at the copy's own address and the version in force", () => {
    expect(form.match(/^\s*[-*] \[[ xX]\]/gm)).toHaveLength(1);
    const [, link, version] = form.match(sentence) ?? [];
    expect(version).toBe(String(CLA_VERSION));
    // The repository the README's own links name is the one whose agreement the box agrees to.
    const [, repository] = read(PUBLIC_README).match(/https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/actions\//) ?? [];
    expect(repository).toBeDefined();
    expect(link).toBe(`https://github.com/${repository}/blob/main/${PUBLIC_CLA}`);
    expect(form).toMatch(/^<!-- .*never merged with GitHub's button.*CONTRIBUTING\.md.* -->\n/);
    expect(form).toContain("## What this changes\n");
    expect(form).toContain("## How you checked it\n");
  });

  it("has CONTRIBUTING.md say how a person agrees and how a change lands, and claim no check that runs on a pull request", () => {
    const words = contributing();
    expect(words).toContain("you agree to the Sylo Contributor License Agreement ([`CLA.md`](CLA.md)), once.");
    expect(words).toContain("The pull request form has a box for it: tick it when you open your first pull request.");
    expect(words).toContain("they agree too, with the same sentence in a comment on it.");
    expect(words).toContain("a pull request is never merged here with GitHub's button");
    expect(words).not.toMatch(/check runs|can't merge|hasn't signed|you sign\b|follow its link/i);
    expect(read(PUBLIC_README)).toMatch(/you agree to our Contributor\s+License Agreement, once, with a box in the pull request form\./);
    expect(read(PUBLIC_README)).not.toMatch(/you sign our/);
    // Every file it links is one the copy holds: a file it adds, or one it takes from here.
    const added = new Set([...licenceFiles(REPO_ROOT, 2026).keys(), ...Object.keys(PUBLIC_FILES)]);
    const links = [...words.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1] ?? "");
    expect(links).toEqual(["CLA.md", "SECURITY.md"]);
    expect(links.filter((link) => !added.has(link))).toEqual([]);
    expect(Math.max(...words.split("\n").map((line) => line.length))).toBeLessThanOrEqual(160);
  });
});

describe("the copy's CI", () => {
  it("runs on a push to main and on every pull request, reads the repository only, and cancels a run a newer push supersedes", () => {
    expect(workflow.on).toEqual({ push: { branches: ["main"] }, pull_request: null, workflow_dispatch: null });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(jobs.map((job) => job.permissions)).toEqual(jobs.map(() => undefined));
    const concurrency = asObj(workflow.concurrency);
    expect(concurrency["cancel-in-progress"]).toBe(true);
    expect(asStr(concurrency.group)).toMatch(/github\.workflow.*github\.event\.pull_request\.number \|\| github\.ref/);
  });

  // Each sync of the copy is a push to its main: while the repository is private its hosted minutes are paid, so a push runs nothing until it is public.
  it("runs a push to main only once the repository is public, and a pull request or a run by hand whatever its visibility", () => {
    const check = jobs.map((job) => asStr(job.if));
    expect(check).toEqual(jobs.map(() => `github.event_name != 'push' || ${PUBLIC_ONLY}`));
    const runs = (event: string, repository: Record<string, string | boolean>) => {
      const github = Object.fromEntries(Object.entries(repository).map(([field, value]) => [`event.repository.${field}`, value]));
      return runWorkflow(workflow, { event, github }).check;
    };
    const whenPrivate = { private: true };
    expect([runs("push", whenPrivate), runs("push", { private: false }), runs("pull_request", whenPrivate), runs("workflow_dispatch", whenPrivate)]).toEqual([
      "skipped",
      "success",
      "success",
      "success",
    ]);
    // An event that carries no word of it runs no push, and another field saying "public" is not taken for it.
    expect([runs("push", {}), runs("push", { visibility: "public" })]).toEqual(["skipped", "skipped"]);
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

// The image workflow as the copy carries it, then broken one way at a time: each breakage must be named, so the check is shown to see it.
describe("the copy's image workflow", () => {
  const imageSource = PUBLIC_FILES[PUBLIC_IMAGE] ?? "";
  const image = readFileSync(join(REPO_ROOT, imageSource), "utf8");
  const broken = (from: string, to: string): string[] => {
    expect(image, from).toContain(from);
    return imageWorkflowProblems(image.replace(from, to));
  };

  it("holds to every rule: a version tag or a run by hand starts it, the build tries what it hands on, and only the store job writes", () => {
    expect(imageWorkflowProblems(image)).toEqual([]);
    const imageJobs = jobsOf(asObj(parseYaml(image)));
    const runs = (trigger: Parameters<typeof runWorkflow>[1]) => runWorkflow(asObj(parseYaml(image)), trigger);
    expect(runs({ event: "push", github: { ref: "refs/tags/v2026-12-16-1" } })).toEqual({ build: "success", store: "success" });
    expect(runs({ event: "workflow_dispatch", github: { ref: "refs/heads/main" } })).toEqual({ build: "success", store: "skipped" });
    expect(runs({ event: "workflow_dispatch", github: { ref: "refs/tags/v2026-12-16-1" } }).store).toBe("skipped");
    expect(asStr(asObj(imageJobs.store).if)).toBe(STORE_IF);
  });

  // A failed row fails the whole build job, which GitHub's implied success() reads: a version is stored for both architectures or for neither.
  it("tries the image on amd64 and on arm64, each on a hosted runner of its own architecture, and stores nothing unless both rows passed", () => {
    const build = asObj(jobsOf(asObj(parseYaml(image))).build);
    expect(RUNNERS).toEqual({ amd64: "ubuntu-26.04", arm64: "ubuntu-26.04-arm" });
    expect(asObj(build.strategy).matrix).toEqual({ include: Object.entries(RUNNERS).map(([arch, runner]) => ({ arch, runner })) });
    expect(build["runs-on"]).toBe("${{ matrix.runner }}");
    const tag = { ref: "refs/tags/v2026-12-16-1" };
    expect(runWorkflow(asObj(parseYaml(image)), { event: "push", github: tag, failed: ["build"] })).toEqual({ build: "failure", store: "skipped" });
    const notEach = "not one for each of amd64 and arm64, each on a runner of its own architecture";
    // An arm64 row on an amd64 runner would build an amd64 image, or need emulation; a row left out would store a version for one architecture.
    expect(broken("            runner: ubuntu-26.04-arm\n", "            runner: ubuntu-26.04\n")).toEqual([
      `build has the rows {"include":[{"arch":"amd64","runner":"ubuntu-26.04"},{"arch":"arm64","runner":"ubuntu-26.04"}]}, ${notEach}`,
    ]);
    expect(broken("          - arch: arm64\n            runner: ubuntu-26.04-arm\n", "")).toEqual([
      `build has the rows {"include":[{"arch":"amd64","runner":"ubuntu-26.04"}]}, ${notEach}`,
    ]);
    expect(broken("    runs-on: ${{ matrix.runner }}\n", "    runs-on: ubuntu-latest\n")).toEqual([
      'build runs on "ubuntu-latest", not its row\'s runner (${{ matrix.runner }})',
    ]);
    const goesOn = "goes on past a failure (continue-on-error): a version is stored only when every row and every check passed";
    expect(broken("    timeout-minutes: 120\n", "    timeout-minutes: 120\n    continue-on-error: true\n")).toEqual([`build ${goesOn}`]);
    expect(broken("      - name: The image, built and tried\n", "      - name: The image, built and tried\n        continue-on-error: true\n")).toEqual([
      `build's step The image, built and tried ${goesOn}`,
    ]);
  });

  // The store job compares the image id each row tried with the one its archive loads as, and what an id is depends on the Docker a release carries.
  it("runs every job on GitHub's hosted runners by these named labels, of one Ubuntu release, never ubuntu-latest", () => {
    const store = asObj(jobsOf(asObj(parseYaml(image))).store);
    expect(store["runs-on"]).toBe(STORE_RUNNER);
    const releaseOf = (label: string) => label.replace(/-arm$/, "");
    expect(new Set([STORE_RUNNER, ...Object.values(RUNNERS)].map(releaseOf))).toEqual(new Set(["ubuntu-26.04"]));
    expect(image).not.toMatch(/runs-on: ubuntu-latest|runner: ubuntu-latest/);
    const notNamed = (label: string) =>
      `runs a job on ${label}: GitHub's hosted runners by a named Ubuntu release alone, never ubuntu-latest or a runner of ours`;
    const storeOn = "    runs-on: ubuntu-26.04\n    timeout-minutes: 30\n";
    // ubuntu-latest can land on either release while GitHub moves it, so one job could run another release's Docker than the rest.
    expect(broken(storeOn, storeOn.replace("ubuntu-26.04", "ubuntu-latest"))).toEqual([
      'store runs on "ubuntu-latest", not GitHub\'s ubuntu-26.04',
      notNamed('"ubuntu-latest"'),
    ]);
    const rows = (amd64: string, arm64: string) =>
      `build has the rows {"include":[{"arch":"amd64","runner":"${amd64}"},{"arch":"arm64","runner":"${arm64}"}]}, not one for each of amd64 and arm64, ` +
      "each on a runner of its own architecture";
    expect(broken("            runner: ubuntu-26.04\n", "            runner: ubuntu-latest\n")).toEqual([
      rows("ubuntu-latest", "ubuntu-26.04-arm"),
      notNamed('"ubuntu-latest"'),
    ]);
    const apart =
      "runs its jobs on more than one Ubuntu release (ubuntu-24.04, ubuntu-26.04): the rows and the store job move together, as the ids they compare do";
    expect(broken("            runner: ubuntu-26.04-arm\n", "            runner: ubuntu-24.04-arm\n")).toEqual([
      rows("ubuntu-26.04", "ubuntu-24.04-arm"),
      apart,
    ]);
    expect(broken(storeOn, storeOn.replace("ubuntu-26.04", "ubuntu-24.04"))).toEqual(['store runs on "ubuntu-24.04", not GitHub\'s ubuntu-26.04', apart]);
  });

  it("names a trigger a stranger's pull request, a branch or a schedule could start, and a dispatch that takes inputs", () => {
    expect(broken("  workflow_dispatch:\n", "  workflow_dispatch:\n  pull_request:\n")).toEqual([
      "starts on pull_request: only a pushed version tag and a run by hand start it",
    ]);
    expect(broken('    tags: ["v[0-9]*"]\n', '    tags: ["v[0-9]*"]\n    branches: [main]\n')).toEqual([
      'starts on a push of {"tags":["v[0-9]*"],"branches":["main"]}: only of a tag v and a digit',
    ]);
    // vtest or vnext would be built and stored as a version.
    expect(broken('    tags: ["v[0-9]*"]\n', '    tags: ["v*"]\n')).toEqual(['starts on a push of {"tags":["v*"]}: only of a tag v and a digit']);
    expect(broken("  workflow_dispatch:\n", "  workflow_dispatch:\n    inputs:\n      store:\n        type: boolean\n")).toEqual([
      "has no run by hand with no inputs, its dry run",
    ]);
  });

  it("names a write scope anywhere but the store job, and a store job that runs for anything but a pushed version tag", () => {
    expect(broken("    permissions:\n      contents: read\n", "    permissions:\n      contents: read\n      packages: write\n")).toEqual([
      'build has the permissions {"contents":"read","packages":"write"}, not {"contents":"read"}',
    ]);
    expect(broken("permissions: {}\n", "permissions:\n  contents: read\n")).toEqual([
      'grants {"contents":"read"} to every job: the workflow grants nothing, each job its own',
    ]);
    expect(broken(`    if: ${STORE_IF}\n`, "    if: startsWith(github.ref, 'refs/tags/v')\n")).toEqual([
      "store runs if startsWith(github.ref, 'refs/tags/v'), not only for a pushed version tag",
    ]);
    expect(broken("    needs: build\n", "")).toEqual(["store doesn't wait for build, which tries what it stores"]);
  });

  it("names a store job that reads the repository, runs its code or pushes what it didn't check", () => {
    const restore = "      - name: The amd64 image, from the build job\n";
    const checkout = "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n";
    expect(broken(restore, `${checkout}${restore}`)).toEqual([
      "store runs actions/checkout: it checks nothing out and runs only actions/cache/restore and actions/attest",
    ]);
    const load = '            docker load --input ".image/sylo-server-${arch}.tar"\n';
    expect(broken(load, `            node tools/patch.ts\n${load}`)).toEqual(["store runs the repository's code or a package: node tools/patch.ts"]);
    expect(broken('            printf \'%s  %s\\n\' "${archive}" ".image/sylo-server-${arch}.tar" | sha256sum --check --strict --quiet\n', "")).toEqual([
      "store pushes an image it didn't first check against the archive's digest",
    ]);
    const handOff = "store takes an architecture's image from no hand-off of this run's own, or goes on without one";
    expect(broken("          fail-on-cache-miss: true\n", "")).toEqual([handOff]);
    expect(broken("          key: image-${{ github.run_id }}-${{ github.sha }}-arm64\n", "          key: image-${{ github.sha }}-arm64\n")).toEqual([handOff]);
    expect(broken("          path: .image/sylo-server-arm64.tar\n", "          path: .image/sylo-server-amd64.tar\n")).toEqual([handOff]);
    expect(broken(`        if: ${PUBLIC_ONLY}\n`, "        if: github.event.repository.private == false\n")).toEqual([
      "store attests whatever the repository's visibility, which GitHub refuses on a private one below Enterprise Cloud",
    ]);
    expect(broken('            if [[ ${loaded} != "${image}" ]]; then\n', "            if false; then\n")).toEqual([
      "store pushes an image it didn't first check against the id of the image the build job tried",
    ]);
    expect(broken("RELEASE} =~ ^[0-9][0-9A-Za-z._-]{0,62}$ ]]", "RELEASE} =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,62}$ ]]")).toEqual([
      "store takes the build job's release without reading it as a release (^[0-9][0-9A-Za-z._-]{0,62}$)",
    ]);
  });

  it("names a store job that goes on when an architecture's build named nothing, or loads one without checking it by what its own build named", () => {
    const words = "store goes on without first reading each architecture's archive digest and image id as words";
    expect(broken('          said arm64 "${ARCHIVE_ARM64}" "${IMAGE_ARM64}"\n', "")).toEqual([words]);
    expect(broken("$2 =~ ^[0-9a-f]{64}$ || ! $3 =~ ^sha256:[0-9a-f]{64}$", "$2 =~ ^[0-9a-f]*$ || ! $3 =~ ^sha256:")).toEqual([words]);
    const loaded = "store doesn't load and check each architecture's archive by what that architecture's build named";
    expect(broken('          load arm64 "${ARCHIVE_ARM64}" "${IMAGE_ARM64}"\n', "")).toEqual([loaded]);
    // The arm64 archive checked against the amd64 build's image id.
    const images = "          IMAGE_ARM64: ${{ needs.build.outputs.image_arm64 }}\n        run: |\n          load() {";
    expect(broken(images, images.replace("image_arm64", "image_amd64"))).toEqual([loaded]);
  });

  it("names a version pushed twice, a registry copy not judged after the push, and latest moved without the comparison or beside another store", () => {
    expect(broken("              if ! whole; then\n", "              if false; then\n")).toEqual([
      "store pushes a version without first refusing one the registry holds as another image",
    ]);
    expect(broken(" || ! whole; then\n", "; then\n")).toEqual(["store doesn't judge the registry's list against the tried images after making it"]);
    expect(broken('          if [[ ${newest} != "${RELEASE}" ]]; then\n', "          if false; then\n")).toEqual([
      "store moves latest without first comparing the version with every version stored",
    ]);
    expect(broken("    concurrency:\n      group: image-store\n      cancel-in-progress: false\n", "")).toEqual([
      "store stores beside another tag's store, or cuts one off, so latest could be moved back",
    ]);
    expect(broken("  cancel-in-progress: false\ndefaults:", "  cancel-in-progress: true\ndefaults:")).toEqual([
      "cuts a run off for a newer one: a store stopped half-way leaves its version half done",
    ]);
  });

  it("names a push on any answer but a 404 to a token for pull and push, and one with no stop for the others", () => {
    const pushOn = "store pushes on an answer other than a 404 to a token for pull and push, which alone says a name isn't stored";
    // An architecture's name, then the version's.
    expect(broken("              404)\n                docker tag", "              404 | 403)\n                docker tag")).toEqual([pushOn]);
    expect(broken("            404)\n              put amd64\n", "            404 | 403)\n              put amd64\n")).toEqual([
      pushOn,
      "store makes the version's list from anything but the two architectures' names it judged, or for a version already stored",
    ]);
    const notPushed = 'not 200 or 404: it is not pushed."\n                exit 1\n';
    expect(broken(notPushed, notPushed.replace("exit 1", "true"))).toEqual([pushOn]);
    const nothingPushed = 'not 200 or 404: nothing is pushed."\n              exit 1\n';
    expect(broken(nothingPushed, nothingPushed.replace("exit 1", "true"))).toEqual([pushOn]);
    expect(broken('scope="repository:${repository}:pull,push"', 'scope="repository:${repository}:pull"')).toEqual([pushOn]);
  });

  it("names an architecture's name taken as stored whatever it holds, and a version's list made, or judged, other than of the two images tried", () => {
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(broken('            if ! tried "${part}" "${image[${arch}]}"; then\n', "            if false; then\n")).toEqual([
      "store pushes an architecture's image without refusing a name the registry holds as another image",
    ]);
    const made = "store makes the version's list from anything but the two architectures' names it judged, or for a version already stored";
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(broken(' "${name}:amd64-${RELEASE}" "${name}:arm64-${RELEASE}"\n', ' "${name}:amd64-${RELEASE}"\n')).toEqual([made]);
    expect(broken("              put arm64\n              docker buildx", "              docker buildx")).toEqual([
      "store pushes on an answer other than a 404 to a token for pull and push, which alone says a name isn't stored",
      made,
    ]);
    const judged = "store judges the version's list by less than exactly Linux on amd64 and arm64, each the image its row tried";
    expect(broken('[[ ${platforms} == "linux/amd64 linux/arm64" ]] || return 1', "[[ -n ${platforms} ]] || return 1")).toEqual([judged]);
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(broken('              tried "${name}:${arch}-${RELEASE}" "${image[${arch}]}" || return 1\n', "")).toEqual([judged]);
    expect(broken("            for arch in amd64 arm64; do\n", "            for arch in amd64; do\n")).toEqual([judged]);
    expect(
      broken(
        "          IMAGE_ARM64: ${{ needs.build.outputs.image_arm64 }}\n          ACTOR:",
        "          IMAGE_ARM64: ${{ needs.build.outputs.image_amd64 }}\n          ACTOR:",
      ),
    ).toEqual([judged]);
  });

  it("names latest decided on part of the registry's list, or on tags that aren't versions, and a token on curl's command line", () => {
    const partial = "store could decide latest on part of the registry's list: every page followed, a bounded number, each ask failing on an error";
    const listing = "curl --fail --silent --show-error --config - \\\n              --dump-header";
    expect(broken(listing, listing.replace("--fail ", ""))).toEqual([partial]);
    expect(broken("            if ((page > 20)); then\n", "            if false; then\n")).toEqual([partial]);
    expect(broken("            [[ -n ${next} ]] || break\n", "            break\n")).toEqual([partial]);
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(broken("grep -E '^[0-9][0-9A-Za-z._-]{0,62}$' <<<\"${tags}\"", "grep -E '.' <<<\"${tags}\"")).toEqual([
      "store compares the release with tags that aren't versions (a version starts with a digit)",
    ]);
    const asked =
      'printf \'user = "%s:%s"\\n\' "${ACTOR}" "${TOKEN}" \\\n            | curl --fail --silent --show-error --config - "https://ghcr.io/token?scope=${scope}';
    expect(broken(asked, 'curl --fail --silent --show-error --user "${ACTOR}:${TOKEN}" "https://ghcr.io/token?scope=${scope}')).toEqual([
      "puts a token on curl's command line, where the runner's other processes can read it: it goes on curl's input",
    ]);
  });

  it("names a login lost before the provenance, a sign-out that can be skipped, and a push before the login", () => {
    const signedOut = "      - name: Signed out of the registry\n        if: always()\n        run: docker logout ghcr.io\n";
    const outOfPlace = "store signs out anywhere but its last step, which runs whatever happened, after the provenance that needs the login";
    expect(broken(signedOut, "")).toEqual([outOfPlace]);
    expect(broken(signedOut, signedOut.replace("        if: always()\n", ""))).toEqual([outOfPlace]);
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    const named = '          name="ghcr.io/${repository}"\n';
    expect(broken(named, `${named}          trap 'docker logout ghcr.io' EXIT\n`)).toEqual([outOfPlace]);
    expect(broken('"${TOKEN}" | docker login ghcr.io --username "${ACTOR}" --password-stdin', '"${TOKEN}" >/dev/null')).toEqual([
      "store pushes before it signs in",
    ]);
  });

  it("names a build job that hands on an untried image, or one from a run by hand, or under another run's key", () => {
    // biome-ignore lint/security/noSecrets: workflow text, which only looks random to the check.
    expect(broken('        run: bash apps/selfhost/check-image.sh sylo-server:candidate "${RELEASE}"\n', "        run: echo skipped\n")).toEqual([
      "build hands on an image the trials haven't tried",
    ]);
    expect(broken("        id: saved\n        if: github.event_name == 'push'\n", "        id: saved\n")).toEqual([
      "build hands on an image for a run by hand, which stores nothing",
    ]);
    const key = "build hands the image on under a key or path that isn't this run's own and its row's architecture's";
    const rowKey = "          key: image-${{ github.run_id }}-${{ github.sha }}-${{ matrix.arch }}\n";
    expect(broken(rowKey, rowKey.replace("${{ github.run_id }}-", ""))).toEqual([key]);
    // Both rows would save under one key, and the second would find it taken.
    expect(broken(rowKey, rowKey.replace("-${{ matrix.arch }}", ""))).toEqual([key]);
    expect(broken("          path: .image/sylo-server-${{ matrix.arch }}.tar\n", "          path: .image/sylo-server.tar\n")).toEqual([key]);
    const checkArch = '          if [[ ${built} != "linux/${ARCH}" ]]; then\n';
    expect(broken(checkArch, "          if false; then\n")).toEqual(["build hands on an image it didn't check is of its row's architecture"]);
    const outputs = "build names an image's outputs other than by its row's architecture, so one row's could replace the other's";
    expect(broken('echo "archive_${ARCH}=', 'echo "archive=')).toEqual([outputs]);
    expect(broken("      image_arm64: ${{ steps.saved.outputs.image_arm64 }}\n", "      image_arm64: ${{ steps.saved.outputs.image_amd64 }}\n")).toEqual([
      outputs,
    ]);
    expect(broken(`=~ ${RELEASE_REF} ]]`, "=~ ^refs/tags/v(.+)$ ]]")).toEqual([
      "build takes a release from a tag that isn't v and a digit (^refs/tags/v([0-9][0-9A-Za-z._-]{0,62})$)",
    ]);
    const install = 'pnpm install --frozen-lockfile --ignore-scripts --filter "@sylo/chat..."';
    expect(broken(install, install.replace(" --ignore-scripts", ""))).toEqual(["build installs other than exactly from the lockfile with no install script"]);
  });

  it("names an action taken by a tag, a kept checkout token, a shared cache, a secret, our runners and an expression in a command", () => {
    // biome-ignore lint/security/noSecrets: an action's commit, pinned.
    expect(broken("actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6", "actions/attest@v4")).toEqual([
      "takes actions/attest@v4, not pinned by its full commit",
    ]);
    expect(broken("          persist-credentials: false\n", "")).toEqual(["keeps the checkout's token in the work tree"]);
    expect(broken("          package-manager-cache: false\n", "")).toEqual([
      "takes setup-node's package cache, which a pull request's run of another workflow could have written",
    ]);
    expect(broken('--tag "${NAME}:latest"', '--cache-from type=gha --tag "${NAME}:latest"')).toEqual([
      "names a secret, a variable, a runner of ours or a shared build cache",
    ]);
    expect(broken("          TOKEN: ${{ github.token }}\n", "          TOKEN: ${{ secrets.REGISTRY_TOKEN }}\n")).toEqual([
      "names a secret, a variable, a runner of ours or a shared build cache",
    ]);
    expect(broken("    runs-on: ubuntu-26.04\n    timeout-minutes: 30\n", "    runs-on: [self-hosted, sylo-main]\n    timeout-minutes: 30\n")).toEqual([
      'store runs on ["self-hosted","sylo-main"], not GitHub\'s ubuntu-26.04',
      'runs a job on ["self-hosted","sylo-main"]: GitHub\'s hosted runners by a named Ubuntu release alone, never ubuntu-latest or a runner of ours',
      "names a secret, a variable, a runner of ours or a shared build cache",
    ]);
    // A row of ours too.
    expect(broken("            runner: ubuntu-26.04-arm\n", "            runner: self-hosted\n")).toEqual([
      'build has the rows {"include":[{"arch":"amd64","runner":"ubuntu-26.04"},{"arch":"arm64","runner":"self-hosted"}]}, not one for each of amd64 and ' +
        "arm64, each on a runner of its own architecture",
      'runs a job on "self-hosted": GitHub\'s hosted runners by a named Ubuntu release alone, never ubuntu-latest or a runner of ours',
      "names a secret, a variable, a runner of ours or a shared build cache",
    ]);
    expect(
      broken(
        'bash apps/selfhost/check-image.sh sylo-server:candidate "${RELEASE}"',
        "bash apps/selfhost/check-image.sh sylo-server:candidate ${{ github.ref_name }}",
      ),
    ).toEqual(["expands an expression inside a command (The image, built and tried): values go through the environment"]);
  });
});
