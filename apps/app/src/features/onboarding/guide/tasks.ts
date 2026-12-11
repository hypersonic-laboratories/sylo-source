/**
 * The guide's tasks, as words and moves over plain data: what this device keeps of them (`GuideRecord`), how a task's row reads from that
 * record and the live sources (the connect core's state, Mepedia's import), what the creature says when something happens, and the
 * seam the globe being born will hang on. No drawing, so every state is tested without a screen (./tasks.test.ts).
 *
 *   Let's get me set up.                                   the creature's bubble (`reaction`)
 *   1 of 2 done   ▰▰▰▰▰▱▱▱▱▱                                 `progressOf`
 *   ┌ ✉ Connect your email                       [Connect] ┐  `connectTask`: open · busy · done (the address) · skipped · off
 *   │   Gmail or Outlook. You choose what I may do   Skip  │  every mailbox this build offers, none put first: Connect asks which (`connectAsk`)
 *   │   with it.                                           │
 *   ├ ⬒ Import your memory                        [Import] ┤  `importTask`: open · busy · done (N notes) · skipped · off
 *   └   What ChatGPT or Claude knows about you     Skip  ┘
 *       becomes your Mepedia.
 *
 * - The record holds which tasks were done or skipped, and how many notes an import brought in. Never an address, an account's id, or a
 *   word of a note: the address shown is read from the connect core's list each time.
 * - Done wins over skipped: a skipped task can still be done from the guide, and a done one is never marked skipped.
 * - An import counts once at least one note came in from it; each import is counted once (by its batch id), however often it is seen.
 * - With more than one mailbox offered the row names them all, and its later states (getting ready, waiting, how it ended) speak of the one
 *   the person picked. Try again goes back to that one; a fresh Connect asks which again.
 */

import { plural, t } from "@lingui/core/macro";
import type { NotedImport } from "../../mepedia/noted/source";
import { lookOf } from "../connect/look";
import type { ConnectIntent, ConnectorAccount, ConnectorEnd, ConnectorProvider, ConnectorsState } from "../connect/source";
import { eitherOf, endWords, mailboxes, phaseWords } from "../connect/view";
import type { GuideGlobe } from "./born";

export type GuideTask = "connect" | "import";

/** The tasks, in the order the guide lists them. */
export const GUIDE_TASKS: readonly GuideTask[] = ["connect", "import"];

/** An import that brought notes in: how many in all, and the imports counted (their batch ids), so none is counted twice. */
export type GuideImported = { readonly notes: number; readonly batches: readonly string[] };

/** What this device keeps of the guide while it is due: each task done, skipped, or not yet answered (null). */
export type GuideRecord = {
  readonly connect: "connected" | "skipped" | null;
  readonly import: GuideImported | "skipped" | null;
  /** The globe being born from what came in (./born): owed, born, or a filing that named no one or failed. Absent: no filing ended yet. */
  readonly globe?: GuideGlobe;
};

/** The guide as it starts: nothing done, nothing skipped. */
export const GUIDE_START: GuideRecord = Object.freeze({ connect: null, import: null });

/** How many batch ids are kept: far more imports than anyone makes during onboarding, and a bound on the record. */
const KEPT_BATCHES = 20;

export type TaskMark = "done" | "skipped" | "open";

export function markOf(record: GuideRecord, task: GuideTask): TaskMark {
  const value = record[task];
  if (value === null) return "open";
  return value === "skipped" ? "skipped" : "done";
}

/** Skipped for now: a task already done stays done. */
export function skipTask(record: GuideRecord, task: GuideTask): GuideRecord {
  if (markOf(record, task) !== "open") return record;
  return { ...record, [task]: "skipped" };
}

/** An email account was connected. */
export function connectedTask(record: GuideRecord): GuideRecord {
  return record.connect === "connected" ? record : { ...record, connect: "connected" };
}

