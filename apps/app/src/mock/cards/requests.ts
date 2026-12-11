/**
 * Card scenarios (builder C): what Sylo needs from you, and the approvals that aren't money. Each
 * errand asks on its own card; once you answer, Sylo goes on in a new turn (Scenario.continues).
 *
 *   hydro      "Get last month’s bill from Toronto Hydro": your saved login (sign-in) → the code
 *              they text you (code) → the bill. A new code on "Send a new code"
 *   passport   "Renew Maya’s passport": a photo of her passport page (file) → which card pays (card)
 *              → the money yes (ApprovalCard: slide, Face ID) → the card's security code (cvc) → done
 *   dinner     "Order dinner for tonight": what you're in the mood for (choice: four chips)
 *   slack · dentist · share · dropbox · unsubscribe   one approval of each kind that isn't money:
 *              send, calendar, share, delete (a hold) and other (with "Allow for this errand")
 *
 *   ROUTES      which typed message starts which errand (the brief's triggers: they don't collide)
 *   SCENARIOS   named builders the dev states seed and play (features/chat/dev/requests.ts)
 *
 * - Facts only, from the mock world (Mepedia, Things): the Annex, Pearson, Arbour Studio, Maya's
 *   renewal, Sam and shellfish, Bloor Dental's open Thursday at 10.
 * - Secrets never ride here: a code, a password or a security code is typed into its card and goes
 *   where it's used; the continuation only hears the outcome ("done") and, for a choice, a card or a
 *   file, what was picked (ids and names).
 * - Accounts show masked (`y···@outlook.com`); cards show brand and last four.
 */
import { clock } from "@/features/things/time";
import { HYDRO_ACCOUNT, VAULT_CARDS } from "@/features/vault/samples";
import { savedLogin, vaultCards } from "@/features/vault/store";

import { ev, steps, stream } from "../build";
import type { ApprovalRequest, Scenario, SiteRef, TimedEvent } from "../events";
import { CHOICE_CASES, DINNER_AVOID_OPTIONS, dinnerLongOptions, MOOD } from "./choice-questions";
import type { CardRoute } from "./route";
import type { ChoiceRequest, LiveBrowser } from "./types";

const done = (at: number): TimedEvent => ev(at, { type: "turn.completed" });
const started = (trigger: "message" | "answer" = "answer"): TimedEvent => ev(0, { type: "turn.started", trigger });

/** Sylo's words, then the turn ends (a continuation that only says what happened). */
function words(id: string, text: string, seed: number, prompt?: string): Scenario {
  const s = stream(300, text, seed);
  return { id, prompt, events: [started(prompt ? "message" : "answer"), ...s.events, done(s.end + 200)] };
}

// ───────────────────────────────────────── hydro: sign in → the code → the bill

export const HYDRO_PROMPT = "Get last month’s bill from Toronto Hydro.";
const HYDRO: SiteRef = { domain: "torontohydro.com" };

// the Vault's one sample set (features/vault/samples.ts): Settings → Wallet and Logins show the same login and cards
export { HYDRO_ACCOUNT };

/**
 * `live`: Sylo works in its live browser (the session follows Sylo from turn to turn, and the sign-in
 * card offers "Sign in yourself": the wheel of that browser). Without it, the same errand, unseen.
 */
const HYDRO_SESSION = "hydro-web";
const hydroPage = (url: string, title: string): LiveBrowser => ({ id: HYDRO_SESSION, site: HYDRO, url, title });

/** Browser actions in step with a ledger step's sub-actions (steps() spaces them evenly). */
function acting(start: number, ms: number, actions: { action: string; url?: string; title?: string }[]): TimedEvent[] {
  return actions.map((a, i) => ev(start + Math.round(((i + 1) * ms) / (actions.length + 1)), { type: "browser.action", ...a }));
}

