// What the person allowed each pod app (spec 2.6; apps spec rule 25): the capabilities of the version they were shown, sealed beside the registry. The only writer is `set`, which
// the `app_grant` frame's handler calls for a frame from a full device; no command, no model and no app reaches it (invariant 3). A grant is read through `granted`, which holds it
// to what the installed version's manifest still names, so a version that asks for less keeps the intersection and a later one that asks for more is not granted what it adds.
import { CAPABILITIES } from "@sylo/bundle/api";
import type { Log } from "../log.ts";
import { PodLocked, type PodStore, PodUnreadable } from "./store.ts";

/** What is kept for one app: the version the person was shown and the capabilities they allowed. */
export interface Grant {
  readonly version: number;
  readonly capabilities: readonly string[];
  /** The Drive folders a `drive.read` or `drive.write` grant is limited to, by capability; a Drive capability with no entry holds the whole Drive. */
  readonly folders?: Readonly<Record<string, readonly string[]>>;
  /** The origins `net` listed in the version the person was shown: a later version that names others does not inherit `net` (they are asked again). */
  readonly origins?: readonly string[];
  /** Which kind of client wrote the grant: set only for a browser's companion (lab, `pod_apps_any_client`), so a device's grant keeps the entry it always had. */
  readonly by?: "companion";
}

/** One entry of the grants frame's `folders`. */
export interface GrantFolders {
  readonly capability: "drive.read" | "drive.write";
  readonly folders: string[];
}

const SCOPED = ["drive.read", "drive.write"] as const;

