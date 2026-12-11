// `pnpm chat lab ...`: the lab device. The person's staging account is sealed, so an agent can read or change nothing in it unless one of the person's
// devices lets it. This joins this computer to the account as a full device, through the normal pairing a new phone uses and the person's one approval
// on their phone, named "Debug terminal" in their device list, revocable there; then reads and changes the account the way a device does.
import { appendFileSync, chmodSync, readFileSync, rmSync } from "node:fs";
import { parseArgs } from "node:util";
import { STAGING_EDGE_HOST } from "@sylo/protocol/deployments";
import { apiFor } from "./credentials.ts";
import { edgeOrigin } from "./lab-backend.ts";
import { LabClient, LabFailure } from "./lab-client.ts";
import {
  addNote,
  applyImport,
  editNote,
  editPage,
  exportAll,
  type LabIo,
  type NoteTarget,
  type Outcome,
  PARTS,
  type Part,
  planImport,
  readNotes,
  readPage,
  readPages,
  removeNotes,
  removePage,
  setTodo,
} from "./lab-commands.ts";
import { openLab } from "./lab-device.ts";
import { JoinEnded, joinLab } from "./lab-join.ts";
import { applyRebuild, draftRebuild, planRebuild, planUndo } from "./lab-rebuild.ts";
import { checkRuns, flagText, groupByRun, linesOfThread, lineText, type PageOf, pagesOver, parseRecordText, readRecord, runHeader } from "./lab-record.ts";
import { LAB_ENVIRONMENTS, LAB_LABEL, labFile, labJournalFile, readLab } from "./lab-store.ts";
import { address, apiUrl, devEdgeHost, type Environment, UsageError } from "./options.ts";
import { diskFiles, SignInError } from "./sign-in.ts";

export const LAB_HELP = `Usage:
  pnpm chat lab join   [--env staging|dev|local] [--api <url>] [--url <ws url>] [--label <name>]
  pnpm chat lab status [--env ...]
  pnpm chat lab export <folder> [--only thread,notes,pages,todos,activity,logs,journal,runs] [--env ...]
  pnpm chat lab notes
  pnpm chat lab note add <text> [--topic <topic>] | edit <id>@<version> <text> | topic <id>@<version> [topic] | remove <id>@<version> [...]
  pnpm chat lab pages
  pnpm chat lab page read <id or kind/slug> | edit <id or kind/slug> --version <n> (--file <file> | --stdin) | remove <id or kind/slug> --version <n>
  pnpm chat lab todo done <id> | open <id>
  pnpm chat lab import <folder> [--apply]
  pnpm chat lab rebuild <folder> [--draft --name <name> | --undo] [--apply]
  pnpm chat lab record [--since <minutes>] [--run <tag>] [--thread <id>] [--check] [--watch <file> --for <minutes>]
  pnpm chat lab record --check <file>...
  pnpm chat lab forget [--env ...]

The lab device is a full device of an existing account, joined through the normal pairing: join prints a code (and a link), you type or scan it in
the app on a phone that is already signed in (Settings, Devices), check it says "${LAB_LABEL}", and approve with your usual Face ID or passcode. Staging
(or a local stack) only: production refuses a device whose keys are a file.

  --env      staging (the default), dev (the personal dev environment) or local
  --api      the backend (https://); SYLO_API_URL sets one. Saved at join, so later commands need neither
  --url      the edge's websocket address, when it isn't the environment's own
  --label    what your device list calls it (default: ${LAB_LABEL})
  --only     export just these parts (default: all)
  --run      (record) one run's lines, by the run= tag the header of each run prints
  --thread   (record) the runs of one chat thread, by its id (the address bar's, never printed): the record tags each run's hold_run line with a salted hash of it
  --check    (record) names each run that wrote a line sequence the sign-in must never write (the Vault asked before the provider's page was read, "signed in" or a run's end with no
             verified check of the site, a run that ended done with no signed-in answer, a question asked about a site their words named, an errand that began with no site named, the way in lost
             before the first Vault ask, a mail look that took nothing, a value written as "other") as FLAG lines, and exits 1 when there are any; with files, reads those saved
             printouts of the record instead of your Sylo's (no lab device needed)
  --timeout  seconds a command waits for your Sylo (default 60; join waits ten minutes)
  --json     (reads) print machine-readable JSON, which is the default for notes, pages and exports

Keys and the session are kept in ~/.sylo/lab-<env>.json (mode 600); what this terminal changed is kept, content-free, in ~/.sylo/lab-journal-<env>.jsonl.
To revoke it: remove "${LAB_LABEL}" from Settings, Devices on your phone, or run forget here to delete only this computer's copy.
A change is made under the version you read: a note is <id>@<version> (both are in \`lab notes\`) and a page takes --version <n> (\`page read\` says it). One
that moved on since is refused as \`changed\` and nothing is written. \`import\` only shows what it would change unless you pass --apply, and it changes only
what you edited in the folder and your Sylo still keeps at the version the export read.
\`rebuild\` reads rebuild.json in an export folder, a reviewed list: {"note","version","text"} rewrites a note under its id (who wrote it and
its sources stay; "about" sets its subjects), {"note","version","drop":true} removes one, {"text","about"} adds one as the person's, {"address","version","drop":true}
removes a page for the page pass to write again. \`--draft --name <name>\` writes a first list (each note said of the person by name, and the
notes to decide on marked "review"); \`--undo\` plans putting back the notes of an export taken before. Only counts print; --apply sends it.
Exit codes: 0 done; 1 your Sylo or the join refused (the JSON says why); 2 setup: bad arguments, no lab device, a removed device, or a command that
could not finish (the reason is on stderr).`;

