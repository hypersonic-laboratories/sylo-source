/** What stands in a person's view for one of Sylo's messages (or a task's, or a mail's) that held content from outside. */
export const OUTSIDE_REPLY_LINE = "(a reply that held content from outside; not shown here)";

const NAME = /^[a-z0-9][a-z0-9-]* [a-z0-9][a-z0-9-]*$/;

/** The most command names a follow-up carries from the turn it follows. */
const MOST_RAN = 24;

/** `names` as `<namespace> <action>` only, no argument and no result, each once and at most `MOST_RAN`: the one form a checkpoint keeps of the commands a turn ran. */
export function ranNames(names: readonly string[]): string[] {
  return [...new Set(names.filter((name) => NAME.test(name)))].slice(0, MOST_RAN);
}
