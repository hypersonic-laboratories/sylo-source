// What an agent can do through the lab device: read everything the person's devices read (the thread, notes, Mepedia pages, to-dos, the journal,
// the Activity log, the devices' own diagnostic log and what each task did) into a folder, and change a note, a page or a to-do the way a device does. Every call is a frame the client protocol already has,
// sent under the lab device's own signed session, so your Sylo treats it as the person's device and nothing here reaches past what a device can do.
// The folder is made at mode 0700 and each file at 0600; the person's words go there and nowhere else (no log line, no error carries content).
import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, writeSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import type { ListedNote, ListedPage } from "@sylo/protocol/client/frames";
import { type LabClient, LabFailure } from "./lab-client.ts";
import { journal } from "./lab-store.ts";
import type { Environment } from "./options.ts";

export const PARTS = ["thread", "notes", "pages", "todos", "activity", "logs", "journal", "runs"] as const;
export type Part = (typeof PARTS)[number];

const MAX_MESSAGES = 20_000;
const MAX_JOURNAL_PAGES = 60;
const MAX_ACTIVITY_PAGES = 120;
// The log keeps at most 2,000 entries, 25 a page (client protocol, rules 809 and 812).
const MAX_CLIENT_LOG_PAGES = 100;
const AROUND = 20;

export interface LabIo {
  readonly client: LabClient;
  readonly home: string;
  readonly env: Environment;
  /** The account id (base64url) the lab device belongs to: an export says whose it is, and an import takes only that account's. */
  readonly account: string;
}

/** What a read came to, as counts: this is all `export` prints. */
export type Counts = Readonly<Partial<Record<Part, number | "unavailable">>>;

function record(io: LabIo, verb: string, outcome: string, extra: { kind?: string; item?: string; code?: string } = {}): void {
  journal(io.home, io.env, { at: Date.now(), verb, outcome, ...extra });
}

// ---------------------------------------------------------------------------------------------------------------------------------- reading

/** Every note, newest first. */
export async function readNotes(
  client: Pick<LabClient, "session" | "apply" | "until">,
): Promise<{ readonly store: string | undefined; readonly notes: readonly ListedNote[] }> {
  const { session } = client;
  client.apply(session.listNotes());
  const ready = (): ReturnType<typeof settled> => settled(session.notes.status, session.notes.loadingMore, "notes");
  await client.until("the notes", ready);
  while (session.notes.more) {
    const before = session.notes.notes.length;
    client.apply(session.moreNotes());
    await client.until("more notes", () => (!session.notes.loadingMore && (session.notes.notes.length > before || !session.notes.more) ? true : undefined));
  }
  const { store, notes } = session.notes;
  client.apply(session.forgetNotes());
  return { store, notes };
}

function settled(status: string, loadingMore: boolean, what: string): true | undefined {
  if (status === "locked" || status === "busy" || status === "unavailable" || status === "offline") {
    throw new LabFailure(`your Sylo says the ${what} are ${status} right now`);
  }
  return status === "ready" && !loadingMore ? true : undefined;
}

/** Every page's listing, and each page's article whole. */
export async function readPages(client: LabClient): Promise<{
  readonly store: string | undefined;
  readonly pages: readonly (ListedPage & { readonly article?: string; readonly version?: number })[];
}> {
  const { session } = client;
  client.apply(session.listPages());
  await client.until("the pages", () => settled(session.pages.status, session.pages.loadingMore, "pages"));
  while (session.pages.more) {
    const before = session.pages.pages.length;
    client.apply(session.morePages());
    await client.until("more pages", () => (!session.pages.loadingMore && (session.pages.pages.length > before || !session.pages.more) ? true : undefined));
  }
  const { store, pages } = session.pages;
  const read: (ListedPage & { article?: string; version?: number })[] = [];
  for (const page of pages) {
    const requestId = crypto.randomUUID();
    client.apply(session.getPage(requestId, { page: page.page }));
    const answered = await client.until("a page", () => client.of("page_article").find((event) => event.requestId === requestId));
    read.push(answered.outcome === "answered" ? { ...page, article: answered.read.article, version: answered.read.version } : page);
  }
  client.apply(session.forgetPages());
  return { store, pages: read };
}

