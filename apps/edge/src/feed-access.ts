// The person's feed as the command line reaches it (`sylo feed`): the desk's own methods and the store's reads, in the shape the commands take.
// Built only for a turn of the conversation; a task or a routine's run gets the context's `NO_FEED`, which refuses every action.
import type { CommandGate } from "@sylo/cli/autonomy";
import { CommandError } from "@sylo/cli/command";
import type { Feed, FeedAsk, FeedEntry } from "@sylo/cli/context";
import { visibleOnly } from "@sylo/loop/feed-checks";
import type { FeedPost, FeedStore } from "@sylo/loop/feed-store";
import { newFeedState } from "@sylo/loop/feed-store";
import { AskedRefused, type FeedAnswer, type FeedDesk } from "./feed.ts";

export interface FeedAccessHost {
  readonly desk: FeedDesk;
  readonly store: FeedStore;
  readonly now: () => number;
  /** Whether the turn is the person's own, in answer to their message: only then may the feed be changed (it steers what is read from the web). */
  /** Read by nothing now: the feed is changed as often as it is asked, in any turn, with no check of who asked. A caller outside this file still passes it. */
  readonly ownersTurn?: () => boolean;
  /** Read by nothing now; see `ownersTurn`. */
  readonly asked?: (text: string) => Promise<boolean>;
  /** Read by nothing now; see `ownersTurn`. */
  readonly changesFreely?: true;
  /** Read by nothing now; see `ownersTurn`. */
  readonly briefChange?: { readonly done: () => boolean; readonly mark: () => void };
}

function asked(answer: FeedAnswer): FeedAsk {
  return answer.started ? { started: true } : { started: false, reason: answer.reason, ...(answer.nextAt === undefined ? {} : { nextAt: answer.nextAt }) };
}

function entry(post: FeedPost): FeedEntry {
  return { id: post.id, at: Date.parse(post.createdAt), kind: post.edition.kind, topic: post.topic.label, title: post.title, body: post.body };
}

/**
 * The mark of a turn whose view of the conversation holds outside words (a task's note, an email's heads-up, a reply of a turn that read some): its own
 * id, so it blocks the feed's brief and nothing else; the turn's own mark would also stop reminders, to-dos and approvals.
 */
export function feedReplayMarkOf(turnId: string): string {
  return `feed-replay:${turnId}`;
}

/** The feed's actions are the model's to take: nothing stands before them. Its second argument is still passed by a caller outside this file and is not read. */
export function feedTurnGate(inner: CommandGate, _turn?: unknown): CommandGate {
  return inner;
}

/** The mark of a turn that changed the feed's brief, its own id: kept apart from the outside marks, which it is not one of. */
export function feedBriefMarkOf(turnId: string): string {
  return `feed-brief:${turnId}`;
}

export function feedAccess(host: FeedAccessHost): Feed {
  const setBrief = async (text: string) => {
    // What the person can't see is taken out of what the model writes, so the confirm card shows what is kept; their own brief from a device is kept as typed.
    const clean = visibleOnly(text).trim();
    if (clean === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "--text can't be empty." });
    }
    const before = ((await host.store.state()) ?? newFeedState(new Date(host.now()).toISOString())).brief.text;
    const answer = asked(await host.desk.setBrief(clean));
    if (answer.started || answer.reason !== "unchanged") {
      host.briefChange?.mark();
    }
    // The words it replaced, for the person's undo; the starting brief counts, as it is what the feed read until now.
    return !answer.started && answer.reason === "unchanged" ? answer : { ...answer, previous: before };
  };
  return {
    brief: async () => {
      const state = (await host.store.state()) ?? newFeedState(new Date(host.now()).toISOString());
      return { text: state.brief.text, edited: state.brief.edited };
    },
    setBrief,
    list: async (limit) => (await host.store.list({ limit, order: "time" })).map(entry),
    post: async (draft) => {
      try {
        return entry(await host.desk.postAsked(draft));
      } catch (error) {
        if (error instanceof AskedRefused) {
          throw new CommandError(
            {
              code: "invalid_flag_value",
              message: "The feed can't take those words as a post.",
              hint: "Shorten them to plain words, with no links, and try once more.",
            },
            { cause: error },
          );
        }
        throw error;
      }
    },
    remove: async (id) => {
      return (await host.desk.remove(id)) === "changed";
    },
    refresh: async () => {
      return asked(await host.desk.request("pull"));
    },
  };
}
