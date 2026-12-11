// What the Feed has learned the person leans towards or away from, as lines kept in the feed's state and the short text the planner reads.
// Lines are written by code from a post's topic and basis, never by the model: a discussion leans towards its topic, a delete leans away from
// it, and a brief edit is the person's direct word, which replaces whatever it contradicts. Reading or scrolling past a post says nothing.
//
// Pure: no IO, no clock (`now` is an ISO time in UTC), no log. Lines are kept oldest first, the newest last, as the record keeps them.

import { FEED_TASTE_MAX, FEED_TOPIC_LABEL_MAX, type FeedBasis, type FeedTasteLine } from "@sylo/protocol/client/feed";

/** The most words, and code points, of what a discussion says the person wanted. */
export const TASTE_NOTE_WORDS = 12;
export const TASTE_NOTE_MAX = 100;

/** The part of a post a taste line is written from. Content: `topic.label`. */
export interface TastePost {
  readonly topic: { readonly label: string };
  readonly why?: { readonly basis: readonly Pick<FeedBasis, "kind">[] } | undefined;
}

function label(text: string): string {
  return [...text.trim().replace(/\s+/gu, " ")].slice(0, FEED_TOPIC_LABEL_MAX).join("").trim();
}

function noteText(note: string | undefined): string | undefined {
  const words = (note ?? "")
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const text = [...words.slice(0, TASTE_NOTE_WORDS).join(" ")].slice(0, TASTE_NOTE_MAX).join("").trim();
  return text === "" ? undefined : text;
}

// A later line about the same topic and kind replaces the earlier one, so a topic opened five times is one line, and the cap holds many topics.
// A thumb is its own line (it is kept by its post, `addRated`), so it neither replaces nor is replaced by a discussion or a delete of its topic.
function add(taste: readonly FeedTasteLine[], line: FeedTasteLine): FeedTasteLine[] {
  const same = (other: FeedTasteLine) => other.kind === line.kind && other.topic.toLowerCase() === line.topic.toLowerCase() && ratedOf(other) === undefined;
  return fit([...taste.filter((other) => !same(other)), line]);
}

/** `taste` within the cap: over it, the oldest thumbs go first, so a thumb never pushes out a discussion, a delete or a line from the person's brief. */
function fit(taste: readonly FeedTasteLine[]): FeedTasteLine[] {
  let over = taste.length - FEED_TASTE_MAX;
  if (over <= 0) {
    return [...taste];
  }
  const dropped = new Set<FeedTasteLine>();
  for (const line of taste) {
    if (over > 0 && ratedOf(line) !== undefined) {
      dropped.add(line);
      over -= 1;
    }
  }
  return taste.filter((line) => !dropped.has(line)).slice(-FEED_TASTE_MAX);
}

function lineFor(kind: "discussed" | "deleted", post: TastePost, now: string): FeedTasteLine | undefined {
  const topic = label(post.topic.label);
  if (topic === "") {
    return undefined;
  }
  const basis = post.why?.basis[0]?.kind;
  return { at: now, kind, topic, ...(basis === undefined ? {} : { basis }) };
}

/** `taste` with a line for a post the person discussed: its topic and basis, and `note` (at most 12 words) on what they wanted. */
export function addDiscussed(taste: readonly FeedTasteLine[], post: TastePost, note: string | undefined, now: string): FeedTasteLine[] {
  const line = lineFor("discussed", post, now);
  const text = noteText(note);
  return line === undefined ? [...taste] : add(taste, text === undefined ? line : { ...line, note: text });
}

/** `taste` with a line for a post the person deleted: they lean away from its topic. */
export function addDeleted(taste: readonly FeedTasteLine[], post: TastePost, now: string): FeedTasteLine[] {
  const line = lineFor("deleted", post, now);
  return line === undefined ? [...taste] : add(taste, line);
}

// ── Thumbs ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The most thumbs-up lines, and thumbs-down lines, the taste keeps: the oldest of a kind goes first. */
export const RATED_MAX = 20;

/** The part of a post a thumb is written from. Content: `title` and `topic.label`. */
export interface RatedPost extends TastePost {
  readonly id: string;
  readonly title: string;
}

// A thumb is kept as a line the stored schema already takes, so an older edge that reads it takes it for a discussion (up) or a delete (down) of the
// post's topic, which is what it means, and never takes the whole state for unreadable: `basis` names the thumb and the post, `note` is its headline.
const RATED_BASIS = /^(liked|disliked):([0-9A-HJKMNP-TV-Z]{26})$/u;

/** The thumb a line holds and the post it is on, or undefined for a line that is not one. */
export function ratedOf(line: FeedTasteLine): { readonly kind: "liked" | "disliked"; readonly post: string } | undefined {
  const found = line.basis === undefined || line.note === undefined ? null : RATED_BASIS.exec(line.basis);
  return found === null ? undefined : { kind: found[1] === "liked" ? "liked" : "disliked", post: found[2] ?? "" };
}

/**
 * `taste` after a thumb on a post (client protocol, rule 965): `up` leans towards it and `down` away from it, each as one line naming the post
 * with its headline (what the next picks are matched against); `none` takes the post's thumb back. A post holds one thumb at most.
 */
