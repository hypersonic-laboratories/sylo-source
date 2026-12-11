/**
 * Settings › Model › "use your ChatGPT plan": the sign-in a person does instead of pasting a key, and what a connection signed in this way says about itself
 * (client protocol 1.110, rules 940 to 945). Pure, so each step and sentence is tested without a screen (./model-chatgpt.test.ts).
 *
 *   Add your own › OpenAI   How do you want to connect OpenAI?   ChatGPT account | API key
 *   Use your ChatGPT plan   1 Open OpenAI's sign-in page · 2 Sign in · 3 Enter this code, then approve Sylo · 4 Sylo connects by itself
 *   Connected               ChatGPT · GPT-6.1 Sol · ChatGPT Plus · j•••@example.com
 *
 * The code and its page come from your Sylo (`model_link`, step `code`); nothing the person types or pastes here is a secret, and no token reaches this device
 * on the `code` route. The `local` route (the person's own device signs in on its loopback address) has no runner here yet: see `linkRouteOf`.
 */

import { selectOrdinal, t } from "@lingui/core/macro";
import {
  CHATGPT_NOT_ELIGIBLE_TEXT,
  type LinkReason,
  type LinkRoute,
  type ModelLinkFrame,
  type ModelProvider,
  type ModelSettingsFrame,
} from "@sylo/protocol/client/model";
import { i18n } from "@/i18n";
import { timeOfDay } from "@/i18n/format";

export const CHATGPT: ModelProvider = "chatgpt";

/**
 * How this deployment signs a person in (rule 937), when it offers ChatGPT. Only the `code` route can be run from this app. On `local` the person's own device
 * would run OpenAI's Sign in with ChatGPT on its loopback address and hand the sign-in to their Sylo (`session.giveModelLink`; store: `giveLink`), and there is no
 * device-side runner for that yet: so where a deployment names `local`, ChatGPT is not offered here at all, rather than offered with a button that does nothing.
 */
export const linkRouteOf = (frame: ModelSettingsFrame | undefined): LinkRoute | undefined => (frame?.unavailable === true ? undefined : frame?.linkRoute);

/**
 * Whether signing in to ChatGPT can be connected at all. Closed: chatgpt.com refuses calls from a Worker, and OpenAI's own route for a hosted app needs an
 * approval this product doesn't have yet. The option stays in view, greyed, with "Coming soon".
 */
export const CHATGPT_SIGN_IN_OPEN: boolean = false;

/**
 * Whether the option to use a ChatGPT plan is shown: the deployment offers it, signs in by a code (the one route this app runs), and your Sylo takes a sign-in
 * on this connection. The same in every build, store builds included.
 */
export const chatgptShown = (frame: ModelSettingsFrame | undefined, takesLink: boolean): boolean =>
  takesLink && frame !== undefined && frame.unavailable !== true && frame.offered.includes("chatgpt") && frame.linkRoute === "code";

/** Whether a sign-in can be started now: shown, and the route is open. */
export const chatgptOffered = (frame: ModelSettingsFrame | undefined, takesLink: boolean): boolean => CHATGPT_SIGN_IN_OPEN && chatgptShown(frame, takesLink);

/** Whether a key may be given for OpenAI here: the deployment offers OpenAI keys (ChatGPT can be offered without them). */
export const openaiKeyOffered = (frame: ModelSettingsFrame | undefined): boolean => frame?.offered.includes("openai") === true;

// ---- the words ----

export const TITLE = () => t`Use your ChatGPT plan`;
export const NEEDS_PLAN = () => t`Needs ChatGPT Plus, Pro or a work plan. Free and Go don’t include this.`;
export const SEPARATE = () => t`Your ChatGPT plan pays for these replies. Sylo’s own plan and Sparks aren’t used.`;
export const CONTINUE = () => t`Continue with ChatGPT`;
export const COPY_AND_OPEN = () => t`Copy code and open ChatGPT`;
export const CODE_IS_NOT_SIGN_IN = () => t`The code alone isn’t the sign-in. Sign in to ChatGPT first, then enter it.`;
export const WAITING = () => t`Waiting for you to approve`;
export const CODEX_LINE = () => t`ChatGPT will show this as signing in to Codex. That’s expected.`;
/**
 * The one switch OpenAI needs on before a device code is accepted: it is off until the person turns it on, and OpenAI's page then answers a good code with
 * "We couldn't authorize this device" (openai/codex issue 34817; OpenAI's Codex sign-in docs, learn.chatgpt.com/docs/auth: "Enable device code login in your
 * ChatGPT security settings (personal account)"; a work plan's admin sets it in the workspace permissions). Shown before the code, not after it fails.
 */
