// What the export takes from what your Sylo shows this device on its connection, for the parts it keeps in its own storage alone and the
// backend never holds: side chats' titles, the reactions on the conversation's newest messages (client protocol, rule 71), its routines as
// it last listed them (rule 116), what it works on now, and the side chats this device asked to erase or saw erased (rules 64 and 65).
import type { ListedRoutine } from "@sylo/protocol/client/frames";
import type { ChatSnapshot } from "../chat/store.ts";
import { routineWords } from "../routines/words.ts";

export interface ShownRoutine {
  readonly title?: string;
  /** When it runs, such as "Weekdays at 07:00", in `zone`. */
  readonly when: string;
  readonly zone: string;
  readonly state: string;
  readonly next?: number;
  /** Where your Sylo holds that you are, when this routine uses it (client protocol, rule 994), and whether the network guessed it or you said it. */
  readonly place?: { readonly text: string; readonly by: "network" | "you" };
}

export interface ShownRun {
  readonly title: string;
  readonly label?: string;
  readonly state: string;
  readonly startedAt: number;
  readonly thread?: string;
}

export interface ExportShown {
  /** Each side chat's title, by thread, where it has one. */
  readonly titles: ReadonlyMap<string, string>;
  /** The reactions on a message, by its seq: the person's and your Sylo's own. */
  readonly reactions: ReadonlyMap<number, { readonly reaction?: string; readonly syloReaction?: string }>;
  readonly erasing: readonly string[];
  readonly erased: readonly string[];
  /** Each side chat's latest erasure this device heard of, by seq, written in since or not: the backend may not hold it yet (rule 68). */
  readonly erasures?: ReadonlyMap<string, number>;
  /** Your Sylo says the history it keeps apart lags (rule 67): the backend may lack erasures, so no file is made. */
  readonly historyLagging?: boolean;
  /** This device has heard your Sylo's sync at least once since the app started, so `historyLagging` says what it last said. */
  readonly historyKnown?: boolean;
  /** Absent until your Sylo has listed its routines on this connection. */
  readonly routines?: readonly ShownRoutine[];
  readonly runs: readonly ShownRun[];
  /**
   * The pictures the person gave their pages, as this device holds them from its connection (client protocol, rules 618 to 632): the JPEG's base64url
   * by the page's key. Absent when this device holds none to show, as it does while it is not connected to your Sylo.
   */
  readonly pictures?: ReadonlyMap<string, string>;
}

/** What the session shows now, as the export takes it. */
export function shownOf(snapshot: ChatSnapshot): ExportShown {
  const routines = snapshot.routines?.routines.map(shownRoutine);
  return {
    titles: titlesOf(snapshot),
    reactions: reactionsOf(snapshot),
    erasing: [...snapshot.erasing],
    erased: [...snapshot.erased],
    erasures: new Map(snapshot.erasures),
    historyLagging: snapshot.historyLagging,
    historyKnown: snapshot.hasSynced,
    ...(routines === undefined ? {} : { routines }),
    runs: snapshot.runs.map((run) => ({
      title: run.title,
      ...(run.label === undefined ? {} : { label: run.label }),
      state: run.state,
      startedAt: run.startedAt,
      ...(run.thread === undefined ? {} : { thread: run.thread }),
    })),
  };
}

function titlesOf(snapshot: ChatSnapshot): Map<string, string> {
  const titles = new Map<string, string>();
  for (const [thread, kept] of snapshot.threads) {
    if (kept.title !== undefined && kept.title !== "") {
      titles.set(thread, kept.title);
    }
  }
  return titles;
}

type Reacted = { readonly reaction?: string; readonly syloReaction?: string };

function reactionsOf(snapshot: ChatSnapshot): Map<number, Reacted> {
  const reactions = new Map<number, Reacted>();
  for (const item of snapshot.items) {
    const reacted =
      item.kind === "gap" || item.seq === undefined ? undefined : reactedOf(item.reaction, item.kind === "person" ? item.syloReaction : undefined);
    if (reacted !== undefined && item.kind !== "gap" && item.seq !== undefined) {
      reactions.set(item.seq, reacted);
    }
  }
  return reactions;
}

function reactedOf(reaction: string | undefined, sylo: string | undefined): Reacted | undefined {
  if (reaction === undefined && sylo === undefined) {
    return undefined;
  }
  return { ...(reaction === undefined ? {} : { reaction }), ...(sylo === undefined ? {} : { syloReaction: sylo }) };
}

function shownRoutine(listed: ListedRoutine): ShownRoutine {
  const words = routineWords(listed.schedule, [], undefined);
  return {
    ...(listed.title === undefined ? {} : { title: listed.title }),
    when: words.when,
    zone: words.zone,
    state: listed.state,
    ...(listed.next === undefined ? {} : { next: listed.next }),
    ...(listed.place === undefined ? {} : { place: listed.place }),
  };
}
