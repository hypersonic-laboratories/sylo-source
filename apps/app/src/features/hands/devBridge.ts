/**
 * Dev only: a made-up Mac for the desktop window's page when it runs without the desktop app (a headless look at Computer use). It answers
 * the page's twenty-six commands as the native host does (apps/desktop/src-tauri/src/hands/commands.rs): tightening applies at once, anything that
 * loosens waits for a "confirmation" (here a pause, then the seed's answer), one at a time, and three Nos in a row turn the next one away.
 * Never loaded in a release build, and never used where the window has a host of its own (store.ts).
 *
 * Seeded by the address the page loaded at, `?state=`:
 *   new          nothing chosen, nothing granted (the default)
 *   ready        folders chosen, permissions granted, linked
 *   unlinked     as ready, but not linked (what a Mac says until its own connection ships)
 *   paused · working · asking · reset     as ready, in that state
 *   declines     as ready, and every confirmation is answered No
 *   linking      as new, and "Set up" links this Mac after its confirmation
 *   unsupported  a system without hands
 *   wrongenv     as new, with permissions granted, and "Set up" is turned away: this Mac's token is for another environment
 *   welcome      as new, with this Mac's answer to setup's first page forgotten, so the first run offers setup again
 *   reopen       as ready, with Screen Recording asked for and still reading no (granted, waiting for Sylo to reopen)
 *   ax           as new, with only Accessibility granted (setup's permissions page: one yes, the rest not yet)
 *   full         as ready, with every permission granted (the page all green)
 *   fda-reopen   as ax, with Full Disk Access's pane opened and still reading no (waiting for Sylo to reopen)
 *   revoked      as ready, and Accessibility is turned off 2.5 s in
 *   refused      as ready, and 2.5 s in a step in Mail comes back needs_permission, macOS now saying no to Accessibility
 *
 * and `&keep=1`: the page setup was left on is kept, as when the app is quit and opened again (otherwise a seed forgets it).
 *
 * and `?update=`: none (the default; no feed, so no update to speak of) · current · downloading (42%) · ready (a newer build waits for Restart;
 * pressing it reloads the page as a restarted app, with no update left; with `&busy=1` it waits for the Mac first, then does) · waiting (`&on=sylo`:
 * the computer that hosts your Sylo waits for its run) · restarting (a press under way) · available
 * (a .deb's newer build: its button only answers that the download page was opened) · failed (`&code=` signature, download, not_writable…) ·
 * move (run from the DMG: Move reloads the page as the copy in Applications). Check for updates answers after a moment: what the state says, or
 * with `&updateCheck=newer` a newer build that then downloads and is ready, with `&updateCheck=failed` no answer from the feed.
 * and `&press=`, Restart on a computer that hosts your Sylo (answered at once, the state still ready until its agent takes the ask): hosted (then
 * finishing a run, restarting, and the page reloads as the restarted app) · nothing (nothing to install after all: current) · lost (never taken).
 * and `?vaults=`: 1 (a vault is chosen, and the picker returns another) · pick (one is chosen, and the picker returns a folder that is not a vault) · disk (the picker returns a vault macOS guards, which needs Full Disk Access)
 * and `?activity=`: reads (a busy stretch of Remote: quiet reads of Claude Code around a send, a start asked about and a refusal) · sample (a week of steps for any seed that is set up: allowed, asked, said no, blocked, stopped) · many (as sample, over 100
 * entries, so the panel offers Show earlier) · empty (the default: nothing yet)
 * and `?login=`: off (the default) · on · none (not Sylo.app, so no login item, and no reopening). Reopening the app reloads the page, as a
 * reopened Mac: `reopen` comes back ready, and `fda-reopen` comes back with Full Disk Access granted.
 * Opening Accessibility's pane "flips the switch" a moment later, as a person does in System Settings, so the rows move by themselves.
 */
import type { ActivityEntry, HandsCommand, Invoke, PermissionStatus, Verdict } from "@/core/desktop/hands-commands";

import { readsLog } from "./activity-fixture";