interface Io {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly output: NodeJS.WritableStream;
  readonly input: NodeJS.ReadableStream;
}

const OPTIONS = {
  env: { type: "string" },
  api: { type: "string" },
  url: { type: "string" },
  label: { type: "string" },
  only: { type: "string" },
  topic: { type: "string" },
  file: { type: "string" },
  stdin: { type: "boolean", default: false },
  apply: { type: "boolean", default: false },
  draft: { type: "boolean", default: false },
  undo: { type: "boolean", default: false },
  name: { type: "string" },
  version: { type: "string" },
  timeout: { type: "string" },
  since: { type: "string" },
  run: { type: "string" },
  thread: { type: "string" },
  check: { type: "boolean", default: false },
  watch: { type: "string" },
  for: { type: "string" },
  json: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

function environment(value: string | undefined): Environment {
  const env = value ?? "staging";
  if (!(LAB_ENVIRONMENTS as readonly string[]).includes(env)) {
    throw new UsageError(`--env is one of ${LAB_ENVIRONMENTS.join(", ")}: the lab device never joins production`);
  }
  return env as Environment;
}

/** Whether `text` has a control character or a line or paragraph separator, which a device's label may not (crypto objects spec, rule 109). */
function hasForbiddenCharacter(text: string): boolean {
  return [...text].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
  });
}

function labelText(text: string): string {
  const length = [...text].length;
  if (length < 1 || length > 64 || hasForbiddenCharacter(text)) {
    throw new UsageError("--label takes 1 to 64 characters with no control character");
  }
  return text;
}

function say(io: Io, line: string): void {
  io.output.write(`${line}\n`);
}

function json(io: Io, value: unknown): void {
  say(io, JSON.stringify(value, null, 2));
}

async function stdinText(input: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function timeoutOf(text: string | undefined): number {
  const ms = (text === undefined ? 60 : Number(text)) * 1000;
  if (!(ms > 0 && ms <= 3_600_000)) {
    throw new UsageError("--timeout takes seconds, more than 0 and at most 3600");
  }
  return ms;
}

/** Runs one `lab` command to its exit code. */
export async function runLab(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help || command === undefined) {
    say(io, LAB_HELP);
    return values.help ? 0 : 2;
  }
  if (command === "record" && values.check && rest.length > 0) {
    return checkFiles(io, rest, values.run, values.thread);
  }
  const env = environment(values.env);
  const timeoutMs = timeoutOf(values.timeout);
  const url = address(env, values.url ?? savedUrl(io, env, command), io.home);
  keepToEnvironment(env, url, values.api ?? io.environ.SYLO_API_URL, io.home);
  const edge = edgeOrigin(url);
  switch (command) {
    case "join":
      return join(io, { env, url, edge, ...(values.label === undefined ? {} : { label: labelText(values.label) }), api: values.api });
    case "status":
      return status(io, env, edge);
    case "forget":
      return forget(io, env);
    default:
      break;
  }
  const device = await openLab({ home: io.home, env, edge });
  const client = await LabClient.open({ url, credentials: device.credentials, timeoutMs });
  const lab: LabIo = { client, home: io.home, env, account: device.record.account };
  try {
    return await act(io, lab, command, rest, values);
  } finally {
    client.close();
    device.close();
  }
}

