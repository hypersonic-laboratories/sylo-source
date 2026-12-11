/**
 * Where the sign-in card gets what it offers, and where its answers go: the sample chat's own (its saved login, its answers through the
 * chat's store, and its own Vault for a login you keep), or, for a real browser task's request, the vault's core (core/vault), which
 * seals what you chose for that one sign-in and keeps a login you typed only on your yes. Never a password in either's state: what is
 * typed goes from the form straight into `submit`.
 *
 *   const source = useSignInSource(turn, request);
 *   source.saved          // the saved logins it may use: their accounts masked, never a password
 *   source.useSaved(id)   // Face ID once a task (a real one), then signed in; useSaved(id, { fromNowOn: true }) also makes it the site's default login
 *   source.used · source.chooseInstead(id)         // a sign-in made by itself: which login, masked, and "Use another login" for the next time
 *   source.submit({ username, password })  ·  source.submit({ code })
 *   source.keep(true)     // after a typed login signed you in: "Keep this login in your Sylo?"
 *   source.seeds · source.fillSeed(id)          // a code field: your authenticator codes for this site, filled after Face ID
 *   source.mail · source.askMail()             // "Fill the emailed code": your Sylo looks in your mail, never the model
 *   source.allow · source.allowAndUse(id)   // "Also use this login on …?" or "Use your example.com login on …?", only on your yes
 */
import { useEffect, useMemo, useRef, useState } from "react";

import type { Typed } from "@/core/vault/signin-core";
import { useSigninCard } from "@/core/vault/use-vault";
import { useVault } from "@/features/vault/store";
import type { SignInRequest } from "@/mock/cards/types";
import { useSession } from "@/session/session";

import { type AssistantItem, useChat } from "../../store";
import { liveFacts } from "./signin-facts";
import type { SignInPhase, SignInPressed } from "./signin-look";

export type { SignInPhase, SignInPressed };

/**
 * A saved login or authenticator code as the card names it: what you call it, its account masked, never a secret; and, for one kept for another page of the
 * site, the host it was saved for (picking it there is your yes to it there).
 */
export type SignInItem = { id: string; account: string; title?: string; savedFor?: string };

/** "Fill the emailed code": offered (`ready`), asked, your Sylo looking, or no code came in its window. */
export type MailState = "ready" | "asking" | "looking" | "none";

/**
 * "Also use this login on …?": a login (a password's field) or code (a code's) of the same site that could fill here once you say yes. `site` is one kept for
 * another page of the site ("Use your example.com login on login.example.com?", asked once); none is another port.
 */
export type AllowOffer = { kind: "login" | "code"; items: SignInItem[]; host: string; domain?: string; reason?: "site" };

export type SignInSource = {
  saved: SignInItem[];
  /** Your authenticator codes that fill here, for a code field. */
  seeds: SignInItem[];
  /** "Fill the emailed code", where the request lets your Sylo look in your mail; undefined where it can't. */
  mail?: MailState;
  allow?: AllowOffer;
  /**
   * A sign-in this device made by itself, for the receipt: the login's account masked (none for a login with no username), and the logins at the site
   * the person could use instead (more than the one used, or none). On this device alone: never sent, kept or put in the chat's record.
   */
  used?: { id: string; account?: string; others: SignInItem[] };
  /** A code split over this many boxes: the form takes exactly that many characters. */
  parts?: number;
  /** The sign-in link the site emailed: the card offers "Open the emailed link" (`askMail`) and taking over, and no form. */
  link?: true;
  /** Why no saved login is offered though the Vault may hold one: this phone checks with its passcode, or can't check at all. */
  withheld?: "passcode" | "no_check" | "unavailable" | "offline";
  field: "password" | "code" | "username";
  /** Whether the page asks a username, so the form does too. */
  username: boolean;
  /** Whether the form may be offered: a real request whose key isn't its task's offers only taking over. */
  form: boolean;
  /** Where a login typed here goes, as this phone's own check of the request says: set for a real request only. */
  where?: { kind: "cloud" } | { kind: "chrome"; label: string | null };
  /** Set when this phone won't type into the request: its key didn't check, or it changed from a computer's to a plain one. */
  refused?: "unverified" | "downgrade";
  phase: SignInPhase;
  /** With `busy`: the button the answer on its way was given with, so the spinner is on that one. None while Face ID is up (the primary asks for it). */
  pressed?: SignInPressed;
  /** The person's "Not now" is given and waiting for your Sylo to settle it: the card shows the decline at once, with nothing spinning. */
  declined?: boolean;
  /** What went wrong with the last tap, in the card's words. */
  problem?: string;
  /** Your answer is given and waiting for the connection: the card says so in grey while the connection is down, and not after. */
  offline?: boolean;
  useSaved(id: string, options?: { fromNowOn?: boolean }): void;
  /** "Use another login", on the receipt of a sign-in made by itself: the next sign-in at this site uses this one. Nothing is filled. */
  chooseInstead(id: string): void;
  fillSeed(id: string): void;
  askMail(): void;
  allowAndUse(id: string): void;
  submit(typed: Typed): void;
  keep(yes: boolean): void;
  decline(): void;
};

