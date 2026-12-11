// The developer screen as rows of words, and the same rows as the text "Copy all" copies, so what a tester pastes is what they saw. Every value
// is a fact about this app, this device and the connection, or an entry of the two logs: ids, codes, counts, times and flags, never anything
// the person wrote or read.
import type { ConnectionStatus } from "../chat/connection.ts";
import type { NotificationsSnapshot } from "../notifications/notifications-core.ts";
import type { LogEntry } from "./app-log.ts";
import type { BuildFacts, Distribution } from "./build-facts.ts";
import type { KeysFacts } from "./keys-facts.ts";
import type { LinkFacts } from "./link-facts.ts";
import { SYLO_DIAGNOSTICS_MINOR, type SyloRecordView, type SyloSummary } from "./sylo-side.ts";

export interface Row {
  readonly label: string;
  readonly value: string;
  /** A row the tester should see first: the app older than your Sylo, a key that should be in hardware and isn't. */
  readonly isWarning?: boolean;
}

export interface Section {
  readonly id: "app" | "sylo" | "keys" | "notifications" | "app-log" | "sylo-log";
  readonly title: string;
  readonly rows: readonly Row[];
  /** One line under the rows, or in their place. */
  readonly note?: string;
}

/** The chat as the screen needs it: undefined while nobody is signed in. */
export interface ChatFacts {
  readonly status: ConnectionStatus;
  readonly isOpen: boolean;
  readonly isOutdated: boolean;
}

export interface DeveloperInput {
  readonly build: BuildFacts;
  readonly link: LinkFacts;
  readonly chat: ChatFacts | undefined;
  /** This device's keys, or undefined where the build holds none (the web, a build without the crypto core) or they aren't read yet. */
  readonly keys: KeysFacts | undefined;
  /** Undefined where the build gets no notifications (the web) or nobody is signed in. */
  readonly notifications: NotificationsSnapshot | undefined;
  readonly log: readonly LogEntry[];
  /** Your Sylo's own record as the screen asked for it, or undefined while nobody is signed in. */
  readonly sylo: SyloRecordView | undefined;
}

export const OLDER_THAN_SYLO = "This app is older than your Sylo. Update it.";

export function developerSections(input: DeveloperInput): readonly Section[] {
  return [
    thisApp(input.build),
    yourSylo(input),
    keysSection(input.keys),
    notificationsSection(input.notifications),
    appLogSection(input.log),
    syloLogSection(input),
  ];
}

/** The whole screen as text, for a tester to paste to whoever is helping. */
export function developerText(sections: readonly Section[], now: number): string {
  const lines = ["Sylo developer screen", `Copied ${dateTime(now)} (${zoneOf(now)})`];
  for (const section of sections) {
    lines.push("", `== ${section.title} ==`);
    for (const row of section.rows) {
      lines.push(row.label === "" ? row.value : `${row.isWarning === true ? "! " : ""}${row.label}: ${row.value}`);
    }
    if (section.note !== undefined) {
      lines.push(section.note);
    }
  }
  return `${lines.join("\n")}\n`;
}

function thisApp(build: BuildFacts): Section {
  const rows: Row[] = [
    { label: "Platform", value: platformLine(build) },
    { label: "App version", value: build.nativeBuild === undefined ? build.appVersion : `${build.appVersion} (build ${build.nativeBuild})` },
  ];
  if (build.distribution !== undefined) {
    rows.push({ label: "Signed for", value: DISTRIBUTIONS[build.distribution] });
  }
  rows.push(
    { label: "Build profile", value: profileLine(build) },
    { label: "Commit", value: build.commit === undefined ? "not given to this build" : build.commit.slice(0, 12) },
    { label: "Runs", value: runsLine(build) },
  );
  if (build.update?.runtimeVersion !== undefined) {
    rows.push({ label: "Runtime version", value: build.update.runtimeVersion });
  }
  rows.push(
    { label: "Client protocol", value: `1.${build.protocolMinor}` },
    { label: "Environment", value: build.env },
    { label: "Server", value: build.server ?? "none" },
    { label: "Error reporting", value: REPORTING[build.reporting] },
  );
  return { id: "app", title: "This app", rows };
}

const DISTRIBUTIONS: Readonly<Record<Distribution, string>> = {
  simulator: "the simulator",
  development: "development",
  "ad-hoc": "ad hoc (an internal staging build)",
  "app-store": "the App Store (TestFlight)",
  enterprise: "enterprise",
};

const REPORTING: Readonly<Record<BuildFacts["reporting"], string>> = {
  on: "on, to our GlitchTip",
  off: "off: this build names no GlitchTip",
  refused: "off: this build's GlitchTip address isn't ours",
};

