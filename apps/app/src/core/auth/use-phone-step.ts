import { Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { FirebaseSettings } from "../config/firebase.ts";
import type { Credential } from "./credentials.ts";
import { PhoneCheck } from "./phone-check.ts";
import { reportPhoneFailure } from "./phone-report.ts";
import { handoffOf, type PhoneAsked, type PhoneGate, type PhoneHandoff, type PhoneStatus, phoneGate, statusOf } from "./phone-step.ts";
import type { SessionTokenSource } from "./session-tokens.ts";
import type { SignInClient } from "./sign-in-client.ts";

export interface PhoneStep {
  readonly gate: PhoneGate;
  /** Firebase's phone check, where the build's environment has a project. */
  readonly check: PhoneCheck | undefined;
  /** Hands the ID token the check ended with to the backend. */
  readonly verified: (idToken: string) => Promise<PhoneHandoff>;
}

/**
 * The phone check after email sign-in: asks the backend once whether the session's user has a verified phone, and takes the step's ID token
 * to it. `onChecked` hears of a user the backend has one for, to remember on the device.
 */
export function phoneStep(
  h: Hooks,
  input: {
    readonly credential: Credential | undefined;
    readonly checkedFor: string | undefined;
    readonly firebase: FirebaseSettings | undefined;
    readonly sessions: SessionTokenSource | undefined;
    readonly client: SignInClient | undefined;
    /** Whether this is the desktop app's window, a web build where reCAPTCHA can't run (tauri://localhost is no domain a site key can name): the step is left out there, as on the phones. */
    readonly desktop: boolean;
    readonly onChecked: (user: string) => void;
  },
): PhoneStep {
  const { credential, checkedFor, firebase, sessions, client, desktop, onChecked } = input;
  const [asked, setAsked] = h.state<PhoneAsked | undefined>(undefined);
  const check = h.memo(() => (firebase === undefined ? undefined : new PhoneCheck(firebase, { report: reportPhoneFailure })), [firebase]);
  const user = credential?.kind === "session" ? credential.user : undefined;
  const gate = phoneGate({ credential, checkedFor, firebase, platform: desktop ? "desktop" : Platform.OS, asked });

  const checked = h.callback(
    (who: string) => {
      setAsked({ user: who, status: "checked" });
      onChecked(who);
    },
    [onChecked],
  );

  const askingFor = gate === "ask" ? user : undefined;
  h.effect(() => {
    if (askingFor === undefined) {
      return;
    }
    setAsked({ user: askingFor, status: "asking" });
    askPhone(sessions, client)
      .then((status) => {
        if (status === "checked") {
          checked(askingFor);
        } else {
          setAsked((current) => (current?.user === askingFor ? { user: askingFor, status } : current));
        }
      })
      .catch(() => undefined);
  }, [askingFor, sessions, client, checked]);

  // Signing out forgets the answer, so the next sign-in asks again.
  h.effect(() => {
    if (credential === undefined) {
      setAsked(undefined);
    }
  }, [credential]);

  const verified = h.callback(
    async (idToken: string): Promise<PhoneHandoff> => {
      if (user === undefined) {
        return "unexpected";
      }
      const handoff = await handPhone(sessions, client, idToken);
      if (handoff === "taken") {
        checked(user);
      }
      return handoff;
    },
    [user, sessions, client, checked],
  );

  return { gate, check, verified };
}

export const usePhoneStep = (...rest: Rest<typeof phoneStep>): ReturnType<typeof phoneStep> => phoneStep(reactHooks, ...rest);

/**
 * Whether the session's user still has to verify a phone. The check is for signing up alone: a user who already has an account (signed in
 * to it on this device, or joined it by pairing) never meets it, whatever the backend holds, and the backend asks for no verified phone for
 * anything. For a new user it's whether the backend has a verified phone; no answer, for whatever reason, leaves the step for next time.
 */
export async function askPhone(
  sessions: Pick<SessionTokenSource, "backendToken" | "hasAccount"> | undefined,
  client: Pick<SignInClient, "phoneVerified"> | undefined,
): Promise<Exclude<PhoneStatus, "asking">> {
  if (sessions === undefined || client === undefined) {
    return "unknown";
  }
  try {
    if (await sessions.hasAccount()) {
      return "checked";
    }
    return statusOf(await client.phoneVerified(await sessions.backendToken()));
  } catch {
    return "unknown";
  }
}

/** Hands the ID token Firebase's phone check ended with to the backend; it isn't kept anywhere. */
async function handPhone(sessions: SessionTokenSource | undefined, client: SignInClient | undefined, idToken: string): Promise<PhoneHandoff> {
  if (sessions === undefined || client === undefined) {
    return "unexpected";
  }
  try {
    return handoffOf(await client.verifyPhone(await sessions.backendToken(), idToken));
  } catch {
    return "network";
  }
}
