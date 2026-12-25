// `pnpm chat people <step>`: one dev user as a scripted person of the People flows (./people.ts), signed in and enrolled as the terminal client
// always is (./credentials.ts). Two dev users, in two runs of it, link with each other against a deployment's backend with no phone; the run
// sheet is docs/ops/people-harness.md. Staging, a personal dev environment or a local stack only: the dev device's keys are a file, which
// production refuses. The steps with requests connect to the person's Sylo as well (./people-requests-cli.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SyloCrypto } from "@sylo/crypto";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { loadCore } from "./core-module.ts";
import { apiFor, type Credentials, credentialsFor, serverOf } from "./credentials.ts";
import { type IntentLog, unlockLog } from "./device.ts";
import { deviceCore, deviceIdentity, savedDevice } from "./enroll.ts";
import { LabClient, LabFailure } from "./lab-client.ts";
import { address, apiUrl, defaultUser, deploymentOf, ENVIRONMENTS, type Environment, UsageError } from "./options.ts";
import { CREATURES, PeopleError, PeopleStore, ScriptedPerson } from "./people.ts";
import { PeopleBackend, type PersonReason } from "./people-backend.ts";
import { type CardFace, identityLine, loadTestBuild, PeopleDevice } from "./people-device.ts";
import { RequestsPath } from "./people-path.ts";
import { PeersSigner, RequestsPerson } from "./people-requests.ts";
import { isRequestStep, mustBeTestRun, REASONS, REQUEST_ARITY, type RequestStep, refuseProduction, requestStep } from "./people-requests-cli.ts";
import { DevSession, diskFiles, type Files, SignInError } from "./sign-in.ts";

/** How long one wait for a Sylo lasts, a model's whole turn among them. */
const DEFAULT_WAIT_S = 120;
const MAX_WAIT_S = 900;

export const PEOPLE_HELP = `Usage: pnpm chat people <step> [--env staging|dev|local] [--api <url>] [--user <name>]

Steps, in the order a run takes them (docs/ops/people-harness.md):
  setup [--name <name>] [--creature <creature>]   a peers epoch, the peer card, the first line statement and your card, where missing
  terms <YYYY-MM-DD>                               record that this dev user accepted the Terms of that version
  invite [--print-link]                            make an invite; its link goes to a file of its own (printed only with --print-link)
  peek (--from <user> | --link-file <file>)        look at someone's invite: who invited you, changing nothing
  join (--from <user> | --link-file <file>)        join it
  sync                                             what the app does when it opens: complete links, read cards, read "Not them"
  label <who> <friends|family|trusted>             a private label: how much you share, never told to them
  card --name <name> [--creature <c>] [--birthday <MM-DD>]   a new card, put to every contact
  accept <who>                                     say OK to someone who joined your invite: photos wait for it
  photo <picture.jpg | none>                       your photo, put to every contact you said yes to; none takes it away
  remove <who>                                     remove a contact silently
  block <who>                                      block a contact
  not-them <who>                                   undo a join of your invite
  stop-sharing                                     cancel every open invite and remove every contact
  show                                             your contacts, then what the backend shows you
  snapshot <name>                                  keep what the backend shows you now
  unchanged <name>                                 compare with it; exit 1 when it changed

Requests and questions between people, through each one's own Sylo (staging and dev, bench-… and dev-… users alone):
  requests                                         open what came, then list what came in and what went out
  request <id>                                     one of them: its state, its words, its to-do
  tell <who> <text>                                have your Sylo send a request, by words said in chat
  ask <who> <text>                                 the same with a question
  take <id>                                        accept a request: it goes on your to-do list
  decline <id>                                     not now: they hear only that it was seen
  answer <id> <text>                               answer in words
  withdraw <id>                                    take back one you sent
  mute <who>, unmute <who>                         what they send comes and alerts nobody
  unblock <who>                                    take a block back; the two are linked again only through a new invite
  report <id> [--reason <reason>]                  report who sent it, with its signed items
  requests-run --user <a> --with <b>               the whole path between two users: pass or fail for each step, with its time

<who> is a contact's name as their card says it, or the start of their account id, and <id> the start of a card's id, as requests prints it.
--from reads the link file another dev user's invite step wrote on this computer.

  --env      staging (the default), dev or local
  --api      the backend (https://); SYLO_API_URL sets one
  --user     the dev user (default: SYLO_DEV_USER, else dev-me)
  --reason   ${REASONS.join(", ")} (the default)
  --timeout  the seconds one wait for your Sylo lasts (default: ${DEFAULT_WAIT_S})

Exit codes: 0 done; 1 the step didn't go through, or unchanged found a change; 2 bad arguments or no sign-in.`;