export function hydroScenario(prompt = HYDRO_PROMPT, { saved = true, live = false }: { saved?: boolean; live?: boolean } = {}): Scenario {
  const visit = [
    { action: "Opened torontohydro.com", url: "torontohydro.com", title: "Toronto Hydro" },
    { action: "Clicked “My account”", url: "torontohydro.com/sign-in", title: "Sign in · Toronto Hydro" },
  ];
  const ledger = steps(1200, [
    { id: "mail", label: "Finding Toronto Hydro in your email", kind: "search", actions: ["Account ending 0187", "A new bill on Oct 3"], ms: 2600 },
    { id: "site", label: "Opening your account on torontohydro.com", kind: "browser", site: HYDRO, actions: visit.map((v) => v.action), ms: 3400 },
  ]);
  const browserAt = 1200 + 2600 + 180;
  const text = stream(
    ledger.end + 300,
    saved
      ? "Toronto Hydro keeps your bills behind its sign-in. You have a login saved for it."
      : "Toronto Hydro keeps your bills behind its sign-in, and you don’t have a login saved for it yet.",
    21,
  );
  return {
    id: "hydro",
    prompt,
    events: [
      started("message"),
      ...ledger.events,
      ...(live
        ? [ev(browserAt + 60, { type: "browser.opened", browser: hydroPage("torontohydro.com", "Toronto Hydro") }), ...acting(browserAt, 3400, visit)]
        : []),
      ...text.events,
      ev(text.end + 250, {
        type: "request",
        request: { id: "hydro-signin", kind: "signin", site: HYDRO, purpose: "get your September bill", saved: saved ? savedLogin(HYDRO.domain) : undefined },
      }),
      done(text.end + 400),
    ],
    continues: {
      // signed in yourself in the live browser: you did the site's check too, so straight to the bill
      "hydro-signin": (outcome) => (outcome === "done" ? hydroCode(false, 1, live) : outcome === "yourself" ? hydroBill(live, "account") : hydroStopped(live)),
    },
  };
}

/** Signed in; the site texts you a code (`again`: you asked for a new one; `expiresIn`: how long it works). */
export function hydroCode(again = false, round = 1, live = false, expiresIn = 10 * 60_000): Scenario {
  const id = round > 1 ? `hydro-otp-${round}` : "hydro-otp";
  const acts = again
    ? [{ action: "Clicked “Send a new code”" }]
    : [{ action: "Filled in your saved login" }, { action: "Clicked “Sign in”", url: "torontohydro.com/verify", title: "Verify it’s you · Toronto Hydro" }];
  const stepMs = again ? 2600 : 3200;
  const ledger = steps(300, [
    again
      ? { id: "resend", label: "Asking torontohydro.com for a new code", kind: "browser", site: HYDRO, actions: acts.map((a) => a.action), ms: stepMs }
      : { id: "signin", label: "Signing in to torontohydro.com", kind: "browser", site: HYDRO, actions: acts.map((a) => a.action), ms: stepMs },
  ]);
  const text = stream(
    ledger.end + 300,
    again ? "A new code is on its way to your phone ending 42." : "Toronto Hydro texted a code to your phone ending 42 to check it’s you.",
    23 + round,
  );
  return {
    id: again ? "hydro-code-again" : "hydro-code",
    events: [
      started(),
      // the same browser, going on in this turn (the earlier card keeps its record)
      ...(live
        ? [ev(120, { type: "browser.opened", browser: hydroPage("torontohydro.com/sign-in", "Sign in · Toronto Hydro") }), ...acting(300, stepMs, acts)]
        : []),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "request", request: { id, kind: "otp", site: HYDRO, sentTo: "your phone ending 42", channel: "sms", length: 6, expiresIn } }),
      done(text.end + 400),
    ],
    continues: {
      [id]: (outcome) =>
        outcome === "done" ? hydroBill(live) : outcome === "again" ? hydroCode(true, round + 1, live) : outcome === "declined" ? hydroStopped(live) : null,
    },
  };
}

/** `from`: where Sylo picks the browser up (after the code, the check page; after you signed in yourself, your account). */
export function hydroBill(live = false, from: "verify" | "account" = "verify"): Scenario {
  const acts = [
    { action: "Clicked “Bills and payments”", url: "torontohydro.com/bills", title: "Bills and payments · Toronto Hydro" },
    { action: "Read September 2026" },
  ];
  const start =
    from === "account"
      ? hydroPage("torontohydro.com/account", "Account · Toronto Hydro")
      : hydroPage("torontohydro.com/verify", "Verify it’s you · Toronto Hydro");
  const ledger = steps(300, [
    { id: "bill", label: "Reading your bill on torontohydro.com", kind: "browser", site: HYDRO, actions: acts.map((a) => a.action), ms: 3000 },
  ]);
  const text = stream(ledger.end + 300, "Your September bill is **$84.12**, due **Oct 21**. That’s $9.40 less than August.", 27);
  return {
    id: "hydro-bill",
    events: [
      started(),
      ...(live
        ? [
            ev(120, { type: "browser.opened", browser: start }),
            ...acting(300, 3000, acts),
            // done with the site: the browser closes as the words start
            ev(ledger.end, { type: "browser.closed" }),
          ]
        : []),
      ...ledger.events,
      ...text.events,
      done(text.end + 200),
    ],
  };
}