/** An import brought `notes` in as `batch`. Nothing that came to no note, and nothing for an import counted already. */
export function importedTask(record: GuideRecord, batch: string, notes: number): GuideRecord {
  if (!(notes > 0) || batch === "") return record;
  const before = typeof record.import === "object" && record.import !== null ? record.import : undefined;
  if (before?.batches.includes(batch)) return record;
  return { ...record, import: { notes: (before?.notes ?? 0) + notes, batches: [...(before?.batches ?? []), batch].slice(-KEPT_BATCHES) } };
}

/** The email connected during the guide is gone (./tasks `connectionGone`): the task is open again. */
export function lostTask(record: GuideRecord): GuideRecord {
  return record.connect === "connected" ? { ...record, connect: null } : record;
}

export type GuideProgress = { readonly done: number; readonly skipped: number; readonly total: number };

export function progressOf(record: GuideRecord): GuideProgress {
  const marks = GUIDE_TASKS.map((task) => markOf(record, task));
  return { done: marks.filter((m) => m === "done").length, skipped: marks.filter((m) => m === "skipped").length, total: marks.length };
}

/** Every task done or skipped: the way on reads Continue rather than Done for now. */
export function allSettled(record: GuideRecord): boolean {
  return GUIDE_TASKS.every((task) => markOf(record, task) !== "open");
}

/** The first task not answered yet: the one the guide puts forward. */
export function nextOpen(record: GuideRecord): GuideTask | undefined {
  return GUIDE_TASKS.find((task) => markOf(record, task) === "open");
}

/**
 * The seam for the globe being born (a later pull request): whether an import brought notes in during the guide, and how many. The
 * guide's way on reads it before the record goes; with nothing imported there is no globe moment.
 */
export function cameIn(record: GuideRecord | null): GuideImported | undefined {
  const value = record?.import;
  return typeof value === "object" && value !== null && value.notes > 0 ? value : undefined;
}

/** "1 of 2 done", with what was skipped where something was. */
export function progressWords(p: GuideProgress): string {
  const done = `${p.done} of ${p.total} done`;
  return p.skipped === 0 ? done : `${done}, ${p.skipped} skipped`;
}

// ───────────────────────────────────────── a task's row

export type TaskView = {
  task: GuideTask;
  title: string;
  /** open · busy (under way) · done · skipped · off (can't be done from this device yet) */
  state: "open" | "busy" | "done" | "skipped" | "off";
  /** The line under the title: what it is, how it ended, or what is happening. */
  line: string;
  tone: "secondary" | "danger" | "success";
  /** The task's own button: opens the real screen. Absent once done. */
  action?: { label: string; disabled: boolean; hint: string };
  /** Skip, while the task is open and nothing is under way. */
  skip?: { label: string; hint: string };
  /** What a screen reader hears for the row. */
  label: string;
};

const connectTitle = () => t`Connect your email`;
const importTitle = () => t`Import your memory`;

/** The mailbox being connected from this device, or the one whose connection last ended: the one the person picked. None before a first try. */
function mailInHand(state: ConnectorsState): ConnectorProvider | undefined {
  const id = state.attempt?.provider ?? state.ended?.provider;
  return id === undefined ? undefined : state.providers.find((p) => p.mail && p.id === id);
}

/**
 * The mailbox the guide's connection is about: the one being connected or last tried, whichever the person picked; before any try, the
 * first in this build's table (the only one, where one is offered).
 */
export function mailProvider(state: ConnectorsState): ConnectorProvider | undefined {
  return mailInHand(state) ?? state.providers.find((p) => p.mail);
}

/**
 * What a press on the row's button asks the connect sheet for (`connectIntent`). One mailbox offered: that one. More: the person's email,
 * so the sheet asks which first; but Try again (a connection under way, or one that ended in a way worth trying again) goes back to the
 * mailbox they picked. Nothing where this build offers no mailbox.
 */
export function connectAsk(state: ConnectorsState): ConnectIntent | undefined {
  const mail = mailboxes(state.providers);
  const [only] = mail;
  if (only === undefined) return undefined;
  if (mail.length === 1) return { provider: only.id };
  const picked = mailInHand(state);
  if (picked !== undefined) {
    if (state.attempt !== undefined) return { provider: picked.id };
    const end = state.ended?.end;
    if (end !== undefined && end.kind !== "connected" && endWords(end, "", picked.levels).again) return { provider: picked.id };
  }
  return { email: true };
}

