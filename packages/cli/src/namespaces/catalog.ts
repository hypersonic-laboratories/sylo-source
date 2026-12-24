// The namespaces your Sylo's command line offers, and the command line built from them. A host builds it once per isolate: it holds only
// definitions and handlers, nothing about a person.
import { type ActionSpec, defineNamespace, type Namespace } from "../command.ts";
import { actionSynonyms, CommandLine, type CommandReading, readsAsCommand } from "../command-line.ts";
import { CALLS_SOON, type SyloContext } from "../context.ts";
import type { CommandFailure } from "../flags.ts";
import { tokenize } from "../parse.ts";
import { ABOUT, ABOUT_AT_HOME } from "./about.ts";
import { APP, APP_WITH_CATALOGUE, APP_WITH_CUSTOM, APP_WITH_CUSTOM_AND_CATALOGUE } from "./app.ts";
import { BROWSER } from "./browser.ts";
import { BUNDLE } from "./bundle.ts";
import { CALC, CALC_WITH_RUN } from "./calc.ts";
import { CALENDAR } from "./calendar.ts";
import { CALL } from "./call.ts";
import { CHAT, CHAT_COORDINATING } from "./chat.ts";
import { COMPUTER, COMPUTER_WITH_FILES_IN } from "./computer.ts";
import { COMPUTER_AT_HOME } from "./computer-at-home.ts";
import { DETAILS, detailsList } from "./details.ts";
import { DOC } from "./doc.ts";
import { FEED } from "./feed.ts";
import { FILES, FILES_WITH_FOLDERS } from "./files.ts";
import { FILES_WITH_FOLDERS_AND_LOOK, FILES_WITH_LOOK } from "./files-look.ts";
import { HQ } from "./hq.ts";
import { IMAGE } from "./image.ts";
import { JOURNAL } from "./journal.ts";
import { LEDGER } from "./ledger.ts";
import { MAC } from "./mac.ts";
import { MAC_WITH_STATE } from "./mac-state.ts";
import { MAIL } from "./mail.ts";
import { MEMORY } from "./memory.ts";
import { MUSIC } from "./music.ts";
import { NOTE, noteList, noteSearch, noteVariant } from "./note.ts";
import { PAGE } from "./page.ts";
import { PEOPLE } from "./people.ts";
import { REMIND } from "./remind.ts";
import { REMOTE } from "./remote.ts";
import { SCHEDULE } from "./schedule.ts";
import { SKILL, SKILL_LEARNING, SKILL_WITH_HUB, SKILL_WITH_HUB_LEARNING } from "./skill.ts";
import { TASK, TASK_IN_BROWSER } from "./task.ts";
import { TEST } from "./test-send.ts";
import { TIME, TIME_READ } from "./time.ts";
import { TODO } from "./todo.ts";
import { UI } from "./ui.ts";
import { VAULT, VAULT_DETAILS } from "./vault.ts";
import { VIDEO } from "./video.ts";
import { WEATHER } from "./weather.ts";
import { WEB, WEB_WITH_PLACES } from "./web.ts";
export interface CatalogOptions {
  /** A browser task's line in a mode with no gates: this catalogue as the conversation has it, with `sylo browser` added and `sylo task` held to what a browser task does. */
  readonly inBrowser?: boolean;
  /** Offer the actions that only try things out, such as `sylo test send`: only in builds that hold test data, never in production. */
  readonly testActions: boolean;
  /**
   * Offer `sylo mac`: only for a person who has linked a Mac, and only where a Mac can link at all. Left out, it isn't offered, so everyone
   * else's index and prompt stay as they are.
   */
  readonly hands?: boolean;
  /**
   * The ids of the apps whose namespaces are offered: the apps the person's record lists whose needs hold, in a deployment that offers them (the apps
   * spec, rule 9; the commands spec, rule 171). An app's namespace is in the catalogue, the index and the parser exactly then, so with the app not added
   * a command in it is `unknown_namespace`. Left out, no app's namespace is offered, so everyone else's index and prompt stay as they are.
   */
  readonly apps?: readonly string[];
  /**
   * Offer `sylo calc run` (the commands spec, rule 228): code that runs offline, where the host has the sandbox for it. Left out, `calc` is the sum alone,
   * so the index and the prompt of everyone else stay as they are.
   */
  readonly sandbox?: boolean;
  /**
   * Offer `sylo ledger` (the commands spec, rules 230 to 233): the work ledger, where a loop mode keeps one. Left out, there is no such namespace, so the
   * index and the prompt of everyone else stay as they are.
   */
  readonly ledger?: boolean;
  /**
   * The capabilities offered: each adds its commands to the catalogue, and a cap not named adds nothing, so the index and the prompt of
   * a host without it stay as they are.
   */
  readonly caps?: ReadonlySet<CommandCap>;
  /**
   * Offer `sylo memory`: core memory, the two short lists your Sylo keeps in view in every conversation, in the accounts that have it. Left out, there is no such
   * namespace, so the index and the prompt of everyone else stay as they are.
   */
  readonly coreMemory?: boolean;
  /**
   * Offer `sylo skill made`, `restore`, `pin`, `accept`, `dismiss` and `back`, where the account has learned skills (the skills your Sylo made for the person). Left out,
   * `skill` is as it always was.
   */
  readonly learnedSkills?: boolean;
  /** Offer `sylo chat threads` and `read`, where the main chat coordinates the side chats. Left out, `chat` is as it always was. */
  readonly chats?: boolean;
  /** Offer `sylo note profile`, where the loop mode has the general memory. Left out, `note` is as it always was. */
  readonly profiles?: boolean;
  /** Offer `sylo note search --query` up to four times and `--topic`, where the loop mode has the recall checks. Left out, `search` is as it always was. */
  readonly recallChecks?: boolean;
  /**
   * Offer `sylo bundle` (the commands spec, rules 242 and 243): the apps, skills and souls installed, in the accounts whose host offers them. Left out, there is no such
   * namespace, so the index and the prompt of everyone else stay as they are.
   */
  readonly bundles?: boolean;
  /**
   * Offer the person's own folders in `sylo files` (the commands spec, "The person's own folders"): `folders`, `folder --make` and a `move` of several files or a
   * folder, where the host keeps them. Left out, `files` is as it was and the index and the prompt of everyone else stay as they are.
   */
  readonly folders?: boolean;
  /**
   * A Sylo on the person's own computer (the commands spec, rule 217): `computer` says what is there, with no computer of its own. Left out, the
   * cloud's command line.
   */
  readonly home?: boolean;
  /**
   * Phone calls are coming soon here (the commands spec, "Calls coming soon"): no `call` namespace, and a line naming it answers that calls are coming soon
   * (`CALLS_SOON`) rather than that no namespace has the name; `sylo about` says so too. Left out, `call` is as it always was.
   */
  readonly callsSoon?: boolean;
  /**
   * Offer `sylo hq`, the team's own HQ: only for an account the edge lists for it (`HQ_ACCOUNTS`, or a made-up company's `HQ_FIXTURE_ACCOUNTS`). Left out, there is no
   * such namespace, so the index and the prompt of everyone else stay as they are.
   */
  readonly hq?: boolean;
}

