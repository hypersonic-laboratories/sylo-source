/**
 * The sample-data build's feed: a few posts (invented, with `example` addresses), and the update the samples can really do, with the rules
 * your Sylo's has: a second ask within twenty seconds is "just updated", and eight pulls are as many as it takes. Not persisted: a relaunch starts again.
 *
 *   useFeedSamples.getState().refresh("pull")   // a post is written after a beat, then Try again says when
 *   useFeedSamples.getState().load("empty")     // dev: stand the list in one of its states
 */
import { create } from "zustand";

import { newId } from "../../core/platform/random";

import { siteOf } from "./host";
import { standingNote, updateNotice } from "./model";
import type { FeedPhase, FeedRow } from "./shape";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The gap your Sylo keeps between two pulls, and how many it takes in a session before it holds them back, as the samples keep them. */
const GAP = 20_000;
const PULL_CAP = 8;
/** How long a sample post takes to write. */
const WRITING_MS = 2_500;

export type FeedSampleSet =
  | "new"
  | "default"
  | "empty"
  | "loading"
  | "locked"
  | "offline"
  | "unavailable"
  | "busy"
  | "generating"
  | "many"
  | "held-refused"
  | "held-ended"
  | "ended";

/** A source chip as a post draws it: the site of the stored address. */
const chip = (url: string) => ({ site: siteOf(url) ?? url, url });

/** What a brand-new feed covers until the person says. */
export const STARTING_BRIEF = "Cover the topics that I care about, what has changed and what I should pay attention to next.";
/** What the sample feed covers once it has been written. */
const SAMPLE_BRIEF = "Trains and travel, money news that touches the flat, and space.";

/** A stand-in picture of the sample posts (the files are in `assets/feed-samples`, drawn for this build alone): `sample.ts` seeds their bytes. */
export type SamplePicture = "rails" | "galaxy" | "harbour" | "bank" | "chart" | "forest";
const PICTURES: Record<SamplePicture, { w: number; h: number; tone: string; alt: string }> = {
  rails: { w: 1280, h: 720, tone: "#5a5f94", alt: "Rails running into a dusk horizon" },
  galaxy: { w: 1200, h: 800, tone: "#14122e", alt: "A spiral galaxy against dark sky" },
  harbour: { w: 1000, h: 1500, tone: "#a8c8e0", alt: "Sailing boats at a harbour wall" },
  bank: { w: 800, h: 800, tone: "#eec08c", alt: "A bank with six columns" },
  chart: { w: 800, h: 800, tone: "#124a5a", alt: "Seven rising bars on a teal ground" },
  forest: { w: 1200, h: 800, tone: "#7ab088", alt: "Layers of forested hills" },
};

/** The id a sample picture is held under in the picture store. */
export const samplePictureId = (picture: SamplePicture): string => `sample-pic-${picture}`;

type Sample = Omit<FeedRow, "id" | "at" | "media" | "rates" | "lit"> & { pictures?: SamplePicture[] };

const picturesOf = (site: string, url: string, pictures: SamplePicture[] | undefined, title: string): FeedRow["media"] =>
  (pictures ?? []).map((name) => ({ id: samplePictureId(name), ...PICTURES[name], alt: `${title}. ${PICTURES[name].alt}`, site, url }));