/** The folders kept for the capabilities a grant holds: only a scoped capability that is held, with at least one folder. */
function foldersHeld(folders: Grant["folders"], held: readonly string[]): Grant["folders"] {
  const out: Record<string, readonly string[]> = {};
  for (const capability of SCOPED) {
    const named = folders?.[capability];
    if (held.includes(capability) && named !== undefined && named.length > 0) {
      out[capability] = named;
    }
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

const withFolders = (grant: Grant, folders: Grant["folders"]): Grant => (folders === undefined ? grant : { ...grant, folders });

const withBy = (grant: Grant, by: Grant["by"]): Grant => (by === undefined ? grant : { ...grant, by });

/** What the installed version names: its capabilities, and the origins its `net` lists. */
export interface InstalledShape {
  readonly version: number;
  readonly capabilities: readonly string[];
  readonly origins?: readonly string[] | undefined;
}

/** The origins the `net` capability of an app's manifest lists, for the shape `granted` compares. */
export const netOrigins = (app: {
  readonly capabilities: readonly { readonly api: string; readonly origins?: readonly string[] | undefined }[];
}): readonly string[] => app.capabilities.find((capability) => capability.api === "net")?.origins ?? [];

/** What a grant still holds against the installed version: its capabilities the version names, less `net` when the version lists an origin the person was not shown. */
function stillHeld(grant: Grant, installed: InstalledShape): string[] {
  const named = grant.capabilities.filter((cap) => installed.capabilities.includes(cap));
  const shown = grant.origins;
  if (shown === undefined || installed.origins === undefined || installed.origins.every((origin) => shown.includes(origin))) {
    return named;
  }
  return named.filter((cap) => cap !== "net");
}

const withOrigins = (grant: Grant, origins: Grant["origins"]): Grant => (origins === undefined ? grant : { ...grant, origins });

const known = (name: string): boolean => (CAPABILITIES as readonly string[]).includes(name);

export interface GrantsHost {
  readonly store: PodStore;
  readonly failed: (error: unknown) => void;
  /** One content-free line per grant write: whether it was kept and, when not, the code (`podapp.grant`). */
  readonly log?: Log;
}

/** Why a grant was not kept, in fixed codes; `undefined` means it was. */
export type GrantMiss = "version_mismatch" | "duplicate" | "not_named" | "locked" | "not_installed" | "waiting";

/** The grants of one person's pod apps: instance state of the desk that built it (invariant 15). */
export class PodGrants {
  readonly #host: GrantsHost;

  constructor(host: GrantsHost) {
    this.#host = host;
  }

  #all(): Record<string, Grant> {
    let held: unknown;
    try {
      held = this.#host.store.grants();
    } catch (error) {
      if (error instanceof PodLocked || error instanceof PodUnreadable) {
        // Sealed and unreadable alike mean nothing is granted: an app that cannot be shown to be allowed is not.
        return {};
      }
      throw error;
    }
    const out: Record<string, Grant> = {};
    const apps = (held as { readonly apps?: unknown } | undefined)?.apps;
    if (apps === null || typeof apps !== "object") {
      return out;
    }
    for (const [app, each] of Object.entries(apps)) {
      const grant = each as {
        readonly version?: unknown;
        readonly capabilities?: unknown;
        readonly folders?: unknown;
        readonly by?: unknown;
        readonly origins?: unknown;
      };
      if (Number.isInteger(grant.version) && Array.isArray(grant.capabilities)) {
        const capabilities = (grant.capabilities as unknown[]).filter((cap): cap is string => typeof cap === "string" && known(cap));
        out[app] = withOrigins(
          withBy(
            withFolders({ version: grant.version as number, capabilities }, foldersHeld(readFolders(grant.folders), capabilities)),
            grant.by === "companion" ? "companion" : undefined,
          ),
          readOrigins(grant.origins),
        );
      }
    }
    return out;
  }

  /**
   * What `app` may use now: the capabilities allowed that the installed version still names. When the installed version is not the one granted, the grant is cut to that
   * intersection and kept as the new version's, so a capability a version dropped is not granted again by a later one that names it.
   */
  granted(app: string, installed: InstalledShape): readonly string[] {
    const record = this.#all();
    const grant = record[app];
    if (grant === undefined) {
      return [];
    }
    const now = stillHeld(grant, installed);
    if (grant.version !== installed.version) {
      // the origins the person was shown stay the grant's; a grant from before they were kept takes the installed version's
      const origins = now.includes("net") ? (grant.origins ?? installed.origins) : undefined;
      this.#keep(
        now.length === 0
          ? without(record, app)
          : {
              ...record,
              [app]: withOrigins(withBy(withFolders({ version: installed.version, capabilities: now }, foldersHeld(grant.folders, now)), grant.by), origins),
            },
      );
    }
    return now;
  }

  /**
   * The folders `capability` is limited to for `app`: undefined when it holds the whole Drive (or is not held, which `granted` answers first), else the folders the
   * person picked. Only a device's `app_grant` writes them (invariant 3); an app, a command and the model never reach it.
   */
  foldersOf(app: string, capability: "drive.read" | "drive.write"): readonly string[] | undefined {
    return this.#all()[app]?.folders?.[capability];
  }

  #keep(apps: Record<string, Grant>): boolean {
    try {
      this.#host.store.keepGrants({ v: 1, apps });
      return true;
    } catch (error) {
      if (error instanceof PodLocked) {
        return false;
      }
      throw error;
    }
  }

  /** The whole record for the grants frame: one entry for each app that holds any capability, held to what its installed manifest names. */
  listed(named: (app: string) => InstalledShape | undefined): { app: string; version: number; capabilities: string[]; folders?: GrantFolders[] }[] {
    const out: { app: string; version: number; capabilities: string[]; folders?: GrantFolders[] }[] = [];
    for (const [app, grant] of Object.entries(this.#all())) {
      const now = named(app);
      const kept = now === undefined ? [] : stillHeld(grant, now);
      if (now !== undefined && kept.length > 0) {
        const folders = foldersHeld(grant.folders, kept);
        const listed =
          folders === undefined
            ? []
            : SCOPED.flatMap((capability) => (folders[capability] === undefined ? [] : [{ capability, folders: [...(folders[capability] ?? [])] }]));
        out.push({ app, version: now.version, capabilities: kept, ...(listed.length === 0 ? {} : { folders: listed }) });
      }
    }
    return out;
  }

  /**
   * Keeps what the person allowed `app` at `version`: the whole set, which must be the installed version and within what its manifest names, else nothing is kept. A set smaller
   * than before takes the rest back. Answers `undefined` when it was kept, else the code saying why not, and writes one content-free `podapp.grant` line for either.
   */
  set(
    app: string,
    version: number,
    capabilities: readonly string[],
    installed: InstalledShape,
    folders: readonly GrantFolders[] = [],
    by?: "companion",
  ): GrantMiss | undefined {
    if (version !== installed.version) {
      return this.#miss(app, version, "version_mismatch", capabilities);
    }
    if (new Set(capabilities).size !== capabilities.length) {
      return this.#miss(app, version, "duplicate", capabilities);
    }
    if (!capabilities.every((cap) => installed.capabilities.includes(cap))) {
      return this.#miss(app, version, "not_named", capabilities);
    }
    const record = this.#all();
    const scoped = foldersHeld(Object.fromEntries(folders.map((entry) => [entry.capability, entry.folders])), capabilities);
    const kept = this.#keep(
      capabilities.length === 0
        ? without(record, app)
        : {
            ...record,
            [app]: withOrigins(
              withBy(withFolders({ version, capabilities: [...capabilities] }, scoped), by),
              capabilities.includes("net") ? installed.origins : undefined,
            ),
          },
    );
    if (!kept) {
      return this.#miss(app, version, "locked", capabilities);
    }
    this.#host.log?.("podapp.grant", { app, version, kept: true, capabilities: capabilities.join(",") });
    return undefined;
  }

  /** The log line and code for a grant that was not kept: the app and version as the device sent them, the capabilities it asked for, and the code. */
  #miss(app: string, version: number, code: GrantMiss, capabilities: readonly string[]): GrantMiss {
    this.#host.log?.("podapp.grant", { app, version, kept: false, capabilities: capabilities.join(","), code });
    return code;
  }

  /** The app was removed: what it was allowed goes with it, so another app of the same id starts with nothing. */
  drop(app: string): void {
    const record = this.#all();
    if (record[app] !== undefined && !this.#keep(without(record, app))) {
      this.#host.failed(new PodLocked());
    }
  }
}

function readOrigins(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) ? (value as unknown[]).filter((origin): origin is string => typeof origin === "string") : undefined;
}

function readFolders(value: unknown): Grant["folders"] {
  if (value === null || typeof value !== "object") {
    return undefined;
  }
  const out: Record<string, readonly string[]> = {};
  for (const [capability, folders] of Object.entries(value)) {
    if (Array.isArray(folders)) {
      out[capability] = (folders as unknown[]).filter((each): each is string => typeof each === "string");
    }
  }
  return out;
}

function without(record: Record<string, Grant>, app: string): Record<string, Grant> {
  const { [app]: _gone, ...rest } = record;
  return rest;
}
