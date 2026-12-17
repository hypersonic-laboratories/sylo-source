/**
 * Sign-in on the prototype's Phone and Code look, carrying an email and its emailed code: what the screen holds and does, apart from how it
 * looks (features/onboarding/signin/SignIn.tsx draws it). It drives src/core's SignInClient exactly as src/core's own sign-in screen does
 * (core/auth/sign-in-screen.tsx): the same calls with the same arguments, the same checks before them, the same lines for the same
 * problems, the same dev-token path where the edge takes dev tokens. What differs is only the look: the code is six wells, a refused code
 * shakes and drops out, and a right one seals before the session goes on. On a server of the person's own the code is eight letters, and a
 * text holding a digit is dropped whole and said to be Sylo's own service's code, before the client would refuse to send it.
 *
 *   const flow = new SignInFlow(() => ({ client, identity, onSignedIn }));
 *   flow.typeEmail("someone@example.com"); await flow.sendCode();   // the code step, a code on its way
 *   await flow.typeCode("123456");                                  // a whole code goes at once
 *   flow.finish();                                                  // after the seal: the session goes on
 *
 * What the backend hands back stays out of the view: the challenge and the signed-in session are held privately until they're used, and
 * nothing here logs. The view is what the screen draws, and nothing in it is a secret but the code the person typed.
 */
import { t } from "@lingui/core/macro";
import { holdsDigit, LETTER_CODE_LENGTH, type SignInCodeKind } from "@sylo/protocol/api/auth";
import { CODE_LENGTH, codeEntry, letterEntry } from "../../../core/auth/code-entry";
import { type Credential, devTokenProblem } from "../../../core/auth/credentials";
import { PENDING_MS, type PendingSignIn } from "../../../core/auth/pending-sign-in";
import { isEmailAddress, isEmailCode, type SignInClient, type SignInProblem } from "../../../core/auth/sign-in-client";

/** How long before another email can be asked for, as src/core's screen waits. */
export const RESEND_S = 30;

/** How long the sign-in waits for the session to be kept on the device before it goes on without (a secure store can hang). */
export const KEEP_MS = 2000;

/** Resolves once `work` settles, or after `ms`, whichever is first; never rejects. */
function settled(work: Promise<void> | undefined, ms: number): Promise<void> {
  if (work === undefined) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}

export const LINES = {
  get enterEmail() {
    return t`Enter your email address, like name@example.com.`;
  },
  get enterCode() {
    return t`Enter the six digits from the email.`;
  },
  get enterLetters() {
    return t`Enter the 8 letters of the code.`;
  },
  // eight letters, one of them one its codes never have: the letters stay, so the person changes the one
  get outsideLetters() {
    return t`Your server’s codes never have A, E, I, O, U or L. Check each letter and change the wrong one.`;
  },
  // said when the person types or pastes a digit on a server of their own: the one way a server could be handed a code of Sylo's own service
  get digitCode() {
    return t`A code with numbers is from Sylo’s own service, and your server never needs it. Your server’s codes are 8 letters.`;
  },
  get newCode() {
    return t`New code sent.`;
  },
  get confirmed() {
    return t`Code confirmed.`;
  },
  get devEmpty() {
    return t`Paste a dev token first.`;
  },
  get devMalformed() {
    return t`That isn't a dev token: they're 32 to 256 letters, digits, - and _.`;
  },
};

/** What the person reads for each way sign-in can fail: src/core's own lines, never a code or anything the backend said. */
export function problemLine(problem: SignInProblem): string {
  switch (problem) {
    case "wrong_code":
      return t`That code isn't right. Check the latest email and try again.`;
    case "code_expired":
      return t`That code has expired. Send a new one.`;
    case "rate_limited":
      return t`Too many tries for now. Wait a little, then try again.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "email_unavailable":
    case "email_failed":
      return t`The email couldn't be sent just now. Try again in a moment.`;
    case "digit_code":
      return LINES.digitCode;
    default:
      return t`Something went wrong. Try again.`;
  }
}

/** The code itself was refused: the wells shake and the digits drop out (src/core feels these as refused too). */
export function isRefusedCode(problem: SignInProblem): boolean {
  return problem === "wrong_code" || problem === "code_expired";
}

export type Tone = "danger" | "tertiary" | "success";
export type CodeStatus = "idle" | "checking" | "wrong" | "right";