/** The edge address the lab device joined with, for every command after `join`; `forget` must work on a lab file that no longer reads. */
function savedUrl(io: Io, env: Environment, command: string): string | undefined {
  return command === "join" || command === "forget" ? undefined : readLab(diskFiles, io.home, env)?.url;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
// Staging's domain, the edge's host less its first label: every staging host ends in "." and this. A table without that shape refuses more.
const STAGING_DOMAIN = STAGING_EDGE_HOST.slice(STAGING_EDGE_HOST.indexOf(".") + 1);

/** Dev's edge is the one host ~/.sylo/dev-env.json names, over wss; its backend is over https and never under the production domain. */
function keepToDev(edgeHost: string, edgeProtocol: string, apiHost: string | undefined, api: string | undefined, home: string): void {
  if (edgeHost !== devEdgeHost(home) || edgeProtocol !== "wss:") {
    throw new UsageError("--env dev reaches only the dev edge (the host in ~/.sylo/dev-env.json) over wss://");
  }
  if (apiHost !== undefined && (apiHost === "sylo.im" || apiHost.endsWith(".sylo.im"))) {
    throw new UsageError("the backend address is under sylo.im: --env dev never reaches production or staging");
  }
  if (api !== undefined && api !== "" && new URL(apiUrl(api)).protocol !== "https:") {
    throw new UsageError("the dev backend is reached over https");
  }
}

/**
 * The lab device only ever talks to the environment it says: a local stack is on this computer, and staging's edge is under staging's domain and
 * its backend is over https and not under the production domain. A shell that holds a production address by mistake is refused before any request.
 */
function keepToEnvironment(env: Environment, url: string, api: string | undefined, home: string): void {
  const edgeHost = new URL(url).hostname;
  const edgeProtocol = new URL(url).protocol;
  const apiHost = api === undefined || api === "" ? undefined : new URL(apiUrl(api)).hostname;
  if (env === "local") {
    if (!LOOPBACK.has(edgeHost) || (apiHost !== undefined && !LOOPBACK.has(apiHost))) {
      throw new UsageError("--env local reaches only this computer (127.0.0.1 or localhost)");
    }
    return;
  }
  if (env === "dev") {
    keepToDev(edgeHost, edgeProtocol, apiHost, api, home);
    return;
  }
  keepToStaging(edgeHost, edgeProtocol, apiHost, api);
}

/** Staging's edge is under staging's domain over wss, and its backend is over https and not under the production domain. */
function keepToStaging(edgeHost: string, edgeProtocol: string, apiHost: string | undefined, api: string | undefined): void {
  const isStagingHost = (host: string): boolean => host.endsWith(`.${STAGING_DOMAIN}`);
  if (!isStagingHost(edgeHost)) {
    throw new UsageError(`--env staging reaches only the staging edge (under ${STAGING_DOMAIN})`);
  }
  if (edgeProtocol !== "wss:") {
    throw new UsageError("--env staging reaches the edge over wss://");
  }
  if (apiHost !== undefined && (apiHost === "sylo.im" || (apiHost.endsWith(".sylo.im") && !isStagingHost(apiHost)))) {
    throw new UsageError(`the backend address is under sylo.im but not ${STAGING_DOMAIN}: the lab device never reaches production`);
  }
  if (api !== undefined && api !== "" && new URL(apiUrl(api)).protocol !== "https:") {
    throw new UsageError("the staging backend is reached over https");
  }
}

function parse(argv: readonly string[]) {
  return parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: OPTIONS });
}