function platformLine(build: BuildFacts): string {
  if (build.platform === "web") {
    return build.osVersion === undefined ? "web" : `web, on ${build.osVersion}`;
  }
  const os = build.osVersion === undefined ? build.platform : `${build.platform} ${build.osVersion}`;
  return build.apiLevel === undefined ? os : `${os} (API ${build.apiLevel})`;
}

// The update channel rides beside the profile, so a phone says at a glance whether it is a review build, frozen on its own channel; the channel
// is the native build's own, so it holds even when an update runs and the profile isn't known.
function profileLine(build: BuildFacts): string {
  if (build.update === undefined) {
    return build.profile === undefined ? "none: not an EAS build, and it takes no updates" : `${build.profile}, taking no updates`;
  }
  // Sylo Dev has no EAS profile or channel to name: it takes updates from its own server
  if (build.isSyloDev && build.profile === undefined && build.update.channel === undefined) {
    return "dev (Sylo Dev, not an EAS build), taking updates from its own server";
  }
  const channel = build.update.channel === undefined ? "on no update channel" : `on the ${build.update.channel} channel`;
  if (build.profile === undefined) {
    return `not known: this launch runs an update, and this build's own launch wasn't seen here; ${channel}`;
  }
  const profile = build.profileFrom === "remembered" ? `${build.profile} (from this build's own launch)` : build.profile;
  return `${profile}, ${channel}`;
}

function runsLine(build: BuildFacts): string {
  const update = build.update;
  if (update === undefined) {
    return "the JavaScript it was bundled with";
  }
  const published = update.publishedAt === undefined ? "" : `, published ${dateTime(update.publishedAt)}`;
  if (update.isEmergency) {
    return `the build's own JavaScript, after a newer update failed to launch${published}`;
  }
  if (update.isEmbedded) {
    return `the build's own JavaScript${published}`;
  }
  return `update ${update.id ?? "(no id)"}${published}`;
}

function yourSylo(input: DeveloperInput): Section {
  const { link, chat, build } = input;
  if (chat === undefined) {
    return { id: "sylo", title: "Your Sylo", rows: [{ label: "Connection", value: "none: nobody is signed in on this device" }] };
  }
  const rows: Row[] = [{ label: "Connection", value: connectionLine(link, chat) }];
  if (link.helloMinor !== undefined) {
    rows.push({ label: "This app offers", value: `1.${link.helloMinor}` });
  }
  if (link.welcomeMinor !== undefined) {
    rows.push({ label: "The connection speaks", value: `1.${link.welcomeMinor}` });
  }
  rows.push({ label: "Your Sylo speaks up to", value: link.syloMinor === undefined ? "not known until it says welcome" : `1.${link.syloMinor}` });
  if (chat.isOutdated || link.isOutdated || (link.syloMinor !== undefined && link.syloMinor > build.protocolMinor)) {
    rows.push({ label: "Warning", value: OLDER_THAN_SYLO, isWarning: true });
  }
  const summary = input.sylo?.summary;
  if (summary !== undefined) {
    rows.push(...summaryRows(summary));
  }
  return { id: "sylo", title: "Your Sylo", rows };
}

const KEYS: Readonly<Record<SyloSummary["keys"], string>> = {
  awake: "awake: it holds a session's keys",
  sleeping: "sleeping: your data sealed, no keys held",
  unsealed: "it keeps nothing sealed",
};

/** How your Sylo stood when it last answered (client protocol, rule 169). */
function summaryRows(summary: SyloSummary): Row[] {
  return [
    { label: "Its version", value: summary.version ?? "not named by its deployment" },
    summary.model
      ? { label: "Model", value: "configured" }
      : { label: "Model", value: "none configured: no turn starts, and your messages wait", isWarning: true },
    { label: "Keys", value: KEYS[summary.keys] },
    { label: "Open cards", value: `${summary.approvals} approval, ${summary.routineCards} routine` },
    { label: "Routines", value: String(summary.routines) },
  ];
}

function connectionLine(link: LinkFacts, chat: ChatFacts): string {
  if (chat.isOpen) {
    return link.state === "open" && link.since !== undefined ? `connected since ${dateTime(link.since)}` : "connected";
  }
  const closed = link.state === "closed" && link.since !== undefined ? closedLine(link) : "";
  switch (chat.status.kind) {
    case "connecting":
      return `connecting, attempt ${chat.status.attempt}${closed}`;
    case "retrying":
      return `not connected, trying again in ${Math.ceil(chat.status.delayMs / 1000)} s (attempt ${chat.status.attempt})${closed}`;
    case "no_credentials":
      return `not connected: ${chat.status.reason === "signed_out" ? "signed out" : "no account yet"}${closed}`;
    case "wrong_protocol":
      return `not connected: the server isn't your Sylo's edge${closed}`;
    case "stopped":
      return `not connected: the app let go of it${closed}`;
  }
}

