/**
 * Mepedia's words for kinds, sources and counts. Full sentences per case (no fragments glued around
 * a number), so each can become one ICU message in the catalog; dates read the way
 * people say them (Things' clock helpers).
 */
// relative, not "@/": what is worked out from pages (pages/view.ts) reads these words under test too
import { plural, t } from "@lingui/core/macro";
import { formatDate, normaliseDates } from "@sylo/mepedia/infobox";
import { fromFirstPerson } from "@sylo/mepedia/person-voice";
import { i18n } from "@/i18n";
import { lastWordsTogether } from "../../ui/typeset";
import { date, short, startOfDay } from "../things/time";
import { guideWord, isGuide } from "./guides";
import type { PageEntry } from "./pages/source";
import { isImport } from "./refs";
import type { Kind, Source } from "./types";

/** One kind, as a word ("Person"). */
// getters, so each word is read in the language of the moment it is drawn and not the one at import
export const KIND_WORD: Record<Kind, string> = {
  get person() {
    return t`Person`;
  },
  get pet() {
    return t`Pet`;
  },
  get org() {
    return t`Organization`;
  },
  get project() {
    return t`Project`;
  },
  get place() {
    return t`Place`;
  },
  get event() {
    return t`Event`;
  },
  get decision() {
    return t`Decision`;
  },
  get concept() {
    return t`Idea`;
  },
  get work() {
    return t`Work`;
  },
  get interest() {
    return t`Interest`;
  },
};

/** The word for a page or subject of this kind and name: its kind's word, or "Guide" for a reference article. */
export function kindWordOf(subject: { readonly kind: Kind; readonly name: string }): string {
  return isGuide(subject) ? guideWord() : KIND_WORD[subject.kind];
}

/** What your Sylo's own facts and rows are kept under: the key the app swaps for its given name. Never drawn as it is (see SYLO_LABEL). Compared against, so it stays English. */
export const SYLO_KIND = "Your Sylo";

/** The word under your Sylo's own page title, where other pages say their kind: "Sylo", as a person's page says "Person", since more may follow. */
export const SYLO_LABEL = "Sylo";

/** The word under a Sylo's title where it is the title itself ("Sylo"): it would say the same word twice, so it says which one it is, as the person's own words do ("your main Sylo"). */
export const syloMainLabel = () => t`Main Sylo`;

/** The word under your Sylo's own page title: "Sylo", unless the title is that word itself (a Sylo that has no other name): "Main Sylo". */
export function syloKindWord(title: string): string {
  return title.trim().toLowerCase() === SYLO_LABEL.toLowerCase() ? syloMainLabel() : SYLO_LABEL;
}

/**
 * A fact's words as the screen draws them: any date written inside them (day first, a long month, ISO) said the app's way, month first,
 * and the current year left out like every other date. Facts come from the model and from people in every style, and the ones already kept
 * are not rewritten, so this runs where a fact is drawn: the same for the voice, a fact the person once said of themselves ("I met Ana", kept
 * before notes were written in the third person) is drawn by their current name, so a rename reaches it. The kept words are never changed (a correction and a search read them as kept).
 */
export function factWords(text: string, now: number): string {
  return fromFirstPerson(normaliseDates(text, now), ownName?.() ?? "");
}

/** What the person is called now (set by `linkNotes`), read as a fact is drawn: a fact they once said of themselves ("I met Ana") is drawn by it, as every fact is. */
let ownName: (() => string | undefined) | undefined;

/** Tells `factWords` where the person's name is held; called with nothing when the session ends. */
export function factsSaidBy(person: (() => string | undefined) | undefined): void {
  ownName = person;
}