/** The thread: what the sync sent, then older messages back to the first, 20 at a time. */
export async function readThread(client: LabClient): Promise<readonly unknown[]> {
  const { session } = client;
  const bySeq = new Map<number, unknown>();
  const take = (): void => {
    for (const event of client.of("message")) {
      bySeq.set(event.message.seq, event.message);
    }
  };
  take();
  if (!session.takesMessagesAround) {
    return [...bySeq.values()];
  }
  for (;;) {
    const lowest = Math.min(...bySeq.keys());
    if (!Number.isFinite(lowest) || lowest <= 1 || bySeq.size >= MAX_MESSAGES) {
      break;
    }
    const requestId = crypto.randomUUID();
    client.apply(session.askMessagesAround(requestId, { seq: lowest, before: AROUND, after: 0 }));
    const answered = await client.until("older messages", () => client.of("messages_around").find((event) => event.requestId === requestId));
    if (answered.outcome !== "answered") {
      break;
    }
    const before = bySeq.size;
    for (const message of answered.page.messages) {
      bySeq.set(message.seq, message);
    }
    if (!answered.page.moreBefore || bySeq.size === before) {
      break;
    }
  }
  return [...bySeq.entries()].sort(([a], [b]) => a - b).map(([, message]) => message);
}

/** The Activity log, newest first, page by page. */
export async function readActivity(client: LabClient): Promise<readonly unknown[]> {
  const { session } = client;
  if (!session.takesActivity) {
    throw new LabFailure("your Sylo keeps no Activity log on this connection");
  }
  const all: unknown[] = [];
  let before: number | undefined;
  for (let page = 0; page < MAX_ACTIVITY_PAGES; page += 1) {
    const opId = crypto.randomUUID();
    client.apply(session.readActivity(opId, before));
    const answered = await client.until("the activity log", () => client.of("activity_page").find((event) => event.opId === opId));
    all.push(...answered.events);
    const oldest = answered.events.at(-1)?.seq;
    if (!answered.more || oldest === undefined) {
      break;
    }
    before = oldest;
  }
  return all;
}

/** The devices' own diagnostic log, newest first, page by page: each entry with its number, the device that sent it and its app. */
export async function readClientLogs(client: LabClient): Promise<readonly unknown[]> {
  const { session } = client;
  if (!session.takesClientLog) {
    throw new LabFailure("your Sylo keeps no diagnostic log of the devices on this connection");
  }
  const all: unknown[] = [];
  let before: number | undefined;
  for (let page = 0; page < MAX_CLIENT_LOG_PAGES; page += 1) {
    const opId = crypto.randomUUID();
    client.apply(session.readClientLog(opId, before === undefined ? {} : { before }));
    const answered = await client.until(
      "the devices' diagnostic log",
      () => client.of("client_log_page").find((event) => event.opId === opId) ?? client.of("journal_result").find((event) => event.opId === opId),
    );
    if (answered.kind === "journal_result") {
      throw new LabFailure(`your Sylo didn't read the devices' diagnostic log: ${answered.code ?? answered.outcome}`);
    }
    all.push(...answered.entries);
    const oldest = answered.entries.at(-1)?.seq;
    if (!answered.more || oldest === undefined) {
      break;
    }
    before = oldest;
  }
  return all;
}

/** The journal: seven days a page, newest first. */
export async function readJournal(client: LabClient): Promise<readonly unknown[]> {
  const { session } = client;
  if (!session.takesJournal) {
    throw new LabFailure("your Sylo keeps no journal on this connection");
  }
  const days: unknown[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_JOURNAL_PAGES; page += 1) {
    const opId = crypto.randomUUID();
    client.apply(session.listJournal(opId, before));
    const answered = await client.until("the journal", () => client.of("journal_page").find((event) => event.opId === opId));
    days.push(...answered.days);
    const oldest = (answered.days.at(-1) as { readonly day?: string } | undefined)?.day;
    if (!answered.more || oldest === undefined) {
      break;
    }
    before = oldest;
  }
  return days;
}

/** The to-do list as your Sylo last said it. */
export async function readTodos(client: LabClient): Promise<unknown> {
  const { session } = client;
  if (!session.takesTodos) {
    throw new LabFailure("your Sylo keeps no to-do list on this connection");
  }
  return client.until("the to-dos", () => session.todos);
}