/** The newest working (not lapsed) account of a mailbox this build lists. */
export function mailAccount(state: ConnectorsState): ConnectorAccount | undefined {
  const mail = new Set(state.providers.filter((p) => p.mail).map((p) => p.id));
  return state.accounts
    .filter((a) => mail.has(a.provider) && !a.lapsed)
    .reduce<ConnectorAccount | undefined>((newest, a) => {
      return newest === undefined || a.connectedAt >= newest.connectedAt ? a : newest;
    }, undefined);
}

/** Whether the live source shows an email connected: an account listed, or a connection just made and not listed yet. */
export function emailConnected(state: ConnectorsState): boolean {
  if (mailAccount(state) !== undefined) return true;
  const ended = state.ended;
  return ended?.end.kind === "connected" && state.providers.some((p) => p.id === ended.provider && p.mail);
}

/**
 * The record says an email was connected, but the person's accounts, read (not being read, not a read that failed), list no working
 * mailbox, and none is being connected: it was disconnected elsewhere (Settings on another device) or its access lapsed. The record's
 * word gives way to the live list, so the task is open again rather than saying "Connected." of nothing.
 */
export function connectionGone(record: GuideRecord, state: ConnectorsState): boolean {
  return record.connect === "connected" && state.status === "ready" && state.attempt === undefined && !emailConnected(state);
}

/** Connect your email: from the record and the connect core's state. */
export function connectTask(record: GuideRecord, state: ConnectorsState): TaskView {
  const provider = mailProvider(state);
  const account = mailAccount(state);
  const title = connectTitle();
  const base = { task: "connect" as const, title };
  if ((record.connect === "connected" && !connectionGone(record, state)) || emailConnected(state)) {
    // the provider's page may have allowed less than was chosen: said beside the address, as Settings says it on the provider's row.
    // Only of a mailbox's connection: one of another app that ended meanwhile says nothing about this email.
    const maker = state.ended === undefined ? undefined : state.providers.find((p) => p.mail && p.id === state.ended?.provider);
    const made = maker !== undefined && state.ended?.end.kind === "connected" ? state.ended.end : undefined;
    const company = lookOf(maker?.id ?? "", maker?.name ?? provider?.name).company;
    const lessAllowed = made !== undefined && made.level !== made.asked;
    // a browser is told no address
    const address = account?.held === true ? undefined : account?.label;
    const line = lessAllowed
      ? address
        ? t`${address} ${company}’s page allowed less than you chose.`
        : t`Connected. ${company}’s page allowed less than you chose.`
      : (address ?? t`Connected.`);
    const label = lessAllowed
      ? address
        ? t`${title}, done. Connected ${address}. ${company}’s page allowed less than you chose.`
        : t`${title}, done. Connected. ${company}’s page allowed less than you chose.`
      : address
        ? t`${title}, done. Connected ${address}.`
        : t`${title}, done. Connected.`;
    return { ...base, state: "done", line, tone: "success", label };
  }
  const skip = { label: t`Skip`, hint: t`Skips email for now. You can connect it later in Settings.` };
  const skipped = record.connect === "skipped";
  if (provider === undefined || state.status === "off") {
    const line = t`Can’t be connected from here yet. You can connect it later in Settings.`;
    return {
      ...base,
      state: skipped ? "skipped" : "off",
      line,
      tone: "secondary",
      action: { label: t`Connect`, disabled: true, hint: line },
      ...(skipped ? {} : { skip }),
      label: skipped ? t`${title}, skipped. ${line}` : t`${title}, not available yet. ${line}`,
    };
  }
  const company = lookOf(provider.id, provider.name).company;
  // the button's press, said as what it does: on to the one mailbox there is (or the one picked, for Try again), or first to the choice of which
  const ask = connectAsk(state);
  const hint =
    ask !== undefined && "email" in ask
      ? t`Asks which one, then what I may do, before its sign-in opens`
      : t`Opens ${company}’s sign-in, after you choose what I may do`;
  if (state.attempt !== undefined) {
    // the card's only command is Try again (no Cancel here), so a quiet wait names that one
    const line =
      state.attempt.phase === "consent" && state.attempt.quiet === true
        ? t`You may have closed the page. Try again.`
        : phaseWords(state.attempt.phase, company);
    // one waiting on the provider's page holds nothing back: pressing again ends it and begins another (the connect core's supersede)
    const waiting = state.attempt.phase !== "preparing";
    return {
      ...base,
      state: "busy",
      line,
      tone: "secondary",
      action: { label: waiting ? t`Try again` : t`Connect`, disabled: !waiting, hint },
      label: t`${title}. ${line}`,
    };
  }
  const ended = state.ended?.provider === provider.id && state.ended.end.kind !== "connected" ? state.ended.end : undefined;
  if (ended !== undefined) {
    const said = endWords(ended, company, provider.levels, provider.namesComposio === true);
    return {
      ...base,
      state: skipped ? "skipped" : "open",
      line: said.text,
      tone: said.tone,
      action: { label: said.again ? t`Try again` : t`Connect`, disabled: false, hint },
      ...(skipped ? {} : { skip }),
      label: t`${title}, not done. ${said.text}`,
    };
  }
  if (skipped) {
    const line = t`Skipped. You can connect it later in Settings.`;
    return { ...base, state: "skipped", line, tone: "secondary", action: { label: t`Connect`, disabled: false, hint }, label: t`${title}, skipped.` };
  }
  // every mailbox offered, in the table's order: "Gmail", "Gmail or Outlook"
  const providerName = eitherOf(mailboxes(state.providers).map((p) => p.name));
  const line = t`${providerName}. You choose what I may do with it.`;
  return { ...base, state: "open", line, tone: "secondary", action: { label: t`Connect`, disabled: false, hint }, skip, label: t`${title}. ${line}` };
}