type Folder = { folder: string; sylo: boolean; see: Verdict; change: Verdict; delete: Verdict; vault?: boolean | null };
type Mac = {
  supported: boolean;
  version: number;
  paused: boolean;
  reset: boolean;
  /** Remote on this Mac (the one switch); turning it on waits for a confirmation, as the host's does. */
  remote: boolean;
  /** "Start Code sessions from Slack" on this made-up Mac. */
  slackCode: boolean;
  linked: boolean;
  acting: string | null;
  asking: boolean;
  confirming: boolean;
  permissions: Record<"accessibility" | "screenRecording" | "fullDiskAccess" | "calendars" | "contacts", PermissionStatus>;
  folders: Folder[];
  /** How this Mac's person answers a confirmation. */
  says: "yes" | "no";
  /** Whether this Mac can link yet. */
  links: boolean;
  /** Why the host turns a token away (`TokenWhy`), when it does. */
  refuses?: string;
  declined: number;
  /** Whether the app opens at login; null outside Sylo.app. */
  login: boolean | null;
  /** Keep this Mac awake while it's plugged in. */
  keepAwake: boolean;
};

const STRICT: Record<Verdict, number> = { allow: 0, ask: 1, deny: 2 };
const CONFIRM_MS = 1400;
const PICK_MS = 900;

const granted = { accessibility: "granted", screenRecording: "granted", fullDiskAccess: "granted", calendars: "granted", contacts: "notAsked" } as const;

function seeded(seed: string | null, loginSeed: string | null): Mac {
  const fresh: Mac = {
    supported: seed !== "unsupported",
    version: 1,
    paused: false,
    reset: false,
    remote: false,
    slackCode: false,
    linked: false,
    acting: null,
    asking: false,
    confirming: false,
    permissions: { accessibility: "notGranted", screenRecording: "notGranted", fullDiskAccess: "notGranted", calendars: "notAsked", contacts: "notAsked" },
    folders: [],
    says: "yes",
    links: seed === "linking",
    declined: 0,
    login: loginSeed === "none" ? null : loginSeed === "on",
    keepAwake: false,
  };
  if (!seed || seed === "new" || seed === "linking" || seed === "unsupported" || seed === "welcome") return fresh;
  if (seed === "wrongenv") return { ...fresh, links: true, refuses: "wrong_env", permissions: { ...granted } };
  if (seed === "ax" || seed === "fda-reopen") return { ...fresh, permissions: { ...fresh.permissions, accessibility: "granted" } };
  const ready: Mac = {
    ...fresh,
    linked: seed !== "unlinked",
    links: true,
    permissions: { ...granted },
    folders: [
      { folder: "~/Sylo", sylo: true, see: "allow", change: "allow", delete: "allow" },
      { folder: "~/Documents", sylo: false, see: "allow", change: "ask", delete: "ask" },
    ],
  };
  if (seed === "paused") return { ...ready, paused: true };
  if (seed === "working") return { ...ready, acting: "com.apple.mail" };
  if (seed === "asking") return { ...ready, acting: "com.apple.mail", asking: true };
  if (seed === "reset") return { ...fresh, reset: true, permissions: { ...granted } };
  if (seed === "declines") return { ...ready, says: "no" };
  if (seed === "reopen") return { ...ready, permissions: { ...granted, screenRecording: "notGranted" } };
  if (seed === "full") return ready;
  return ready;
}

const params = typeof location === "undefined" ? null : new URLSearchParams(location.search);
/** The seed the page loaded with, or undefined: the store starts such a Mac from nothing remembered. */
export const devSeed: string | undefined = params?.get("state") ?? undefined;
/** The permissions this page "asked for" before it loaded, as after a prompt: Screen Recording for `reopen`, Full Disk Access for `fda-reopen`. */
/** The reason this seed's Mac turns the session's token away, when it does: a headless page has no session token to hand it, so the page says it without one. */
export const devRefusal: string | undefined = devSeed === "wrongenv" ? "wrong_env" : undefined;
export const devAsked: readonly string[] = devSeed === "reopen" ? ["screenRecording"] : devSeed === "fda-reopen" ? ["fullDiskAccess"] : [];

/** `?vaults=1`: a vault is already chosen, and the next folder the picker returns is another vault (`?vaults=pick`: the picker returns a folder that is not one; `?vaults=disk`: it returns a vault macOS guards, which needs Full Disk Access). */
const devVaults = params?.get("vaults") ?? null;
let mac = withVaults(seeded(devSeed ?? null, params?.get("login") ?? null));

function withVaults(from: Mac): Mac {
  if (devVaults !== "1" && devVaults !== "pick") return from;
  return { ...from, folders: [...from.folders, { folder: "~/Documents/Field Notes", sylo: false, see: "allow", change: "allow", delete: "ask", vault: true }] };
}
let waiters: (() => void)[] = [];
let log: ActivityEntry[] = sampleLog(params?.get("activity") ?? null);

