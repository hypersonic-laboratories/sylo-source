/**
 * The session rail's state and what it lists, apart from the screen so it is tested without one (./SessionRail.web.tsx draws it).
 *
 * The rail is a wide window's right column beside a coding session: where it runs (the computer, the folder, the model), the files the session wrote or changed
 * (Outputs), and its background tasks (running ones by name, then how many finished). Whether it is open is the person's, kept on this device, open at first.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

import type { Row } from "./data/rows";
import { readMoved } from "./kv-moved";

const KEY = "sylo.code.sessionRail";

/** Its width: a column of rows, as wide as a folder name and a time beside it read. */
export const RAIL_WIDTH = 300;
/** The least the thread keeps beside the rail: narrower (a panel open beside the page), the rail steps aside until there is room again. */
export const RAIL_ROOM = 420;

export const useSessionRail = create<{ readonly open: boolean }>(() => ({ open: readMoved(KEY, "sylo.remote.sessionRail") !== "0" }));

export function toggleSessionRail(): void {
  const open = !useSessionRail.getState().open;
  useSessionRail.setState({ open });
  kv.set(KEY, open ? "1" : "0");
}

/** The tools that write a file: the step's detail names it (first, before any other words the computer added). */
const WRITES = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit", "apply_patch"]);

export interface Output {
  /** The path as the computer named it. */
  readonly path: string;
  /** Its last part, what the row says. */
  readonly name: string;
}

/** The path a writing step names, or none (a detail that is no path: a step the computer gave no file for). */
function pathOf(detail: string): string | undefined {
  const first = detail.trim().split(/\s+/)[0] ?? "";
  if (first === "" || !/[/.]/.test(first)) return undefined;
  return first;
}

/** The files the session wrote or changed, newest first, each once (a file changed again moves up). */
export function outputsOf(rows: readonly Row[]): readonly Output[] {
  const seen = new Map<string, Output>();
  for (const row of rows) {
    if (row.kind !== "steps") continue;
    for (const step of row.steps) {
      if (!WRITES.has(step.name) || step.error === true) continue;
      const path = pathOf(step.detail);
      if (path === undefined) continue;
      seen.delete(path);
      seen.set(path, { path, name: path.split("/").pop() ?? path });
    }
  }
  return [...seen.values()].reverse();
}