/** What the import source shows of an import, as much as the guide needs. */
export type ImportNow = { available: boolean; importing: NotedImport | undefined };

const noteCount = (n: number) => plural(n, { one: "# fact", other: "# facts" });

/** Import your memory: from the record and how the import source stands. */
export function importTask(record: GuideRecord, now: ImportNow): TaskView {
  const title = importTitle();
  const base = { task: "import" as const, title };
  const done = cameIn(record);
  if (done !== undefined) {
    const counted = noteCount(done.notes);
    const line = t`${counted} brought in`;
    return { ...base, state: "done", line, tone: "success", label: t`${title}, done. ${line}.` };
  }
  const skip = { label: t`Skip`, hint: t`Skips this for now. Mepedia can import anytime.` };
  const skipped = record.import === "skipped";
  const hint = t`Opens Import, where pasting a reply or choosing a file brings everything in at once`;
  if (!now.available) {
    const line = t`Can’t be done from here yet. Mepedia can import anytime.`;
    return {
      ...base,
      state: skipped ? "skipped" : "off",
      line,
      tone: "secondary",
      action: { label: t`Import`, disabled: true, hint: line },
      ...(skipped ? {} : { skip }),
      label: skipped ? t`${title}, skipped. ${line}` : t`${title}, not available yet. ${line}`,
    };
  }
  const run = now.importing;
  if (run?.kind === "sending") {
    const line = plural(run.lines, { one: "Bringing in # line…", other: "Bringing in # lines…" });
    return {
      ...base,
      state: "busy",
      line,
      tone: "secondary",
      action: { label: t`Open`, disabled: false, hint: t`Opens Import, where it shows how far it got` },
      label: t`${title}. ${line}`,
    };
  }
  if (run?.kind === "paused") {
    const line = t`The import stopped part-way.`;
    return {
      ...base,
      state: "busy",
      line,
      tone: "danger",
      action: { label: t`Open`, disabled: false, hint: t`Opens Import, to send the rest or stop there` },
      label: t`${title}. ${line}`,
    };
  }
  if (run?.kind === "done" && run.came === 0) {
    const line = t`Nothing new came in from that.`;
    return {
      ...base,
      state: skipped ? "skipped" : "open",
      line,
      tone: "secondary",
      action: { label: t`Import`, disabled: false, hint },
      ...(skipped ? {} : { skip }),
      label: t`${title}, not done. ${line}`,
    };
  }
  if (skipped) {
    const line = t`Skipped. Mepedia can import anytime.`;
    return { ...base, state: "skipped", line, tone: "secondary", action: { label: t`Import`, disabled: false, hint }, label: t`${title}, skipped.` };
  }
  const line = t`What ChatGPT or Claude knows about you becomes your Mepedia.`;
  return { ...base, state: "open", line, tone: "secondary", action: { label: t`Import`, disabled: false, hint }, skip, label: t`${title}. ${line}` };
}

