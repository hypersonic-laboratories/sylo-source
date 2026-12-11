// `pnpm chat lab record`: the sign-in lines of your Sylo's own record (client protocol, rules 166 to 170), read through the lab device with
// `diagnostics_list` and nothing else. The record is written in the Durable Object's own storage as each line is logged, so unlike Workers Logs
// (whose lines of a run arrive only when the alarm invocation that drives it ends, and are cut at its limits) it drops none. Content-free: an
// entry holds only an event name and codes. Only `box.signin` entries are printed. They are a class of their own in the record (the newest 3,000, apart from the newest 500 of
// every other event), so the entry numbers of the sign-in lines are no longer consecutive; a read has a gap when it stopped short of the time it was told to reach (the pages
// ran out first), or when the record had already let go of its oldest sign-in lines. Every line carries `run=<tag>`, so `groupByRun` reads a run's lines together after the fact,
// with no live watcher.
import { createHash } from "node:crypto";
import type { DiagnosticsEntry } from "@sylo/protocol/client/frames";
import type { LabClient } from "./lab-client.ts";
import { LabFailure } from "./lab-client.ts";

/** The only event this rig prints. */
export const RECORD_EVENT = "box.signin";
/** At most this many pages per read: the record keeps 3,000 sign-in entries and 500 of the rest, and a page holds 64. */
const MAX_PAGES = 60;
/** How many sign-in entries the record keeps (`SIGNIN_RECORD_LIMIT` of the edge): a read that ends with this many has reached the oldest it could. */
const SIGNIN_KEPT = 3000;

/** A content-free line of the record: its number, when, and its code fields. */
export interface RecordLine {
  readonly n: number;
  readonly at: string;
  readonly fields: DiagnosticsEntry["fields"];
}

/** One read of the record back to (not including) entry `after`: the sign-in lines oldest first, the newest number, and whether entries were lost. */
export interface RecordRead {
  readonly lines: readonly RecordLine[];
  readonly newest: number | undefined;
  /** The deployed edge's version, as the record's frame names it. */
  readonly version: string | undefined;
  /** The read stopped before it reached where it was told to (the pages ran out), or the record already held all the sign-in lines it keeps: the capture may not be whole. */
  readonly gap: boolean;
}

/** The page source, so the read is testable without a socket. */
export type PageOf = (
  before: number | undefined,
) => Promise<{ readonly entries: readonly DiagnosticsEntry[]; readonly more: boolean; readonly version?: string }>;

/** Where one read of the record stands: what was kept and the newest number. */
interface Reading {
  readonly kept: DiagnosticsEntry[];
  newest: number | undefined;
}

/** Takes one page's entries into `reading`, newest first; true when it reached the entry (or the time) the read was told to stop at. */
function takePage(reading: Reading, entries: readonly DiagnosticsEntry[], input: { readonly after?: number; readonly sinceMs?: number }): boolean {
  for (const entry of entries) {
    reading.newest ??= entry.n;
    const old = input.after !== undefined ? entry.n <= input.after : input.sinceMs !== undefined && entry.at < input.sinceMs;
    if (old) {
      return true;
    }
    if (entry.event === RECORD_EVENT) {
      reading.kept.push(entry);
    }
  }
  return false;
}

/** Reads the record newest first until entry `after` (or `sinceMs` when `after` is undefined) and keeps the `box.signin` lines. */
export async function readRecord(pageOf: PageOf, input: { readonly after?: number; readonly sinceMs?: number }): Promise<RecordRead> {
  const reading: Reading = { kept: [], newest: undefined };
  let before: number | undefined;
  let version: string | undefined;
  let reached = false;
  let ended = false;
  for (let page = 0; page < MAX_PAGES && !reached && !ended; page += 1) {
    const read = await pageOf(before);
    version ??= read.version;
    reached = takePage(reading, read.entries, input);
    const oldest = read.entries.at(-1)?.n;
    ended = !read.more || oldest === undefined;
    before = oldest;
  }
  // The pages ran out before the read reached where it was told to stop; or the whole record was read and it already held as many sign-in lines as it keeps, so older ones went.
  const short = !reached && !ended;
  const full = !reached && ended && reading.kept.length >= SIGNIN_KEPT;
  const lines = reading.kept.reverse().map((entry) => ({ n: entry.n, at: new Date(entry.at).toISOString(), fields: entry.fields }));
  return { lines, newest: reading.newest, version, gap: short || full };
}