export function addRated(taste: readonly FeedTasteLine[], post: RatedPost, rating: "up" | "down" | "none", now: string): FeedTasteLine[] {
  const others = taste.filter((each) => ratedOf(each)?.post !== post.id);
  const topic = label(post.topic.label);
  const title = [...post.title.trim().replace(/\s+/gu, " ")].slice(0, TASTE_NOTE_MAX).join("").trim();
  if (rating === "none" || topic === "" || title === "") {
    return others;
  }
  const kind = rating === "up" ? "liked" : "disliked";
  const line: FeedTasteLine = { at: now, kind: rating === "up" ? "discussed" : "deleted", topic, basis: `${kind}:${post.id}`, note: title };
  const same = others.filter((each) => ratedOf(each)?.kind === kind);
  const drop = new Set(same.slice(0, Math.max(0, same.length + 1 - RATED_MAX)));
  return fit([...others.filter((each) => !drop.has(each)), line]);
}

/** `taste` without a post's thumb (of one kind, or either): a delete takes back a thumbs up, and an Undo takes back a thumbs down. */
export function withoutRated(taste: readonly FeedTasteLine[], post: string, kind?: "liked" | "disliked"): FeedTasteLine[] {
  return taste.filter((line) => {
    const rated = ratedOf(line);
    return rated === undefined || rated.post !== post || (kind !== undefined && rated.kind !== kind);
  });
}

/** The ids of the posts holding a thumbs up: what a device is told lit on a post (client protocol, rule 964). */
export function likedPosts(taste: readonly FeedTasteLine[]): ReadonlySet<string> {
  return new Set(taste.flatMap((line) => (ratedOf(line)?.kind === "liked" ? [ratedOf(line)?.post ?? ""] : [])));
}

/** The headlines of the posts given a thumbs up (`liked`) or down (`disliked`), newest first, each with the label the post was filed under ("Headline (Arsenal)"): what the daily choice is shown. */
export function ratedLines(taste: readonly FeedTasteLine[], kind: "liked" | "disliked"): string[] {
  return taste
    .filter((line) => ratedOf(line)?.kind === kind)
    .map((line) => `${line.note ?? ""} (${line.topic})`)
    .reverse();
}

// ── The brief ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const MARKER = String.raw`(?<![\p{L}\p{N}'-])(?:no more|leave out|fewer|less|without|skip|stop|not|no)(?![\p{L}\p{N}'-])`;
// The words after a marker, up to the sentence's end or the next marker.
const LEAVE_OUT = new RegExp(String.raw`${MARKER}\s+((?:(?!${MARKER})[^.,;!?\n])+)`, "giu");
const LISTED = /\s*(?:,|&|\band\b|\bor\b|\bnor\b|\bbut\b)\s*/iu;
const FILLER = /^(?:the|any|of|about|more|much|many|too|so|all|news|stories|posts|on)\s+/iu;
const TRAILING = /\s+(?:news|stories|posts|coverage|content|please|thanks)$/iu;

/** What the brief says to leave out, each as a short topic (at most 32 characters), in order and once each. */
export function leftOut(brief: string): string[] {
  const topics: string[] = [];
  for (const match of brief.matchAll(LEAVE_OUT)) {
    for (const part of (match[1] ?? "").split(LISTED)) {
      let topic = part.trim();
      for (let again = topic.replace(FILLER, ""); again !== topic; again = topic.replace(FILLER, "")) {
        topic = again;
      }
      for (let again = topic.replace(TRAILING, ""); again !== topic; again = topic.replace(TRAILING, "")) {
        topic = again;
      }
      topic = label(topic);
      if (topic !== "" && !topics.some((have) => have.toLowerCase() === topic.toLowerCase())) {
        topics.push(topic);
      }
    }
  }
  return topics;
}

function mentions(topic: string, phrase: string): boolean {
  const escaped = topic
    .toLowerCase()
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    .replace(/ /gu, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(phrase.toLowerCase());
}

/**
 * `taste` after the person edits their brief: the brief's older leave-outs go (the new brief says them again, or no longer does), and so does
 * any line whose topic the new brief says to leave out ("less X", "no X", "without X", "skip X", "stop X", "not X", "leave out X", "fewer X",
 * "no more X"). Each thing it leaves out becomes a `brief` line, which the planner reads as something to lean away from.
 */
export function applyBriefEdit(taste: readonly FeedTasteLine[], newBrief: string, now: string): FeedTasteLine[] {
  const out = leftOut(newBrief);
  const kept = taste.filter((line) => line.kind !== "brief" && !out.some((topic) => mentions(line.topic, topic) || mentions(topic, line.topic)));
  return fit([...kept, ...out.map((topic): FeedTasteLine => ({ at: now, kind: "brief", topic, basis: "brief" }))]);
}

// ── The planner's text ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function lineText(line: FeedTasteLine): string {
  const basis = line.basis === undefined || line.kind === "brief" || ratedOf(line) !== undefined ? "" : ` (${line.basis})`;
  const said = line.kind === "brief" ? " (said in the brief)" : "";
  const note = line.note === undefined ? "" : `: ${line.note}`;
  const kind = ratedOf(line)?.kind;
  const thumb = kind === undefined ? "" : ` (a post they gave a thumbs ${kind === "liked" ? "up" : "down"})`;
  return `- ${line.topic}${basis}${said}${note}${thumb}`;
}

/** The taste for the planner, newest first, as "Lean towards" and "Lean away from"; a group with no lines is left out, no taste is "". */
export function renderTaste(taste: readonly FeedTasteLine[]): string {
  const newest = [...taste].reverse();
  const towards = newest.filter((line) => line.kind === "discussed").map(lineText);
  const away = newest.filter((line) => line.kind !== "discussed").map(lineText);
  return [towards.length === 0 ? "" : `Lean towards:\n${towards.join("\n")}`, away.length === 0 ? "" : `Lean away from:\n${away.join("\n")}`]
    .filter((group) => group !== "")
    .join("\n\n");
}
