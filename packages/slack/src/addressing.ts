// Whose Sylo a message is for, read from Slack's own tokens and never from a model. `@Sylo` is always the sender's own Sylo. The one other form is
// the bot's mention, then optionally the word `ask`, then immediately a user mention: that is "ask someone else's Sylo", which phase 1 answers with
// one fixed line and no turn. A user mention anywhere else is ordinary text to the sender's own Sylo.

/** The bot's mention is followed, after optional space and the word `ask`, straight by a user mention. */
const NEXT_MENTION = /^\s*(?:ask\s+)?<@([UW][A-Z0-9]{2,20})(?:\|[^>]{0,80})?>/u;

export type Addressing =
  /** For the sender's own Sylo; `text` is the message with the bot's own mention taken out. */
  | { readonly to: "own"; readonly text: string }
  /** The bot's mention followed straight by another person's: phase 1.5, answered with a fixed line. */
  | { readonly to: "other"; readonly mentioned: string };

/**
 * The addressing of one message. `botUser` is the workspace's bot user id; a DM carries no mention, and text that mentions the bot elsewhere
 * keeps every other mention as text. Only the first mention of the bot counts, and only what follows it is looked at.
 */
export function readAddressing(text: string, botUser: string): Addressing {
  const head = `<@${botUser}`;
  let at = text.indexOf(head);
  while (at !== -1 && ![">", "|"].includes(text[at + head.length] ?? "")) {
    at = text.indexOf(head, at + 1);
  }
  if (at === -1) {
    return { to: "own", text: text.trim() };
  }
  const close = text.indexOf(">", at);
  const after = text.slice(close + 1);
  const mentioned = after.match(NEXT_MENTION)?.[1];
  if (mentioned !== undefined && mentioned !== botUser) {
    return { to: "other", mentioned };
  }
  return { to: "own", text: `${text.slice(0, at)}${after}`.trim() };
}