/** A run's lines together, in the order the runs began; `tag` is the line's `run` field, `none` for a line logged before a run was known. */
export interface RecordRun {
  readonly tag: string;
  readonly lines: readonly RecordLine[];
}

/** The terminal steps of a run's sign-in: after one of these the run's lines have nothing more to say. */
const OVER = new Set(["signed_in", "stopped", "needs_step", "told", "run_end"]);
/** How long a run's last line may stand with the sign-in not over before the rig names it a stall: the attempt's clock is 6 minutes. */
export const STALL_MS = 7 * 60_000;

/** The salt of a thread's tag, the edge's `signinThreadTag` (apps/edge/src/box/signin-record.ts): the same constant, so a thread's id reads back its lines. */
const THREAD_SALT = "sylo-signin-record-thread-v1";

/** The tag the record writes for a chat thread (`thread=` of its runs' lines): 6 hex characters of the SHA-256 of its id with the record's salt. Never the id. */
export function threadTagOf(threadId: string): string {
  return createHash("sha256").update(`${THREAD_SALT}:${threadId}`).digest("hex").slice(0, 6);
}

/** The lines of the runs one chat thread holds: a run is the thread's when any of its lines carries `thread=<tag of the thread's id>` (the `hold_run` line does). */
export function linesOfThread(lines: readonly RecordLine[], threadId: string): RecordLine[] {
  const tag = threadTagOf(threadId);
  const runs = new Set(lines.filter((line) => line.fields.thread === tag).map((line) => String(line.fields.run ?? "none")));
  return lines.filter((line) => runs.has(String(line.fields.run ?? "none")));
}

export function groupByRun(lines: readonly RecordLine[], only?: string): RecordRun[] {
  const runs = new Map<string, RecordLine[]>();
  for (const line of lines) {
    const tag = String(line.fields.run ?? "none");
    if (only === undefined || tag === only) {
      const held = runs.get(tag);
      if (held === undefined) {
        runs.set(tag, [line]);
      } else {
        held.push(line);
      }
    }
  }
  return [...runs].map(([tag, each]) => ({ tag, lines: each }));
}

/** The header of a run in the printout: how many lines, from when, the last step, and a stall flag when it stopped short of an end for longer than the attempt's clock. */
export function runHeader(run: RecordRun, now: number): string {
  const last = run.lines.at(-1);
  const step = String(last?.fields.step ?? "none");
  // (a run may sign in at one site and begin another: only what came after its last `start` says whether this attempt is over)
  const began = run.lines.map((line) => line.fields.step).lastIndexOf("start");
  const over = run.lines.slice(Math.max(began, 0)).some((line) => OVER.has(String(line.fields.step)));
  const stalled = last !== undefined && !over && now - Date.parse(last.at) > STALL_MS;
  return `# run ${run.tag} lines ${run.lines.length} from ${run.lines[0]?.at ?? "none"} last ${step}${stalled ? " STALL" : ""}`;
}

/** The page source over the lab device: `diagnostics_list` and nothing else. */
export function pagesOver(client: LabClient): PageOf {
  return async (before) => {
    const { session } = client;
    if (!session.takesDiagnostics) {
      throw new LabFailure("your Sylo shows no record on this connection");
    }
    const requestId = crypto.randomUUID();
    client.apply(session.askDiagnostics(requestId, before));
    const answered = await client.until("your Sylo's record", () => client.of("diagnostics").find((event) => event.requestId === requestId));
    if (answered.outcome !== "answered") {
      throw new LabFailure(`your Sylo's record didn't come: ${answered.outcome}`);
    }
    const frame = answered.diagnostics;
    return { entries: frame.entries, more: frame.more, ...(frame.version === undefined ? {} : { version: frame.version }) };
  };
}

/** One printed line: the entry number, the time, and its code fields as `name=value`. */
export function lineText(line: RecordLine): string {
  const fields = Object.entries(line.fields)
    .map(([name, value]) => `${name}=${String(value)}`)
    .join(" ");
  return `${line.n} ${line.at} ${RECORD_EVENT} ${fields}`;
}

/** A run the replay bar flags: the entry number of the line that broke a rule, and the rule's fixed name. */
export interface RecordFlag {
  readonly tag: string;
  readonly n: number;
  readonly rule: (typeof CHECK_RULES)[number];
}