function hydroStopped(live = false): Scenario {
  const s = words("hydro-stopped", "Okay, I didn’t sign in. Your bills are on torontohydro.com under Bills and payments whenever you want them.", 29);
  // the browser closes where it waited (the first turn keeps the record of the visit)
  return live ? { ...s, events: [s.events[0], ev(120, { type: "browser.closed", id: HYDRO_SESSION }), ...s.events.slice(1)] } : s;
}

// ───────────────────────────────────────── passport: a photo → a card → the money yes → its security code

export const PASSPORT_PROMPT = "Renew Maya’s passport.";
const CANADA: SiteRef = { domain: "canada.ca" };

/** Your Vault's cards, as anyone but you sees them (brand and last four, never the number): the Vault's samples. */
export { VAULT_CARDS };

/** The card you picked, from your Vault as it is now (the sample, if it's since been removed: the errand goes on with your pick). */
const pickedCard = (id?: string) => vaultCards().find((c) => c.id === id) ?? VAULT_CARDS.find((c) => c.id === id) ?? VAULT_CARDS[0];
const FEE = { minor: 5700, currency: "CAD", display: "$57.00" };

export function passportScenario(prompt = PASSPORT_PROMPT): Scenario {
  const ledger = steps(1200, [
    { id: "maya", label: "Reading Maya’s page", kind: "memory", actions: ["Passport expires Dec 2", "Under 16: a child’s renewal"], ms: 2600 },
    {
      id: "form",
      label: "Filling in the renewal on canada.ca",
      kind: "browser",
      site: CANADA,
      actions: ["Opened canada.ca", "Chose “Renew a child’s passport”", "Filled in Maya’s details"],
      ms: 4600,
    },
  ]);
  const text = stream(ledger.end + 300, "The form is filled in from Maya’s page. canada.ca also wants the photo page of her current passport.", 31);
  return {
    id: "passport",
    prompt,
    events: [
      started("message"),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, {
        type: "request",
        request: {
          id: "pp-photo",
          kind: "file",
          site: CANADA,
          what: "a photo of Maya’s passport photo page",
          why: "canada.ca asks for it with the renewal form.",
          accept: ["photo", "pdf"],
        },
      }),
      done(text.end + 400),
    ],
    continues: { "pp-photo": (outcome) => (outcome === "done" ? passportCard() : outcome === "declined" ? passportStopped() : null) },
  };
}

export function passportCard(): Scenario {
  const ledger = steps(300, [
    { id: "upload", label: "Adding the photo on canada.ca", kind: "browser", site: CANADA, actions: ["Uploaded the photo page", "Read Fees"], ms: 3000 },
  ]);
  const text = stream(ledger.end + 300, "The photo is on the form. The last step is the **$57.00** renewal fee.", 33);
  return {
    id: "passport-card",
    events: [
      started(),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, {
        type: "request",
        request: { id: "pp-card", kind: "card", site: CANADA, purpose: "pay the renewal fee", amount: { display: FEE.display }, cards: vaultCards() },
      }),
      done(text.end + 400),
    ],
    continues: { "pp-card": (outcome, picked) => (outcome === "done" ? passportPay(picked?.[0]) : outcome === "declined" ? passportStopped() : null) },
  };
}

/** The money yes, on the existing ApprovalCard (slide, then Face ID), showing the card you picked. */
export function passportApproval(cardId?: string): ApprovalRequest {
  const card = pickedCard(cardId);
  return {
    id: "pp-pay",
    kind: "money",
    ask: "pay Maya’s renewal fee",
    title: `Pay ${FEE.display} for Maya’s passport renewal`,
    amount: FEE,
    subject: "Child passport renewal",
    site: CANADA,
    rows: [
      { label: "For", value: "Maya’s passport renewal" },
      { label: "Fee", value: `${FEE.display} CAD` },
      // why the demo note, not the Vault line: nothing is charged in this build (as BOOK_APPROVAL)
      { label: "Card", value: `${card.brand} ···· ${card.last4}`, note: "Demo card: nothing is charged in this build." },
    ],
    // a yes holds for half an hour from the ask (a time people say, never a countdown)
    holdsUntil: clock(Date.now() + 30 * 60_000),
    action: `Slide to pay ${FEE.display}`,
    receipt: { approved: `Demo: nothing was paid · Maya’s renewal · ${FEE.display}`, declined: "You said not now. Nothing was paid." },
  };
}

