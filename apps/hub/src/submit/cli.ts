// `pnpm --filter @sylo/hub submit-check <folder or .sylo> [--unlisted] [--github <id>] [--json]`: the deterministic checks of a submission
// on this machine, for an author to try before submitting and for a maintainer to read. It reads bytes only, and the
// command catalogue's gate classes come from this repository's code. The exit code is 1 when a check fails.

import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { loadCatalogue } from "../catalogue.ts";
import { writeReport } from "./report.ts";
import { type CheckContext, checkPath, readSubmission } from "./submission.ts";

async function main(argv: readonly string[]): Promise<number> {
  const [path, ...rest] = argv;
  if (path === undefined || path.startsWith("--")) {
    process.stderr.write("usage: submit-check <folder or .sylo> [--unlisted] [--github <id>] [--json]\n");
    return 2;
  }
  const flag = (name: string): string | undefined => {
    const at = rest.indexOf(name);
    return at === -1 ? undefined : rest[at + 1];
  };
  const catalogue = loadCatalogue();
  const gates: Record<string, string> = {};
  for (const [namespace, actions] of catalogue) {
    for (const action of actions) {
      gates[`${namespace} ${action.name}`] = action.gate;
    }
  }
  const context: CheckContext = {
    submitter: { github: Number(flag("--github") ?? "1") },
    reserved: [...catalogue.keys()],
    unlisted: rest.includes("--unlisted"),
    gates,
  };
  const checks = await checkPath(path, context);
  if (rest.includes("--json")) {
    process.stdout.write(`${JSON.stringify(checks, null, 2)}\n`);
  } else {
    const read = await readSubmission(path).catch(() => ({ files: {}, strays: {} }));
    const isFile = lstatSync(path).isFile();
    const bytes = isFile ? readFileSync(path) : new Uint8Array();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    process.stdout.write(
      writeReport({
        checks,
        files: { ...read.files, ...read.strays },
        archive: isFile ? { sha256, bytes: bytes.length } : undefined,
        head: "0".repeat(40),
        date: new Date().toISOString().slice(0, 10),
        review: { kind: "automatic" },
        unlisted: context.unlisted,
        auditSkipped: "this is a local check; the model reads the version when it is submitted",
      }).md,
    );
  }
  return checks.pass ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