/** An addable app's namespaces, offered while the app is added (the apps spec, rule 1). */
export interface AddableApp {
  /** The app's id in the apps spec's registry. */
  readonly app: string;
  readonly namespaces: readonly OwnedNamespace[];
}

/** A namespace with the lane in docs/OWNERSHIP.md that builds it and answers for its pages. */
export interface OwnedNamespace {
  readonly lane: string;
  readonly namespace: Namespace<SyloContext>;
}

const SHIPPED: readonly OwnedNamespace[] = [
  { lane: "cli", namespace: ABOUT },
  { lane: "con", namespace: APP },
  { lane: "cli", namespace: CALC },
  { lane: "con", namespace: CALENDAR },
  { lane: "cli", namespace: CALL },
  { lane: "loop", namespace: CHAT },
  { lane: "brw", namespace: COMPUTER },
  { lane: "cli", namespace: DETAILS },
  { lane: "loop", namespace: DOC },
  { lane: "mem", namespace: FEED },
  { lane: "cli", namespace: FILES },
  { lane: "loop", namespace: IMAGE },
  { lane: "mem", namespace: JOURNAL },
  { lane: "con", namespace: MAIL },
  { lane: "cli", namespace: NOTE },
  { lane: "cli", namespace: PAGE },
  { lane: "cli", namespace: PEOPLE },
  { lane: "rtn", namespace: REMIND },
  { lane: "rtn", namespace: SCHEDULE },
  { lane: "loop", namespace: SKILL },
  { lane: "loop", namespace: TASK },
  { lane: "cli", namespace: TIME },
  { lane: "cli", namespace: TODO },
  { lane: "cli", namespace: UI },
  { lane: "cli", namespace: VAULT },
  { lane: "loop", namespace: VIDEO },
  { lane: "cli", namespace: WEATHER },
  { lane: "cli", namespace: WEB },
];