export function passportPay(cardId?: string): Scenario {
  const card = pickedCard(cardId);
  const ledger = steps(300, [
    {
      id: "checkout",
      label: "Getting the payment ready on canada.ca",
      kind: "browser",
      site: CANADA,
      actions: [`Chose ${card.brand} ···· ${card.last4}`, `Total ${FEE.display}`],
      ms: 2800,
    },
  ]);
  return {
    id: "passport-pay",
    events: [started(), ...ledger.events, ev(ledger.end + 120, { type: "approval.requested", approval: passportApproval(card.id) }), done(ledger.end + 260)],
    continues: { "pp-pay": (outcome) => (outcome === "approved" ? passportCvc(card.id) : passportStopped(true)) },
  };
}

export function passportCvc(cardId?: string): Scenario {
  const card = pickedCard(cardId);
  const ledger = steps(300, [
    {
      id: "pay",
      label: "Paying on canada.ca",
      kind: "browser",
      site: CANADA,
      actions: [`Filled in ${card.brand} ···· ${card.last4} from your Vault`, "Asked for the security code"],
      ms: 3000,
    },
  ]);
  const text = stream(ledger.end + 300, "canada.ca wants the card’s security code before it takes the payment.", 35);
  return {
    id: "passport-cvc",
    events: [
      started(),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "request", request: { id: "pp-cvc", kind: "cvc", site: CANADA, card, purpose: `finish paying ${FEE.display} on canada.ca` } }),
      done(text.end + 400),
    ],
    continues: { "pp-cvc": (outcome) => (outcome === "done" ? passportDone() : outcome === "declined" ? passportStopped(true) : null) },
  };
}

export function passportDone(): Scenario {
  const ledger = steps(300, [
    {
      id: "submit",
      label: "Submitting the renewal on canada.ca",
      kind: "browser",
      site: CANADA,
      actions: ["Clicked “Submit”", "Read the confirmation"],
      ms: 3000,
    },
  ]);
  // the honest line the money card keeps too: this build moves no money and sends nothing
  const text = stream(
    ledger.end + 300,
    "Submitted. Maya’s renewal is in; canada.ca says 10 business days.\n\nDemo: nothing went to canada.ca and nothing was paid.",
    37,
  );
  return { id: "passport-done", events: [started(), ...ledger.events, ...text.events, done(text.end + 200)] };
}

function passportStopped(paying = false): Scenario {
  return words(
    "passport-stopped",
    paying ? "Okay, I stopped before paying. Nothing was submitted, and the form waits on canada.ca." : "Okay, I stopped there. Nothing was submitted.",
    39,
  );
}

// ───────────────────────────────────────── dinner: a question with real answers (typing stays open)

export const DINNER_PROMPT = "Order dinner for tonight.";

export { CHOICE_CASES };

export function dinnerScenario(prompt = DINNER_PROMPT): Scenario {
  const ledger = steps(1200, [
    { id: "notes", label: "Checking your facts on food", kind: "memory", actions: ["Sam doesn’t eat shellfish", "Home in the Annex"], ms: 2600 },
    { id: "near", label: "Finding places that deliver to the Annex", kind: "search", actions: ["14 open now", "9 can be there by 7:30"], ms: 3000 },
  ]);
  const text = stream(ledger.end + 300, "Nine places can be at your door by 7:30, and none of them leans on shellfish.", 41);
  return {
    id: "dinner",
    prompt,
    events: [started("message"), ...ledger.events, ...text.events, ev(text.end + 250, { type: "request", request: MOOD }), done(text.end + 400)],
    // typed in your own words instead (`yourself`): your message gets its own reply
    continues: { "dinner-pick": (outcome, picked) => (outcome === "done" ? dinnerPicked(picked?.[0]) : null) },
  };
}

const PICKS: Record<string, { label: string; words: string }> = {
  thai: {
    label: "Thai",
    words: "Thai it is. **Green curry and pad see ew** from a place on Bloor can be at your door by 7:20 for **$46**, nothing with shellfish.",
  },
  pizza: { label: "pizza", words: "Pizza it is. **A margherita and a mushroom pie** from a spot on Harbord can be there by 7:05 for **$38**." },
  sushi: { label: "sushi", words: "Sushi it is. **Two salmon and tuna sets**, no shellfish for Sam, can be there by 7:30 for **$62**." },
  surprise: {
    label: "something new",
    words: "How about **Ethiopian**? A sampler for two from a place on Bloor can be there by 7:25 for **$44**, and nothing on it is shellfish.",
  },
};

