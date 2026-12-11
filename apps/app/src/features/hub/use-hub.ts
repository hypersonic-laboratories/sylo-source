/**
 * The Hub's catalogue for a screen: `loading` while the seed is checked, then `ready` with the entries, or `unavailable` when this build has no seed or
 * it failed a check (the code is for the log; a screen says only that the Hub can't be shown now). Checked once per launch and shared by every screen.
 */
import { useEffect, useState } from "react";
import { useSession } from "@/session/session";
import { kv } from "@/state/storage";
import { type Catalogue, readSeed, type SeedBundle } from "./catalogue";
import { type HubLiveTransport, higher, readLive } from "./live";
import { hubEnvironment, loadSeed } from "./seeds";

export type HubState = { readonly status: "loading" } | { readonly status: "ready"; readonly catalogue: Catalogue } | { readonly status: "unavailable" };

let opening: Promise<HubState> | undefined;
/** The catalogue once it has been opened: a screen entered later starts on it, so it draws its content in its first frame and not a "loading" one first. */
let opened: HubState | undefined;

const FLOOR_KEY = "sylo.hub.floor";
const LIVE_EVERY_MS = 5 * 60_000;
const listeners = new Set<(state: HubState) => void>();
let seedOwn: SeedBundle | undefined;
let liveSeq: number | undefined;
let lastTried = 0;
let reading = false;

/** The highest head this device has held, kept so a head below one it saw is refused after a restart too (public, content-free: a generation and a number). */
function heldFloor(seed: { generation: number; seq: number }): { generation: number; seq: number } {
  try {
    const kept = JSON.parse(kv.getString(FLOOR_KEY) ?? "null") as { generation?: unknown; seq?: unknown; head?: unknown } | null;
    if (kept !== null && Number.isSafeInteger(kept.generation) && Number.isSafeInteger(kept.seq)) {
      return higher(seed, { generation: kept.generation as number, seq: kept.seq as number, ...(typeof kept.head === "string" ? { held: kept.head } : {}) });
    }
  } catch {
    // an unreadable record is no floor: the seed's stands
  }
  return seed;
}

/** Reads the live Hub through the person's Sylo once per few minutes, when its connection speaks `hub_live`; a failure or refusal keeps what is shown (the seed, or the live Hub read before). */
export async function refreshLive(chat: HubLiveTransport | undefined, now: number = Date.now()): Promise<void> {
  const env = hubEnvironment(process.env.EXPO_PUBLIC_SYLO_ENV);
  if (chat === undefined || env === undefined || opened?.status !== "ready" || seedOwn === undefined || reading || !chat.takesHubLive) return;
  if (now - lastTried < LIVE_EVERY_MS) return;
  reading = true;
  lastTried = now;
  try {
    const floor = heldFloor(opened.catalogue.head);
    const got = await readLive(chat, env, floor, seedOwn.blobs, liveSeq);
    if (got.status !== "read") return;
    const head = got.catalogue.head;
    kv.set(FLOOR_KEY, JSON.stringify({ generation: head.generation, seq: head.seq, head: got.head }));
    liveSeq = head.seq;
    opened = { status: "ready", catalogue: got.catalogue };
    for (const listener of listeners) listener(opened);
  } finally {
    reading = false;
  }
}

/** Opens the catalogue once; a failure is not kept, so a later screen tries again. */
export function openHub(): Promise<HubState> {
  const env = hubEnvironment(process.env.EXPO_PUBLIC_SYLO_ENV);
  if (env === undefined) {
    return Promise.resolve({ status: "unavailable" });
  }
  opening ??= (async (): Promise<HubState> => {
    try {
      const seed = await loadSeed(env);
      seedOwn = seed;
      const read = await readSeed(seed, env);
      return "ok" in read ? { status: "unavailable" } : { status: "ready", catalogue: read };
    } catch {
      return { status: "unavailable" };
    }
  })().then((state) => {
    if (state.status !== "ready") opening = undefined;
    else opened = state;
    return state;
  });
  return opening;
}

export function useHub(): HubState {
  const [state, setState] = useState<HubState>(opened ?? { status: "loading" });
  const chat = useSession((s) => s.chat) as unknown as (HubLiveTransport & { subscribe?: (listener: () => void) => () => void }) | undefined;
  useEffect(() => {
    let live = true;
    void openHub().then((next) => {
      if (live) setState(next);
      void refreshLive(chat);
    });
    listeners.add(setState);
    // the connection opens after the seed is read as often as before: a change of the chat is the moment to try, at most once per few minutes
    const off = chat?.subscribe?.(() => void refreshLive(chat));
    return () => {
      live = false;
      listeners.delete(setState);
      off?.();
    };
  }, [chat]);
  return state;
}

/** Forgets what a test of the live reading set up. */
export function resetHubForTest(): void {
  opening = undefined;
  opened = undefined;
  seedOwn = undefined;
  liveSeq = undefined;
  lastTried = 0;
  reading = false;
}
