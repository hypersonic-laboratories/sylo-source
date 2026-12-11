/**
 * The Macs in Devices on the phone: each Mac linked to your Sylo, from the `hosts` your Sylo lists, and what this device may do about it. Pure, so the
 * words, the rules and the one-press guard are tested (model.test.ts).
 *
 *   const macs = macsOf(hosts);                                   // the Macs alone: no Chrome, no box
 *   const row = macRow(mac, { now, pausing, work });              // "Studio · Working in Mail", Pause, Stop, Remove
 *   const banner = newLinks(hosts, seen, now);                    // the Macs linked this week that this device hasn't shown
 *
 * - What this device can do is take away, never give: Pause (`pause_host`), Stop the work going on there (`stop`, which cancels its call), and
 *   Remove (`forget_host`). No frame resumes a Mac or loosens what it may do: that is only ever the person's, on the Mac (client protocol,
 *   rule 85). Nothing here offers one.
 * - Pause goes once per press: while it is on its way (`pausing`) the button waits, until the list shows the Mac paused or gone, or 10 s pass.
 * - Stop is offered only while one Mac acts and this device can tell which work it is for: the turn while its running step is a Mac's (a
 *   `device` step), and each task whose running step is, or that waits for an answer on the Mac. With two Macs acting at once it can't tell, so
 *   it offers Pause alone.
 * - A Windows PC's app is listed and held as a Mac's is (`isComputerPlatform`), in a PC's words.
 */
import { t } from "@lingui/core/macro";
import { computersWord, forComputer, isComputerPlatform, type ListedHost, type PresenceFrame } from "@sylo/protocol/client/frames";
import type { Run } from "@sylo/protocol/client/session";

import { dayDiff, dayLabel, stamp } from "../things/time";

/** A pause this device sent is waited on this long at most before Pause can be pressed again. */
export const PAUSE_WAIT_MS = 10_000;
/** A new link is told on every device for a week, until it has been seen there. */
export const NEW_LINK_MS = 7 * 24 * 60 * 60 * 1000;
/** What a task's update says while a call it made waits on the person's answer on their Mac (as your Sylo writes it). */
export const ASKING_ON_MAC = "Waiting for you on your Mac";
/** The same, as your Sylo says it of each kind of computer ("Waiting for you on your PC"). */
const ASKING_ON_COMPUTER: ReadonlySet<string> = new Set((["Mac", "PC", "computer"] as const).map((word) => forComputer(ASKING_ON_MAC, word)));

/** The app a Mac is working in, as `hosts` names it, in words. */
const appNames = (): Readonly<Record<string, string>> => ({
  notes: t`Notes`,
  calendar: t`Calendar`,
  mail: t`Mail`,
  messages: t`Messages`,
  whatsapp: "WhatsApp",
  contacts: t`Contacts`,
  files: t`Files`,
  safari: "Safari",
  chrome: "Chrome",
});

export function appWord(app: string): string {
  return appNames()[app] ?? t`an app`;
}

/** The computers among the linked hosts (a Mac or a PC), in the order listed: a Chrome is the extension's (Settings › Devices) and the box's own host is none. */
export function macsOf(hosts: readonly ListedHost[]): ListedHost[] {
  return hosts.filter((host) => isComputerPlatform(host.platform));
}

/** Whether a listed computer is a Windows PC: its words say PC where a Mac's say Mac. */
export function isPc(host: Pick<ListedHost, "platform">): boolean {
  const platform: string = host.platform;
  return platform === "windows";
}

/** "Studio", or "Your Mac" ("Your PC") for one that is asleep (an offline host is listed without its name). */
export function macTitle(host: Pick<ListedHost, "label" | "platform">): string {
  return host.label ?? (isPc(host) ? t`Your PC` : t`Your Mac`);
}

/** How it stands: "On", "Working in Mail", "Locked", "Paused", "Asleep since 9:40 PM" (or since a day: "Asleep since Yesterday"). */
export function stateLine(host: Pick<ListedHost, "state" | "since" | "acting">, now: number): string {
  if (host.state === "offline") {
    const since = dayDiff(now, host.since) === 0 ? stamp(host.since) : dayLabel(host.since, now);
    return t`Asleep since ${since}`;
  }
  if (host.state === "paused") return t`Paused`;
  if (host.acting !== undefined) {
    const app = appWord(host.acting);
    return t`Working in ${app}`;
  }
  return host.state === "locked" ? t`Locked` : t`On`;
}