export function dinnerPicked(pick = "thai"): Scenario {
  const p = PICKS[pick] ?? PICKS.thai;
  const ledger = steps(300, [
    { id: "menu", label: `Finding the best ${p.label} near you`, kind: "search", actions: ["Read 3 menus", "Checked delivery times"], ms: 2800 },
  ]);
  const text = stream(ledger.end + 300, `${p.words} Nothing is ordered until you say so.`, 43);
  return { id: "dinner-picked", events: [started(), ...ledger.events, ...text.events, done(text.end + 200)] };
}

/**
 * Dinner with long words on its chips (dev state): a model writes a label as long as a line, and a chip wraps it on every platform, never
 * cut at both edges. `multi` is the several-to-pick variant, whose chips also carry a check ring.
 */
export function dinnerLongScenario(multi = false): Scenario {
  const text = stream(300, "Two to pick from. Tap whichever appeals.", 45);
  const ask: ChoiceRequest = {
    id: "dinner-long",
    kind: "choice",
    question: "What sounds good tonight?",
    ...(multi ? { multi: true } : {}),
    options: dinnerLongOptions(multi),
  };
  return {
    id: "dinner-long",
    prompt: "Give me two dinner options as buttons I can tap.",
    events: [started("message"), ...text.events, ev(text.end + 250, { type: "request", request: ask }), done(text.end + 400)],
  };
}

/** A choice question at one of CHOICE_CASES (dev state); `multi` is the several-to-pick variant. */
export function choiceCaseScenario(name: keyof typeof CHOICE_CASES, multi = false): Scenario {
  const id = `choice-${name}`;
  const text = stream(300, "Tap whichever appeals.", 45);
  const ask: ChoiceRequest = {
    id,
    kind: "choice",
    question: "What sounds good tonight?",
    ...(multi ? { multi: true } : {}),
    options: CHOICE_CASES[name] ?? [],
  };
  return {
    id,
    prompt: "Give me some dinner options as buttons I can tap.",
    events: [started("message"), ...text.events, ev(text.end + 250, { type: "request", request: ask }), done(text.end + 400)],
  };
}

/** The `multi` variant (dev state): chips toggle, and Done answers with all of them. */
export function dinnerAvoidScenario(): Scenario {
  const text = stream(300, "Before I order: is there anything I should keep off it?", 45);
  const ask: ChoiceRequest = {
    id: "dinner-avoid",
    kind: "choice",
    question: "Anything to leave out?",
    multi: true,
    options: DINNER_AVOID_OPTIONS,
  };
  return {
    id: "dinner-avoid",
    prompt: "Order Thai for tonight.",
    events: [started("message"), ...text.events, ev(text.end + 250, { type: "request", request: ask }), done(text.end + 400)],
    continues: {
      "dinner-avoid": (outcome, picked) => {
        if (outcome !== "done") return null;
        const names = (picked ?? []).map((id) => ask.options.find((o) => o.id === id)?.label.toLowerCase()).filter(Boolean) as string[];
        const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : (names[0] ?? "nothing");
        return words("dinner-avoided", `Got it: no ${list}. I’ll show you the order before anything is placed.`, 47);
      },
    },
  };
}

/** You answered the question in your own words: the chips step back, and Sylo answers what you typed. */
export function dinnerTypedScenario(): Scenario {
  return words(
    "dinner-typed",
    "Noodles it is. **Dan dan noodles and a mild pad thai** from a place on Bloor can be there by 7:15 for **$41**. Nothing is ordered until you say so.",
    49,
    "Something with noodles, not too spicy.",
  );
}

// ───────────────────────────────────────── approvals that aren't money (ActionApprovalCard)

/** One approval errand: a short ledger, Sylo's words, the card; then words for each answer. */
function approvalErrand(o: {
  id: string;
  prompt: string;
  ledger: Parameters<typeof steps>[1];
  say: string;
  approval: ApprovalRequest;
  after: { approved: () => Scenario | null; errand?: () => Scenario | null; declined: () => Scenario | null };
  seed: number;
}): Scenario {
  const ledger = steps(1200, o.ledger);
  const text = stream(ledger.end + 300, o.say, o.seed);
  return {
    id: o.id,
    prompt: o.prompt,
    events: [
      started("message"),
      ...ledger.events,
      ...text.events,
      // the ask lands before the turn ends, so the hedgehog goes straight to its pose
      ev(text.end + 120, { type: "approval.requested", approval: o.approval }),
      done(text.end + 260),
    ],
    continues: {
      [o.approval.id]: (outcome) =>
        outcome === "errand" ? (o.after.errand ?? o.after.approved)() : outcome === "approved" ? o.after.approved() : o.after.declined(),
    },
  };
}

