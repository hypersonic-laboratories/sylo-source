import { fileURLToPath } from "node:url";
import { blockers, planCopy, report, trackedFiles, writeCopy } from "./copy-out.ts";
import { uncommitted } from "./source-git.ts";

// pnpm oss --dry-run           what would go, what stays and why, every scrubber finding as file:line, and each Markdown link to what stays;
//                              exits 1 while anything blocks a copy (a link does not, yet)
// pnpm oss --to <empty folder> writes the public copy there, with no git history; refused while anything is found or an MIT package needs an AGPL one
const USAGE = "usage: pnpm oss --dry-run | --to <empty folder outside this repository>";

function main(argv: readonly string[]): number {
  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const dryRun = argv.includes("--dry-run");
  const toAt = argv.indexOf("--to");
  const target = toAt >= 0 ? argv[toAt + 1] : undefined;
  if (dryRun === (target !== undefined) || (toAt >= 0 && target === undefined)) {
    console.error(USAGE);
    return 2;
  }
  const plan = planCopy(repoRoot, trackedFiles(repoRoot), new Date().getUTCFullYear());
  for (const line of report(plan)) {
    console.log(line);
  }
  if (target === undefined) {
    const blocking = blockers(plan);
    for (const line of blocking) {
      console.error(`a copy would be refused: ${line}`);
    }
    return blocking.length > 0 ? 1 : 0;
  }
  const changes = uncommitted(repoRoot);
  if (changes.length > 0) {
    console.error(`commit or drop these first, so the copy is what was reviewed:\n${changes.join("\n")}`);
    return 1;
  }
  try {
    writeCopy(repoRoot, plan, target);
  } catch (error) {
    console.error(`nothing written: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  console.log(`wrote ${plan.copied.length + plan.added.size} files to ${target}`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