async function join(io: Io, input: { env: Environment; url: string; edge: string; label?: string; api: string | undefined }): Promise<number> {
  const api = apiFor({ env: input.env, api: input.api === undefined ? undefined : apiUrl(input.api), environ: io.environ, home: io.home });
  if (api === undefined) {
    throw new UsageError("join needs the backend's address: --api <https://...> or SYLO_API_URL (GitHub's STAGING_API_URL variable holds staging's)");
  }
  if (readLab(diskFiles, io.home, input.env) !== undefined) {
    throw new UsageError(`this computer already has a lab device for ${input.env}: run forget first (and remove it from your phone's device list), or use it`);
  }
  const label = input.label ?? LAB_LABEL;
  say(io, `Joining as "${label}". On your phone, in Sylo: Settings, Devices, add a device, and type this code.`);
  try {
    const record = await joinLab({
      home: io.home,
      env: input.env,
      api,
      edge: input.edge,
      url: input.url,
      label,
      shown: (code) => {
        say(io, "");
        say(io, `  ${code.display}`);
        if (code.link !== undefined) {
          say(io, `  ${code.link}`);
        }
        say(io, `  works for under a minute; a new code replaces it. Check the phone says "${label}" and where, then approve.`);
      },
      waiting: () => say(io, "Code accepted. Waiting for you to approve on the phone..."),
    });
    say(io, `Joined. "${record.label}" is on your device list and signs in for ${input.env} only; keys are in ${labFile(io.home, input.env)} (mode 600).`);
    say(io, "Revoke it any time: remove it from Settings, Devices on your phone.");
    return 0;
  } catch (error) {
    if (error instanceof JoinEnded) {
      say(io, error.message);
      return 1;
    }
    throw error;
  }
}

async function status(io: Io, env: Environment, edge: string): Promise<number> {
  const record = readLab(diskFiles, io.home, env);
  if (record === undefined) {
    say(io, `no lab device for ${env} on this computer: pnpm chat lab join --env ${env}`);
    return 2;
  }
  try {
    const device = await openLab({ home: io.home, env, edge });
    device.close();
    say(io, `"${record.label}" is on the account's device list and its session works (${env}, backend ${new URL(record.api).host}).`);
    return 0;
  } catch (error) {
    if (error instanceof SignInError) {
      say(io, error.message);
      return 1;
    }
    throw error;
  }
}

/** `--since` and `--for` are minutes, up to a day. */
function minutesOf(value: string | undefined, fallback: number): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 24 * 60) {
    throw new UsageError("--since and --for take minutes, up to a day");
  }
  return parsed;
}

/** The `box.signin` lines of the record, read with `diagnostics_list` only; `--watch` appends each new one to a file until `--for` ends. */
async function showRecord(io: Io, client: LabClient, values: ReturnType<typeof parse>["values"]): Promise<number> {
  const pageOf = pagesOver(client);
  const sinceMs = Date.now() - minutesOf(values.since, 30) * 60_000;
  if (values.watch !== undefined) {
    return await watchRecord(io, pageOf, values.watch, sinceMs, Date.now() + minutesOf(values.for, 60) * 60_000);
  }
  const read = await readRecord(pageOf, { sinceMs });
  say(io, `# edge ${read.version ?? "unknown"} newest ${read.newest ?? "none"} gap ${read.gap}`);
  // Each run's lines together (the tag in `run=`), the oldest run first; `--run <tag>` shows one.
  const runs = groupByRun(values.thread === undefined ? read.lines : linesOfThread(read.lines, values.thread), values.run);
  for (const run of runs) {
    say(io, runHeader(run, Date.now()));
    for (const line of run.lines) {
      say(io, lineText(line));
    }
  }
  const flagged = values.check ? sayFlags(io, runs) : 0;
  return read.gap || flagged > 0 ? 1 : 0;
}

/** Prints the flags of `runs` (`checkRuns`) and how many runs they name; the number of runs flagged. */
function sayFlags(io: Io, runs: ReturnType<typeof groupByRun>): number {
  const flags = checkRuns(runs);
  for (const flag of flags) {
    say(io, flagText(flag));
  }
  const tags = new Set(flags.map((flag) => flag.tag));
  say(io, `# check: ${runs.length} runs, ${tags.size} flagged`);
  return tags.size;
}

