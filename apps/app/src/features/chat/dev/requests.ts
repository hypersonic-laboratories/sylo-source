/**
 * Dev states for the request cards and the approvals that aren't money (/chat?state=<name>,
 * ?autoplay=<name> → "autoplay-<name>"), and their lab entries. Every state is reachable headlessly.
 *
 *   code       otp · otp-typed · otp-checking · otp-wrong · otp-keyboard · otp-expired · otp-again · otp-done · autoplay-otp ·
 *              autoplay-otp-expire (its own timer runs out, then Get a new code)
 *   sign-in    signin · signin-live · signin-none · signin-save · signin-keyboard · signin-saved · signin-done ·
 *              signin-yourself · signin-declined · autoplay-signin · autoplay-signin-yourself (the live view) ·
 *              signin-several (two saved logins) · signin-other (the form under a saved login) · signin-keep
 *              ("Keep this login in your Sylo?") · signin-typed (signed in, not kept) · signin-code · signin-code-typed ·
 *              signin-checking (Face ID up) · signin-passcode (no saved login on a passcode phone) · signin-problem ·
 *              signin-seed (your authenticator code) · signin-mail · signin-mail-looking · signin-mail-none (Fill the emailed
 *              code) · signin-parts (a code over six boxes) · signin-allow · signin-allow-code (Also use this login on …?) · signin-allow-site (Use your … login on …?, asked once)
 *   card       card-pick · card-selected · card-picked · card-declined · autoplay-card · card-stopped · card-no-check (no card on a
 *              phone with no check) · card-processor (a site not paid from the Vault yet) · card-unavailable · card-problem ·
 *              card-ended · card-elsewhere (as a real payment can stand) · card-checkout (the checkout's total, unchecked) ·
 *              card-again (the checkout asked for the card once more) · card-repeat (a second payment for a purchase already paid)
 *   cvc        cvc · cvc-typed · cvc-keyboard · cvc-done · autoplay-cvc · cvc-paying (Face ID, then the site) · cvc-problem ·
 *              cvc-refused · cvc-handed · cvc-failed (it may have gone) · cvc-expired · cvc-stopped (as a real payment can end) ·
 *              cvc-checkout · cvc-submitted (the card went, the shop charges it later)
 *   choice     choice · choice-picked · choice-typed · choice-multi · choice-multi-toggled · choice-multi-picked ·
 *              choice-long · choice-long-picked · choice-long-multi · choice-long-tapped (labels as long as a line) ·
 *              choice-short · choice-very-long · choice-nine · choice-unbreakable · choice-detail, each with -picked (an answer a reload
 *              shows) and -tapped (a real tap), and -multi (+ -multi-picked) for very-long, nine and detail ·
 *              autoplay-choice · autoplay-choice-multi · autoplay-dinner (live)
 *   file       file · file-chosen · file-chosen-pdf · file-failed · file-done · file-declined · autoplay-file ·
 *              autoplay-file-photo · autoplay-file-pdf (the real pickers, opened by the card's own handler)
 *   approvals  approve-send · approve-calendar · approve-share · approve-delete · approve-delete-hold ·
 *              approve-other, each kind's receipt (…-done), approve-other-errand, approve-other-undo (the window), approve-declined,
 *              autoplay-approve-send · -calendar · -share (typed, the card arrives), autoplay-approve-delete
 *              (the hold), autoplay-approve-other (for this errand)
 *   flows      autoplay-hydro (sign-in, code, the bill) · autoplay-passport (up to the money card) ·
 *              autoplay-passport-pay (on through the slide and the security code)
 *
 *   &pace=2 hurries Sylo · &rm=1 Reduce Motion
 *
 * - Seeded states put each finished turn in at once (cards backdated, sitting still) and record the
 *   answers without Sylo going on (`answered`, `decided`): a seeded chain seeds its next turn itself.
 * - Autoplays answer through each card's real path where it has one (the code typed digit by digit,
 *   the hold held, the chips tapped), a beat after the card lands, the way a person would.
 */

import { repeatWords } from "@/core/vault/pay-core";
import { type AssistantItem, useChat } from "@/features/chat/store";
import {
  CHOICE_CASES,
  DENTIST_PROMPT,
  DINNER_PROMPT,
  DROPBOX_PROMPT,
  HYDRO_PROMPT,
  PASSPORT_PROMPT,
  passportPay,
  SCENARIOS,
  SHARE_PROMPT,
  SLACK_PROMPT,
  UNSUBSCRIBE_PROMPT,
} from "@/mock/cards/requests";
import type { RequestAnswer, SignInRequest } from "@/mock/cards/types";
import type { Scenario } from "@/mock/events";
import { slideDev } from "@/ui/SlideToApprove";

import { holdDev } from "../approval/HoldToConfirm";
import { liveBrowserDev } from "../browser/LiveBrowserScreen";
import { cardPickDev } from "../cards/requests/CardPickerCard";
import { choiceDev } from "../cards/requests/ChoiceCard";
import { cvcDev } from "../cards/requests/CvcCard";
import { type ChosenFile, fileDev } from "../cards/requests/FileCard";
import { otpDev } from "../cards/requests/OtpCard";
import { paySourceDev } from "../cards/requests/pay-source";
import { signinDev } from "../cards/requests/SignInCard";
import { signinSourceDev } from "../cards/requests/signin-source";
import type { DevContext, DevStates, LabRoute } from "./types";