/** The runs a thread or journal names: each message a task wrote carries its run, and each journal entry about one its `ref.run`. */
export function runsNamed(thread: readonly unknown[], days: readonly unknown[]): readonly string[] {
  const ids = new Set<string>();
  for (const message of thread) {
    const { runId } = message as { readonly runId?: unknown };
    if (typeof runId === "string") {
      ids.add(runId);
    }
  }
  for (const day of days) {
    for (const entry of (day as { readonly entries?: readonly { readonly ref?: { readonly run?: unknown } }[] }).entries ?? []) {
      if (typeof entry.ref?.run === "string") {
        ids.add(entry.ref.run);
      }
    }
  }
  return [...ids];
}

/**
 * How long a read your Sylo answered `busy` waits before it is asked again, and how often it is asked in all. Each run's detail is an op of the person's minute
 * (client protocol, rules 150 and 324: 60 in any 60 seconds, all their devices together), so an export of more runs than that is answered `busy` past the
 * minute's ops however idle your Sylo is; the tries span more than the minute, so the ops it counted have left it before the last.
 */
export const BUSY_WAIT_MS = 15_000;
export const BUSY_TRIES = 6;

const pauseFor = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/**
 * What each run did, as a device's task card opens it (`run_detail`, rule 322): its title, brief, steps, outcome and the chat it belongs to. A
 * run your Sylo no longer keeps, or one it refuses, is listed with the code it gave, so a gap reads as one rather than as a run that did nothing.
 * A `busy` answer is the person's minute of ops spent, not a refusal of the run: it is asked again once the minute has room (`BUSY_WAIT_MS`).
 */
export async function readRuns(client: LabClient, runIds: readonly string[], pause: (ms: number) => Promise<void> = pauseFor): Promise<readonly unknown[]> {
  const { session } = client;
  if (!session.takesJournal) {
    throw new LabFailure("your Sylo tells no run's detail on this connection");
  }
  const runs: unknown[] = [];
  for (const runId of runIds) {
    for (let tries = 1; ; tries++) {
      // A new op each time: the answer under an earlier one is still among the events, and would be read as this one's.
      const opId = crypto.randomUUID();
      client.apply(session.readRunDetail(opId, runId));
      const answered = await client.until(
        "a run's detail",
        () => client.of("run_detail").find((event) => event.opId === opId) ?? client.of("journal_result").find((event) => event.opId === opId),
      );
      if (answered.kind === "run_detail") {
        const { type: _, opId: __, ...detail } = answered.detail;
        runs.push(detail);
        break;
      }
      const code = answered.code ?? answered.outcome;
      if (code === "busy" && tries < BUSY_TRIES) {
        await pause(BUSY_WAIT_MS);
        continue;
      }
      runs.push({ runId, unavailable: code });
      break;
    }
  }
  return runs;
}

// ------------------------------------------------------------------------------------------------------------------------------- the folder

/** What every export's manifest says it is, so a folder that merely has a `manifest.json` of its own is never taken for an earlier export. */
const MANIFEST_TOOL = "sylo-chat-lab";
/** The most a file this tool reads or writes may hold: a page's article is far smaller, and a bigger one is not an export. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

/** What a folder's manifest says about its export, when it is one of ours. */
function readManifest(path: string): { readonly env?: unknown; readonly account?: unknown } | undefined {
  try {
    const value = JSON.parse(readRegular(path)) as { tool?: unknown; env?: unknown; account?: unknown } | null;
    return value?.tool === MANIFEST_TOOL ? value : undefined;
  } catch {
    return undefined;
  }
}

function isOurManifest(path: string): boolean {
  return readManifest(path) !== undefined;
}

/** Whether `path` is inside a git work tree: the person's words don't belong in a repository, where a commit could publish them. */
function insideGitWork(path: string): boolean {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) {
      return true;
    }
    if (dir === parse(dir).root) {
      return false;
    }
  }
}

/** Makes `dir` at 0700 (or finds one this tool made before), refusing a folder that holds anything else, or sits in a git work tree. */
export function exportFolder(dir: string): string {
  const path = resolve(dir);
  if (insideGitWork(path)) {
    throw new LabFailure(`${path} is inside a git work tree: export somewhere that is not a repository`);
  }
  if (existsSync(path)) {
    const isMade = isOurManifest(join(path, "manifest.json"));
    if (!statSync(path).isDirectory() || (!isMade && readdirSync(path).length > 0)) {
      throw new LabFailure(`${path} exists and isn't an earlier export: name a new folder`);
    }
  } else {
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }
  chmodSync(path, 0o700);
  return path;
}