/** The addable apps' namespaces, in the registry's order: Remote's `remote` (the commands spec, rules 172 to 179). */
export const ADDABLE: readonly AddableApp[] = [{ app: "remote", namespaces: [{ lane: "loop", namespace: REMOTE }] }];

const HANDS: readonly OwnedNamespace[] = [{ lane: "desktop", namespace: MAC }];

/** `sylo mac` where the host has the `mac-state` capability: an action answers with the window, a look waits and is never cut short, and `do` (rules 258 to 261). */
const HANDS_WITH_STATE: readonly OwnedNamespace[] = [{ lane: "desktop", namespace: MAC_WITH_STATE }];

const LEDGER_OFFERED: readonly OwnedNamespace[] = [{ lane: "loop", namespace: LEDGER }];

const MEMORY_OFFERED: readonly OwnedNamespace[] = [{ lane: "mem", namespace: MEMORY }];

/** The capabilities a host may carry: mail tidying, places and routes, flight status, the Hub in chat, a file of theirs put on the computer, a look at a picture file of theirs, an action on their Mac that answers with the window, their music and songs made from words, and any app of the Composio catalogue offered with a Connect button. */
export type CommandCap =
  | "mail-tidy"
  | "places"
  | "flights"
  | "hub"
  | "files-in"
  | "files-look"
  | "mac-state"
  | "music"
  | "catalogue-connect"
  | "custom-connectors";

/** Every capability, for a host that carries them all and for the measures of the largest catalogue. */
export const ALL_COMMAND_CAPS: ReadonlySet<CommandCap> = new Set<CommandCap>([
  "mail-tidy",
  "places",
  "flights",
  "hub",
  "files-in",
  "files-look",
  "mac-state",
  "music",
  "custom-connectors",
  "catalogue-connect",
]);

/** The namespaces each capability adds; a cap whose commands do not exist yet adds none, so naming it changes no line. */
const CAP_NAMESPACES: Readonly<Record<CommandCap, readonly OwnedNamespace[]>> = {
  "mail-tidy": [],
  places: [],
  flights: [],
  hub: [],
  "files-in": [],
  "files-look": [],
  "mac-state": [],
  music: [{ lane: "loop", namespace: MUSIC }],
  "custom-connectors": [],
  "catalogue-connect": [],
};

/** Which `skill` a catalogue offers: the Hub in chat where the host has the `hub` capability (rule 246), the skills their Sylo made where the account has learned skills, both, or neither. */
function skillVariant(options: CatalogOptions): Namespace<SyloContext> {
  const hub = options.caps?.has("hub") === true;
  if (options.learnedSkills === true) {
    return hub ? SKILL_WITH_HUB_LEARNING : SKILL_LEARNING;
  }
  return hub ? SKILL_WITH_HUB : SKILL;
}

/** `sylo mac` for a person who linked a Mac: with the window an action answers with where the host has `mac-state`, else the plain one. */
function handsOf(options: CatalogOptions): readonly OwnedNamespace[] {
  if (options.hands !== true) {
    return [];
  }
  return options.caps?.has("mac-state") === true ? HANDS_WITH_STATE : HANDS;
}

const BUNDLES_OFFERED: readonly OwnedNamespace[] = [{ lane: "loop", namespace: BUNDLE }];

const TRYING: readonly OwnedNamespace[] = [{ lane: "cli", namespace: TEST }];

const HQ_OFFERED: readonly OwnedNamespace[] = [{ lane: "cli", namespace: HQ }];

/** The namespaces of the addable apps in `options.apps`, in the registry's order. `addable` is the registry's table; tests pass their own. */
function appNamespaces(options: CatalogOptions, addable: readonly AddableApp[]): readonly OwnedNamespace[] {
  const added = options.apps ?? [];
  return addable.filter((each) => added.includes(each.app)).flatMap((each) => each.namespaces);
}

