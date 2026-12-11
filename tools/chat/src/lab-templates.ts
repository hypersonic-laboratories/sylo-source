// The lab's template variables: a lab prompt's words name them as `{tag}`, and the lab fills each in before anything is sent. Words that still hold
// one would reach the account as written, in the person's own voice, so every path that sends a prompt's words refuses them, `--send` among them.

/** The variables a lab prompt's words may name: the run's tag, four random digits, the account's two addresses and its Slack self-DM. */
export const LAB_TEMPLATE_VARS = ["tag", "n4", "self", "self2", "slackself"] as const;

/** The lab's template variables still standing in words about to be sent, each once as `{name}`, in the order they first appear; any other braces are words. */
export function unfilledIn(words: readonly string[]): string[] {
  const standing = new Set<string>();
  for (const text of words) {
    for (const found of text.matchAll(/\{([a-z0-9]+)\}/gu)) {
      if ((LAB_TEMPLATE_VARS as readonly string[]).includes(found[1] ?? "")) {
        standing.add(`{${found[1]}}`);
      }
    }
  }
  return [...standing];
}
