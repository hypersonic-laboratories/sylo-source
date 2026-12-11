/**
 * The desktop app's view of git in a session's folder (apps/desktop/src-tauri/src/changes.rs): what git printed for the status and the line counts, and one
 * file's unified diff. The page parses them (apps/code/changes-parse.ts). Undefined answers outside the desktop app's window.
 */
import { tauriInvoke } from "./hands.web.ts";

export type Review =
  | { readonly repo: false; readonly installed: boolean }
  | { readonly repo: true; readonly root: string; readonly prefix: string; readonly status: string; readonly numstat: string };

export async function readReview(folder: string): Promise<Review | undefined> {
  const invoke = tauriInvoke();
  if (invoke === undefined) {
    return undefined;
  }
  try {
    const got = (await invoke("changes_review", { folder })) as {
      ok: boolean;
      repo?: boolean;
      installed?: boolean;
      root?: string;
      prefix?: string;
      status?: string;
      numstat?: string;
    };
    if (got.ok !== true) {
      return undefined;
    }
    return got.repo === true
      ? { repo: true, root: got.root ?? "", prefix: got.prefix ?? "", status: got.status ?? "", numstat: got.numstat ?? "" }
      : { repo: false, installed: got.installed !== false };
  } catch {
    return undefined;
  }
}

export async function readDiff(folder: string, path: string, untracked: boolean): Promise<string | undefined> {
  const invoke = tauriInvoke();
  if (invoke === undefined) {
    return undefined;
  }
  try {
    const got = (await invoke("changes_diff", { folder, path, untracked })) as { ok: boolean; diff?: string };
    return got.ok === true ? (got.diff ?? "") : undefined;
  } catch {
    return undefined;
  }
}