export const DEVICE_SETTING = () =>
  t`First, in ChatGPT, open Settings › Security and login and turn on device code sign-in. Without it, ChatGPT can refuse the code.`;
/** Under the code, for a ChatGPT page that refuses it: the cause that is ours to explain, and the one way on. */
export const REFUSED_HELP = () =>
  t`If ChatGPT says it couldn’t authorize this device, check the code character by character and that device code sign-in is on, then get a new code. On a work plan, ask your workspace admin.`;
/**
 * OpenAI's codes use both the letter O and the digit 0 (and the letter I, never a one), and in most typefaces they look alike. One refusal
 * was a code that began with the letter O (every code OpenAI issues does for now: its first four characters count seconds) typed as a zero. Said in words,
 * for the characters that could be mistaken, by their place, counted from the start before the dash and from the dash after it. None when there are none.
 */
export function lookalikeNote(code: string): string | undefined {
  const ordinal = (n: number): string => selectOrdinal(n, { one: "#st", two: "#nd", few: "#rd", other: "#th" });
  const parts: string[] = [];
  // places are counted as the screen shows them: from the start before the dash, and from the dash after it, as OpenAI's boxes do
  const [head = "", ...rest] = code.split("-");
  for (const [chars, after] of [[head, false] as const, [rest.join(""), true] as const]) {
    [...chars].forEach((ch, i) => {
      const what = ch === "O" ? t`the letter O, not a zero` : ch === "0" ? t`a zero, not the letter O` : ch === "I" ? t`the letter I, not a one` : undefined;
      const nth = ordinal(i + 1);
      if (what !== undefined) parts.push(after ? t`the ${nth} character after the dash is ${what}` : t`the ${nth} character is ${what}`);
    });
  }
  if (parts.length === 0) return undefined;
  const list = parts.join("; ");
  return t`Look closely: ${list}. Pasting is safer than typing.`;
}

/** A code read out for a screen reader: each character apart, the letter O and the zero named. */
export const spokenCode = (code: string): string =>
  [...code].map((ch) => (ch === "O" ? t`letter O` : ch === "0" ? t`zero` : ch === "I" ? t`letter I` : ch === "-" ? t`dash` : ch)).join(" ");
export const NEW_CODE = () => t`Get a new code`;
export const WAY_TITLE = () => t`How do you want to connect OpenAI?`;
export const WAY_CHATGPT = () => ({ title: t`ChatGPT account`, sub: t`Use your ChatGPT Plus, Pro or work plan. Nothing to paste.` }) as const;
export const COMING_SOON = () => t`Coming soon`;
/** The ways to connect OpenAI, in order: ChatGPT greyed with "Coming soon" while its sign-in is closed, the key where OpenAI keys are offered. */
export const wayChoices = (
  keyOffered: boolean,
): readonly { readonly id: "chatgpt" | "key"; readonly title: string; readonly sub: string; readonly open: boolean }[] => [
  { id: "chatgpt", title: WAY_CHATGPT().title, sub: CHATGPT_SIGN_IN_OPEN ? WAY_CHATGPT().sub : COMING_SOON(), open: CHATGPT_SIGN_IN_OPEN },
  ...(keyOffered ? [{ id: "key" as const, title: WAY_KEY().title, sub: WAY_KEY().sub, open: true }] : []),
];
export const WAY_KEY = () => ({ title: t`API key`, sub: t`Pay as you go from platform.openai.com` }) as const;
export const USE_KEY = () => t`Use an API key instead`;
export const SIGN_IN_AGAIN = () => t`Sign in again`;
export const MANAGE_USAGE = () => t`Manage usage`;
export const PICKS_BEST = () => t`Sylo picks the best one on your plan.`;
export const CONFIRM_TITLE = () => t`You’re using your ChatGPT plan`;
export const CONFIRM_BODY = () => t`Eligible requests from your Sylo use your ChatGPT plan. Manage usage in your ChatGPT settings.`;
export const CONFIRM_BUTTON = () => t`Got it`;
export const DEVICE_PAGE = "auth.openai.com/codex/device";