/** What these steps call themselves in `hello`. */
const PEOPLE_CLIENT = "sylo-chat-people/0.1.0";

export interface PeopleIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly output: { write(text: string): unknown };
  readonly files?: Files;
}

const STEPS = [
  ...(Object.keys(REQUEST_ARITY) as RequestStep[]),
  "setup",
  "terms",
  "invite",
  "peek",
  "join",
  "sync",
  "label",
  "card",
  "accept",
  "photo",
  "remove",
  "block",
  "not-them",
  "stop-sharing",
  "show",
  "snapshot",
  "unchanged",
] as const;
type Step = (typeof STEPS)[number];

export interface PeopleCommand {
  readonly step: Step;
  readonly args: readonly string[];
  readonly env: Environment;
  readonly api: string | undefined;
  readonly user: string;
  readonly from?: string;
  readonly linkFile?: string;
  readonly printLink: boolean;
  readonly face?: Partial<CardFace>;
  /** The other dev user of `requests-run`. */
  readonly other?: string;
  readonly reason?: PersonReason;
  readonly waitMs: number;
}

const ARITY: Readonly<Record<Step, number>> = {
  ...REQUEST_ARITY,
  setup: 0,
  terms: 1,
  invite: 0,
  peek: 0,
  join: 0,
  sync: 0,
  label: 2,
  card: 0,
  accept: 1,
  photo: 1,
  remove: 1,
  block: 1,
  "not-them": 1,
  "stop-sharing": 0,
  show: 0,
  snapshot: 1,
  unchanged: 1,
};

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

type Values = ReturnType<typeof parse>["values"];

export function parsePeopleArgs(argv: readonly string[], environ: Readonly<Record<string, string | undefined>>): PeopleCommand | "help" {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "bad arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help === true || positionals.length === 0) {
    return "help";
  }
  const [name, ...args] = positionals;
  const step = stepOf(name ?? "", args);
  const env = ENVIRONMENTS.find((each) => each === (values.env ?? "staging"));
  if (env === undefined) {
    throw new UsageError(`--env is one of ${ENVIRONMENTS.join(", ")}`);
  }
  const user = values.user ?? defaultUser(environ);
  checkUsers({ "--user": user, "--from": values.from, "--with": values.with });
  checkStep(step, args, values);
  mustBeTestRun({ env, step, users: [user, values.with], environ });
  return {
    step,
    args,
    env,
    api: values.api === undefined ? undefined : apiUrl(values.api, "--api"),
    user,
    ...given({ from: values.from, linkFile: values["link-file"], other: values.with, reason: reasonOf(values.reason) }),
    printLink: values["print-link"] === true,
    face: faceOf(values),
    waitMs: waitOf(values.timeout) * 1000,
  };
}

/** The options a command line gave, without those it left out. */
function given<T extends object>(options: T): { readonly [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)) as { readonly [K in keyof T]?: NonNullable<T[K]> };
}

function checkUsers(users: Readonly<Record<string, string | undefined>>): void {
  for (const [option, user] of Object.entries(users)) {
    if (user !== undefined && !USER_ID.test(user)) {
      throw new UsageError(`${option} takes a dev user's name: 1 to 64 letters, digits, - and _`);
    }
  }
}