export interface SignInView {
  readonly step: "email" | "code";
  /** The address as typed. */
  readonly email: string;
  /** Where the code went, as the backend was sent it (trimmed); empty before a code was sent. */
  readonly sentTo: string;
  /** The code as typed: at most six digits, or on a server of the person's own at most eight letters, upper case. */
  readonly code: string;
  readonly status: CodeStatus;
  /** The email step's Continue is asking for a code. */
  readonly sending: boolean;
  /** A new code is being asked for. */
  readonly resending: boolean;
  /** Seconds until another code may be asked for. */
  readonly left: number;
  /** The one line under the plate or the wells: a problem, or what just happened. */
  readonly line: { readonly text: string; readonly tone: Tone } | null;
  /** The dev-token plate is out (where the edge takes dev tokens). */
  readonly showsDevToken: boolean;
  readonly devToken: string;
}

export interface SignInDeps {
  /** The backend to sign in at, where this build has one. */
  readonly client: Pick<SignInClient, "startEmail" | "verifyEmail" | "codes"> | undefined;
  /** The identity key of the device that would start the account, where this device can enroll (session.identity). */
  readonly identity: () => Promise<string | undefined>;
  readonly onSignedIn: (credential: Credential) => void;
  /** Keeps the code on its way across an app restart (core/auth/pending-sign-in.ts): saved once a code is sent, forgotten once it is used or given up. */
  readonly pending?: { readonly save: (pending: PendingSignIn) => void; readonly forget: () => void };
  /**
   * Keeps the session on this device the moment the backend makes it, before the seal plays and the session is handed on: an app that ends or
   * reloads during the seal (the system ends it, a development build reloads) then opens signed in, never back at the start with the
   * backend's session thrown away. The code on its way is forgotten only once this has finished, so one or the other is always kept.
   */
  readonly keep?: (credential: Credential) => Promise<void>;
}

export const FIRST_VIEW: SignInView = {
  step: "email",
  email: "",
  sentTo: "",
  code: "",
  status: "idle",
  sending: false,
  resending: false,
  left: 0,
  line: null,
  showsDevToken: false,
  devToken: "",
};

/** What a press of the email step's Continue came to. */
export type SendOutcome = "sent" | "invalid" | "failed" | "ignored";

export class SignInFlow {
  #view: SignInView;
  readonly #deps: () => SignInDeps;
  readonly #listeners = new Set<() => void>();
  /** The challenge the code goes back with: never in the view. */
  #challenge: string | undefined;
  /** Signed in, waiting for the seal to close before the session goes on; gone once handed on. */
  #signedIn: Credential | undefined;
  /** The page has gone: a code that lands right from here on hands its session on at once, with no seal to wait for. */
  #gone = false;

  /** `deps` is read at each call, so the screen's latest session is the one used. `seed` is for the dev states only. */
  constructor(deps: () => SignInDeps, seed: { readonly view?: Partial<SignInView>; readonly challenge?: string } = {}) {
    this.#deps = deps;
    this.#view = { ...FIRST_VIEW, showsDevToken: deps().client === undefined, ...seed.view };
    this.#challenge = seed.challenge;
  }

  get view(): SignInView {
    return this.#view;
  }

