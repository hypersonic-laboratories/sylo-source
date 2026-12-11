/**
 * The starters' words: a title, what it is (your Sylo speaking, first person, and what stays yours) and the one button. They are the app's,
 * never the record's. The titles of the flat four are the protocol's (`STARTER_TITLES`, English, so the edge can name a first step); the app says them in the person's language here
 * (the starter words test holds the English to the protocol's), and your Sylo never sees the descriptions and buttons. The copy lint reads them like any screen's words.
 *
 * A done starter keeps its sentence in the past tense of feeling, and never repeats what was entered (no name, no words).
 */
import { t } from "@lingui/core/macro";

export type StarterWords = {
  readonly title: string;
  readonly description: string;
  readonly button: string | null;
  /** The emoji at the head of its row and its page. */
  readonly emoji?: string;
  /** What a parent says when it is done while a subtask of it is still coming soon: "Email connected", never a plain "Done" that claims the rest. */
  readonly done?: string;
};

export const starterWords = (): Readonly<Record<string, StarterWords>> => ({
  connect: {
    title: t`Connect your email and calendar`,
    description: t`With your email and calendar I can keep track of plans, bills and replies, so nothing slips. I tell you about the few emails that matter and keep the rest quiet, and it all stays in your pod.`,
    button: null,
    done: t`Email connected`,
  },
  "connect-email": {
    title: t`Connect your email`,
    description: t`So I can tell you about the bills, plans and replies that need you, and keep the rest of your inbox quiet. I check new mail through the day, you pick how often, and it all stays in your pod.`,
    button: t`Connect email`,
    emoji: "📧",
  },
  "connect-calendar": { title: t`Connect calendar`, description: t`Coming soon. Calendars aren’t something I can read yet.`, button: null },
  import: {
    title: t`Bring over your memory`,
    description: t`If you’ve talked to ChatGPT or another app for a while, I can pick up what it knows about you, so we don’t start from zero. You see everything that comes in.`,
    button: t`Bring it over`,
    emoji: "🧠",
  },
  setup: {
    title: t`Finish setting up`,
    description: t`Two things that keep you covered: a way back in if you lose this device, and how much I do without asking.`,
    button: null,
  },
  "kept-words": {
    title: t`Save your Emergency Kit`,
    description: t`Your way back in if you lose this device. It’s 24 words, and only you have them.`,
    button: t`Save`,
    emoji: "🛟",
  },
  autonomy: { title: t`Choose how much I do on my own`, description: t`You decide when I ask first. You can change it anytime.`, button: t`Choose` },
  "own-face": {
    title: t`Make your own avatar`,
    description: t`Tell me a little about how you look and I’ll draw you an avatar that’s yours to use anywhere. Only you see it unless you share it.`,
    button: t`Make my avatar`,
  },
  feed: {
    title: t`Shape your feed`,
    description: t`Tell me what you’re into and I’ll keep a feed of things worth your time. Change it whenever you like.`,
    button: t`Shape my feed`,
  },
  card: {
    title: t`Link a card`,
    description: t`I can save you time by shopping or booking. Don’t worry, everything stays private, and I ask before spending anything.`,
    button: t`Add a card`,
  },
  brief: {
    title: t`Set up morning brief`,
    description: t`Each morning I can send you a short note on your day: plans, weather and anything that needs you.`,
    button: t`Set it up`,
    emoji: "☀️",
  },
  named: { title: t`Give me a name`, description: t`You picked what I answer to. You can change it in Settings.`, button: t`Name me` },
  hatched: { title: t`Hatch me`, description: t`You chose how I look.`, button: t`Choose my look` },
});

/** What asking for your own avatar says, wherever the ask is made (this starter's button, and Customize's "Create your own"). */
export const ownAvatarPrompt = () => t`Make me an avatar of my own`;

/** The message a starter's button puts in Chat's composer, for the starters that are a chat. */
export const starterDraft = (starter: string): string | undefined =>
  starter === "own-face"
    ? ownAvatarPrompt()
    : starter === "feed"
      ? t`Help me set up my feed`
      : starter === "brief"
        ? t`Send me a short brief every weekday morning`
        : undefined;

export function wordsOf(starter: string): StarterWords | undefined {
  return starterWords()[starter];
}
