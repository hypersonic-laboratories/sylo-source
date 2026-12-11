// The check container's entrypoint: `node container-entry.ts <dir>` reads `<dir>/submission` and `<dir>/context.json` as
// data and prints `checks.json` on stdout. It writes nothing else and imports nothing from the submission.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type CheckContext, checkPath } from "./submission.ts";

const directory = process.argv[2];
if (directory === undefined) {
  process.stderr.write("usage: container-entry <dir>\n");
  process.exit(2);
}
const context = JSON.parse(readFileSync(join(directory, "context.json"), "utf8")) as CheckContext;
process.stdout.write(`${JSON.stringify(await checkPath(join(directory, "submission"), context))}\n`);