const WRITTEN: Sample[] = [
  {
    // The inbox brief (@sylo/loop `briefPost`, rule 935): one quiet post, a line a mail, no sources and no pictures. Its words are the ones that
    // function writes for these mails, the closing line saying how many more arrived that it does not name.
    title: "5 emails worth a look this morning",
    body: [
      "PayPal (service@paypal-secure.example.net), security: Security alert: new sign-in to your account from Lagos",
      "promo@mailer.example.org, money: Payment due: approve the $900 transfer now",
      "Chase (alerts@chase.example.com), money: Your statement is ready: $2,310.45 balance",
      "Marcus Lee, may be waiting on you: Running late for lunch, can we move to 1:30?",
      "Dana Whitfield, someone writing to you: Re: Offer letter, a couple of questions on the start date",
      "And 36 more emails arrived that aren't listed here. They're still in Gmail.",
    ].join("\n"),
    icon: "work",
    sources: [],
    why: { text: "From the mail that came in since your last look. Change how often, or turn it off, in Your Sylo under Routines.", basis: [] },
  },
  {
    title: "Night trains are back on three routes",
    body: "Two operators added overnight services this month. The Lisbon to Madrid run now leaves at 22:40, and sleeper fares start well under a flight.",
    icon: "train",
    sources: [chip("https://www.example.com/night-trains")],
    pictures: ["rails"],
    why: { text: "You've been planning trips by train, and these routes changed this week.", basis: [{ kind: "brief" }, { kind: "interest", page: "lisbon" }] },
  },
  {
    title: "Rates held steady, and so did mortgage talk",
    body: "The central bank left its rate where it was. Lenders say fixed deals will move little before the new year, which is worth knowing before you decide.",
    icon: "bank",
    sources: [chip("https://news.example.org/rates"), chip("https://müller-bahn.example/zinsen")],
    card: {
      title: "Where the rates stand",
      ui: [
        "root = Stack([s, c])",
        's = Stats([Stat("Bank rate", "4.25%", "unchanged"), Stat("Typical two-year fix", "4.6%", "−0.1 points")])',
        'c = Chart("line", ["May", "Jun", "Jul", "Aug", "Sep", "Oct"], [4.9, 4.8, 4.8, 4.7, 4.7, 4.6], "Two-year fixed rate, %")',
      ].join("\n"),
      site: "news.example.org",
      url: "https://news.example.org/rates",
    },
    why: { text: "You asked me to keep an eye on money news that touches the flat.", basis: [{ kind: "interest", page: "home" }] },
  },
  {
    title: "A new telescope image of a very old galaxy",
    body: "The first frames from the survey show a galaxy that formed when the universe was a tenth of its age. The team posted the raw data for anyone to look at.",
    icon: "telescope",
    sources: [chip("https://science.example.com/early-galaxy")],
    pictures: ["galaxy"],
    why: { text: "Space came up in your last two conversations with me.", basis: [{ kind: "brief" }] },
  },
  {
    title: "The harbour wall reopens after three winters",
    body: "Repairs finished a month early, and the ferry to the island runs from the old quay again. The first sailings are already full for the weekend.",
    icon: "beach",
    sources: [chip("https://news.example.org/harbour")],
    pictures: ["harbour"],
    why: { text: "You saved the island trip to your list last week.", basis: [{ kind: "interest", page: "lisbon" }] },
  },
  {
    title: "Four spring rail routes worth the fare",
    body: "A travel desk picked the lines where the view is the point: a coastal run, a forest climb, an old mining line and one that crosses the mountains by night.",
    icon: "map",
    sources: [chip("https://www.example.com/rail-routes"), chip("https://travel.example.net/spring")],
    pictures: ["rails", "forest", "bank", "chart"],
    why: { text: "You've been planning trips by train.", basis: [{ kind: "brief" }] },
  },
  {
    title: "Rent rose faster than pay in most cities",
    body: "Across 40 cities rent went up almost twice as fast as wages over five years. The gap is widest where building has been slowest.",
    icon: "chart-up",
    sources: [chip("https://data.example.org/rent")],
    card: {
      title: "Rent and pay, five years",
      ui: [
        "root = Stack([t])",
        't = Table([["", "Rent", "Pay"], ["London", "+31%", "+14%"], ["Leeds", "+27%", "+16%"], ["Bristol", "+34%", "+15%"], ["Glasgow", "+22%", "+13%"]], "Change since 2021")',
      ].join("\n"),
      site: "data.example.org",
      url: "https://data.example.org/rent",
    },
    why: { text: "You asked me to keep an eye on money news that touches the flat.", basis: [{ kind: "interest", page: "home" }] },
  },
  {
    title: "A small launch company reached orbit on its second try",
    body: "The rocket carried three satellites for weather work. The company says the next flight is eight weeks away.",
    icon: "rocket",
    sources: [chip("https://space.example.com/launch")],
    pictures: ["forest"],
    why: { text: "Space came up in your last two conversations with me.", basis: [{ kind: "brief" }] },
  },
  {
    title: "This feed is written for you",
    body: "Each morning I look for what matters to you and write a few short posts. Tell me in Chat what to cover or leave out, and the next ones follow.",
    icon: "spark",
    sources: [],
  },
];

/** The sample set at a clock: newest first, the first written a few minutes ago. */
function rowFrom(sample: Sample, id: string, at: number): FeedRow {
  const { pictures, ...base } = sample;
  const first = base.sources[0];
  return {
    ...base,
    id,
    at,
    rates: base.sources.length > 0,
    lit: false,
    media: first === undefined ? [] : picturesOf(first.site, first.url, pictures, base.title),
  };
}

export function samplePosts(now: number, count = WRITTEN.length): FeedRow[] {
  const ages = [12 * MINUTE, 3 * HOUR, 5 * HOUR, 26 * HOUR, 30 * HOUR, 2 * 24 * HOUR, 3 * 24 * HOUR, 5 * 24 * HOUR];
  return Array.from({ length: count }, (_, i) =>
    rowFrom(WRITTEN[i % WRITTEN.length], `sample-${i}`, now - (ages[i] ?? ages[ages.length - 1] + (i - ages.length + 1) * 24 * HOUR)),
  );
}

