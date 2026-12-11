// A skill as a run meets it (docs/specs/commands/v1.md, rules 180 to 189; the hub spec, rules 20 to 23): the host's services for finding and reading
// one, and the restriction a run that read one is held to. A skill's body is signed content from outside the person's words: it narrows a run (the
// commands it may use) and never widens anything, so the restriction here only ever refuses.
import type { CommandGate, GateCall } from "./autonomy.ts";
import { CommandError } from "./command.ts";
import type { ModelError } from "./output.ts";

/** A skill the run follows: what its restriction is made of. `hash` is the body's, so a routine or a task names exactly what it was started with. */
export interface FollowedSkill {
  readonly id: string;
  readonly hash: string;
  readonly title: string;
  /** The commands, as `<namespace> <action>`, that the run may call besides those every restricted run may (rule 184, item 1). */
  readonly uses: readonly string[];
  /** The registrable domains the skill is for: shown to the person and the model, and carried by the Hub's format, never a limit on what a run opens. */
  readonly sites: readonly string[];
  /** Set while a run that came back following a skill has not yet found the body its hash names: it is held to what every restricted run may call, and no more. */
  readonly pending?: true;
}

/**
 * How a loop mode that lifts skill limits offers a skill (docs/architecture/loop-modes.md): `guide`, the mode's own guide, this build's text; `hub`, a
 * Hub skill read as advice. Either holds the run to nothing. Absent, as everywhere else, a read holds the run to the skill's commands.
 */
export type SkillAdvice = "guide" | "hub";

/** One line of a search: what the model reads to choose (rule 181). */
export interface SkillHit {
  readonly id: string;
  /** Set for a soul or an app the Hub browse lists (rule 246); absent for a skill. */
  readonly kind?: "soul" | "app";
  readonly title: string;
  readonly subtitle: string;
  readonly uses: readonly string[];
  readonly needs: readonly string[];
  readonly advice?: SkillAdvice;
  /** How well it held the words of a Hub search (rule 246), on `SEARCH_WEIGHT`'s scale: what a list of several sources is merged by, the best first. */
  readonly score?: number;
}

/** What a word of a search's query counts for where an item holds it (rules 181 and 246): 3 in its name or line, 2 in what it is asked with, 1 in its description. */
export const SEARCH_WEIGHT = { near: 3, asked: 2, described: 1 } as const;

/** What a search found: the skills in the order to list them, and whether any held the query's words (rule 181). */
export interface SkillSearch {
  readonly hits: readonly SkillHit[];
  readonly matched: boolean;
  /** Set by a browse of the Hub (rule 246): how many entries of each kind it holds, so a list can say what it did not show. */
  readonly counts?: { readonly skill: number; readonly soul: number; readonly app: number };
  /** True for a search with no words but kind words: the list is the Hub's, not a match (rule 246). */
  readonly browse?: true;
  /** The one kind a query of kind words alone asked for (`sylo skill search --query apps`, rule 246); absent for all three. */
  readonly kind?: "skill" | "soul" | "app";
}

/** The Hub's kinds (rule 246). */
export type HubKind = "skill" | "soul" | "app";

/** A skill read whole (rule 182): its entry's facts and the body, fetched and checked by hash. */
export interface SkillRead extends FollowedSkill {
  readonly reviewed: string;
  readonly files: readonly { readonly name: string; readonly about: string }[];
  readonly body: string;
  readonly advice?: SkillAdvice;
}

/**
 * The line that puts a command's own help above what a skill says of it. A skill says the job and may be older than the build; the help is made from the
 * running catalogue, so where the two differ the help is right. Ours, with no part of the skill in it.
 */
export const HELP_LINE =
  "The commands it uses, as this build has them. What a command can do is what its help here says; where the instructions above say less or say otherwise, the help is right.";

/**
 * What follows a skill's body: `HELP_LINE` and the live help page of each command in `uses` that the build has, whole pages only and at most `room`
 * characters. Everything printed comes from the command definitions (`manualOf`); a name in `uses` only picks which, and one the build lacks adds
 * nothing. Undefined when there is nothing to add.
 */