/**
 * The line sequences the sign-in must never write, the replay bar `lab record --check` holds a record to:
 * - `holders_before_page`: the Vault asked (`holders`) in an errand that named a provider before any page of the provider was read as a `chooser` or an `identifier`;
 * - `signed_in_unverified`: `signed_in`, or a `told` outcome of `signed_in` or `already`, with no `verify` of `signed_in` before it in the run;
 * - `end_unverified`: `run_end` in a sign-in run (one with a `start`) that has no `verify` line before it;
 * - `mail_none`: a look for an emailed code or link that took nothing (the mail the person is waiting on never came to a sign-in);
 * - `other_word`: any field the record had to write as `other`, which is only ever a defect (but not the `kind` of a `page` line: `other` is a page kind of its own);
 * - `site_refused` (G6): a sign-in he asked for was refused or answered with a question about the site: an `errand` line that says `site_bound=refused`, `asked` or `no` (but not the default mode's `stage=attempt` line) (words of
 *   older records; the errand now binds `typed`, `brand` or `hint` and never refuses), or a `told outcome=stopped` within 1 s of the run's first `errand` line with no `page` line between;
 * - `no_site_errand`: any `errand` line of a run that says `site_bound=none` (or `no` at `stage=provider`, in older records), not only the first: a door started an attempt with no site bound, so the errand owned only
 *   the provider stage and nothing ordered the rest;
 * - `vault_at_provider`: a `holder` or `filled` line while the run's last `page` line is a provider's page (`chooser`, `consent`, `identifier` or `password`): the Vault is never asked for a provider's login;
 * - `mail_resent`: two `link_sent` lines (a retry that waited writes `again=no` and is not one) in one run within ten minutes with no `filled` between: the person was mailed twice for one sign-in (the record has no site field, so two sites mailed in that time also flag: a diagnostic);
 * - `link_refused`: `failed code=unsafe_frame` after a `mail_found` in the run: the mail was found and the box refused its link;
 * - `unfillable_loop`: `not_offered why=wrong_kind` then `needs_step` with no `page` line that says `usable=no` between: the flow offered a form the box cannot fill, and handed the page back without reading it as not a form;
 * - `false_offer`: `way pick=asked` while the run's last `page` is `site_other`: the person was asked which way in on a page that shows no way in;
 * - `done_unverified`: a sign-in run (one with a `start`) that ends `run_end result=done` with no `told` outcome of `signed_in` or `already` before it (a run that ended `stopped` is not this);
 * - `via_lost`: an errand that owned only the provider stage with `via=none`, then a site page of fields, `fill_identifier`, `holders` and no `chooser`, `identifier` or `consent` page, and later `own_email`
 *   or `link_sent`: the first Vault ask was made on the site with no way stage, so the way the person named was lost (judged by the order of the steps alone).
 */
export const CHECK_RULES = [
  "holders_before_page",
  "signed_in_unverified",
  "end_unverified",
  "mail_none",
  "other_word",
  "site_refused",
  "no_site_errand",
  "done_unverified",
  "via_lost",
  "vault_at_provider",
  "mail_resent",
  "link_refused",
  "unfillable_loop",
  "false_offer",
] as const;

/** How long a sign-in mail stands before the run may ask for another (`MAIL_ONCE_MS` of the edge's errand). */
const MAIL_ONCE_MS = 10 * 60_000;
/** The page kinds of another company's sign-in pages. */
const PROVIDER_KINDS = new Set(["chooser", "consent", "identifier", "password"]);

/** The providers a `via` can name; `none` and `unknown` name none. */
const NO_PROVIDER = new Set(["none", "unknown"]);

/** What a run has shown so far, which the rules read. */
interface RunState {
  signsIn: boolean;
  namesProvider: boolean;
  sawProviderPage: boolean;
  verified: boolean;
  signedInSeen: boolean;
  /** An `errand` line was read in the run. */
  errandSeen: boolean;
  /** A `told` outcome of `signed_in` or `already` was read. */
  toldSignedIn: boolean;
  /** When the run's first `errand` line was written (ms), and whether a `page` line came after it. */
  firstErrandAt: number | undefined;
  pageAfterErrand: boolean;
  /** The kind of the run's last `page` line. */
  lastPage: string | undefined;
  /** When the run's `link_sent` lines that sent a mail were written (ms) since its last `filled`. */
  mailsSince: number[];
  /** A `mail_found` was read in the run. */
  mailFound: boolean;
  /** A `not_offered why=wrong_kind` was read, and no `page ... usable=no` since. */
  unfillable: boolean;
  /** The via-lost order so far: 0 nothing, 1 a provider-stage errand with `via=none`, 2 a site page of fields, 3 `fill_identifier`, 4 `holders` (reset by a provider page). */
  lost: 0 | 1 | 2 | 3 | 4;
}

