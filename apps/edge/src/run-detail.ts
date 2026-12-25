// What a run carries beside its title (client protocol, rules 277 to 281, 633 to 636 and 692): its emoji, its progress, the brief it started with, its
// latest steps, whether it is a browser task and, for work the host does itself, what it is; and, for a helper, what it found, its own account of
// what happened (rule 874), the Sparks it used and the helpers it works with.
// The sealed store keeps them inside the run's sealed payload and the plain one in a text column, so both read them alike.

import { MAX_BROWSED_SITES, type Run, type RunStep } from "@sylo/loop/store";
import { ARTIFACT_ID } from "@sylo/protocol/client/artifacts";
import { isSiteName, MAX_RUN_HELPERS, runStepKinds, taskRecordSchema } from "@sylo/protocol/client/frames";
import { debriefSchema, keptTaskEnd, MAX_RUN_HISTORY_STEPS } from "@sylo/protocol/client/journal";
import { isTaskEmoji } from "@sylo/protocol/client/task-emoji";
import { readStoredSource } from "@sylo/protocol/client/work-source";

type Detail = Pick<
  Run,
  | "emoji"
  | "progress"
  | "brief"
  | "steps"
  | "external"
  | "browser"
  | "summary"
  | "debrief"
  | "sparks"
  | "record"
  | "parentRunId"
  | "helpers"
  | "browsed"
  | "sites"
  | "browserAt"
  | "source"
  | "turn"
  | "opener"
  | "page"
  | "cleanStart"
  | "next"
  | "notes"
  | "blockers"
>;

const STATES = ["running", "done", "failed"] as const;

/** The members a run's detail adds to a stored record, none for a run without any. */
export function detailMembers(run: Detail): Record<string, unknown> {
  return {
    ...(run.emoji === undefined ? {} : { emoji: run.emoji }),
    ...(run.progress === undefined ? {} : { progress: run.progress }),
    ...(run.brief === undefined ? {} : { brief: run.brief }),
    ...(run.steps === undefined || run.steps.length === 0 ? {} : { steps: run.steps }),
    ...(run.external === undefined ? {} : { external: run.external }),
    ...(run.browser === true ? { browser: true } : {}),
    ...(run.browsed === true ? { browsed: true } : {}),
    ...(run.sites === undefined || run.sites.length === 0 ? {} : { sites: run.sites }),
    ...(run.browserAt === undefined ? {} : { browserAt: run.browserAt }),
    ...(run.source === undefined ? {} : { source: run.source }),
    ...startMembers(run),
    ...helperMembers(run),
    ...(run.record === undefined ? {} : { record: run.record }),
    ...keptTaskEnd(run),
  };
}

/** What a run keeps of where it began (rule 172): its turn, the message that opened the reply, the page a page job owns, and whether its start was clean. */
function startMembers(run: Detail): Record<string, unknown> {
  return {
    ...(run.turn === undefined ? {} : { turn: run.turn }),
    ...(run.opener === undefined ? {} : { opener: run.opener }),
    ...(run.page === undefined ? {} : { page: run.page }),
    ...(run.cleanStart === true ? { cleanStart: true } : {}),
  };
}

/** What a helper's record adds (rules 633 and 634). */
function helperMembers(run: Detail): Record<string, unknown> {
  return {
    ...(run.summary === undefined ? {} : { summary: run.summary }),
    ...(run.debrief === undefined ? {} : { debrief: run.debrief }),
    ...(run.sparks === undefined ? {} : { sparks: run.sparks }),
    ...(run.parentRunId === undefined ? {} : { parentRunId: run.parentRunId }),
    ...(run.helpers === undefined || run.helpers.length === 0 ? {} : { helpers: run.helpers }),
  };
}

/** The detail a stored record holds; what isn't well-formed reads as absent, so a record from before them, or a damaged one, still opens. */
export function readDetail(record: Readonly<Record<string, unknown>>): Detail {
  const { emoji, progress, brief, steps, external, browser, browserAt, source } = record;
  const held = Array.isArray(steps) ? steps.flatMap(readStep).slice(-MAX_RUN_HISTORY_STEPS) : [];
  const where = readStoredSource(source);
  return {
    // A run kept before sources has none, which reads as the conversation by the person; a source this version can't read (a newer build's, after a rollback) is
    // the conversation's by your Sylo, never the person's (`readStoredSource`).
    ...(where === undefined ? {} : { source: where }),
    ...readTurn(record),
    ...readOpener(record),
    ...readPage(record),
    ...(record.cleanStart === true ? { cleanStart: true } : {}),
    ...(typeof emoji === "string" && isTaskEmoji(emoji) ? { emoji } : {}),
    ...(typeof progress === "number" && Number.isInteger(progress) && progress >= 0 && progress <= 100 ? { progress } : {}),
    ...(typeof brief === "string" && brief !== "" ? { brief } : {}),
    ...(held.length === 0 ? {} : { steps: held }),
    ...(external === "import" || external === "call" ? { external } : {}),
    ...(browser === true ? { browser } : {}),
    ...(typeof browserAt === "number" && Number.isSafeInteger(browserAt) && browserAt > 0 ? { browserAt } : {}),
    ...readBrowsed(record),
    ...readHelper(record),
    ...readRecord(record),
    // what a task kept for the person at its end (rule 634): only well-formed lists, through the one function that makes them
    ...keptTaskEnd(record),
  };
}