export function usedHelp(
  uses: readonly string[],
  manualOf: ((namespace: string, action: string) => string | undefined) | undefined,
  room: number,
): string | undefined {
  if (manualOf === undefined) {
    return undefined;
  }
  const pages: string[] = [];
  let left = room - HELP_LINE.length - 2;
  for (const name of new Set(uses)) {
    const [namespace, action] = name.split(" ");
    const page = namespace === undefined || action === undefined ? undefined : manualOf(namespace, action);
    if (page !== undefined && page.length + 2 <= left) {
      pages.push(page);
      left -= page.length + 2;
    }
  }
  return pages.length === 0 ? undefined : [HELP_LINE, ...pages].join("\n\n");
}

/**
 * A Hub item looked at as data, without following it (rule 190): whatever its kind, the facts of its entry; a skill's or a soul's body; a skill's further
 * files with their text. Nothing here changes which skill a run follows.
 */
export interface SkillInspection {
  readonly id: string;
  readonly kind: "skill" | "soul" | "app";
  readonly version: number;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly reviewed: string;
  /** Who published it, who wrote it and how it was checked (`sylo`, `checked` or `maintainer`), and the public report of the checks (the hub spec, rule 10); set only where the Hub browse is on (rule 246). */
  readonly standing?: {
    readonly by: string;
    readonly author?: string;
    readonly review: "sylo" | "checked" | "maintainer";
    readonly report?: string;
  };
  /** An app that runs in a sandbox from a bundle the Hub holds (the hub spec): its files are the whole source, so a copy can be made. Absent for the rest. */
  readonly runtime?: "isolate";
  /** An app the Hub holds as a pod app (the hub spec, rule 29): its page link installs it from chat. Absent for an app added only from its page. */
  readonly pod?: true;
  /** A skill's or a soul's body, and its hash. */
  readonly body?: string;
  readonly hash?: string;
  readonly uses: readonly string[];
  readonly sites: readonly string[];
  readonly needs: readonly string[];
  readonly files: readonly { readonly name: string; readonly about: string; readonly hash: string; readonly text: string }[];
  /** An app page's own members. */
  readonly abilities: readonly string[];
  readonly reaches: readonly { readonly what: string; readonly why: string }[];
  readonly never: readonly string[];
  readonly works: readonly string[];
}

/** One of a skill's further files (rule 182). */
export interface SkillFile {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly text: string;
}

/**
 * The host's skills for one turn or run. A host without the Hub's index answers `unavailable`. Failures are `CommandError`s: `not_found` for an id
 * the index does not hold, `unavailable` for a body that is withdrawn or cannot be fetched and checked, `not_allowed` where the work may not read.
 */
export interface Skills {
  search(query: string, signal: AbortSignal): Promise<SkillSearch>;
  /** Reads a skill, and makes it the one this run follows. Where the run already follows another, `not_allowed`. */
  read(id: string, signal: AbortSignal): Promise<SkillRead>;
  /** One further file of the skill the run follows. */
  readFile(id: string, name: string, signal: AbortSignal): Promise<SkillFile>;
  /** Looks at any Hub item as data (rule 190). It follows nothing and restricts nothing. */
  inspect(id: string, signal: AbortSignal): Promise<SkillInspection>;
  /** Saves the skill for the person, or with `off` takes it out; the skill's title for the result. */
  save(id: string, off: boolean, signal: AbortSignal): Promise<{ readonly saved: boolean }>;
  /** The skill this run follows now, if it read one (or was started by a run that did). */
  following(): FollowedSkill | undefined;
  /**
   * Whether following a skill holds this run to the skill's commands (rule 184): a task and a routine's run are; the person's own turn is not, because a
   * skill supplies steps and never the ask, and what the person asked for decides what runs. Absent means it does.
   */
  restricts?(): boolean;
  /** Settles once a run that came back following a skill has found the body it was held to: a gate waits for it, so a restart refuses nothing the skill allows. */
  ready?(): Promise<void>;
}