/** The four steps of a sign-in on the `code` route, as the sheet lists them. */
export const STEPS = (): readonly [string, string, string, string] => [
  t`Open OpenAI’s sign-in page`,
  t`Sign in to your ChatGPT account`,
  t`Enter this code, then approve Sylo`,
  t`Sylo connects by itself`,
];

// ---- how a sign-in stands ----

/** Why a sign-in ended badly: the protocol's reasons, and that this device never reached your Sylo. */
export type LinkFail = LinkReason | "offline";

/** This device's sign-in: nothing started, asked for, waiting on a code, done, or failed with why. */
export type LinkFlow =
  | { readonly phase: "idle" }
  | { readonly phase: "starting"; readonly opId: string }
  | { readonly phase: "code"; readonly opId: string; readonly code: string; readonly expiresAt: number }
  | { readonly phase: "done"; readonly opId: string }
  | { readonly phase: "failed"; readonly opId: string; readonly reason: LinkFail };

export const IDLE: LinkFlow = { phase: "idle" };

/** What your Sylo said of a sign-in this device started: its frame, or that it could not be sent. */
export type LinkEvent =
  | { readonly opId: string; readonly outcome: "progress"; readonly link: ModelLinkFrame }
  | { readonly opId: string; readonly outcome: "offline" };

/** Whether a sign-in is on its way or waiting for the person (so a second press is dropped and closing the sheet stops it). */
export const linkActive = (flow: LinkFlow): flow is Extract<LinkFlow, { phase: "starting" | "code" }> => flow.phase === "starting" || flow.phase === "code";

/** What your Sylo said, folded in. An answer to a sign-in that isn't the one on its way is dropped. */
export function linkHeard(flow: LinkFlow, event: LinkEvent): LinkFlow {
  if (flow.phase === "idle" || flow.phase === "done" || flow.opId !== event.opId) return flow;
  if (event.outcome === "offline") return { phase: "failed", opId: event.opId, reason: "offline" };
  const frame = event.link;
  if (frame.step === "code" && frame.code !== undefined && frame.expiresAt !== undefined) {
    return { phase: "code", opId: event.opId, code: frame.code, expiresAt: frame.expiresAt };
  }
  if (frame.step === "done") return { phase: "done", opId: event.opId };
  return { phase: "failed", opId: event.opId, reason: frame.reason ?? "unavailable" };
}

/**
 * A sign-in the connection lost track of: the device heard "offline" (or is still showing a code) but your Sylo's settings now hold a working ChatGPT sign-in, so the
 * person did approve it (rule 941 tells the device once, and the telling may have been missed). The sheet then reads as done instead of as a failure.
 */
export function linkReconciled(flow: LinkFlow, signedIn: boolean): LinkFlow {
  if (!signedIn) return flow;
  if (flow.phase === "code" || (flow.phase === "failed" && flow.reason === "offline")) return { phase: "done", opId: flow.opId };
  return flow;
}

/** Whether the code on screen has run out by this device's clock (your Sylo says `expired` too, but the screen should not wait for that to say so). */
export const codeExpired = (flow: LinkFlow, now: number): boolean => flow.phase === "code" && now >= flow.expiresAt;

/** Whether the sign-in ended because its code ran out: said by your Sylo, or by the clock. */
export const isExpired = (flow: LinkFlow, now: number): boolean => codeExpired(flow, now) || (flow.phase === "failed" && flow.reason === "expired");

/** How long the code still works, in a few words ("The code works for 12 more minutes."). */
export function expiryWords(expiresAt: number, now: number): string {
  const minutes = Math.ceil((expiresAt - now) / 60_000);
  if (minutes <= 1) return t`The code works for under a minute.`;
  return minutes >= 15 ? t`The code works for ${minutes} minutes.` : t`The code works for ${minutes} more minutes.`;
}

/** One failed sign-in, in words: the cause first, what to do second, and the one next action. */
export interface LinkFailWords {
  readonly title: string;
  readonly body: string;
  readonly tone: "bad" | "warn";
  /** What the button under it does: try the sign-in again, get a new code, or go to a key. */
  readonly action: "again" | "new_code" | "key";
  readonly actionLabel: string;
}

