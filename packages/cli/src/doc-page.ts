// The page `sylo doc show` prints: how a document is laid out as a page with a head (a kicker, a title, a lede, numbers, sources) and sections, and
// when one is worth making. The model reads it the first time it means to make a page in a run, so the rule for when costs the prompt a pointer and
// this page holds the rest. Its words for limits, templates and tones come from `@sylo/protocol/client/doc-page`, the same reading `sylo doc write`
// checks a page with, and a test reads the example back through it.
//
// The page holds only definition text: nothing about the person, the same for everyone on a build.

// biome-ignore-all lint/security/noSecrets: a page written out, which only looks random.
import { PAGE_FENCE, PAGE_LIMITS, pageTemplates, pageTones } from "@sylo/protocol/client/doc-page";

/** What one call may print: the whole page, with room to spare. */
export const DOC_PAGE_MAX_CHARS = 2700;

/** The example the page shows: a small, whole page. */
export const DOC_PAGE_EXAMPLE = [
  `:::${PAGE_FENCE}`,
  "template: explain",
  "kicker: HOME · HEATING",
  "title: How a heat pump works",
  "accent: works",
  "lede: It moves heat instead of making it, which is why it can give *three units* of warmth for one of power.",
  "tone: ocean",
  "stat: 3× | heat out per unit of power",
  "stat: -20°C | the cold many still work in",
  "ask: What would it cost for my house?",
  "source: Energy Saver | https://www.energy.gov/energysaver/heat-pump-systems",
  ":::",
  "",
  "## The idea",
  "",
  "A fridge moves heat out of its box. A heat pump does the same to your house, the other way round, which is why it’s cheap to run.",
  "",
  "## What it costs",
  "",
  "Install: £7,000 to £13,000.",
].join("\n");

/** The whole page. */
export function docPage(): string {
  const l = PAGE_LIMITS;
  return [
    "A page is a document they open full screen: a head, then sections.",
    "When: only when they ask for details, an explainer, a guide, a comparison or a deep dive, or the answer is too rich for a message. A quick question gets its answer in a line or two. Never write a page for a yes, a no or one fact.",
    "Order: the short answer first, in the chat. Then research (web search and read, a few good sources), one sylo doc write, then one line saying it is ready.",
    `Start the text with a line :::${PAGE_FENCE}, then one key: value a line: ${pageTemplates.join(" | ")} as template (story: a subject; explain: how or why something works; compare: two or more things; guide: steps to do something); kicker (up to ${l.kicker}: the topic, who, and a year, such as THIRD EYE BLIND · ELEKTRA · 1997); title (up to ${l.title}; name the subject in it, never only a tagline); accent (the title's last words, in colour); lede (up to ${l.lede}; *words* in italics); credits (up to ${l.credits}: who made or wrote the subject, or a byline; leave it out when you have none, never filler); tone (${pageTones.join(" | ")}); stat: value | label (up to ${l.stats}; value up to ${l.statValue}); ask: words they can send to go further (up to ${l.asks}); source: title | https://address (up to ${l.sources}, every one you used).`,
    `End the block with a line :::. Then 3 to ${l.sections} sections, each a ## heading of up to ${l.sectionTitle} characters and plain Markdown under it: short paragraphs, a list, or a table; 60 to 140 words each. No # heading, no HTML, no image, no address in the text but sources.`,
    "Every number and claim comes from what you read; leave out a stat you did not find. End with a section on what is uncertain or open.",
    "Write it as one command: the whole text in single quotes, real line breaks inside them, and every apostrophe, the head’s too, written as the curly ’ (never straight or left out: Blind’s, not Blinds) so a quote never closes early; a $ is fine inside them. A key that does not fit is named when you write; fix it.",
    `sylo doc write --title "How a heat pump works" --text '${DOC_PAGE_EXAMPLE}'`,
  ].join("\n");
}
