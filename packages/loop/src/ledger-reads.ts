// Which read-gated commands a durable run's ledger records only with their outcome (`once`, in sylo-tool.ts). A start mark is a save of the run's whole sealed
// checkpoint, kept so that a command a restart cut off is answered `interrupted` and never run twice. The read gate alone can't drop it: "read" says the command
// changes nothing of the person's, not that it does nothing (a Hub app's tool that notifies or calls a model, `bundle share`'s file). So the reads that skip it are
// opted in by name, and every read-gated action of the catalogue is on one of the two lists below (`ledger-reads.test.ts`): one on neither keeps both marks.
import type { CommandLine } from "@sylo/cli/command-line";

/**
 * Read-gated actions that do nothing but read, so one a restart cut off is simply run again. The paid reads are among them (a web search or read, places, a connected
 * app's read tool, `calc run`, a note search's embedding, the weather): run again at most once after a restart, within their caps, as the model told `interrupted`
 * was already invited to.
 */
export const RERUN_READS: ReadonlySet<string> = new Set([
  "about show",
  "app help",
  "app run",
  "app search",
  "browser extract",
  "browser look",
  "browser observe",
  "browser wait",
  "bundle actions",
  "bundle check",
  "bundle find",
  "bundle glyphs",
  "bundle list",
  "bundle show",
  "bundle template",
  "calc eval",
  "calc run",
  "calendar list",
  "calendar read",
  "call get",
  "chat file",
  "chat read",
  "chat threads",
  "details list",
  "doc list",
  "doc read",
  "doc show",
  "feed brief",
  "feed list",
  "files folders",
  "files info",
  "files list",
  "files look",
  "files read",
  "files usage",
  "journal day",
  "journal list",
  "journal summary",
  "ledger show",
  "mac calendar-list",
  "mac contacts-find",
  "mac files-find",
  "mac files-list",
  "mac files-read",
  "mac look",
  "mac mail-read",
  "mac mail-search",
  "mac messages-chats",
  "mac messages-read",
  "mac notes-read",
  "mac notes-search",
  "mac obsidian-read",
  "mac obsidian-search",
  "mac obsidian-vaults",
  "mac software-check",
  "mac status",
  "mail count",
  "mail read",
  "mail search",
  "memory show",
  "music list",
  "note list",
  "note profile",
  "note search",
  "note subjects",
  "page list",
  "page read",
  "people inbox",
  "people list",
  "remind list",
  "remote list",
  "remote read",
  "remote search",
  "remote status",
  "schedule list",
  "skill inspect",
  "skill made",
  "skill search",
  "task look",
  "task peek",
  "task read",
  "task windows",
  "time now",
  "todo list",
  "ui ask",
  "ui show",
  "weather forecast",
  "web places",
  "web read",
  "web search",
]);

/**
 * Read-gated actions that do something a second run would do again, or that set what the run goes on with: each keeps its start mark, as a write does. `bundle share`
 * keeps a file in the person's Files, `files open-locked` asks their devices (one of a day's asks), `chat reply` sets the quote of the next message, `mac contacts-export`
 * writes a file on their Mac, `mac use` and `mac wait` choose the Mac the run works on and make it wait for one, and `skill read` holds the task to the skill's commands.
 */
export const MARKED_READS: ReadonlySet<string> = new Set([
  "bundle share",
  "chat reply",
  "files open-locked",
  "mac contacts-export",
  "mac use",
  "mac wait",
  "skill read",
]);

/** Whether a durable run records `action` only with its outcome: a read on `RERUN_READS`, and never a tool of one of the person's apps, whatever its name. */
export function rerunsAfterRestart<C>(
  commandLine: CommandLine<C>,
  action: { readonly namespace: string; readonly action: string; readonly gate: string },
): boolean {
  return action.gate === "read" && commandLine.hubAppTitle(action.namespace) === undefined && RERUN_READS.has(`${action.namespace} ${action.action}`);
}