/** What a dev state can put on the waiting sample card that only a real one shows (features/chat/dev/requests). */
type SampleDev = Partial<Pick<SignInSource, "withheld" | "problem" | "phase" | "seeds" | "mail" | "allow" | "parts">>;

/** Dev only: show the waiting sample card as a real one can stand (Face ID up, no saved login on a passcode phone, a tap that failed). */
export const signinSourceDev = { set: (_dev: SampleDev) => {} };

export function useSignInSource(turn: AssistantItem, request: SignInRequest): SignInSource {
  const sample = useSampleSource(turn, request);
  const live = useLiveSource(request);
  return request.live ? live : sample;
}

/** The sample chat's card: its one saved login, and a typed one signs in at once and asks to be kept. */
function useSampleSource(turn: AssistantItem, request: SignInRequest): SignInSource {
  const [phase, setPhase] = useState<SignInPhase>("waiting");
  const [dev, setDev] = useState<SampleDev>({});
  useEffect(() => {
    if (!__DEV__ || request.live) return;
    signinSourceDev.set = setDev;
    return () => {
      signinSourceDev.set = () => {};
    };
  }, [request.live]);
  // a login typed here, only until you say whether to keep it
  const typed = useRef<{ username?: string; password: string } | undefined>(undefined);
  const answer = (outcome: "done" | "declined", picked?: string[]) => useChat.getState().answer(turn.id, request.id, outcome, picked);
  const field = request.field ?? "password";
  const saved = request.saved && field === "password" && !dev.withheld ? [request.saved, ...(request.alsoSaved ?? [])] : [];
  return {
    ...dev,
    saved: dev.allow ? [] : saved.map((login, index) => ({ id: index === 0 ? "saved" : `saved-${index}`, account: login.account })),
    seeds: dev.seeds ?? [],
    field,
    username: field === "password",
    form: true,
    phase: dev.phase ?? phase,
    useSaved: () => answer("done", ["saved"]),
    chooseInstead: () => undefined,
    fillSeed: () => answer("done", ["seed"]),
    askMail: () => setDev((now) => ({ ...now, mail: "looking" })),
    allowAndUse: () => answer("done", ["saved"]),
    submit: (input) => {
      if ("code" in input) return answer("done", ["typed"]);
      if (input.password === undefined) return answer("done", ["typed"]);
      typed.current = { ...(input.username ? { username: input.username } : {}), password: input.password };
      setPhase("keep");
    },
    keep: (yes) => {
      const login = typed.current;
      typed.current = undefined;
      setPhase("waiting");
      if (yes && login && request.site?.domain) {
        useVault.getState().addLogin({ site: request.site.domain, account: login.username ?? "", password: login.password });
        answer("done", ["new"]);
      } else answer("done", ["typed"]);
    },
    decline: () => answer("declined"),
  };
}

/** A real browser task's card, as the vault's core holds it (core/vault/signin-core.ts). */
function useLiveSource(request: SignInRequest): SignInSource {
  const core = useSession((s) => s.signins);
  const card = useSigninCard(core, request.id);
  return useMemo((): SignInSource => {
    return {
      ...liveFacts(card),
      useSaved: (id, options) => void core?.useSaved(request.id, id, options),
      chooseInstead: (id) => void core?.chooseInstead(request.id, id),
      fillSeed: (id) => void core?.fillSeed(request.id, id),
      askMail: () => core?.askMail(request.id),
      allowAndUse: (id) => void core?.allowAndUse(request.id, id),
      submit: (typed) => core?.submit(request.id, typed),
      keep: (yes) => void core?.keep(request.id, yes),
      // One path for every answer: the person's word is kept by the session until your Sylo settles the request, and your Sylo ends the task's
      // wait itself when it has a decline (client protocol, rules 594 and 596). Nothing here ends a wait on its own.
      decline: () => void core?.decline(request.id),
    };
  }, [card, core, request.id]);
}
