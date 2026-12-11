// What an ask about the Hub looks like in the person's words (lab). The turn or the brief that matches it is told to use the Hub's own commands: the Hub's pages
// do not open in the browser, and a task started for a look is a reply the person waits on for nothing.

const HUB_ASK = /\b(?:the|sylo'?s|your) hub\b/u;

/** A Hub page link is an app install (`isAppAsk`), not a look at the Hub. */
const HUB_PAGE_LINK = /\/hub\/page\?/u;

/** Whether the words ask about the Hub: what it holds, a search of it, a look at one item of it. */
export function isHubAsk(text: string): boolean {
  const words = text.toLowerCase();
  return HUB_ASK.test(words) && !HUB_PAGE_LINK.test(words);
}

/** The line after such a message or brief: the commands that read the Hub, run now by the one asked, and what a miss means. */
export const HUB_ASK_LINE =
  "They ask about the Hub: run it yourself now, in this reply, with sylo skill search --query <words> (no --query lists what it holds; apps, souls or skills lists one kind) and sylo skill inspect --name <id> for one item; never start a task or open a browser for it, the Hub's pages do not open there. Whether an item is on the Hub is what the search lists, never what they have installed: one it does not list is not on the Hub, so say that.";