export const SLACK_PROMPT = "Tell the design channel I’ll be 10 minutes late.";
export const SLACK_APPROVAL: ApprovalRequest = {
  id: "slack-post",
  kind: "send",
  ask: "post in #design",
  title: "Post in #design",
  surface: "Slack · Arbour Studio",
  subject: "To the #design channel, as you.",
  detail: "Running about 10 minutes late for design review. Start without me and I’ll catch up as soon as I’m in.",
  // a late note only helps before review starts
  holdsUntil: "9:55 AM",
  action: "Post in #design",
  receipt: { approved: "Posted in #design", declined: "You said not now. Nothing was posted." },
};

export function slackScenario(prompt = SLACK_PROMPT): Scenario {
  return approvalErrand({
    id: "slack",
    prompt,
    ledger: [
      { id: "cal", label: "Checking your calendar", kind: "memory", actions: ["Design review at 10:00 AM"], ms: 2400 },
      { id: "write", label: "Writing to #design", kind: "think", ms: 2400 },
    ],
    say: "Here’s what I’d post in #design before review starts.",
    approval: SLACK_APPROVAL,
    after: {
      approved: () => words("slack-posted", "Posted. I’ll tell you if anyone replies before you’re in.", 51),
      declined: () => words("slack-kept", "Okay, nothing was posted.", 52),
    },
    seed: 53,
  });
}

export const DENTIST_PROMPT = "Move my dentist appointment to Thursday.";
export const DENTIST_APPROVAL: ApprovalRequest = {
  id: "dentist-move",
  kind: "calendar",
  ask: "move your cleaning to Thursday",
  title: "Move your cleaning to Thursday",
  surface: "Google Calendar · Personal",
  subject: "Your cleaning at Bloor Dental.",
  rows: [
    { label: "From", value: "Tue, Oct 6 · 3:30 PM" },
    { label: "To", value: "Thu, Oct 8 · 10:00 AM" },
    { label: "Where", value: "Bloor Dental" },
  ],
  detail:
    "Changes your booking on bloordental.ca from Tuesday at 3:30 PM to Thursday at 10:00 AM, and moves the event on your calendar to match. The reminder stays an hour before.",
  action: "Move to Thursday",
  receipt: { approved: "Moved to Thu, Oct 8 · 10:00 AM", declined: "You said not now. Nothing was changed." },
};

export function dentistScenario(prompt = DENTIST_PROMPT): Scenario {
  return approvalErrand({
    id: "dentist",
    prompt,
    ledger: [
      { id: "cal", label: "Finding your cleaning in your calendar", kind: "memory", actions: ["Bloor Dental · Tue, Oct 6, 3:30 PM"], ms: 2400 },
      {
        id: "slots",
        label: "Checking times on bloordental.ca",
        kind: "browser",
        site: { domain: "bloordental.ca" },
        actions: ["Opened bloordental.ca", "Read Thursday", "Thu 10:00 AM is open"],
        ms: 3600,
      },
    ],
    say: "Bloor Dental has Thursday at 10 AM open, and your calendar is free then.",
    approval: DENTIST_APPROVAL,
    after: {
      approved: () => words("dentist-moved", "Done. Bloor Dental has you Thursday at 10, and your calendar matches.", 55),
      declined: () => words("dentist-kept", "Okay, your cleaning stays on Tuesday at 3:30.", 56),
    },
    seed: 57,
  });
}

export const SHARE_PROMPT = "Share my flight details with Sam.";
export const SHARE_APPROVAL: ApprovalRequest = {
  id: "share-flight",
  kind: "share",
  ask: "share your flight details with Sam",
  title: "Share your flight with Sam",
  // by email, which Sylo can send with your yes: no app can send a text on its own on iOS, so a
  // share "in Messages" would have claimed what Sylo can't do (texts are drafts: mock/cards/phone)
  surface: "Gmail",
  subject: "By email to Sam, your partner. Only what’s below.",
  detail:
    "TAP 1331 · Toronto (YYZ) to Lisbon (LIS)\nMon, Oct 12 · leaves 9:05 AM, lands 9:35 PM\nNonstop · seat 14C\n\nNot shared: your booking reference, your passport and how you paid.",
  action: "Share with Sam",
  receipt: { approved: "Shared your flight details with Sam", declined: "You said not now. Nothing was shared." },
};

