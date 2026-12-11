/**
 * A sign-in code still on its way when the app opens: the app opens on the step that takes it, not on the address. The live build reads the
 * code kept in the phone's secure store (core/auth/pending-sign-in.ts: the email step's), the sample-data build the time its code step
 * was opened (state/onboarding `codeSentAt`: no address is kept there). A code lives `PENDING_MS`; past it the address is the start again.
 *
 *   const resume = useLaunchResume();   // undefined while the store is read; null with none; else the route of the step
 *   takeHeldPending();                  // whether that read found one, once, for the sign-in page that opens on it
 */
import { useEffect, useState } from "react";
import { Platform } from "react-native";

import { MOCK } from "@/api/config";
import { loadPendingSignIn, type PendingSignIn } from "@/core/auth/pending-sign-in";
import { deviceStore } from "@/core/platform/storage";
import { useOnboarding } from "@/state/onboarding";

import { mockResume, type Resume } from "./resume-rules";

let held: PendingSignIn | undefined;

/** Whether the launch read a code from the secure store: the sign-in page it opened takes that as its own, once. */
export function takeHeldPending(): boolean {
  const had = held !== undefined;
  held = undefined;
  return had;
}

export function useLaunchResume(): Resume | null | undefined {
  const sentAt = useOnboarding((s) => s.codeSentAt);
  // the web keeps no code (its storage is readable by the page), and the sample-data build keeps no secure one
  const reads = !MOCK && Platform.OS !== "web";
  const [found, setFound] = useState<Resume | null | undefined>(reads ? undefined : null);
  useEffect(() => {
    if (!reads) return;
    let gone = false;
    loadPendingSignIn(deviceStore()).then(
      (pending) => {
        held = pending;
        if (!gone) setFound(pending === undefined ? null : "/sign-in");
      },
      () => {
        if (!gone) setFound(null);
      },
    );
    return () => {
      gone = true;
    };
  }, [reads]);
  return MOCK ? mockResume(sentAt, Date.now()) : found;
}
