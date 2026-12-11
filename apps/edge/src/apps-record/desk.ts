// The person's apps record on the wire (the client protocol, rules 836 to 842): a device's `apps_set` changes the sealed record, each member present
// replacing the one kept and each left out staying, in the order frames arrive, the last winning; every connection of minor 85 or more is then told the
// whole record with `apps`, the sender's included and even for a change that changed nothing. A sealed Sylo without keys holds the changes it is sent in
// memory only, in order, never in storage, until a session brings keys (a change lost meanwhile is sent again by its client, rule 838).
//
// Called inside the order frames are handled in, so its changes need no order of their own.
import {
  type AppEntry,
  type AppPlace,
  type AppsChange,
  type AppsRecord,
  addsOrChangesSoul,
  applyChange,
  DEFAULT_APPS,
  DOCK_MINOR,
  emptyAppsRecord,
  type HubStatus,
  keepDocked,
  MAX_APPS,
  pastBarOf,
} from "@sylo/protocol/client/apps";
import type { AppsFrame, AppsSetFrame } from "@sylo/protocol/client/frames";
import type { AppGrants, AppPins } from "@sylo/protocol/client/hub-app";
import { type Log, logEvent } from "../log.ts";
import { wantsKey } from "../sealed-store.ts";
import { type AppsRecordStore, appsFrameOf, appsViewOf, type KeptApps, keptOf, type RemoteGrantInfo, recordOf, removedAfter, seededFrom } from "./record.ts";

/** The ids of pod apps (apps spec, rule 23): `a-` and a name, at most 24 characters. */
const POD_APP = /^a-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

/** The most changes held in memory while the object holds no keys: a device sends the rest again after its sync (rule 838). */
const MAX_HELD_CHANGES = 32;

export interface AppsDeskHost {
  readonly store: AppsRecordStore;
  /** Whether the record can be read and written now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  readonly now: () => number;
  /**
   * Sends the record to every connection of minor 85 or more that has had its sync: `frame` to one of `DOCK_MINOR` or more, and `older` (the record as a
   * connection below it is shown it, rule 837) to one below.
   */
  readonly broadcast: (frame: AppsFrame, older: AppsFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
  /** Told after the record changed and was kept, so what depends on it (the Hub apps that can run) is read again. */
  readonly changed?: () => Promise<unknown>;
  /** How each Hub tool app of the record stands now (rule 837), told with the record and again whenever it changes. */
  readonly hub?: () => HubStatus;
  /** The Remote grant that stands, told on the Remote entry (rule 1095); undefined when none was set. */
  readonly grant?: () => RemoteGrantInfo | undefined;
}

/** What became of a device's `apps_set`: kept and told, held for keys, or refused because only a full device may add an app or change the soul. */
export type AppsSetOutcome = "kept" | "held" | "refused";

/** The change an `apps_set` frame makes. */
export function changeOfFrame(frame: AppsSetFrame): AppsChange {
  return {
    ...(frame.apps === undefined ? {} : { apps: frame.apps }),
    ...(frame.saved === undefined ? {} : { saved: frame.saved }),
    ...(frame.soul === undefined ? {} : { soul: frame.soul }),
    ...(frame.soulOff === undefined ? {} : { soulOff: frame.soulOff }),
    ...(frame.shown === undefined ? {} : { shown: frame.shown }),
  };
}

export class AppsDesk {
  readonly #host: AppsDeskHost;
  readonly #log: Log;
  #kept: KeptApps | undefined;
  #loaded = false;
  /** The changes held for keys, each with whether it came from a connection that was sent the capped view (`DOCK_MINOR`, rule 837). */
  readonly #pending: { readonly change: AppsChange; readonly capped: boolean }[] = [];

