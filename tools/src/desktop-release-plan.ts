// What a run of the desktop release workflow does (.github/workflows/desktop-release.yml; docs/ops/desktop-release.md), decided once, in its
// plan job, from how it was started and the repository's switches, so every later job only reads the answer. Each signing and publishing
// step has its switch, and a run with every switch off still goes end to end: unsigned builds, the release signed with throwaway keys and its
// bucket layout kept for a week, nothing published. What a switch turns on must be safe on its own: nothing reaches a bucket without a
// Developer ID signed, notarized Mac build, on either channel, and production takes a release from no one but the releasers, from no ref but
// its tag, desktop-vX.Y.Z, which names the release's version: no file changes for a release, and a tag not above every other release's is
// refused. Windows' setup may be published without its Authenticode signature while WIN_SIGNING is off, and production's plan says so as a
// warning, never silently. Linux is built and published for the channels LINUX names, staging's alone for now, and production's plan says so.
//
//   node tools/src/desktop-release-plan.ts      reads the run from its environment (below) and prints the job's outputs, one name=value a
//                                               line, or refuses with the reason; each notice goes to stderr as a workflow notice, and each
//                                               warning as a workflow warning and a line of the run's summary (GITHUB_STEP_SUMMARY)
//
// Its environment: EVENT (the workflow_call `event` input when deploy.yml calls it, which is `push` for main's staging release, else
// github.event_name: workflow_dispatch by hand), CHANNEL and
// PROMOTE (the inputs), REF (github.ref), RUN (github.run_number), ACTOR and TRIGGERING_ACTOR, and the repository variables DESKTOP_RELEASERS,
// MAC_SIGNING, WIN_SIGNING, DESKTOP_PUBLISH_STAGING (an off-switch: staging publishes unless it is `off`) and DESKTOP_PUBLISH_PRODUCTION, and RELEASE_TAGS
// (the desktop-v* tags the checkout holds, as `git tag --list` prints them). It reads the crate's version, which staging's versions count from, from
// apps/desktop/src-tauri/Cargo.toml and the app's environments from apps/app/src/core/config/endpoints.ts.
import { appendFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type * as deployments from "@sylo/protocol/deployments";

// The plan job runs this under plain Node with nothing installed, so the deployment table is imported by its path, not the package's name.
const TABLE = new URL("../../packages/protocol/src/deployments.ts", import.meta.url).href;
const { STAGING_EDGE_CONNECT, PRODUCTION_EDGE_CONNECT } = (await import(TABLE)) as typeof deployments;

export type Channel = "staging" | "production";

export interface Run {
  readonly event: string;
  readonly channel: string;
  /** A version to promote, production only; empty to build and publish. */
  readonly promote: string;
  readonly ref: string;
  readonly run: string;
  readonly actor: string;
  readonly triggeringActor: string;
  /** The logins that may start a production release or promote, comma-separated (DESKTOP_RELEASERS). */
  readonly releasers: string;
  readonly switches: {
    readonly macSigning: string;
    readonly winSigning: string;
    readonly publishStaging: string;
    readonly publishProduction: string;
  };
  /** The crate's version, apps/desktop/src-tauri/Cargo.toml's: what staging's versions count from. */
  readonly crateVersion: string;
  /** The release tags the checkout holds (desktop-v*), the run's own among them. */
  readonly releaseTags: readonly string[];
  /** Whether the app has a production environment to build its window for (apps/app/src/core/config/endpoints.ts). */
  readonly appHasProduction: boolean;
}

export interface Plan {
  readonly mode: "release" | "promote";
  readonly channel: Channel;
  /** The release's version: what the bundles carry and the bucket files it under. */
  readonly version: string;
  /** The run number rust.sh stamps (the staging build's N). */
  readonly run: string;
  readonly macSign: boolean;
  readonly winSign: boolean;
  /** Whether the release builds and publishes Linux: the AppImage, the .deb, and the GPG signatures over them and the sums. */
  readonly linux: boolean;
  /** Whether the release goes to the channel's bucket; otherwise its layout is kept as a dry run. */
  readonly publish: boolean;
  /** The edge a Mac's and a PC's own connection goes to. */
  readonly edgeUrl: string;
  readonly notices: readonly string[];
  /** What a person reading the run must not miss: each is a workflow warning and a line of the run's summary. */
  readonly warnings: readonly string[];
}

export class Refused extends Error {
  override readonly name = "Refused";
}

const PLAIN = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
const TAG_PREFIX = "desktop-v";
// A release tag's ref. No slash in the name, as the tag ruleset's pattern stops at one.
const RELEASE_TAG = /^refs\/tags\/desktop-v[^/]+$/;
// rust.sh's own bound on a run number (tools/ci/rust_checks.py, MAX_RUN): Windows' file version keeps it in 16 bits.
const MAX_RUN = 65535;
const EDGES: Readonly<Record<Channel, string>> = { staging: STAGING_EDGE_CONNECT, production: PRODUCTION_EDGE_CONNECT };
// Whose releases build and publish Linux. Production's doesn't until its Linux app has been tried on a real machine; turning it on is this one
// value, and production's publish then waits for the linux job and its GPG key again (docs/ops/desktop-release.md, "Linux on production").
export const LINUX: Readonly<Record<Channel, boolean>> = { staging: true, production: false };

const on = (value: string): boolean => value === "on";

function releasersAllow(run: Run): boolean {
  const logins = run.releasers
    .split(",")
    .map((login) => login.trim())
    .filter((login) => login !== "");
  return logins.length > 0 && logins.includes(run.actor) && logins.includes(run.triggeringActor);
}

function refuseUnlessReleaser(run: Run, what: string): void {
  if (!releasersAllow(run)) {
    throw new Refused(
      `${what} is started only by a login in DESKTOP_RELEASERS (actor ${run.actor || "none"}, triggering actor ${run.triggeringActor || "none"}); an unset list refuses everyone`,
    );
  }
}

/** The run's plan, or Refused with the reason. */
export function planRelease(run: Run): Plan {
  const channel = checkRun(run);
  const base = { channel, run: run.run, edgeUrl: EDGES[channel] };
  if (run.promote !== "") {
    return { ...base, ...planPromote(run, channel) };
  }
  return { ...base, ...(channel === "production" ? planProduction(run) : planStaging(run)) };
}

type Decided = Omit<Plan, "channel" | "run" | "edgeUrl">;

/** The run's channel, once the run is one the release takes at all. */
function checkRun(run: Run): Channel {
  if (run.channel !== "staging" && run.channel !== "production") {
    throw new Refused(`no channel named '${run.channel}': staging or production`);
  }
  if (run.event !== "workflow_dispatch" && run.event !== "push") {
    throw new Refused(`the release runs by hand (workflow_dispatch) or from deploy.yml on main (the event input says push), not on ${run.event}`);
  }
  if (run.event === "push" && (run.channel !== "staging" || run.promote !== "" || run.ref !== "refs/heads/main")) {
    throw new Refused("a push runs staging's release from main alone: production and promote are started by hand");
  }
  if (!/^[1-9]\d*$/.test(run.run) || Number(run.run) > MAX_RUN) {
    throw new Refused(`the run number is '${run.run}', not 1 to ${MAX_RUN}`);
  }
  if (!PLAIN.test(run.crateVersion)) {
    throw new Refused(`apps/desktop/src-tauri/Cargo.toml's version is '${run.crateVersion}', not X.Y.Z`);
  }
  return run.channel;
}

function planPromote(run: Run, channel: Channel): Decided {
  if (channel !== "production") {
    throw new Refused("promote is production's: staging promotes each release it publishes, newest first");
  }
  if (!PLAIN.test(run.promote)) {
    throw new Refused(`'${run.promote}' isn't a production version (X.Y.Z)`);
  }
  refuseUnlessReleaser(run, "A production promote");
  if (!RELEASE_TAG.test(run.ref)) {
    throw new Refused(`a production promote runs from a release tag (refs/tags/desktop-vX.Y.Z, any release's), not ${run.ref}`);
  }
  if (!on(run.switches.publishProduction)) {
    throw new Refused("DESKTOP_PUBLISH_PRODUCTION isn't on: production's bucket isn't written, so there is nothing to promote");
  }
  return { mode: "promote", version: run.promote, macSign: false, winSign: false, linux: false, publish: true, notices: [], warnings: [] };
}

/** The notices for each signing switch that is off. */
function signingNotices(macSign: boolean, winSign: boolean, windowsOff: string): string[] {
  return [...(macSign ? [] : ["MAC_SIGNING isn't on: the Mac's build is signed ad hoc and not notarized"]), ...(winSign ? [] : [windowsOff])];
}

/** Said when production publishes Windows' setup without its Authenticode signature. */
export const WINDOWS_UNSIGNED =
  "Production's Windows setup is NOT signed (WIN_SIGNING isn't on): the app, its uninstaller, its setup and the runtime component are published " +
  "without an Authenticode signature, Windows shows its own warning when a person runs the setup, and updates are checked by the updater's key alone";

/** Said on every production release while LINUX leaves production's Linux out: the intended state, so a notice. */
export const PRODUCTION_WITHOUT_LINUX =
  "Linux isn't part of production's release yet (LINUX in tools/src/desktop-release-plan.ts): no AppImage or .deb is built, signed or published, " +
  "no GPG key is needed, and the page and the feed offer the Mac's and Windows' downloads alone";

/** The parts of an X.Y.Z version, as numbers. */
const parts = (version: string): number[] => version.split(".").map(Number);

/** Whether version `a` is below version `b`. */
function below(a: string, b: string): boolean {
  const [left, right] = [parts(a), parts(b)];
  const at = left.findIndex((part, index) => part !== right[index]);
  return at !== -1 && (left[at] ?? 0) < (right[at] ?? 0);
}

/**
 * The version a production release's tag names. The tag is the version, so it must be above every other release tag's: a release that
 * reused or went below one would offer installed apps an update they refuse, or replace what they hold.
 */
function taggedVersion(run: Run): string {
  const name = run.ref.startsWith("refs/tags/") ? run.ref.slice("refs/tags/".length) : "";
  const version = name.startsWith(TAG_PREFIX) ? name.slice(TAG_PREFIX.length) : "";
  if (!PLAIN.test(version)) {
    throw new Refused(`a production release runs from its tag, refs/tags/${TAG_PREFIX}X.Y.Z (the tag names the version), not ${run.ref}`);
  }
  // Read from the checkout, so a checkout without its tags refuses instead of passing with nothing to compare.
  if (!run.releaseTags.includes(name)) {
    throw new Refused(`the checkout holds no tag ${name} (RELEASE_TAGS), so this release can't be told from the ones before it`);
  }
  const others = run.releaseTags.filter((tag) => tag !== name && tag.startsWith(TAG_PREFIX)).map((tag) => tag.slice(TAG_PREFIX.length));
  const notBelow = others.filter((other) => PLAIN.test(other) && !below(other, version));
  if (notBelow.length > 0) {
    throw new Refused(
      `${name} isn't above every other release tag (${notBelow.map((other) => TAG_PREFIX + other).join(", ")}): a release's version only goes up`,
    );
  }
  return version;
}

function planProduction(run: Run): Decided {
  refuseUnlessReleaser(run, "A production release");
  const version = taggedVersion(run);
  if (!run.appHasProduction) {
    throw new Refused(
      "the app has no production environment yet (apps/app/src/core/config/endpoints.ts), so a production build's window would reach nothing: production desktop releases start with production itself",
    );
  }
  const macSign = on(run.switches.macSigning);
  const winSign = on(run.switches.winSigning);
  const publish = on(run.switches.publishProduction);
  if (publish && !macSign) {
    throw new Refused("production publishes only a Developer ID signed, notarized Mac build: MAC_SIGNING must be on before DESKTOP_PUBLISH_PRODUCTION");
  }
  // Published without Windows' signing, the setup's state is a warning instead of a notice; a dry run keeps the notice it always had.
  const unsignedWindows = publish && !winSign;
  const linux = LINUX.production;
  const notices = [
    ...(publish ? [] : ["DESKTOP_PUBLISH_PRODUCTION isn't on: a dry run, whose bucket layout is kept, and nothing is published"]),
    ...signingNotices(macSign, winSign || unsignedWindows, "WIN_SIGNING isn't on: Windows' setup isn't signed"),
    ...(linux ? [] : [PRODUCTION_WITHOUT_LINUX]),
  ];
  const warnings = unsignedWindows ? [WINDOWS_UNSIGNED] : [];
  return { mode: "release", version, macSign, winSign, linux, publish, notices, warnings };
}

// Staging: main's pushes publish (deploy.yml calls this workflow) unless DESKTOP_PUBLISH_STAGING is `off`, an off-switch, so staging's
// releases need nothing set to go on as they always have; a run by hand is a rehearsal, whatever the switch says, as its run number counts this
// workflow's runs and not deploy.yml's, which staging's versions follow.
function planStaging(run: Run): Decided {
  const macSign = on(run.switches.macSigning);
  const winSign = on(run.switches.winSigning);
  const fromMain = run.event === "push";
  const publish = fromMain && run.switches.publishStaging !== "off";
  if (publish && !macSign) {
    throw new Refused("staging publishes only a Developer ID signed, notarized Mac build: turn MAC_SIGNING on, or set DESKTOP_PUBLISH_STAGING to off");
  }
  const rehearsal = "a staging run by hand is a rehearsal: its bucket layout is kept, and nothing is published (main's pushes publish staging)";
  const dry = "DESKTOP_PUBLISH_STAGING is off: a dry run, whose bucket layout is kept, and nothing is published";
  const notices = [
    ...(fromMain ? [] : [rehearsal]),
    ...(fromMain && !publish ? [dry] : []),
    ...signingNotices(macSign, winSign, "WIN_SIGNING isn't on: Windows' setup isn't signed (staging calls it a test build)"),
  ];
  return { mode: "release", version: `${run.crateVersion}-staging.${run.run}`, macSign, winSign, linux: LINUX.staging, publish, notices, warnings: [] };
}

/** The job's outputs, one `name=value` a line. */
export function outputs(plan: Plan): string {
  const lines: Record<string, string> = {
    mode: plan.mode,
    channel: plan.channel,
    version: plan.version,
    // What the build jobs hand rust.sh: a production release's version is its tag's, where staging's comes from the crate and the run.
    "release-version": plan.channel === "production" && plan.mode === "release" ? plan.version : "",
    run: plan.run,
    "mac-sign": String(plan.macSign),
    "win-sign": String(plan.winSign),
    linux: String(plan.linux),
    publish: String(plan.publish),
    "edge-url": plan.edgeUrl,
  };
  return Object.entries(lines)
    .map(([name, value]) => `${name}=${value}\n`)
    .join("");
}

/** The crate's version: `version` in Cargo.toml's [package] table. */
export function crateVersion(manifest: string): string {
  let table = "";
  for (const raw of manifest.split("\n")) {
    const line = raw.trim();
    const [, header] = line.match(/^\[([^\]]+)\]$/) ?? [];
    if (header !== undefined) {
      table = header.trim();
      continue;
    }
    const [, version] = line.match(/^version\s*=\s*"([^"]*)"$/) ?? [];
    if (table === "package" && version !== undefined) {
      return version;
    }
  }
  return "";
}

