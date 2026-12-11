import { statSync } from "node:fs";
import { win32 } from "node:path";

export interface PnpmStart {
  readonly file: string;
  readonly prefixArgs: readonly string[];
}

export interface PnpmHost {
  readonly platform: NodeJS.Platform;
  readonly node: string;
  readonly isFile: (path: string) => boolean;
}

// How to start the pnpm that started this run (`npm_execpath`) without a shell: its entry script under this Node, or its own executable
// (`.exe` on Windows, no extension elsewhere). Undefined when unset, missing, or a shim only a shell starts (.cmd, .bat, .ps1).
export function pnpmStart(execpath: string | undefined, host: PnpmHost): PnpmStart | undefined {
  if (execpath === undefined || execpath === "") {
    return undefined;
  }
  // win32's extname takes both separators, so one reading serves every platform's path.
  const extension = win32.extname(execpath).toLowerCase();
  if (extension === ".js" || extension === ".cjs" || extension === ".mjs") {
    return { file: host.node, prefixArgs: [execpath] };
  }
  const executable = host.platform === "win32" ? extension === ".exe" : extension === "";
  return executable && host.isFile(execpath) ? { file: execpath, prefixArgs: [] } : undefined;
}

/** This process as a host: its platform, its Node, and the files on its disk. */
export function thisHost(): PnpmHost {
  return { platform: process.platform, node: process.execPath, isFile: (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true };
}
