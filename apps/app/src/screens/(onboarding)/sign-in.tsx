/**
 * Sign-in, the first screen on every device: the welcome, then the prototype's Phone and Code look carrying an email and its emailed code
 * (features/onboarding/signin), driving src/core's SignInClient as src/core's own screen does (an emailed code, or a dev token where the
 * backend takes them). Signed in, the page goes on by itself: the phone check, the intro for a new person, Join, or wherever the walk lands. It is also where the app sends someone to sign
 * in once more (the reason under the heading).
 *
 * Sample-data build, dev only: the same screen on a stand-in that emails nothing and takes 123456 (?state=, features/onboarding/signin/sample.ts;
 * &returning=1 for a device that was on an account before; &email=1 for a pinned server that emails its codes).
 */

import { Trans } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, Platform, View } from "react-native";
import { MOCK } from "@/api/config";
import { type Credential, saveCredential } from "@/core/auth/credentials";
import { forgetPendingSignIn, loadPendingSignIn, type PendingSignIn, savePendingSignIn } from "@/core/auth/pending-sign-in";
import { signInAgainLine } from "@/core/auth/setup-words";
import { inDesktopWindow } from "@/core/companion/web-login";
import { openCrypto } from "@/core/device/crypto";
import { deviceStore, keepsPin } from "@/core/platform/storage";
import { openServerScreen, type ServerOpening, useEntryOffered } from "@/core/server/entry";
import type { Pin } from "@/core/server/pin";
import { takeHeldPending } from "@/features/onboarding/resume";
import { askLeave } from "@/features/onboarding/server/ask-leave";
import { leaveStopOf } from "@/features/onboarding/server/flow";
import { SERVER_WORDS } from "@/features/onboarding/server/words";
import { type SignInDeps, SignInFlow } from "@/features/onboarding/signin/flow";
import type { SignInServer } from "@/features/onboarding/signin/SignIn";
import { SignIn } from "@/features/onboarding/signin/SignIn";
import { isPinnedSignInDevState, isSignInDevState, SIGN_IN_SEEDS, sampleClient, samplePinnedClient } from "@/features/onboarding/signin/sample";
import { RELEASE } from "@/release";
import { useOnward } from "@/session/onward";
import { sessionOwner } from "@/session/owner";
import { useSession } from "@/session/session";
import { recordConsent } from "@/state/onboarding";
import { Text } from "@/ui";

/** One flow for the page's life, reading the session's latest backend and identity at each call. */
function useFlow(deps: SignInDeps, seed?: ConstructorParameters<typeof SignInFlow>[1]): SignInFlow {
  const latest = useRef(deps);
  latest.current = deps;
  const [flow] = useState(() => new SignInFlow(() => latest.current, seed));
  return flow;
}

/** The key id of the server the install is pinned to, or the cloud. */
const serverNow = (): string => sessionOwner.server.get()?.keyId ?? "cloud";

/** One page for each server: this one stays mounted while the person chooses or leaves a server, and a page holds its install's store. */
function LiveSignIn() {
  const server = useSyncExternalStore(sessionOwner.server.subscribe, serverNow, serverNow);
  return <ServerSignIn key={server} madeFor={server} />;
}

