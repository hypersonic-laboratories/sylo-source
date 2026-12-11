/** An offer's title as the request the person would make of it: the words of "Let's do it". Pure, no React. */
import { t } from "@lingui/core/macro";
import { START_TITLES } from "@sylo/protocol/client/ideas";

// "you" in an offer's title is the person: the one who does it (after what, that, how, before ... or before a verb: "the thing you keep putting off", "the 80 dollars
// you owe him") becomes "I", the one it is done to or for ("about you", "for you") "me".
const AFTER_WHICH = new Set([
  "what",
  "that",
  "which",
  "how",
  "when",
  "where",
  "whether",
  "if",
  "because",
  "so",
  "thing",
  "things",
  "while",
  "until",
  "once",
  "since",
  "before",
  "after",
  "unless",
  "than",
  "as",
]);
// "you" is the one it is done to or for (so "me") after a preposition or a verb that takes a person ("for you", "help you pull", "remind you to"), before a determiner
// ("draft you a note") or when nothing follows it; otherwise, with a word after it that is not one of those, it is the subject of that word: "the 80 dollars you owe him".
const TAKES_A_PERSON = new Set([
  "about",
  "for",
  "to",
  "with",
  "from",
  "of",
  "on",
  "at",
  "by",
  "into",
  "onto",
  "over",
  "around",
  "against",
  "near",
  "behind",
  "beside",
  "between",
  "without",
  "toward",
  "towards",
  "tell",
  "ask",
  "remind",
  "show",
  "give",
  "send",
  "help",
  "let",
  "get",
  "bring",
  "teach",
  "hand",
  "offer",
  "pass",
  "see",
  "keep",
  "make",
  "find",
  "note",
  "text",
  "email",
  "call",
  "thank",
  "warn",
  "update",
  "notify",
  "prepare",
  "walk",
  "guide",
  "take",
]);
const DETERMINERS = new Set([
  "a",
  "an",
  "the",
  "some",
  "any",
  "my",
  "your",
  "this",
  "that",
  "these",
  "those",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "all",
  "each",
  "every",
]);

// The getting-started offers are fixed copy (`@sylo/loop` idea-start), and none of their titles swaps into a request that reads like a person, so each is asked
// for in words written for it. The ones that need a word from the person end where that word goes: the composer holds the line, and nothing is sent.
// The first five are today's; the rest are the sets before, still on a list that was made then. Three of today's start a routine: the two that
// need a word from the person end where it goes, and the one for email is a tap that opens the connect flow first (./act.ts).
const authored = (): ReadonlyMap<string, string> =>
  new Map([
    [START_TITLES.email, t`Can you set up a routine that briefs me each morning on what matters in my email?`],
    [START_TITLES.news, t`Can you set up a routine that gives me a news briefing every morning on the things I'm into? I follow `],
    [START_TITLES.deals, t`Can you set up a routine that watches for deals and discounts and tells me when one turns up? I'm after `],
    [START_TITLES.deepDive, t`Make me a visual deep dive on `],
    ["I can watch a price for you", t`Can you watch a price for me and tell me when it drops? It's `],
    [START_TITLES.import, t`Can you bring over what ChatGPT knows about me?`],
    ["I can remind you every Monday", t`Can you remind me every Monday to `],
    ["I can turn the thing you keep putting off into a plan", t`There's something I keep putting off. Can you help me turn it into a plan?`],
    ["I can bring over what your other AI knows about you", t`Can you bring over what my other AI knows about me?`],
    ["I can take one small errand off your hands", t`Can you take a small errand off my hands?`],
    ["I can keep track of someone you want to remember", t`There's someone I want to remember. Can you keep track of them for me?`],
  ]);

/** An offer's title ("I can draft your reply to Kunwar") as the person would ask for it ("Can you draft my reply to Kunwar?"), or nothing when it is not in that shape. */
export function askOf(title: string): string | undefined {
  const authoredAsk = authored().get(title.trim());
  if (authoredAsk !== undefined) return authoredAsk;
  const found = /^I(?: can|['’]ll| will)\s+(.+?)[\s.!]*$/u.exec(title.trim());
  const rest = found?.[1];
  if (rest === undefined || rest === "") return undefined;
  const words = rest.split(/\s+/u);
  const swapped = words.map((word, at) => {
    const bare = word.replace(/[^\p{L}'’]/gu, "").toLowerCase();
    const tail = word.slice(word.search(/[^\p{L}'’]*$/u));
    const put = (text: string) => `${text}${tail}`;
    switch (bare) {
      case "me":
        return put("you");
      case "my":
        return put("your");
      case "your":
        return put("my");
      case "yours":
        return put("mine");
      case "yourself":
        return put("myself");
      case "you're":
      case "you’re":
        return put("I'm");
      case "you've":
      case "you’ve":
        return put("I've");
      case "you'll":
      case "you’ll":
        return put("I'll");
      case "you'd":
      case "you’d":
        return put("I'd");
      case "you": {
        const before = (words[at - 1] ?? "").replace(/[^\p{L}'’]/gu, "").toLowerCase();
        const next = words[at + 1];
        const after = (next ?? "").replace(/[^\p{L}'’]/gu, "").toLowerCase();
        if (AFTER_WHICH.has(before)) return put("I");
        if (TAKES_A_PERSON.has(before) || next === undefined || tail !== "" || DETERMINERS.has(after) || /^\d/u.test(after)) return put("me");
        return put("I");
      }
      default:
        return word;
    }
  });
  return `Can you ${swapped.join(" ")}?`;
}