/** Record an answer without Sylo going on. */
function answered(turnId: string, requestId: string, outcome: RequestAnswer["outcome"], picked?: string[]) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? { ...it, requests: it.requests?.map((r) => (r.request.id === requestId ? { ...r, answer: { outcome, at: Date.now() - 1000, picked } } : r)) }
        : it,
    ),
  }));
}

/** Change a seeded sign-in request in place (a second saved login, a code field). */
function signinAs(turnId: string, change: Partial<SignInRequest>) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? { ...it, requests: it.requests?.map((r) => (r.request.kind === "signin" ? { ...r, request: { ...r.request, ...change } } : r)) }
        : it,
    ),
  }));
}

/** Record an approval's answer without Sylo going on. */
function decided(turnId: string, outcome: "approved" | "declined", forErrand?: boolean) {
  useChat.setState((s) => ({
    items: s.items.map((it) => (it.kind === "assistant" && it.id === turnId ? { ...it, decision: { outcome, at: Date.now() - 1000, forErrand } } : it)),
  }));
}

/** When the newest finished turn shows `find`, run `then` after `wait` ms (once). */
function whenShown(find: (t: AssistantItem) => boolean, wait: number, then: (t: AssistantItem) => void) {
  let fired = false;
  const unsub = useChat.subscribe((s) => {
    const t = [...s.items].reverse().find((it): it is AssistantItem => it.kind === "assistant" && it.phase === "done" && find(it));
    if (fired || !t) return;
    fired = true;
    unsub();
    setTimeout(() => then(t), wait);
  });
}

const waiting = (id: string) => (t: AssistantItem) => !!t.requests?.some((r) => r.request.id === id && !r.answer);
const asking = (id: string) => (t: AssistantItem) => t.approval?.id === id && !t.decision;
/** A beat after a seeded card has settled (and its beam has lapped once) before a dev hand arrives. */
const beat = (pace: number, ms = 1400) => ms / pace;

// a photo of a passport page, drawn for the demo (a specimen: no one's data)
const SAMPLE_PHOTO: ChosenFile = {
  kind: "photo",
  name: "Maya passport page.jpg",
  size: 1_240_000,
  mimeType: "image/jpeg",
  source: require("../cards/requests/sample-passport.jpg"),
};
const SAMPLE_PDF: ChosenFile = { kind: "file", name: "Maya passport scan.pdf", size: 412_000, mimeType: "application/pdf" };

// ───────────────────────────────────────── seeded chains

/** hydro, seeded to the code: signed in with your saved login, the code texted. */
function seedHydroCode({ seed }: DevContext) {
  const first = seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
  answered(first, "hydro-signin", "done", ["saved"]);
  return seed(SCENARIOS["hydro-code"]());
}

/** passport, seeded to the card picker: the photo shared. */
function seedPassportCard({ seed }: DevContext) {
  const first = seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
  answered(first, "pp-photo", "done", [SAMPLE_PHOTO.name]);
  return seed(SCENARIOS["passport-card"]());
}

/** passport, seeded to the security code: Visa ···· 4242 chosen, the money yes given. */
function seedPassportCvc(ctx: DevContext) {
  const second = seedPassportCard(ctx);
  answered(second, "pp-card", "done", ["visa-4242"]);
  const third = ctx.seed(passportPay("visa-4242"));
  decided(third, "approved");
  return ctx.seed(SCENARIOS["passport-cvc"]());
}

const seedApproval = (prompt: string, build: () => Scenario) => (ctx: DevContext) => ctx.seed({ ...build(), prompt });

const APPROVALS = {
  send: seedApproval(SLACK_PROMPT, SCENARIOS.slack),
  calendar: seedApproval(DENTIST_PROMPT, SCENARIOS.dentist),
  share: seedApproval(SHARE_PROMPT, SCENARIOS.share),
  delete: seedApproval(DROPBOX_PROMPT, SCENARIOS.dropbox),
  other: seedApproval(UNSUBSCRIBE_PROMPT, SCENARIOS.unsubscribe),
};

/** An approval answered, with Sylo's next words seeded under it (as they'd follow). */
function approvalDone(kind: keyof typeof APPROVALS, outcome: "approved" | "declined", forErrand = false) {
  return (ctx: DevContext) => {
    const build = { send: SCENARIOS.slack, calendar: SCENARIOS.dentist, share: SCENARIOS.share, delete: SCENARIOS.dropbox, other: SCENARIOS.unsubscribe }[kind];
    const t = APPROVALS[kind](ctx);
    decided(t, outcome, forErrand);
    const scenario = build();
    const id = Object.keys(scenario.continues ?? {})[0];
    const next = id ? scenario.continues?.[id]?.(forErrand ? "errand" : outcome) : null;
    if (next) ctx.seed(next);
  };
}