/** `record --check <file>...`: the replay bar over saved printouts of the record, read offline (an entry saved twice is read once). */
function checkFiles(io: Io, files: readonly string[], only: string | undefined, thread: string | undefined): number {
  const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const lines = parseRecordText(text);
  return sayFlags(io, groupByRun(thread === undefined ? lines : linesOfThread(lines, thread), only)) > 0 ? 1 : 0;
}

/** Appends each new line of the record to `file` every 10 seconds until `until`, and says when a read left a hole. */
async function watchRecord(io: Io, pageOf: PageOf, file: string, sinceMs: number, until: number): Promise<number> {
  let after: number | undefined;
  let gaps = 0;
  while (Date.now() < until) {
    const read = await readRecord(pageOf, after === undefined ? { sinceMs } : { after });
    const lines = read.lines.map(lineText);
    if (after === undefined) {
      lines.unshift(`# edge ${read.version ?? "unknown"} from ${new Date(sinceMs).toISOString()}`);
    }
    if (read.gap) {
      gaps += 1;
      lines.push(`# GAP before ${read.newest ?? "?"}`);
    }
    if (lines.length > 0) {
      appendFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
      // (an existing file keeps the mode it had when it was created)
      chmodSync(file, 0o600);
    }
    after = read.newest ?? after;
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }
  say(io, `watched until ${new Date(until).toISOString()}, gaps ${gaps}`);
  return gaps > 0 ? 1 : 0;
}

function forget(io: Io, env: Environment): number {
  rmSync(labFile(io.home, env), { force: true });
  say(io, `Deleted this computer's lab device for ${env}. It stays on your device list until you remove it in Settings, Devices on your phone.`);
  say(io, `(Its journal, ${labJournalFile(io.home, env)}, is kept.)`);
  return 0;
}

async function act(io: Io, lab: LabIo, command: string, rest: readonly string[], values: ReturnType<typeof parse>["values"]): Promise<number> {
  const [sub, ...args] = rest;
  switch (command) {
    case "record":
      return showRecord(io, lab.client, values);
    case "export": {
      const [folder] = rest;
      if (folder === undefined) {
        throw new UsageError("export takes a folder: pnpm chat lab export <folder>");
      }
      json(io, await exportAll(lab, folder, partsOf(values.only)));
      return 0;
    }
    case "notes": {
      json(io, (await readNotes(lab.client)).notes);
      return 0;
    }
    case "pages": {
      json(io, (await readPages(lab.client)).pages);
      return 0;
    }
    case "note":
      return report(io, await noteCommand(lab, sub, args, values.topic));
    case "page":
      return pageCommand(io, lab, sub, args, values);
    case "todo": {
      const [id] = args;
      if ((sub !== "done" && sub !== "open") || id === undefined) {
        throw new UsageError("todo takes done <id> or open <id>");
      }
      return report(io, await setTodo(lab, id, sub === "done"));
    }
    case "import": {
      const [folder] = rest;
      if (folder === undefined) {
        throw new UsageError("import takes a folder from export: pnpm chat lab import <folder> [--apply]");
      }
      const plan = await planImport(lab, folder);
      const counts = { addNotes: plan.addNotes.length, editNotes: plan.editNotes.length, editPages: plan.editPages.length, skipped: plan.skipped };
      if (!values.apply) {
        json(io, { applied: false, ...counts });
        return 0;
      }
      const done = await applyImport(lab, plan);
      json(io, { ...counts, ...done });
      return done.refused === undefined ? 0 : 1;
    }
    case "rebuild":
      return rebuildCommand(io, lab, rest, values);
    default:
      throw new UsageError(`there's no lab command ${command}: pnpm chat lab --help lists them`);
  }
}

/** `rebuild <folder>`: a reviewed plan of the notes shown, or sent with --apply; --draft writes a first plan, --undo plans putting an export back. */
async function rebuildCommand(io: Io, lab: LabIo, rest: readonly string[], values: ReturnType<typeof parse>["values"]): Promise<number> {
  const [folder] = rest;
  if (folder === undefined) {
    throw new UsageError("rebuild takes a folder from export: pnpm chat lab rebuild <folder> [--draft --name <name> | --undo] [--apply]");
  }
  if (values.draft) {
    if (values.name === undefined || values.name.trim() === "") {
      throw new UsageError("rebuild --draft takes --name, the name the person goes by");
    }
    json(io, draftRebuild(lab, folder, values.name.trim()));
    return 0;
  }
  const plan = values.undo ? await planUndo(lab, folder) : await planRebuild(lab, folder);
  const counts = {
    rewrite: plan.rewrite.length,
    drop: plan.drop.length,
    add: plan.add.length,
    dropPages: plan.dropPages.length,
    done: plan.done,
    changed: plan.changed,
  };
  if (!values.apply) {
    json(io, { applied: false, ...counts });
    return 0;
  }
  const done = await applyRebuild(lab, plan);
  json(io, { ...counts, ...done });
  return done.refused === undefined ? 0 : 1;
}

