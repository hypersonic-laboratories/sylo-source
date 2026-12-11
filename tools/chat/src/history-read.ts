// Reading the file of `--import-history` from this machine: a history file (`history-file.ts`) made into the body a deep import sends, or a usage error that
// says what is wrong with it in a line that holds none of its words.
import { readFileSync } from "node:fs";
import { type FileHistory, historyOfFile, readHistoryFile } from "./history-file.ts";
import { UsageError } from "./options.ts";

/** The history of `--import-history`, as the body a deep import sends: a file that can't be read, isn't a history file or holds nothing to send is a bad argument. */
export function readHistory(path: string, options?: { readonly answers?: boolean }): FileHistory {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new UsageError("--import-history takes a history file: a JSON file that can be read", { cause: error });
  }
  const read = readHistoryFile(parsed);
  if (!read.ok) {
    throw new UsageError(`--import-history: ${read.problem}`);
  }
  const history = historyOfFile(read.file, options);
  if (history.problem !== undefined) {
    const why = {
      empty: "it holds no dated message of the person's",
      too_large: "it is more than a history import holds (16 MiB)",
      malformed: "it isn't well-formed text",
    };
    throw new UsageError(`--import-history: the history can't be sent: ${why[history.problem]}`);
  }
  return history;
}
