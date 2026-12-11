// The prompt prefix every model call carries: the system prompt and the tool definitions, inside the model's chat template. It stays within
// 8100 tokens (8800 for a lab-family mode, which carries the working lines), measured at its largest: each part a person's data fills at its cap, the longest date, every task going, and the wrap-up note.
// The conversation's prompt, a background task's and a browser task's are measured apart, and so is the prompt of a person who has linked a Mac.
import type { AddableApp } from "@sylo/cli/catalog";
import { hubAppsLine } from "@sylo/cli/help";
import { hubAppsAddable, type InstalledHubApp } from "@sylo/cli/hub-app";
import type { ToolDefinition } from "@sylo/cli/tool";
import { BUILT_IN_APPS, MAX_APP_ID, MAX_APPS } from "@sylo/protocol/client/apps";
import { onboardingEmailStates, onboardingImportStates } from "@sylo/protocol/client/frames";
import { appManifestSchema, MAX_APP_TOOLS, MAX_TOOL_FLAGS } from "@sylo/protocol/client/hub-app";
import { estimateTokens } from "@sylo/protocol/tokens";
import { type BriefRead, briefAdd, briefSections, checkedBriefText, MAX_INSTRUCTION_TOKENS, MAX_INSTRUCTIONS, renderBrief } from "./brief.ts";
import { HOME_FILES, type HomeFileKey, type HomeFiles } from "./home.ts";
import { onboardingNote, type PromptOnboarding } from "./onboarding.ts";
import {
  type GreetingFacts,
  greetingNote,
  HAND_OFF_NOTE,
  LAST_STEP_NOTE,
  MAX_PROMPT_TASKS,
  PREFIX_LIMIT,
  type PromptAutonomy,
  type PromptChrome,
  type PromptInput,
  type PromptKeeping,
  type PromptMacs,
  type PromptTask,
  promptParts,
  reactionNudgeNote,
  taskInstructions,
  uncensoredSwapTokens,
  WRAP_UP_NOTE,
  WRAP_UP_UNSAID,
  withMacs,
} from "./prompt.ts";
import { MAX_NOTES, MAX_SUBJECT_NAME, noteSubjectKinds } from "./store.ts";
import { INDEX_SUBJECTS, INDEX_SUMMARY_POINTS, type IndexedSubject, notesHeld, renderIndex } from "./subject-index.ts";

export { PREFIX_LIMIT };

/** The most Hub tool apps a person's record can list: every entry it holds but the built-in apps (the apps spec, rule 4; Remote's own entry is left uncounted, which is the more). */
export const MAX_HUB_APPS = MAX_APPS - BUILT_IN_APPS.length;

/** A Hub tool app as the Hub's grammar lets it weigh the most: the title of the longest length in a script that weighs three tokens a character, and the most tools and flags. */
function fullHubApp(id: string): InstalledHubApp {
  const tools = Array.from({ length: MAX_APP_TOOLS }, (_, tool) => ({
    name: `tool-${tool}`,
    says: "健".repeat(80),
    about: "健".repeat(120),
    takes: Array.from({ length: MAX_TOOL_FLAGS }, (__, flag) => ({ name: `flag-${flag}`, about: "健".repeat(120), max: 8000, required: true })),
    output: 20_000,
  }));
  return { id, title: "健".repeat(40), manifest: appManifestSchema.parse({ manifest: 1, tools, uses: [] }) };
}

/** The most Hub tool apps a record can list, with the longest ids an app has (made of digits, which weigh a whole token each): the index names them by a count alone. */
export function fullestHubApps(count = MAX_HUB_APPS): InstalledHubApp[] {
  return Array.from({ length: count }, (_, at) => fullHubApp(`a${String(at).padStart(MAX_APP_ID - 1, "9")}`));
}

/**
 * The Hub tool apps a person can add whose line in the prompt's index is the longest. The index lists their ids while all of them fit `HUB_APPS_INDEX_TOKENS` and
 * names a count when they do not, so the set is the one a line fills to the budget: of every count of apps, with ids of digits (a whole token each) or of
 * letters (the least), at every length an id has.
 */
