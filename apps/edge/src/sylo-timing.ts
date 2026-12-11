// The timings of the Sylo object that a dev var may shorten, and the reason of a restart made on purpose: moved out of sylo.ts.
import { WATCH_TIMES, type WatchTimes } from "@sylo/loop/browser-watch";
import { HOLD_MS } from "@sylo/protocol/client/preapproval";
import { CHROME_START_WAIT_MS } from "./box/chrome-start.ts";
import { readDeployment } from "./env.ts";
import { STEADY_MS } from "./home.ts";

/**
 * The reason a restart the object makes on purpose gives `ctx.abort`, which the platform logs as the error of every event still running then: one
 * fixed prefix, so a reader tells an expected restart from a fault.
 */
export function expectedRestart(why: string): string {
  return `restart: ${why}`;
}

/** How long your Sylo keeps a session's keys after the last device or host goes and its own work ended: the idle tail (provisional). The keys stay while any is connected. */
export const IDLE_TAIL_MS = 60 * 60_000;

/**
 * The idle tail this deployment keeps: the var `IDLE_TAIL_MS` shortens it where dev tokens are taken (local) and in a home built for a local
 * backend, which holds test data alone, and nowhere else; it never lengthens it.
 */
export function idleTailMs(env: {
  readonly SYLO_ENV?: string | undefined;
  readonly IDLE_TAIL_MS?: string | undefined;
  readonly HOME_ENVIRONMENT?: string | undefined;
}): number {
  const short = Number(env.IDLE_TAIL_MS);
  const deployment = readDeployment(env.SYLO_ENV);
  const shortens = deployment === "local" || (deployment === "home" && env.HOME_ENVIRONMENT === "local");
  return shortens && Number.isSafeInteger(short) && short > 0 ? Math.min(short, IDLE_TAIL_MS) : IDLE_TAIL_MS;
}

/**
 * A fixed wait between a home's tunnels in place of rule 8's growing one: the var `HOME_TUNNEL_WAIT_MS` (at most 30 seconds), taken only by a
 * home built for a local backend, whose tests then reconnect at a known time; undefined anywhere else.
 */
export function tunnelWaitMs(env: {
  readonly SYLO_ENV?: string | undefined;
  readonly HOME_ENVIRONMENT?: string | undefined;
  readonly HOME_TUNNEL_WAIT_MS?: string | undefined;
}): number | undefined {
  const wait = Number(env.HOME_TUNNEL_WAIT_MS);
  const local = readDeployment(env.SYLO_ENV) === "home" && env.HOME_ENVIRONMENT === "local";
  return local && env.HOME_TUNNEL_WAIT_MS !== undefined && Number.isSafeInteger(wait) && wait > 0 ? Math.min(wait, 30_000) : undefined;
}

/** The hold before a pre-approved action goes out (commands spec, rule 160): `PREAPPROVAL_HOLD_MS` shortens it locally, and nowhere else. */
export function holdMs(env: { readonly SYLO_ENV?: string | undefined; readonly PREAPPROVAL_HOLD_MS?: string | undefined }): number {
  const short = Number(env.PREAPPROVAL_HOLD_MS);
  return readDeployment(env.SYLO_ENV) === "local" && Number.isSafeInteger(short) && short > 0 ? Math.min(short, HOLD_MS) : HOLD_MS;
}

/** How long a conversation keeps the memory index it read (`HomeDesk`): `HOME_STEADY_MS` shortens it locally (the tests), and nowhere else. */
export function homeSteadyMs(env: { readonly SYLO_ENV?: string | undefined; readonly HOME_STEADY_MS?: string | undefined }): number {
  const short = Number(env.HOME_STEADY_MS);
  return readDeployment(env.SYLO_ENV) === "local" && Number.isSafeInteger(short) && short > 0 ? Math.min(short, STEADY_MS) : STEADY_MS;
}

/** How long a task's start waits for a Chrome whose link just dropped: `CHROME_START_WAIT_MS` shortens it locally (the tests), and nowhere else. */
export function chromeStartWaitMs(env: { readonly SYLO_ENV?: string | undefined; readonly CHROME_START_WAIT_MS?: string | undefined }): number {
  const short = Number(env.CHROME_START_WAIT_MS);
  return readDeployment(env.SYLO_ENV) === "local" && Number.isSafeInteger(short) && short > 0 ? Math.min(short, CHROME_START_WAIT_MS) : CHROME_START_WAIT_MS;
}

/** How long a person has to answer a task that is stuck or handed them its page: `HANDOVER_ANSWER_MS` shortens it locally (the rig), and nowhere else. */
export function watchTimes(env: { readonly SYLO_ENV?: string | undefined; readonly HANDOVER_ANSWER_MS?: string | undefined }): WatchTimes {
  const short = Number(env.HANDOVER_ANSWER_MS);
  return readDeployment(env.SYLO_ENV) === "local" && Number.isSafeInteger(short) && short > 0
    ? { ...WATCH_TIMES, answerMs: Math.min(short, WATCH_TIMES.answerMs) }
    : WATCH_TIMES;
}