// ───────────────────────────────────────── what the creature says

/** Something that just happened, for the creature to react to once. */
export type GuideNews =
  | { kind: "connected"; address?: string }
  | { kind: "connect-ended"; end: Exclude<ConnectorEnd["kind"], "connected"> }
  | { kind: "sheet-closed" }
  | { kind: "imported"; notes: number }
  | { kind: "import-nothing" }
  /** The filing after an import named no one, or failed: no globe, said plainly (./born). */
  | { kind: "filed-nothing" }
  | { kind: "filing-failed" }
  /** The globe was born from what came in, `count` people, places and things. */
  | { kind: "born"; count: number }
  | { kind: "skipped"; task: GuideTask };

export type Reaction = { words: string; mood: "pleased" | "idle"; hop: boolean };

/** The creature's line as the globe being born settles (in the moment, and back on the guide). */
export function bornLine(count: number): Reaction {
  return { words: count === 1 ? t`That’s the start of your world.` : t`That’s your world so far. It grows as we talk.`, mood: "pleased", hop: true };
}

/** The creature's line as the guide opens: the first time, back after a quit, or with everything answered. */
export function opening(record: GuideRecord): Reaction {
  if (allSettled(record)) return { words: t`That’s everything. Ready when you are.`, mood: "pleased", hop: false };
  if (progressOf(record).done + progressOf(record).skipped > 0) return { words: t`Welcome back. Let’s pick up where we were.`, mood: "idle", hop: false };
  return { words: t`Let’s get me set up.`, mood: "idle", hop: false };
}

/** The creature's one line about what just happened, given the record as it is now. */
export function reaction(news: GuideNews, record: GuideRecord): Reaction {
  const settled = allSettled(record);
  // one message per sentence with the closing line inside it, so no language has to join two pieces
  const closed = (said: string) => (settled ? t`${said} That’s everything for now.` : said);
  switch (news.kind) {
    case "connected": {
      const address = news.address;
      return { words: closed(address ? t`Thanks. I can read ${address} now.` : t`Thanks. Your email is connected.`), mood: "pleased", hop: true };
    }
    case "connect-ended":
      if (news.end === "failed") return { words: t`That didn’t work. We can try again.`, mood: "idle", hop: false };
      if (news.end === "expired") return { words: t`That took too long. We can try again.`, mood: "idle", hop: false };
      return { words: t`No problem. Nothing was connected.`, mood: "idle", hop: false };
    case "sheet-closed":
      return { words: t`No rush. It’s here when you want it.`, mood: "idle", hop: false };
    case "imported": {
      const facts = plural(news.notes, { one: "# fact in.", other: "# facts in." });
      return { words: closed(t`${facts} I know you a little better now.`), mood: "pleased", hop: true };
    }
    case "import-nothing":
      return { words: t`Nothing new came in that time.`, mood: "idle", hop: false };
    case "filed-nothing":
      return { words: closed(t`I couldn’t tell who those facts are about, so there’s no map yet.`), mood: "idle", hop: false };
    case "filing-failed":
      return { words: closed(t`I couldn’t sort those facts just now, so there’s no map yet.`), mood: "idle", hop: false };
    case "born":
      return bornLine(news.count);
    case "skipped":
      return {
        words: closed(news.task === "connect" ? t`Okay. You can connect it later in Settings.` : t`Sure. Mepedia can import anytime.`),
        mood: "idle",
        hop: false,
      };
  }
}
