// When the person's reaction starts a turn (the client protocol, rules 126 and 127): which reactions may, how long the turns wait for more,
// how many may start, and what the host keeps so that a restart forgets none of it. What is kept holds no content: seqs and times only. The
// emoji is read from the store when the turn starts, as it then stands.
import type { RunLimits } from "./agent-run.ts";
import { isOffer } from "./chips.ts";
import type { Committed, Reaction, SetReaction } from "./store.ts";

export interface ReactionRules {
  /** A reaction turn starts this long after the latest reaction that may start one. */
  readonly quietMs: number;
  /** The message reacted to is among this many latest messages of its thread. */
  readonly latestInThread: number;
  /** The message reacted to was committed within this long. */
  readonly recentMs: number;
  /** The most turns reactions start in any 60 minutes, and in any 24 hours. */
  readonly perHour: number;
  readonly perDay: number;
  /** A message this many seqs or more below the transcript's latest wakes nothing: what a reaction costs to look at stays bounded. */
  readonly reach: number;
  /** The most reactions kept waiting for a turn, the latest ones. */
  readonly maxWaiting: number;
}

export const REACTION_RULES: ReactionRules = Object.freeze({
  quietMs: 4000,
  latestInThread: 20,
  recentMs: 24 * 60 * 60_000,
  perHour: 8,
  perDay: 40,
  reach: 200,
  maxWaiting: 32,
});

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

/** A reaction turn: two calls of the model at most, each of which may react, and little to spend. */
export const REACTION_TURN_LIMITS: RunLimits = Object.freeze({ maxSteps: 2, maxCostUsd: 0.02, maxToolCallsPerStep: 2 });

/** One of the person's reactions that may start a turn: the message it is on, and when it came. No content. */
export interface WaitingReaction {
  readonly seq: number;
  readonly at: number;
}

/** The reactions waiting for a turn and when reaction turns started, kept by the host across restarts and hibernation. */
export interface ReactionInbox {
  /** The reactions no turn has taken, in the order they came. */
  waiting(): Promise<readonly WaitingReaction[]>;
  /** Keeps `reaction` waiting, in place of one on the same message. */
  post(reaction: WaitingReaction): Promise<void>;
  /**
   * Takes reactions away once a turn has read them or they can start none; one that came again since stays. With `startedAt`, records in
   * the same step that a turn a reaction started began then, so no restart counts fewer turns than ran.
   */
  take(reactions: readonly WaitingReaction[], startedAt?: number): Promise<void>;
  /** When each turn a reaction started in the last 24 hours began, oldest first. */
  starts(): Promise<readonly number[]>;
}

/** The reactions that read as a plain yes whatever they are on: a thumbs-up and its kin, any skin tone. A heart or a laugh may mean something else. */
const PLAIN_YES: ReadonlySet<string> = new Set(["👍", "👌", "✅", "✔", "☑", "🙌", "💯", "🆗", "🫡", "🤝"]);

/** Whether `emoji` is a plain yes (`PLAIN_YES`): skin tones and the emoji presentation selector are read past. */
export function plainYes(emoji: string): boolean {
  return PLAIN_YES.has(emoji.replace(/[\u{1F3FB}-\u{1F3FF}\u{FE0F}]/gu, ""));
}

// Words that leave the next step to the person without a question mark: "say the word and I'll finish it", "if you want, I can book it".
const INVITES =
  /\b(?:say the word|just say|give me the (?:word|nod)|let me know if you(?:'d)? (?:want|like)|if you(?:'d)? (?:want|like)|want me to|shall i|should i)\b/iu;

/**
 * Whether your Sylo's message offers to do something the person can say yes to: its closing question offers it (`isOffer`), or one of its last two
 * sentences invites a go-ahead (`INVITES`). Read on the message as written, so what a reaction can carry on is only ever what that message offered.
 */
export function offersWork(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const sentences = (lines.at(-1) ?? "").split(/(?<=[.!?。！？])\s+/u).filter((sentence) => sentence !== "");
  return isOffer(sentences.at(-1) ?? "") || sentences.slice(-2).some((sentence) => INVITES.test(sentence));
}