/** The activity a seeded Mac has done, newest first: a day of steps of each kind, repeated back over the days before for `many`. */
function sampleLog(look: string | null): ActivityEntry[] {
  if (look === "reads") return readsLog(Date.now());
  if (look !== "sample" && look !== "many") return [];
  const now = Date.now();
  const at = (days: number, hours: number) => now - days * 86_400_000 - hours * 3_600_000;
  const day: Omit<ActivityEntry, "seq" | "at">[] = [
    { target: "com.apple.mail", op: "mail_search", outcome: "allowed", code: undefined, ms: 140, label: "Searched Mail" },
    { target: "com.apple.MobileSMS", op: "messages_send", outcome: "you_allowed", code: undefined, ms: 9200, label: "Sent a message to Ana Pérez in Messages" },
    { target: "com.apple.Notes", op: "notes_add", outcome: "allowed", code: undefined, ms: 310, label: "Added the note “Groceries”" },
    { target: "com.apple.iCal", op: "calendar_delete", outcome: "you_said_no", code: "declined", ms: 4100, label: "Delete the event “Dentist”" },
    { target: "com.apple.Safari", op: "click", outcome: "not_allowed", code: "denied", ms: 3, label: "Click in Safari" },
    { target: "~/Sylo", op: "files_write", outcome: "allowed", code: undefined, ms: 22, label: "Saved “Trip plan.md” in ~/Sylo" },
    { target: "com.apple.mail", op: "mail_send", outcome: "no_answer", code: "ask_expired", ms: 120_000, label: "Send an email to Sam" },
    { target: "com.apple.Notes", op: "notes_read", outcome: "stopped", code: "paused", ms: 800, label: "Read the note “Lisbon”" },
  ];
  const days = look === "many" ? 14 : 3;
  const entries: ActivityEntry[] = [];
  for (let d = days - 1; d >= 0; d--) {
    for (const [i, one] of day.entries()) entries.push({ ...one, seq: entries.length + 1, at: at(d, (day.length - i) * 0.7 + (d === 0 ? 0 : 2)) });
  }
  return entries.reverse();
}

function bump() {
  mac = { ...mac, version: mac.version + 1 };
  const waiting = waiters;
  waiters = [];
  for (const wake of waiting) wake();
}

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const refused = (code: string) => ({ supported: true, ok: false, code });
const done = (more: object = {}) => ({ supported: true, ok: true, ...more });

// Dev: window.__devLink("connecting") / ("connected") moves the made-up Mac's connection, to look at the row through a blip and an outage.
let linkState = "connected";
if (typeof window !== "undefined") {
  (window as unknown as { __devLink: (to: string) => void }).__devLink = (to) => {
    linkState = to;
    bump();
  };
}

function state() {
  if (!mac.supported) return { supported: false };
  return {
    supported: true,
    version: mac.version,
    paused: mac.paused,
    reset: mac.reset,
    remote: mac.remote,
    slackCode: mac.slackCode,
    linked: mac.linked,
    connection: mac.linked ? linkState : "off",
    wantsToken: false,
    acting: mac.acting,
    asking: mac.asking,
    confirming: mac.confirming,
    permissions: mac.permissions,
    folders: mac.folders,
    keepAwake: mac.keepAwake,
    chromeExtension: false,
  };
}

type Settings = Pick<Mac, "paused" | "folders" | "remote">;
type Change = { kind?: string; folder?: string; class?: string; verdict?: string };

/** The settings after `changes`, or the code that refuses them (as policy::apply does). */
function apply(before: Settings, changes: Change[]): Settings | string {
  let folders = before.folders.map((folder) => ({ ...folder }));
  for (const change of changes) {
    const cls = change.class as "see" | "change" | "send" | "delete" | undefined;
    const verdict = change.verdict as Verdict | undefined;
    if (change.kind === "removeFolder") {
      folders = folders.filter((folder) => folder.folder !== change.folder);
    } else if (change.kind === "setFolder" && cls && cls !== "send" && verdict) {
      const folder = folders.find((one) => one.folder === change.folder);
      if (!folder) return "not_chosen";
      if (cls === "delete" && verdict === "allow") return "invalid";
      folder[cls] = verdict;
    } else if (change.kind === "keepSyloFolder") {
      if (!folders.some((folder) => folder.sylo)) folders.unshift({ folder: "~/Sylo", sylo: true, see: "allow", change: "allow", delete: "allow" });
    } else return "invalid";
  }
  return { paused: before.paused, remote: before.remote, folders };
}