export function linkFailWords(reason: LinkFail): LinkFailWords {
  switch (reason) {
    case "not_eligible":
      return { title: t`Your plan can’t be used here`, body: CHATGPT_NOT_ELIGIBLE_TEXT, tone: "bad", action: "key", actionLabel: USE_KEY() };
    case "no_plan_use":
      return {
        title: t`Plan use wasn’t allowed`,
        body: t`ChatGPT didn’t let Sylo use your plan. Try again, and allow it when ChatGPT asks.`,
        tone: "bad",
        action: "again",
        actionLabel: t`Try again`,
      };
    case "denied":
      return {
        title: t`You said no on OpenAI’s page`,
        body: t`Sylo wasn’t connected. If that was a mistake, start again and approve it.`,
        tone: "warn",
        action: "again",
        actionLabel: t`Try again`,
      };
    case "expired":
      return {
        title: t`That code ran out`,
        body: t`Codes work for 15 minutes. Get a new code to carry on. If ChatGPT refused it, check that device code sign-in is on, under Settings › Security and login in ChatGPT.`,
        tone: "warn",
        action: "new_code",
        actionLabel: NEW_CODE(),
      };
    case "busy":
      return { title: t`Too many tries`, body: t`Wait a few minutes, then try again.`, tone: "warn", action: "again", actionLabel: t`Try again` };
    case "provider_down":
      return { title: t`Can’t reach ChatGPT`, body: t`OpenAI didn’t answer. Try again in a moment.`, tone: "warn", action: "again", actionLabel: t`Try again` };
    case "bad_sign_in":
      return { title: t`That sign-in didn’t hold`, body: t`Sign in to ChatGPT again to carry on.`, tone: "bad", action: "again", actionLabel: t`Try again` };
    case "cancelled":
      return {
        title: t`Sign-in stopped`,
        body: t`You stopped this sign-in. Start again whenever you like.`,
        tone: "warn",
        action: "again",
        actionLabel: t`Try again`,
      };
    case "offline":
      return { title: t`Not connected`, body: t`Check your connection, then try again.`, tone: "warn", action: "again", actionLabel: t`Try again` };
    default:
      return {
        title: t`Not available here`,
        body: t`Signing in with ChatGPT isn’t available right now. You can use an API key instead.`,
        tone: "warn",
        action: "key",
        actionLabel: USE_KEY(),
      };
  }
}

// ---- a connection signed in to ----

/** The time a reset is said at, in the device's own clock: "4:20 pm", and the day first when it isn't today ("Thu 4:20 pm"). */
export function resetTime(resetAt: number, now: number = Date.now()): string {
  const at = new Date(resetAt);
  const hour = at.getHours() % 12 || 12;
  // no break inside a time: "4:20" never ends one line with "pm" starting the next
  const clock = timeOfDay(resetAt, () => `${hour}:${String(at.getMinutes()).padStart(2, "0")}\u00a0${at.getHours() < 12 ? "am" : "pm"}`);
  const today = new Date(now);
  const sameDay = at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate();
  if (sameDay) return clock;
  const weekday = i18n.locale === "en" ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][at.getDay()] : i18n.date(resetAt, { weekday: "short" });
  return `${weekday}\u00a0${clock}`;
}

/** The facts a ChatGPT row or detail has: the row's, as the protocol sends them. */
export interface ChatGptFacts {
  readonly status: string;
  readonly account?: string | undefined;
  readonly plan?: string | undefined;
  readonly resetAt?: number | undefined;
  /** Whether Sylo's model answered in its place (the choice's problem says so). */
  readonly fellBack?: boolean | undefined;
  /** Whether this app can sign in again: when it can't, the note says so and points to Remove instead of promising a sign-in. */
  readonly canSignIn?: boolean | undefined;
}

/** "ChatGPT Plus · j•••@example.com": the plan and the account, whichever of them ChatGPT said. */
export function planLine(facts: Pick<ChatGptFacts, "account" | "plan">): string {
  return planParts(facts).join(" · ");
}

/** The same in two parts, for a narrow row that puts the account on its own line rather than break the line in the middle. */
export function planParts(facts: Pick<ChatGptFacts, "account" | "plan">): readonly string[] {
  return [facts.plan === undefined ? "ChatGPT" : `ChatGPT ${facts.plan}`, ...(facts.account === undefined ? [] : [facts.account])];
}

/** Whether a row's model is no choice of the person's: the plan's best one, which Sylo picks. */
export const modelIsPicked = (modelId: string): boolean => /^(auto|default|best|plan)$/i.test(modelId.trim());

