// `pnpm chat people <step>`: one dev user as a scripted person of the People flows (./people.ts), signed in and enrolled as the terminal client
// always is (./credentials.ts). Two dev users, in two runs of it, link with each other against a deployment's backend with no phone; the run
// sheet is docs/ops/people-harness.md. Staging, a personal dev environment or a local stack only: the dev device's keys are a file, which
// production refuses.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { SyloCrypto } from "@sylo/crypto";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { loadCore } from "./core-module.ts";
import { apiFor, credentialsFor, serverOf } from "./credentials.ts";
import { deviceCore, deviceIdentity, savedDevice } from "./enroll.ts";
import { defaultUser, deploymentOf, ENVIRONMENTS, type Environment, UsageError } from "./options.ts";
import { CREATURES, PeopleError, PeopleStore, ScriptedPerson } from "./people.ts";
import { PeopleBackend } from "./people-backend.ts";
import { type CardFace, identityLine, loadTestBuild, PeopleDevice } from "./people-device.ts";
import { DevSession, diskFiles, type Files, SignInError } from "./sign-in.ts";

export const PEOPLE_HELP = `Usage: pnpm chat people <step> [--env staging|dev|local] [--api <url>] [--user <name>]

Steps, in the order a run takes them (docs/ops/people-harness.md):
  setup [--name <name>] [--creature <creature>]   a peers epoch, the peer card, the first line statement and your card, where missing
  terms <YYYY-MM-DD>                               record that this dev user accepted the Terms of that version
  invite [--print-link]                            make an invite; its link goes to a file of its own (printed only with --print-link)
  peek (--from <user> | --link-file <file>)        look at someone's invite: who invited you, changing nothing
  join (--from <user> | --link-file <file>)        join it
  sync                                             what the app does when it opens: complete links, read cards, read "Not them"
  label <who> <friends|family|trusted>             a private label, kept here alone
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

<who> is a contact's name as their card says it, or the start of their account id. --from reads the link file another dev user's
invite step wrote on this computer.

  --env      staging (the default), dev or local
  --api      the backend (https://); SYLO_API_URL sets one
  --user     the dev user (default: SYLO_DEV_USER, else dev-me)

Exit codes: 0 done; 1 the step didn't go through, or unchanged found a change; 2 bad arguments or no sign-in.`;

export interface PeopleIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly output: { write(text: string): unknown };
  readonly files?: Files;
}

const STEPS = [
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
}

const ARITY: Readonly<Record<Step, number>> = {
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
  if (!USER_ID.test(user) || (values.from !== undefined && !USER_ID.test(values.from))) {
    throw new UsageError("--user and --from take a dev user's name: 1 to 64 letters, digits, - and _");
  }
  checkStep(step, args, values);
  return {
    step,
    args,
    env,
    api: values.api,
    user,
    ...(values.from === undefined ? {} : { from: values.from }),
    ...(values["link-file"] === undefined ? {} : { linkFile: values["link-file"] }),
    printLink: values["print-link"] === true,
    face: faceOf(values),
  };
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
  const person = await signedInPerson(command, io, files);
  try {
    return await runStep(person, command, io, files, say);
  } catch (error) {
    if (error instanceof PeopleError) {
      say([`${command.user}: ${error.message}`]);
      return 1;
    }
    throw error;
  }
}

function pictureAt(path: string): Uint8Array {
  try {
    return new Uint8Array(readFileSync(path));
  } catch (error) {
    throw new PeopleError(`no picture at ${path}`, { cause: error });
  }
}

async function runStep(person: ScriptedPerson, command: PeopleCommand, io: PeopleIo, files: Files, say: (lines: readonly string[]) => void): Promise<number> {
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

/** The dev user signed in and enrolled, their device over the chain the backend stores, and their kept state. */
async function signedInPerson(command: PeopleCommand, io: PeopleIo, files: Files): Promise<ScriptedPerson> {
  const api = apiFor({ env: command.env, api: command.api, environ: io.environ, home: io.home });
  if (api === undefined) {
    throw new SignInError(`the People steps sign in at a backend: give its address with --api or SYLO_API_URL`);
  }
  // The first token enrolls the terminal as the account's first device when it has none, as the chat itself does.
  await credentialsFor({ home: io.home, env: command.env, user: command.user, api, environ: io.environ }).token();
  const server = serverOf(io.environ);
  const input = { home: io.home, env: command.env, user: command.user, files, ...(server === undefined ? {} : { server }) };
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
    throw new SignInError(`couldn't read ${command.user}'s chain: HTTP ${heads.status} (${heads.code})`);
  }
  const opened = PeopleDevice.open({ crypto: core, test, device: dev, heads: heads.value });
  if (!opened.ok) {
    throw new SignInError(`${command.user}'s stored chain doesn't open here: ${opened.code}`);
  }
  device = opened.device;
  return new ScriptedPerson({
    user: command.user,
    device,
    backend,
    store: new PeopleStore(files, peopleFile(io.home, command.env)),
    // A dev stack is staging's deployment (`deploymentOf`); a local build reads no link (the app's `linkHostFor`), so the script's own
    // links, which only it reads there, name staging's host too.
    linkHost: STAGING_LINK_HOST,
    lineMaker: identityLine,
  });
}
