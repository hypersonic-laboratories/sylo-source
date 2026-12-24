/**
 * The Unlock Log for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1) and its dev states. Nothing here is reachable from a signed-in build
 * (./source.ts picks by `MOCK`, which is never true in a shipped app).
 *
 * Settings, General, Unlock Log shows a made-up log of three days (./sample-log.ts), drawn by the very functions that draw a real one
 * (./model.ts): chats from this device and a Mac, a routine signed and released once, one entry shown as suspect, and a release whose
 * receipt hasn't been checked.
 *
 *   /settings/unlock-log?log=checked|suspects|long|arriving|empty|reading|unavailable|offline|unreachable|fork|fork-listed|missing|broken|restart
 *       every check passed and nothing suspect; an entry of each suspect kind; 180 entries, to page through; two entries arriving after a
 *       few seconds (one suspect), which wait behind their count; nothing opened yet; a first read that stays on its way; a device that
 *       can't read the log; a first read that didn't reach the backend; a later read that didn't (what was read stays, with when); a log
 *       that forked (nothing is shown until its removed device's key is set aside), and one whose key is still listed; a release missing from the log, and the one after it unlinked; a receipt that
 *       doesn't check out; and the key-release service's record started again
 */
import { useGlobalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";

import type { UnlockLogSource } from "./live";
import { permission, records, sampleLog, THIS, Writer } from "./sample-log";

/** How long a sample read takes. */
const READS_MS = 700;
/** When the `arriving` state's new entries come. */
const ARRIVES_MS = 5000;
const HOUR = 3_600_000;

/** The sample build's Unlock Log: the default three days, or a dev state (`/settings/unlock-log?log=`). */
export function useSampleUnlockLog(): UnlockLogSource {
  const { log: fixture } = useGlobalSearchParams<{ log?: string }>();
  const [held, setHeld] = useState(() => ({ fixture, log: sampleLog(fixture, Date.now()) }));
  if (held.fixture !== fixture) setHeld({ fixture, log: sampleLog(fixture, Date.now()) });
  // the half-minute read, a few seconds in: a chat from this device, and a read no logged permission covers
  useEffect(() => {
    if (fixture !== "arriving") return;
    const timer = setTimeout(() => {
      setHeld((before) => {
        const at = Date.now();
        const log = new Writer();
        log.entries.push(...[...before.log.entries].reverse());
        const session = permission("sample-permission-06", "session", THIS, ["conversation", "core"], at - 4000, 12 * HOUR);
        log.signed(session.nbf, session).opened(at - 2000, undefined, records("core", "memory", 1), ["unlogged-intent"]);
        return {
          fixture: before.fixture,
          log: { ...before.log, entries: log.newestFirst(), checks: { ...before.log.checks, chain: { ok: true, seq: log.entries.length } }, readAt: at },
        };
      });
    }, ARRIVES_MS);
    return () => clearTimeout(timer);
  }, [fixture]);
  const log = held.fixture === fixture ? held.log : sampleLog(fixture, Date.now());
  return useMemo(
    () => ({
      log,
      refresh: () =>
        new Promise<void>((done) => {
          setTimeout(() => {
            // a read that reaches the backend says when; one that can't leaves what was read as it was
            setHeld((before) =>
              before.log.failure !== undefined || before.log.status !== "ready" ? before : { ...before, log: { ...before.log, readAt: Date.now() } },
            );
            done();
          }, READS_MS);
        }),
      setAside: () =>
        new Promise<boolean>((done) => {
          setTimeout(() => {
            const log = sampleLog("checked", Date.now());
            setHeld((before) => ({ ...before, log: { ...log, checks: { ...log.checks, setAside: 1 } } }));
            done(true);
          }, READS_MS);
        }),
    }),
    [log],
  );
}