export function largestHubApps(count = MAX_HUB_APPS): InstalledHubApp[] {
  const sets = ["9", "a"].flatMap((unit) =>
    Array.from({ length: MAX_APP_ID }, (_, length) =>
      Array.from({ length: count }, (__, many) =>
        Array.from({ length: many + 1 }, (___, at) => fullHubApp(`a${String(at).padStart(length, unit)}`.slice(0, MAX_APP_ID))),
      ),
    ).flat(),
  );
  return biggest(sets, (apps) => estimateTokens(hubAppsLine(apps.map((app) => app.id)) ?? "")) ?? [];
}

/** The addable apps of a person who has added `apps` from the Hub: the table `syloCommandLine` takes beside Remote's. */
export function withHubApps(addable: readonly AddableApp[], apps: readonly InstalledHubApp[]): readonly AddableApp[] {
  return [...addable, ...hubAppsAddable(apps)];
}

/**
 * What the chat template adds around the system prompt and one tool's schema, with room to spare: DeepSeek V4.1's adds 238 tokens in thinking
 * mode at its highest effort, 213 without thinking (tokens.fixture.ts).
 */
export const TEMPLATE_TOKENS = 300;

export interface MeasuredPart {
  readonly name: string;
  readonly chars: number;
  /** Estimated tokens. */
  readonly tokens: number;
}

export interface PrefixMeasure {
  readonly parts: readonly MeasuredPart[];
  readonly tokens: number;
}

export interface PrefixOptions {
  /** The last call of a run past its step cap carries a note after the conversation, counted here as if in the prompt, which bounds it. */
  readonly wrapUp: boolean;
  /** A background task's first message, which every one of its calls carries after the prompt. */
  readonly task?: { readonly title: string; readonly brief: string };
  /** The note a reply that promised an action without a command earns, which stays in the transcript for the calls after it. */
  readonly nudge?: string;
  /** A greeting turn's first message, its instruction (the client protocol, rule 216), which both of its calls carry after the prompt. */
  readonly greeting?: string;
  /** The last call of a message turn past its step cap is told to hand the rest on (`warnLastStep`); a greeting turn has no such warning. */
  readonly handOff?: boolean;
}

/** The prefix of one call with this prompt and these tools, in estimated tokens. */
export function measurePrefix(input: PromptInput, tools: readonly ToolDefinition[], options: PrefixOptions): PrefixMeasure {
  const texts = promptParts(input).map((part, at) => ({ name: part.name, text: at === 0 ? part.text : `\n\n${part.text}` }));
  if (options.wrapUp && options.handOff === true) {
    texts.push({ name: "hand-off note", text: `\n\n${HAND_OFF_NOTE}` });
  }
  if (options.wrapUp) {
    texts.push({ name: "wrap-up note", text: `\n\n${WRAP_UP_NOTE}` });
    // A wrap-up that left the person no words is asked once more, with its own note after the first (`WRAP_UP_UNSAID`).
    texts.push({ name: "wrap-up again", text: `\n\n${WRAP_UP_UNSAID}` });
  }
  if (options.nudge !== undefined) {
    texts.push({ name: "nudge note", text: `\n\n${options.nudge}` });
  }
  if (options.greeting !== undefined) {
    texts.push({ name: "greeting note", text: options.greeting });
  }
  if (options.task !== undefined) {
    // A task's last-step note stays in its transcript, so its wrap-up call carries both notes.
    if (options.wrapUp) {
      texts.push({ name: "last-step note", text: `\n\n${LAST_STEP_NOTE}` });
    }
    texts.push({ name: "task message", text: taskInstructions(options.task.title, options.task.brief) });
  }
  for (const tool of tools) {
    texts.push({ name: `tool ${tool.name}`, text: JSON.stringify(asSent(tool)) });
  }
  const parts: MeasuredPart[] = [
    { name: "template", chars: 0, tokens: TEMPLATE_TOKENS },
    ...texts.map(({ name, text }) => ({ name, chars: text.length, tokens: estimateTokens(text) })),
  ];
  return { parts, tokens: parts.reduce((total, part) => total + part.tokens, 0) };
}