  constructor(host: AppsDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** The record the person has now, read once from the store when the object can read it; undefined before a device sets one. */
  async load(): Promise<boolean> {
    if (!this.#host.ready() || this.#loaded) {
      return this.#loaded;
    }
    try {
      const kept = await this.#host.store.get();
      // A record kept before the default saved skills existed gets them once (rule 839); the marker keeps a skill the person then removed removed.
      const migrated = kept === undefined ? undefined : seededFrom(kept);
      if (migrated !== undefined) {
        await this.#host.store.set(migrated);
      }
      this.#kept = migrated ?? kept;
      this.#loaded = true;
    } catch (error) {
      if (!wantsKey(error)) {
        this.#host.failed(error);
      }
    }
    return this.#loaded;
  }

  /** The record as the person's Sylo reads it when a turn or run begins (rule 837); undefined while none is kept, so the person has added no app. */
  get record(): AppsRecord | undefined {
    return this.#kept === undefined ? undefined : recordOf(this.#kept);
  }

  /** The `apps` frame of a sync for a connection of `minor`: once the server keeps a record, and only on a connection that takes it (rule 837). */
  syncFrame(minor: number, takes: number): AppsFrame | undefined {
    if (this.#kept === undefined || minor < takes) {
      return undefined;
    }
    const hub = this.#host.hub?.();
    return minor < DOCK_MINOR ? appsViewOf(this.#kept, hub, this.#host.grant?.()) : appsFrameOf(this.#kept, hub, this.#host.grant?.());
  }

  /**
   * A device's `apps_set`. `companion` is true for a browser's companion, which may not add an app or change the soul (rule 836). `capped` is true for a
   * connection below `DOCK_MINOR`, which was sent the docked apps past the fifth as `sidebar`: what it writes back keeps them docked (rule 837). `offered` is true for a
   * connection that said `companion_offered_apps`: a companion then may add an app of `OFFERED_APPS`.
   */
  async set(frame: AppsSetFrame, companion: boolean, capped = false, offered = false): Promise<AppsSetOutcome> {
    const change = changeOfFrame(frame);
    if (companion && addsOrChangesSoul(change, this.#host.ready() ? this.record : undefined, { offered })) {
      this.#count("refused", frame);
      return "refused";
    }
    const kept = this.#host.ready() && (await this.#keep(change, true, capped));
    if (!kept) {
      if (!this.#host.ready()) {
        this.#hold(change, capped);
      }
      this.#count("held", frame);
      this.#host.rekey();
      return "held";
    }
    this.#count("kept", frame);
    return "kept";
  }

  /** A change your Sylo makes itself, `sylo skill save` alone (the commands spec, rule 183): false when the record cannot be written now. */
  async change(change: AppsChange): Promise<boolean> {
    return this.#host.ready() && (await this.#keep(change, false, false, true));
  }

  /**
   * A pod app's entry (apps spec, rule 23): `a-<id>` added at `place`, or with `null` taken out. The one change the pod registry makes to the record, and the only one it
   * may: the list afterwards is the list before with that one entry added, kept where it was, or dropped, so no first-party app is moved, hidden or removed and no other
   * id is touched. `full` when the record already lists as many as it may; `unreadable` when it cannot be written now.
   */
  async podApp(app: string, place: AppPlace | null): Promise<"kept" | "full" | "unreadable"> {
    if (!POD_APP.test(app) || !this.#host.ready() || !(await this.load())) {
      return "unreadable";
    }
    const before: readonly AppEntry[] = this.record?.apps ?? DEFAULT_APPS;
    const listed = before.some((entry) => entry.app === app);
    if (place === null ? !listed : listed) {
      return "kept";
    }
    if (place !== null && before.length >= MAX_APPS) {
      return "full";
    }
    const apps = place === null ? before.filter((entry) => entry.app !== app) : [...before, { app, place }];
    return (await this.change({ apps })) ? "kept" : "unreadable";
  }

  /**
   * Where `app`'s entry sits in the record now: its place and how many `tab` entries come before it, which is what decides whether a device's tab bar draws it
   * (apps spec, rule 6). Undefined while no record is read, or when it does not list the app.
   */
  seat(app: string): { readonly place: AppPlace; readonly docked: number } | undefined {
    const listed = this.record?.apps ?? [];
    const at = listed.findIndex((each) => each.app === app);
    const found = listed[at];
    return found === undefined ? undefined : { place: found.place, docked: listed.slice(0, at).filter((each) => each.place === "tab").length };
  }

  /** Holds a change in memory, in order, the oldest dropped past the bound (rule 838). */
  #hold(change: AppsChange, capped = false): void {
    if (this.#pending.length >= MAX_HELD_CHANGES) {
      this.#pending.shift();
    }
    this.#pending.push({ change, capped });
  }

  /** A session brought keys: the changes held meanwhile are kept, in the order they came. */
  async unlocked(): Promise<void> {
    await this.load();
    const held = this.#pending.splice(0);
    for (const [index, { change, capped }] of held.entries()) {
      try {
        await this.#keep(change, true, capped);
      } catch (error) {
        // The rest of the unlock goes on: this change and the ones after it wait for the next session (a client sends again what was lost, rule 838).
        for (const waiting of held.slice(index)) {
          this.#hold(waiting.change, waiting.capped);
        }
        if (!wantsKey(error)) {
          this.#host.failed(error);
        }
        return;
      }
    }
  }

  /** The person's data was erased with the account's keys: nothing of the record stays in memory. */
  forget(): void {
    this.#kept = undefined;
    this.#loaded = false;
    this.#pending.length = 0;
  }

  /**
   * What a change writes and the marker kept with it. A connection below `DOCK_MINOR` never saw the apps the record's `pastBar` lists as docked, so its list does
   * not take them off the rail, and what it is shown after is the list it sent (`keepDocked`). A device of 232 or more says what is docked: the marker is the docked
   * apps past its fifth. A change that leaves `apps` out leaves the marker, and so does the server's own removal of an app, which docks nothing.
   */
  #dockedBy(change: AppsChange, capped: boolean, own: boolean): { readonly written: AppsChange; readonly pastBar: readonly string[] | undefined } {
    if (change.apps === undefined) {
      return { written: change, pastBar: this.#kept?.pastBar };
    }
    if (capped) {
      const merged = keepDocked(this.#kept?.apps, this.#kept?.pastBar, change.apps);
      return { written: { ...change, apps: merged.apps }, pastBar: merged.pastBar };
    }
    return { written: change, pastBar: own ? (this.#kept?.pastBar ?? pastBarOf(this.#kept?.apps ?? [])) : pastBarOf(change.apps) };
  }

  async #keep(change: AppsChange, notify = false, capped = false, own = false): Promise<boolean> {
    if (!(await this.load())) {
      // A record is stored but this session's keys can't open it: building on an empty one would seal over it, so the change waits for a session that can.
      this.#hold(change, capped);
      return false;
    }
    const { written, pastBar } = this.#dockedBy(change, capped, own);
    const record = applyChange(this.#kept === undefined ? emptyAppsRecord() : recordOf(this.#kept), written);
    const kept = keptOf(
      record,
      this.#host.now(),
      this.#kept?.seeded,
      this.#kept?.grants,
      { ...this.#kept?.shown, ...change.shown },
      this.#kept?.pins,
      pastBar,
      removedAfter(this.#kept?.removed, this.#kept?.apps, record.apps, this.#host.now()),
    );
    await this.#host.store.set(kept);
    this.#kept = kept;
    this.#loaded = true;
    const told = this.#host.hub?.();
    this.#host.broadcast(appsFrameOf(kept, told, this.#host.grant?.()), appsViewOf(kept, told, this.#host.grant?.()));
    // A device's change is read by what depends on it before it is answered; the server's own changes are made by that reader, which has read them already.
    // If that reading moved how a Hub app stands (an update it consented to, a removal), the devices are told the record again with the new standing.
    if (notify) {
      await this.#host.changed?.().catch((error: unknown) => this.#host.failed(error));
      const now = this.#host.hub?.();
      if (JSON.stringify(now ?? {}) !== JSON.stringify(told ?? {}) && this.#kept !== undefined) {
        this.#host.broadcast(appsFrameOf(this.#kept, now, this.#host.grant?.()), appsViewOf(this.#kept, now, this.#host.grant?.()));
      }
    }
    return true;
  }

  /** Tells every connection the record again, with how the Hub apps stand now, after something outside the record moved it (a tool run). Nothing before the record is read. */
  announce(): void {
    if (this.#kept !== undefined && this.#host.ready()) {
      const hub = this.#host.hub?.();
      this.#host.broadcast(appsFrameOf(this.#kept, hub, this.#host.grant?.()), appsViewOf(this.#kept, hub, this.#host.grant?.()));
    }
  }

  /** What each Hub tool app asked for when the person added it (apps spec, rule 21). */
  get grants(): AppGrants {
    return this.#kept?.grants ?? {};
  }

  /** The manifest the person was shown when they added each Hub tool app (apps spec, rule 21). */
  get shown(): Readonly<Record<string, string>> {
    return this.#kept?.shown ?? {};
  }

  /** The apps the person took out of their record and when (the apps spec, rule 16): what a turn says is removed, as against never added, until it is long ago. */
  get removed(): Readonly<Record<string, number>> {
    return this.#kept?.removed ?? {};
  }

  /** The version of each Hub tool app that runs for the person (apps spec, rule 21). */
  get pins(): AppPins {
    return this.#kept?.pins ?? {};
  }

  /**
   * Keeps `grants` and `pins` beside the record, sealed with it, and drops the `shown` mark of each app in `spent`, in the same write: the person's consent is to the one
   * manifest they were shown, and it is used up when a version they were not shown is taken. Not told to devices: they are the server's own marker. False when the record
   * cannot be written now.
   */
  async keepGrants(grants: AppGrants, pins: AppPins, spent: readonly string[]): Promise<boolean> {
    if (!this.#host.ready() || !(await this.load()) || this.#kept === undefined) {
      return false;
    }
    const { grants: _before, pins: _pinned, shown: shownBefore, ...rest } = this.#kept;
    const shown = Object.fromEntries(Object.entries(shownBefore ?? {}).filter(([app]) => !spent.includes(app)));
    const copy = Object.fromEntries(Object.entries(grants).map(([app, uses]) => [app, [...uses]]));
    const pinned = Object.fromEntries(Object.entries(pins).map(([app, pin]) => [app, { ...pin }]));
    const kept: KeptApps = {
      ...rest,
      ...(Object.keys(shown).length === 0 ? {} : { shown }),
      ...(Object.keys(copy).length === 0 ? {} : { grants: copy }),
      ...(Object.keys(pinned).length === 0 ? {} : { pins: pinned }),
    };
    await this.#host.store.set(kept);
    this.#kept = kept;
    return true;
  }

  // Counts and outcomes only: never an id, a place or a skill (rule 838).
  #count(outcome: AppsSetOutcome, frame: AppsSetFrame): void {
    this.#log("apps.set", { outcome, entries: frame.apps?.length ?? 0, saved: frame.saved?.length ?? 0 });
  }
}