function closedLine(link: LinkFacts): string {
  const by = link.closedByApp === true ? "by the app" : "by your Sylo or the network";
  return `; closed ${dateTime(link.since ?? 0)}, code ${link.closeCode ?? "none"}, ${by}`;
}

function keysSection(keys: KeysFacts | undefined): Section {
  if (keys === undefined) {
    return { id: "keys", title: "This device's keys", rows: [], note: "None read: this build holds no device keys here, or this device isn't enrolled." };
  }
  return {
    id: "keys",
    title: "This device's keys",
    rows: keys.rows.map((row) => ({ label: row.label, value: row.value, ...(row.isWarning === true ? { isWarning: true } : {}) })),
  };
}

function notificationsSection(notifications: NotificationsSnapshot | undefined): Section {
  if (notifications === undefined) {
    return { id: "notifications", title: "Notifications", rows: [], note: "None: the web build gets none, and a phone gets them once someone is signed in." };
  }
  const rows: Row[] = [
    { label: "Permission", value: notifications.canAskAgain ? notifications.permission : `${notifications.permission}, not asked again` },
    {
      label: "Push token",
      value: notifications.registered
        ? `registered${notifications.registeredAt === undefined ? "" : ` at ${dateTime(notifications.registeredAt)}`}`
        : "not registered",
    },
    {
      label: "Last registration error",
      value: notifications.failure === undefined ? "none this launch" : `${notifications.failure.code} at ${dateTime(notifications.failure.at)}`,
    },
  ];
  return { id: "notifications", title: "Notifications", rows };
}

function appLogSection(log: readonly LogEntry[]): Section {
  if (log.length === 0) {
    return { id: "app-log", title: "What the app did", rows: [], note: "Nothing yet." };
  }
  return {
    id: "app-log",
    title: "What the app did",
    rows: log.map((entry) => ({ label: "", value: entryLine(entry.at, entry.event, entry.fields) })),
    note: `${log.length} ${log.length === 1 ? "entry" : "entries"}, newest first.`,
  };
}

function syloLogSection(input: DeveloperInput): Section {
  const id = "sylo-log";
  const title = "What your Sylo did";
  const record = input.sylo;
  if (record === undefined) {
    return { id, title, rows: [], note: "None: nobody is signed in on this device." };
  }
  const rows = record.entries.map((entry) => ({ label: "", value: entryLine(entry.at, entry.event, entry.fields) }));
  return { id, title, rows, note: recordNote(record, input.link) };
}

function recordNote(record: SyloRecordView, link: LinkFacts): string {
  switch (record.state) {
    case "unsupported": {
      const speaks = link.syloMinor === undefined ? "" : `: it speaks 1.${link.syloMinor}`;
      return `Your Sylo doesn't keep this record yet${speaks}, and the record came in 1.${SYLO_DIAGNOSTICS_MINOR}.`;
    }
    case "offline":
      return "Not asked: the app isn't connected to your Sylo. Ask again once it is.";
    case "asking":
      return "Asking your Sylo.";
    case "answered": {
      if (record.entries.length === 0) {
        return "No entries yet: your Sylo has recorded nothing it can show.";
      }
      const count = `${record.entries.length} ${record.entries.length === 1 ? "entry" : "entries"}, newest first`;
      return record.more ? `${count}; older ones are left.` : `${count}.`;
    }
  }
}

/** `10-13 09:41:02 connection.close code=1006 opened=true`: one entry on one line. */
export function entryLine(at: number, what: string, fields: Readonly<Record<string, string | number | boolean>>): string {
  // A code your Sylo writes may hold single spaces (`test send`), so such a value is quoted to keep the line's fields apart.
  const parts = Object.entries(fields).map(([name, value]) => `${name}=${typeof value === "string" && value.includes(" ") ? `"${value}"` : String(value)}`);
  return [shortTime(at), what, ...parts].join(" ");
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** `2026-10-13 09:41:02`, in this device's time zone. */
export function dateTime(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function shortTime(at: number): string {
  const date = new Date(at);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** `UTC-06:00`: the device's offset at `at`, so times copied from one zone read right in another. */
export function zoneOf(at: number): string {
  const minutes = -new Date(at).getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const whole = Math.abs(minutes);
  return `UTC${sign}${pad(Math.floor(whole / 60))}:${pad(whole % 60)}`;
}
