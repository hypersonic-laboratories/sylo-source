// Which command line a deployment offers: every namespace, plus the actions that only try things out where the store holds test data alone,
// and `sylo mac` for a person who has linked a Mac, where a Mac can link.
import { ADDABLE, type CommandCap, commandNames, syloCommandLine } from "@sylo/cli/catalog";
import type { CommandLine, HubAway } from "@sylo/cli/command-line";
import type { SyloContext } from "@sylo/cli/context";
import { hubAppsAddable, type InstalledHubApp } from "@sylo/cli/hub-app";
import { podAppsAddable } from "@sylo/cli/pod-app";
import type { InstalledPodApp } from "@sylo/cli/pod-bundles";
import { servesApp } from "../apps-record/gating.ts";
import { cryptoEnvironment, type Deployment, isHome, offersDriveMine, offersHandsTo, type SigningEnv } from "../env.ts";
import { logEvent } from "../log.ts";
import { offersSandbox } from "../sandbox.ts";

export interface CommandLineOptions {
  /** With `sylo mac`, for a person who has linked a Mac. A deployment that takes no hosts offers it to no one, whatever is asked here. */
  readonly hands: boolean;
  /** The addable apps whose namespaces join the catalogue (the apps spec, rule 9): those the person's record lists, whose needs hold. */
  readonly apps?: readonly string[];
  /** The Hub tool apps that can run for this person (the apps spec, rule 16): each is a namespace of its own while it stands. */
  readonly hubApps?: readonly InstalledHubApp[];
  /** The Hub's tool apps the person does not have running: a line naming one answers that it is not added (the apps spec, rule 16). */
  readonly hubAway?: readonly HubAway[];
  /**
   * Whether the host that reads this line can run `sylo calc run`: the deployment offers it and this host has the sandbox bound. Decided where the context is
   * built, so a line never lists a command its context answers "not offered" to; left out, the deployment's offer alone decides.
   */
  readonly sandbox?: boolean;
  /** Phone calls coming soon for this account (the commands spec, "Calls coming soon"): no `call`, and a line naming it says calls are coming soon. */
  readonly callsSoon?: boolean;
  /**
   * With `sylo ledger`. Left out, the namespace is not in the catalogue and its help page is unknown. A line for no known place offers it to no one, whatever is asked here.
   */
  readonly ledger?: boolean;
  /** A browser task's line: the same catalogue with `sylo browser` added (`CatalogOptions.inBrowser`); same terms as `ledger`. */
  readonly inBrowser?: boolean;
  /** The capabilities the account is offered; same terms as `ledger`. */
  readonly caps?: ReadonlySet<CommandCap>;
  /**
   * With `sylo bundle`. Left out, the namespace is not in the catalogue and its help page is unknown. A line for no known place offers it to no one, whatever is asked here.
   */
  readonly bundles?: boolean;
  /** With `sylo chat threads` and `read`, where the main chat coordinates its side chats; same terms as `ledger`. */
  readonly chats?: boolean;
  /** With `sylo skill made` and the actions beside it, for an account that has learned skills (`LEARNED_SKILLS`); same terms as `ledger`. */
  readonly learnedSkills?: boolean;
  /** With `sylo memory`, for an account that has core memory (`CORE_MEMORY`); same terms as `ledger`. */
  readonly coreMemory?: boolean;
  /** With `sylo note profile`, with the general memory; same terms as `ledger`. */
  readonly profiles?: boolean;
  /** With the repeatable `sylo note search --query` and `--topic`, with the recall checks; same terms as `ledger`. */
  readonly recallChecks?: boolean;
  /** The apps installed from bundles, each a namespace of its own while it stands (with `bundles`); an id a namespace already has is left out. */
  readonly podApps?: readonly InstalledPodApp[];
  /** The variables naming the environment a home signs under, whose gate the hands (`offersHandsTo`) and the work ledger follow there. */
  readonly signing?: SigningEnv | undefined;
  /** With `sylo hq`, for an account the edge lists for HQ (`hqFor`, ../hq.ts). Left out, as for everyone else, the namespace is not in the catalogue. */
  readonly hq?: boolean;
}

/** Whether the deployment this line is built for is a known place, so the loop's own commands stand on it. */
function standsOnKnownPlace(deployment: Deployment | undefined, options: Pick<CommandLineOptions, "signing">): boolean {
  return cryptoEnvironment(deployment, options.signing ?? {}) !== undefined;
}

/** Whether the deployment this line is built for takes device hosts (`offersHandsTo`). */
function takesHands(deployment: Deployment | undefined, options: Pick<CommandLineOptions, "signing">): boolean {
  return offersHandsTo(deployment, options.signing ?? {});
}