/** Every extreme of what a chip's words can be (mock CHOICE_CASES): waiting, several-to-pick, answered on a reload, and answered by a real tap. */
function choiceCaseStates(): DevStates {
  const states: DevStates = {};
  const first = (name: string) => CHOICE_CASES[name]?.[0]?.id ?? "a";
  for (const name of Object.keys(CHOICE_CASES)) {
    states[`choice-${name}`] = ({ seed }) => {
      seed(SCENARIOS[`choice-${name}`]());
    };
    states[`choice-${name}-picked`] = ({ seed }) => {
      const t = seed(SCENARIOS[`choice-${name}`]());
      answered(t, `choice-${name}`, "done", [first(name)]);
    };
    states[`choice-${name}-tapped`] = ({ seed, pace }) => {
      seed(SCENARIOS[`choice-${name}`]());
      setTimeout(() => choiceDev.pick([first(name)]), beat(pace, 1600));
    };
    if (SCENARIOS[`choice-${name}-multi`]) {
      states[`choice-${name}-multi`] = ({ seed }) => {
        seed(SCENARIOS[`choice-${name}-multi`]());
      };
      states[`choice-${name}-multi-picked`] = ({ seed }) => {
        const t = seed(SCENARIOS[`choice-${name}-multi`]());
        answered(t, `choice-${name}`, "done", CHOICE_CASES[name]?.slice(0, 2).map((o) => o.id) ?? []);
      };
    }
  }
  states["choice-long-tapped"] = ({ seed, pace }) => {
    seed(SCENARIOS["dinner-long"]());
    setTimeout(() => choiceDev.pick(["warm"]), beat(pace, 1600));
  };
  return states;
}