function loosens(before: Settings, after: Settings): boolean {
  if (before.paused && !after.paused) return true;
  if (!before.remote && after.remote) return true;
  const looser = <T extends { see: Verdict; change: Verdict; delete: Verdict; send?: Verdict }>(old: T | undefined, next: T) =>
    !old || (["see", "change", "send", "delete"] as const).some((cls) => STRICT[next[cls] ?? "deny"] < STRICT[old[cls] ?? "deny"]);
  return after.folders.some((folder) =>
    looser(
      before.folders.find((one) => one.folder === folder.folder),
      folder,
    ),
  );
}

/** What going to `after` tightens, kept even when the rest is turned down. */
function tightened(before: Settings, after: Settings): Settings {
  const keep = <T extends { see: Verdict; change: Verdict; delete: Verdict; send?: Verdict }>(old: T, next: T | undefined): T | null => {
    if (!next) return null;
    const one = { ...old };
    for (const cls of ["see", "change", "send", "delete"] as const) {
      const to = next[cls];
      if (to && STRICT[to] > STRICT[old[cls] ?? "deny"]) (one as Record<string, Verdict>)[cls] = to;
    }
    return one;
  };
  return {
    paused: before.paused || after.paused,
    remote: before.remote && after.remote,
    folders: before.folders.flatMap(
      (folder) =>
        keep(
          folder,
          after.folders.find((one) => one.folder === folder.folder),
        ) ?? [],
    ),
  };
}

/** Changes the settings as the host does: at once when nothing loosens, and otherwise only after the confirmation's yes. */
async function change(make: (before: Settings) => Settings | string) {
  const after = make(mac);
  if (typeof after === "string") return refused(after);
  if (!loosens(mac, after)) {
    mac = { ...mac, ...after, reset: false };
    bump();
    return done({ saved: true });
  }
  mac = { ...mac, ...tightened(mac, after) };
  if (mac.declined >= 3) return refused("throttled");
  if (mac.confirming) return refused("busy");
  mac = { ...mac, confirming: true };
  bump();
  await later(CONFIRM_MS);
  mac = { ...mac, confirming: false };
  if (mac.says === "no") {
    mac = { ...mac, declined: mac.declined + 1 };
    bump();
    return refused("declined");
  }
  const again = make(mac);
  if (typeof again === "string") {
    bump();
    return refused("changed");
  }
  mac = { ...mac, ...again, reset: false, declined: 0 };
  bump();
  return done({ saved: true });
}

// The seeds that change by themselves: a permission turned off in System Settings, and a step that finds one missing.
if (devSeed === "revoked") {
  setTimeout(() => {
    mac = { ...mac, permissions: { ...mac.permissions, accessibility: "notGranted" } };
    bump();
  }, 2500);
}
if (devSeed === "refused") {
  log = [
    {
      seq: 1,
      at: Date.now() - 60_000,
      target: "com.apple.Notes",
      op: "notes_list",
      outcome: "allowed",
      code: undefined,
      ms: 120,
      label: "Looked at your notes",
    },
  ];
  setTimeout(() => {
    mac = { ...mac, acting: "com.apple.mail" };
    bump();
    setTimeout(() => {
      const entry: ActivityEntry = {
        seq: 2,
        at: Date.now(),
        target: "com.apple.mail",
        op: "mail_search",
        outcome: "not_allowed",
        code: "needs_permission",
        ms: 40,
        label: "Searched Mail",
      };
      log = [entry, ...log];
      mac = { ...mac, acting: null, permissions: { ...mac.permissions, accessibility: "notGranted" } };
      bump();
    }, 600);
  }, 2500);
}

async function request(kind: string) {
  await later(PICK_MS);
  // Screen Recording asked for mid-run: macOS takes the grant, but this process reads it only once Sylo reopens
  if (devSeed === "reopen" && kind === "screenRecording") return done();
  // the common apps are asked about together, and macOS holds the answers: nothing here changes
  if (kind === "apps") return done();
  if (kind in mac.permissions && kind !== "fullDiskAccess") {
    mac = { ...mac, permissions: { ...mac.permissions, [kind]: "granted" } };
  } else return refused("invalid");
  bump();
  return done();
}

/** System Settings opens; a person flipping the switch there shows 1.2 s later. Screen Recording and Full Disk Access only read yes after a reopen. */
function openPane(pane: string) {
  if (pane === "accessibility") {
    setTimeout(() => {
      mac = { ...mac, permissions: { ...mac.permissions, accessibility: "granted" } };
      bump();
    }, 1200);
  }
  return done();
}

