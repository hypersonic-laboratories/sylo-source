// What an ask to make an app looks like in the person's words (lab). Shared by the skill hint (a run told to make one reads the create-an-app guide) and the intake
// (an app is no page job, and an ask that says nothing of what it does is a question first).

/**
 * "make me a weather app", "I want a habit tracker", "can you build a dashboard for my spending": a making word, an article, a few words, then what is made. The guide's listed words
 * cannot say these, and the Hub's scoring misses a message this short, so the hint matches them outright.
 */
const APP_ASK =
  /\b(?:(?:make|build|create|design|set up|whip up)(?: me| us)?|(?:i|we) (?:want|need))\s+(?:a|an|my|some)\b[^.?!\n]{0,40}\b(?:apps?|trackers?|dashboards?|widgets?)\b/u;

/**
 * The phrasings APP_ASK's "make me an app" shape misses: "show me my Claude usage in an app", "put my habits as an app", "I want an app that tracks my runs", "get me a small app for
 * my budget". A request word, then the app as the place or the thing (never a bare mention of an app the person already uses).
 */
const APP_PLACE =
  /\b(?:make|build|create|show|give|get|put|turn|want|need|wish|design|set up|whip up|display)\b[^.?!\n]{0,60}\b(?:in|as|into)\s+(?:a|an|my own|its own)\s+(?:[\w-]+\s+){0,2}apps?\b/u;
const APP_THAT =
  /\b(?:make|build|create|want|need|wish|get|give|design|set up|whip up)\b[^.?!\n]{0,24}\b(?:an?|my|some)\s+(?:[\w-]+\s+){0,3}apps?\s+(?:that|which|to|for|with)\b/u;

/** "make me an app", "can you build a new app for me please": the making word and the app, and no word of what it does. */
const BARE_APP_ASK =
  /^\W*(?:(?:hey|hi|ok|okay|so|please|can you|could you|can u|would you|will you|i want you to|i'd like you to)\W+)*(?:(?:make|build|create|design|set up|whip up)(?: me| us)?|(?:i|we) (?:want|need))\s+(?:a|an|my|some)\s+(?:(?:new|simple|small|cool|quick|custom|little|neat|nice|useful|fun|good|great|first|own)\s+)*(?:apps?)(?:\s+(?:for|to) (?:me|us|myself))?(?:\W+(?:please|now|today|for me|thanks|thank you))*\W*$/u;

/**
 * "Install Sylo Dash from the Hub: https://app.dev.sylo.im/hub/page?id=sylo-dash-x1": a Hub page link on a sylo.im host, which the Hub page's Add puts in the composer. It is
 * an app install by `sylo bundle install --url` (the link is read as an entry id, never fetched) and never a page to open in a browser.
 */
const HUB_LINK = /https?:\/\/(?:[a-z0-9-]+\.)*sylo\.im(?::\d+)?\/hub\/page\?(?:[^\s#]*&)?id=[\w.-]+/u;

/** Whether the words ask for an app to be made, or installed from a Hub page link. */
export function isAppAsk(text: string): boolean {
  const words = text.toLowerCase();
  return APP_ASK.test(words) || APP_PLACE.test(words) || APP_THAT.test(words) || HUB_LINK.test(words);
}

/** Whether the words ask for an app and say nothing of what it should do: the one thing to ask first. */
export function isBareAppAsk(text: string): boolean {
  return BARE_APP_ASK.test(text.toLowerCase().trim());
}

/** What says a purpose: a wish to track, keep, log or plan something, or "something for ...". A bare noun (a tracker, habits, a timer) is not one: it is as often a message about an app they already have. */
const PURPOSE =
  /\b(?:(?:want|need|wish|trying|hoping|like)\s+(?:you\s+)?to\s+(?:track|keep|log|remember|plan|manage|see|count|monitor|measure|save|learn|stop|start|organi[sz]e)|keep(?:ing)?\s+track|(?:something|app|tool|dashboard|widget)\s+(?:for|to|that)\s+\w+)\b/iu;

/**
 * Whether earlier words of the person say what an app should do: not themselves an ask for one with nothing said, and more than a few words that give a purpose
 * ("I want to keep track of my runs", "something for my budget"). The intake reads the last few of them when the ask itself is bare.
 */
export function statesAppPurpose(words: string): boolean {
  const text = words.trim();
  // An ask that already names an app ("make me a weather app that ...") was acted on when it came: a later bare "make me an app" is not that app again.
  return !isBareAppAsk(text) && !isAppAsk(text) && !/\b(?:apps?|bundle|screen|button)\b/iu.test(text) && text.split(/\s+/u).length >= 4 && PURPOSE.test(text);
}