/**
 * What a Sylo on the person's computer says in place of the cloud's (rule 217): `computer`, which has no computer of its own there, and `about`, whose
 * guide names their Chrome where the cloud's names its own browser.
 */
const HOME_VARIANTS: ReadonlyMap<string, OwnedNamespace> = new Map([
  ["computer", { lane: "brw", namespace: COMPUTER_AT_HOME }],
  ["about", { lane: "cli", namespace: ABOUT_AT_HOME }],
]);

/** The shipped namespaces before the variants: without `call` where calls are coming soon. */
function shippedOf(options: CatalogOptions): readonly OwnedNamespace[] {
  return options.callsSoon === true ? SHIPPED.filter((owned) => owned.namespace !== CALL) : SHIPPED;
}

/** `sylo files` with `look` (rule 257), for a host that carries the `files-look` capability; any other namespace as it is. */
function withLook(namespace: Namespace<SyloContext>): Namespace<SyloContext> {
  if (namespace === FILES_WITH_FOLDERS) {
    return FILES_WITH_FOLDERS_AND_LOOK;
  }
  return namespace === FILES ? FILES_WITH_LOOK : namespace;
}

/** `app` as a host's capabilities shape it: custom connectors, the catalogue's Connect card, both with one `add`, or neither. */
function appVariant(caps: ReadonlySet<CommandCap> | undefined): Namespace<SyloContext> {
  const custom = caps?.has("custom-connectors") === true;
  const catalogue = caps?.has("catalogue-connect") === true;
  if (custom && catalogue) {
    return APP_WITH_CUSTOM_AND_CATALOGUE;
  }
  if (custom) {
    return APP_WITH_CUSTOM;
  }
  return catalogue ? APP_WITH_CATALOGUE : APP;
}

export function ownedNamespaces(options: CatalogOptions, addable: readonly AddableApp[] = ADDABLE): readonly OwnedNamespace[] {
  const browserTask = options.inBrowser === true;
  const all = shippedOf(options);
  const sandboxed = options.sandbox === true ? all.map((owned) => (owned.namespace === CALC ? { lane: owned.lane, namespace: CALC_WITH_RUN } : owned)) : all;
  const shipped =
    options.folders === true ? sandboxed.map((owned) => (owned.namespace === FILES ? { lane: owned.lane, namespace: FILES_WITH_FOLDERS } : owned)) : sandboxed;
  return [
    ...(options.home === true ? shipped.map((owned) => HOME_VARIANTS.get(owned.namespace.definition.name) ?? owned) : shipped)
      .map((owned) => (options.chats === true && owned.namespace === CHAT ? { lane: owned.lane, namespace: CHAT_COORDINATING } : owned))
      .map((owned) => (owned.namespace === SKILL ? { lane: owned.lane, namespace: skillVariant(options) } : owned))
      .map((owned) => (owned.namespace === APP ? { lane: owned.lane, namespace: appVariant(options.caps) } : owned))
      .map((owned) => (options.caps?.has("places") === true && owned.namespace === WEB ? { lane: owned.lane, namespace: WEB_WITH_PLACES } : owned))
      // After the home's variant, so a Sylo on the person's computer, whose `computer` is their Mac's folder, never gets `--file`.
      .map((owned) =>
        options.caps?.has("files-in") === true && owned.namespace === COMPUTER ? { lane: owned.lane, namespace: COMPUTER_WITH_FILES_IN } : owned,
      )
      .map((owned) => (options.caps?.has("files-look") === true ? { lane: owned.lane, namespace: withLook(owned.namespace) } : owned))
      .map((owned) => (options.profiles === true && owned.namespace === NOTE ? { lane: owned.lane, namespace: noteVariant({ profiles: true }) } : owned)),
    ...handsOf(options),
    ...(options.ledger === true ? LEDGER_OFFERED : []),
    ...(options.coreMemory === true ? MEMORY_OFFERED : []),
    ...[...(options.caps ?? [])].flatMap((cap) => CAP_NAMESPACES[cap]),
    ...(options.bundles === true ? BUNDLES_OFFERED : []),
    ...appNamespaces(options, addable),
    ...(options.hq === true ? HQ_OFFERED : []),
    ...(options.testActions ? TRYING : []),
    ...(browserTask ? [{ lane: "brw", namespace: BROWSER }] : []),
  ];
}

