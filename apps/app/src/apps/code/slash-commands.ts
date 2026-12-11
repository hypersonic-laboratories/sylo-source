/**
 * The slash commands the Code composer offers (./CodePlus.web.tsx): Claude Code's own that run in a session Sylo starts or resumes (its words go to the program as
 * typed, where a leading "/" is a command). Each with what it does, said in the menu's tooltip. A Codex session has none. Pure, and tested as it is.
 *
 *   /co        →  compact, context, cost (and anything with "co" in its name after them)
 */
import { t } from "@lingui/core/macro";

export interface SlashCommand {
  readonly name: string;
  /** What it does, in the tooltip beside it. */
  readonly about: string;
}

/** Claude Code's commands that work in a session run from Sylo, in the order the menu lists them. */
export function claudeCommands(): readonly SlashCommand[] {
  return [
    { name: "compact", about: t`Summarize the conversation so far, to free up room for more` },
    { name: "clear", about: t`Start the conversation over in this session` },
    { name: "context", about: t`Show how much of the conversation’s room is used` },
    { name: "cost", about: t`Show what this session has used so far` },
    { name: "init", about: t`Write a CLAUDE.md that describes this project` },
    { name: "review", about: t`Review a pull request` },
    { name: "security-review", about: t`Look over this branch’s changes for security problems` },
    { name: "pr-comments", about: t`Read the comments on a pull request` },
  ];
}

/** What is typed after a lone leading "/" (the menu's filter), or undefined when the words are not a command being typed. */
export function slashQuery(text: string): string | undefined {
  const m = /^\/([\w-]*)$/.exec(text);
  return m ? (m[1] ?? "") : undefined;
}

/** The commands for `query`: those that start with it first, then those that hold it, each in the list's order. */
export function matchCommands(list: readonly SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (q === "") return [...list];
  const starts = list.filter((c) => c.name.startsWith(q));
  const holds = list.filter((c) => !c.name.startsWith(q) && c.name.includes(q));
  return [...starts, ...holds];
}