function reasonOf(text: string | undefined): PersonReason | undefined {
  const reason = REASONS.find((each) => each === text);
  if (text !== undefined && reason === undefined) {
    throw new UsageError(`--reason is one of ${REASONS.join(", ")}`);
  }
  return reason;
}

function waitOf(text: string | undefined): number {
  const seconds = Number(text ?? DEFAULT_WAIT_S);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_WAIT_S) {
    throw new UsageError(`--timeout is a whole number of seconds from 1 to ${MAX_WAIT_S}`);
  }
  return seconds;
}

function stepOf(name: string, args: readonly string[]): Step {
  const step = STEPS.find((each) => each === name);
  if (step === undefined) {
    throw new UsageError(`no step ${name}: one of ${STEPS.join(", ")}`);
  }
  if (args.length !== ARITY[step]) {
    throw new UsageError(`${step} takes ${ARITY[step]} argument${ARITY[step] === 1 ? "" : "s"}`);
  }
  return step;
}

/** What one step asks of the options beside its arguments. */
function checkStep(step: Step, args: readonly string[], values: Values): void {
  if ((step === "peek" || step === "join") && (values.from === undefined) === (values["link-file"] === undefined)) {
    throw new UsageError(`${step} takes the link from --from <user> or --link-file <file>, one of the two`);
  }
  if (values.creature !== undefined && !(CREATURES as readonly string[]).includes(values.creature)) {
    throw new UsageError(`--creature is one of ${CREATURES.join(", ")}`);
  }
  if ((step === "requests-run") !== (values.with !== undefined)) {
    throw new UsageError("requests-run takes the other dev user with --with <user>, and no other step does");
  }
  if (step === "card" && values.name === undefined) {
    throw new UsageError("card takes --name");
  }
  if (step === "terms" && !/^\d{4}-\d{2}-\d{2}$/.test(args[0] ?? "")) {
    throw new UsageError("terms takes the version as YYYY-MM-DD");
  }
}

function faceOf(values: Values): Partial<CardFace> {
  return {
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.creature === undefined ? {} : { creature: values.creature }),
    ...(values.birthday === undefined ? {} : { birthday: values.birthday }),
  };
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      env: { type: "string" },
      api: { type: "string" },
      user: { type: "string" },
      from: { type: "string" },
      "link-file": { type: "string" },
      "print-link": { type: "boolean", default: false },
      name: { type: "string" },
      creature: { type: "string" },
      birthday: { type: "string" },
      with: { type: "string" },
      reason: { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
}

/** `~/.sylo/people-<env>.json`: each scripted person's contacts, invites and the keys that open their cards. Its owner's alone. */
export function peopleFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `people-${env}.json`);
}

/** `~/.sylo/people-link-<env>-<user>.txt`: the link of the user's newest invite, which holds its secret. */
export function linkFile(home: string, env: Environment, user: string): string {
  return join(home, MAINTAINER_STATE_FOLDER, `people-link-${env}-${user}.txt`);
}

/** Runs one step for one dev user; the exit code. */
export async function runPeople(argv: readonly string[], io: PeopleIo): Promise<number> {
  const say = (lines: readonly string[]): void => {
    for (const line of lines) {
      io.output.write(`${line}\n`);
    }
  };
  const command = parsePeopleArgs(argv, io.environ);
  if (command === "help") {
    say([PEOPLE_HELP]);
    return 0;
  }
  const files = io.files ?? diskFiles;
  try {
    const me = await signedIn(command, command.user, io, files);
    if (command.other !== undefined) {
      return await runPathWith(me, await signedIn(command, command.other, io, files), command, io, say);
    }
    const { step, args, reason } = command;
    if (isRequestStep(step)) {
      say(await connected(me, command, io, (requests) => requestStep(requests, step, args, reason)));
      return 0;
    }
    return await runStep(me, { ...command, step }, io, files, say);
  } catch (error) {
    if (error instanceof PeopleError || error instanceof LabFailure) {
      say([`${command.user}: ${error.message}`]);
      return 1;
    }
    throw error;
  }
}

