/**
 * Approving the computer: the app's own pairing, as Settings' Add a device runs it (src/core/pairing/use-pairing.ts `useApprovePairing`),
 * this device the side that types or scans the code the computer shows. Nothing new is signed or sent here: the code, the handshake, the
 * check with Face ID or the passcode and the signed device list are the pairing's own.
 *
 * The sample-data build has no second device, so it plays the computer's side: a code typed or "scanned" is checked, the computer asks
 * with a sample name, and Approve adds it, each a moment apart.
 */
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MOCK } from "@/api/config";
import { type ApprovePairingState, useApprovePairing } from "@/core/pairing/use-pairing";
import { askingWords, ended, typedLine, webAskingWords } from "@/core/pairing/words";
import { useSession } from "@/session/session";

/** The sample computer's name and where our servers saw it, in the sample-data build only. */
export const SAMPLE_COMPUTER = "MacBook Air on macOS 27";
const SAMPLE_PLACE = { country: "US", region: "CA", city: "San Francisco" } as const;
/** A code reads once it has its ten symbols (the separator is optional). */
const CODE_LENGTH = 10;

function useLiveApprove(): ApprovePairingState {
  const pairing = useSession((s) => s.pairing);
  return useApprovePairing(pairing, "type");
}

/** The sample browser's name, for `?ask=web` (dev only): the computer's code a browser shows, so the page asks for a web login and its two lengths. */
const SAMPLE_BROWSER = "Chrome on macOS";

function useSampleApprove(): ApprovePairingState {
  const web = useLocalSearchParams<{ ask?: string }>().ask === "web" && __DEV__;
  const [snap, setSnap] = useState<Omit<ApprovePairingState, keyof Calls>>({
    step: "typing",
    role: "type",
    typed: "",
    secondsLeft: undefined,
    isAvailable: true,
  });
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = useCallback((ms: number, next: Partial<ApprovePairingState>) => {
    timers.current.push(setTimeout(() => setSnap((s) => ({ ...s, ...next })), ms));
  }, []);
  const ask = useCallback(() => {
    setSnap((s) => ({ ...s, step: "finding", typedProblem: undefined }));
    later(
      700,
      web
        ? {
            step: "asking",
            asking: { kind: "browser", label: SAMPLE_BROWSER, place: SAMPLE_PLACE },
            words: webAskingWords(SAMPLE_BROWSER, SAMPLE_PLACE),
            length: "mine",
          }
        : { step: "asking", asking: { kind: "device", label: SAMPLE_COMPUTER, place: SAMPLE_PLACE }, words: askingWords(SAMPLE_COMPUTER, SAMPLE_PLACE) },
    );
  }, [later, web]);
  const calls = useMemo<Calls>(
    () => ({
      show: () => undefined,
      type: () => setSnap((s) => ({ ...s, step: "typing", role: "type" })),
      setTyped: (typed) => setSnap((s) => ({ ...s, typed, typedProblem: undefined })),
      submit: () =>
        setSnap((s) => {
          if (s.typed.replace(/[^0-9A-Za-z]/g, "").length < CODE_LENGTH) return { ...s, typedProblem: typedLine("wrong_length") };
          queueMicrotask(ask);
          return s;
        }),
      retry: () => setSnap({ step: "typing", role: "type", typed: "", secondsLeft: undefined, isAvailable: true }),
      takeHanded: ask,
      approve: () => {
        setSnap((s) => ({ ...s, step: "approving" }));
        later(900, { step: "adding" });
        later(2000, { step: "added" });
      },
      decline: () => setSnap((s) => ({ ...s, step: "ended", ended: ended("declined", "approver") })),
      choose: (length) => setSnap((s) => (s.step === "asking" ? { ...s, length } : s)),
      nameComputer: (computer) => setSnap((s) => (s.step === "asking" ? { ...s, computer } : s)),
      stop: () => undefined,
    }),
    [ask, later],
  );
  return { ...snap, ...calls } as ApprovePairingState;
}

type Calls = Pick<
  ApprovePairingState,
  "show" | "type" | "setTyped" | "submit" | "retry" | "takeHanded" | "approve" | "decline" | "choose" | "nameComputer" | "stop"
>;

export const useComputerApprove: () => ApprovePairingState = MOCK ? useSampleApprove : useLiveApprove;