/** Whether a ChatGPT plan can be used at all: a plan that doesn't include this has no model to name and takes no chats, so its detail says neither. */
export const planWorks = (status: string): boolean => status !== "not_eligible";

/** The short warning under a ChatGPT row ("Signed out"): none while it is well. */
export function troubleLine(facts: ChatGptFacts, now?: number): string | undefined {
  switch (facts.status) {
    case "signed_out":
      return t`Signed out`;
    case "not_eligible":
      return t`Plan doesn’t include this`;
    case "plan_limit": {
      const until = facts.resetAt === undefined ? "" : resetTime(facts.resetAt, now);
      return facts.resetAt === undefined ? t`Usage limit reached` : t`Limit reached until ${until}`;
    }
    default:
      return undefined;
  }
}

/** What the one button on a ChatGPT row in trouble does. */
export type ChatGptAction = "signin" | "apikey" | "usage";

export function actionFor(status: string): { readonly kind: ChatGptAction; readonly label: string } | undefined {
  switch (status) {
    case "signed_out":
      return { kind: "signin", label: SIGN_IN_AGAIN() };
    case "not_eligible":
      return { kind: "apikey", label: USE_KEY() };
    case "plan_limit":
      return { kind: "usage", label: MANAGE_USAGE() };
    default:
      return undefined;
  }
}

/** The calm note over the list and in the detail while ChatGPT can't answer: a title when there is one, and the sentences. */
export function troubleNote(facts: ChatGptFacts, now?: number): { readonly title?: string; readonly body: string } | undefined {
  const fell = facts.fellBack === true;
  switch (facts.status) {
    case "signed_out":
      if (facts.canSignIn === false) {
        return {
          body: fell
            ? t`You’re signed out of ChatGPT, and this app can’t sign you in again. Sylo’s model is answering. Remove ChatGPT to clear it.`
            : t`You’re signed out of ChatGPT, and this app can’t sign you in again. Remove ChatGPT to clear it.`,
        };
      }
      return {
        body: fell
          ? t`You’re signed out of ChatGPT. Sylo’s model is answering until you sign in again.`
          : t`You’re signed out of ChatGPT. Sign in again to keep using your plan.`,
      };
    case "not_eligible": {
      // the protocol's own sentence, whole: it is said in English only
      const why = CHATGPT_NOT_ELIGIBLE_TEXT;
      return { body: fell ? t`${why} Sylo’s model is answering instead.` : CHATGPT_NOT_ELIGIBLE_TEXT };
    }
    case "plan_limit": {
      // OpenAI's official route gives no reset time: none is guessed
      if (facts.resetAt === undefined) {
        return {
          title: t`Usage limit reached`,
          body: fell ? t`Check your usage in ChatGPT settings. Sylo’s model is answering for now.` : t`Check your usage in ChatGPT settings.`,
        };
      }
      const at = resetTime(facts.resetAt, now);
      return {
        body: fell
          ? t`You’ve used your ChatGPT plan’s limit for now. It resets at ${at}. Sylo’s model is answering until then.`
          : t`You’ve used your ChatGPT plan’s limit for now. It resets at ${at}.`,
      };
    }
    default:
      return undefined;
  }
}

// ---- the first sign-in's confirmation, once ----

export const SEEN_KEY = "sylo.chatgpt.plan-confirmed";

/** The device's small store the "seen" mark lives in (ours: ../../core/platform/device-store). */
export interface SeenStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
}

/** Whether the person has been told once that their ChatGPT plan pays; a store that can't be read reads as not told, which only repeats it. */
export async function confirmationSeen(store: SeenStore): Promise<boolean> {
  try {
    return (await store.get(SEEN_KEY)) === "1";
  } catch {
    return false;
  }
}

/** Signing out takes the mark with it: the next person on this device is told once too (the Keychain keeps it across a reinstall otherwise). */
export async function forgetConfirmation(store: SeenStore & { delete(key: string): Promise<void> }): Promise<void> {
  try {
    await store.delete(SEEN_KEY);
  } catch {
    // nothing to clear
  }
}

export async function rememberConfirmation(store: SeenStore): Promise<void> {
  try {
    await store.set(SEEN_KEY, "1");
  } catch {
    // nowhere to remember it: it may show once more
  }
}
