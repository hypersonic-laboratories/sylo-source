import { t } from "@lingui/core/macro";

/** What "What's inside" is made of, pure so each piece is tested as it is: a skill's body as readable blocks, and its commands as plain-language rows. */

/** One block of a body read as text a person reads: a heading, a step or bullet, a paragraph or a block of code. */
export type Block =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "step"; readonly mark: string; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "code"; readonly text: string };

/** Markdown's inline marks taken off: bold, italics, code ticks and a link's address, leaving the words. */
export function plain(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`]*)`/g, "$1")
    .trim();
}

/** A body's Markdown as blocks. Nothing is hidden: every line of the text is in one block, only the marks are taken off. */
export function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let code: string[] | undefined;
  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", text: plain(paragraph.join(" ")) });
      paragraph = [];
    }
  };
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*```/.test(line)) {
      if (code === undefined) {
        flush();
        code = [];
      } else {
        blocks.push({ kind: "code", text: code.join("\n") });
        code = undefined;
      }
      continue;
    }
    if (code !== undefined) {
      code.push(line);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const step = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (heading?.[1] !== undefined) {
      flush();
      blocks.push({ kind: "heading", level: Math.min(3, heading[1].length) as 1 | 2 | 3, text: plain(heading[2] ?? "") });
    } else if (step !== undefined && step !== null) {
      flush();
      blocks.push({ kind: "step", mark: step[2] === undefined ? "•" : `${step[2]}.`, text: plain(step[3] ?? "") });
    } else if (line.trim() === "") {
      flush();
    } else {
      paragraph.push(line.trim());
    }
  }
  if (code !== undefined) blocks.push({ kind: "code", text: code.join("\n") });
  flush();
  return blocks;
}

/** One row of "What it can use": what the commands let it do, in words, and whether the row needs a closer look. */
export interface PermissionRow {
  readonly text: string;
  readonly note?: string;
  readonly care?: true;
}

const clicks = () => t`Click, scroll and type on pages`;

/** Each command a skill may list, in the words a person reads. Commands that say the same thing share their words and make one row. */
const words = (): Readonly<Record<string, PermissionRow>> => ({
  "web search": { text: t`Search the web` },
  "web read": { text: t`Read pages on the web` },
  "browser open": { text: t`Open pages in a browser` },
  "browser observe": { text: t`Look at what is on a page` },
  "browser look": { text: t`Look at what is on a page` },
  "browser click": { text: clicks() },
  "browser press": { text: clicks() },
  "browser scroll": { text: clicks() },
  "browser select": { text: clicks() },
  "browser type": { text: clicks() },
  "browser wait": { text: clicks() },
  "browser fill": { text: t`Fill in forms`, note: t`Sign-in details are filled by your device, never read by your Sylo.`, care: true },
  "browser signin": { text: t`Fill in forms`, note: t`Sign-in details are filled by your device, never read by your Sylo.`, care: true },
  "browser pay": { text: t`Pay at a checkout`, note: t`Only after you approve the shop and the amount.`, care: true },
  "calendar list": { text: t`Read your calendar` },
  "calendar read": { text: t`Read your calendar` },
  "details list": { text: t`Read details you saved, like your name and address` },
  "doc show": { text: t`Show you a document` },
  "doc write": { text: t`Write documents for you` },
  "image make": { text: t`Make pictures` },
  "video make": { text: t`Make short videos` },
  "mail draft": { text: t`Write email drafts`, note: t`It does not send them.` },
  "mail read": { text: t`Read your email`, care: true },
  "mail search": { text: t`Read your email`, care: true },
  "note add": { text: t`Remember things about you` },
  "note search": { text: t`Look through what it knows about you` },
  "note list": { text: t`Look through what it knows about you` },
  "todo add": { text: t`Add to and read your to-do list` },
  "todo list": { text: t`Add to and read your to-do list` },
  "remind add": { text: t`Set, show and cancel reminders` },
  "remind list": { text: t`Set, show and cancel reminders` },
  "remind change": { text: t`Set, show and cancel reminders` },
  "remind cancel": { text: t`Set, show and cancel reminders` },
  "remote read": { text: t`See your coding sessions` },
  "remote status": { text: t`See your coding sessions` },
  "remote list": { text: t`See your coding sessions` },
  "remote search": { text: t`See your coding sessions` },
  "remote resume": { text: t`Carry on a coding session that ended` },
  "task peek": { text: t`See how your tasks and sessions are going` },
  "task read": { text: t`See how your tasks and sessions are going` },
  "task ask": { text: t`Ask you a question while it works` },
  "weather forecast": { text: t`Look up the weather` },
  "chat ask": { text: t`Ask you a question with choices to tap` },
  "skill inspect": { text: t`Read another Hub item to check it`, note: t`It reads the item as plain text. Nothing in it is followed.` },
});

/** `uses` as rows, one for each thing it lets the skill do; a command this build has no words for is shown by its own name, never left out. */
export function permissionRows(uses: readonly string[]): PermissionRow[] {
  const lines = words();
  const rows = new Map<string, PermissionRow>();
  for (const command of uses) {
    const row = lines[command] ?? { text: command };
    const kept = rows.get(row.text);
    rows.set(row.text, kept === undefined ? row : { ...kept, ...(row.care === true ? { care: true as const } : {}) });
  }
  return [...rows.values()];
}
