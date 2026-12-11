// The deterministic checks of one version, run in the no-network container: the bytes are written to a scratch folder (plain files, never executable, names already checked by
// the grammar), mounted read-only, and read by the container's data-only entrypoint. The bot itself runs, imports and renders nothing of the submission; `podman` is the only
// process this module starts, and it is started with the arguments `containerArgs` builds.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { SubmissionChecks } from "../submit/check.ts";
import { runInContainer, type Spawn } from "../submit/container.ts";
import type { CheckContext } from "../submit/submission.ts";
import { SEGMENT } from "./scope.ts";

export type Check = (files: Readonly<Record<string, Uint8Array>>, context: CheckContext) => Promise<SubmissionChecks>;

export interface CheckerOptions {
  /** The check image, pinned by digest. */
  readonly image: string;
  /** Where scratch folders are made: an absolute path of plain characters, owned by the bot. */
  readonly work: string;
  readonly spawn?: Spawn;
}

function put(root: string, path: string, bytes: Uint8Array): void {
  const parts = path.split("/");
  if (parts.some((part) => !SEGMENT.test(part))) {
    throw new Error("a path outside the grammar reached the scratch folder");
  }
  let dir = root;
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part);
    mkdirSync(dir, { mode: 0o755, recursive: true });
  }
  const target = join(root, posix.join(...parts));
  writeFileSync(target, bytes, { mode: 0o444, flag: "wx" });
  // Read-only for everyone and executable for no one, whatever the umask did.
  chmodSync(target, 0o444);
}

export function containerChecker(options: CheckerOptions): Check {
  return async (files, context) => {
    mkdirSync(options.work, { recursive: true, mode: 0o755 });
    const directory = mkdtempSync(join(options.work, "check-"));
    try {
      chmodSync(directory, 0o755);
      mkdirSync(join(directory, "submission"), { mode: 0o755 });
      for (const [path, bytes] of Object.entries(files)) {
        put(join(directory, "submission"), path, bytes);
      }
      writeFileSync(join(directory, "context.json"), JSON.stringify(context), { mode: 0o444 });
      return await runInContainer({ image: options.image, directory }, options.spawn);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
}