export function shareScenario(prompt = SHARE_PROMPT): Scenario {
  return approvalErrand({
    id: "share",
    prompt,
    ledger: [
      { id: "trip", label: "Reading your Lisbon trip", kind: "memory", actions: ["TAP 1331 · Mon, Oct 12", "Seat 14C"], ms: 2400 },
      { id: "pick", label: "Choosing what to share", kind: "think", ms: 2400 },
    ],
    say: "I’d email Sam the flight and its times, without your booking reference.",
    approval: SHARE_APPROVAL,
    after: {
      approved: () => words("share-sent", "Sam has it now.", 59),
      declined: () => words("share-kept", "Okay, I didn’t share anything.", 60),
    },
    seed: 61,
  });
}

export const DROPBOX_PROMPT = "Delete my old Dropbox backups.";
const BACKUPS = [
  ["MacBook Pro 2019", "4.2 GB"],
  ["MacBook Pro 2019 (2)", "4.1 GB"],
  ["iPhone 11 photos", "6.8 GB"],
  ["Studio files 2019", "2.9 GB"],
  ["Studio files 2020", "3.4 GB"],
  ["Old Desktop", "1.2 GB"],
  ["Wedding video exports", "5.6 GB"],
  ["iPad 2020", "1.9 GB"],
  ["Studio files 2021", "2.7 GB"],
  ["Downloads 2021", "0.9 GB"],
  ["MacBook Air 2021", "1.6 GB"],
  ["Tax scans 2019–2021", "0.4 GB"],
  ["Studio files 2022", "1.8 GB"],
  ["Phone backup 2022", "0.5 GB"],
];
export const BACKUP_CLEANUP_APPROVAL: ApprovalRequest = {
  id: "dropbox-delete",
  kind: "delete",
  ask: "delete 14 old backup folders",
  title: "Delete 14 backup folders",
  surface: "Dropbox",
  subject: "14 folders · 38 GB · none opened since 2023.",
  detail: BACKUPS.map(([name, size]) => `Backups/${name} · ${size}`).join("\n"),
  action: "Hold to delete",
  receipt: { approved: "Deleted 14 folders from Dropbox · 38 GB freed", declined: "You said not now. Nothing was deleted." },
};

export function dropboxScenario(prompt = DROPBOX_PROMPT): Scenario {
  return approvalErrand({
    id: "dropbox",
    prompt,
    ledger: [
      {
        id: "look",
        label: "Looking through your Dropbox",
        kind: "browser",
        site: { domain: "dropbox.com" },
        actions: ["Opened dropbox.com", "Opened Backups", "Found 14 folders from 2019–2022"],
        ms: 3600,
      },
      { id: "check", label: "Checking nothing else needs them", kind: "think", actions: ["None opened since 2023", "No shared links"], ms: 2600 },
    ],
    say: "These 14 backup folders take **38 GB**, and none has been opened since 2023. Once they’re deleted, I can’t bring them back.",
    approval: BACKUP_CLEANUP_APPROVAL,
    after: {
      approved: () => words("dropbox-deleted", "Deleted. Your Dropbox has 38 GB of room again.", 63),
      declined: () => words("dropbox-kept", "Okay, they stay where they are.", 64),
    },
    seed: 65,
  });
}

export const UNSUBSCRIBE_PROMPT = "Unsubscribe me from the newsletters I never open.";
const NEWSLETTERS = [
  "Morning Ledger",
  "The Weekly Pin",
  "Deals at Northgate",
  "Pantry Club",
  "Trailhead Notes",
  "City Run Club",
  "Frame and Form",
  "Bright Side Daily",
  "Gadget Digest",
];
export const UNSUBSCRIBE_APPROVAL: ApprovalRequest = {
  id: "unsubscribe",
  kind: "other",
  ask: "unsubscribe you from Morning Ledger",
  title: "Unsubscribe from Morning Ledger",
  surface: "Gmail",
  subject: "The first of 9 newsletters you haven’t opened since July.",
  rows: [
    { label: "Sends", value: "Every weekday" },
    { label: "Opened", value: "Last on Jul 2" },
  ],
  detail: `All 9, in the order I’d go:\n${NEWSLETTERS.join("\n")}`,
  forErrand: true,
  action: "Unsubscribe",
  receipt: { approved: "Unsubscribed from Morning Ledger", declined: "You said not now. You’re still subscribed." },
};