// As an OpenAI-compatible request declares it.
function asSent(tool: ToolDefinition): unknown {
  return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

/** The language code whose English name is the longest, which the lab modes' settings line says (`languageLine`); the production prompt never does. */
export const LONGEST_LANGUAGE = "nn";
/** The longest IANA time zone name. */
export const LONGEST_ZONE = "America/Argentina/ComodRivadavia";
/** A Wednesday in September: the longest weekday and month names, and a two-digit day. */
export const LONGEST_DAY = Date.UTC(2026, 8, 30, 12);

// Longer than any cap, with no line break, so each one is cut to the last code point its cap allows.
const OVERSIZE = "a".repeat(4 * Math.max(...HOME_FILES.map((spec) => spec.maxTokens)));

export type Place = NonNullable<PromptInput["place"]>;

/** The scripts a computer's name is filled in at its fullest: a digit, Chinese, an emoji and Cyrillic weigh the most per character, Latin the least. */
const NAME_SCRIPTS: readonly string[] = ["9", "健", "🦔", "ж", "a"];

/** The most hosts a person has linked at once, Macs and browsers together (the client protocol, rule 79). */
const HOSTS = 8;

/** The settings line's size in estimated tokens with these Macs and browsers. */
function settingsTokens(chrome: PromptChrome | undefined, macs?: PromptMacs): number {
  const settings = promptParts({ index: "", now: LONGEST_DAY, ...(chrome === undefined ? {} : { chrome }), ...withMacs(macs) }).find(
    (part) => part.name === "settings",
  );
  return estimateTokens(settings?.text ?? "");
}

const largestChromes = new Map<number, PromptChrome>();

/** The candidate whose size is the greatest. */
function biggest<T>(candidates: readonly T[], size: (candidate: T) => number): T | undefined {
  return candidates.reduce<{ at: T; size: number } | undefined>((best, at) => {
    const each = size(at);
    return best === undefined || each > best.size ? { at, size: each } : best;
  }, undefined)?.at;
}

/**
 * The paired browsers at the most they add to the settings line when `room` of them can be paired, as a live turn gets the line: in the cloud, or where your
 * Sylo lives on their computer (`only`). Of none to `room`, all offline (the longer word), the set of names that makes the line longest. Each name gets a
 * share of 72 tokens, so the most is not always the longest names or the most browsers: every count and every length of name in every script is tried in
 * both places, and the longest line is kept.
 */
export function largestChrome(room: number): PromptChrome {
  const cap = Math.max(0, Math.min(room, HOSTS));
  if (!largestChromes.has(cap)) {
    const names = NAME_SCRIPTS.flatMap((unit) => Array.from({ length: 40 }, (_, at) => unit.repeat(at + 1)));
    const browsers = [
      [],
      ...names.flatMap((name) =>
        Array.from({ length: cap }, (_, at) => Array.from({ length: at + 1 }, (__, each) => ({ name: `${each}${name.slice(1)}`, online: false }))),
      ),
    ];
    const sets: PromptChrome[] = browsers.flatMap((each) => [{ browsers: Object.freeze(each) }, { browsers: Object.freeze(each), only: true as const }]);
    largestChromes.set(cap, biggest(sets, (chrome) => settingsTokens(chrome)) ?? { browsers: [] });
  }
  return largestChromes.get(cap) ?? { browsers: [] };
}

/** The browsers a person with no Mac pairs at the most: all 8 hosts. */
export const LARGEST_CHROME: PromptChrome = Object.freeze(largestChrome(HOSTS));

/**
 * The Macs of a person who has linked one, at the most the settings line holds with their browsers: Macs and browsers are one 8 hosts, so the
 * mix is whichever of 1 to 7 Macs, online or offline for a while, with the browsers that fill the rest makes the line longest (`WITH_A_MAC`).
 */
function largestMacs(): PromptMacs {
  const minute = 60_000;
  const away = [0, 1, 59, 60, 61, 119, 47 * 60, 48 * 60, 999 * 24 * 60].map((minutes) => minutes * minute);
  // One Mac online is named, in any script and at any length: its name shares the names' tokens with the browsers' (`macsText`).
  const names = NAME_SCRIPTS.flatMap((unit) => Array.from({ length: 40 }, (_, at) => unit.repeat(at + 1)));
  const mixes: PromptMacs[] = Array.from({ length: HOSTS - 1 }, (_, at) => at + 1).flatMap((linked) => [
    { linked, online: linked, obsidian: true as const },
    { linked, online: 0 },
    ...away.map((offlineFor) => ({ linked, online: 0, offlineFor })),
    ...names.map((name) => ({ linked, online: 1, name, obsidian: true as const })),
  ]);
  return biggest(mixes, (macs) => settingsTokens(largestChrome(HOSTS - macs.linked), macs)) ?? { linked: 1, online: 1, obsidian: true };
}

/** What the prompt says of the person's Macs in each measure: for a new person, and at its longest. */
export interface MacsMeasured {
  readonly fresh: PromptMacs;
  readonly largest: PromptMacs;
}

/**
 * A person who has linked a Mac, whose command index has `sylo mac`: one Mac online, and at the longest the line gets, several of them online
 * ("2 of their Macs are online: sylo mac use chooses one.", 19.2 estimated tokens), which is longer than any offline line ("Their Macs are
 * offline (last seen 59 minutes ago).", 18.8), with as many browsers beside them as the 8 hosts leave room for (`largestMacs`).
 */
export const WITH_A_MAC: MacsMeasured = Object.freeze({ fresh: { linked: 1, online: 1, obsidian: true as const }, largest: largestMacs() });

/**
 * The setting for what your Sylo keeps at the most it adds to a prompt: remembering off, and eight left-out topics of 128 bytes together
 * (the client protocol, rule 156), in digits, which weigh a whole token a byte as every character outside ASCII does at most.
 */
export const LARGEST_KEEPING: PromptKeeping = Object.freeze({
  remember: false,
  leaveOut: Object.freeze(Array.from({ length: 8 }, (_, at) => `${at + 1}`.repeat(16))),
});

/** The autonomy level at the most its line adds to a prompt: whichever of the lines is longest (the client protocol, rule 222). */
export const LARGEST_AUTONOMY: PromptAutonomy = Object.freeze({ level: "transcendence" });

/**
 * The guided start's note at its longest: of the states that still ask something (rule 296), the pair whose words are longest. It is in the
 * conversation's prompt only.
 */
export const LARGEST_ONBOARDING: PromptOnboarding = Object.freeze(
  onboardingEmailStates
    .flatMap((email) => onboardingImportStates.map((imported) => ({ email, import: imported })))
    .filter((each) => onboardingNote(each) !== undefined)
    .reduce((one, other) => ((onboardingNote(other)?.length ?? 0) > (onboardingNote(one)?.length ?? 0) ? other : one)),
);

/**
 * A new person's prompt: the seed home files, no settings and no task going, which the conversation's prompt says, with the browsers' line every conversation
 * turn carries, none of theirs paired.
 */
export function newPersonInput(index: string, place: Place = "conversation", macs?: PromptMacs): PromptInput {
  return { place, index, now: LONGEST_DAY, tasks: [], ...(place === "conversation" ? { chrome: { browsers: [] } } : {}), ...withMacs(macs) };
}

/**
 * The largest prompt a person's data can make: every home file, their name and your Sylo's past its cap, the longest time zone, their setting
 * for what your Sylo keeps at its cap, and in the conversation,
 * every task that can go at once, each title past its cap and waiting.
 */
export function largestInput(index: string, place: Place = "conversation", macs?: PromptMacs, language?: string): PromptInput {
  const home: HomeFiles = Object.fromEntries(HOME_FILES.map((spec) => [spec.key, OVERSIZE]));
  // Digits weigh a whole token each, so each title fills its cap exactly.
  const tasks: PromptTask[] = Array.from({ length: MAX_PROMPT_TASKS }, (_, at) => ({
    id: `${at}`.padStart(8, "f"),
    title: "9".repeat(200),
    site: "9".repeat(200),
    step: "9".repeat(200),
    waiting: true,
    waitsFor: "tap",
    // The list names the browser a browser task works in, in their Chrome with the name of the one of theirs it was asked for in at its cap.
    browser: "chrome",
    on: "9".repeat(40),
  }));
  return {
    place,
    index,
    home,
    // Digits here too, so each name fills its cap exactly, never a fraction of a token short of the most a name can take.
    settings: { name: "9".repeat(200), timeZone: LONGEST_ZONE, ...(language === undefined ? {} : { language }) },
    syloName: "9".repeat(200),
    keeping: LARGEST_KEEPING,
    autonomy: LARGEST_AUTONOMY,
    // The paired browsers and the guided start are the conversation's alone: a task's prompt is built without them.
    ...(place === "conversation" ? { chrome: largestChrome(HOSTS - (macs?.linked ?? 0)), onboarding: LARGEST_ONBOARDING } : {}),
    now: LONGEST_DAY,
    // Past the most a list names, one of another chat: it adds the line that counts them.
    tasks: [...tasks, { id: "", title: "", waiting: false, elsewhere: true }],
    // A background task's prompt has no Lately.
    ...(place === "conversation" ? { slots: { lately: OVERSIZE } } : {}),
    ...withMacs(macs),
  };
}

/** The scripts the slots are filled in at their fullest: digits, emoji and Chinese weigh the most per character, Latin letters the least. */
const SLOT_SCRIPTS: readonly string[] = ["7", "🦔", "健", "ж", "a"];

/** `unit` as many times as a brief line holds it. */
function longestLine(unit: string): string {
  let text = unit;
  for (;;) {
    try {
      checkedBriefText(text + unit);
    } catch {
      return text;
    }
    text += unit;
  }
}

/** A brief of `unit`: the longest lines, by both authors across the sections, until one more won't fit; then the shortest until none does. */
function fullestBrief(unit: string): string {
  let read: BriefRead = { state: "default" };
  let lines = 0;
  for (const text of [longestLine(unit), unit]) {
    for (;;) {
      const change = briefAdd(read, briefSections[lines % briefSections.length] ?? "identity", text, lines % 2 === 0 ? "sylo" : "you", lines);
      // The instruction section is bounded on its own (`MAX_INSTRUCTIONS`): when it is full the other sections go on filling.
      if (change.outcome === "instructions_full") {
        lines += 1;
        continue;
      }
      if (change.outcome !== "done") {
        break;
      }
      read = { state: "set", brief: change.brief };
      lines += 1;
    }
  }
  return renderBrief(read) ?? "";
}

/**
 * The brief with a full instruction section: as many of the longest lines as `MAX_INSTRUCTIONS` and `MAX_INSTRUCTION_TOKENS` let in, by the person, and every other section filled
 * as far as it goes; in whichever script weighs most. Its tokens in all, and those of the instruction section alone.
 */
export function fullInstructions(): { readonly brief: number; readonly instructions: number } {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: each slot script measured at its fullest brief
  const measured = SLOT_SCRIPTS.map((unit) => {
    let read: BriefRead = { state: "default" };
    for (let at = 0; at < 2 * MAX_INSTRUCTIONS; at += 1) {
      const change = briefAdd(read, "instruction", longestLine(unit), "you", at);
      if (change.outcome === "done") {
        read = { state: "set", brief: change.brief };
      }
    }
    const only = estimateTokens(read.state === "set" ? read.brief.entries.map((entry) => entry.text).join("\n") : "");
    for (let at = 0; at < 4 * briefSections.length; at += 1) {
      const change = briefAdd(read, briefSections[at % briefSections.length] ?? "identity", longestLine(unit), at % 2 === 0 ? "sylo" : "you", 100 + at);
      if (change.outcome === "done") {
        read = { state: "set", brief: change.brief };
      }
    }
    return { brief: estimateTokens(renderBrief(read) ?? ""), instructions: only };
  });
  return { brief: Math.max(...measured.map((each) => each.brief)), instructions: Math.max(...measured.map((each) => each.instructions)) };
}

/**
 * An index of twice as many subjects as it lists, each name the longest a subject has, its notes counted in the longest words the index has
 * for them, and each with a page stating as many kinds of fact as a line names. The renderer lists whole lines while they fit, so longer
 * lines list fewer.
 */
function fullestIndex(unit: string): string {
  const kinds = ["relationship", "availability", "intolerance", "medication", "connection", "birthplace", "occupation", "employer", "language", "religion"];
  const subjects: IndexedSubject[] = Array.from({ length: 2 * INDEX_SUBJECTS }, (_, at) => ({
    name: `${at}`.padStart(2, "0") + unit.repeat(MAX_SUBJECT_NAME - 2),
    kind: noteSubjectKinds[at % noteSubjectKinds.length] ?? "concept",
    holds: [[notesHeld(1), notesHeld(2), notesHeld(MAX_NOTES)].reduce((one, other) => (other.length > one.length ? other : one)), "page", ...kinds],
    // A person's line with its summary at its longest.
    ...(noteSubjectKinds[at % noteSubjectKinds.length] === "person" ? { summary: unit.repeat(INDEX_SUMMARY_POINTS) } : {}),
  }));
  return renderIndex(subjects) ?? "";
}

/** What fills a slot at its fullest, in estimated tokens, with the slot's cap: the most of any script. */
export interface SlotMeasure {
  readonly key: HomeFileKey;
  readonly name: string;
  readonly filler: string;
  readonly tokens: number;
  readonly cap: number;
}

/**
 * The brief in USER.md and the index in MEMORY.md at their fullest, in whichever script weighs most: the prefix counts each slot at its
 * cap, so these must never pass it, in the conversation or a background task, or the prompt would cut them.
 */
export function measureSlots(): SlotMeasure[] {
  const fillers: readonly (readonly [HomeFileKey, string, (unit: string) => string])[] = [
    ["user", "the brief", fullestBrief],
    ["memory", "the index", fullestIndex],
  ];
  return fillers.map(([key, filler, fill]) => {
    const spec = HOME_FILES.find((each) => each.key === key);
    return { key, name: spec?.name ?? key, filler, tokens: Math.max(...SLOT_SCRIPTS.map((unit) => estimateTokens(fill(unit)))), cap: spec?.maxTokens ?? 0 };
  });
}

/**
 * Writes the prefix's size by part, for a new person and at its largest, given the deployment's command index and tools: the conversation's,
 * then a background task's, then what fills the home files' slots at its fullest. `macs` goes with an index that has `sylo mac`. Returns the
 * exit code: 1 when either largest prefix is over the limit, or a slot's filler is over its cap.
 */
export function reportPrefix(
  index: string,
  tools: readonly ToolDefinition[],
  write: (line: string) => void,
  macs?: MacsMeasured,
  browserIndex?: string,
): number {
  const largest: number[] = [];
  const places: readonly Place[] = browserIndex === undefined ? ["conversation", "task"] : ["conversation", "task", "browser"];
  for (const place of places) {
    const [fresh, most] =
      place === "browser"
        ? measurePlace(browserIndex ?? index, tools, place, undefined, LONGEST_LANGUAGE)
        : measurePlace(index, tools, place, macs, LONGEST_LANGUAGE);
    for (const line of formatMeasures(fresh, most, place)) {
      write(line);
    }
    largest.push(most.tokens);
  }
  const slots = measureSlots();
  for (const slot of slots) {
    write(`${slot.name} filled by ${slot.filler} at its fullest: ${slot.tokens} of its ${slot.cap} tokens.`);
  }
  const over = slots.filter((slot) => slot.tokens > slot.cap);
  for (const slot of over) {
    write(`Over the cap: ${slot.filler} would be cut in ${slot.name}.`);
  }
  // The lab case: a full instruction section beside the other sections and a full index. The prefix counts each slot at its cap, so the case holds when the full brief fits its slot
  // and the instruction section keeps to its own 400, which `MEMORY.md`'s share never yields to (its `fitTokens` cut).
  const full = fullInstructions();
  const userCap = HOME_FILES.find((each) => each.key === "user")?.maxTokens ?? 0;
  write(
    `Standing instructions at their fullest: ${full.instructions} of ${MAX_INSTRUCTION_TOKENS} tokens (about ${MAX_INSTRUCTIONS} lines); the brief with them ${full.brief} of its ${userCap}.`,
  );
  const instructionsOver = full.instructions > MAX_INSTRUCTION_TOKENS || full.brief > userCap;
  if (instructionsOver) {
    write("Over the cap: a full instruction section would push the brief out of its slot or the lab prefix over its limit.");
  }
  const tokens = Math.max(...largest);
  if (tokens > PREFIX_LIMIT) {
    write(`Over the limit: the largest prefix is ${tokens} tokens, ${tokens - PREFIX_LIMIT} more than ${PREFIX_LIMIT}.`);
    return 1;
  }
  write(`Within the limit: ${PREFIX_LIMIT - tokens} tokens to spare at the largest.`);
  return over.length > 0 || instructionsOver ? 1 : 0;
}

/**
 * The Uncensored chat's prefix against the limit: the conversation's largest prefix built for an Uncensored side chat (`uncensored: true`, so with the one swapped line and without
 * the lines that serve only the main thread). A side chat's turns are conversation turns: it starts no background task and no browser task, which are the places no
 * Uncensored prompt is built for. Returns 1 when over, else 0.
 */
export function reportUncensoredPrefix(index: string, tools: readonly ToolDefinition[], write: (line: string) => void, macs?: MacsMeasured): number {
  const input: PromptInput = { ...largestInput(index, "conversation", macs?.largest, LONGEST_LANGUAGE), uncensored: true };
  const tokens = Math.max(...largestNotes("conversation").map((notes) => measurePrefix(input, tools, { wrapUp: true, ...notes }).tokens));
  if (tokens > PREFIX_LIMIT) {
    write(`Uncensored chat over the limit: the largest prefix is ${tokens} tokens, ${tokens - PREFIX_LIMIT} more than ${PREFIX_LIMIT}.`);
    return 1;
  }
  write(`Uncensored chat within the limit: ${PREFIX_LIMIT - tokens} tokens to spare at the largest (the swap adds ${uncensoredSwapTokens()}).`);
  return 0;
}

/** A typical task's first message, and the largest: title and brief past their caps. */
const TYPICAL_TASK = { title: "Finding flights to Lisbon", brief: "Direct flights from London to Lisbon on 14 November, mornings, under 200 euros." };
const LARGEST_TASK = { title: OVERSIZE, brief: OVERSIZE };

/** The greeting's facts at their longest: several accounts and an import of notes, each said as a rounded count. */
export const LARGEST_GREETING: GreetingFacts = Object.freeze({ accounts: 12, notes: 2000, imported: 2000 });

/** The prefix in `place` for a new person, and at its largest. */
export function measurePlace(
  index: string,
  tools: readonly ToolDefinition[],
  place: Place,
  macs?: MacsMeasured,
  language?: string,
): [PrefixMeasure, PrefixMeasure] {
  const typical = place === "conversation" ? {} : { task: TYPICAL_TASK };
  const most = measureLargestCalls(index, tools, place, macs, language);
  return [
    measurePrefix(newPersonInput(index, place, macs?.fresh), tools, { wrapUp: false, ...typical }),
    most.reduce((one, other) => (other.tokens > one.tokens ? other : one)),
  ];
}

/** The prefix of each way the largest call of `place` can come, with the longest notes that way carries. */
export function measureLargestCalls(index: string, tools: readonly ToolDefinition[], place: Place, macs?: MacsMeasured, language?: string): PrefixMeasure[] {
  const input = largestInput(index, place, macs?.largest, language);
  return largestNotes(place).map((notes) => measurePrefix(input, tools, { wrapUp: true, ...notes }));
}

/**
 * What the largest call of `place` carries after its prompt, as each way a call can come: a task's longest first message, a greeting turn's instruction (rule 216), and a
 * reaction turn's nudge in place of the wrap-up note it never gets. The loop sends no other nudge, claim or hand-off note, so none is counted here.
 */
function largestNotes(place: Place): Partial<PrefixOptions>[] {
  if (place !== "conversation") {
    return [{ task: LARGEST_TASK }];
  }
  const [hands, none] = [true, false].map((handsOn) => reactionNudgeNote(OVERSIZE, handsOn));
  const longest = (hands?.length ?? 0) >= (none?.length ?? 0) ? (hands ?? "") : (none ?? "");
  return [{}, { greeting: greetingNote(LARGEST_GREETING) }, { wrapUp: false, nudge: longest }];
}

const TITLES: Readonly<Record<Place, string>> = Object.freeze({ conversation: "the conversation", task: "a background task", browser: "a browser task" });

/** A table of both measures by part, in prompt order. */
export function formatMeasures(fresh: PrefixMeasure, largest: PrefixMeasure, place: Place = "conversation", limit = PREFIX_LIMIT): string[] {
  const names = [...new Set([...largest.parts, ...fresh.parts].map((part) => part.name))];
  const order = largest.parts.map((part) => part.name);
  names.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  const cell = (measure: PrefixMeasure, name: string): string => String(measure.parts.find((part) => part.name === name)?.tokens ?? "-");
  const row = (name: string, a: string, b: string): string => `${name.padEnd(14)}${a.padStart(12)}${b.padStart(10)}`;
  return [
    `Prompt prefix of ${TITLES[place]}, estimated tokens (system prompt, tools and chat template)`,
    row("part", "new person", "largest"),
    ...names.map((name) => row(name, cell(fresh, name), cell(largest, name))),
    row("total", String(fresh.tokens), String(largest.tokens)),
    `Limit: ${limit}.`,
  ];
}