/** Whether a reaction just kept may start a turn by what it is: the person's, setting an emoji other than theirs before (rule 126.1). */
export function setsAnew(reaction: Reaction, before: SetReaction | undefined): boolean {
  return reaction.from === "person" && reaction.emoji !== undefined && before?.emoji !== reaction.emoji;
}

/** Whether another turn may start at `now`, given when the ones before it did (rule 127). */
export function mayStart(starts: readonly number[], now: number, rules: ReactionRules = REACTION_RULES): boolean {
  const within = (ms: number): number => starts.filter((at) => at > now - ms).length;
  return within(HOUR_MS) < rules.perHour && within(DAY_MS) < rules.perDay;
}

/** A waiting reaction a turn may start for: the message of your Sylo's it is on, and the emoji as it stands now. */
export interface ReactedMessage {
  readonly message: Committed;
  readonly emoji: string;
  /** When the reaction came. */
  readonly at: number;
}

/**
 * The waiting reactions a turn may start for at `now`, in the order they came (rules 126.2 and 126.3): each on a message of your Sylo's
 * that is recent, among the latest of its thread, and still holds the person's reaction. `latest` is the transcript's latest messages, at
 * least `rules.reach` of them or all, oldest first; `set` the reactions set on them now.
 */
export function reactedMessages(
  waiting: readonly WaitingReaction[],
  latest: readonly Committed[],
  set: readonly SetReaction[],
  now: number,
  rules: ReactionRules = REACTION_RULES,
): ReactedMessage[] {
  const reacted: ReactedMessage[] = [];
  for (const { seq, at } of [...waiting].sort((a, b) => a.at - b.at)) {
    const message = latest.find((each) => each.seq === seq);
    const emoji = set.find((reaction) => reaction.seq === seq && reaction.from === "person")?.emoji;
    if (message === undefined || message.from !== "sylo" || emoji === undefined || now - message.at > rules.recentMs) {
      continue;
    }
    const thread = latest.filter((each) => each.thread === message.thread).slice(-rules.latestInThread);
    if (thread.includes(message)) {
      reacted.push({ message, emoji, at });
    }
  }
  return reacted;
}

/** A place that keeps small values under names, as a Durable Object's own storage does, written at once. */
export interface KeptValues {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const WAITING_KEY = "reactionsWaiting";
const STARTS_KEY = "reactionTurnStarts";

/**
 * The inbox over a host's kept values. Both lists are bounded: the reactions waiting by `maxWaiting`, the oldest let go first, and the starts
 * by the day they are counted over, so neither grows with how much the person reacts.
 */
export function keptReactionInbox(kept: KeptValues, now: () => number, rules: ReactionRules = REACTION_RULES): ReactionInbox {
  const waiting = (): WaitingReaction[] => pairs(kept.get(WAITING_KEY)).map(([seq, at]) => ({ seq, at }));
  const starts = (): number[] => numbers(kept.get(STARTS_KEY)).filter((at) => at > now() - DAY_MS);
  return {
    waiting: async () => waiting(),
    post: async (reaction) => {
      const rest = waiting().filter((each) => each.seq !== reaction.seq);
      const next = [...rest, reaction].sort((a, b) => a.at - b.at).slice(-rules.maxWaiting);
      kept.put(
        WAITING_KEY,
        next.map(({ seq, at }) => [seq, at]),
      );
    },
    take: async (reactions, startedAt) => {
      const taken = new Map(reactions.map(({ seq, at }) => [seq, at]));
      const rest = waiting().filter((each) => each.at > (taken.get(each.seq) ?? Number.NEGATIVE_INFINITY));
      kept.put(
        WAITING_KEY,
        rest.map(({ seq, at }) => [seq, at]),
      );
      if (startedAt !== undefined) {
        // A day holds at most `perDay` starts that counted, so this many are all the limits ever read.
        kept.put(STARTS_KEY, [...starts(), startedAt].slice(-rules.perDay));
      }
    },
    starts: async () => starts(),
  };
}

function numbers(value: unknown): number[] {
  return Array.isArray(value) ? value.filter((item): item is number => typeof item === "number" && Number.isSafeInteger(item) && item >= 0) : [];
}

function pairs(value: unknown): [number, number][] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item): [number, number][] => {
    const [seq, at] = numbers(item);
    return Array.isArray(item) && item.length === 2 && seq !== undefined && at !== undefined ? [[seq, at]] : [];
  });
}