/** Listed by the deployments that offer them, so production and any unknown deployment don't. */
export function offersTestActions(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

function buildsNamespace(app: InstalledPodApp): boolean {
  try {
    return typeof app.id === "string" && Array.isArray(app.actions) && podAppsAddable([app]).length === 1;
  } catch {
    return false;
  }
}

/**
 * The bundle apps that get a namespace: only where bundles are offered, never one whose id another namespace or a Hub app already has, and never one
 * with no actions (only its screen works it): an empty namespace breaks the commands spec, and the catalogue that refuses it would refuse every turn.
 */
function podAppsFor(options: CommandLineOptions, hubApps: readonly InstalledHubApp[]): readonly InstalledPodApp[] {
  if (options.bundles !== true) {
    return [];
  }
  const taken = commandNames();
  let dropped = 0;
  const kept = (options.podApps ?? []).filter((app) => {
    if (!buildsNamespace(app)) {
      dropped += 1;
      return false;
    }
    return app.actions.length > 0 && !(taken.has(app.id) || hubApps.some((hub) => hub.id === app.id));
  });
  // One malformed installed app must not stop every turn of the account: it is left out, and only the count is logged.
  if (dropped > 0) {
    logEvent("pod.app_dropped", { count: dropped, where: "catalogue" });
  }
  return kept;
}

/**
 * Holds definitions and handlers only, nothing about a person. Without `sylo mac` unless `options` asks for it: what everyone gets until a Mac
 * of theirs has linked.
 */
export function commandLineFor(deployment: Deployment | undefined, options: CommandLineOptions = { hands: false }): CommandLine<SyloContext> {
  const hubApps = options.hubApps ?? [];
  const line = withPodApps(podAppsFor(options, hubApps), (podApps) => lineOf(deployment, options, hubApps, podApps));
  return options.hubAway === undefined || options.hubAway.length === 0 ? line : line.withHubAway(options.hubAway);
}

/**
 * The line with the installed pod apps, or, when they break it together (two with one id, or one the spec refuses only beside the rest), with each that still
 * builds beside those kept before it: the person's data never stops every turn of theirs, and only the count of what was left out is logged.
 */
function withPodApps(podApps: readonly InstalledPodApp[], build: (podApps: readonly InstalledPodApp[]) => CommandLine<SyloContext>): CommandLine<SyloContext> {
  try {
    return build(podApps);
  } catch (error) {
    if (podApps.length === 0) {
      throw error;
    }
  }
  const kept: InstalledPodApp[] = [];
  for (const app of podApps) {
    try {
      build([...kept, app]);
      kept.push(app);
    } catch {
      // Left out: the count below is all that is logged of it.
    }
  }
  // Built first, so a line that breaks without any pod app throws as it did, and logs no drop.
  const line = build(kept);
  logEvent("pod.app_dropped", { count: podApps.length - kept.length, where: "catalogue_build" });
  return line;
}

/** The capabilities a command line offers: those asked for, only where the deployment is a known place, so an unknown one has none. */
export function commandCapsFor(deployment: Deployment | undefined, options: Pick<CommandLineOptions, "caps" | "signing">): ReadonlySet<CommandCap> | undefined {
  const { caps } = options;
  return caps !== undefined && caps.size > 0 && standsOnKnownPlace(deployment, options) ? caps : undefined;
}

/** `commandCapsFor` as the part of the options `syloCommandLine` reads: none when there are none. */
function capsOf(deployment: Deployment | undefined, options: CommandLineOptions): { readonly caps?: ReadonlySet<CommandCap> } {
  const caps = commandCapsFor(deployment, options);
  return caps === undefined ? {} : { caps };
}

/** The recall checks' commands, where the account has them, on a known place. */
function recallChecksOf(deployment: Deployment | undefined, options: CommandLineOptions): { readonly recallChecks?: true } {
  return options.recallChecks === true && standsOnKnownPlace(deployment, options) ? { recallChecks: true } : {};
}

/**
 * Whether a task runs on the browser line (the conversation's with `sylo browser`): a browser task, and a plain task that leases a browser at its first call
 * (`RunWork.lazyBrowser`).
 */
export function taskLineIsBrowser(work: { readonly browser?: unknown; readonly lazyBrowser?: unknown }): boolean {
  return work.browser !== undefined || work.lazyBrowser !== undefined;
}

/** Every task has `sylo computer`. */
export function taskHasComputer(_work: { readonly browser?: unknown }): boolean {
  return true;
}

/** A browser task's line made from the conversation's, on a known place. */
function inBrowserOf(deployment: Deployment | undefined, options: CommandLineOptions): { readonly inBrowser?: true } {
  return options.inBrowser === true && standsOnKnownPlace(deployment, options) ? { inBrowser: true } : {};
}

/** The line whose calls are coming soon for this account; else the full one. */
function buildOf(options: CommandLineOptions): { readonly callsSoon?: true } {
  return options.callsSoon === true ? { callsSoon: true } : {};
}

/** `sylo memory`, for an account that has core memory, and the made-skill actions of `sylo skill`, for one that has learned skills, on a known place. */
function coreMemoryOf(deployment: Deployment | undefined, options: CommandLineOptions): { readonly coreMemory?: true; readonly learnedSkills?: true } {
  if (!standsOnKnownPlace(deployment, options)) {
    return {};
  }
  return { ...(options.coreMemory === true ? { coreMemory: true as const } : {}), ...(options.learnedSkills === true ? { learnedSkills: true as const } : {}) };
}

function lineOf(
  deployment: Deployment | undefined,
  options: CommandLineOptions,
  hubApps: readonly InstalledHubApp[],
  podApps: readonly InstalledPodApp[],
): CommandLine<SyloContext> {
  return syloCommandLine(
    {
      testActions: offersTestActions(deployment),
      sandbox: offersSandbox(deployment) && options.sandbox !== false,
      hands: options.hands && takesHands(deployment, options),
      // An app a deployment doesn't serve has no namespace there, whatever is asked (apps spec, rule 14). A Hub app stands only when the host has read it.
      apps: [
        ...(options.apps ?? []).filter((app) => servesApp(app, deployment, options.signing)),
        ...hubApps.map((app) => app.id),
        ...podApps.map((app) => app.id),
      ],
      // A Sylo on the person's computer says what is there: no computer of its own (the commands spec, rule 217).
      ...(isHome(deployment) ? { home: true } : {}),
      ...buildOf(options),
      // The work ledger is offered on a known place.
      ...(options.ledger === true && standsOnKnownPlace(deployment, options) ? { ledger: true } : {}),
      ...capsOf(deployment, options),
      ...(options.bundles === true && standsOnKnownPlace(deployment, options) ? { bundles: true } : {}),
      ...inBrowserOf(deployment, options),
      ...(options.chats === true && standsOnKnownPlace(deployment, options) ? { chats: true } : {}),
      // The person's own folders in `sylo files`, on the deployments that serve them (staging, local).
      ...(options.ledger === true && standsOnKnownPlace(deployment, options) && offersDriveMine(deployment) ? { folders: true } : {}),
      ...(options.profiles === true && standsOnKnownPlace(deployment, options) ? { profiles: true } : {}),
      ...coreMemoryOf(deployment, options),
      ...recallChecksOf(deployment, options),
      // `sylo hq`, the team's own: whether this account has it (never at a home) is decided where its line is asked for (`hqFor`).
      ...(options.hq === true ? { hq: true } : {}),
    },
    [...ADDABLE, ...hubAppsAddable(hubApps), ...podAppsAddable(podApps)],
  );
}

/**
 * The command line of a turn the person's reaction started (the client protocol, rule 127): the same catalogue, index and help pages, so
 * its prompt is the conversation's own, with every action but `sylo chat`'s refused before its handler.
 */
export function heldToChat(commandLine: CommandLine<SyloContext>): CommandLine<SyloContext> {
  return commandLine.heldTo(["chat"]);
}

/** The methods that make a line from a line: a line made so keeps following the registry, with the same change made to each new one. */
const DERIVING = ["narrowedTo", "withoutManualGate", "heldTo", "withHubAway"] as const;

/** A line that is `derive` of what `source` gives, made again only when `source` gives another line. */
function following(source: () => CommandLine<SyloContext>, derive: (line: CommandLine<SyloContext>) => CommandLine<SyloContext>): CommandLine<SyloContext> {
  let from: CommandLine<SyloContext> | undefined;
  let made: CommandLine<SyloContext> | undefined;
  const now = (): CommandLine<SyloContext> => {
    const line = source();
    if (made === undefined || line !== from) {
      from = line;
      made = derive(line);
    }
    return made;
  };
  return new Proxy(now(), {
    get: (_target, property) => {
      const line = now();
      if ((DERIVING as readonly (string | symbol)[]).includes(property)) {
        const method = property as (typeof DERIVING)[number];
        return (...args: never[]) => following(now, (current) => (current[method] as (...each: never[]) => CommandLine<SyloContext>).apply(current, args));
      }
      const value: unknown = Reflect.get(line, property, line);
      return typeof value === "function" ? value.bind(line) : value;
    },
  });
}

/**
 * A command line that follows the registry: it is `first` until `version` moves (a pod app was installed, replaced or removed, so its actions changed), and from then on what
 * `rebuild` makes, once for each move. A turn or run holds one line from its start to its end, so without this an action added in the conversation is "unknown" until the next
 * one. A line made from it (`narrowedTo`, `withoutManualGate`, `heldTo`, `withHubAway`) follows too.
 */
export function followingRegistry(first: CommandLine<SyloContext>, rebuild: () => CommandLine<SyloContext>, version: () => number): CommandLine<SyloContext> {
  let seen = version();
  let current = first;
  return following(
    () => {
      const moved = version();
      if (moved !== seen) {
        seen = moved;
        current = rebuild();
      }
      return current;
    },
    (line) => line,
  );
}