function ServerSignIn({ madeFor }: { madeFor: string }) {
  const endpoints = useSession((s) => s.endpoints);
  const server = useSignInServer(endpoints?.env);
  // the pinned server answered with another key: the stop screen, with nothing sent to it (features/onboarding/server)
  const check = useSyncExternalStore(sessionOwner.serverCheck.subscribe, sessionOwner.serverCheck.get, sessionOwner.serverCheck.get);
  useEffect(() => {
    if (check !== undefined && !check.ok && check.code === "server_changed") toServer("stop");
  }, [check]);
  const client = useSession((s) => s.client);
  const identity = useSession((s) => s.identity);
  const signIn = useSession((s) => s.signIn);
  const problem = useSession((s) => s.problem);
  const isAgain = useSession((s) => s.signInAgain);
  const returning = useSession((s) => s.returning);
  // a code on its way outlives an app restart (the person is in their mail, and the system ends the app, or a development build reloads): the
  // page opens on the code step again, with no second email (core/auth/pending-sign-in.ts). Kept in the phone's secure store only: the web's
  // storage is readable by the page, so a browser keeps nothing
  const store = useMemo(() => (Platform.OS === "web" ? undefined : deviceStore()), []);
  const pending = useMemo(
    () =>
      store === undefined
        ? undefined
        : {
            save: (kept: PendingSignIn) => void savePendingSignIn(store, kept).catch(() => undefined),
            forget: () => void forgetPendingSignIn(store).catch(() => undefined),
          },
    [store],
  );
  // the code is verified: signing in is the agreement (the line under Continue), kept on this device with the terms version it read
  const onSignedIn = useCallback(
    (credential: Parameters<typeof signIn>[0]) => {
      recordConsent();
      signIn(credential);
    },
    [signIn],
  );
  // the session is kept here the moment the code is right, before the seal plays: an app that ends or reloads during the seal opens signed in
  // (SessionBridge reads it at launch) instead of back at the start with the backend's session dropped. Signing in is the agreement, so it is
  // recorded with it
  const keep = useMemo(
    () =>
      store === undefined
        ? undefined
        : async (credential: Credential) => {
            // the person moved to another server while the code was checked: the session is no longer wanted here
            if (serverNow() !== madeFor) return;
            recordConsent();
            await saveCredential(store, credential);
          },
    [store, madeFor],
  );
  const flow = useFlow({ client, identity, onSignedIn, ...(pending ? { pending } : {}), ...(keep ? { keep } : {}) });
  const hasClient = client !== undefined;
  // the app opened here because a code was on its way (features/onboarding/resume.ts): the address step is not drawn while it is put back
  const [restoring, setRestoring] = useState(() => takeHeldPending());
  useEffect(() => {
    if (isAgain || !hasClient || store === undefined) return;
    let gone = false;
    void loadPendingSignIn(store)
      .then((kept) => {
        if (!gone && kept !== undefined) flow.restore(kept);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!gone) setRestoring(false);
      });
    return () => {
      gone = true;
    };
  }, [store, flow, isAgain, hasClient]);
  // signed in: the step after it is the walk's root, so Back never comes back to the code (features/onboarding/root-step.ts)
  useOnward(["signed-out", "sign-in-again"], { root: true });
  // sent back to sign in once more while still here: the address again, for a new code
  useEffect(() => {
    if (isAgain) flow.again();
  }, [isAgain, flow]);
  if (problem) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 32 }}>
        <Text variant="title.3">
          <Trans>This build can’t start</Trans>
        </Text>
        <Text variant="body" color="secondary">
          {problem}
        </Text>
      </View>
    );
  }
  // (no client means nothing to put back: the page shows as it is)
  if (!endpoints || (restoring && !isAgain && hasClient)) return null;
  return (
    <SignIn
      flow={flow}
      acceptsDevTokens={endpoints.acceptsDevTokens}
      hasClient={client !== undefined}
      env={endpoints.env}
      returning={returning}
      {...(isAgain ? { reason: signInAgainLine() } : {})}
      {...(server === undefined ? {} : { server })}
    />
  );
}

/**
 * What the sign-in screen knows of a server of the person's own: the server this install is pinned to, with its two ways on, or the hidden
 * entry where this build, this phone or desktop window and its crypto core offer it. Neither on any other install, which sees the screen as it
 * always was.
 */
