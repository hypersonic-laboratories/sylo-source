// What the tasks a Hub tool app started may make in a UTC day (the apps spec, rule 18). An app's only calls are `ai` and `task`, so every picture, clip and question
// to the person comes through a task it started, which has Sylo's tools; the run's source names the app (`a-` and its id), and these caps count by it, in the style
// of the AI calls' own (`DayCap`), kept in the object's storage so a restart does not give an app a fresh day (`day-counts.ts`): over its day an app's task is refused in plain words, and the account's Sparks and the work's own few still hold beneath.
import { CommandError } from "@sylo/cli/command";
import type { BackgroundRuns, Pictures, SyloContext, Videos } from "@sylo/cli/context";
import { MAX_APP_ID, NAME } from "@sylo/protocol/client/apps";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { AppDayCounts, type CountStorage } from "./day-counts.ts";

/** The most tasks one app may start for a person in a day; each ends by telling them, so this bounds the notices an app can earn. */
export const TASKS_A_DAY = 20;
/** The most pictures the tasks of one app may make for a person in a day. */
export const IMAGES_A_DAY = 20;
/** The most clips the tasks of one app may make for a person in a day. */
export const VIDEOS_A_DAY = 3;
/** The most questions the tasks of one app may put to a person in a day. */
export const ASKS_A_DAY = 20;

/** The most journal lines, to-dos and proposed facts one app may write for a person in a day: a day holds 120 journal items, and a person keeps up with a few cards. */
export const JOURNAL_A_DAY = 20;
export const TODOS_A_DAY = 10;
export const FACTS_A_DAY = 5;

/** The most changes (sets and deletes) one app may commit to its saved items for a person in a UTC day (the apps spec, rule 18). */
export const KV_CHANGES_A_DAY = 2000;

/** The most files one app may put for a person in a UTC day (the apps spec, rule 18); the Drive's room and the app's own are the other limits. */
export const FILES_PUT_A_DAY = 200;
/** The most files and bytes one app may keep for a person in all (the apps spec, rule 18), counted in their Drive as the app's. */
export const APP_FILES_MAX = 1000;
export const APP_FILES_BYTES = 1_073_741_824;

/** What the pod apps' metered media and search calls are counted as. */
export type MediaCounted = "images" | "videos" | "see" | "hear" | "embed" | "search" | "news" | "posts" | "drive" | "reads" | "connect";

export interface HubAppLimits {
  readonly tasks: number;
  readonly images: number;
  readonly videos: number;
  readonly asks: number;
  readonly journal: number;
  readonly todos: number;
  readonly facts: number;
  readonly kv: number;
  readonly files: number;
}

export const HUB_APP_LIMITS: HubAppLimits = Object.freeze({
  tasks: TASKS_A_DAY,
  images: IMAGES_A_DAY,
  videos: VIDEOS_A_DAY,
  asks: ASKS_A_DAY,
  journal: JOURNAL_A_DAY,
  todos: TODOS_A_DAY,
  facts: FACTS_A_DAY,
  kv: KV_CHANGES_A_DAY,
  files: FILES_PUT_A_DAY,
});

/** What an app's write is: the line it adds to the journal, the to-do it adds, the fact it proposes. */
export type AppWriteKind = "journal" | "todos" | "facts";

/**
 * The Hub app whose call started the work a source names, or none: any other work is not counted here. The one answer for every kind of use of the app's work,
 * its caps, the Sparks it cost and what it keeps in the Drive, so an id that passes one passes all. An id of a shape the Hub never gives an app (its own
 * shape, which the Drive's lines and the spend lines also carry) names no app.
 */
export function hubAppOf(source: WorkSource | undefined): string | undefined {
  if (source?.by !== "app" || !source.app.startsWith("a-")) {
    return undefined;
  }
  const id = source.app.slice(2);
  return isHubAppId(id) ? id : undefined;
}

/** Whether `id` is of the shape the Hub gives an app: the one test for every desk that is bound to an app. */
export function isHubAppId(id: string): boolean {
  return id.length >= 1 && id.length <= MAX_APP_ID && NAME.test(id);
}

/** What the person's Sylo is told when an app's day is spent. */
export const overMessage = (what: string): string => `This app has used up its ${what} for today.`;

const over = (what: string): CommandError =>
  new CommandError({ code: "limit_reached", message: overMessage(what), hint: "Say so plainly, and that it works again tomorrow." });

export class HubAppCaps {
  readonly #limits: HubAppLimits;
  readonly #counts: AppDayCounts;

  /** `store` is where the day's counts are kept; without one they are held in memory. */
  constructor(now: () => number, limits: HubAppLimits = HUB_APP_LIMITS, store?: CountStorage) {
    this.#limits = limits;
    this.#counts = new AppDayCounts(now, store);
  }