/** A regular file's text, never through a link, and never more than `MAX_FILE_BYTES`. */
function readRegular(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) {
      throw new LabFailure("a file in the folder isn't a regular file of a sensible size");
    }
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** Writes a file at 0600 without following a link someone left where it goes. */
export function putFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    throw new LabFailure(`couldn't write a file in the export folder: ${error instanceof Error && "code" in error ? String(error.code) : "failed"}`, {
      cause: error,
    });
  }
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  chmodSync(path, 0o600);
}

// A page's address as the client protocol writes it (rule 186): a kind, a slash and a slug. Anything else is never turned into a file name.
const PAGE_ADDRESS = /^[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The file name a page's article gets in `pages/`: `kind/slug` is `kind__slug.md`; an address of another shape is named by the page's id. */
export function pageFile(address: string, page: string): string {
  return PAGE_ADDRESS.test(address) ? `${address.replace("/", "__")}.md` : `page-${page.replaceAll(/[^A-Za-z0-9_-]/g, "")}.md`;
}

/** Reads the parts asked for into `dir`, and says how many of each. */
export async function exportAll(io: LabIo, dir: string, parts: readonly Part[]): Promise<Counts> {
  const path = exportFolder(dir);
  const counts: Partial<Record<Part, number | "unavailable">> = {};
  const unavailable = (part: Part, error: unknown): void => {
    if (!(error instanceof LabFailure)) {
      throw error;
    }
    counts[part] = "unavailable";
  };
  // The runs part names the runs the thread and journal read here name, reading the thread itself when this export doesn't.
  let thread: readonly unknown[] | undefined;
  let days: readonly unknown[] = [];
  for (const part of parts) {
    try {
      switch (part) {
        case "thread": {
          thread = await readThread(io.client);
          putFile(join(path, "thread.json"), `${JSON.stringify(thread, null, 2)}\n`);
          counts.thread = thread.length;
          break;
        }
        case "notes": {
          const { notes } = await readNotes(io.client);
          putFile(join(path, "notes.json"), `${JSON.stringify(notes, null, 2)}\n`);
          counts.notes = notes.length;
          break;
        }
        case "pages": {
          const { pages } = await readPages(io.client);
          putFile(join(path, "pages.json"), `${JSON.stringify(pages, null, 2)}\n`);
          for (const page of pages) {
            if (page.article !== undefined) {
              putFile(join(path, "pages", pageFile(page.address, page.page)), page.article);
            }
          }
          counts.pages = pages.length;
          break;
        }
        case "todos": {
          const todos = await readTodos(io.client);
          putFile(join(path, "todos.json"), `${JSON.stringify(todos, null, 2)}\n`);
          counts.todos = Array.isArray((todos as { items?: unknown }).items) ? (todos as { items: unknown[] }).items.length : 0;
          break;
        }
        case "activity": {
          const events = await readActivity(io.client);
          putFile(join(path, "activity.json"), `${JSON.stringify(events, null, 2)}\n`);
          counts.activity = events.length;
          break;
        }
        case "logs": {
          const entries = await readClientLogs(io.client);
          putFile(join(path, "logs.json"), `${JSON.stringify(entries, null, 2)}\n`);
          counts.logs = entries.length;
          break;
        }
        case "journal": {
          days = await readJournal(io.client);
          putFile(join(path, "journal.json"), `${JSON.stringify(days, null, 2)}\n`);
          counts.journal = days.length;
          break;
        }
        case "runs": {
          thread ??= await readThread(io.client);
          const runs = await readRuns(io.client, runsNamed(thread, days));
          putFile(join(path, "runs.json"), `${JSON.stringify(runs, null, 2)}\n`);
          counts.runs = runs.length;
          break;
        }
      }
    } catch (error) {
      unavailable(part, error);
    }
  }
  putFile(join(path, "manifest.json"), `${JSON.stringify({ tool: MANIFEST_TOOL, v: 1, env: io.env, account: io.account, at: Date.now(), counts }, null, 2)}\n`);
  record(io, "export", "done");
  return counts;
}

// ---------------------------------------------------------------------------------------------------------------------------------- changing

export type Outcome = { readonly outcome: "done" | "refused" | "offline" | "unknown"; readonly code?: string };

/** An outcome kept in the lab journal, content-free, and handed back. */
export function recordOutcome(io: LabIo, verb: string, kind: string, item: string | undefined, got: Outcome): Outcome {
  record(io, verb, got.outcome, { kind, ...(item === undefined ? {} : { item }), ...(got.code === undefined ? {} : { code: got.code }) });
  return got;
}

async function noteOutcome(client: LabClient, opId: string): Promise<Outcome> {
  const answered = await client.until("your Sylo's answer", () => client.of("note_result").find((event) => event.opId === opId));
  return { outcome: answered.outcome, ...(answered.code === undefined ? {} : { code: answered.code }) };
}

export async function addNote(io: LabIo, text: string, topic?: string): Promise<Outcome> {
  const opId = crypto.randomUUID();
  io.client.apply(io.client.session.addNote(opId, text, topic));
  return recordOutcome(io, "note.add", "note", undefined, await noteOutcome(io.client, opId));
}

/** What a change made on a version no longer current comes to: refused as your Sylo itself would, without sending it. */
const CHANGED: Outcome = { outcome: "refused", code: "changed" };

/** A note's change, made under the version the caller read (`version`): a note that has moved on since is refused (`changed`), never overwritten. */
export async function editNote(io: LabIo, target: NoteTarget, change: { readonly text: string } | { readonly topic: string }): Promise<Outcome> {
  const { store, notes } = await readNotes(io.client);
  const held = notes.find((note) => note.note === target.note);
  if (held === undefined || store === undefined) {
    throw new LabFailure(`note #${target.note} isn't in the notes your Sylo listed`);
  }
  if (held.version !== target.version) {
    return recordOutcome(io, "note.edit", "note", String(target.note), CHANGED);
  }
  const opId = crypto.randomUUID();
  io.client.apply(io.client.session.editNote(opId, store, held.note, target.version, change));
  return recordOutcome(io, "note.edit", "note", String(target.note), await noteOutcome(io.client, opId));
}

export interface NoteTarget {
  readonly note: number;
  /** The version the caller read it at. */
  readonly version: number;
}

export async function removeNotes(io: LabIo, targets: readonly NoteTarget[]): Promise<Outcome> {
  const { store, notes } = await readNotes(io.client);
  const unlisted = targets.find((target) => !notes.some((note) => note.note === target.note));
  if (unlisted !== undefined || store === undefined) {
    throw new LabFailure(`note #${unlisted?.note ?? targets[0]?.note} isn't in the notes your Sylo listed`);
  }
  const ids = targets.map((target) => target.note).join(",");
  if (targets.some((target) => notes.find((note) => note.note === target.note)?.version !== target.version)) {
    return recordOutcome(io, "note.remove", "note", ids, CHANGED);
  }
  const opId = crypto.randomUUID();
  io.client.apply(io.client.session.removeNotes(opId, store, { notes: targets.map(({ note, version }) => ({ note, version })) }));
  return recordOutcome(io, "note.remove", "note", ids, await noteOutcome(io.client, opId));
}

async function pageOutcome(client: LabClient, opId: string): Promise<Outcome> {
  const answered = await client.until("your Sylo's answer", () => client.of("page_result").find((event) => event.opId === opId));
  return { outcome: answered.outcome, ...(answered.code === undefined ? {} : { code: answered.code }) };
}

/** A page whole, by its id or its address (`kind/slug`). */
export async function readPage(
  client: LabClient,
  which: string,
): Promise<{
  readonly store: string;
  readonly page: string;
  readonly address: string;
  readonly title: string;
  readonly article: string;
  readonly version: number;
}> {
  const requestId = crypto.randomUUID();
  client.apply(client.session.getPage(requestId, which.includes("/") ? { address: which } : { page: which }));
  const answered = await client.until("the page", () => client.of("page_article").find((event) => event.requestId === requestId));
  if (answered.outcome !== "answered") {
    throw new LabFailure(`your Sylo gave no page for that name (${answered.outcome === "refused" ? answered.code : answered.outcome})`);
  }
  return answered.read;
}

/** A page's article written under the version the caller read (`version`): a page that has moved on since is refused (`changed`), never overwritten. */
export async function editPage(io: LabIo, which: string, article: string, version: number): Promise<Outcome & { readonly version?: number }> {
  const read = await readPage(io.client, which);
  if (read.version !== version) {
    return recordOutcome(io, "page.edit", "page", read.page, CHANGED);
  }
  const opId = crypto.randomUUID();
  io.client.apply(io.client.session.editPage(opId, read.store, { page: read.page, version }, article));
  const got = await pageOutcome(io.client, opId);
  const done = io.client.of("page_result").find((event) => event.opId === opId);
  recordOutcome(io, "page.edit", "page", read.page, got);
  return { ...got, ...(done?.version === undefined ? {} : { version: done.version }) };
}

export async function removePage(io: LabIo, which: string, version: number): Promise<Outcome> {
  const read = await readPage(io.client, which);
  if (read.version !== version) {
    return recordOutcome(io, "page.remove", "page", read.page, CHANGED);
  }
  const opId = crypto.randomUUID();
  io.client.apply(io.client.session.removePage(opId, read.store, read.page, version));
  return recordOutcome(io, "page.remove", "page", read.page, await pageOutcome(io.client, opId));
}

export async function setTodo(io: LabIo, id: string, done: boolean): Promise<Outcome> {
  const opId = crypto.randomUUID();
  await readTodos(io.client);
  io.client.apply(io.client.session.setTodo(opId, id, done, "hand"));
  const answered = await io.client.until("your Sylo's answer", () => io.client.of("todo_result").find((event) => event.opId === opId));
  return recordOutcome(io, "todo.set", "todo", id, {
    outcome: answered.outcome === "unsupported" ? "refused" : answered.outcome,
    ...(answered.code === undefined ? {} : { code: answered.code }),
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------- importing

export interface Plan {
  readonly addNotes: readonly { readonly text: string; readonly topic?: string }[];
  readonly editNotes: readonly { readonly note: number; readonly version: number; readonly text: string }[];
  readonly editPages: readonly { readonly address: string; readonly version: number; readonly article: string }[];
  /** What was left alone: notes already kept or gone, pages not in your Sylo, and notes and pages that changed since the export. */
  readonly skipped: { readonly notes: number; readonly pages: number; readonly changed: number };
}

/** A folder's JSON file as a list of objects, or none; a file that isn't one is refused without a word of it. */
export function listFile(path: string, what: string): readonly Readonly<Record<string, unknown>>[] {
  if (!existsSync(path)) {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(readRegular(path));
  } catch (error) {
    if (error instanceof LabFailure) {
      throw error;
    }
    throw new LabFailure(`${what} in the folder isn't JSON`, { cause: error });
  }
  if (!Array.isArray(value) || value.some((each) => typeof each !== "object" || each === null || Array.isArray(each))) {
    throw new LabFailure(`${what} in the folder isn't a list of objects`);
  }
  return value as readonly Readonly<Record<string, unknown>>[];
}

/**
 * What an export folder would change, and never more than what the person edited there: a note it lists with no id (a new one) whose words your
 * Sylo doesn't keep, a note or page whose words in the folder differ from what the export held, and which your Sylo still keeps at the version the
 * export read. Anything your Sylo, the phone or the person changed since is left alone and counted, so an old export never writes over newer work.
 * Nothing is sent.
 */
export async function planImport(io: LabIo, dir: string): Promise<Plan> {
  const path = checkedExport(io, dir);
  const { notes: live } = await readNotes(io.client);
  const planned = planNotes(listFile(join(path, "notes.json"), "notes.json"), live);
  const { editPages, skippedPages, changedPages } = await planPages(io, path);
  return {
    addNotes: planned.addNotes,
    editNotes: planned.editNotes,
    editPages,
    skipped: { notes: planned.skipped, pages: skippedPages, changed: planned.changed + changedPages },
  };
}

/** The folder `dir`, when it is an export from this account and environment; refused otherwise, so a plan never crosses accounts. */
export function checkedExport(io: LabIo, dir: string): string {
  const path = resolve(dir);
  const manifest = readManifest(join(path, "manifest.json"));
  if (manifest?.env !== io.env || manifest.account !== io.account) {
    throw new LabFailure("this folder isn't an export from this account and environment: export again from this account, then edit that folder");
  }
  return path;
}

type NoteVerdict =
  | { readonly kind: "skip" | "changed" | "same" }
  | { readonly kind: "add"; readonly add: Plan["addNotes"][number] }
  | { readonly kind: "edit"; readonly edit: Plan["editNotes"][number] };

/** What one note of the folder comes to against the notes your Sylo keeps now. */
function judgeNote(each: Readonly<Record<string, unknown>>, live: readonly ListedNote[], have: ReadonlySet<string>): NoteVerdict {
  const { note, version, text } = each;
  if (typeof text !== "string" || text === "") {
    return { kind: "skip" };
  }
  return note === undefined ? judgeNew(text, each.topic, have) : judgeKept(live, note, version, text);
}

/** A note the folder has no id for: a new one, unless your Sylo already keeps those words. */
function judgeNew(text: string, topic: unknown, have: ReadonlySet<string>): NoteVerdict {
  if (have.has(text)) {
    return { kind: "skip" };
  }
  return { kind: "add", add: { text, ...(typeof topic === "string" && topic !== "" ? { topic } : {}) } };
}

/** A note your Sylo keeps, against the version and words the folder holds for it. */
function judgeKept(live: readonly ListedNote[], note: unknown, version: unknown, text: string): NoteVerdict {
  const now = typeof note === "number" ? live.find((kept) => kept.note === note) : undefined;
  if (now === undefined || typeof version !== "number") {
    return { kind: "skip" };
  }
  if (now.text === text) {
    return { kind: "same" };
  }
  return now.version === version ? { kind: "edit", edit: { note: now.note, version, text } } : { kind: "changed" };
}

function planNotes(
  exported: readonly Readonly<Record<string, unknown>>[],
  live: readonly ListedNote[],
): { addNotes: Plan["addNotes"][number][]; editNotes: Plan["editNotes"][number][]; skipped: number; changed: number } {
  const have = new Set(live.map((note) => note.text));
  const planned = { addNotes: [] as Plan["addNotes"][number][], editNotes: [] as Plan["editNotes"][number][], skipped: 0, changed: 0 };
  for (const each of exported) {
    const verdict = judgeNote(each, live, have);
    if (verdict.kind === "add") {
      planned.addNotes.push(verdict.add);
    } else if (verdict.kind === "edit") {
      planned.editNotes.push(verdict.edit);
    } else if (verdict.kind === "skip") {
      planned.skipped += 1;
    } else if (verdict.kind === "changed") {
      planned.changed += 1;
    }
  }
  return planned;
}

async function planPages(io: LabIo, path: string): Promise<{ editPages: Plan["editPages"][number][]; skippedPages: number; changedPages: number }> {
  const exported = new Map(listFile(join(path, "pages.json"), "pages.json").map((page) => [page.address, page] as const));
  const pagesDir = join(path, "pages");
  const files = existsSync(pagesDir) ? readdirSync(pagesDir).filter((name) => name.endsWith(".md")) : [];
  const { pages } = await readPages(io.client);
  const editPages: Plan["editPages"][number][] = [];
  let skippedPages = 0;
  let changedPages = 0;
  for (const page of pages) {
    const wasRead = exported.get(page.address);
    const file = join(pagesDir, pageFile(page.address, page.page));
    if (!files.includes(pageFile(page.address, page.page)) || typeof wasRead?.version !== "number") {
      continue;
    }
    const article = readRegular(file);
    if (page.version !== wasRead.version) {
      changedPages += article === wasRead.article ? 0 : 1;
    } else if (page.article !== article) {
      editPages.push({ address: page.address, version: wasRead.version, article });
    }
  }
  const known = new Set(pages.map((page) => pageFile(page.address, page.page)));
  skippedPages = files.filter((name) => !known.has(name)).length;
  return { editPages, skippedPages, changedPages };
}

/** Sends a plan: notes added, edited, pages written, each under its own op and the version the export read, stopping at the first refusal. */
export async function applyImport(io: LabIo, plan: Plan): Promise<{ readonly notes: number; readonly pages: number; readonly refused?: string }> {
  let notes = 0;
  let pages = 0;
  for (const note of plan.addNotes) {
    const got = await addNote(io, note.text, note.topic);
    if (got.outcome !== "done") {
      return { notes, pages, refused: `a note: ${got.code ?? got.outcome}` };
    }
    notes += 1;
  }
  for (const note of plan.editNotes) {
    const got = await editNote(io, note, { text: note.text });
    if (got.outcome !== "done") {
      return { notes, pages, refused: `a note: ${got.code ?? got.outcome}` };
    }
    notes += 1;
  }
  for (const page of plan.editPages) {
    const got = await editPage(io, page.address, page.article, page.version);
    if (got.outcome !== "done") {
      return { notes, pages, refused: `a page: ${got.code ?? got.outcome}` };
    }
    pages += 1;
  }
  return { notes, pages };
}