function partsOf(text: string | undefined): readonly Part[] {
  if (text === undefined) {
    return PARTS;
  }
  const names = text.split(",").map((name) => name.trim());
  const unknown = names.find((name) => !(PARTS as readonly string[]).includes(name));
  if (unknown !== undefined) {
    throw new UsageError(`--only takes ${PARTS.join(", ")}`);
  }
  // In the order of PARTS, so the runs come after the thread and journal that name them.
  return PARTS.filter((part) => names.includes(part));
}

const NOTE_TARGET = /^([1-9][0-9]{0,14})@([0-9]{1,15})$/;

/** `12@3`: a note's id and the version it was read at, which a change is made under (a note that moved on since is refused, never overwritten). */
function noteTarget(word: string | undefined): NoteTarget | undefined {
  const match = word === undefined ? null : NOTE_TARGET.exec(word);
  return match === null ? undefined : { note: Number(match[1]), version: Number(match[2]) };
}

async function noteCommand(lab: LabIo, sub: string | undefined, args: readonly string[], topic: string | undefined): Promise<Outcome> {
  const target = noteTarget(args[0]);
  switch (sub) {
    case "add": {
      if (args.length === 0) {
        throw new UsageError("note add takes the note's words");
      }
      return addNote(lab, args.join(" "), topic);
    }
    case "edit":
      if (target === undefined || args.length < 2) {
        throw new UsageError("note edit takes <id>@<version> (both are in `lab notes`) and the new words");
      }
      return editNote(lab, target, { text: args.slice(1).join(" ") });
    case "topic":
      if (target === undefined) {
        throw new UsageError("note topic takes <id>@<version> and a topic (none takes the topic away)");
      }
      return editNote(lab, target, { topic: args.slice(1).join(" ") });
    case "remove": {
      const targets = args.map(noteTarget);
      if (targets.length === 0 || targets.some((each) => each === undefined)) {
        throw new UsageError("note remove takes one or more <id>@<version>");
      }
      return removeNotes(lab, targets as NoteTarget[]);
    }
    default:
      throw new UsageError("note takes add, edit, topic or remove");
  }
}

/** `--version`: the version a page was read at (`page read` says it), which a change is made under. */
function pageVersion(text: string | undefined): number {
  if (text === undefined || !/^[0-9]{1,15}$/.test(text)) {
    throw new UsageError(
      "page edit and page remove take --version <n>: the version `page read` gave, so a page that moved on since is refused, never overwritten",
    );
  }
  return Number(text);
}

async function pageCommand(io: Io, lab: LabIo, sub: string | undefined, args: readonly string[], values: ReturnType<typeof parse>["values"]): Promise<number> {
  const [which] = args;
  if (which === undefined) {
    throw new UsageError("page takes read, edit or remove, and a page's id or kind/slug");
  }
  switch (sub) {
    case "read":
      json(io, await readPage(lab.client, which));
      return 0;
    case "edit": {
      if (values.file === undefined && !values.stdin) {
        throw new UsageError("page edit takes the new article from --file <file> or --stdin");
      }
      const version = pageVersion(values.version);
      const article = values.file === undefined ? await stdinText(io.input) : readFileSync(values.file, "utf8");
      return report(io, await editPage(lab, which, article, version));
    }
    case "remove":
      return report(io, await removePage(lab, which, pageVersion(values.version)));
    default:
      throw new UsageError("page takes read, edit or remove");
  }
}

function report(io: Io, outcome: Outcome): number {
  json(io, outcome);
  return outcome.outcome === "done" ? 0 : 1;
}

export { LabFailure };
