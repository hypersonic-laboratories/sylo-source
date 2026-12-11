import { execFileSync } from "node:child_process";

/**
 * What deploy.yml deploys to staging when what it's built from changed: the edge Worker, the web app's build, the link Worker and the bench
 * Worker, the desktop app's release, and, inside the edge Worker's deploy, the browser box's image, which is built and pushed only when it changed.
 */
export type Target = "edge" | "web" | "link" | "bench" | "box" | "desktop";

export const TARGETS: readonly Target[] = ["edge", "web", "link", "bench", "box", "desktop"];

/** How logs name each target. */
export const TARGET_NAMES: Readonly<Record<Target, string>> = {
  edge: "the edge Worker",
  web: "the web app",
  link: "the link Worker",
  bench: "the bench Worker",
  box: "the browser box's image",
  desktop: "the desktop app",
};

/**
 * What goes into the edge Worker's bundle, as glob paths from the repository's root, and the key-release Worker's, which the edge binds to and
 * which deploys with it. crypto/ and tools/ci/rust.sh build the WebAssembly module both import, so a fix to the core or to its build redeploys them.
 * The edge's deploy also builds and pushes the browser box's image from apps/browser, which a new start then takes.
 */
export const EDGE_INPUTS: readonly string[] = [
  "apps/edge/**",
  "apps/keyrelease/**",
  "apps/browser/**",
  "packages/**",
  "crypto/**",
  "tools/ci/rust.sh",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
];

/**
 * What the browser box's image is made from, as its Dockerfile's final stage copies it: the broker and the image's files, @sylo/protocol's
 * sources and manifest, the crypto core with the script that builds its WebAssembly module, and what the broker stage installs from, the
 * patches, the lockfile and the workspace's settings (Wrangler sends the whole checkout as the build context, but a pnpm install reads only
 * those and the manifests they pin), and the code host's crates with the desktop workspace's manifest and lockfile, which its Rust stage builds.
 * A change to any of these builds and pushes the image again with the edge Worker's deploy; any other leaves the one the Worker already runs.
 * The Worker's configuration is also an input, but not its aliases and vars (BOX_CONFIG): see `boxConfigChange`.
 */
export const BOX_INPUTS: readonly string[] = [
  "apps/browser/**",
  "apps/desktop/src-tauri/Cargo.lock",
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/src-tauri/code-host/**",
  "apps/desktop/src-tauri/host-core/**",
  "packages/protocol/package.json",
  "packages/protocol/src/**",
  "crypto/**",
  "tools/ci/rust.sh",
  "patches/**",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
];

/**
 * The Worker's configuration, which says how the box's container runs: a deploy that skips the image (`--containers-rollout none`) applies none
 * of it. Most edits to it are module aliases and vars, which the Worker's own deploy applies without the image, so a change counts for the box
 * unless it is only to those (`boxConfigChange` compares the rest as parsed JSON, so a key it doesn't know about rebuilds rather than gets missed).
 */
export const BOX_CONFIG = "apps/edge/wrangler.jsonc";

/**
 * What the web app's build is made from: the app, the workspace packages it runs (a repo check keeps them listed, as app.yml's), and the crypto
 * core with the script that builds the WebAssembly module the build serves.
 */
export const WEB_INPUTS: readonly string[] = [
  "apps/app/**",
  "packages/protocol/**",
  "packages/diagnostics/**",
  "packages/connectors/**",
  "packages/mepedia/**",
  "packages/bundle/**",
  "packages/call/**",
  "crypto/**",
  "tools/ci/rust.sh",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
];

/**
 * What the key page (apps/keys) is built from, beyond what the web app is: it ships in the web app's job, the app framing it, so a change to its
 * folder (the pinned key and the signed releases under it among it) deploys the job. It imports the protocol package and the crypto core, both in
 * WEB_INPUTS, and nothing else of the workspace. Kept apart from WEB_INPUTS, which is what app.yml's pushes run on (the app's own tests).
 */
export const KEYS_INPUTS: readonly string[] = ["apps/keys/**"];

/** What the link Worker is built from: its own folder, as it imports no workspace package, and the workspace config wrangler runs with. */
export const LINK_INPUTS: readonly string[] = ["apps/link/**", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json"];

/**
 * What the desktop app's release (desktop-release.yml) is built from: the web build the window shows (the same web app the web target ships),
 * the native app and its crate workspace, your Sylo's runtime bundle the release carries, and the release pipeline itself (its scripts, its
 * plan and its workflow). A change to any of these ships a staging desktop release with the web, so an installed desktop app reaches the same
 * web the staging job just deployed, at most a restart.
 */
export const DESKTOP_INPUTS: readonly string[] = [
  ...WEB_INPUTS,
  "apps/desktop/**",
  "apps/home/**",
  "tools/ci/desktop-release.sh",
  "tools/ci/win-sign.sh",
  "tools/src/desktop-release.ts",
  "tools/src/desktop-release-plan.ts",
  "tools/src/home-component.ts",
  ".github/workflows/desktop-release.yml",
];

/**
 * What the bench Worker and its container's image are built from, as the image's Dockerfile.dockerignore lets it in: the Worker's folder, the
 * image's among it, the contract (packages/bench), the runner (tools/src/bench, the smoke tier the Worker seeds from among it) and the
 * terminal client it starts, the packages they import with their manifests, the crypto core with the script that builds its module, and what
 * the image's install reads, the patches, the lockfile and the workspace's settings. The deploy builds the image each time, so a change to any
 * of these deploys both.
 */
export const BENCH_INPUTS: readonly string[] = [
  "apps/bench/**",
  "packages/bench/**",
  "tools/package.json",
  "tools/src/bench/**",
  "tools/chat/**",
  "packages/protocol/package.json",
  "packages/protocol/src/**",
  "packages/mepedia/package.json",
  "packages/mepedia/src/**",
  "crypto/**",
  "tools/ci/rust.sh",
  "patches/**",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
];

export const INPUTS: Readonly<Record<Target, readonly string[]>> = {
  edge: EDGE_INPUTS,
  web: [...WEB_INPUTS, ...KEYS_INPUTS],
  link: LINK_INPUTS,
  bench: BENCH_INPUTS,
  box: BOX_INPUTS,
  desktop: DESKTOP_INPUTS,
};

/**
 * deploy.yml and what it runs: a change to how a target ships deploys it, so the change is tried at once. The crypto module the deploys bundle is
 * built by deploy.yml itself (tools/ci/rust.sh, in every target's inputs), so no other workflow is part of how a target ships.
 */
export const DEPLOY_PIPELINE: readonly string[] = [".github/workflows/deploy.yml", "tools/ci/health-check.sh", "tools/src/deploy/**"];

/** Runs git with `args` in the current directory and returns what it printed. */
export type Git = (args: readonly string[]) => string;

export const runGit: Git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const COMMIT = /^[0-9a-f]{40}$/;
const NO_COMMIT = /^0{40}$/;

// A string, a comment, or any other single character: what is outside the first two is JSON's punctuation, numbers and literals.
const JSONC_TOKEN = /"(?:[^"\\]|\\[\s\S])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[\s\S]/g;

