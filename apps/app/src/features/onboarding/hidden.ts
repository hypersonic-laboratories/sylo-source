import { MOCK } from "@/api/config";
import { RELEASE } from "@/release";
import { SIGNED_IN_PATH, WHERE_CONTEXT, WHERE_MODE } from "@/state/onboarding";

import { AI_CONSENT_ASKED } from "./ai-consent";
import { screensNotLive } from "./path";
import { hiddenWherePages } from "./where/route";

/**
 * The prototype's own screens, on sample data. A signed-in build signs in on the same look with an email (sign-in) and keeps the account's
 * words in the Kit's place (recovery-words, join), on screens of its own that drive src/core.
 */
const SAMPLE_ONLY = ["phone", "phone-code", "country", "kit"];

/**
 * The signed-in build's designed screens a dev build on sample data still opens by a dev state (`?state=`), on stand-ins and sample words, and the
 * iPhone app's AI consent, so a browser can draw it: only a dev build on sample data opens these, and no gate holds anyone there.
 */
export const SAMPLE_DEV_STATE_PAGES: ReadonlySet<string> = new Set(["sign-in", "join", "new-device", "recovery-words", "guide", "consent"]);

/**
 * First segments under (onboarding) that this build doesn't have. The layout redirects them (signed in
 * -> Chat, signed out -> signing in), so a stale link or a typed address never opens a cut step.
 */
export const HIDDEN_ONBOARDING_ROUTES: ReadonlySet<string> = new Set(
  MOCK
    ? [
        // the prototype keeps its designed phone steps; the email sign-in, the real Kit and Join are the signed-in build's (their dev
        // states still open in a dev build: SAMPLE_DEV_STATE_PAGES, screens/(onboarding)/_layout.tsx)
        "sign-in",
        "verify",
        "join",
        "new-device",
        "recovery-words",
        // the guide is off the walk everywhere (its tasks need a record only the walk started): a dev state seeds one, and only that opens it
        "guide",
        ...(RELEASE.onboarding.keys ? [] : ["keys"]),
        ...(RELEASE.onboarding.kit ? [] : ["kit"]),
        ...(RELEASE.onboarding.connect ? [] : ["connect", "connect-sheet"]),
        ...(RELEASE.onboarding.autonomy ? [] : ["autonomy"]),
        ...(WHERE_MODE === "off" ? ["where"] : []),
        // the computer path's recovery words, where the computer's setup is live only
        ...(WHERE_MODE === "on" ? [] : ["computer-words"]),
        // the AI consent, where the app asks it (the iPhone app)
        ...(AI_CONSENT_ASKED ? [] : ["consent"]),
      ]
    : // a signed-in build: nothing designed that isn't real yet (the steps the path declares not live), whatever release.ts shows on sample data
      [...SAMPLE_ONLY, ...screensNotLive(SIGNED_IN_PATH), ...(RELEASE.onboarding.recoveryWords ? [] : ["recovery-words"])],
);

/**
 * The pages under /where this build doesn't have: the computer's setup, everywhere its mode isn't `on` (Coming soon, or off), This
 * computer's where this window can't hold your Sylo, and the permissions' pages on a computer that asks none (a PC). The layout redirects them
 * as it does a hidden step, so a typed /where/setup never opens a setup no computer can finish, and a typed /where/which never offers This
 * computer on a phone or a window that can't hold your Sylo.
 */
export const HIDDEN_WHERE_PAGES: ReadonlySet<string> = new Set(hiddenWherePages(WHERE_MODE, WHERE_CONTEXT));
