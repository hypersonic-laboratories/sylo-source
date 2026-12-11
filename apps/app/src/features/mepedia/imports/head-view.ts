/**
 * The words and numbers at the head of an import's view, in one place so a test reads exactly what the screen draws: the title, the line under it, the quiet
 * line, and the counts row. All of them the server's (`ListedSource.status`, ./status-view); the head words nothing and counts nothing of its own.
 */
import { type ImportLive, titleOf } from "./live-view";
import { type CountCell, countsRow, secondLine } from "./status-view";

export type HeadView = {
  readonly title: string;
  /** The line under the title, or none where it says nothing the counts row does not. */
  readonly second?: string;
  /** The quiet line under it (the messages brought in before). */
  readonly quiet?: string;
  readonly cells: readonly CountCell[];
};

export function headView(live: ImportLive): HeadView {
  const title = titleOf(live);
  // the counts are in the row below: once an import is done, the line says only what they do not
  const line = live.phase === "done" ? secondLine(live.status) : live.line;
  return {
    title,
    ...(line === undefined || line === "" || line === title ? {} : { second: line }),
    ...(live.quiet === undefined ? {} : { quiet: live.quiet }),
    cells: live.repeat === true ? [] : countsRow(live.status),
  };
}
