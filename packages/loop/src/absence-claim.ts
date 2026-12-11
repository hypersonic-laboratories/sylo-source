// Replies that say your Sylo has nothing on what was asked ("No health notes have come up", "I don't have that"), which is true only after a search of
// the notes came back empty. Read by sentence shape, narrowly, since a wrong guess costs one more call. English only: other languages rest on
// the recall header's own rule (search before saying you don't have it), which is not worded by language.

const NEGATED = "(?:do not|don't|dont|didn't|did not|haven't|have not|can't|cannot|couldn't|could not|am not|'m not|not)";
const SOFTENER = "(?:currently |actually |really |yet |just |seem to |seeing )*";
// What a person's own notes could hold, as the object of "have", "know" or "find". A bare "that" or "it" counts only when the clause ends on it
// ("I don't have that.", "I don't know that about you yet."), not when a noun follows ("I don't have that kind of power").
const BARE = String.raw`(?:that|it|this|those|them)(?=\s*(?:$|[,.;!…]|about you\b|yet\b|right now\b|on (?:file|hand|record)\b|for you\b))`;
const OF_THEIRS = `(?:${[
  "your|any(?:thing|one)?|something|enough|info|information",
  "a (?:note|record|mention|fact|detail|trace)|notes|records|mentions|facts|details?",
  // biome-ignore lint/security/noSecrets: words of a pattern, which only look random.
  "(?:the|your|their|his|her) (?:answer|date|name|number|details?|notes?|info)",
  "(?:on|about|of) (?:it|that|this|them|you|your)",
].join("|")})`;

// "I don't have that", "I haven't got anything on it", "I can't find it", "I don't see any notes", "I have no record", "I'm not seeing anything".
const I_LACK = new RegExp(
  [
    String.raw`\bi\s+${SOFTENER}${NEGATED}\s+${SOFTENER}(?:have|got|know|find|remember|recall)\s+(?:${BARE}|${OF_THEIRS}\b)`,
    String.raw`\bi\s+${SOFTENER}${NEGATED}\s+${SOFTENER}(?:see|hold|keep|spot)\s+${OF_THEIRS}\b`,
    String.raw`\bi\s+have\s+(?:no|nothing)\s+(?:notes?|records?|info|information|details?|mentions?|trace|facts?|history)\b`,
    String.raw`\bi\s+(?:know|have)\s+nothing\b`,
    String.raw`\b(?:i'm|i am)\s+not\s+(?:seeing|finding|getting|picking up|coming up with)\s+${OF_THEIRS}\b`,
  ].join("|"),
);
// "Nothing came up", "no notes on that", "no health notes have come up", "nothing in your notes", "nothing saved about it".
const NOTHING_FOUND = new RegExp(
  [
    String.raw`\bnothing\b[^.!?]{0,40}\b(?:came up|comes up|turned up|turns up|showed up|shows up|found|saved|noted|kept|stored|on file|on record|in (?:your|my) notes|in what)\b`,
    String.raw`\bnothing\s+(?:saved |noted |kept |stored )?(?:about|on)\s+(?:it|that|them|this)\s*(?:$|[,.;!…]|in\b)`,
    String.raw`\bno\s+(?:\w+\s+){0,2}(?:notes?|records?|mentions?|trace)\s+(?:(?:have |has )?(?:come up|came up|turned up|been found|found|saved)|on|about|for|in|of|from)\b`,
    String.raw`\b(?:isn't|is not|aren't|are not|wasn't|was not|not)\s+(?:anywhere )?in\s+(?:your|my|the)\s+(?:notes?|files?|records?|memory)\b`,
    String.raw`\bnothing\s+(?:on|about)\s+(?:file|record)\b`,
  ].join("|"),
);
// "You haven't told me", "you never mentioned it": the person's own words as the gap (lab's recall check only, `deniesHavingTold`).
const NOT_TOLD = /\byou\s+(?:haven't|have not|never|didn't|did not|hadn't)\s+(?:\w+\s+)?(?:told|mentioned|said|shared|given)\b/;
// What is not a gap in the notes: a power or an account the Sylo lacks ("I don't have access to your email"), or a thing it can't do.
const NOT_NOTES =
  /\b(?:access|permission|a way to|the ability|a connection|connected|signed in|logged in|your (?:email|inbox|gmail|calendar|calendars|bank|card|cards|photos?)|a browser|the app|that app|any way)\b/;
// Words in single quotes ("You told me 'I don't have a dog'") are someone else's.
const SINGLE_QUOTED = /(?<![\p{L}\p{N}])'[^'\n]{3,}'(?![\p{L}\p{N}])/gu;

/** The sentences of `text` that could say it: questions and words in quotes left out. */
function statements(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/"[^"]*"|“[^”]*”/g, " ")
    .replace(SINGLE_QUOTED, " ")
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== "" && !sentence.endsWith("?"));
}

/** `deniesHaving`, and a reply that puts the gap on the person ("you haven't told me"): lab's recall check reads it in a turn that looked at no note. */
export function deniesHavingTold(text: string): boolean {
  return deniesHaving(text) || statements(text).some((sentence) => NOT_TOLD.test(sentence) && !NOT_NOTES.test(sentence));
}

/**
 * Whether `text` says your Sylo has nothing on what was asked: it doesn't have or know it, found nothing, or there are no notes on it. Said of a
 * power or an account it lacks ("I don't have access to your email") it is not.
 */
export function deniesHaving(text: string): boolean {
  return statements(text).some((sentence) => (I_LACK.test(sentence) || NOTHING_FOUND.test(sentence)) && !NOT_NOTES.test(sentence));
}
