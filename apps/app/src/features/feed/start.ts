/**
 * The pure part of the Feed's first day: the topics a new person can pick from, the brief those picks make, and when the card that offers them shows.
 * A feed whose brief is still the starting words (`edited: false`) knows nothing of the person, so the edition under it is the day's general news; the
 * card says so and lets them change that in two taps. The brief is saved the way the Feed instructions sheet saves it, so nothing new reaches your Sylo.
 */
import { t } from "@lingui/core/macro";
import { FEED_BRIEF_MAX } from "@sylo/protocol/client/feed";

export type StartTopic = { key: string; label: string; words: string };

/** What a new person can pick, in the order they show. `words` is how the brief names it: it stays English, as the brief does (the edition is matched on it). */
export const START_TOPICS: readonly StartTopic[] = [
  {
    key: "tech",
    get label() {
      return t`Technology`;
    },
    words: "technology and gadgets",
  },
  {
    key: "science",
    get label() {
      return t`Science`;
    },
    words: "science and space",
  },
  {
    key: "business",
    get label() {
      return t`Business`;
    },
    words: "business and markets",
  },
  {
    key: "money",
    get label() {
      return t`Money`;
    },
    words: "personal finance",
  },
  {
    key: "sport",
    get label() {
      return t`Sports`;
    },
    words: "sports and teams",
  },
  {
    key: "music",
    get label() {
      return t`Music`;
    },
    words: "music",
  },
  {
    key: "screen",
    get label() {
      return t`Movies and TV`;
    },
    words: "movies and TV",
  },
  {
    key: "food",
    get label() {
      return t`Food`;
    },
    words: "food and cooking",
  },
  {
    key: "travel",
    get label() {
      return t`Travel`;
    },
    words: "travel",
  },
  {
    key: "health",
    get label() {
      return t`Health`;
    },
    words: "health and fitness",
  },
  {
    key: "games",
    get label() {
      return t`Games`;
    },
    words: "video games",
  },
  {
    key: "world",
    get label() {
      return t`World news`;
    },
    words: "world news",
  },
];

export const START_WORDS = {
  get title() {
    return t`Tell me what you're into`;
  },
  get lede() {
    return t`Until I know, these are the day's general headlines. Pick a few topics and I'll write your feed around them.`;
  },
  get make() {
    return t`Make my feed`;
  },
  get later() {
    return t`Not now`;
  },
  get failed() {
    return t`Couldn't save that. Try again.`;
  },
};

/** The brief a set of picks makes: the topics in the order they show, in the person's own voice, within the brief's limit. */
export function briefFor(picked: ReadonlySet<string>): string {
  const words = START_TOPICS.filter((topic) => picked.has(topic.key)).map((topic) => topic.words);
  // the topics first and nothing else: a pick matches stories with the first 160 characters of the brief as one text, so style words would dilute them
  // (and "skip ..." would be read as something to leave out); the topics are plain words, said once, in a list
  const brief = `Topics I follow: ${words.join(", ")}.`;
  return [...brief].slice(0, FEED_BRIEF_MAX).join("");
}

/** Whether the card shows: a feed that can be steered, still on its starting words, that the person has not sent the card away from. */
export function showsStart(input: { steerable: boolean; edited: boolean | undefined; hidden: boolean }): boolean {
  return input.steerable && input.edited === false && !input.hidden;
}
