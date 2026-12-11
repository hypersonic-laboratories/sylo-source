/**
 * Your Mac's page and banner, wired to the chat: the Macs your Sylo lists, the work going on there, and the three things this device may send
 * about one (model.ts says which and when).
 *
 *   const macs = useMacs();               // the linked Macs, or the sample's in a headless look
 *   pauseMac(hostId);                     // one pause_host per press: the next waits until the list shows it paused, or 10 s pass
 *   stopOnMac(work);                      // a stop for the turn and each task acting on it, which cancels the call there
 *   removeMac(hostId);                    // forget_host: unlinked at once; linking again is done on the Mac
 *
 * This device keeps one small thing of its own (MMKV; localStorage on the web): which new links it has shown, so the banner is told once here.
 * A pause or a removal that couldn't go out (offline, or a Sylo that takes no hosts) is said beside the Mac and never sent late.
 */
import type { ListedHost } from "@sylo/protocol/client/frames";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { create } from "zustand";

import { useLinkedHosts } from "@/core/chat/use-chat";
import { useSession } from "@/session/session";
import { kv } from "@/state/storage";

import { type MacWork, macsOf, NO_WORK, newLinks, PAUSE_WAIT_MS, type Pausing, stillPausing, workOnMac } from "./model";

/** Hosts a sample look lists in place of the account's own (devSample.ts): undefined outside it. */
export const useSampleMacs = create<{ hosts: readonly ListedHost[] | undefined }>(() => ({ hosts: undefined }));

const NO_HOSTS: readonly ListedHost[] = [];
const NOTHING = () => () => undefined;

/** Every host your Sylo lists (the sample's in a headless look). */
export function useHosts(): readonly ListedHost[] {
  const linked = useLinkedHosts(useSession((s) => s.chat));
  return useSampleMacs((s) => s.hosts) ?? linked ?? NO_HOSTS;
}

/** The Macs linked to your Sylo. */
export function useMacs(): ListedHost[] {
  const hosts = useHosts();
  return useMemo(() => macsOf(hosts), [hosts]);
}

/** The work a Stop would reach on the one Mac acting now, as the chat shows it. */
export function useMacWork(): MacWork {
  const chat = useSession((s) => s.chat);
  const hosts = useHosts();
  const view = useSyncExternalStore(
    chat?.subscribe ?? NOTHING,
    () => chat?.getSnapshot(),
    () => chat?.getSnapshot(),
  );
  const sample = useSampleMacs((s) => s.hosts);
  return useMemo(() => {
    // a sample's Mac acts on work only it knows: Stop shows, and stops nothing real
    if (sample !== undefined) return sample.some((host) => host.acting !== undefined) ? { turn: true, runs: [] } : NO_WORK;
    return view ? workOnMac(hosts, { presence: view.presence, steps: view.steps, runs: view.runs }) : NO_WORK;
  }, [hosts, view, sample]);
}

type Sent = {
  /** This device's pauses on their way, by host. */
  pausing: Pausing;
  /** What couldn't be sent, by host, until the person presses again. */
  failed: ReadonlyMap<string, "pause" | "forget">;
};

export const useSent = create<Sent>()(() => ({ pausing: new Map(), failed: new Map() }));

/** The pauses still on their way, kept in step with the list (and the clock, while one is waited on). */
export function usePausing(hosts: readonly ListedHost[]): Pausing {
  const pausing = useSent((s) => s.pausing);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const kept = stillPausing(pausing, hosts, Date.now());
    if (kept.size !== pausing.size) useSent.setState({ pausing: kept });
    if (kept.size === 0) return;
    const t = setTimeout(() => setNow(Date.now()), PAUSE_WAIT_MS);
    return () => clearTimeout(t);
  }, [pausing, hosts, now]);
  return pausing;
}

/** The last pause or removal this device sent, and the chat's newest notice then: only a notice after it can say it didn't go. */
let last: { hostId: string; action: "pause" | "forget"; after: number } | undefined;

function sent(hostId: string, action: "pause" | "forget"): void {
  last = { hostId, action, after: useSession.getState().chat?.getSnapshot().notice?.id ?? 0 };
  useSent.setState((s) => {
    const failed = new Map(s.failed);
    failed.delete(hostId);
    return { failed };
  });
}

/** Watches the chat for a pause or a removal that didn't go out, and marks the Mac it was for. */
export function useNotSent(): void {
  const chat = useSession((s) => s.chat);
  const notice = useSyncExternalStore(
    chat?.subscribe ?? NOTHING,
    () => chat?.getSnapshot().notice,
    () => chat?.getSnapshot().notice,
  );
  useEffect(() => {
    if (notice?.kind !== "host_not_sent" || last === undefined || notice.id <= last.after || notice.action !== last.action) return;
    const { hostId, action } = last;
    last = undefined;
    useSent.setState((s) => {
      const pausing = new Map(s.pausing);
      pausing.delete(hostId);
      return { pausing, failed: new Map(s.failed).set(hostId, action) };
    });
  }, [notice]);
}

/** Pauses the Mac `hostId`: one pause_host, and nothing more until the list shows it paused, the send failed, or 10 s pass. */
export function pauseMac(hostId: string): void {
  if (useSent.getState().pausing.has(hostId)) return;
  sent(hostId, "pause");
  useSent.setState((s) => ({ pausing: new Map(s.pausing).set(hostId, Date.now()) }));
  if (useSampleMacs.getState().hosts !== undefined) return;
  useSession.getState().chat?.pauseHost(hostId);
}

/** Stops the work acting on the Mac: the turn, and each task, as Stop in Chat and in Tasks would. */
export function stopOnMac(work: MacWork): void {
  const chat = useSession.getState().chat;
  if (!chat || useSampleMacs.getState().hosts !== undefined) return;
  if (work.turn) chat.stopTurn();
  for (const runId of work.runs) chat.stopRun(runId);
}

/** Unlinks the Mac `hostId`. It leaves the list once your Sylo lists the hosts again. */
export function removeMac(hostId: string): void {
  sent(hostId, "forget");
  const sample = useSampleMacs.getState().hosts;
  if (sample !== undefined) {
    useSampleMacs.setState({ hosts: sample.filter((host) => host.hostId !== hostId) });
    return;
  }
  useSession.getState().chat?.forgetHost(hostId);
}

const SEEN_KEY = "sylo.yourmac.seen";
/** More than any account links: the oldest ids go first. */
const MAX_SEEN = 32;

function readSeen(): ReadonlySet<string> {
  try {
    const kept = JSON.parse(kv.getString(SEEN_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string").slice(-MAX_SEEN) : []);
  } catch {
    return new Set();
  }
}

export const useSeenLinks = create<{ seen: ReadonlySet<string> }>(() => ({ seen: readSeen() }));

/** The new links were shown: they aren't told again on this device. */
export function sawLinks(hostIds: readonly string[]): void {
  const seen = [...useSeenLinks.getState().seen, ...hostIds.filter((id) => !useSeenLinks.getState().seen.has(id))].slice(-MAX_SEEN);
  useSeenLinks.setState({ seen: new Set(seen) });
  try {
    kv.set(SEEN_KEY, JSON.stringify(seen));
  } catch {
    // kept for this run only
  }
}

/** The Macs linked this week that this device hasn't shown yet. */
export function useNewLinks(): ListedHost[] {
  const hosts = useHosts();
  const seen = useSeenLinks((s) => s.seen);
  return useMemo(() => newLinks(hosts, seen, Date.now()), [hosts, seen]);
}