export const DEV: DevStates = {
  // ── the code
  otp: (ctx) => {
    seedHydroCode(ctx);
  },
  "otp-typed": (ctx) => {
    seedHydroCode(ctx);
    setTimeout(() => otpDev.enter("428", 90), beat(ctx.pace, 1600));
  },
  "otp-wrong": (ctx) => {
    seedHydroCode(ctx);
    setTimeout(() => otpDev.enter("000000", 110), beat(ctx.pace, 1600));
  },
  "otp-checking": (ctx) => {
    seedHydroCode(ctx);
    setTimeout(() => otpDev.check("428913"), beat(ctx.pace, 1600));
  },
  "otp-keyboard": (ctx) => {
    seedHydroCode(ctx);
    setTimeout(() => otpDev.focus(), beat(ctx.pace, 1600));
  },
  "otp-expired": (ctx) => {
    const t = seedHydroCode(ctx);
    answered(t, "hydro-otp", "expired");
  },
  // the card's own timer: a code that works for 12 s runs out on screen ("That code ran out"), then
  // "Get a new code" (the receipt's action: reask) brings a new one in a new turn
  "autoplay-otp-expire": (ctx) => {
    const first = ctx.seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    answered(first, "hydro-signin", "done", ["saved"]);
    const t = ctx.seed(SCENARIOS["hydro-code-brief"]());
    const unsub = useChat.subscribe((s) => {
      const turn = s.items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === t);
      if (turn?.requests?.find((r) => r.request.id === "hydro-otp")?.answer?.outcome !== "expired") return;
      unsub();
      setTimeout(() => useChat.getState().reask(t, "hydro-otp"), beat(ctx.pace, 2400));
    });
  },
  "otp-again": (ctx) => {
    const t = seedHydroCode(ctx);
    answered(t, "hydro-otp", "again");
    ctx.seed(SCENARIOS["hydro-code-again"]());
  },
  "otp-done": (ctx) => {
    const t = seedHydroCode(ctx);
    answered(t, "hydro-otp", "done");
    ctx.seed(SCENARIOS["hydro-bill"]());
  },
  "autoplay-otp": (ctx) => {
    seedHydroCode(ctx);
    // a person's typing; right, the receipt, then Sylo goes on
    setTimeout(() => otpDev.enter("428913"), beat(ctx.pace));
  },

  // ── sign-in
  signin: ({ seed }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
  },
  "signin-live": ({ seed }) => {
    seed({ ...SCENARIOS["hydro-live"](), prompt: HYDRO_PROMPT });
  },
  "signin-none": ({ seed }) => {
    seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
  },
  "signin-save": ({ seed, pace }) => {
    seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    // dummy values only: example.com is a reserved example domain
    setTimeout(() => signinDev.save("you@example.com", "harbour-lamp-42"), beat(pace, 1600));
  },
  "signin-keyboard": ({ seed, pace }) => {
    seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    setTimeout(() => signinDev.save("", "", true), beat(pace, 1600));
  },
  "signin-saved": ({ seed }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    answered(t, "hydro-signin", "done", ["new"]);
    seed(SCENARIOS["hydro-code"]());
  },
  "signin-done": (ctx) => {
    seedHydroCode(ctx);
  },
  "signin-yourself": ({ seed }) => {
    const t = seed({ ...SCENARIOS["hydro-live"](), prompt: HYDRO_PROMPT });
    answered(t, "hydro-signin", "yourself");
    seed(SCENARIOS["hydro-bill-live"]());
  },
  // the answer, as a tap gives it: the card becomes its receipt in place, then Sylo goes on
  "autoplay-signin": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    setTimeout(() => useChat.getState().answer(t, "hydro-signin", "done", ["saved"]), beat(pace, 2400));
  },
  // the wheel, end to end with the live view: Sign in yourself → the sketch's Sign in → hand back →
  // the card says "You signed in to torontohydro.com", and Sylo goes on to the bill
  "autoplay-signin-yourself": ({ seed, pace }) => {
    seed({ ...SCENARIOS["hydro-live"](), prompt: HYDRO_PROMPT });
    setTimeout(() => signinDev.yourself(), beat(pace, 2400));
    const drive = () => {
      if (!liveBrowserDev.ready) {
        setTimeout(drive, 300);
        return;
      }
      // dummy values on the sketch (it never sends them anywhere): example.com is a reserved example domain
      setTimeout(() => liveBrowserDev.focus("Email"), 1200 / pace);
      setTimeout(() => liveBrowserDev.type("you@example.com"), 1700 / pace);
      setTimeout(() => liveBrowserDev.focus("Password"), 2600 / pace);
      setTimeout(() => liveBrowserDev.type("harbour-lamp-42"), 3100 / pace);
      setTimeout(() => liveBrowserDev.tap("Sign in"), 4200 / pace);
      setTimeout(() => liveBrowserDev.handBack(), 6000 / pace);
    };
    setTimeout(drive, beat(pace, 3000));
  },
  "signin-declined": ({ seed }) => {
    const t = seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    answered(t, "hydro-signin", "declined");
  },
  "signin-several": ({ seed }) => {
    const t = seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    signinAs(t, { alsoSaved: [{ account: "y···a@gmail.com" }] });
  },
  "signin-other": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    // dummy values only: example.com is a reserved example domain
    setTimeout(() => signinDev.save("you@example.com", "harbour-lamp-42"), beat(pace, 1600));
  },
  "signin-keep": ({ seed, pace }) => {
    seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    setTimeout(() => signinDev.save("you@example.com", "harbour-lamp-42"), beat(pace, 1600));
    setTimeout(() => signinDev.submit(), beat(pace, 2400));
  },
  "signin-typed": ({ seed }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    answered(t, "hydro-signin", "done", ["typed"]);
    seed(SCENARIOS["hydro-code"]());
  },
  "signin-checking": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    setTimeout(() => signinSourceDev.set({ phase: "busy" }), beat(pace, 1600));
  },
  "signin-passcode": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    setTimeout(() => signinSourceDev.set({ withheld: "passcode" }), beat(pace, 1600));
  },
  "signin-problem": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    setTimeout(() => signinSourceDev.set({ problem: "Set up Face ID or a fingerprint on this phone to use a saved login." }), beat(pace, 1600));
  },
  "signin-code": ({ seed }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
  },
  "signin-seed": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinSourceDev.set({ seeds: [{ id: "seed-1", account: "y···@outlook.com", title: "Toronto Hydro" }] }), beat(pace, 1600));
  },
  "signin-mail": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinSourceDev.set({ mail: "ready" }), beat(pace, 1600));
  },
  "signin-mail-looking": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinSourceDev.set({ mail: "looking" }), beat(pace, 1600));
  },
  "signin-mail-none": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinSourceDev.set({ mail: "none" }), beat(pace, 1600));
  },
  "signin-parts": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinSourceDev.set({ parts: 6 }), beat(pace, 1200));
    setTimeout(() => signinDev.save("", "482913"), beat(pace, 1600));
  },
  "signin-allow": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    const items = [{ id: "saved", account: "y···@outlook.com" }];
    setTimeout(() => signinSourceDev.set({ allow: { kind: "login", items, host: "accounts.torontohydro.com", domain: "torontohydro.com" } }), beat(pace, 1600));
  },
  "signin-allow-site": ({ seed, pace }) => {
    seed({ ...SCENARIOS.hydro(), prompt: HYDRO_PROMPT });
    const items = [{ id: "saved", account: "y···@outlook.com", savedFor: "torontohydro.com" }];
    setTimeout(
      () => signinSourceDev.set({ allow: { kind: "login", items, host: "accounts.torontohydro.com", domain: "torontohydro.com", reason: "site" } }),
      beat(pace, 1600),
    );
  },
  "signin-allow-code": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    const items = [{ id: "seed-1", account: "y···@outlook.com", title: "Toronto Hydro" }];
    setTimeout(() => signinSourceDev.set({ allow: { kind: "code", items, host: "accounts.torontohydro.com", domain: "torontohydro.com" } }), beat(pace, 1600));
  },
  "signin-code-typed": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS["hydro-nosaved"](), prompt: HYDRO_PROMPT });
    signinAs(t, { field: "code" });
    setTimeout(() => signinDev.save("", "482913"), beat(pace, 1600));
  },

  // ── which card pays
  "card-pick": (ctx) => {
    seedPassportCard(ctx);
  },
  "card-selected": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => cardPickDev.pick("visa-4242"), beat(ctx.pace, 1600));
  },
  "card-picked": (ctx) => {
    const t = seedPassportCard(ctx);
    answered(t, "pp-card", "done", ["visa-4242"]);
    ctx.seed(passportPay("visa-4242"));
  },
  "autoplay-card": (ctx) => {
    const t = seedPassportCard(ctx);
    setTimeout(() => cardPickDev.pick("visa-4242"), beat(ctx.pace, 2000));
    setTimeout(() => useChat.getState().answer(t, "pp-card", "done", ["visa-4242"]), beat(ctx.pace, 3400));
  },
  "card-declined": (ctx) => {
    const t = seedPassportCard(ctx);
    answered(t, "pp-card", "declined");
  },
  "card-stopped": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ withheld: "stopped" }), beat(ctx.pace, 1600));
  },
  "card-no-check": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ withheld: "no_check" }), beat(ctx.pace, 1600));
  },
  "card-processor": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ withheld: "processor" }), beat(ctx.pace, 1600));
  },
  "card-unavailable": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ withheld: "unavailable" }), beat(ctx.pace, 1600));
  },
  "card-problem": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ problem: "That card isn’t in your Vault anymore." }), beat(ctx.pace, 1600));
  },
  "card-ended": (ctx) => {
    const t = seedPassportCard(ctx);
    answered(t, "pp-card", "done", ["ended"]);
  },
  "card-elsewhere": (ctx) => {
    const t = seedPassportCard(ctx);
    answered(t, "pp-card", "done", ["elsewhere"]);
  },
  "card-checkout": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ checkout: true }), beat(ctx.pace, 1600));
  },
  "card-again": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ checkout: true, again: true }), beat(ctx.pace, 1600));
  },
  "card-repeat": (ctx) => {
    seedPassportCard(ctx);
    setTimeout(() => paySourceDev.set({ repeat: repeatWords(Date.now() - 20 * 60_000) }), beat(ctx.pace, 1600));
  },

  // ── the card's security code
  cvc: (ctx) => {
    seedPassportCvc(ctx);
  },
  "cvc-typed": (ctx) => {
    seedPassportCvc(ctx);
    setTimeout(() => cvcDev.enter("123"), beat(ctx.pace, 1600));
  },
  "cvc-keyboard": (ctx) => {
    seedPassportCvc(ctx);
    setTimeout(() => cvcDev.focus(), beat(ctx.pace, 1600));
  },
  "autoplay-cvc": (ctx) => {
    const t = seedPassportCvc(ctx);
    setTimeout(() => cvcDev.enter("123"), beat(ctx.pace, 2000));
    setTimeout(() => useChat.getState().answer(t, "pp-cvc", "done"), beat(ctx.pace, 3400));
  },
  "cvc-done": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done");
    ctx.seed(SCENARIOS["passport-done"]());
  },
  "cvc-paying": (ctx) => {
    seedPassportCvc(ctx);
    setTimeout(() => paySourceDev.set({ phase: "busy" }), beat(ctx.pace, 1600));
  },
  "cvc-problem": (ctx) => {
    seedPassportCvc(ctx);
    setTimeout(() => paySourceDev.set({ problem: "That didn’t go through. Type the code again to pay." }), beat(ctx.pace, 1600));
  },
  "cvc-refused": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done", ["refused"]);
  },
  "cvc-handed": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done", ["handed"]);
  },
  "cvc-failed": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done", ["failed"]);
  },
  "cvc-expired": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "expired");
  },
  "cvc-stopped": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done", ["stopped"]);
  },
  "cvc-checkout": (ctx) => {
    seedPassportCvc(ctx);
    setTimeout(() => paySourceDev.set({ checkout: true }), beat(ctx.pace, 1600));
  },
  "cvc-submitted": (ctx) => {
    const t = seedPassportCvc(ctx);
    answered(t, "pp-cvc", "done", ["submitted"]);
  },

  // ── a question with choices
  choice: ({ seed }) => {
    seed({ ...SCENARIOS.dinner(), prompt: DINNER_PROMPT });
  },
  "choice-picked": ({ seed }) => {
    const t = seed({ ...SCENARIOS.dinner(), prompt: DINNER_PROMPT });
    answered(t, "dinner-pick", "done", ["thai"]);
    seed(SCENARIOS["dinner-picked"]());
  },
  "choice-typed": ({ seed }) => {
    const t = seed({ ...SCENARIOS.dinner(), prompt: DINNER_PROMPT });
    answered(t, "dinner-pick", "yourself");
    seed(SCENARIOS["dinner-typed"]());
  },
  "choice-long": ({ seed }) => {
    seed(SCENARIOS["dinner-long"]());
  },
  "choice-long-picked": ({ seed }) => {
    const t = seed(SCENARIOS["dinner-long"]());
    answered(t, "dinner-long", "done", ["warm"]);
  },
  "choice-long-multi": ({ seed }) => {
    seed(SCENARIOS["dinner-long-multi"]());
  },
  // the labels a chip has to hold (mock CHOICE_CASES), waiting, answered as a reload shows it (-picked), and answered by a real tap (-tapped)
  ...choiceCaseStates(),
  "choice-multi": ({ seed }) => {
    seed(SCENARIOS["dinner-avoid"]());
  },
  "choice-multi-toggled": ({ seed, pace }) => {
    seed(SCENARIOS["dinner-avoid"]());
    // two toggled, Done not pressed yet
    setTimeout(() => choiceDev.toggle(["shellfish", "peanuts"]), beat(pace, 1600));
  },
  "choice-multi-picked": ({ seed }) => {
    const t = seed(SCENARIOS["dinner-avoid"]());
    answered(t, "dinner-avoid", "done", ["shellfish", "peanuts"]);
    const next = SCENARIOS["dinner-avoid"]().continues?.["dinner-avoid"]?.("done", ["shellfish", "peanuts"]);
    if (next) seed(next);
  },
  // live: typed, sent, the chips arrive (40 ms apart), then a tap a beat later
  "autoplay-dinner": ({ send }) => {
    send(DINNER_PROMPT);
    whenShown(waiting("dinner-pick"), 2400, () => choiceDev.pick(["thai"]));
  },
  "autoplay-choice": ({ seed, pace }) => {
    seed({ ...SCENARIOS.dinner(), prompt: DINNER_PROMPT });
    setTimeout(() => choiceDev.pick(["thai"]), beat(pace, 1600));
  },
  "autoplay-choice-multi": ({ seed, pace }) => {
    seed(SCENARIOS["dinner-avoid"]());
    setTimeout(() => choiceDev.pick(["shellfish", "peanuts"]), beat(pace, 1600));
  },

  // ── a file or a photo
  file: ({ seed }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
  },
  "file-chosen": ({ seed, pace }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.choose(SAMPLE_PHOTO), beat(pace, 1600));
  },
  "file-chosen-pdf": ({ seed, pace }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.choose(SAMPLE_PDF), beat(pace, 1600));
  },
  "autoplay-file": ({ seed, pace }) => {
    const t = seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.choose(SAMPLE_PHOTO), beat(pace, 2000));
    setTimeout(() => useChat.getState().answer(t, "pp-photo", "done", [SAMPLE_PHOTO.name]), beat(pace, 3600));
  },
  "file-done": (ctx) => {
    seedPassportCard(ctx);
  },
  "file-failed": ({ seed, pace }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.fail(), beat(pace, 1600));
  },
  "file-declined": ({ seed }) => {
    const t = seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    answered(t, "pp-photo", "declined");
  },
  // the real system picker, opened by the card's own handler (pick a photo by hand from there)
  "autoplay-file-photo": ({ seed, pace }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.open("photo"), beat(pace, 1600));
  },
  "autoplay-file-pdf": ({ seed, pace }) => {
    seed({ ...SCENARIOS.passport(), prompt: PASSPORT_PROMPT });
    setTimeout(() => fileDev.open("file"), beat(pace, 1600));
  },

  // ── approvals that aren't money
  "approve-send": (ctx) => void APPROVALS.send(ctx),
  "approve-calendar": (ctx) => void APPROVALS.calendar(ctx),
  "approve-share": (ctx) => void APPROVALS.share(ctx),
  "approve-delete": (ctx) => void APPROVALS.delete(ctx),
  "approve-delete-hold": (ctx) => {
    APPROVALS.delete(ctx);
    // held, and kept at 60%: a still of the fill
    setTimeout(() => holdDev.hold(0.6), beat(ctx.pace, 1600));
  },
  "approve-other": (ctx) => void APPROVALS.other(ctx),
  "approve-send-done": approvalDone("send", "approved"),
  "approve-calendar-done": approvalDone("calendar", "approved"),
  "approve-share-done": approvalDone("share", "approved"),
  "approve-delete-done": approvalDone("delete", "approved"),
  "approve-other-done": approvalDone("other", "approved"),
  "approve-other-errand": approvalDone("other", "approved", true),
  // the yes through the store, as a tap does: the receipt holds Undo for the window, then Sylo goes on
  "approve-other-undo": (ctx) => {
    const t = APPROVALS.other(ctx);
    setTimeout(() => useChat.getState().decide(t, "approved"), beat(ctx.pace, 1600));
  },
  "approve-declined": approvalDone("send", "declined"),
  "autoplay-approve-delete": (ctx) => {
    APPROVALS.delete(ctx);
    // the hold, through the button's own press path: the fill sweeps 800 ms, `heavy`, the receipt
    setTimeout(() => holdDev.hold(), beat(ctx.pace, 1800));
  },
  // the errand as you'd start it: typed, sent, the ledger, the words, the card arriving (it waits)
  "autoplay-approve-send": ({ send }) => send(SLACK_PROMPT),
  "autoplay-approve-calendar": ({ send }) => send(DENTIST_PROMPT),
  "autoplay-approve-share": ({ send }) => send(SHARE_PROMPT),
  "autoplay-approve-other": (ctx) => {
    const t = APPROVALS.other(ctx);
    setTimeout(() => useChat.getState().decide(t, "approved", { forErrand: true }), beat(ctx.pace, 1800));
  },

  // ── flows, as you'd live them: typed, sent, each card answered a beat after it lands
  "autoplay-hydro": ({ send }) => {
    send(HYDRO_PROMPT);
    whenShown(waiting("hydro-signin"), 2400, (t) => useChat.getState().answer(t.id, "hydro-signin", "done", ["saved"]));
    whenShown(waiting("hydro-otp"), 2000, () => otpDev.enter("428913"));
  },
  "autoplay-passport": ({ send }) => {
    send(PASSPORT_PROMPT);
    whenShown(waiting("pp-photo"), 2000, () => {
      fileDev.choose(SAMPLE_PHOTO);
      setTimeout(() => {
        const t = [...useChat.getState().items].reverse().find((it): it is AssistantItem => it.kind === "assistant" && waiting("pp-photo")(it));
        if (t) useChat.getState().answer(t.id, "pp-photo", "done", [SAMPLE_PHOTO.name]);
      }, 1600);
    });
    whenShown(waiting("pp-card"), 2000, (t) => {
      cardPickDev.pick("visa-4242");
      setTimeout(() => useChat.getState().answer(t.id, "pp-card", "done", ["visa-4242"]), 1400);
    });
  },
  "autoplay-passport-pay": (ctx) => {
    DEV["autoplay-passport"](ctx);
    // on through the money card (the slide, Face ID mocked by the dev hand), then the security code
    whenShown(asking("pp-pay"), 2600, () => slideDev.run("success"));
    whenShown(waiting("pp-cvc"), 2000, (t) => {
      cvcDev.enter("123");
      setTimeout(() => useChat.getState().answer(t.id, "pp-cvc", "done"), 1400);
    });
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=otp", label: "C · code: waiting" },
  { href: "/chat?state=otp-typed", label: "C · code: three digits in" },
  { href: "/chat?state=otp-checking", label: "C · code: checking (busy)" },
  { href: "/chat?state=otp-wrong", label: "C · code: 000000 refused" },
  { href: "/chat?state=otp-keyboard", label: "C · code: the keyboard up (the wells stay in view)" },
  { href: "/chat?state=otp-expired", label: "C · code: ran out (Get a new code)" },
  { href: "/chat?state=otp-again", label: "C · code: you asked for a new one" },
  { href: "/chat?autoplay=otp-expire", label: "C · code: autoplay, runs out by its timer, then Get a new code" },
  { href: "/chat?state=otp-done", label: "C · code: sent, the bill" },
  { href: "/chat?autoplay=otp", label: "C · code: autoplay (typed, right, Sylo goes on)" },
  { href: "/chat?state=signin", label: "C · sign-in: your saved login" },
  { href: "/chat?state=signin-live", label: "C · sign-in: saved login, live browser (Sign in yourself)" },
  { href: "/chat?state=signin-none", label: "C · sign-in: none saved (Save a login)" },
  { href: "/chat?state=signin-save", label: "C · sign-in: saving a login, filled" },
  { href: "/chat?state=signin-keyboard", label: "C · sign-in: saving a login, the keyboard up" },
  { href: "/chat?state=signin-saved", label: "C · sign-in: saved and signed in" },
  { href: "/chat?state=signin-done", label: "C · sign-in: signed in with the saved login" },
  { href: "/chat?state=signin-yourself", label: "C · sign-in: you signed in yourself" },
  { href: "/chat?state=signin-declined", label: "C · sign-in: not now" },
  { href: "/chat?state=signin-several", label: "C · sign-in: two saved logins (pick one)" },
  { href: "/chat?state=signin-other", label: "C · sign-in: a different login, typed here" },
  { href: "/chat?state=signin-keep", label: "C · sign-in: Keep this login in your Sylo?" },
  { href: "/chat?state=signin-typed", label: "C · sign-in: signed in with a typed login, not kept" },
  { href: "/chat?state=signin-code", label: "C · sign-in: a code field" },
  { href: "/chat?state=signin-code-typed", label: "C · sign-in: a code field, typed" },
  { href: "/chat?state=signin-checking", label: "C · sign-in: Face ID up for the saved login" },
  { href: "/chat?state=signin-passcode", label: "C · sign-in: no saved login on a passcode phone" },
  { href: "/chat?state=signin-problem", label: "C · sign-in: a tap that couldn't go" },
  { href: "/chat?state=signin-seed", label: "C · sign-in: a code field, your authenticator code" },
  { href: "/chat?state=signin-mail", label: "C · sign-in: a code field, Fill the emailed code" },
  { href: "/chat?state=signin-mail-looking", label: "C · sign-in: looking in your mail for the code" },
  { href: "/chat?state=signin-mail-none", label: "C · sign-in: no code in your mail yet" },
  { href: "/chat?state=signin-parts", label: "C · sign-in: a code over six boxes, typed" },
  { href: "/chat?state=signin-allow", label: "C · sign-in: Also use this login on another page of the site?" },
  { href: "/chat?state=signin-allow-code", label: "C · sign-in: Also use this authenticator code on another page?" },
  { href: "/chat?state=signin-allow-site", label: "C · sign-in: Use your torontohydro.com login on another page of the site? (asked once)" },
  { href: "/chat?autoplay=signin", label: "C · sign-in: autoplay (Use saved login, the receipt, the code)" },
  { href: "/chat?autoplay=signin-yourself", label: "C · sign-in: autoplay, Sign in yourself in the live view, hand back" },
  { href: "/chat?state=card-pick", label: "C · card: which card pays" },
  { href: "/chat?state=card-selected", label: "C · card: Visa chosen" },
  { href: "/chat?state=card-picked", label: "C · card: paying with Visa, the money card" },
  { href: "/chat?state=card-declined", label: "C · card: not now" },
  { href: "/chat?state=card-stopped", label: "C · card: paying stopped" },
  { href: "/chat?state=card-no-check", label: "C · card: no card on a phone with no check" },
  { href: "/chat?state=card-processor", label: "C · card: a site not paid from the Vault yet" },
  { href: "/chat?state=card-unavailable", label: "C · card: cards can't be used here" },
  { href: "/chat?state=card-problem", label: "C · card: a tap that couldn't go" },
  { href: "/chat?state=card-ended", label: "C · card: the payment ended" },
  { href: "/chat?state=card-elsewhere", label: "C · card: answered on another device" },
  { href: "/chat?state=card-checkout", label: "C · card: the checkout's total, unchecked" },
  { href: "/chat?state=card-again", label: "C · card: the checkout asked once more" },
  { href: "/chat?autoplay=card", label: "C · card: autoplay (chosen, used, the money card)" },
  { href: "/chat?state=cvc", label: "C · security code: waiting" },
  { href: "/chat?state=cvc-typed", label: "C · security code: typed (masked)" },
  { href: "/chat?state=cvc-keyboard", label: "C · security code: the keyboard up" },
  { href: "/chat?state=cvc-done", label: "C · security code: used, then erased" },
  { href: "/chat?state=cvc-paying", label: "C · security code: Face ID, then the site" },
  { href: "/chat?state=cvc-problem", label: "C · security code: a tap that couldn't go" },
  { href: "/chat?state=cvc-refused", label: "C · security code: the site didn't take the card" },
  { href: "/chat?state=cvc-handed", label: "C · security code: nothing paid, take over" },
  { href: "/chat?state=cvc-failed", label: "C · security code: it may have gone through" },
  { href: "/chat?state=cvc-expired", label: "C · security code: ran out" },
  { href: "/chat?state=cvc-stopped", label: "C · security code: paying stopped" },
  { href: "/chat?state=cvc-checkout", label: "C · security code: the checkout's total, unchecked" },
  { href: "/chat?state=cvc-submitted", label: "C · security code: sent, the shop charges it" },
  { href: "/chat?autoplay=cvc", label: "C · security code: autoplay (typed, used, done)" },
  { href: "/chat?state=choice", label: "C · choice: four chips" },
  { href: "/chat?state=choice-picked", label: "C · choice: you chose Thai" },
  { href: "/chat?state=choice-typed", label: "C · choice: answered in your own words" },
  { href: "/chat?state=choice-long", label: "C · choice: long labels wrap" },
  { href: "/chat?state=choice-long-picked", label: "C · choice: a long label chosen" },
  { href: "/chat?state=choice-long-multi", label: "C · choice: several, long labels" },
  { href: "/chat?state=choice-long-tapped", label: "C · choice: a long label, tapped" },
  { href: "/chat?state=choice-short", label: "C · choice: three short words" },
  { href: "/chat?state=choice-very-long", label: "C · choice: a 250-character label" },
  { href: "/chat?state=choice-very-long-tapped", label: "C · choice: a 250-character label, tapped" },
  { href: "/chat?state=choice-nine", label: "C · choice: nine chips" },
  { href: "/chat?state=choice-unbreakable", label: "C · choice: words with no space to break at" },
  { href: "/chat?state=choice-detail", label: "C · choice: labels with a detail" },
  { href: "/chat?state=choice-detail-tapped", label: "C · choice: a label with a detail, tapped" },
  { href: "/chat?state=choice-multi", label: "C · choice: several (multi)" },
  { href: "/chat?state=choice-multi-toggled", label: "C · choice: two toggled, Done ready" },
  { href: "/chat?state=choice-multi-picked", label: "C · choice: several chosen" },
  { href: "/chat?autoplay=choice", label: "C · choice: autoplay (a tap, Sylo goes on)" },
  { href: "/chat?autoplay=dinner", label: "C · choice: autoplay, live (typed, the chips arrive, a tap)" },
  { href: "/chat?state=file", label: "C · file: waiting" },
  { href: "/chat?state=file-chosen", label: "C · file: a photo chosen" },
  { href: "/chat?state=file-chosen-pdf", label: "C · file: a PDF chosen" },
  { href: "/chat?state=file-done", label: "C · file: shared, the card picker" },
  { href: "/chat?state=file-failed", label: "C · file: the picker didn’t open (the fix, where it broke)" },
  { href: "/chat?state=file-declined", label: "C · file: not now" },
  { href: "/chat?autoplay=file", label: "C · file: autoplay (chosen, shared, the card picker)" },
  { href: "/chat?autoplay=file-photo", label: "C · file: the real photo picker" },
  { href: "/chat?state=approve-send", label: "C · approval: post in #design (send)" },
  { href: "/chat?state=approve-calendar", label: "C · approval: move your cleaning (calendar)" },
  { href: "/chat?state=approve-share", label: "C · approval: share your flight (share)" },
  { href: "/chat?state=approve-delete", label: "C · approval: delete 14 folders (hold)" },
  { href: "/chat?state=approve-delete-hold", label: "C · approval: the hold at 60%" },
  { href: "/chat?state=approve-other", label: "C · approval: unsubscribe (Allow for this errand)" },
  { href: "/chat?state=approve-send-done", label: "C · approval: posted" },
  { href: "/chat?state=approve-calendar-done", label: "C · approval: moved" },
  { href: "/chat?state=approve-share-done", label: "C · approval: shared" },
  { href: "/chat?state=approve-delete-done", label: "C · approval: deleted" },
  { href: "/chat?state=approve-other-done", label: "C · approval: unsubscribed (once)" },
  { href: "/chat?state=approve-other-errand", label: "C · approval: allowed for this errand" },
  { href: "/chat?state=approve-other-undo", label: "C · approval: a yes, with Undo for 6 s before Sylo acts" },
  { href: "/chat?state=approve-declined", label: "C · approval: not now" },
  { href: "/chat?autoplay=approve-calendar", label: "C · approval: autoplay, the card arrives" },
  { href: "/chat?autoplay=approve-delete", label: "C · approval: autoplay, the hold" },
  { href: "/chat?autoplay=approve-other", label: "C · approval: autoplay, for this errand" },
  { href: "/chat?autoplay=hydro", label: "C · flow: hydro (sign-in, code, the bill)" },
  { href: "/chat?autoplay=passport", label: "C · flow: passport (file, card, up to the money card)" },
  { href: "/chat?autoplay=passport-pay", label: "C · flow: passport, paid (slide, security code, done)" },
];