/** Start over for one permission: the made-up Mac forgets its entry, so the row reads not allowed again. */
function resetPane(pane: string) {
  if (pane !== "accessibility" && pane !== "screenRecording" && pane !== "fullDiskAccess") return refused("invalid");
  mac = { ...mac, permissions: { ...mac.permissions, [pane]: "notAsked" } };
  bump();
  return done();
}

async function choose(kind: string) {
  if (mac.confirming) return refused("busy");
  mac = { ...mac, confirming: true };
  bump();
  await later(PICK_MS);
  mac = { ...mac, confirming: false };
  if (mac.says === "no") {
    bump();
    return refused("cancelled");
  }
  if (kind === "vault" && devVaults === "pick") return refused("not_a_vault");
  if (kind === "vault" && devVaults === "disk") {
    // a folder macOS guards, without Full Disk Access: kept, and not looked into
    if (!mac.folders.some((folder) => folder.folder === "~/Documents/Locked Notes")) {
      mac = {
        ...mac,
        folders: [...mac.folders, { folder: "~/Documents/Locked Notes", sylo: false, see: "allow", change: "allow", delete: "ask", vault: null }],
      };
    }
    bump();
    return done({ saved: true, folder: "~/Documents/Locked Notes", needsFullDiskAccess: true });
  }
  if (devVaults === "1" && !mac.folders.some((folder) => folder.folder === "~/Developer/Journal")) {
    mac = { ...mac, folders: [...mac.folders, { folder: "~/Developer/Journal", sylo: false, see: "allow", change: "allow", delete: "ask", vault: true }] };
    bump();
    return done({ saved: true, folder: "~/Developer/Journal" });
  }
  if (!mac.folders.some((folder) => folder.folder === "~/Projects")) {
    mac = { ...mac, folders: [...mac.folders, { folder: "~/Projects", sylo: false, see: "allow", change: "ask", delete: "ask" }] };
  }
  bump();
  return done({ saved: true, folder: "~/Projects" });
}

/** Open at login applies at once, on or off: the Mac asks nothing for it. */
async function setLogin(enabled: boolean) {
  if (mac.login === null) return refused("unavailable");
  mac = { ...mac, login: enabled };
  bump();
  return done({ enabled });
}

/** Keep awake applies at once, on or off: the Mac asks nothing for it. */
async function setAwake(enabled: boolean) {
  mac = { ...mac, keepAwake: enabled };
  bump();
  return done({ enabled });
}

async function link() {
  if (!mac.links) return refused("unsupported");
  if (mac.linked) return done();
  if (mac.refuses) return { ...refused("invalid"), why: mac.refuses };
  if (mac.confirming) return refused("busy");
  mac = { ...mac, confirming: true };
  bump();
  await later(CONFIRM_MS);
  mac = { ...mac, confirming: false, linked: mac.says === "yes" };
  bump();
  return mac.linked ? done() : refused("declined");
}

let update: string | null = params?.get("update") ?? null;
let updateOn: string | null = params?.get("on") ?? null;
/** The previews setting, as the made-up app keeps it. */
let previews = true;
const UPDATE_VERSION = "1.4.1";

function updateState(): Record<string, unknown> | null {
  switch (update) {
    case "current":
    case "move":
      return { state: update };
    case "downloading":
      return { state: update, version: UPDATE_VERSION, percent: 42 };
    case "waiting":
      return updateOn === "sylo" ? { state: update, version: UPDATE_VERSION, on: "sylo" } : { state: update, version: UPDATE_VERSION };
    case "ready":
    case "restarting":
    case "available":
      return { state: update, version: UPDATE_VERSION };
    case "failed":
      return { state: update, code: params?.get("code") ?? "signature", version: UPDATE_VERSION };
    default:
      return null;
  }
}

/** Reloads the page as the app opened again after an update, with nothing newer left. */
function restarted() {
  const next = new URLSearchParams(location.search);
  next.set("update", "current");
  next.delete("updateCheck");
  setTimeout(() => location.assign(`${location.pathname}?${next}`), PICK_MS);
  return new Promise(() => {});
}

async function checkUpdate() {
  await later(CONFIRM_MS);
  const asked = params?.get("updateCheck");
  if (asked === "newer" && update === "current") {
    update = "downloading";
    setTimeout(() => {
      update = "ready";
    }, CONFIRM_MS * 3);
  }
  const now = updateState();
  if (now === null) return refused("unavailable");
  return done({ ...now, checked: asked === "failed" ? "failed" : update === "current" ? "none" : "newer" });
}