/** Runs `during` on a connection to the person's Sylo that speaks requests and holds their contacts, and closes it. */
async function connected<T>(me: SignedIn, command: PeopleCommand, io: PeopleIo, during: (requests: RequestsPerson) => Promise<T>): Promise<T> {
  const requests = await connect(me, command, io);
  try {
    await requests.ready();
    return await during(requests);
  } finally {
    requests.line.close();
  }
}

async function connect(me: SignedIn, command: PeopleCommand, io: PeopleIo): Promise<RequestsPerson> {
  const { device, person, credentials, log } = me;
  const signer = new PeersSigner({ crypto: device.crypto, device: device.device, chain: device.chain, log });
  const url = address(command.env, undefined, io.home);
  refuseProduction(url);
  const line = await LabClient.connect({
    url,
    credentials: { ...credentials, signer: () => Promise.resolve(signer) },
    timeoutMs: command.waitMs,
    client: PEOPLE_CLIENT,
  }).catch((error: unknown) => {
    throw error instanceof LabFailure ? new PeopleError(`couldn't connect to ${person.user}'s Sylo: ${error.message}`, { cause: error }) : error;
  });
  return new RequestsPerson({ person, line, signer, waitMs: command.waitMs });
}

async function runPathWith(a: SignedIn, b: SignedIn, command: PeopleCommand, io: PeopleIo, say: (lines: readonly string[]) => void): Promise<number> {
  const first = await connect(a, command, io);
  try {
    const second = await connect(b, command, io);
    try {
      return (await new RequestsPath({ a: first, b: second, say: (line) => say([line]) }).run()) ? 0 : 1;
    } finally {
      second.line.close();
    }
  } finally {
    first.line.close();
  }
}

function pictureAt(path: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (error) {
    throw new PeopleError(`no picture at ${path}`, { cause: error });
  }
}

type OwnCommand = PeopleCommand & { readonly step: Exclude<Step, RequestStep> };

async function runStep(me: SignedIn, command: OwnCommand, io: PeopleIo, files: Files, say: (lines: readonly string[]) => void): Promise<number> {
  const { person } = me;
  const [first = "", second = ""] = command.args;
  const link = (): string => {
    const path = command.linkFile ?? linkFile(io.home, command.env, command.from ?? "");
    try {
      return files.readText(path);
    } catch (error) {
      throw new PeopleError(`no invite link at ${path}: run the invite step${command.from === undefined ? "" : ` as ${command.from}`} first`, { cause: error });
    }
  };
  switch (command.step) {
    case "setup":
      say(await person.setup({ name: command.face?.name ?? command.user, creature: command.face?.creature ?? "hedgehog" }));
      return 0;
    case "terms":
      say(await person.acceptTerms(first));
      return 0;
    case "invite": {
      const made = await person.invite();
      const path = linkFile(io.home, command.env, command.user);
      files.writeText(path, `${made.link}\n`);
      say([`invite ${made.id}: runs out ${new Date(made.expires).toISOString()}; its link is in ${path}`]);
      if (command.printLink) {
        say([made.link]);
      }
      return 0;
    }
    case "peek":
      say(await person.peek(link()));
      return 0;
    case "join":
      say(await person.join(link()));
      return 0;
    case "sync": {
      const lines = await person.sync();
      say(lines.length === 0 ? ["sync: nothing new"] : lines);
      return 0;
    }
    case "label":
      say(person.label(first, second));
      say(await person.keepRecords());
      return 0;
    case "card": {
      const was = person.state.card;
      say(
        await person.updateCard({
          name: command.face?.name ?? was?.name ?? command.user,
          creature: command.face?.creature ?? was?.creature ?? "hedgehog",
          ...(command.face?.birthday === undefined ? {} : { birthday: command.face.birthday }),
        }),
      );
      return 0;
    }
    case "accept":
      say(await person.accept(first));
      return 0;
    case "photo":
      say(await person.updatePhoto(first === "none" ? undefined : pictureAt(first)));
      return 0;
    case "remove":
      say(await person.remove(first));
      return 0;
    case "block":
      say(await person.block(first));
      say(await tellsBlock(me, command, io));
      return 0;
    case "not-them":
      say(await person.notThem(first));
      return 0;
    case "stop-sharing":
      say(await person.stopSharing());
      return 0;
    case "show":
      say(await person.show());
      return 0;
    case "snapshot":
      say(await person.snapshot(first));
      return 0;
    case "unchanged": {
      const compared = await person.unchanged(first);
      say(compared.lines);
      return compared.same ? 0 : 1;
    }
  }
}