/** What of your Sylo's work is acting on a Mac now, as this device can tell. */
export type MacWork = { readonly turn: boolean; readonly runs: readonly string[] };
export const NO_WORK: MacWork = { turn: false, runs: [] };

/** The parts of the chat's snapshot the guess reads: the turn's steps, its presence and the runs going. */
export type WorkView = {
  readonly presence: Pick<PresenceFrame, "state"> | undefined;
  readonly steps: readonly { readonly kind: string; readonly state: string }[];
  readonly runs: readonly Pick<Run, "runId" | "label" | "steps">[];
};

/** The running step of a run, the newest first. */
function runningKind(run: Pick<Run, "steps">): string | undefined {
  return [...(run.steps ?? [])].reverse().find((step) => step.state === "running")?.kind;
}

/** The work a Stop on this Mac stops, or none: only while exactly one Mac acts, so a Stop never reaches work on another one. */
export function workOnMac(hosts: readonly ListedHost[], view: WorkView): MacWork {
  if (macsOf(hosts).filter((host) => host.acting !== undefined).length !== 1) return NO_WORK;
  const turn = view.presence?.state === "thinking" && view.steps.some((step) => step.kind === "device" && step.state === "running");
  const runs = view.runs.filter((run) => ASKING_ON_COMPUTER.has(run.label ?? "") || runningKind(run) === "device").map((run) => run.runId);
  return { turn, runs };
}

/** The pauses this device sent that are still on their way: by host, when sent. */
export type Pausing = ReadonlyMap<string, number>;

/** The pauses still waited on: one leaves once the list shows its Mac paused or gone, or after 10 s. */
export function stillPausing(pausing: Pausing, hosts: readonly ListedHost[], now: number): Map<string, number> {
  const kept = new Map<string, number>();
  for (const [hostId, at] of pausing) {
    const host = hosts.find((one) => one.hostId === hostId);
    if (host && host.state !== "paused" && now - at < PAUSE_WAIT_MS) kept.set(hostId, at);
  }
  return kept;
}

export type MacRow = {
  hostId: string;
  title: string;
  line: string;
  /** The line reads as waiting on the person (locked, paused) or quiet (asleep). */
  tone: "on" | "quiet" | "waiting";
  /** Pause your Mac: not on one already paused; `busy` while this device's pause is on its way. */
  pause: { busy: boolean } | undefined;
  /** Stop, while it acts on work this device can name. */
  stop: MacWork | undefined;
};

/** One Mac's row on the page. */
export function macRow(host: ListedHost, input: { now: number; pausing: Pausing; work: MacWork }): MacRow {
  const { now, pausing, work } = input;
  const acting = host.state !== "offline" && host.state !== "paused" && host.acting !== undefined;
  return {
    hostId: host.hostId,
    title: macTitle(host),
    line: stateLine(host, now),
    tone: host.state === "offline" ? "quiet" : host.state === "ready" ? "on" : "waiting",
    pause: host.state === "paused" ? undefined : { busy: pausing.has(host.hostId) },
    stop: acting && (work.turn || work.runs.length > 0) ? work : undefined,
  };
}

/** The Macs linked within the week that this device hasn't shown yet, newest first. */
export function newLinks(hosts: readonly ListedHost[], seen: ReadonlySet<string>, now: number): ListedHost[] {
  return macsOf(hosts)
    .filter((host) => !seen.has(host.hostId) && now - host.linkedAt < NEW_LINK_MS && host.linkedAt <= now)
    .sort((a, b) => b.linkedAt - a.linkedAt);
}

/** The banner's words for the new links: "Studio was linked", or "2 Macs were linked" ("2 PCs", "2 computers" for a Mac and a PC). */
export function newLinkWords(links: readonly Pick<ListedHost, "label" | "platform">[], name: string): { title: string; line: string } | undefined {
  const first = links[0];
  if (first === undefined) return undefined;
  if (links.length === 1) {
    const mac = macTitle(first);
    return { title: t`${mac} was linked`, line: t`${name} can work there in the apps you chose on it.` };
  }
  const count = links.length;
  const word = computersWord(links.map((link) => link.platform));
  const title = word === "Mac" ? t`${count} Macs were linked` : word === "PC" ? t`${count} PCs were linked` : t`${count} computers were linked`;
  return { title, line: t`${name} can work on each in the apps you chose there.` };
}
