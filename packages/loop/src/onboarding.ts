// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
// The guided start in the conversation (the client protocol, rules 284 to 296): where it stands for a person, the beats the server says in
// your Sylo's voice, and the marker a host keeps. The marker holds no words, only the two steps' states, the beats still owed and a count that
// keeps a restarted start's messages apart, so it lives in the host's own storage, outside what it seals, and is the same for every device.
import type { OnboardingEmailState, OnboardingImportState, OnboardingPlaceState, OnboardingStep } from "@sylo/protocol/client/frames";
import { type OnboardingWords, onboardingWords } from "./onboarding-words.ts";
import type { KeptValues } from "./reaction-turns.ts";
import type { SourceStatus } from "./sources.ts";

/** One of the server's fixed messages (rule 287), by the number the spec's table gives it. */
export type Beat = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;

/** Where a person's guided start stands: each step's state, the beats the server owes and hasn't committed, and which start this is. */
export interface OnboardingMark {
  readonly email: OnboardingEmailState;
  readonly import: OnboardingImportState;
  /** Where the place step stands (capability `opening_place`, lab only); undefined for a start that asks nothing of the place: a marker written before it, or a start no lab connection opened. */
  readonly place?: OnboardingPlaceState;
  /** The beats owed, in the order they are said. */
  readonly owed: readonly Beat[];
  /** 1 for the first start, and one more each time a start is begun again; it keeps a start's message ids apart from the one before. */
  readonly epoch: number;
  /**
   * The import the start's card led to (rule 297): the id of its run, and once it ended how many memories it brought in, out of how many lines
   * or facts it held, the ones kept already included, and whether its reading failed (a model that erred or ran out of time) or was stopped before it finished its first part.
   */
  readonly brought?: Brought;
}

/** An import the guided start led to, as its beats tell it. */
export interface Brought {
  readonly run: string;
  readonly count?: number;
  readonly read?: number;
  readonly failed?: true;
  /** Its reading was stopped before it finished its first part, and did not fail (the person's stop): beat 9 says so, never that nothing about them was found. */
  readonly stopped?: true;
  /** The import's source, an id: Sylo's end message names it (client protocol, change `import_status`). Absent for a task's lines, which have none. */
  readonly source?: string;
}

/** What a skip came to (rule 290): the step is skipped now, or why it wasn't. */
export type OnboardingSkip = "done" | "settled" | "no_onboarding";

export interface OnboardingMarker {
  /** Where it stands; undefined for a person who has no guided start. */
  mark(): OnboardingMark | undefined;
  /**
   * The opening begins (rule 286): both steps open and beats 1 to 3 owed. A start under way, or one that ended, is begun again only by `restart`. `place`: the start also
   * asks where the person is based, after the import step.
   */
  begin(place?: boolean): boolean;
  /** Starts over, from no marker at all, with a new epoch (the staging reset). */
  restart(place?: boolean): void;
  /** An account was connected (rule 288): `email` `asked` becomes `checked` and beats 4 and 6 are owed. False when it moved nothing. */
  connected(): boolean;
  /** The person skips `step` (rule 290). */
  skip(step: OnboardingStep): OnboardingSkip;
  /** The person told their place while the place step is asked: the step is set, and beat 11 is owed. False when it moved nothing. */
  placeSet(): boolean;
  /** An import began as a task while the import step is asked (rule 302): the step is done, and beat 8 is owed. False when it moved nothing. */
  importStarted(run: string): boolean;
  /**
   * The import `run` ended having held `read` lines or facts (those kept already too) and brought in `count` memories (rule 302), its reading
   * `failed` or not: beat 9 is owed, if it is the import the start led to. An import that brought in none leaves the step `asked` again (rule
   * 288), its card open to try once more. `source` is the import's source, which beat 9 names; `stopped`, that its reading was stopped before it finished its first part.
   */
  importEnded(run: string, count: number, read: number, failed?: boolean, source?: string, stopped?: boolean): boolean;
  /** How many memories the start's import brought in, out of how many lines, whether its reading failed, and the run, once known. */
  brought(): Brought | undefined;
  /** The first beat owed, if any. */
  next(): Beat | undefined;
  /**
   * The beat `beat` was committed: no longer owed, and the step it asks becomes `asked` (rule 287). Of the start `epoch` names: a start begun
   * again meanwhile does not take a beat said under the one before.
   */
  committed(beat: Beat, epoch: number): void;
  /** Forgets the marker altogether. */
  clear(): void;
}

