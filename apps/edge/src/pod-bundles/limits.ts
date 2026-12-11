// The limits a pod app's server code meets, and the codes and words that name each one. A screen's call is answered in the client protocol's fixed set (rule 1088), so each code
// here has the wire code a device gets for it; a server function, the install's self-test and Sylo's own work get the code that says which limit it was, and how many.
import type { AppErrorCode } from "@sylo/protocol/client/pod-bundles";
import { NET_CALLS_A_DAY, NET_CALLS_A_MINUTE, NET_TEXT_MAX } from "./net.ts";

/** What one run may use. CPU is the isolate's; wall time, calls and sizes are counted by the sandbox. */
export const RUN_LIMITS = { cpuMs: 5000, wallMs: 30_000, calls: 64, fetches: 16, argsBytes: 64 * 1024, resultBytes: 256 * 1024 } as const;

/** Each code told only off the wire, and the wire code a screen's call gets for it in its place. */
export const SERVER_CODES = Object.freeze({
  no_key: "not_allowed",
  fetch_too_large: "too_large",
  fetch_minute: "rate_limited",
  fetch_day: "rate_limited",
  run_fetches: "rate_limited",
  run_calls: "rate_limited",
  run_time: "unavailable",
  run_answer: "too_large",
} as const satisfies Record<string, AppErrorCode>);
export type ServerCode = keyof typeof SERVER_CODES;

export const isServerCode = (code: string): code is ServerCode => Object.hasOwn(SERVER_CODES, code);

/** The sentence each is told in (`error.message`): the limit, its number, and what to do instead. */
export const SERVER_WORDS: Readonly<Record<ServerCode, string>> = Object.freeze({
  no_key: "The key this app needs has not been saved yet.",
  fetch_too_large: `The response was larger than ${NET_TEXT_MAX / 1024} KiB, the most one fetch hands an app: ask for less at a time (a date filter, a smaller page, fewer fields).`,
  fetch_minute: `This app has made ${NET_CALLS_A_MINUTE} fetches this minute, the most in a minute: wait a minute, or fetch fewer pages at a time.`,
  fetch_day: `This app has made ${NET_CALLS_A_DAY} fetches today, the most in a day: it can fetch again tomorrow; fetch fewer pages a run.`,
  run_fetches: `This run has made ${RUN_LIMITS.fetches} fetches, the most one run makes: keep where it got to with sylo.kv.set and go on from there at the next run.`,
  run_calls: `This run has made ${RUN_LIMITS.calls} calls, the most one run makes: do the rest at the next run.`,
  run_time: `The run took more than ${RUN_LIMITS.wallMs / 1000} seconds, the most one run takes: fetch fewer pages a run and go on at the next.`,
  run_answer: `The run's answer was larger than ${RUN_LIMITS.resultBytes / 1024} KiB (or what it was handed larger than ${RUN_LIMITS.argsBytes / 1024} KiB), the most a run takes: return only what is shown.`,
});
