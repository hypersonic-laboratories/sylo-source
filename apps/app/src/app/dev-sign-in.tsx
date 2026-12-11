/**
 * A dev user's sign-in link on the owner's personal dev build (`pnpm dev:phone-signin`; core/auth/dev-sign-in.ts): the link carries a ticket the maintainer's Mac signed
 * with the test user's key, and the phone redeems it at its own backend. A build that doesn't take tickets (anything but the `--env dev` build) shows nothing and goes
 * to the start; so does a phone already signed in, which a ticket never replaces.
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useRef } from "react";

import { type Credential, saveCredential } from "@/core/auth/credentials";
import { devSignInOffered, redeemTicket } from "@/core/auth/dev-sign-in";
import { deviceStore } from "@/core/platform/storage";
import { useSession } from "@/session/session";
import { recordConsent } from "@/state/onboarding";

const OFFERED = devSignInOffered({ env: process.env.EXPO_PUBLIC_SYLO_ENV, flag: process.env.EXPO_PUBLIC_SYLO_DEV_SIGNIN });

export default function DevSignInRoute() {
  const query = useLocalSearchParams();
  const client = useSession((s) => s.client);
  const credential = useSession((s) => s.credential);
  const loaded = useSession((s) => s.loaded);
  const signIn = useSession((s) => s.signIn);
  const used = useRef(false);
  useEffect(() => {
    if (!loaded || used.current) {
      return;
    }
    if (!OFFERED || client === undefined || credential !== undefined) {
      router.replace("/" as Href);
      return;
    }
    used.current = true;
    void redeemTicket(OFFERED, client, query).then(async (answer) => {
      if (answer.ok) {
        const next: Credential = { kind: "session", session: answer.value.session, user: answer.value.user };
        recordConsent();
        await saveCredential(deviceStore(), next);
        signIn(next);
      }
      router.replace("/" as Href);
    });
  }, [loaded, client, credential, query, signIn]);
  return null;
}