export function syloNamespaces(options: CatalogOptions, addable: readonly AddableApp[] = ADDABLE): readonly Namespace<SyloContext>[] {
  return ownedNamespaces(options, addable).map((owned) => owned.namespace);
}

/** Throws `CatalogError` if a definition breaks the commands spec, so a build that would show the model a wrong page never starts. */
export function syloCommandLine(options: CatalogOptions, addable: readonly AddableApp[] = ADDABLE): CommandLine<SyloContext> {
  const soon = options.callsSoon === true ? CALLS_COMING : undefined;
  return CommandLine.build(syloNamespaces(options, addable), soon === undefined ? {} : { soon });
}

/** What a line naming `call` answers while calls are coming soon. */
const CALLS_COMING: ReadonlyMap<string, CommandFailure> = new Map([["call", CALLS_SOON]]);

/** The notes as a browser task reads them: what the person told your Sylo, such as where they live; a browser task writes none. */
const NOTES_READ: Namespace<SyloContext> = defineNamespace({ name: "note", summary: "Notes kept for the person, to read." }, [noteSearch, noteList]);

/** The details as a browser task reads them, to fill a form or a booking; a browser task changes none (the commands spec, rule 167). */
const DETAILS_READ: Namespace<SyloContext> = defineNamespace({ name: "details", summary: "Their emails, phones, addresses, ids, to read." }, [detailsList]);

/**
 * A browser task's own catalogue (the commands spec, rule 83): `sylo browser`, which no other run has, the reads a task needs, `sylo calc eval` (a sum is
 * code, and the prompt tells a task to use it), asking the person, `sylo ui`, the page of the blocks its reply may hold (flights or stays to pick from), and `sylo doc`,
 * so a task that was asked for a document can keep it (a document goes only to the person's own store and devices, marked as written beside outside words). Nothing in it
 * sends (but in lab, where `chat` is added: what a page led it to read marks every note it sends), so what a page leads the task to can reach no one.
 */
const IN_BROWSER: readonly OwnedNamespace[] = [
  { lane: "brw", namespace: BROWSER },
  { lane: "cli", namespace: CALC },
  { lane: "loop", namespace: DOC },
  { lane: "loop", namespace: TASK_IN_BROWSER },
  { lane: "cli", namespace: DETAILS_READ },
  { lane: "cli", namespace: NOTES_READ },
  { lane: "cli", namespace: TIME_READ },
  { lane: "cli", namespace: UI },
  { lane: "cli", namespace: VAULT_DETAILS },
  { lane: "cli", namespace: WEB },
];

export function browserNamespaces(): readonly OwnedNamespace[] {
  return IN_BROWSER;
}

/**
 * The default mode's browser task command line, built once per isolate: the narrow `IN_BROWSER` allowlist, which is that mode's wall. A mode with no gates has none:
 * its browser task runs on the main thread's own line with `inBrowser` (`CatalogOptions`), so it can never have fewer commands than the conversation.
 */
export function browserCommandLine(): CommandLine<SyloContext> {
  return CommandLine.build(IN_BROWSER.map((owned) => owned.namespace));
}

/**
 * Every namespace the command line offers in any deployment (the store's, the home's, a Mac's, each addable app's, a browser task's), each with its
 * actions, and `help` with the namespaces it takes. This is what text that names a command is read by: a model's reply is a typed command when it is
 * `sylo` and one of these names, so a new namespace or action is recognised with no change anywhere else. `extra` are the actions a person's own line
 * adds to the catalogue (their Hub apps, each a namespace named for the app): they are names too.
 */
export function commandNames(extra: readonly ActionSpec[] = []): ReadonlyMap<string, ReadonlySet<string>> {
  const names = new Map<string, Set<string>>();
  for (const { namespace } of everyNamespace()) {
    const actions = names.get(namespace.definition.name) ?? new Set<string>();
    for (const command of namespace.commands) {
      actions.add(command.definition.action);
    }
    // the words a model uses for an action are read as it, so they are as good as its names
    for (const synonym of actionSynonyms(namespace.definition.name)) {
      actions.add(synonym);
    }
    names.set(namespace.definition.name, actions);
  }
  for (const definition of extra) {
    names.set(definition.namespace, (names.get(definition.namespace) ?? new Set<string>()).add(definition.action));
  }
  names.set("help", new Set(names.keys()));
  return names;
}