/** A comma with only whitespace between it and the end of `tokens` is a trailing one: blanked. */
function dropTrailingComma(tokens: string[]): void {
  const last = tokens.findLastIndex((kept) => kept.trim() !== "");
  if (tokens[last] === ",") {
    tokens[last] = "";
  }
}

/** `text` (JSON with comments and trailing commas, as Wrangler reads it) as plain JSON: both left out, strings untouched. */
export function stripJsonc(text: string): string {
  const out: string[] = [];
  for (const [token = ""] of text.matchAll(JSONC_TOKEN)) {
    if (token === '"' || token === "/") {
      throw new SyntaxError(`an unterminated ${token === '"' ? "string" : "comment"}, or a stray slash`);
    }
    if (token.startsWith("//") || token.startsWith("/*")) {
      continue;
    }
    if (token === "}" || token === "]") {
      dropTrailingComma(out);
    }
    out.push(token);
  }
  return out.join("");
}

const byKey = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number => Number(a > b) - Number(a < b);

/** Keys of the Worker's configuration that no container reads: the module aliases and the vars, which the Worker's own deploy applies. */
const WORKER_ONLY_KEYS: ReadonlySet<string> = new Set(["alias", "vars"]);

/**
 * `value` as canonical JSON with the Worker-only keys left out, at any depth but inside a `containers` entry (where every key counts), and with
 * keys sorted so that order and spacing don't count. Everything else counts, so a key this doesn't know about fails safe.
 */
function canonical(value: unknown, inContainers = false): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonical(item, inContainers));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const kept = Object.entries(value).filter(([key]) => inContainers || !WORKER_ONLY_KEYS.has(key));
  return Object.fromEntries(kept.sort(byKey).map(([key, child]) => [key, canonical(child, inContainers || key === "containers")]));
}

/**
 * A Wrangler configuration's text without what only the Worker uses (alias, vars) and without comments, as canonical JSON text; throws when the
 * text can't be read.
 */
export function boxConfigText(text: string): string {
  return JSON.stringify(canonical(JSON.parse(stripJsonc(text)) as unknown));
}

/**
 * How the Worker's configuration changed between `before` and `after`, for the box: "same" when only aliases, vars, comments, key order or
 * spacing differ, "unreadable" when either side can't be read (the file isn't there, or isn't JSON), else "changed". The Worker's name, its
 * exports and bindings, its routes and its containers all count, so a key the box might depend on rebuilds the image rather than get missed.
 */
export function boxConfigChange(before: string, after: string, git: Git = runGit): "same" | "changed" | "unreadable" {
  try {
    return boxConfigText(git(["show", `${before}:${BOX_CONFIG}`])) === boxConfigText(git(["show", `${after}:${BOX_CONFIG}`])) ? "same" : "changed";
  } catch {
    return "unreadable";
  }
}

/**
 * The files from `before` to `after` that `target`'s deploy depends on, or undefined when there's no `before` to compare with: a new branch's
 * all-zero id, a commit this clone lacks, or one that isn't an ancestor of `after`. Callers deploy then, since a needless deploy costs less than
 * a missed one.
 */
export function changedFiles(target: Target, before: string, after: string, git: Git = runGit): readonly string[] | undefined {
  if (!COMMIT.test(before) || NO_COMMIT.test(before) || !COMMIT.test(after)) {
    return undefined;
  }
  try {
    git(["cat-file", "-e", `${before}^{commit}`]);
    git(["merge-base", "--is-ancestor", before, after]);
  } catch {
    return undefined;
  }
  const pathspecs = [...INPUTS[target], ...(target === "box" ? [BOX_CONFIG] : []), ...DEPLOY_PIPELINE].map((path) => `:(glob)${path}`);
  const changed = git(["diff", "--name-only", "--no-renames", before, after, "--", ...pathspecs])
    .split("\n")
    .filter((line) => line !== "");
  if (target !== "box" || !changed.includes(BOX_CONFIG)) {
    return changed;
  }
  // The Worker's configuration counts for the box unless only its aliases or vars changed (those rebuild nothing); the log says when it's unreadable.
  const change = boxConfigChange(before, after, git);
  return change === "same"
    ? changed.filter((file) => file !== BOX_CONFIG)
    : changed.map((file) => (file === BOX_CONFIG && change === "unreadable" ? `${file} (unreadable)` : file));
}
