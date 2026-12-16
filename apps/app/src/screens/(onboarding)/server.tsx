/**
 * The route of "Use your own server" (features/onboarding/server): opened only by the sign-in heading's hidden entry, by the pinned server's
 * label under it (Change), or when the install's server answered with another key (the stop screen), each setting how it opened in this process
 * (core/server/entry.ts). A link, a scheme or the web build's address reaches it with none, and it goes to sign-in: nothing opens it or fills
 * the address but the person.
 */

import { type Href, Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
import type { Environment } from "@/core/config/endpoints";
import { openCrypto } from "@/core/device/crypto";
import { phoneRawStore } from "@/core/platform/storage";
import { openServerCore, type ProvenPin } from "@/core/server/core";
import { type ServerOpening, takeServerOpening } from "@/core/server/entry";
import { type LeftServer, loadLeft, type Pin } from "@/core/server/pin";
import { leaveStopOf, ServerFlow, type ServerView } from "@/features/onboarding/server/flow";
import { AddressStep, ChangedStep, CheckStep, LeaveAnywayStep, useServerView } from "@/features/onboarding/server/ServerScreens";
import { RELEASE } from "@/release";
import { sessionOwner } from "@/session/owner";
import { useSession } from "@/session/session";

const SIGN_IN = "/sign-in" as Href;

function back(): void {
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace(SIGN_IN);
}

function Steps({ flow, changing }: { flow: ServerFlow; changing: boolean }) {
  const view = useServerView(flow);
  if (view.step === "check") return <CheckStep flow={flow} view={view} />;
  if (view.step === "changed") return <ChangedStep flow={flow} view={view} />;
  if (view.step === "leave-anyway") return <LeaveAnywayStep flow={flow} view={view} />;
  return <AddressStep flow={flow} view={view} changing={changing} onBack={back} />;
}

function LiveServer() {
  const [opening] = useState(() => takeServerOpening(RELEASE.ownServer, sessionOwner.server.get() !== undefined, sessionOwner.leaveStopped()?.anyway === true));
  if (opening === undefined) return <Redirect href={SIGN_IN} />;
  return <OpenedServer opening={opening} />;
}

function OpenedServer({ opening }: { opening: ServerOpening }) {
  const pin = useSyncExternalStore(sessionOwner.server.subscribe, sessionOwner.server.get, sessionOwner.server.get);
  const endpoints = useSession((s) => s.endpoints);
  const environment: Environment = endpoints?.env ?? "local";
  const [left, setLeft] = useState<LeftServer | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void loadLeft(phoneRawStore()).then((kept) => live && setLeft(kept));
    return () => {
      live = false;
    };
  }, []);
  const flow = useMemo(() => {
    const done = async (act: (proven: ProvenPin) => Promise<void>, proven: ProvenPin) => {
      await act(proven);
      router.replace(SIGN_IN);
    };
    // the other key's fingerprint only as the core reported it with its refusal, which the gate hands on whole
    const check = sessionOwner.serverCheck.get();
    const shown = check !== undefined && !check.ok && check.code === "server_changed" ? check.fingerprint : undefined;
    // opened on Leave anyway: its confirmation, for the reason the leave stopped on this run and what a kept rotation puts at stake
    const stopped = sessionOwner.leaveStopped();
    const why = leaveStopOf({ code: stopped?.code });
    const stake = stopped?.stake ?? "unknown";
    const start: ServerView | undefined =
      pin === undefined
        ? undefined
        : opening === "stop"
          ? { step: "changed", origin: pin.origin, pinned: pin.fingerprint, busy: false, ...(shown === undefined ? {} : { shown }) }
          : opening === "leave-anyway"
            ? { step: "leave-anyway", origin: pin.origin, why, stake, busy: false }
            : undefined;
    return new ServerFlow(
      {
        environment,
        core: () => openServerCore(environment, pin?.keyId, openCrypto),
        ...(pin === undefined ? {} : { pin }),
        ...(left === undefined ? {} : { left }),
        choose: (proven) => done(sessionOwner.chooseServer, proven),
        change: (proven) => done(sessionOwner.changeServer, proven),
        leave: async () => {
          await sessionOwner.leaveServer();
          router.replace(SIGN_IN);
        },
        leaveAnyway: async () => {
          await sessionOwner.leaveServerAnyway();
          router.replace(SIGN_IN);
        },
        stopped: () => sessionOwner.leaveStopped(),
        close: back,
      },
      start,
    );
  }, [environment, pin, left, opening]);
  return <Steps flow={flow} changing={opening === "change" && pin !== undefined} />;
}