export function unsubscribeScenario(prompt = UNSUBSCRIBE_PROMPT): Scenario {
  return approvalErrand({
    id: "unsubscribe",
    prompt,
    ledger: [{ id: "inbox", label: "Reading your inbox", kind: "search", actions: ["Found 9 newsletters", "None opened since July"], ms: 3000 }],
    say: "Nine newsletters you haven’t opened since July. I’ll start with the one that sends the most.",
    approval: UNSUBSCRIBE_APPROVAL,
    after: {
      approved: () => words("unsubscribed-one", "Done with Morning Ledger. Say the word and I’ll do the other 8.", 67),
      errand: () => {
        // allowed for this errand: the same act goes ahead for the rest without asking each time
        const ledger = steps(300, [{ id: "rest", label: "Unsubscribing from the other 8", kind: "browser", actions: NEWSLETTERS.slice(1), ms: 5600 }]);
        const text = stream(ledger.end + 300, "Unsubscribed from all 9. Their emails should stop within a few days.", 69);
        return { id: "unsubscribed-all", events: [started(), ...ledger.events, ...text.events, done(text.end + 200)] };
      },
      declined: () => words("unsubscribe-kept", "Okay, you’re still on all of them.", 70),
    },
    seed: 71,
  });
}

// ───────────────────────────────────────── registry (mock/cards/index.ts)

export const ROUTES: CardRoute[] = [
  { test: (t) => /\bhydro\b|\bmy bill\b/i.test(t), build: (t) => hydroScenario(t) },
  { test: (t) => /\bpassport\b/i.test(t), build: (t) => passportScenario(t) },
  { test: (t) => /\border (dinner|food|takeout)\b/i.test(t), build: (t) => dinnerScenario(t) },
  { test: (t) => /\bslack\b|\bdesign channel\b/i.test(t), build: (t) => slackScenario(t) },
  { test: (t) => /\breschedule\b|\bmove my\b/i.test(t), build: (t) => dentistScenario(t) },
  { test: (t) => /\bshare\b/i.test(t), build: (t) => shareScenario(t) },
  { test: (t) => /\bdelete\b|\bclear out\b/i.test(t), build: (t) => dropboxScenario(t) },
  { test: (t) => /\bunsubscribe\b/i.test(t), build: (t) => unsubscribeScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  hydro: () => hydroScenario(),
  "hydro-live": () => hydroScenario(HYDRO_PROMPT, { live: true }),
  "hydro-nosaved": () => hydroScenario(HYDRO_PROMPT, { saved: false, live: true }),
  "hydro-code": () => hydroCode(),
  "hydro-code-again": () => hydroCode(true, 2),
  // a code that works for 12 s, so its own timer can be watched running out
  "hydro-code-brief": () => hydroCode(false, 1, false, 12_000),
  "hydro-bill-live": () => hydroBill(true, "account"),
  "hydro-bill": () => hydroBill(),
  passport: () => passportScenario(),
  "passport-card": () => passportCard(),
  "passport-pay": () => passportPay("visa-4242"),
  "passport-cvc": () => passportCvc("visa-4242"),
  "passport-done": () => passportDone(),
  dinner: () => dinnerScenario(),
  "dinner-picked": () => dinnerPicked("thai"),
  "dinner-avoid": () => dinnerAvoidScenario(),
  "dinner-long": () => dinnerLongScenario(),
  "dinner-long-multi": () => dinnerLongScenario(true),
  "choice-short": () => choiceCaseScenario("short"),
  "choice-very-long": () => choiceCaseScenario("very-long"),
  "choice-nine": () => choiceCaseScenario("nine"),
  "choice-unbreakable": () => choiceCaseScenario("unbreakable"),
  "choice-detail": () => choiceCaseScenario("detail"),
  "choice-very-long-multi": () => choiceCaseScenario("very-long", true),
  "choice-nine-multi": () => choiceCaseScenario("nine", true),
  "choice-detail-multi": () => choiceCaseScenario("detail", true),
  "dinner-typed": () => dinnerTypedScenario(),
  slack: () => slackScenario(),
  dentist: () => dentistScenario(),
  share: () => shareScenario(),
  dropbox: () => dropboxScenario(),
  unsubscribe: () => unsubscribeScenario(),
};