/** The Sylo hears of a block as well (the people spec, rule 58); one that can't be reached now hears of it from the next step that connects. */
async function tellsBlock(me: SignedIn, command: PeopleCommand, io: PeopleIo): Promise<string[]> {
  if (command.env === "local") {
    return [];
  }
  try {
    return await connected(me, command, io, () => Promise.resolve([]));
  } catch (error) {
    if (error instanceof PeopleError || error instanceof LabFailure) {
      return [`${command.user}'s Sylo wasn't told yet: ${error.message}`];
    }
    throw error;
  }
}

/** A dev user signed in and enrolled: their steps, their device, and what a connection to their Sylo needs. */
interface SignedIn {
  readonly person: ScriptedPerson;
  readonly device: PeopleDevice;
  readonly credentials: Credentials;
  readonly log: IntentLog;
}

/** The dev user signed in and enrolled, their device over the chain the backend stores, and their kept state. */
async function signedIn(command: PeopleCommand, user: string, io: PeopleIo, files: Files): Promise<SignedIn> {
  const api = apiFor({ env: command.env, api: command.api, environ: io.environ, home: io.home });
  if (api === undefined) {
    throw new SignInError(`the People steps sign in at a backend: give its address with --api or SYLO_API_URL`);
  }
  refuseProduction(api);
  // The first token enrolls the terminal as the account's first device when it has none, as the chat itself does.
  const credentials = credentialsFor({ home: io.home, env: command.env, user, api, environ: io.environ });
  await credentials.token();
  const server = serverOf(io.environ);
  const input = { home: io.home, env: command.env, user, files, ...(server === undefined ? {} : { server }) };
  const session = new DevSession({ ...input, api, identity: () => deviceIdentity(input) });
  const core = deviceCore(await loadCore(), input);
  const test = SyloCrypto.instantiate(await loadTestBuild(), { environment: deploymentOf(command.env), allowTestInputs: true });
  const { device: dev } = savedDevice(core, input);
  let device: PeopleDevice | undefined;
  const backend = new PeopleBackend({ api, backendToken: async () => (await session.token()).backendToken }, (request) => {
    if (device === undefined) {
      throw new PeopleError("a write before the chain was read");
    }
    return device.prove(request, Date.now());
  });
  const heads = await backend.heads();
  if (!heads.ok) {
    throw new SignInError(`couldn't read ${user}'s chain: HTTP ${heads.status} (${heads.code})`);
  }
  const opened = PeopleDevice.open({ crypto: core, test, device: dev, heads: heads.value });
  if (!opened.ok) {
    throw new SignInError(`${user}'s stored chain doesn't open here: ${opened.code}`);
  }
  device = opened.device;
  const person = new ScriptedPerson({
    user,
    device,
    backend,
    store: new PeopleStore(files, peopleFile(io.home, command.env)),
    // A dev stack is staging's deployment (`deploymentOf`); a local build reads no link (the app's `linkHostFor`), so the script's own
    // links, which only it reads there, name staging's host too.
    linkHost: STAGING_LINK_HOST,
    lineMaker: identityLine,
  });
  // The other dev user's steps know this one for a test account by it.
  person.remembered();
  const log = unlockLog({ api, backendToken: async () => (await session.token()).backendToken });
  return { person, device, credentials, log };
}
