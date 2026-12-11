/**
 * What the import screen and the page that takes an import out again say, worked out from a source's state: every word, in every
 * state, as plain functions, so each sentence can be read here and checked without a screen.
 *
 *   importPageView(state, name)                          // whether lines can be brought in now, and if not, why
 *   importRunView(run, state, name, { removes, pages })  // an import on its way, stopped part-way, or what became of it
 *   newImportTold().tells(run)                           // whether that is news: each state of an import is felt and said once
 *   pastImports(state.lines, now)                        // the imports there are, read from the lines themselves
 *   removeImportView(state, batch, name, now)            // the page that forgets one import's lines, with its hold
 *   bringProblemWords(problem)                           // why what was pasted or chosen brought nothing in
 *
 * WHAT THESE WORDS MAY SAY, and no more:
 * - Every number of lines that came in, were already kept or were held back is your Sylo's own answer, never a count made here of
 *   what was sent. While a part is on its way it is "on its way"; where an answer never came it is "couldn't confirm".
 * - Every line this device didn't send is accounted for with a number: left out as a heading, cut for length, past the most an import
 *   takes, or not sent because the import stopped.
 * - Nothing is said of where the other app got what it said, or of what that app keeps: this app knows only what was pasted here.
 * - Removing an import is forgetting its notes, so it says what forgetting says (./view): the words leave your Sylo at once, they leave
 *   the stored history kept apart from your Sylo as soon as your Sylo reaches it, backups can hold a copy for a limited time, and
 *   there is no put-back. It never says the notes are gone everywhere, or that the AI model never had them.
 *
 * Every sentence is whole per case (no fragments glued round a number).
 */

import { plural, t } from "@lingui/core/macro";
import { i18n } from "@/i18n";
import { date } from "../../things/time";
import { IMPORT_LINE_TEXT, IMPORT_LINES } from "./import-lines";
import type { NotedHeld, NotedImport, NotedLine, NotedState, NotedStatus } from "./source";
import { cantWords, heldWords, noticeOf } from "./view";

