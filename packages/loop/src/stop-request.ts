// A message that only asks your Sylo to stop, such as "stop", "never mind" or "hold on please", stops the reply in progress the moment it
// arrives, like the stop button. Decided by rules, not the model: it's cheap to tell and costly to get wrong.

const STOP_PHRASES = [
  "stop",
  "cancel",
  "never mind",
  "nevermind",
  "nvm",
  "forget it",
  "forget about it",
  "hold on",
  "hang on",
  "wait",
  "abort",
  "scratch that",
] as const;

// Words that may follow a stop phrase without changing what it asks.
const FILLER = new Set("it that this please pls now ok okay thanks thank you sorry actually the search one everything all of oh no".split(" "));

const MAX_WORDS = 5;

// Letters and digits of any script are words, with the marks that go with them: "cancel 내일 미팅" says more than "cancel", so it is a message. Punctuation,
// symbols and emoji drop out, and so does a piece with no letter or digit in it (an emoji's variation selector, keycap or joiner): "stop ❤️" still stops.
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
}

/** A stop phrase first, at most five words, and nothing but filler after it. */
export function isStopRequest(text: string): boolean {
  const said = words(text);
  if (said.length === 0 || said.length > MAX_WORDS) {
    return false;
  }
  const joined = said.join(" ");
  const phrase = STOP_PHRASES.find((candidate) => joined === candidate || joined.startsWith(`${candidate} `));
  if (phrase === undefined) {
    return false;
  }
  return said.slice(phrase.split(" ").length).every((word) => FILLER.has(word));
}