  /** The person's data was erased: no count stays. */
  forget(): void {
    this.#counts.forget();
  }

  /** Takes one of `app`'s `cap` AI calls for today: false when it has made them. */
  takeAi(_app: string, _cap: number): boolean {
    return true;
  }

  /** Whether `app` has made all of today's `cap` AI calls: a refusal for any other reason (an id the Hub never gives, a full day record) is not a spent day. */
  aiSpent(_app: string, _cap: number): boolean {
    return false;
  }

  /** Gives back the AI call taken for one that the account refused, so it never was made: it is not one of the app's. */
  giveAi(app: string): void {
    this.#counts.give(app, "ai");
  }

  /**
   * Takes one of `app`'s `cap` metered media or search calls of `kind` for today: false when it has made them. Unlike the AI, write, key-value and file takes, which are never refused, it holds, as the
   * calls cost money each, so an app that loops on one is stopped before the account's ceiling is.
   */
  takeMedia(app: string, kind: MediaCounted, cap: number): boolean {
    return this.#counts.take(app, kind, cap);
  }

  /** Gives back a media call taken for one that never left (the account refused it, or no service was there). */
  giveMedia(app: string, kind: MediaCounted): void {
    this.#counts.give(app, kind);
  }

  /** Takes one of `app`'s writes of `kind` for today: false when it has made its day's. */
  takeWrite(_app: string, _kind: AppWriteKind): boolean {
    return true;
  }

  /** Gives back the write taken for one that was not made (the account refused it, or it was there already): it is not one of the app's. */
  giveWrite(app: string, kind: AppWriteKind): void {
    this.#counts.give(app, kind);
  }

  /** Takes `count` of `app`'s changes to its saved items for today, all or none: false when its day holds fewer than that. */
  takeKv(_app: string, _count = 1): boolean {
    return true;
  }

  /** Gives back changes taken for a call that committed none of them: they were never made. */
  giveKv(app: string, count: number): void {
    this.#counts.give(app, "kv", count);
  }

  /** Takes one of `app`'s file puts for today: false when it has put its day's. */
  takeFile(_app: string): boolean {
    return true;
  }

  /** Gives back puts taken for files that were not kept (the call did not answer, the app no longer stands, the store refused): they are not the app's. */
  giveFiles(app: string, count = 1): void {
    this.#counts.give(app, "files", count);
  }

  /** Takes one of `app`'s tasks for today: false when it has started its day's. */
  startTask(app: string): boolean {
    return this.#counts.take(app, "tasks", this.#limits.tasks);
  }

  /**
   * The context of a task as a Hub app's day bounds it: when the task was started by an app's call (its run's source names the app), the pictures, clips and
   * questions it makes count against that app's day. Any other task's context is returned as it is, never counted here.
   */
  within(source: WorkSource | undefined, ctx: SyloContext): SyloContext {
    const app = hubAppOf(source);
    if (app === undefined) {
      return ctx;
    }
    return {
      ...ctx,
      runs: this.runs(app, ctx.runs),
      ...(ctx.pictures === undefined ? {} : { pictures: this.pictures(app, ctx.pictures) }),
      ...(ctx.videos === undefined ? {} : { videos: this.videos(app, ctx.videos) }),
    };
  }

  /** `pictures`, as the tasks of `app` reach them: each picture is one of its day's. */
  pictures(app: string, pictures: Pictures): Pictures {
    return {
      make: (input, signal) => (this.#counts.take(app, "images", this.#limits.images) ? pictures.make(input, signal) : Promise.reject(over("pictures"))),
    };
  }

  /** `videos`, as the tasks of `app` reach them: each clip is one of its day's. */
  videos(app: string, videos: Videos): Videos {
    return {
      make: (input, signal) => (this.#counts.take(app, "videos", this.#limits.videos) ? videos.make(input, signal) : Promise.reject(over("clips"))),
    };
  }

  /** `runs`, as a task of `app` reaches them: each question to the person is one of its day's. */
  runs(app: string, runs: BackgroundRuns): BackgroundRuns {
    const { opening } = runs;
    return {
      start: (run, signal, from) => runs.start(run, signal, from),
      ...(opening === undefined ? {} : { opening: (id: string, signal: AbortSignal) => opening.call(runs, id, signal) }),
      steer: (id, text, signal) => runs.steer(id, text, signal),
      cancel: (id, signal) => runs.cancel(id, signal),
      peek: (id, signal) => runs.peek(id, signal),
      ask: (question, signal, choices) => {
        if (!this.#counts.take(app, "asks", this.#limits.asks)) {
          return Promise.reject(over("questions"));
        }
        return runs.ask(question, signal, choices);
      },
      step: (label, percent, signal, title) => runs.step(label, percent, signal, title),
      finish: (fields, signal) => runs.finish(fields, signal),
    };
  }
}
