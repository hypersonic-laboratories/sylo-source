/**
 * Sign-in, the first screen on every device: the welcome, then the prototype's Phone and Code look carrying an email and its emailed code
 * (features/onboarding/signin), driving src/core's SignInClient as src/core's own screen does (an emailed code, or a dev token where the
 * backend takes them). Signed in, the page goes on by itself: the phone check, the intro for a new person, Join, or wherever the walk lands. It is also where the app sends someone to sign
 * in once more (the reason under the heading).
 *
 * Sample-data build, dev only: the same screen on a stand-in that emails nothing and takes 123456 (?state=, features/onboarding/signin/sample.ts;
 * &returning=1 for a device that was on an account before).
 */

import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { MOCK } from "@/api/config";
import { type Credential, saveCredential } from "@/core/auth/credentials";
import { forgetPendingSignIn, loadPendingSignIn, type PendingSignIn, savePendingSignIn } from "@/core/auth/pending-sign-in";
import { signInAgainLine } from "@/core/auth/setup-words";
import { deviceStore } from "@/core/platform/storage";
import { takeHeldPending } from "@/features/onboarding/resume";
import { type SignInDeps, SignInFlow } from "@/features/onboarding/signin/flow";
import { SignIn } from "@/features/onboarding/signin/SignIn";
import { isSignInDevState, SIGN_IN_SEEDS, sampleClient } from "@/features/onboarding/signin/sample";
import { useOnward } from "@/session/onward";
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

function LiveSignIn() {
  const endpoints = useSession((s) => s.endpoints);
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
            recordConsent();
            await saveCredential(store, credential);
          },
    [store],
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
    />
  );
}

function SampleSignIn() {
  const params = useLocalSearchParams<{ state?: string; returning?: string }>();
  const state = __DEV__ && isSignInDevState(params.state) ? params.state : "email";
  const noBackend = state === "no-backend";
  const flow = useFlow(
    { client: noBackend ? undefined : sampleClient, identity: async () => undefined, onSignedIn: () => {} },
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
    />
  );
}

export default MOCK ? SampleSignIn : LiveSignIn;