/** For a host without the Hub's index. */
export const NO_SKILLS: Skills = Object.freeze({
  search: refuse,
  read: refuse,
  readFile: refuse,
  inspect: refuse,
  save: refuse,
  following: () => undefined,
});

async function refuse(): Promise<never> {
  throw new CommandError({ code: "unavailable", message: "Skills can't be reached from here.", hint: "Do the job without one." });
}

/**
 * Commands every run that follows a skill may call besides the skill's `uses` (rule 184, item 1): the manuals, a search for another skill, the
 * interface, the time, the facts about your Sylo, and `task start`, because the task it starts follows the same skill and is no way out. `task ask`
 * and `task step` are a task's own way to the person (a question at the review page, a line of progress): they send nothing and reach nothing.
 */
export const ALWAYS_ALLOWED: ReadonlySet<string> = new Set(["skill search", "skill read", "task start", "task ask", "task step"]);
/**
 * Commands no restricted run calls, whatever a skill lists: each hands words to a task or a coding session that follows no skill (`remote answer`
 * gives none, but answers a session's own request for it), or runs a program of the model's choosing in the box, where a coding tool is installed
 * (`computer run`).
 */
const NEVER: ReadonlySet<string> = new Set(["task steer", "remote send", "remote start", "remote answer", "computer run", "computer exec"]);
const ALWAYS_ALLOWED_NAMESPACES: ReadonlySet<string> = new Set(["ui", "time", "about"]);

/** The commands every restricted run may call, as a phrase for the model: `sylo help, skill search, ...`. */
export function usesAlways(): string {
  return `sylo help, ${[...ALWAYS_ALLOWED, ...ALWAYS_ALLOWED_NAMESPACES].filter((name) => name !== "skill read").join(", ")}`;
}

/**
 * Whether a restricted run may call `namespace action` at all. `browserTask` is a run that is a browser task: the browser is what it was started
 * for, so a skill that lists no `browser` command at all never takes it away (one that lists some keeps the task to those) (a web-only skill that a turn read for another job, or that the task read
 * itself, would otherwise leave a task asked for in the person's own Chrome with no way to open a page there). Every other command of the skill's
 * restriction, the cards and the person's Chrome rule (rule 140) are as they were.
 */
export function skillAllowsCommand(skill: Pick<FollowedSkill, "uses" | "pending">, namespace: string, action: string, browserTask = false): boolean {
  const name = `${namespace} ${action}`;
  // A steer, or words to a coding session, reach one that may follow no skill, where `task start` makes a task that follows this: none runs in a restricted run, listed or not.
  if (NEVER.has(name)) {
    return false;
  }
  return (
    (browserTask && skill.pending !== true && namespace === "browser" && !skill.uses.some((used) => used.startsWith("browser "))) ||
    ALWAYS_ALLOWED_NAMESPACES.has(namespace) ||
    ALWAYS_ALLOWED.has(name) ||
    skill.uses.includes(name)
  );
}

export const SKILL_NOT_USED = (id: string): ModelError => ({
  code: "not_allowed",
  message: `This run follows the skill ${id}, which doesn't use that command.`,
});

/** The refusal of `call` for a run that follows `skill`, or undefined when the skill lets it run. */
export function skillRefusal(skill: FollowedSkill, call: Pick<GateCall, "namespace" | "action" | "flags">, browserTask = false): ModelError | undefined {
  return skillAllowsCommand(skill, call.namespace, call.action, browserTask) ? undefined : SKILL_NOT_USED(skill.id);
}

/**
 * The gate of a run that may follow a skill: while `following()` names one, a command outside it is refused before the next gate is asked, so it opens
 * no card and runs nothing. With none followed the call goes on as it would have.
 */
export function skillRestricting(
  following: () => FollowedSkill | undefined,
  inner: CommandGate | undefined,
  ready?: () => Promise<void>,
  browserTask = false,
): CommandGate {
  return async (call, signal, asking) => {
    await ready?.();
    const skill = following();
    const refused = skill === undefined ? undefined : skillRefusal(skill, call, browserTask);
    if (refused !== undefined) {
      return refused;
    }
    return inner?.(call, signal, asking);
  };
}
