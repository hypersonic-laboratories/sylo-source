/**
 * Memory: the sample choices for what Sylo keeps (Mepedia → What Sylo keeps), in the sample-data build and nowhere else. What it
 * remembers lives in Mepedia, line by line, each correctable and forgettable on its page (the founder's
 * call: memories live in Mepedia, and so do import and export); this module holds the rest for the samples: whether the scripted
 * chat keeps new things at all, whether it says so when it does, and the topics it leaves out.
 *
 * NOT THE PERSON'S SETTING. In a build with a backend that is one setting their Sylo keeps, the same on every device, read and
 * changed over the chat's connection (./keeping/live.ts), and nothing there reads this file. These choices are a stand-in behind
 * the same interface (./keeping/sample.ts, handed this store by ./noted/use-noted.ts): no Sylo ever reads them.
 *
 *   const prefs = useMemoryPrefs();                  // { rememberNew, showWhenRemembered, leaveOutTopics }
 *   useMemoryPrefs.getState().leaveOut('my health')  // a topic Sylo won't keep
 *   factFrom('Remember that I take my coffee black') // 'You take your coffee black'
 *   leftOutBy('My health check is in May', topics)   // 'my health' (the topic it falls under)
 *
 * Persisted on this device (MMKV; localStorage on the web) in the sample-data build alone. The sample chat follows them when you ask it to
 * remember something (mock/scenarios.ts rememberScenario), and the sample pages' import leaves out the
 * lines under a left-out topic (noted/sample-import). Its matching is the samples' own, looser than a real Sylo's (it skips small
 * words and plurals), which is why the sample page keeps the words it was designed with and says nothing of how a real one matches.
 * Reading a pasted reply into lines is noted/import-lines, which a build with a backend uses too; nothing of this module is in that
 * build's Mepedia.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { MOCK } from "@/api/config";
import { zustandStorage } from "@/state/storage";

/**
 * Where the sample choices are kept: on this device in the sample-data build, and nowhere in any other. A build with a backend
 * loads this module with the rest of the sample chat, and must neither read a "remember", a "say" or a topic kept on the device
 * (an earlier sample-data build's, on the same device) nor ever write one: there the store holds its defaults in memory, unread.
 */
const NOWHERE = createJSONStorage(() => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined }));

type Prefs = {
  /** Keep new things you tell Sylo (off: it remembers nothing new; what's kept stays). */
  rememberNew: boolean;
  /** Say so in Chat when it keeps something ("Show when Sylo remembers something"). */
  showWhenRemembered: boolean;
  /** Topics Sylo should never keep, in your words. */
  leaveOutTopics: string[];
};

type PrefsStore = Prefs & {
  set: (patch: Partial<Prefs>) => void;
  leaveOut: (topic: string) => void;
  keep: (topic: string) => void;
};

export const useMemoryPrefs = create<PrefsStore>()(
  persist(
    (set, get) => ({
      rememberNew: true,
      showWhenRemembered: true,
      leaveOutTopics: [],
      set: (patch) => set(patch),
      leaveOut: (topic) => {
        const t = topic.trim().replace(/\s+/g, " ");
        if (!t || get().leaveOutTopics.some((x) => x.toLowerCase() === t.toLowerCase())) return;
        set({ leaveOutTopics: [...get().leaveOutTopics, t] });
      },
      keep: (topic) => set({ leaveOutTopics: get().leaveOutTopics.filter((x) => x !== topic) }),
    }),
    { name: "sylo.memory", storage: MOCK ? zustandStorage : NOWHERE, version: 1, partialize: ({ set: _s, leaveOut: _l, keep: _k, ...rest }) => rest },
  ),
);

/** Your words, turned to face you: "I take my coffee black" → "You take your coffee black". */
const FLIP: [RegExp, string][] = [
  [/\bI['’]m\b/gi, "you’re"],
  [/\bI am\b/gi, "you are"],
  [/\bI['’]ve\b/gi, "you’ve"],
  [/\bI['’]d\b/gi, "you’d"],
  [/\bI['’]ll\b/gi, "you’ll"],
  [/\bI\b/g, "you"],
  [/\bmyself\b/gi, "yourself"],
  [/\bmy\b/gi, "your"],
  [/\bmine\b/gi, "yours"],
  [/\bme\b/gi, "you"],
];

/** A message that asks Sylo to keep a fact ("Remember that …", "Remember I …"; not "Remember to …"). */
export function asksToRemember(text: string): boolean {
  return /^(please\s+)?remember\s+(that\b|i\b|i['’]|my\b)/i.test(text.trim());
}

/** What follows "Remember that", as you said it: "I take my coffee black". */
export function rememberedPart(prompt: string): string {
  return prompt
    .trim()
    .replace(/^(please\s+)?remember(\s+that)?[\s,:]*/i, "")
    .replace(/[.!\s]+$/, "")
    .trim();
}

/**
 * The line Sylo keeps when you say "Remember that …": what follows, turned to face you, as one
 * plain sentence without its full stop. Empty when there's nothing after "remember".
 */
export function factFrom(prompt: string): string {
  let t = rememberedPart(prompt);
  if (!t) return "";
  for (const [re, to] of FLIP) t = t.replace(re, to);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Small words a topic's match ignores ("my health" is about health). */
const FILLER = new Set([
  "a",
  "an",
  "the",
  "my",
  "your",
  "our",
  "his",
  "her",
  "their",
  "and",
  "or",
  "of",
  "to",
  "in",
  "on",
  "at",
  "for",
  "with",
  "about",
  "any",
  "anything",
  "me",
  "i",
  "you",
  "stuff",
  "thing",
]);

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']s\b/g, "")
    .split(/[^a-z0-9\u00c0-\u024f]+/)
    .filter(Boolean)
    // a plural is its word ("gossips" is gossip)
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));

/**
 * The left-out topic a line falls under, if any: every word that carries the topic ("health" in
 * "my health"; both "work" and "gossip" in "work gossip") appears in the line. Plain matching, so it
 * errs on keeping; a line it misses is a tap away from Forget.
 */
export function leftOutBy(text: string, topics: readonly string[]): string | undefined {
  const have = new Set(words(text));
  return topics.find((topic) => {
    const key = words(topic).filter((w) => !FILLER.has(w));
    return key.length > 0 && key.every((w) => have.has(w));
  });
}