/** The turn that started the run (client protocol, rule 172): a name, never words. */
function readTurn(record: Readonly<Record<string, unknown>>): Pick<Detail, "turn"> {
  const { turn } = record;
  return typeof turn === "string" && turn !== "" ? { turn } : {};
}

/** The message that opened the reply the run was started in (client protocol, rule 172): an id, never words. */
function readOpener(record: Readonly<Record<string, unknown>>): Pick<Detail, "opener"> {
  const { opener } = record;
  return typeof opener === "string" && opener !== "" ? { opener } : {};
}

/** The document a lab page job owns (client protocol, rule 172): an artifact id, never words; anything else reads as absent. */
function readPage(record: Readonly<Record<string, unknown>>): Pick<Detail, "page"> {
  const { page } = record;
  return typeof page === "string" && ARTIFACT_ID.test(page) ? { page } : {};
}

/** What an ended run took (client protocol, rule 322): six counts, through the one schema that makes them; anything else reads as absent, so a run's detail is never refused for it. */
function readRecord(record: Readonly<Record<string, unknown>>): Pick<Detail, "record"> {
  const made = taskRecordSchema.safeParse(record.record);
  return made.success ? { record: made.data } : {};
}

/** Whether an ended run browsed and the sites it reached (kept for the Computer tab). */
function readBrowsed(record: Readonly<Record<string, unknown>>): Pick<Detail, "browsed" | "sites"> {
  const { browsed, sites } = record;
  const reached = Array.isArray(sites) ? sites.filter((site): site is string => typeof site === "string" && isSiteName(site)).slice(0, MAX_BROWSED_SITES) : [];
  return { ...(browsed === true ? { browsed } : {}), ...(reached.length === 0 ? {} : { sites: reached }) };
}

/** What a helper's record adds (rules 633 and 634): what it found, the Sparks it used, who it works for and the helpers it started. */
function readHelper(record: Readonly<Record<string, unknown>>): Pick<Detail, "summary" | "debrief" | "sparks" | "parentRunId" | "helpers"> {
  const { summary, debrief, sparks, parentRunId, helpers } = record;
  // Each id once: the frame refuses a helper named twice, which would make the run's detail unavailable.
  const helping = Array.isArray(helpers) ? [...new Set(helpers.filter((each): each is string => typeof each === "string"))].slice(0, MAX_RUN_HELPERS) : [];
  return {
    ...(typeof summary === "string" && summary !== "" ? { summary } : {}),
    // an account that is not well formed within the protocol's bound (rule 874) reads as absent, so the run's detail is never refused for it
    ...(typeof debrief === "string" && debriefSchema.safeParse(debrief).success ? { debrief } : {}),
    ...(typeof sparks === "number" && Number.isSafeInteger(sparks) && sparks > 0 ? { sparks } : {}),
    ...(typeof parentRunId === "string" && parentRunId !== "" ? { parentRunId } : {}),
    ...(helping.length === 0 ? {} : { helpers: helping }),
  };
}

/** The words a stored member holds, or none when it is not a line of text. */
function textOf<Key extends "detail" | "words" | "thread" | "call" | "result">(key: Key, value: unknown): { readonly [Name in Key]?: string } {
  return typeof value === "string" && value !== "" ? ({ [key]: value } as { readonly [Name in Key]?: string }) : {};
}

function readStep(value: unknown): RunStep[] {
  if (typeof value !== "object" || value === null) {
    return [];
  }
  const { stepId, state, label, at, kind, site, detail, words, call, result, mail, seq, thread } = value as Record<string, unknown>;
  const known = STATES.find((each) => each === state);
  const knownKind = runStepKinds.find((each) => each === kind);
  if (typeof stepId !== "string" || known === undefined || typeof label !== "string" || typeof at !== "number") {
    return [];
  }
  return [
    {
      stepId,
      state: known,
      label,
      at,
      ...(knownKind === undefined ? {} : { kind: knownKind }),
      ...(typeof site === "string" && isSiteName(site) ? { site } : {}),
      ...textOf("detail", detail),
      // the whole words are only those of a step of words that reached the run or a message it wrote (client protocol, rule 849)
      ...(knownKind === "steer" || knownKind === "told" || knownKind === "wrote"
        ? textOf("words", words)
        : { ...textOf("call", call), ...textOf("result", result) }),
      ...(typeof mail === "number" && Number.isSafeInteger(mail) ? { mail } : {}),
      ...(typeof seq === "number" && Number.isSafeInteger(seq) ? { seq } : {}),
      ...textOf("thread", thread),
    },
  ];
}

/** The text column of the plain store: the detail as JSON, or null for none. */
export function detailColumn(run: Detail): string | null {
  const members = detailMembers(run);
  return Object.keys(members).length === 0 ? null : JSON.stringify(members);
}

/** The detail the plain store's column holds. */
export function readDetailColumn(column: unknown): Detail {
  if (typeof column !== "string") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(column);
    return typeof parsed === "object" && parsed !== null ? readDetail(parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