const ONBOARDING_KEY = "onboarding";
const EMAIL: readonly OnboardingEmailState[] = ["open", "asked", "connected", "checked", "skipped"];
const IMPORT: readonly OnboardingImportState[] = ["open", "asked", "imported", "skipped"];
const PLACE: readonly OnboardingPlaceState[] = ["open", "asked", "set", "skipped"];
const BEATS: readonly Beat[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** The provider whose account is the one `Connect("email")` connects (rule 288): any other account moves nothing of the guided start. */
export const EMAIL_PROVIDER = "gmail";

/** The marker over a host's kept values: one small value under one name, read and written whole. */
export function keptOnboarding(kept: KeptValues): OnboardingMarker {
  const read = (): OnboardingMark | undefined => markOf(kept.get(ONBOARDING_KEY));
  const write = (mark: OnboardingMark): void => kept.put(ONBOARDING_KEY, markValue(mark));
  /** The beat that asks the place is owed after the import step's own beat, once, while the step is still open. */
  const withPlace = (mark: OnboardingMark, owed: readonly Beat[]): readonly Beat[] => (mark.place === "open" && !owed.includes(10) ? [...owed, 10] : owed);
  return {
    mark: read,
    begin: (place = false) => {
      const mark = read();
      if (mark !== undefined) {
        return false;
      }
      write({ email: "open", import: "open", ...(place ? { place: "open" as const } : {}), owed: [1, 2, 3], epoch: epochAfter(kept, undefined) });
      return true;
    },
    restart: (place = false) => {
      write({ email: "open", import: "open", ...(place ? { place: "open" as const } : {}), owed: [1, 2, 3], epoch: epochAfter(kept, read()?.epoch) });
    },
    connected: () => {
      const mark = read();
      if (mark === undefined || mark.email !== "asked") {
        return false;
      }
      write({ ...mark, email: "checked", owed: [...mark.owed, 4, 6] });
      return true;
    },
    skip: (step) => {
      const mark = read();
      if (mark === undefined) {
        return "no_onboarding";
      }
      if (step === "email" && mark.email === "asked") {
        write({ ...mark, email: "skipped", owed: [...mark.owed, 5, 6] });
        return "done";
      }
      if (step === "import" && mark.import === "asked") {
        write({ ...mark, import: "skipped", owed: withPlace(mark, [...mark.owed, 7]) });
        return "done";
      }
      if (step === "place" && mark.place === "asked") {
        write({ ...mark, place: "skipped", owed: [...mark.owed, 12] });
        return "done";
      }
      return "settled";
    },
    placeSet: () => {
      const mark = read();
      if (mark === undefined || mark.place !== "asked") {
        return false;
      }
      write({ ...mark, place: "set", owed: [...mark.owed, 11] });
      return true;
    },
    importStarted: (run) => {
      const mark = read();
      if (mark === undefined || mark.import !== "asked") {
        return false;
      }
      write({ ...mark, import: "imported", owed: [...mark.owed, 8], brought: { run } });
      return true;
    },
    importEnded: (run, count, lines, failed = false, source, stopped = false) => {
      const mark = read();
      if (mark?.brought?.run !== run || mark.brought.count !== undefined) {
        return false;
      }
      // why back to asked: a step that brought nothing in is not done, and the card in the thread works again (a later start, rule 288)
      write({
        ...mark,
        ...(count === 0 ? { import: "asked" as const } : {}),
        owed: withPlace(mark, [...mark.owed, 9]),
        brought: {
          run,
          count,
          read: lines,
          ...(failed ? { failed: true as const } : {}),
          ...(stopped && !failed ? { stopped: true as const } : {}),
          ...(source === undefined ? {} : { source }),
        },
      });
      return true;
    },
    brought: () => read()?.brought,
    next: () => read()?.owed[0],
    committed: (beat, epoch) => {
      const mark = read();
      if (mark === undefined || mark.epoch !== epoch || mark.owed[0] !== beat) {
        return;
      }
      const owed = mark.owed.slice(1);
      write({
        ...mark,
        owed,
        ...(beat === 3 ? { email: "asked" as const } : {}),
        ...(beat === 6 ? { import: "asked" as const } : {}),
        ...(beat === 10 ? { place: "asked" as const } : {}),
      });
    },
    clear: () => kept.put(ONBOARDING_KEY, undefined),
  };
}

/**
 * A mark as kept: its states, the beats owed and the epoch, then the import's run (its id, count, lines read, how it ended: `true` failed, `"stopped"` stopped before
 * it finished its first part, else null, and its source), then the place state. The place trails the run (null when there is none), so a marker
 * written before it (4 or 5 elements) still reads, as a start with no place step.
 */
function markValue(mark: OnboardingMark): unknown[] {
  const base: unknown[] = [mark.email, mark.import, [...mark.owed], mark.epoch];
  const { brought } = mark;
  const run =
    brought === undefined
      ? null
      : [brought.run, brought.count ?? null, brought.read ?? null, endValue(brought), ...(brought.source === undefined ? [] : [brought.source])];
  if (mark.place !== undefined) {
    return [...base, run, mark.place];
  }
  return run === null ? base : [...base, run];
}

/** How a run ended, as kept: `true` failed, `"stopped"` stopped before it finished its first part, null for any other end. */
function endValue(brought: Brought): true | "stopped" | null {
  if (brought.failed === true) {
    return true;
  }
  return brought.stopped === true ? "stopped" : null;
}

/** A kept end as the run's: anything but `true` or `"stopped"` is no word on how it ended. */
function endOf(value: unknown): Pick<Brought, "failed" | "stopped"> {
  if (value === true) {
    return { failed: true };
  }
  return value === "stopped" ? { stopped: true } : {};
}

// A cleared marker leaves the epoch it had in a second value, so the next start's message ids never repeat an earlier start's.
const EPOCH_KEY = "onboardingEpoch";
function epochAfter(kept: KeptValues, current: number | undefined): number {
  const seen = kept.get(EPOCH_KEY);
  const last = typeof seen === "number" && Number.isSafeInteger(seen) && seen >= 1 ? seen : 0;
  const next = Math.max(last, current ?? 0) + 1;
  kept.put(EPOCH_KEY, next);
  return next;
}

/** A kept value as a mark; one this version doesn't write is read as no guided start, so nothing unreadable ever speaks. */
function markOf(value: unknown): OnboardingMark | undefined {
  if (!Array.isArray(value) || value.length < 4 || value.length > 6) {
    return undefined;
  }
  const [email, step, owed, epoch, brought, place] = value;
  const knownEmail = EMAIL.find((each) => each === email);
  const knownImport = IMPORT.find((each) => each === step);
  if (knownEmail === undefined || knownImport === undefined || !Array.isArray(owed) || typeof epoch !== "number" || !Number.isSafeInteger(epoch) || epoch < 1) {
    return undefined;
  }
  const knownPlace = place === undefined ? undefined : PLACE.find((each) => each === place);
  if (place !== undefined && knownPlace === undefined) {
    return undefined;
  }
  const beats = owed.flatMap((each) => BEATS.filter((beat) => beat === each));
  return beats.length === owed.length
    ? { email: knownEmail, import: knownImport, ...(knownPlace === undefined ? {} : { place: knownPlace }), owed: beats, epoch, ...broughtOf(brought) }
    : undefined;
}

/** The import a start led to, as kept: its run's id and, once it ended, its count; what isn't both is read as none. */
function broughtOf(value: unknown): Pick<OnboardingMark, "brought"> {
  if (!Array.isArray(value) || typeof value[0] !== "string" || value[0] === "") {
    return {};
  }
  const count: unknown = value[1];
  const lines: unknown = value[2];
  const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
  if (!whole(count)) {
    return { brought: { run: value[0] } };
  }
  const source: unknown = value[4];
  return {
    brought: {
      run: value[0],
      count,
      ...(whole(lines) ? { read: lines } : {}),
      ...endOf(value[3]),
      ...(typeof source === "string" && source !== "" ? { source } : {}),
    },
  };
}

const CARD_EMAIL = '```sylo-ui\nroot = Stack([c])\nc = Connect("email")\n```';
const CARD_IMPORT = "```sylo-ui\nroot = Stack([c])\nc = Import()\n```";
const CARD_PLACE = "```sylo-ui\nroot = Stack([c])\nc = PlaceAsk()\n```";
// its own block, so a device without `permission_ask` still draws the place card
const CARD_NOTIFY = '```sylo-ui\nroot = Stack([c])\nc = PermissionAsk("notifications")\n```';

/** What a beat's words may use: your Sylo's name, what it calls the person, and for the import's beats the import itself. */
export interface BeatNames {
  readonly name: string | undefined;
  readonly person: string | undefined;
  readonly brought?: Brought;
  /** The subjects the import's notes were filed under, if the filing that just ended told them (rule 302). */
  readonly filedUnder?: readonly string[];
  /** What the import came to, said as every import's ending is (`importEndText`), where the object still holds it: beat 9 is that and its tail. */
  readonly said?: string;
  /** True: the place step follows the import's end, so beats 7 and 9 leave out the question every beat that ends the opening ends on; beats 11 and 12 say it. */
  readonly placeFollows?: boolean;
  /** The primary language of the person's app (`ko`, `es`), where one is held (lab only): the words are then said in it, and in English when it has none. */
  readonly language?: string | undefined;
}

const PLATE = "What's first on your plate?";
const MOST_NAMED = 3;
const MAX_NAME = 40;

function openInTasks(run: string | undefined, label: string): string {
  return run === undefined ? "" : `\n\n\`\`\`sylo-ui\nroot = Stack([c])\nc = Buttons([Button("${label}", @Open("thing:${run}"))])\n\`\`\``;
}

/** A name as plain words: no dot (so no address the app would turn into a link) and no run of digits (so no number it would turn into a call). */
function plainName(name: string): string {
  const plain = Array.from(name)
    .filter((char) => /[\p{L}\p{N} ,'&-]/u.test(char))
    .slice(0, MAX_NAME)
    .join("")
    .trim();
  return /\d{3}/u.test(plain) ? "" : plain;
}

/**
 * What an import came to, as the one message Sylo says when any import ends (done or failed), whether or not it is the guided start's: `phase` and, for a repeat, the state line the screens read.
 * Fixed copy; nothing the person brought in reaches it, and no number: a count written into a message could not follow a later import or a delete,
 * so the live card beside the message carries it.
 */
export interface ImportEnd {
  readonly phase: SourceStatus["phase"];
  readonly line?: string | undefined;
}

/** How an import ended, as its stored status says it: the one place the end message reads the phase and the line from. */
export function importEndOfStatus(status: SourceStatus): ImportEnd {
  return { phase: status.phase, line: status.line };
}

/** What an import that kept `kept` of the `read` lines it was given, or failed, came to, where there is no source to read it from (a task's lines). */
export function importEndOfLines(kept: number, read: number, failed: boolean): ImportEnd {
  // What came in is said first: a reading that failed after it kept some facts did bring them in.
  if (kept > 0) {
    return { phase: "brought" };
  }
  if (failed) {
    return { phase: "failed" };
  }
  return { phase: read > 0 ? "already_there" : "not_about_you" };
}

/**
 * Sylo's words when an import ended, undefined for one that did not end done or failed (the record has Carry on for those). A repeat says the line its screens say
 * (`importStatus`), the rest are Sylo's own.
 */
export function importEndText(end: ImportEnd, language?: string): string | undefined {
  const words = onboardingWords(language)?.end[end.phase];
  if (words !== undefined) {
    return words;
  }
  switch (end.phase) {
    case "failed":
      return "I couldn't read that just now. You can try it again from Mepedia.";
    case "brought":
      return "All done! Your memories are in your Mepedia.";
    case "nothing_new":
    case "in_forgotten":
      return end.line;
    case "already_there":
    case "none_kept":
      return "Everything in that was in your Mepedia already, so there was nothing new to add.";
    case "not_about_you":
      return "I couldn't find anything about you in that, so nothing was added to your Mepedia.";
    default:
      return undefined;
  }
}

const STOPPED_UNREAD = "I stopped before finishing that, so nothing was added. You can try it again from Mepedia.";

/**
 * Beat 9: what the import came to (`importEndText`) and, when the filing told them, a few of the names it filed under (rule 302), then the question every beat ends on.
 * Where the object holds no words (a restart lost them, or the import was stopped, which has no end message of its own), they are made from the count (which also decides
 * whether the names are said), the lines read, and whether it failed or was stopped before it finished its first part.
 */
function doneText(
  brought: Brought | undefined,
  under: readonly string[],
  said: string | undefined,
  language: string | undefined,
  placeFollows: boolean,
): string {
  const count = brought?.count ?? 0;
  const read = brought?.read ?? 0;
  const failed = brought?.failed === true;
  // The names come from the import's own words by way of a model: only plain letters and marks pass, so no block, link or mark-up rides in.
  const plain = under.map(plainName).filter((name) => name !== "");
  const first = plain.slice(0, MOST_NAMED);
  const more = plain.length - first.length;
  const words = onboardingWords(language);
  const filed = words?.filed ?? ((each: readonly string[], rest: number) => ` I filed them under ${each.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}.`);
  const names = first.length === 0 || count === 0 ? "" : filed(first, more);
  // Stopped with nothing read: nothing was looked at, so "nothing about you" would be untrue.
  const unread = count === 0 && read === 0 && !failed && brought?.stopped === true;
  const text = said ?? (unread ? (words?.stoppedUnread ?? STOPPED_UNREAD) : importEndText(importEndOfLines(count, read, failed), language)) ?? "";
  return placeFollows ? `${text}${names}` : `${text}${names} ${words?.plate ?? PLATE}`;
}

/**
 * A beat's words (rule 287), as your Sylo's message: the server's fixed copy, with its block where it has one. `name` is your Sylo's name, and
 * `person` what it calls the person, when it knows.
 */
export function beatText(beat: Beat, names: BeatNames): string {
  const words = onboardingWords(names.language);
  const name = names.name === undefined || names.name === "" ? (words?.unnamed ?? "Sylo") : names.name;
  const person = names.person === undefined || names.person === "" ? undefined : names.person;
  return words === undefined ? englishBeat(beat, names, name, person) : translatedBeat(beat, names, words, name, person);
}

function englishBeat(beat: Beat, names: BeatNames, name: string, person: string | undefined): string {
  const hello = person === undefined ? "Nice to meet you" : `Nice to meet you, ${person}`;
  switch (beat) {
    case 1:
      return `${hello}. I'm ${name}, and I'm here to take care of everything.`;
    case 2:
      return "The easiest way to start is to connect your email. I'll tell you about the mails that matter, like a bill that's due or a flight that changed, and keep the rest quiet.";
    case 3:
      return `Don't worry, I never send anything unless you ask me to.\n\n${CARD_EMAIL}`;
    case 4:
      return "You're connected, thank you! Your inbox stays quiet unless something needs you, like a reply, a bill or a trip. You can change what I tell you about in Your Sylo, under Routines.";
    case 5:
      return "No problem, you can connect it anytime. Just ask me.";
    case 6:
      return `It also helps if I know a bit about you. If you already use other AI apps, you can bring over what they remember about you.\n\n${CARD_IMPORT}`;
    case 7:
      return `No worries, you can do it later from Mepedia.${names.placeFollows === true ? "" : ` ${PLATE}`}`;
    case 8:
      return `Great, I'm adding these to your Mepedia now. You can follow along in Tasks.${openInTasks(names.brought?.run, "Open in Tasks")}`;
    case 9:
      return doneText(names.brought, names.filedUnder ?? [], names.said, undefined, names.placeFollows === true);
    case 10:
      return `One more thing: where are you based? I use it for local answers, like the weather in your morning plan, places nearby and your time zone. You can also turn on notifications, so I can tell you when something needs you. Both are optional, and you can change them later in Settings.\n\n${CARD_PLACE}\n\n${CARD_NOTIFY}`;
    case 11:
      return `Thanks! Every morning at 7:30 I'll send you a plan for your day, and through the day a short heads-up when something needs you. You can change both in Your Sylo, under Routines. ${PLATE}`;
    case 12:
      return `No problem, you can tell me anytime. ${PLATE}`;
    default:
      throw new Error("a beat of no number");
  }
}

/** The same beats in a language the app has words for (`onboarding-words.ts`): the cards and their blocks are the English ones' own. */
function translatedBeat(beat: Beat, names: BeatNames, words: OnboardingWords, name: string, person: string | undefined): string {
  switch (beat) {
    case 1:
      return words.hello(name, person);
    case 2:
      return words.beat2;
    case 3:
      return `${words.beat3}\n\n${CARD_EMAIL}`;
    case 4:
      return words.beat4;
    case 5:
      return words.beat5;
    case 6:
      return `${words.beat6}\n\n${CARD_IMPORT}`;
    case 7:
      return names.placeFollows === true ? words.beat7 : `${words.beat7} ${words.plate}`;
    case 8:
      return `${words.beat8}${openInTasks(names.brought?.run, words.openInTasks)}`;
    case 9:
      return doneText(names.brought, names.filedUnder ?? [], names.said, names.language, names.placeFollows === true);
    case 10:
      return `${words.beat10}\n\n${CARD_PLACE}\n\n${CARD_NOTIFY}`;
    case 11:
      return `${words.beat11} ${words.plate}`;
    case 12:
      return `${words.beat12} ${words.plate}`;
    default:
      throw new Error("a beat of no number");
  }
}

/** What the prompt of a turn says of the guided start (rule 289): the two steps' states, and nothing of the person's. */
export interface PromptOnboarding {
  readonly email: OnboardingEmailState;
  readonly import: OnboardingImportState;
}

/** The prompt's lines for a guided start that still asks something, or undefined when no card is waiting on the person. */
export function onboardingNote(onboarding: PromptOnboarding | undefined): string | undefined {
  if (onboarding === undefined || (onboarding.email !== "asked" && onboarding.import !== "asked")) {
    return undefined;
  }
  return [
    `You're getting them started: email is ${onboarding.email}, bringing in memories is ${onboarding.import}.`,
    'When they ask for a step, write its card, never point to an earlier one, exactly as: ```sylo-ui\nroot = Stack([c])\nc = Connect("email")\n``` (or c = Import()).',
    "If they don't want a step, run sylo chat skip --step email or sylo chat skip --step import.",
  ].join(" ");
}

/** What a turn's host gives it of the guided start: what the prompt says, and a skip the person asked for in words (rule 289). */
export interface OnboardingHost {
  /** Where the start stands for the prompt; undefined when no card waits. */
  prompt(): PromptOnboarding | undefined;
  /** Skips `step`, as the person's `onboarding_answer` would (rule 290). */
  skip(step: OnboardingStep): Promise<OnboardingSkip>;
}

/** FNV-1a of a run's id, in base 36: the same run the same tag, across restarts. */
function runTag(run: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < run.length; index += 1) {
    hash = Math.imul(hash ^ run.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/**
 * The id a guided-start beat's message is committed under, so a retry after a restart returns the message and says it once (rule 287). Beats 8 and 9 are
 * an import's, and owed again by a second import after one that brought in nothing (the card works again): theirs carry a tag of the import's
 * `run`, or the second pair would be committed under the first pair's ids, the store would hand back the messages it kept, and nothing would
 * be said. The tag is a hash, so the id stays within a message id's 64 letters, digits, `-` and `_` whatever the run's id is.
 */
export function beatMessageId(epoch: number, beat: number, run?: string): string {
  return run === undefined || (beat !== 8 && beat !== 9) ? `onb${epoch}-${beat}` : `onb${epoch}-${beat}-${runTag(run)}`;
}

/** The id Sylo's message about an import that ended is committed under when no guided start owns it: the run's, so it is said once however often the run ends. */
export function importEndedMessageId(run: string): string {
  return /^[A-Za-z0-9_-]{1,40}$/u.test(run) ? `import-ended-${run}` : `import-ended-${runTag(run)}`;
}