  /** The codes the backend takes, read from the latest client at each call: a server of the person's own takes letters. */
  get codes(): SignInCodeKind {
    return this.#deps().client?.codes ?? "digits";
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getView = (): SignInView => this.#view;

  #set(patch: Partial<SignInView>) {
    this.#view = { ...this.#view, ...patch };
    for (const listener of this.#listeners) listener();
  }

  typeEmail(text: string) {
    if (this.#view.sending) return;
    this.#set({ email: text, line: null });
  }

  /** Asks the backend to email a code to the address typed, as src/core's screen does: only an address it would take, one request at a time. */
  async sendCode(): Promise<SendOutcome> {
    const { client } = this.#deps();
    if (this.#view.sending || client === undefined || this.#view.step !== "email") return "ignored";
    if (!isEmailAddress(this.#view.email)) {
      this.#set({ line: { text: LINES.enterEmail, tone: "danger" } });
      return "invalid";
    }
    this.#set({ sending: true, line: null });
    const started = await client.startEmail(this.#view.email);
    if (!started.ok) {
      this.#set({ sending: false, line: { text: problemLine(started.problem), tone: "danger" } });
      return "failed";
    }
    this.#challenge = started.value;
    const sentTo = this.#view.email.trim();
    this.#deps().pending?.save({ email: sentTo, challenge: started.value, expires: Date.now() + PENDING_MS });
    this.#set({ sending: false, step: "code", sentTo, code: "", status: "idle", left: RESEND_S, line: null });
    return "sent";
  }

  /**
   * The app restarted while a code was on its way (the person was in their mail): the code step again, the address as it was sent, the resend
   * countdown as far as it has run. Only on a flow nothing has happened to yet; a code the person is typing for is never replaced.
   */
  restore(pending: PendingSignIn, now: number = Date.now()): boolean {
    const v = this.#view;
    if (this.#deps().client === undefined || v.step !== "email" || v.email !== "" || v.sending || this.#challenge !== undefined) return false;
    this.#challenge = pending.challenge;
    const waited = Math.max(0, Math.floor((now - (pending.expires - PENDING_MS)) / 1000));
    this.#set({ step: "code", email: pending.email, sentTo: pending.email, code: "", status: "idle", left: Math.max(0, RESEND_S - waited), line: null });
    return true;
  }

  /** "Wrong email?", or Back from the code: the address again, as typed. Never while a code is being checked or once it was right. */
  backToEmail(): boolean {
    const v = this.#view;
    if (v.step !== "code" || v.status === "checking" || v.status === "right" || v.resending) return false;
    this.#challenge = undefined;
    this.#deps().pending?.forget();
    this.#set({ step: "email", code: "", status: "idle", line: null });
    return true;
  }

  /**
   * A change to the code: its digits or letters, and a whole code that wasn't there before goes at once (one filled in from Mail needs no
   * press). On a server of the person's own, a text holding a digit is dropped whole: nothing of it stays to be sent.
   */
  async typeCode(text: string): Promise<void> {
    const v = this.#view;
    // while a code is checked, sealed, or dropping out after a refusal, or a new one is on its way, the wells hold still
    if (v.step !== "code" || v.status !== "idle" || v.resending) return;
    const quiet = v.line?.tone === "danger" || v.line?.tone === "tertiary" ? { line: null } : null;
    if (this.codes === "letters") {
      const entry = letterEntry(text, v.code);
      if (entry.digit) {
        this.#set({ code: "", line: { text: LINES.digitCode, tone: "danger" } });
        return;
      }
      // a ninth letter on full wells goes nowhere, as a seventh digit does, and leaves whatever the line says
      if (entry.refused === "long" && v.code.length === LETTER_CODE_LENGTH) return;
      const said = entry.refused === "outside" ? LINES.outsideLetters : LINES.enterLetters;
      this.#set({ code: entry.letters, ...(entry.refused === undefined ? quiet : { line: { text: said, tone: "danger" } }) });
      if (entry.isNew) await this.verify(entry.letters);
      return;
    }
    const entry = codeEntry(text, v.code);
    this.#set({ code: entry.digits, ...quiet });
    if (entry.isNew) await this.verify(entry.digits);
  }

  /** Checks the code with the backend, naming the device that would start the account, as src/core's screen does. */
  async verify(entered: string): Promise<void> {
    const { client, identity } = this.#deps();
    const challenge = this.#challenge;
    const v = this.#view;
    // never while a new code is on its way: its challenge replaces this one, and two checks would race to say how the code went
    if (client === undefined || challenge === undefined || v.step !== "code" || v.status === "checking" || v.status === "right" || v.resending) {
      return;
    }
    const codes = this.codes;
    if (!isEmailCode(entered, codes)) {
      const digit = codes === "letters" && holdsDigit(entered);
      const said = codes === "digits" ? LINES.enterCode : digit ? LINES.digitCode : LINES.enterLetters;
      this.#set({ line: { text: said, tone: "danger" }, ...(digit ? { code: "" } : null) });
      return;
    }
    this.#set({ status: "checking", line: null });
    const verified = await client.verifyEmail(challenge, entered, await identity());
    if (verified.ok) {
      const credential: Credential = { kind: "session", session: verified.value.session, user: verified.value.user };
      this.#signedIn = credential;
      this.#set({ status: "right", line: { text: LINES.confirmed, tone: "success" } });
      // the page went while it was checked: there is no seal to play, and the backend's session is never dropped. It goes on at once, not
      // after the keep below, which a store that never answers would hold up for good.
      if (this.#gone) this.finish();
      // kept while the seal plays; a session that couldn't be kept here, or not within KEEP_MS, still goes on in memory, as it always did
      const { keep, pending } = this.#deps();
      await settled(keep?.(credential), KEEP_MS);
      pending?.forget();
      return;
    }
    const line = { text: problemLine(verified.problem), tone: "danger" as const };
    if (isRefusedCode(verified.problem)) {
      // the wells shake and the digits drop out; settleWrong() empties them once they have. An expired code can't be fixed by typing, so a
      // new one may be asked for at once.
      if (verified.problem === "code_expired") this.#deps().pending?.forget();
      this.#set({ status: "wrong", line, ...(verified.problem === "code_expired" ? { left: 0 } : null) });
      return;
    }
    // not the code's fault (the connection, the backend): no shake, the code goes, the line says what happened
    this.#set({ status: "idle", code: "", line });
  }

  /** After the shake: the wells empty, ready for the code again. */
  settleWrong() {
    if (this.#view.status !== "wrong") return;
    this.#set({ status: "idle", code: "" });
  }

  /** A new code to the same address, once the last is old enough. */
  async resend(): Promise<boolean> {
    const { client } = this.#deps();
    const v = this.#view;
    if (client === undefined || v.step !== "code" || v.status === "checking" || v.status === "right" || v.resending || v.left > 0) return false;
    this.#set({ resending: true, line: null });
    const started = await client.startEmail(v.sentTo);
    if (!started.ok) {
      this.#set({ resending: false, line: { text: problemLine(started.problem), tone: "danger" } });
      return false;
    }
    this.#challenge = started.value;
    this.#deps().pending?.save({ email: v.sentTo, challenge: started.value, expires: Date.now() + PENDING_MS });
    this.#set({ resending: false, code: "", status: "idle", left: RESEND_S, line: { text: LINES.newCode, tone: "tertiary" } });
    return true;
  }

  /** One second of the resend countdown. */
  tick() {
    if (this.#view.left > 0) this.#set({ left: this.#view.left - 1 });
  }

  /** Signed in and the seal closed: the session goes on from here. Once, whatever calls it (the seal's timer, or the screen leaving). */
  finish() {
    const credential = this.#signedIn;
    if (credential === undefined) return;
    this.#signedIn = undefined;
    this.#challenge = undefined;
    this.#deps().onSignedIn(credential);
  }

  /** The page is up (again, after React's own unmount and remount). */
  arrive() {
    this.#gone = false;
  }

  /**
   * The page went: a sealed session goes on now, and one still being checked goes on as it lands, as src/core's screen hands on whatever
   * happened to it. Never a session the backend made and the app dropped.
   */
  leave() {
    this.#gone = true;
    this.finish();
  }

  /**
   * Sent back to sign in once more after the session went on (core/auth/sign-in-again.ts: this phone's device is ready now): the address
   * again, as typed, for a new code. Only once the sealed code has been handed on; a code still to be used is never thrown away.
   */
  again() {
    const v = this.#view;
    if (v.step !== "code" || v.status !== "right" || this.#signedIn !== undefined) return;
    this.#challenge = undefined;
    this.#deps().pending?.forget();
    this.#set({ step: "email", code: "", status: "idle", line: null, sending: false, resending: false, left: 0 });
  }

  showDevToken() {
    this.#set({ showsDevToken: true, line: null });
  }

  typeDevToken(text: string) {
    this.#set({ devToken: text, line: null });
  }

  /** A dev token where the edge takes them: checked for its shape, then the session goes on with it. */
  useDevToken(): boolean {
    const found = devTokenProblem(this.#view.devToken);
    if (found !== undefined) {
      this.#set({ line: { text: found === "empty" ? LINES.devEmpty : LINES.devMalformed, tone: "danger" } });
      return false;
    }
    this.#deps().onSignedIn({ kind: "dev", token: this.#view.devToken.trim() });
    return true;
  }
}

/** The six wells. */
export const CODE_WELLS = CODE_LENGTH;

/** The wells a code of `codes` fills: six digits, or a server of the person's own's eight letters. */
export function codeWells(codes: SignInCodeKind): number {
  return codes === "letters" ? LETTER_CODE_LENGTH : CODE_WELLS;
}
