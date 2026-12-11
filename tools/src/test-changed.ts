import { fileURLToPath } from "node:url";
import { readWorkspace, runVitest, selectTests, vitestArgs } from "./ci/tests.ts";
import { runGit } from "./deploy/changes.ts";

export const HELP = `Usage: pnpm test:changed [--base <ref>] [--list] [Vitest's options]

Runs the Vitest projects this branch touches, and those depending on them, as CI's pull requests do (tools/src/ci/tests.ts): what changed
since the branch left <ref> (origin/main by default), committed or not, untracked files included. --list prints the selection and runs
nothing. Any other option goes to Vitest, such as --maxWorkers 2.`;

export interface ChangedArgs {
  readonly base: string;
  readonly list: boolean;
  readonly vitest: readonly string[];
}

export function parseChangedArgs(argv: readonly string[]): ChangedArgs | "help" {
  let base = "origin/main";
  let list = false;
  const vitest: string[] = [];
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at] ?? "";
    if (arg === "--help" || arg === "-h") {
      return "help";
    }
    if (arg === "--base") {
      const ref = argv[++at];
      if (ref === undefined || ref.startsWith("-")) {
        throw new Error("--base takes a ref");
      }
      base = ref;
    } else if (arg === "--list") {
      list = true;
    } else {
      vitest.push(arg);
    }
  }
  return { base, list, vitest };
}

/** What this checkout changed since it left `base`: commits, staged and unstaged changes, and untracked files. */
export function branchChanges(base: string, git = runGit): string[] {
  const since = git(["merge-base", base, "HEAD"]).trim();
  const tracked = git(["diff", "--name-only", "--no-renames", since]);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  return [...new Set(`${tracked}\n${untracked}`.split("\n").filter((line) => line !== ""))].sort();
}

function main(argv: readonly string[]): number {
  const parsed = parseChangedArgs(argv);
  if (parsed === "help") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const selection = selectTests(branchChanges(parsed.base), readWorkspace(root));
  process.stderr.write(`${selection.why.join("\n")}\nProjects: ${selection.projects.join(", ")}\n`);
  if (parsed.list) {
    return 0;
  }
  // As a pull request's run: heavy cases left to main's full run skip here too.
  const env = { ...process.env, SYLO_TESTS: "pull-request" };
  return runVitest(root, [...vitestArgs({ projects: selection.projects }), ...parsed.vitest], { env }).status ?? 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`test:changed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