/** Whether endpoints.ts lists production among the app's environments (`ENVIRONMENTS = [...] as const`). */
export function hasProduction(endpoints: string): boolean {
  const [, list] = endpoints.match(/export const ENVIRONMENTS = \[([^\]]*)\] as const;/) ?? [];
  return list !== undefined && /["']production["']/.test(list);
}

/** The run as the plan job's environment describes it, and the repository's files it reads. */
function runFromEnvironment(env: NodeJS.ProcessEnv, read: (path: string) => string): Run {
  const value = (name: string): string => env[name] ?? "";
  return {
    event: value("EVENT"),
    channel: value("CHANNEL"),
    promote: value("PROMOTE").trim(),
    ref: value("REF"),
    run: value("RUN"),
    actor: value("ACTOR"),
    triggeringActor: value("TRIGGERING_ACTOR"),
    releasers: value("DESKTOP_RELEASERS"),
    switches: {
      macSigning: value("MAC_SIGNING"),
      winSigning: value("WIN_SIGNING"),
      publishStaging: value("DESKTOP_PUBLISH_STAGING"),
      publishProduction: value("DESKTOP_PUBLISH_PRODUCTION"),
    },
    crateVersion: crateVersion(read("apps/desktop/src-tauri/Cargo.toml")),
    // One tag a line, as git prints them: a tag's name may hold other white space, which must not split it into names no tag has.
    releaseTags: value("RELEASE_TAGS")
      .split(/\r?\n/)
      .filter((tag) => tag !== ""),
    appHasProduction: hasProduction(read("apps/app/src/core/config/endpoints.ts")),
  };
}

function main(): number {
  const root = new URL("../../", import.meta.url);
  const read = (path: string): string => readFileSync(fileURLToPath(new URL(path, root)), "utf8");
  try {
    const plan = planRelease(runFromEnvironment(process.env, read));
    for (const notice of plan.notices) {
      process.stderr.write(`::notice::${notice}\n`);
    }
    for (const warning of plan.warnings) {
      process.stderr.write(`::warning::${warning}\n`);
    }
    const summary = process.env.GITHUB_STEP_SUMMARY ?? "";
    if (summary !== "" && plan.warnings.length > 0) {
      appendFileSync(summary, plan.warnings.map((warning) => `> [!WARNING]\n> ${warning}\n\n`).join(""));
    }
    process.stdout.write(outputs(plan));
    return 0;
  } catch (error) {
    if (error instanceof Refused) {
      process.stderr.write(`::error::Refused: ${error.message}\n`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = main();
}
