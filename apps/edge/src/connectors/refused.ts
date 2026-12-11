// What a command refused `level_too_low` comes back to once the person turns that level on for the app (client protocol, rules 291 and 798): the chat the
// refused work was told in hears it as an outcome, as a command that waited on the phone does (`late.ts`), and the model runs again what the person
// asked. Kept in memory only, holding apps, levels, namespaces, threads and times and nothing the person said or any account held: a restart forgets it.
import type { ConnectionLevel } from "@sylo/cli/context";
import type { OutcomeInbox, TurnOutcome } from "@sylo/loop/turns";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** The units an age is said in, longest first. */
const UNITS = [
  [DAY_MS, "day"],
  [HOUR_MS, "hour"],
  [MINUTE_MS, "minute"],
] as const;

/** How long ago something was, in whole days, hours or minutes. */
function ago(ms: number): string {
  for (const [size, unit] of UNITS) {
    const count = Math.floor(ms / size);
    if (count >= 1) {
      return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

/** How the chat is told the level is on, in our words: each namespace refused, and how long before `now` it was. */
export function levelOnText(app: string, refused: readonly { readonly namespace: string; readonly at: number }[], now: number): string {
  const named = refused.map(({ namespace, at }) => `sylo ${namespace} (refused ${ago(now - at)})`).join(", ");
  return [
    `They have turned on in ${app}'s Permissions what these commands were refused for (level_too_low) when they ran: ${named}.`,
    "Those did nothing then. Run again what they still want, as they asked it, and tell them in a line how it went. If you have already done it, or they have moved on, say nothing.",
  ].join("\n");
}

/** Where a refused command ran: the chat its work is told in (undefined, the main one), and the task it was of, with whether that task still runs. */
export interface RefusedWhere {
  readonly thread: string | undefined;
  readonly task?: { readonly id: string; readonly running: () => boolean };
}

/** One refused piece of work: where it ran, the namespace, the level it needed, the apps whose accounts lacked it, and when it was last refused. */
interface Refusal {
  readonly where: RefusedWhere;
  readonly namespace: string;
  readonly level: ConnectionLevel;
  readonly apps: Set<string>;
  at: number;
}

export class RefusedLevels {
  readonly #now: () => number;
  readonly #refused: Refusal[] = [];
  /** What each chat is to be told of each app, by the app (a slug, so the first space ends it) and the chat's thread (`""` for the main one). */
  readonly #told = new Map<string, TurnOutcome & { readonly refused: readonly { readonly namespace: string; readonly at: number }[] }>();
  #next = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** A command of `namespace` that ran `where` was refused `level` through accounts of `apps`. */
  refused(apps: readonly string[], level: ConnectionLevel, namespace: string, where: RefusedWhere): void {
    const same = this.#refused.find(
      (each) => each.where.thread === where.thread && each.where.task?.id === where.task?.id && each.namespace === namespace && each.level === level,
    );
    if (same === undefined) {
      this.#refused.push({ where, namespace, level, apps: new Set(apps), at: this.#now() });
      return;
    }
    for (const app of apps) {
      same.apps.add(app);
    }
    same.at = this.#now();
  }

  /** A command went through `app` at `level`: what was refused there is done, or asked again, and nothing is told of it. */
  served(app: string, level: ConnectionLevel): void {
    this.#drop((each) => each.level === level && each.apps.has(app));
  }

  /**
   * The person turned on, for an account of `app` (its name to the model, `name`), the levels `allows` says: each chat whose work was refused one of them
   * and has ended is told so once. A task that still runs runs its command again itself, and that command going through ends its refusal; if it ends
   * without, `taskEnded` tells its chat then. True when there was something to tell.
   */
  allowed(app: string, name: string, allows: (level: ConnectionLevel) => boolean): boolean {
    const ended = this.#drop((each) => each.apps.has(app) && allows(each.level) && each.where.task?.running() !== true);
    for (const refusal of ended) {
      this.#tell(app, name, refusal);
    }
    return ended.length > 0;
  }

  /**
   * The task `task` ended: each of its refusals whose level `on` says an account of one of its apps allows now is told its chat, as `allowed` tells it, since
   * the task ran its command again itself or never will. One whose level is still off stays, for `allowed` to tell once it comes on. `nameOf` gives an app's
   * name to the model. True when there was something to tell.
   */
  taskEnded(task: string, on: (app: string, level: ConnectionLevel) => boolean, nameOf: (app: string) => string): boolean {
    const told = new Map<Refusal, string>();
    this.#drop((each) => {
      const app = each.where.task?.id === task ? [...each.apps].find((one) => on(one, each.level)) : undefined;
      if (app !== undefined) {
        told.set(each, app);
      }
      return app !== undefined;
    });
    for (const [refusal, app] of told) {
      this.#tell(app, nameOf(app), refusal);
    }
    return told.size > 0;
  }

  /** The person stopped the task `task`: what it was refused is not theirs to carry on, and goes untold. */
  taskStopped(task: string): void {
    this.#drop((each) => each.where.task?.id === task);
  }

  /** Keeps for `refusal`'s chat that `app` (its name to the model, `name`) allows now what it was refused, beside what that chat is already to be told of it. */
  #tell(app: string, name: string, refusal: Refusal): void {
    const now = this.#now();
    const key = `${app} ${refusal.where.thread ?? ""}`;
    const refused = [
      ...(this.#told.get(key)?.refused ?? []).filter((each) => each.namespace !== refusal.namespace),
      { namespace: refusal.namespace, at: refusal.at },
    ];
    this.#next += 1;
    this.#told.set(key, {
      id: this.#next,
      text: levelOnText(name, refused, now),
      at: now,
      ...(refusal.where.thread === undefined ? {} : { thread: refusal.where.thread }),
      refused,
    });
  }

  /** Takes out the refusals `which` picks, and gives them. */
  #drop(which: (refusal: Refusal) => boolean): Refusal[] {
    const picked = this.#refused.map((each) => which(each));
    const taken = this.#refused.filter((_, at) => picked[at]);
    const kept = this.#refused.filter((_, at) => !picked[at]);
    this.#refused.splice(0, this.#refused.length, ...kept);
    return taken;
  }

  /** The turns' inbox: one outcome for each chat to tell. */
  readonly outcomes: OutcomeInbox = {
    pending: async () => [...this.#told.values()].map(({ refused: _, ...outcome }) => outcome),
    consume: async (ids) => {
      for (const [key, told] of this.#told) {
        if (ids.includes(told.id)) {
          this.#told.delete(key);
        }
      }
    },
  };
}