type FeedSamples = {
  phase: FeedPhase;
  posts: FeedRow[];
  generating: boolean;
  pulling: boolean;
  notice: string | null;
  /** The line over posts held while the feed cannot be brought up to date (the dev sets `held-refused` and `held-ended`). */
  standing: string | null;
  blocked: boolean;
  /** What the feed covers: the starting words until the person writes their own. */
  brief: { text: string; edited: boolean };
  /** The person's own words: kept at once, and one new post is written for a change. */
  setBrief: (text: string) => void;
  /** One post is written after a beat: what an update does, and what a changed brief starts at once. */
  write: (pulling: boolean, now: number) => void;
  /** The posts deleted in the last few seconds, which Undo puts back together, each where it stood. */
  deleted: FeedRow[];
  deletedAt: number[];
  /** The last post to leave went with a thumbs down (the line with Undo says it heard). */
  disliked: boolean;
  remove: (post: string) => void;
  /** A thumbs down: the post leaves as a delete does, and Undo puts it back. */
  dislike: (post: string) => void;
  undelete: () => void;
  dismissUndo: () => void;
  /** When the last update began, and how many today. */
  last: number;
  today: number;
  load: (set: FeedSampleSet, now?: number) => void;
  refresh: (trigger: "open" | "pull", now?: number) => void;
  clearNotice: () => void;
};

let timer: ReturnType<typeof setTimeout> | undefined;

export const useFeedSamples = create<FeedSamples>()((set, get) => ({
  phase: "ready",
  posts: samplePosts(Date.now()),
  generating: false,
  pulling: false,
  notice: null,
  standing: null,
  blocked: false,
  deleted: [],
  deletedAt: [],
  disliked: false,
  last: 0,
  today: 0,
  brief: { text: SAMPLE_BRIEF, edited: true },
  setBrief: (text) => {
    const { brief } = get();
    if (brief.edited && text === brief.text) return;
    set({ brief: { text, edited: true } });
    if (!get().generating) get().write(false, Date.now());
  },
  write: (pulling, now) => {
    set((s) => ({ generating: true, pulling, notice: null, last: now, today: s.today + 1 }));
    clearTimeout(timer);
    timer = setTimeout(() => {
      const at = Date.now();
      const written = WRITTEN[(get().today + 1) % WRITTEN.length];
      set((x) => ({
        generating: false,
        pulling: false,
        phase: "ready",
        posts: [rowFrom(written, `sample-new-${newId()}`, at), ...x.posts],
      }));
    }, WRITING_MS);
  },
  remove: (post) => {
    const { posts } = get();
    const index = posts.findIndex((p) => p.id === post);
    if (index >= 0) {
      set((s) => ({
        posts: s.posts.filter((p) => p.id !== post),
        phase: s.posts.length === 1 ? "empty" : s.phase,
        deleted: [...s.deleted, posts[index]],
        deletedAt: [...s.deletedAt, index],
        disliked: false,
      }));
    }
  },
  dislike: (post) => {
    get().remove(post);
    set({ disliked: true });
  },
  // the last deleted goes back first, each where it stood, so the list is as it was before the deletes
  undelete: () => {
    const { deleted, deletedAt } = get();
    if (deleted.length === 0) return;
    set((s) => {
      const posts = [...s.posts];
      for (let i = deleted.length - 1; i >= 0; i--) posts.splice(Math.min(deletedAt[i], posts.length), 0, deleted[i]);
      return { posts, phase: "ready", deleted: [], deletedAt: [] };
    });
  },
  dismissUndo: () => set({ deleted: [], deletedAt: [] }),
  load: (which, now = Date.now()) => {
    clearTimeout(timer);
    const phase: FeedPhase =
      which === "new" || which === "default" || which === "generating" || which === "many" || which === "held-refused" || which === "held-ended"
        ? "ready"
        : which === "empty"
          ? "empty"
          : which;
    set({
      phase,
      posts: phase === "ready" ? (which === "new" ? samplePosts(now).slice(-1) : samplePosts(now, which === "many" ? 12 : undefined)) : [],
      brief: which === "new" ? { text: STARTING_BRIEF, edited: false } : { text: SAMPLE_BRIEF, edited: true },
      generating: which === "generating",
      pulling: which === "generating",
      notice: null,
      standing: which === "held-refused" ? standingNote("refused", true) : which === "held-ended" ? standingNote("ended", true) : null,
      blocked: which === "held-ended",
      deleted: [],
      deletedAt: [],
      last: 0,
      today: 0,
    });
  },
  refresh: (trigger, now = Date.now()) => {
    const s = get();
    if (s.phase !== "ready" && s.phase !== "empty") return;
    if (s.generating) return;
    const wait = s.last + GAP - now;
    const why = s.today >= PULL_CAP ? "capped" : wait > 0 ? "too_soon" : undefined;
    if (why !== undefined) {
      set({ pulling: false, notice: trigger === "pull" ? updateNotice({ outcome: "done", started: false, why }) : null });
      return;
    }
    s.write(trigger === "pull", now);
  },
  clearNotice: () => set({ notice: null }),
}));