function atStart(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** What forgetting an import's facts says first, whole per case: how many, where they were brought in from, and when. */
function removeLead(Name: string, n: number, from: string | undefined, on: string): string {
  if (from) {
    return plural(n, {
      one: `${Name} will forget the 1\u00A0fact brought in from ${from} on ${on}.`,
      other: `${Name} will forget the #\u00A0facts brought in from ${from} on ${on}.`,
    });
  }
  return plural(n, { one: `${Name} will forget the 1\u00A0fact brought in on ${on}.`, other: `${Name} will forget the #\u00A0facts brought in on ${on}.` });
}

/** The line under a finished import that says its facts can be corrected or forgotten, and where. */
function correctWords(came: number, pages: boolean): string {
  if (pages) return plural(came, { one: "Correct or forget it on your page.", other: "Correct or forget any of them on your page." });
  return plural(came, { one: "Correct or forget it in Mepedia.", other: "Correct or forget any of them in Mepedia." });
}

/** A number never parts from its noun at a line's end. */
function notesOf(n: number): string {
  return plural(n, { one: `1\u00A0fact`, other: `#\u00A0facts` });
}

function linesOf(n: number): string {
  return plural(n, { one: `1\u00A0line`, other: `#\u00A0lines` });
}

// ───────────────────────────────────────── before an import

export type ImportPageView = {
  /** Whether lines can be brought in right now; where not, `cant` is why, in a sentence, and `again` names a way to read the list again. */
  can: boolean;
  cant?: string;
  again?: string;
  /** What bringing lines in does, under the ways to do it. */
  print: string[];
  /** Where the list of who receives notes is, and the name of the way there. */
  disclosure: { line: string; link: string };
};

/** Why nothing can be brought in just now, in a sentence. An import asks your Sylo to keep notes, so it waits for whatever the list waits for. */
function cantBring(status: NotedStatus, name: string): { cant: string; again?: string } | undefined {
  const Name = atStart(name);
  switch (status) {
    case "ready":
    case "loadingMore":
    case "checking":
      return undefined;
    // the first read of the list is on its way: not yet a reason to say "not connected"
    case "loading":
      return { cant: t`Checking ${name}’s facts…` };
    case "locked":
      return { cant: t`${Name} is sealed, so nothing can be brought in right now.` };
    case "busy":
      return { cant: t`${Name} is busy just now, so nothing can be brought in. Try again in a moment.`, again: t`Try again` };
    case "unavailable":
      return { cant: t`${Name} is running a version that can’t take facts from here yet, so nothing can be brought in.` };
    case "unreachable":
      return { cant: t`${Name}’s facts couldn’t be read just now, so nothing can be brought in.`, again: t`Try again` };
    default:
      return { cant: t`This device isn’t connected to ${name}, so nothing can be brought in right now.` };
  }
}

export function importPageView(state: Pick<NotedState, "status">, name: string): ImportPageView {
  const cant = cantBring(state.status, name);
  return {
    can: cant === undefined,
    ...cant,
    print: [
      t`Everything in it comes in at once, as facts ${name} can read.`,
      t`Correct or forget any of them afterwards in Mepedia, or take the whole import out again.`,
    ],
    // the page it opens is the one list of who receives what (features/privacy/disclosure), which says this of notes
    disclosure: { line: t`Who gets your facts when ${name} reads them is listed in Settings.`, link: t`See who gets them` },
  };
}

/** Why what was pasted or chosen brought nothing in. */
export type BringProblem = "no_paste" | "nothing" | "other_data" | "file_too_big" | "file_not_text" | "file_unreadable" | "not_sent";

export function bringProblemWords(problem: BringProblem): string {
  switch (problem) {
    case "no_paste":
      return t`Nothing to paste was found. Copy the reply first, or paste it into the field here yourself.`;
    case "nothing":
      return t`Nothing in that reads as a line to keep, so nothing was brought in.`;
    case "other_data":
      return t`That is another app’s data file, which can’t be read here yet. Nothing was brought in.`;
    case "file_too_big":
      return t`That file is larger than an import can take (1 MB). Nothing was brought in.`;
    case "file_not_text":
      return t`That file isn’t plain text, so nothing was brought in.`;
    case "file_unreadable":
      return t`That file couldn’t be read. Nothing was brought in.`;
    case "not_sent":
      return t`Couldn’t start that just now. Try again in a moment.`;
  }
}

// ───────────────────────────────────────── an import on its way, and what became of it

export type ImportRunView = {
  kind: NotedImport["kind"];
  /** What is happening, or what happened: the page's headline. */
  title: string;
  /** The rest, a sentence each. */
  body: string[];
  /** Stopped part-way: the way to send the rest, and the way to end it there. */
  resume?: { label: string; disabled: boolean; cant?: string };
  stop?: { label: string; hint: string };
  /** Ended, with notes kept: the way to them. */
  see?: string;
  /** Ended, with notes kept, on a source that can take an import out again: the way to the page that does. */
  remove?: { label: string; hint: string; batch: string };
  /** Ended: the way back to bring in more. */
  again?: string;
  /** Ended, and your Sylo is filing what came in: on its way, said in the body, with something turning. */
  filing?: true;
  /** Ended, and a filing didn't land or left lines unread: the way to have your Sylo file again. */
  fileAgain?: { label: string; hint: string };
};

/** What this device didn't send unchanged: cut for length, over the limit, left out as framing, a repeat or junk. */
function readWords(run: NotedImport): string[] {
  const { over, split, skipped, own, aboutUnread = 0 } = run.read;
  const said: string[] = [];
  if (aboutUnread > 0) {
    said.push(
      plural(aboutUnread, {
        one: `1\u00A0fact of the file said who or what it is about in a way Mepedia can’t read, so it came in about nothing.`,
        other: `#\u00A0facts of the file said who or what they are about in a way Mepedia can’t read, so they came in about nothing.`,
      }),
    );
  }
  if (split > 0) {
    const limit = i18n.number(IMPORT_LINE_TEXT);
    said.push(
      plural(split, {
        one: `1\u00A0line was longer than a fact can be (${limit} characters), so it was cut into more than one.`,
        other: `#\u00A0lines were longer than a fact can be (${limit} characters), so each was cut into more than one.`,
      }),
    );
  }
  if (over > 0) {
    // counted after the cuts: a line cut in three is three of them
    const total = i18n.number(run.lines + over);
    const most = i18n.number(IMPORT_LINES);
    const had = split > 0 ? t`Cut that way, the text had ${total}\u00A0lines.` : t`The text had ${total}\u00A0lines.`;
    const tail = plural(over, {
      one: `Mepedia keeps up to ${most}\u00A0facts, so the last one wasn’t brought in.`,
      other: `Mepedia keeps up to ${most}\u00A0facts, so the last # weren’t brought in.`,
    });
    said.push(t`${had} ${tail}`);
  }
  if (skipped > 0) {
    said.push(
      // a file of exported notes has entries, and the only ones left out are those with no words
      own === "json"
        ? plural(skipped, {
            one: `1\u00A0entry of the file held no words, and was left out on this device.`,
            other: `#\u00A0entries of the file held no words, and were left out on this device.`,
          })
        : // what the reading leaves out (./import-lines): a heading, a line with no letter in it, a lone word that says nothing, a repeat
          plural(skipped, {
            one: `1\u00A0line was a heading, a repeat or a stray number, and was left out on this device.`,
            other: `#\u00A0lines were headings, repeats or stray numbers, and were left out on this device.`,
          }),
    );
  }
  if (own === "markdown") said.push(t`A file of facts exported from Mepedia brings their words alone: topics and dates don’t come with them.`);
  if (own === "json")
    said.push(t`A file of facts exported from Mepedia brings their words, and who or what each is about: topics and dates don’t come with them.`);
  return said;
}

/**
 * The notes that came in with who or what the file said they were about: filed once they are in, each a correction of its own. Where
 * that didn't land, the notes are in all the same, about nothing: "Not filed" in the list finds them.
 */
function aboutWords(run: NotedImport): string[] {
  const about = run.about;
  if (about === undefined || about.count === 0) return [];
  const { count, filed, failed } = about;
  const going = count - filed - failed;
  const said: string[] = [];
  if (going > 0) {
    said.push(
      plural(count, {
        one: `Filing the fact by who or what the file said it is about…`,
        other: `Filing #\u00A0facts by who or what the file said they are about… ${{ done: filed + failed }} of # done so far.`,
      }),
    );
  } else if (filed > 0) {
    said.push(
      plural(filed, {
        one: `1\u00A0fact is filed by who or what the file said it is about.`,
        other: `#\u00A0facts are filed by who or what the file said they are about.`,
      }),
    );
  }
  if (failed > 0) {
    said.push(
      plural(failed, {
        one: `1\u00A0fact came in without who or what it is about. Find it under “Not filed” in Mepedia, and file it there.`,
        other: `#\u00A0facts came in without who or what they are about. Find them under “Not filed” in Mepedia, and file them there.`,
      }),
    );
  }
  return said;
}

/** Your Sylo filing what came in under who or what each note is about, once it is in. */
function labelWords(run: NotedImport, name: string): string[] {
  const labels = run.labels;
  if (labels === undefined) return [];
  const Name = atStart(name);
  if (labels.kind === "filing") return [t`${Name} is filing what came in by who or what each fact is about…`];
  if (labels.kind === "failed") {
    return [
      labels.why === "offline"
        ? t`This device isn’t connected, so what came in wasn’t filed by who or what it is about.`
        : labels.why === "locked"
          ? t`${Name} is sealed, so what came in wasn’t filed by who or what it is about.`
          : labels.why === "unreadable"
            ? t`${Name} can’t read your setting for what it keeps, so what came in wasn’t filed by who or what it is about.`
            : t`${Name} couldn’t file what came in by who or what it is about. Nothing changed.`,
    ];
  }
  const { count, subjects, missed } = labels;
  const said: string[] = [];
  if (count > 0) {
    const names = plural(subjects, { one: `1\u00A0name`, other: `#\u00A0names` });
    said.push(plural(count, { one: `Filed 1\u00A0fact under ${names}.`, other: `Filed #\u00A0facts under ${names}.` }));
  } else if (missed === 0) {
    said.push(t`None of it named someone or something to file it under.`);
  }
  if (missed > 0) {
    said.push(
      plural(missed, {
        one: `1\u00A0line couldn’t be read for filing, and is about nothing for now.`,
        other: `#\u00A0lines couldn’t be read for filing, and are about nothing for now.`,
      }),
    );
  }
  return said;
}

/** The way to have your Sylo file again: where a filing didn't land, or left lines it couldn't read. */
function fileAgainOf(run: NotedImport): Pick<ImportRunView, "fileAgain"> {
  const labels = run.labels;
  if (labels === undefined || labels.kind === "filing" || (labels.kind === "done" && labels.missed === 0)) return {};
  return { fileAgain: { label: t`File them again`, hint: t`Asks again who or what the facts that came in are about. A fact already filed is left as it is.` } };
}

/** What your Sylo said became of the lines it has answered for. */
function answeredWords(run: NotedImport, name: string): string[] {
  const said: string[] = [];
  if (run.same > 0) {
    said.push(
      plural(run.same, { one: `1\u00A0line was already kept, so ${name} skipped it.`, other: `#\u00A0lines were already kept, so ${name} skipped them.` }),
    );
  }
  if (run.leftOut > 0) {
    said.push(
      plural(run.leftOut, {
        one: `1\u00A0line was held back: it matches a topic you told ${name} to leave out.`,
        other: `#\u00A0lines were held back: they match a topic you told ${name} to leave out.`,
      }),
    );
  }
  return said;
}

/** The numbers are your Sylo's answers under more than one store: some may be of notes no longer kept, and the list is what says. */
function movedWords(run: NotedImport, name: string): string[] {
  return run.moved
    ? [t`Your facts were read again from ${name} since this began, so these numbers may not match what is kept now. Mepedia shows what is kept.`]
    : [];
}

function sendingHeld(held: NotedHeld | undefined, name: string): string | undefined {
  if (held === undefined) return undefined;
  if (held === "offline") return t`Not connected. The part on its way is kept and sent when this device is back.`;
  return heldWords(held, name, "");
}

export function importRunView(
  run: NotedImport,
  state: Pick<NotedState, "status" | "lines" | "more">,
  name: string,
  { removes, pages = false }: { removes: boolean; pages?: boolean },
): ImportRunView {
  const Name = atStart(name);
  const n = run.lines;
  if (run.kind === "sending") {
    const held = sendingHeld(run.held, name);
    return {
      kind: "sending",
      title: plural(n, { one: "Bringing in 1\u00A0line…", other: "Bringing in #\u00A0lines…" }),
      body: [
        ...(held === undefined ? [] : [held]),
        ...(run.answered === 0 ? [] : [t`${{ answered: run.answered }} of ${{ lines: linesOf(n) }} done so far.`]),
        t`You can leave this page while it goes. If the app is closed first, what has come in stays and the rest isn’t sent.`,
      ],
    };
  }
  if (run.kind === "paused") {
    // nothing answered yet: no part of it is in, so there is no "rest" to speak of
    const none = run.answered === 0;
    const why =
      run.why === "offline"
        ? none
          ? t`This device isn’t connected, so nothing was sent.`
          : t`This device isn’t connected, so the rest wasn’t sent.`
        : run.why === "busy"
          ? none
            ? t`${Name} is busy just now, so nothing came in. Try again in a moment.`
            : t`${Name} is busy just now, so the rest didn’t come in. Try again in a moment.`
          : run.why === "full"
            ? none
              ? t`${Name} is keeping as many facts as it can, so nothing came in. Forget some facts in Mepedia to make room, then try again.`
              : t`${Name} is keeping as many facts as it can, so the rest didn’t come in. Forget some facts in Mepedia to make room, then send the rest.`
            : run.why === "locked"
              ? none
                ? t`${Name} is sealed, so nothing came in.`
                : t`${Name} is sealed, so the rest didn’t come in.`
              : run.why === "unknown"
                ? t`Couldn’t confirm whether the last part sent came in. Send it again to find out: ${name} keeps no line twice.`
                : run.why === "unreadable"
                  ? none
                    ? t`${Name} can’t read your setting for what it keeps, so nothing came in. Set it again under “What ${name} keeps”, then try again.`
                    : t`${Name} can’t read your setting for what it keeps, so the rest didn’t come in. Set it again under “What ${name} keeps”, then send the rest.`
                  : none
                    ? t`${Name} didn’t take these lines.`
                    : t`${Name} didn’t take the next part, so the rest didn’t come in.`;
    const cant = cantWords(state.status, name);
    return {
      kind: "paused",
      title: none ? t`The import hasn’t gone through` : t`The import stopped part-way`,
      body: [
        why,
        none
          ? t`Nothing has come in yet.`
          : plural(run.came, {
              one: `${{ answered: run.answered }} of ${{ lines: linesOf(n) }} are done, and 1\u00A0fact came in.`,
              other: `${{ answered: run.answered }} of ${{ lines: linesOf(n) }} are done, and #\u00A0facts came in.`,
            }),
        ...movedWords(run, name),
        ...answeredWords(run, name),
        ...readWords(run),
      ],
      resume: { label: none ? t`Try again` : t`Send the rest`, disabled: cant !== undefined, ...(cant === undefined ? {} : { cant }) },
      stop: { label: t`Stop here`, hint: t`Keeps what came in, and lets go of the lines not sent` },
    };
  }
  const rest = run.rest;
  // every line of it, where no part was answered at all: then there is no "last" of them to speak of
  const all = rest === n;
  const unsent =
    rest === 0
      ? []
      : run.why === "full"
        ? [
            all
              ? plural(n, {
                  one: `${Name} is keeping as many facts as it can, so the line didn’t come in.`,
                  other: `${Name} is keeping as many facts as it can, so none of the #\u00A0lines came in.`,
                })
              : plural(rest, {
                  one: `${Name} is keeping as many facts as it can, so the last line didn’t come in.`,
                  other: `${Name} is keeping as many facts as it can, so the last #\u00A0lines didn’t come in.`,
                }),
          ]
        : run.why === "unknown"
          ? [
              all
                ? plural(n, {
                    one: `Couldn’t confirm whether the line came in. Mepedia shows what is kept.`,
                    other: `None of the #\u00A0lines is counted here: one part couldn’t be confirmed, and any after it weren’t sent. Mepedia shows what is kept.`,
                  })
                : plural(rest, {
                    one: `Couldn’t confirm whether the last line came in. Mepedia shows what is kept.`,
                    other: `The last #\u00A0lines aren’t counted here: one part couldn’t be confirmed, and any after it weren’t sent. Mepedia shows what is kept.`,
                  }),
            ]
          : run.why === "refused"
            ? [t`These lines couldn’t be sent as they are, so nothing was brought in.`]
            : // stopped where it stood. "Brought in", not "sent": the part your Sylo turned down was sent, and none of it was kept
              [
                all
                  ? plural(n, { one: `The line wasn’t brought in.`, other: `None of the #\u00A0lines was brought in.` })
                  : plural(rest, { one: `The last line wasn’t brought in.`, other: `The last #\u00A0lines weren’t brought in.` }),
              ];
  // the lines of this import that are listed now, where the whole list is held: some may have been forgotten since
  const whole = state.status === "ready" && !state.more;
  // where it isn't, your Sylo's own count of what came in; but not one given under a store that has started again since
  const listed = whole ? state.lines.filter((line) => line.batch === run.batch).length : run.moved ? 0 : run.came;
  return {
    kind: "done",
    title: run.came === 0 ? t`Nothing new came in` : plural(run.came, { one: "1\u00A0fact brought in", other: "#\u00A0facts brought in" }),
    body: [
      ...movedWords(run, name),
      ...answeredWords(run, name),
      ...unsent,
      ...aboutWords(run),
      ...labelWords(run, name),
      ...readWords(run),
      ...(run.came === 0 ? [] : [correctWords(run.came, pages)]),
    ],
    ...(run.came > 0 ? { see: pages ? t`See your page` : plural(run.came, { one: `See it in Mepedia`, other: `See them in Mepedia` }) } : {}),
    ...(removes && run.came > 0 && listed > 0
      ? {
          remove: {
            label: plural(listed, { one: "Remove this fact", other: "Remove these #" }),
            hint: t`Opens a page that asks before forgetting them. There is no put-back.`,
            batch: run.batch,
          },
        }
      : {}),
    again: t`Import more`,
    ...(run.labels?.kind === "filing" ? { filing: true as const } : {}),
    ...fileAgainOf(run),
  };
}

/** What is said aloud when an import's state changes: its headline, and for one that stopped or ended, the first thing under it. */
export function importSays(view: ImportRunView): string {
  const first = view.kind === "sending" ? undefined : view.body[0];
  if (first === undefined) return view.title;
  const { title } = view;
  return t`${title}. ${first}`;
}

/**
 * What of an import has been told (felt as a tap, said aloud): each state an import comes to is told once. The mark is kept outside
 * the page, so a page opened again on an import that has ended tells nothing: the tap for its ending was for the moment it ended, or
 * for the first time it was seen ended. It holds an import's id and a word for its state, and nothing of its lines.
 *
 *   const told = newImportTold();            // one for the app, beside the screen
 *   if (told.tells(state.importing)) …       // true the first time this import is seen in this state
 */
export function newImportTold(): { tells(run: Pick<NotedImport, "batch" | "kind"> | undefined): boolean } {
  let last: string | undefined;
  return {
    tells: (run) => {
      if (run === undefined) return false;
      const now = `${run.kind} ${run.batch}`;
      if (now === last) return false;
      last = now;
      return true;
    },
  };
}

// ───────────────────────────────────────── the imports there are

export type PastImport = {
  batch: string;
  /** Where it was brought in from, where this app has a name for that. */
  title: string;
  /** When, and how many of its notes are listed. */
  detail: string;
  /** What a screen reader hears for the row. */
  label: string;
  count: number;
};

/**
 * The imports there are, newest first, read from the lines themselves: each line brought in carries the id its import shares, so the
 * same list shows on every device and nothing about an import is kept on this one. A line counts whoever wrote its words last: one
 * corrected since still belongs to its import.
 */
export function pastImports(lines: readonly NotedLine[], now: number): PastImport[] {
  const found = new Map<string, { newest: NotedLine; count: number }>();
  for (const line of lines) {
    if (line.batch === undefined) continue;
    const known = found.get(line.batch);
    if (known === undefined) found.set(line.batch, { newest: line, count: 1 });
    else known.count += 1;
  }
  return [...found].map(([batch, { newest, count }]) => {
    const on = date(newest.at, now);
    const source = newest.from;
    const title = source ? t`From ${source}` : t`Brought in`;
    const notes = notesOf(count);
    const label = source
      ? plural(count, { one: `1 fact brought in from ${source} on ${on}.`, other: `# facts brought in from ${source} on ${on}.` })
      : plural(count, { one: `1 fact brought in on ${on}.`, other: `# facts brought in on ${on}.` });
    return {
      batch,
      title,
      detail: t`${on} · ${notes}`,
      label,
      count,
    };
  });
}

/** Under the imports listed, where older lines aren't loaded: what that means for the list above it. */
export function pastImportsNote(state: Pick<NotedState, "more">): string | undefined {
  return state.more ? t`Older facts aren’t loaded yet, so an earlier import may be missing here, or count short.` : undefined;
}

// ───────────────────────────────────────── taking an import out again

export type RemoveImportView = {
  title: string;
  /** What the page says first: what will happen, is happening, or happened. */
  lead: string;
  /** What removing it does and doesn't do, a sentence each. */
  body: string[];
  /** The hold, when every line of the import listed can be forgotten now: its words, and what it was shown for (handed to the source). */
  hold?: { label: string; action: string; hint: string; batch: string; count: number; newest: NotedLine };
  /** The way out that removes nothing. */
  keep: string;
  /** Every older note is being read first, or the removal is on its way: nothing takes a press. */
  busy: boolean;
  /** It has ended, whichever way: the words can be let go. */
  settled: boolean;
  /** Whether Export is offered on this page. */
  offersExport: boolean;
};

/** The page that forgets one import's notes: it states how many, what that does, offers Export first, and takes a hold. */
export function removeImportView(state: NotedState, batch: string, name: string, now: number): RemoveImportView {
  const Name = atStart(name);
  const title = t`Remove an import`;
  const of = state.lines.filter((line) => line.batch === batch);
  const n = of.length;
  const removing = state.removingImport?.batch === batch ? state.removingImport : undefined;
  const plain = { title, body: [] as string[], keep: t`Back`, busy: false, settled: false, offersExport: false };
  const still =
    n === 0
      ? t`No fact of this import is listed now.`
      : plural(n, { one: `1\u00A0fact of it is still listed.`, other: `#\u00A0facts of it are still listed.` });
  if (removing?.kind === "removing") {
    return {
      ...plain,
      lead: heldWords(removing.held, name, plural(removing.count, { one: `Removing 1\u00A0fact…`, other: `Removing #\u00A0facts…` })),
      busy: true,
    };
  }
  if (removing?.kind === "done") {
    const lead =
      removing.count === 0
        ? t`${Name} had no fact of this import left to forget.`
        : plural(removing.count, { one: `${Name} forgot 1\u00A0fact.`, other: `${Name} forgot #\u00A0facts.` });
    return { ...plain, lead, body: n === 0 ? [] : [still], keep: t`Done`, settled: true };
  }
  if (removing?.kind === "failed") {
    const why =
      removing.why === "changed"
        ? t`Your facts changed while this was open, so nothing was removed.`
        : removing.why === "offline"
          ? t`This device isn’t connected, so nothing was removed.`
          : removing.why === "busy"
            ? t`${Name} is busy just now, so nothing was removed.`
            : removing.why === "locked"
              ? t`${Name} is sealed, so nothing was removed.`
              : removing.why === "reread"
                ? t`Your facts were read again from ${name}, so nothing was removed.`
                : removing.why === "unknown"
                  ? t`Couldn’t confirm it. What is still listed wasn’t removed.`
                  : t`${Name} didn’t remove them.`;
    return { ...plain, lead: t`Couldn’t remove this import.`, body: [why, still], settled: true };
  }
  if (state.importing !== undefined && state.importing.batch === batch && state.importing.kind !== "done") {
    return { ...plain, lead: t`This import is still coming in.`, body: [t`Let it finish, or stop it, before removing it.`] };
  }
  if (state.readingAll || state.status === "loadingMore") {
    const have = state.lines.length;
    const total = state.total;
    const lead =
      total !== undefined && total >= have
        ? t`Reading every fact first, so this page can say how many there are… ${have} of ${total} so far.`
        : t`Reading every fact first, so this page can say how many there are…`;
    return { ...plain, lead, busy: true };
  }
  if (state.status === "loading" || state.status === "checking") return { ...plain, lead: t`Checking ${name}’s facts…`, busy: true };
  if (state.status !== "ready") {
    return {
      ...plain,
      lead: noticeOf(state.status, name)?.line ?? t`Your facts can’t be read right now.`,
      body: [t`Nothing can be removed from here until they can.`],
    };
  }
  if (state.more) return { ...plain, lead: t`Older facts haven’t been read yet.` };
  const newest = of[0];
  if (newest === undefined) return { ...plain, lead: t`No fact of this import is listed.`, body: [t`There is nothing here to remove.`] };
  const one = n === 1;
  const on = date(newest.at, now);
  const corrected = of.filter((line) => line.by !== "import").length;
  return {
    title,
    lead: removeLead(Name, n, newest.from, on),
    body: [
      one ? t`Its words leave ${name} at once.` : t`Their words leave ${name} at once.`,
      t`They leave the stored history kept apart from ${name} as soon as ${name} reaches it, and aren’t sent there again.`,
      t`Backups can hold a copy for a limited time.`,
      ...(corrected === 0
        ? []
        : [
            one
              ? t`You have corrected it since. It goes too.`
              : plural(corrected, { one: `1 of them you have corrected since. It goes too.`, other: `# of them you have corrected since. They go too.` }),
          ]),
      t`There’s no put-back for this. Export your facts first if you want a copy.`,
    ],
    hold: {
      label: plural(n, { one: "Hold to remove 1\u00A0fact", other: "Hold to remove #\u00A0facts" }),
      action: plural(n, { one: "Forget the 1\u00A0fact of this import", other: "Forget the #\u00A0facts of this import" }),
      hint: t`Hold until it fills. There is no put-back.`,
      batch,
      count: n,
      newest,
    },
    keep: one ? t`Keep it` : t`Keep them`,
    busy: false,
    settled: false,
    offersExport: true,
  };
}
