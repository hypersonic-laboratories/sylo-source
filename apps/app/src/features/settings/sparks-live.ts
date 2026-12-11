/**
 * The person's week of Sparks from their Sylo (client protocol, rules 576 to 583): asked for when a screen shows the meter, again while it stays
 * on screen and when the window ends, and written into the plan store the meter reads. The sample-data build asks nobody and keeps its sample.
 * A Sylo that can't say (older than the read, or not connected yet) leaves the last numbers in place; the screens say which kind they show.
 */
import { useEffect } from "react";

import { MOCK } from "@/api";
import type { SparksEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";

import { liveChat } from "../chat/live-chat";
import { usePlanStore } from "./sparks";
import { SAMPLE_APPS, SAMPLE_USAGE, useUsageStore } from "./sparks-usage";

/** How long a screen that shows the meter waits between asks: the meter moves with each reply, and a minute-old number is still true. */
export const SPARKS_REFRESH_MS = 30_000;
/** How long to wait for the one answer before asking again later. */
export const SPARKS_WAIT_MS = 8_000;
/** Before the connection is open: how soon to look again. */
const CONNECTING_RETRY_MS = 2_000;

/** One ask, and its one answer: undefined when it can't be asked or isn't answered in time. */
export function askSparks(breakdown = false): Promise<SparksEvent | undefined> {
  const live = liveChat();
  if (live === null || !live.chat.takesSparks) return Promise.resolve(undefined);
  const requestId = newId();
  return new Promise((resolve) => {
    let stop = () => {};
    const hear = live.chat.onSparks((event) => {
      if (event.requestId !== requestId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, SPARKS_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    live.chat.askSparks(requestId, breakdown);
  });
}

/** Reads the week into the plan store; whether it was read. */
export async function refreshSparks(): Promise<boolean> {
  const event = await askSparks();
  if (event === undefined || event.outcome !== "answered") return false;
  const { plan, used, limit, renews } = event.sparks;
  usePlanStore.getState().setLive({ plan, used, limit, renews });
  return true;
}

/** Keeps the plan store at your Sylo's own numbers while the calling screen is shown. A no-op in the sample-data build. */
export function useLiveSparks(): void {
  useEffect(() => {
    if (MOCK) return;
    let alive = true;
    let misses = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // a hidden window (a desktop app left open behind others, a background browser tab) asks nothing; it catches up the moment it shows again
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    let paused = false;
    const next = (ms: number) => {
      if (alive) timer = setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      if (hidden()) {
        paused = true;
        return;
      }
      const read = await refreshSparks();
      if (!alive) return;
      if (!read) {
        // A connection still opening is looked at again soon; one that won't say (an older Sylo) only at the usual pace.
        misses += 1;
        return next(misses <= 5 ? CONNECTING_RETRY_MS : SPARKS_REFRESH_MS);
      }
      misses = 0;
      // At the latest when the window ends, so a refill shows when it happens and not at the next minute's look.
      const { refillsAt } = usePlanStore.getState().plan.sparks;
      const untilRefill = refillsAt - Date.now();
      next(untilRefill > 0 ? Math.min(SPARKS_REFRESH_MS, untilRefill + 1_000) : SPARKS_REFRESH_MS);
    };
    const onVisible = () => {
      if (!paused || hidden()) return;
      paused = false;
      if (timer !== undefined) clearTimeout(timer);
      void tick();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}

/** Reads the week by category into the usage store (rule 932); what it was just before stays while it asks. */
export async function refreshUsage(): Promise<boolean> {
  const live = liveChat();
  // An open connection to a Sylo older than the categories says so; one still opening is simply asked again.
  if (live !== null && live.chat.takesSparks && !live.chat.takesSparksBreakdown) {
    useUsageStore.getState().set({ state: "unsupported" });
    return false;
  }
  const event = await askSparks(true);
  if (event === undefined || event.outcome !== "answered") return false;
  const { plan, used, limit, renews, breakdown, byApp } = event.sparks;
  // The meter and the categories are one answer: the same Sparks, so the page never shows a total its list does not add up to.
  usePlanStore.getState().setLive({ plan, used, limit, renews });
  if (breakdown === undefined) {
    useUsageStore.getState().set({ state: "unsupported" });
    return true;
  }
  // the apps are the `apps` row made of its parts, from the same answer, so the page and its row cannot tell different Sparks
  useUsageStore.getState().set({ state: "ready", used, rows: breakdown, apps: byApp ?? [] });
  return true;
}

/** Keeps the usage store at your Sylo's own reading while the calling screen is shown. The sample-data build shows its sample. */
export function useLiveUsage(): void {
  useEffect(() => {
    if (MOCK) {
      useUsageStore.getState().set({ state: "ready", used: SAMPLE_USAGE.reduce((sum, row) => sum + row.sparks, 0), rows: SAMPLE_USAGE, apps: SAMPLE_APPS });
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (useUsageStore.getState().reading.state === "idle") useUsageStore.getState().set({ state: "loading" });
      const read = await refreshUsage();
      if (alive) timer = setTimeout(() => void tick(), read ? SPARKS_REFRESH_MS : CONNECTING_RETRY_MS * 2);
    };
    void tick();
    return () => {
      alive = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);
}