function useSignInServer(env: string | undefined): SignInServer | undefined {
  const pin = useSyncExternalStore(sessionOwner.server.subscribe, sessionOwner.server.get, sessionOwner.server.get);
  const facts = useMemo(
    () =>
      env === undefined
        ? undefined
        : {
            switchOn: RELEASE.ownServer,
            keepsPin: keepsPin(),
            pinned: pin !== undefined,
            environment: env as Parameters<typeof openCrypto>[0],
            open: openCrypto,
          },
    [env, pin],
  );
  const offered = useEntryOffered(facts);
  return useMemo(() => {
    if (pin !== undefined) return pinnedServer(pin);
    return offered ? { onEntry: () => toServer("entry") } : undefined;
  }, [pin, offered]);
}

/**
 * Leave this server, confirmed in a phone's alert: a leave that stops (nothing more erased, the pin kept) says why, and offers Leave anyway where the
 * owner does (a cause that won't change, or a second stop in a row), which opens its own confirmation on the server screen. The desktop window
 * leaves, and says why it stopped, on the server screen's leave step (features/onboarding/server/ask-leave.ts).
 */
function leaveOrSayWhy(): void {
  sessionOwner.leaveServer().catch((error: unknown) =>
    Alert.alert(
      SERVER_WORDS.leaveStoppedTitle,
      SERVER_WORDS.leaveStopped(leaveStopOf(error), "sign-in"),
      // only a leave that stopped for a cause that offers it is one to leave anyway from
      sessionOwner.leaveStopped()?.anyway !== true
        ? undefined
        : [
            { text: SERVER_WORDS.cancel, style: "cancel" },
            { text: SERVER_WORDS.anywayOffer, style: "destructive", onPress: () => toServer("leave-anyway") },
          ],
    ),
  );
}

/** Opens the server screen as the person's own control did; the screen opens no other way (core/server/entry.ts). */
function toServer(kind: ServerOpening): void {
  openServerScreen(kind);
  router.push("/server" as Href);
}

/** The pinned server's label: its address and its fingerprint's first group, Change, and Leave this server after the person confirms it. */
function pinnedServer(pin: Pin, leave: () => void = leaveOrSayWhy): SignInServer {
  return {
    pinned: {
      address: pin.origin.replace(/^https:\/\//, ""),
      group: pin.fingerprint.split("-")[0] ?? "",
      code: pin.code,
      onChange: () => toServer("change"),
      onLeave: () =>
        askLeave({
          inWindow: inDesktopWindow(),
          alert: (title, message, buttons) => Alert.alert(title, message, buttons),
          openStep: () => toServer("leave"),
          leave,
        }),
    },
  };
}

function SampleSignIn() {
  const params = useLocalSearchParams<{ state?: string; returning?: string; email?: string }>();
  const state = __DEV__ && isSignInDevState(params.state) ? params.state : "email";
  const noBackend = state === "no-backend";
  const pinned = isPinnedSignInDevState(state);
  const flow = useFlow(
    { client: noBackend ? undefined : pinned ? samplePinnedClient : sampleClient, identity: async () => undefined, onSignedIn: () => {} },
    {
      view: { ...SIGN_IN_SEEDS[state], ...(noBackend ? { showsDevToken: false } : null) },
      ...(SIGN_IN_SEEDS[state].step === "code" ? { challenge: "sample-challenge" } : null),
    },
  );
  return (
    <SignIn
      flow={flow}
      acceptsDevTokens={state === "dev-token" || state === "email"}
      hasClient={!noBackend}
      env="staging"
      forceFocus={state === "typing" || state === "filled"}
      rise={state === "email"}
      returning={__DEV__ && params.returning === "1"}
      {...(state === "again" ? { reason: signInAgainLine() } : {})}
      {...(pinned ? { server: pinnedServer(params.email === "1" ? { ...SAMPLE_SERVER_PIN, code: "email" } : SAMPLE_SERVER_PIN, () => undefined) } : {})}
    />
  );
}

/** The pinned server the sample-data build's dev states show under the heading. */
const SAMPLE_SERVER_PIN: Pin = {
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

export default MOCK ? SampleSignIn : LiveSignIn;