/** The rules of the errand's site, the run's end and the way in kept (`site_refused`, `no_site_errand`, `done_unverified`, `via_lost`). */
function roundTwoRules(state: RunState, line: RecordLine): RecordFlag["rule"][] {
  const { fields } = line;
  const step = String(fields.step);
  const broken: RecordFlag["rule"][] = [];
  const bound = fields.site_bound;
  // (`no` is also the default mode's one line of where an attempt works, `stage=attempt`, which refuses nothing)
  if (step === "errand" && (bound === "asked" || bound === "refused" || (bound === "no" && fields.stage !== "attempt"))) {
    broken.push("site_refused");
  }
  // (a stop in the same second as the run's first errand line, with no page read between: the errand ended before it ran)
  if (
    step === "told" &&
    fields.outcome === "stopped" &&
    state.firstErrandAt !== undefined &&
    !state.pageAfterErrand &&
    Date.parse(line.at) - state.firstErrandAt <= 1_000 &&
    !broken.includes("site_refused")
  ) {
    broken.push("site_refused");
  }
  if (step === "errand" && (bound === "none" || (bound === "no" && fields.stage === "provider"))) {
    broken.push("no_site_errand");
  }
  if (step === "run_end" && state.signsIn && fields.result === "done" && !state.toldSignedIn) {
    broken.push("done_unverified");
  }
  if ((step === "own_email" || step === "link_sent") && state.lost === 4) {
    broken.push("via_lost");
  }
  broken.push(...roundFiveRules(state, line));
  return broken;
}

/** The later rules (`vault_at_provider`, `mail_resent`, `link_refused`, `unfillable_loop`, `false_offer`). */
function roundFiveRules(state: RunState, line: RecordLine): RecordFlag["rule"][] {
  const { fields } = line;
  const step = String(fields.step);
  const broken: RecordFlag["rule"][] = [];
  if ((step === "holder" || step === "filled") && state.lastPage !== undefined && PROVIDER_KINDS.has(state.lastPage)) {
    broken.push("vault_at_provider");
  }
  if (step === "link_sent" && fields.again !== "no") {
    const at = Date.parse(line.at);
    if (state.mailsSince.some((sent) => at - sent <= MAIL_ONCE_MS)) {
      broken.push("mail_resent");
    }
  }
  if (step === "failed" && fields.code === "unsafe_frame" && state.mailFound) {
    broken.push("link_refused");
  }
  if (step === "needs_step" && state.unfillable) {
    broken.push("unfillable_loop");
  }
  if (step === "way" && fields.pick === "asked" && state.lastPage === "site_other") {
    broken.push("false_offer");
  }
  return broken;
}

/** The rules a line breaks, given what its run has shown before it. */
function rulesBroken(state: RunState, line: RecordLine): RecordFlag["rule"][] {
  const { fields } = line;
  const broken: RecordFlag["rule"][] = [];
  const step = String(fields.step);
  if (Object.entries(fields).some(([key, value]) => value === "other" && !(step === "page" && key === "kind"))) {
    broken.push("other_word");
  }
  if (step === "holders" && state.namesProvider && !state.sawProviderPage) {
    broken.push("holders_before_page");
  }
  if ((step === "signed_in" || (step === "told" && (fields.outcome === "signed_in" || fields.outcome === "already"))) && !state.signedInSeen) {
    broken.push("signed_in_unverified");
  }
  if (step === "run_end" && state.signsIn && !state.verified) {
    broken.push("end_unverified");
  }
  if (step === "mail_none") {
    broken.push("mail_none");
  }
  broken.push(...roundTwoRules(state, line));
  return broken;
}