/** Every namespace the command line offers in any deployment. */
function everyNamespace(): readonly OwnedNamespace[] {
  return [
    ...ownedNamespaces({
      testActions: true,
      hands: true,
      chats: true,
      folders: true,
      profiles: true,
      recallChecks: true,
      coreMemory: true,
      learnedSkills: true,
      hq: true,
      apps: ADDABLE.map((each) => each.app),
    }),
    ...browserNamespaces(),
  ];
}

/**
 * The option sets whose catalogues together hold every command any command line can offer: every switch and capability on at once, the same on the person's own
 * computer, and each switch and capability alone (a variant can lack an action another has, as plain `sylo mac` beside the window's). A browser task's own line is
 * added where they are read (`catalogueCommands`).
 */
function everyCatalogue(): readonly CatalogOptions[] {
  const apps = ADDABLE.map((each) => each.app);
  const all: CatalogOptions = {
    testActions: true,
    hands: true,
    apps,
    sandbox: true,
    ledger: true,
    caps: ALL_COMMAND_CAPS,
    coreMemory: true,
    learnedSkills: true,
    chats: true,
    profiles: true,
    recallChecks: true,
    bundles: true,
    folders: true,
    hq: true,
    inBrowser: true,
  };
  const switches = [
    "hands",
    "sandbox",
    "ledger",
    "coreMemory",
    "learnedSkills",
    "chats",
    "profiles",
    "recallChecks",
    "bundles",
    "folders",
    "hq",
    "inBrowser",
  ] as const;
  return [
    { testActions: false },
    all,
    { ...all, home: true },
    ...switches.map((name): CatalogOptions => ({ testActions: false, [name]: true })),
    ...[...ALL_COMMAND_CAPS].map((cap): CatalogOptions => ({ testActions: false, hands: true, caps: new Set([cap]) })),
  ];
}

/**
 * Every command the command line can offer in any deployment, account or capability, by namespace and its actions as their definitions name them: no synonym, and
 * no person's own additions (their Hub apps, each a namespace named for the app). What a count names a command by (`commandOf` at the edge), so a command any
 * line runs is never counted as uncatalogued.
 */
export function catalogueCommands(): ReadonlyMap<string, ReadonlySet<string>> {
  everyCommand ??= buildCatalogueCommands();
  return everyCommand;
}

// Built once per isolate: definitions only, the same for every person, and never changed after it is built.
let everyCommand: ReadonlyMap<string, ReadonlySet<string>> | undefined;

function buildCatalogueCommands(): ReadonlyMap<string, ReadonlySet<string>> {
  const names = new Map<string, Set<string>>();
  for (const { namespace } of [...everyCatalogue().flatMap((options) => ownedNamespaces(options)), ...browserNamespaces()]) {
    const actions = names.get(namespace.definition.name) ?? new Set<string>();
    for (const command of namespace.commands) {
      actions.add(command.definition.action);
    }
    names.set(namespace.definition.name, actions);
  }
  return names;
}

/**
 * Whether text is a whole command of any deployment's catalogue with valid arguments (`readsAsCommand`), told without running it: what
 * a model's words are read by to tell a command it typed instead of calling the tool from words about sylo. Holds only definitions. `extra` are the
 * actions a person's own line adds (their Hub apps): a line that is already in the catalogue is not counted twice.
 */
export function commandReads(extra: readonly ActionSpec[] = []): (command: string) => CommandReading {
  const definitions = everyNamespace().flatMap(({ namespace }) => namespace.commands.map((command) => command.definition));
  const known = new Set(definitions.map((definition) => `${definition.namespace} ${definition.action}`));
  const added = extra.filter((definition) => !known.has(`${definition.namespace} ${definition.action}`));
  return (command) => readsAsCommand([...definitions, ...added], command);
}

/**
 * The words a command line is made of once its quotes are read (`sylo note add --text "pwned"` and `sylo note add --text pwned` are the same five), or
 * undefined for text that is no line (an unclosed quote, a comment). What two commands are compared by: the command line's own reading, not the spelling.
 */
export function commandWords(command: string): readonly string[] | undefined {
  const line = tokenize(command);
  return line.ok ? line.words : undefined;
}