/** "Oct 3, 2026", the year always: for exports, which outlive the day they were made. On screen a day is `dayWords` (the year only when it isn't this year's). */
export function fullDate(ms: number): string {
  const d = new Date(ms);
  // English keeps the one format every other date uses; another language writes the day its own way
  if (i18n.locale !== "en") return i18n.date(d, { year: "numeric", month: "long", day: "numeric" });
  return formatDate({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
}

/**
 * Where a line came from, in a sentence: "you said it in Chat, Sep 12". `exact` writes the full date
 * ("Sep 12, 2026") for exports, which outlive the day they were made ("8:04 AM" would mean nothing).
 */
export function sourceWords(s: Source, now: number, exact = false): string {
  const when = exact ? fullDate(s.at) : short(s.at, now);
  switch (s.kind) {
    case "chat":
      return t`you said it in Chat, ${when}`;
    case "errand": {
      const site = s.site;
      const thing = s.thing ?? s.task;
      return site ? t`I read it on ${site}, ${when}` : t`I found it while working on “${thing}”, ${when}`;
    }
    case "app": {
      const app = s.app;
      const item = s.item;
      return isImport(s) ? t`you brought it in from ${app}, ${when}` : t`from your ${app}: ${item}`;
    }
    case "you":
      return s.was ? t`you corrected it, ${when}` : t`you added it, ${when}`;
  }
}

/** A source as a reference, for the Sources list and exports: "You, in Chat, Sat, Sep 12: “…”". */
export function referenceWords(s: Source, now: number, exact = false): string {
  const when = exact ? fullDate(s.at) : date(s.at, now);
  switch (s.kind) {
    case "chat": {
      const quote = exact ? s.quote : factWords(s.quote, now);
      return t`You, in Chat, ${when}: “${quote}”`;
    }
    case "errand": {
      const task = s.task;
      const site = s.site;
      const thing = s.thing;
      const where = site ? t`${task} on ${site}, ${when}` : t`${task}, ${when}`;
      return thing ? t`${where} (${thing})` : where;
    }
    case "app": {
      const app = s.app;
      const item = s.item;
      return isImport(s) ? t`Brought in from ${app}, ${when}` : t`Your ${app}: ${item}`;
    }
    case "you":
      return s.was ? t`You corrected this, ${when}` : t`You added this, ${when}`;
  }
}

/** The source chip's few words: "Chat · Sep 12", "canada.ca · 8:04 AM", "Calendar · Cello lessons", "ChatGPT · Oct 4", "You · Today". */
export function sourceChip(s: Source, now: number): string {
  const when = short(s.at, now);
  switch (s.kind) {
    case "chat":
      return t`Chat · ${when}`;
    case "errand":
      return `${s.site ?? s.thing ?? s.task} · ${when}`;
    case "app":
      // an import says where and when, as a site does ("ChatGPT · 9:41 AM"); a calendar item names itself
      return isImport(s) ? `${s.app} · ${when}` : `${s.app} · ${s.item.split(" · ")[0]}`;
    case "you":
      return t`You · ${when}`;
  }
}

/**
 * The page's line under its name: "Your daughter · 5 lines". The number and its word are one unit (a
 * no-break space), so a wrapping line never leaves "lines" alone under "4".
 */
export function factCount(n: number): string {
  if (n === 0) return t`Nothing kept yet`;
  return plural(n, { one: "# line", other: "# lines" }).replace(" ", "\u00A0");
}

/** How many notes a page is made of ("Person · 3 notes"), the number and its word kept together as `factCount` keeps them. */
export function noteCount(n: number): string {
  if (n === 0) return t`No facts`;
  return plural(n, { one: "# fact", other: "# facts" }).replace(" ", "\u00A0");
}

/** The home page's one line in Sylo's voice. */
export function summary(pages: readonly PageEntry[], now: number, name: string): string {
  const others = pages.filter((p) => p.id !== "you");
  if (!others.length) return t`When you tell ${name} about the people, places and plans in your life, each one gets a page here.`;
  const week = others.filter((p) => p.updatedAt !== undefined && now - p.updatedAt < 7 * 86_400_000).length;
  const kept = plural(others.length, {
    one: "I keep one page about your life, each line with where I learned it.",
    other: "I keep # pages about your life, each line with where I learned it.",
  });
  if (week === 0) return kept;
  const changed = week === 1 ? t`One changed this week.` : t`${week} changed this week.`;
  return `${kept} ${changed}`;
}

/**
 * How Sylo learns in this preview, said the same way under the index, every page and every source
 * (honesty): "Remember that …" in Chat really keeps a line, so "doesn't learn yet" was false.
 */
export function previewNote(name: string): string {
  return lastWordsTogether(t`In this preview, ${name} learns only what you ask it to remember in Chat.`);
}

/**
 * How long ago, the way the panel says it ("Last interaction 1h ago", "Refreshed 3 days ago"): "just
 * now", minutes, hours, "yesterday", days within the week, else the date ("Sep 12"). A no-break
 * space keeps a number with its unit.
 */
export function ago(ms: number, now: number): string {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 1) return t`just now`;
  if (m < 60) return t`${m} min ago`.replace(" ", "\u00A0");
  const h = Math.round(m / 60);
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  // a moment of today is hours ago however many: 23 h 45 min rounds to 24, and today is never "yesterday"
  if (h < 24 || days <= 0) {
    const hours = Math.min(h, 23);
    return t`${hours}h ago`;
  }
  if (days === 1) return t`yesterday`;
  if (days < 7) return plural(days, { one: "# day ago", other: "# days ago" }).replace(" ", "\u00A0");
  return short(ms, now);
}

/** "Wed, Sep 24" for a source's full date (the expanded receipt). */
export function sourceDate(s: Source, now: number): string {
  return date(s.at, now);
}

/** Under the Facts heading: what the list is, and what a tap does. */
/** Under a written page's prose: the facts no sentence or row says (a sensitive one waits to be tapped). */
export const ALSO_NOTED = {
  get title() {
    return t`Also noted`;
  },
  get note() {
    return t`Facts the page above doesn’t say. Tap one to see where it’s from, or to change it.`;
  },
} as const;
export const PREFERENCES = {
  get title() {
    return t`Preferences`;
  },
  get note() {
    return t`What you like and how you like things done. Tap one to see where it came from, or to change it.`;
  },
} as const;
export const factsNote = () => t`One fact to a line. Tap one to see where it came from, or to change it.`;
/** Under the Sources heading: not the facts again, but the places they came from. */
export const sourcesNote = () => t`Where these facts came from: the chats and imports behind them.`;