const SAMPLE_PIN: Pin = {
  env: "staging",
  identity: "aN0tReAlK3y-ofAnyS3rver_justTheR1ghtLengthQ",
  keyId: "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ",
  fingerprint: "K7MPQ-9WX4J-3HDRT-ZB8EN",
  origin: "https://sylo.example.com",
  connect: "wss://sylo.example.com/connect",
  api: "https://sylo.example.com",
  release: "2026.12.1",
  apiVersion: "1.72",
  code: "printed",
};

/** The sample-data build's states of the three screens (`?state=`), for renders; a dev build only, on stand-ins that check nothing. */
const SAMPLE_VIEWS: Readonly<Record<string, ServerView>> = {
  empty: { step: "address", text: "", checking: false },
  typed: { step: "address", text: "sylo.example.com", checking: false },
  checking: { step: "address", text: "sylo.example.com", checking: true },
  invalid: { step: "address", text: "Sylo Example", checking: false, line: { kind: "invalid" } },
  unreachable: { step: "address", text: "sylo.example.com", checking: false, line: { kind: "problem", problem: "unreachable" } },
  busy: { step: "address", text: "sylo.example.com", checking: false, line: { kind: "problem", problem: "busy" } },
  "not-server": { step: "address", text: "example.com", checking: false, line: { kind: "problem", problem: "not_a_server" } },
  "newer-app": { step: "address", text: "sylo.example.com", checking: false, line: { kind: "problem", problem: "newer_app" } },
  "newer-server": { step: "address", text: "sylo.example.com", checking: false, line: { kind: "problem", problem: "newer_server" } },
  "test-apps": { step: "address", text: "sylo.example.com", checking: false, line: { kind: "problem", problem: "other_apps" } },
  check: { step: "check", busy: false, server: { ...SAMPLE_PIN } },
  "check-before": { step: "check", busy: false, server: { ...SAMPLE_PIN }, before: { origin: SAMPLE_PIN.origin, fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" } },
  changed: { step: "changed", origin: SAMPLE_PIN.origin, pinned: SAMPLE_PIN.fingerprint, busy: false },
  "changed-busy": { step: "changed", origin: SAMPLE_PIN.origin, pinned: SAMPLE_PIN.fingerprint, busy: false, tried: "busy" },
  "changed-unreachable": { step: "changed", origin: SAMPLE_PIN.origin, pinned: SAMPLE_PIN.fingerprint, busy: false, tried: "unreachable" },
  "changed-stopped": {
    step: "changed",
    origin: SAMPLE_PIN.origin,
    pinned: SAMPLE_PIN.fingerprint,
    busy: false,
    stopped: "rotation",
    anyway: true,
    stake: "new_words",
  },
  "changed-stopped-once": { step: "changed", origin: SAMPLE_PIN.origin, pinned: SAMPLE_PIN.fingerprint, busy: false, stopped: "failed" },
  "leave-anyway": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "rotation", stake: "new_words", busy: false },
  "leave-anyway-typed": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "rotation", stake: "typed", busy: false },
  "leave-anyway-no-wrap": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "rotation", stake: "no_wrap", busy: false },
  "leave-anyway-unknown": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "rotation", stake: "unknown", busy: false },
  "leave-anyway-other": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "failed", stake: "none", busy: false },
  "leave-anyway-failed": { step: "leave-anyway", origin: SAMPLE_PIN.origin, why: "rotation", stake: "new_words", busy: false, failed: true },
  "changed-shown": { step: "changed", origin: SAMPLE_PIN.origin, pinned: SAMPLE_PIN.fingerprint, shown: "ABCDE-FGHJK-MNPQR-STUVW", busy: false },
};

function SampleServer() {
  const params = useLocalSearchParams<{ state?: string; change?: string }>();
  const state = __DEV__ && params.state !== undefined && params.state in SAMPLE_VIEWS ? params.state : "empty";
  const flow = useMemo(
    () =>
      new ServerFlow(
        {
          environment: "staging",
          core: async () => undefined,
          choose: async () => router.replace(SIGN_IN),
          change: async () => router.replace(SIGN_IN),
          leave: async () => router.replace(SIGN_IN),
          leaveAnyway: async () => router.replace(SIGN_IN),
          close: back,
        },
        SAMPLE_VIEWS[state],
      ),
    [state],
  );
  return <Steps flow={flow} changing={params.change === "1"} />;
}

export default MOCK ? SampleServer : LiveServer;