async function installUpdate() {
  if (update === "move") return restarted();
  if (update !== "ready") return refused("unavailable");
  const press = params?.get("press");
  if (press === "hosted" || press === "nothing") {
    // the agent's next tick takes the ask a few seconds on
    setTimeout(() => {
      update = press === "nothing" ? "current" : "waiting";
      updateOn = "sylo";
    }, CONFIRM_MS * 2);
    if (press === "hosted") {
      setTimeout(() => {
        update = "restarting";
      }, CONFIRM_MS * 5);
      setTimeout(() => void restarted(), CONFIRM_MS * 8);
    }
    return done({ waiting: true });
  }
  if (press === "lost") return done({ waiting: true });
  if (params?.get("busy") === "1") {
    update = "waiting";
    setTimeout(() => void restarted(), CONFIRM_MS * 3);
    return done({ waiting: true });
  }
  return restarted();
}

const COMMANDS: Record<HandsCommand, (args: Readonly<Record<string, unknown>>) => unknown> = {
  hands_state: () => state(),
  hands_wait: async ({ after, timeoutMs }) => {
    if (mac.version === after) await Promise.race([new Promise<void>((resolve) => waiters.push(resolve)), later(Number(timeoutMs) || 0)]);
    return done({ version: mac.version });
  },
  hands_activity: ({ limit, before }) => done({ entries: log.filter((one) => typeof before !== "number" || one.seq < before).slice(0, Number(limit) || 0) }),
  hands_request_permission: ({ kind }) => request(String(kind)),
  hands_open_settings: ({ pane }) => openPane(String(pane)),
  hands_reset_permission: ({ pane }) => resetPane(String(pane)),
  hands_set_policy: ({ changes }) => change((before) => (Array.isArray(changes) && changes.length ? apply(before, changes as Change[]) : "invalid")),
  hands_pause: ({ paused }) => change((before) => ({ ...before, paused: paused === true })),
  hands_set_remote: ({ on }) => change((before) => ({ ...before, remote: on === true })),
  hands_set_slack_code: ({ on }) => change((before) => ({ ...before, slackCode: on === true })),
  hands_choose: ({ kind }) => choose(String(kind)),
  hands_token: () => link(),
  // the made-up Mac never moves device: there is no link to make again
  hands_relink: () => refused("unavailable"),
  // nothing to tell: the made-up Mac has no menu bar
  hands_place: () => done(),
  // the made-up Mac renews no tokens of its own: it takes the session and keeps nothing
  hands_session: () => done(),
  hands_session_forget: () => done(),
  hands_take_join: () => done(),
  hands_unlink: () => {
    mac = { ...mac, linked: false, keepAwake: false };
    bump();
    return done();
  },
  login_item_get: () => (mac.login === null ? refused("unavailable") : done({ enabled: mac.login })),
  login_item_set: ({ enabled }) => setLogin(enabled === true),
  app_relaunch: () => {
    if (mac.login === null) return refused("unavailable");
    // a reopened Mac has the grant that waited for it: `reopen` comes back ready
    const next = new URLSearchParams(location.search);
    if (devSeed === "reopen") next.set("state", "ready");
    if (devSeed === "fda-reopen") next.set("state", "full");
    setTimeout(() => location.assign(`${location.pathname}?${next}`), PICK_MS);
    return new Promise(() => {});
  },
  window_tint: ({ color }) => (typeof color === "string" && /^(#[0-9a-f]{6})?$/i.test(color) ? done() : refused("invalid")),
  hands_set_keep_awake: ({ enabled }) => setAwake(enabled === true),
  update_state: () => {
    const now = updateState();
    return now === null ? refused("unavailable") : done(now);
  },
  update_check: () => checkUpdate(),
  update_open_download: () => (update === "available" ? done() : refused("unavailable")),
  update_install: () => installUpdate(),
  notify_show: () => done({ shown: false }),
  notify_previews_get: () => done({ previews }),
  notify_previews_set: ({ previews: on }) => {
    previews = on === true;
    return done({ previews });
  },
  diagnostics_take: () => done({ panic: null, uncleanExit: false, system: "macos", version: "0.0.0" }),
};

/** The made-up Mac's answer to one of the page's commands. A system without hands answers every one the same way. */
export const devInvoke: Invoke = async (command, args) => (mac.supported ? COMMANDS[command](args) : { supported: false });