/** Where the run is in the order `via_lost` flags: a provider-stage errand with no way, a site page of fields, `fill_identifier`, `holders`; a provider's page starts it over. */
function learnLost(state: RunState, fields: RecordLine["fields"]): void {
  const at = (kind: unknown): boolean => fields.step === "page" && fields.kind === kind;
  if (fields.step === "page" && (at("chooser") || at("identifier") || at("consent"))) {
    state.lost = 0;
  } else if (fields.step === "errand" && fields.via === "none" && fields.stage === "provider" && state.lost === 0) {
    state.lost = 1;
  } else if (at("site_fields") && state.lost === 1) {
    state.lost = 2;
  } else if (fields.step === "fill_identifier" && state.lost === 2) {
    state.lost = 3;
  } else if (fields.step === "holders" && state.lost === 3) {
    state.lost = 4;
  }
}

/** What a line adds to what its run has shown. */
function learn(state: RunState, line: RecordLine): void {
  const { fields } = line;
  learnLost(state, fields);
  switch (fields.step) {
    case "start":
      state.signsIn = true;
      break;
    case "errand":
      state.namesProvider ||= !NO_PROVIDER.has(String(fields.via));
      state.errandSeen = true;
      state.firstErrandAt ??= Date.parse(line.at);
      break;
    case "page":
      state.pageAfterErrand = true;
      state.lastPage = String(fields.kind);
      if (fields.usable === "no") {
        state.unfillable = false;
      }
      state.sawProviderPage ||= fields.kind === "chooser" || fields.kind === "identifier";
      break;
    case "link_sent":
      if (fields.again !== "no") {
        state.mailsSince.push(Date.parse(line.at));
      }
      break;
    case "filled":
      state.mailsSince = [];
      break;
    case "mail_found":
      state.mailFound = true;
      break;
    case "not_offered":
      state.unfillable ||= fields.why === "wrong_kind";
      break;
    case "needs_step":
      state.unfillable = false;
      break;
    case "told":
      state.toldSignedIn ||= fields.outcome === "signed_in" || fields.outcome === "already";
      break;
    case "verify":
      state.verified = true;
      state.signedInSeen ||= fields.result === "signed_in";
      break;
    default:
      break;
  }
}

/** What each run of `lines` does that it must never: every line that breaks a rule, once per rule and line, oldest first. Lines of a run are in the order written. */
export function checkRuns(runs: readonly RecordRun[]): RecordFlag[] {
  const flags: RecordFlag[] = [];
  for (const run of runs) {
    const state: RunState = {
      signsIn: false,
      namesProvider: false,
      sawProviderPage: false,
      verified: false,
      signedInSeen: false,
      errandSeen: false,
      toldSignedIn: false,
      firstErrandAt: undefined,
      pageAfterErrand: false,
      lastPage: undefined,
      mailsSince: [],
      mailFound: false,
      unfillable: false,
      lost: 0,
    };
    for (const line of run.lines) {
      for (const rule of rulesBroken(state, line)) {
        flags.push({ tag: run.tag, n: line.n, rule });
      }
      learn(state, line);
    }
  }
  return flags;
}

/** One printed flag: `FLAG run=<tag> n=<entry> rule=<rule>`; a run the check passes prints nothing. */
export function flagText(flag: RecordFlag): string {
  return `FLAG run=${flag.tag} n=${flag.n} rule=${flag.rule}`;
}

/** The lines of a saved printout of the record (`lineText`'s shape), oldest first; a header, a blank or any other line is skipped. An entry saved twice is read once. */
export function parseRecordText(text: string): RecordLine[] {
  const seen = new Set<number>();
  const lines: RecordLine[] = [];
  for (const row of text.split(/\r?\n/u)) {
    const [, number, time, rest] = row.match(/^(\d+) (\S+) box\.signin (.*)$/u) ?? [];
    if (number === undefined || time === undefined || rest === undefined || seen.has(Number(number))) {
      continue;
    }
    seen.add(Number(number));
    const fields: Record<string, string | number | boolean> = {};
    for (const pair of rest.split(" ")) {
      const eq = pair.indexOf("=");
      if (eq > 0) {
        const value = pair.slice(eq + 1);
        fields[pair.slice(0, eq)] = /^\d+$/u.test(value) ? Number(value) : value;
      }
    }
    lines.push({ n: Number(number), at: time, fields });
  }
  return lines.toSorted((a, b) => a.n - b.n);
}
