// The plain device list's view: what each state of the device list's core (src/core/devices/use-devices.ts) shows, row by row, in words
// written here or the core's own, and what each press asks of the core. The screen (DeviceListScreen.tsx) draws this and decides nothing.
import { plural, t } from "@lingui/core/macro";
import type { RenameTarget } from "@/core/devices/devices-core";
import type { DevicesState } from "@/core/devices/use-devices";

import { type DevicePlatformName, placeWords, REMOVED_WORDS, RENAME_WORDS, takeChatsBackWords } from "../../core/devices/words";
import { lockOutLine, SIGNED_OUT_WORDS } from "../../core/rotation/words";

/** Every word the page writes itself; the rest is the core's (src/core/devices/words.ts). */
export const DEVICE_LIST_WORDS = Object.freeze({
  get title() {
    return t`Devices`;
  },
  get lede() {
    return t`The phones and computers on your account, the browsers signed in to Sylo on the web, and the Chrome extensions that let Sylo use your Chrome.`;
  },
  get add() {
    return t`Add a device`;
  },
  get addHint() {
    return t`Add a new phone or computer to your account`;
  },
  get loading() {
    return t`Reading your devices…`;
  },
  get unavailable() {
    return t`Your devices are listed on a phone or computer that's on your account.`;
  },
  get retry() {
    return t`Try again`;
  },
  get devices() {
    return t`Phones and computers`;
  },
  get logins() {
    return t`Signed in on the web`;
  },
  get extensions() {
    return t`Chrome extensions`;
  },
  get noLogins() {
    return t`Sylo isn't signed in on the web in any browser.`;
  },
  get thisDevice() {
    return t`This device`;
  },
  get remove() {
    return t`Remove`;
  },
  get removing() {
    return t`Removing…`;
  },
  confirm: (name: string) => t`Remove ${name}?`,
  get confirmBody() {
    return t`It can't reach your Sylo any more, and the web logins it approved end too. It keeps your account's keys, so if it's lost or stolen, removing it doesn't lock it out yet. To use it again, add it from a device on your account. You'll confirm it's you first.`;
  },
  // a browser on a computer that can sign in for the person (crypto objects spec, rule 259; backend API spec, rule 152)
  get webType() {
    return t`Browser, keys in software`;
  },
  get webConfirmBody() {
    return t`It stops signing in for you, and your Vault gets a new key that it doesn't have. To use it again, approve it again from a device on your account. You'll confirm it's you first.`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get end() {
    return t`End`;
  },
  get ending() {
    return t`Ending…`;
  },
  get openNow() {
    return t`Open now`;
  },
  get notUsed() {
    return t`Not used yet`;
  },
  approvedOn: (name: string) => t`Approved on ${name}`,
  get fresh() {
    return t`New`;
  },
  get refresh() {
    return t`Read again`;
  },
});

function typeWord(platform: DevicePlatformName | undefined): string {
  switch (platform) {
    case "ios":
      return t`iPhone or iPad`;
    case "android":
      return t`Android`;
    case "windows":
      return t`Windows computer`;
    case "linux":
      return t`Linux computer`;
    case "macos":
      return t`Mac`;
    case "web":
      return t`Browser device`;
    case "terminal":
      return t`Terminal`;
    default:
      return t`Device`;
  }
}

/** A press on the page, and what it says. */
export interface Press {
  readonly label: string;
  readonly isBusy: boolean;
  readonly press: () => void;
}

/**
 * Rename on a row: the command that opens the edit, and, while it is open, the name to start from and what Save and Cancel do. `save` gives back
 * the sentence for a name that didn't go, or nothing once it did (the edit then closes).
 */
export interface RenameView {
  readonly open: Press;
  readonly editing?: {
    readonly start: string;
    readonly hint?: string;
    readonly save: (text: string) => Promise<string | undefined>;
    readonly cancel: () => void;
  };
}

/** What a device looks like in the list: its glyph. `computer` is one whose system isn't known. */
export type DeviceKind = "iphone" | "ipad" | "android" | "mac" | "windows" | "linux" | "computer" | "browser" | "terminal";

const KINDS: Readonly<Record<DevicePlatformName, DeviceKind>> = Object.freeze({
  ios: "iphone",
  android: "android",
  windows: "windows",
  linux: "linux",
  macos: "mac",
  web: "browser",
  terminal: "terminal",
});

/** The glyph of a device by its registration and its label: an iOS device that calls itself an iPad is one. */
function kindOf(platform: DevicePlatformName | undefined, label: string): DeviceKind {
  if (platform === undefined) {
    return "computer";
  }
  return platform === "ios" && /^iPad\b/.test(label) ? "ipad" : KINDS[platform];
}

export interface DeviceRowView {
  readonly key: string;
  readonly name: string;
  readonly kind: DeviceKind;
  /** What it is, and how long since it was last used. */
  readonly line: string;
  readonly place?: string;
  readonly isThis: boolean;
  /** Added since this device last showed the list: the line starts with "New", until the person leaves the page. */
  readonly isNew: boolean;
  readonly remove?: Press;
  readonly rename?: RenameView;
  /** Asked before Remove goes to the core, which then asks for Face ID, a fingerprint or the passcode; or before a browser's chats are taken back. */
  readonly confirm?: { readonly title: string; readonly body: string; readonly yes: Press; readonly no: Press };
  /** A browser given chats, from a device that can take them back: asks first, as Remove does, since it can't be undone and isn't a removal. */
  readonly takeChats?: Press;
}

export interface LoginRowView {
  readonly key: string;
  readonly name: string;
  /** The Chrome extension's link, not a browser signed in to Sylo on the web. */
  readonly isChrome: boolean;
  readonly line: string;
  readonly by?: string;
  readonly place?: string;
  readonly isNew: boolean;
  readonly end?: Press;
  readonly rename?: RenameView;
}

export type DeviceListView =
  | { readonly state: "loading"; readonly line: string }
  /** The first read failed: one plain line and a way to try again, with the page around it. */
  | { readonly state: "failed"; readonly line: string; readonly retry: Press }
  | { readonly state: "unavailable"; readonly line: string; readonly retry: Press }
  | {
      readonly state: "removed";
      readonly title: string;
      readonly body: string;
      readonly erase?: Press;
      readonly erased?: string;
      /** A removed phone that still keeps its keys may lock the other devices out (crypto objects rules 331 and 343): offered before the erase. */
      readonly canLockOut?: true;
      /** It keeps a lock-out it hasn't seen through: no erase is offered while its new key may be the account's only copy; why, and Try again. */
      readonly kept?: { readonly line: string; readonly retry: Press };
    }
  | {
      readonly state: "ready";
      readonly devices: readonly DeviceRowView[];
      readonly logins: readonly LoginRowView[];
      readonly problem?: string;
      readonly refresh: Press;
      /** Tells the core the person saw these (the ones that were new when the page opened), so they aren't new on the next look: called as the page is left. */
      readonly seen: (ids: readonly string[]) => void;
      /** The ids of the rows marked new. */
      readonly fresh: readonly string[];
    };

/** Which device's Remove is being asked about, and how the page changes it. */
export interface Asking {
  readonly id: string | undefined;
  ask(id: string | undefined): void;
}

/**
 * Whether a login is listed: one that is on. An ended one is gone at once, as it is from Apple's and Google's lists (the core keeps it 30 days for
 * what else needs it), and so is one whose time has passed, before the core has read that it expired.
 */
export function isListed(login: { readonly ended?: { readonly at: number }; readonly exp: number }, now: number): boolean {
  return login.ended === undefined && login.exp > now;
}

const NO_RENAMING: Asking = { id: undefined, ask: () => undefined };

/** Rename on the row of `target`, where this device can write its record; `renaming` says which row's edit is open. */
function renameOf(
  state: DevicesState,
  renaming: Asking,
  target: RenameTarget,
  current: string,
  canRename: boolean,
  hint?: string,
): { readonly rename?: RenameView } {
  if (!canRename) {
    return {};
  }
  const open = press(RENAME_WORDS.action, () => renaming.ask(target.id));
  if (renaming.id !== target.id) {
    return { rename: { open } };
  }
  return {
    rename: {
      open,
      editing: {
        start: current,
        ...(hint === undefined ? {} : { hint }),
        save: async (text) => {
          const result = await state.rename(target, text);
          if (result.ok) {
            renaming.ask(undefined);
            return undefined;
          }
          return result.line;
        },
        cancel: () => renaming.ask(undefined),
      },
    },
  };
}

/** The page for `state` at `now`, with `asking` the device whose removal waits on the person's yes. */
export function deviceListView(state: DevicesState, now: number, asking: Asking, renaming: Asking = NO_RENAMING): DeviceListView {
  switch (state.state) {
    case "loading":
      // a first read that came back with a problem leaves the core loading, with the problem said: that is a failed read, not a slow one
      return state.problem === undefined
        ? { state: "loading", line: DEVICE_LIST_WORDS.loading }
        : { state: "failed", line: state.problem.line, retry: press(DEVICE_LIST_WORDS.retry, () => state.refresh()) };
    case "unavailable":
      return { state: "unavailable", line: DEVICE_LIST_WORDS.unavailable, retry: press(DEVICE_LIST_WORDS.retry, () => state.refresh()) };
    case "removed":
      // "Remove and lock out" on another device: its keys are erased already, and the way on is to pair it again (the app's cover says the same)
      if (state.removed?.byRotation === true) {
        return { state: "removed", title: SIGNED_OUT_WORDS.title, body: SIGNED_OUT_WORDS.body, erased: SIGNED_OUT_WORDS.pair };
      }
      if (state.removed?.rotationKept === true) {
        return {
          state: "removed",
          title: REMOVED_WORDS.title,
          body: REMOVED_WORDS.body,
          canLockOut: true,
          kept: { line: lockOutLine("rotation_kept"), retry: press(DEVICE_LIST_WORDS.retry, () => state.refresh()) },
        };
      }
      return state.removed?.isErased === true
        ? { state: "removed", title: REMOVED_WORDS.title, body: REMOVED_WORDS.body, erased: REMOVED_WORDS.erased }
        : {
            state: "removed",
            title: REMOVED_WORDS.title,
            body: REMOVED_WORDS.body,
            erase: press(REMOVED_WORDS.erase, () => state.eraseRemoved()),
            canLockOut: true,
          };
    default:
      break;
  }
  const names = new Map(state.devices.map((device) => [device.id, device.name]));
  // a device added or a browser logged in since this device last showed the list: marked on its own row, where Remove and End already are
  const fresh = new Set(state.notices.map((notice) => notice.id));
  return {
    state: "ready",
    devices: newFirst(
      state.devices.map((device): DeviceRowView => {
        const type = device.web !== undefined ? DEVICE_LIST_WORDS.webType : typeWord(device.platform);
        const used = device.isThis
          ? DEVICE_LIST_WORDS.thisDevice
          : device.lastUse !== undefined
            ? t`Last used ${ago(device.lastUse, now)}`
            : device.added !== undefined
              ? t`Added ${ago(device.added, now)}`
              : undefined;
        const place = placeWords(device.place);
        const isNew = fresh.has(device.id);
        const row = {
          key: device.id,
          name: device.name,
          kind: device.web !== undefined ? ("browser" as const) : kindOf(device.platform, device.name),
          line: [isNew ? DEVICE_LIST_WORDS.fresh : undefined, type, used].filter(isWords).join(" · "),
          ...(place === undefined ? {} : { place }),
          isThis: device.isThis,
          isNew,
          ...renameOf(state, renaming, { kind: "device", id: device.id }, device.label ?? "", device.canRename),
        };
        const chats = takeChatsOf(state, asking, device);
        if (chats.confirm !== undefined || !device.canRemove) {
          return { ...row, ...chats };
        }
        if (device.isRemoving) {
          return { ...row, remove: { label: DEVICE_LIST_WORDS.removing, isBusy: true, press: () => undefined } };
        }
        const remove = press(DEVICE_LIST_WORDS.remove, () => asking.ask(device.id));
        if (asking.id !== device.id) {
          return { ...row, ...chats, remove };
        }
        return {
          ...row,
          ...chats,
          remove,
          confirm: {
            title: DEVICE_LIST_WORDS.confirm(device.name),
            body: device.web !== undefined ? DEVICE_LIST_WORDS.webConfirmBody : DEVICE_LIST_WORDS.confirmBody,
            yes: press(DEVICE_LIST_WORDS.remove, () => {
              asking.ask(undefined);
              state.remove(device.id);
            }),
            no: press(DEVICE_LIST_WORDS.cancel, () => asking.ask(undefined)),
          },
        };
      }),
    ),
    logins: newFirst(
      state.logins
        .filter((login) => isListed(login, now))
        .map((login): LoginRowView => {
          const status = t`Ends ${ahead(login.exp, now)}`;
          const used =
            login.isOpen === true
              ? DEVICE_LIST_WORDS.openNow
              : login.lastUse === undefined
                ? DEVICE_LIST_WORDS.notUsed
                : t`Last used ${ago(login.lastUse, now)}`;
          const by = names.get(login.by);
          const place = placeWords(login.place);
          const isNew = fresh.has(login.grant);
          return {
            key: login.grant,
            name: login.name,
            isChrome: login.isChrome === true,
            line: [isNew ? DEVICE_LIST_WORDS.fresh : undefined, used, status].filter(isWords).join(" · "),
            ...(by === undefined ? {} : { by: DEVICE_LIST_WORDS.approvedOn(by) }),
            ...(place === undefined ? {} : { place }),
            isNew,
            ...renameOf(
              state,
              renaming,
              { kind: "login", id: login.grant },
              login.label ?? "",
              login.canRename,
              login.isChrome === true ? RENAME_WORDS.chromeHint : undefined,
            ),
            ...(login.isEnding
              ? { end: { label: DEVICE_LIST_WORDS.ending, isBusy: true, press: () => undefined } }
              : login.canEnd
                ? { end: press(DEVICE_LIST_WORDS.end, () => state.end(login.grant)) }
                : {}),
          };
        }),
    ),
    ...(state.problem === undefined ? {} : { problem: state.problem.line }),
    refresh: press(DEVICE_LIST_WORDS.refresh, () => state.refresh()),
    fresh: [...fresh],
    seen: (ids) => {
      for (const id of ids) {
        if (fresh.has(id)) {
          state.seen(id);
        }
      }
    },
  };
}

/** What is new goes to the top, after this device: a device that was added and never used would otherwise sort below the fold. */
function newFirst<T extends { readonly isNew: boolean; readonly isThis?: boolean }>(rows: readonly T[]): T[] {
  return [
    ...rows.filter((row) => row.isThis === true),
    ...rows.filter((row) => row.isNew && row.isThis !== true),
    ...rows.filter((row) => !row.isNew && row.isThis !== true),
  ];
}

/** What the asking state names while the person is asked whether to take a browser's chats back: apart from Remove's, which is the device's id. */
const CHATS_ASK = "chats:";

/** A browser's "Take back chats", where its entry says this device can, and the question it asks first while it is the one asked. */
function takeChatsOf(state: DevicesState, asking: Asking, device: DevicesState["devices"][number]): Pick<DeviceRowView, "takeChats" | "confirm"> {
  const web = device.web;
  const take = state.takeChatsBack;
  if (web === undefined || take === undefined || (web.canTakeChats !== true && web.isTakingChats !== true)) {
    return {};
  }
  const words = takeChatsBackWords();
  if (web.isTakingChats === true) {
    return { takeChats: { label: words.action, isBusy: true, press: () => undefined } };
  }
  const takeChats = press(words.action, () => asking.ask(`${CHATS_ASK}${device.id}`));
  if (asking.id !== `${CHATS_ASK}${device.id}`) {
    return { takeChats };
  }
  return {
    takeChats,
    confirm: {
      title: words.title,
      body: words.body,
      yes: press(words.confirm, () => {
        asking.ask(undefined);
        void take(device.id);
      }),
      no: press(DEVICE_LIST_WORDS.cancel, () => asking.ask(undefined)),
    },
  };
}

function press(label: string, act: () => void): Press {
  return { label, isBusy: false, press: act };
}

function isWords(part: string | undefined): part is string {
  return part !== undefined && part !== "";
}

/** How long ago `at` was, roughly: what a list of devices needs, not a clock. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 2) return t`just now`;
  if (minutes < 60) return plural(minutes, { one: "# minute ago", other: "# minutes ago" });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, { one: "an hour ago", other: "# hours ago" });
  const days = Math.floor(hours / 24);
  return plural(days, { one: "yesterday", other: "# days ago" });
}

/** How long until `at`, as roughly. */
export function ahead(at: number, now: number): string {
  const minutes = Math.max(0, Math.ceil((at - now) / 60_000));
  if (minutes < 60) return plural(Math.max(minutes, 1), { one: "in a minute", other: "in # minutes" });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return plural(hours, { one: "in an hour", other: "in # hours" });
  const days = Math.round(hours / 24);
  return plural(days, { one: "tomorrow", other: "in # days" });
}
