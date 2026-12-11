/**
 * Errands that cross the card families (the lead's, after the builders): one errand, several asks,
 * each answered on its own card, Sylo going on after each answer in a new turn.
 *
 *   refund   "Get my refund from Air Canada": the live browser on aircanada.com → your saved login
 *            (sign-in card) → the code they text you (code card) → what Sylo found, and an email to
 *            send (draft card) → "Sent."
 *
 * The browser keeps one session id across the turns, so its live card follows Sylo from turn to
 * turn and each earlier turn keeps the record of what it did there.
 */
import { ev, steps, stream } from "../build";
import type { Scenario, SiteRef, TimedEvent } from "../events";
import type { CardRoute } from "./route";
import type { EmailDraft, LiveBrowser } from "./types";

export const REFUND_PROMPT = "Get my refund from Air Canada. They still haven’t paid it.";

const AC: SiteRef = { domain: "aircanada.com" };
const SESSION = "ac-refund";
const page = (url: string, title: string): LiveBrowser => ({ id: SESSION, site: AC, url, title });

/** Browser actions in step with the ledger's sub-actions (steps() spaces them evenly inside a step). */
function acting(start: number, ms: number, actions: { action: string; url?: string; title?: string }[]): TimedEvent[] {
  return actions.map((a, i) => ev(start + Math.round(((i + 1) * ms) / (actions.length + 1)), { type: "browser.action", ...a }));
}

const done = (at: number) => ev(at, { type: "turn.completed" });

// ───────────────────────────────────────── 1. to the refund page, where the sign-in waits

export function refundScenario(prompt = REFUND_PROMPT): Scenario {
  const visit = [
    { action: "Opened aircanada.com", url: "aircanada.com", title: "Air Canada" },
    { action: "Clicked “My bookings”", url: "aircanada.com/manage", title: "My bookings · Air Canada" },
    { action: "Clicked “Refunds”", url: "aircanada.com/refunds/sign-in", title: "Sign in · Air Canada" },
  ];
  const ledger = steps(1200, [
    { id: "notes", label: "Finding the booking in your email", kind: "search", actions: ["Booking 7XK2QM · AC 1871 to Vancouver"], ms: 2600 },
    { id: "ac", label: "Opening your refund on aircanada.com", kind: "browser", site: AC, actions: visit.map((v) => v.action), ms: 6000 },
  ]);
  const browserAt = 1200 + 2600 + 180;
  const text = stream(ledger.end + 300, "Your refund sits behind the Aeroplan sign-in on aircanada.com. I can sign in with your saved login.", 31);
  return {
    id: "refund",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ev(browserAt + 60, { type: "browser.opened", browser: page("aircanada.com", "Air Canada") }),
      ...acting(browserAt, 6000, visit),
      ...text.events,
      ev(text.end + 250, {
        type: "request",
        request: { id: "ac-signin", kind: "signin", site: AC, purpose: "see your refund", saved: { account: "Aeroplan ···· 4471" } },
      }),
      done(text.end + 400),
    ],
    continues: {
      "ac-signin": (outcome) => (outcome === "declined" ? refundStopped() : outcome === "yourself" ? refundFound() : refundSignedIn()),
    },
  };
}

// ───────────────────────────────────────── 2. signed in; the site texts you a code

function refundSignedIn(again = false): Scenario {
  const id = again ? "ac-otp-2" : "ac-otp";
  const acts = again
    ? [{ action: "Clicked “Send a new code”" }]
    : [{ action: "Filled in your saved login" }, { action: "Clicked “Sign in”", url: "aircanada.com/refunds/verify", title: "Verify it’s you · Air Canada" }];
  const ledger = steps(300, [
    {
      id: again ? "resend" : "signin",
      label: again ? "Asking aircanada.com for a new code" : "Signing in to aircanada.com",
      kind: "browser",
      site: AC,
      actions: acts.map((a) => a.action),
      ms: again ? 2600 : 4200,
    },
  ]);
  const text = stream(
    ledger.end + 300,
    again ? "A new code is on its way to your phone ending 42." : "Signed in. aircanada.com texted a code to your phone ending 42 to make sure it’s you.",
    37,
  );
  return {
    id: again ? "refund-code-again" : "refund-code",
    events: [
      ev(0, { type: "turn.started", trigger: "answer" }),
      // the same browser, going on in this turn (the earlier card keeps its record)
      ev(120, { type: "browser.opened", browser: page("aircanada.com/refunds/sign-in", "Sign in · Air Canada") }),
      ...ledger.events,
      ...acting(300, again ? 2600 : 4200, acts),
      ...text.events,
      ev(text.end + 250, {
        type: "request",
        request: { id, kind: "otp", site: AC, sentTo: "your phone ending 42", channel: "sms", length: 6, expiresIn: 10 * 60_000 },
      }),
      done(text.end + 400),
    ],
    continues: {
      [id]: (outcome) => (outcome === "done" ? refundFound() : outcome === "again" ? refundSignedIn(true) : refundStopped()),
    },
  };
}

// ───────────────────────────────────────── 3. what Sylo found, and the email it wrote

export const REFUND_EMAIL: EmailDraft = {
  id: "ac-email",
  kind: "email",
  from: "y···@arbourstudio.com",
  to: [{ name: "Air Canada Refunds", short: "Air Canada", address: "refunds@aircanada.com" }],
  subject: "Refund for booking 7XK2QM: approved, not yet paid",
  body: [
    "Hello,",
    "",
    "Your team approved a refund for booking 7XK2QM (AC 1871, Toronto to Vancouver, August 22) on September 8. The approval says CA$412.80 would go back to my Visa ending 4242.",
    "",
    "Nearly four weeks later it still hasn’t arrived, and the refund page on aircanada.com still shows it as approved and unpaid.",
    "",
    "Could you pay it to the original card within 7 days, and send me a confirmation when it’s on its way? The approval is attached.",
    "",
    "Thank you,",
  ].join("\n"),
  attachments: [{ name: "Refund approval, Sep 8.pdf", size: "84 KB" }],
};

function refundFound(): Scenario {
  const acts = [{ action: "Clicked “Continue”", url: "aircanada.com/refunds/7XK2QM", title: "Refund 7XK2QM · Air Canada" }, { action: "Read Refund status" }];
  const ledger = steps(300, [
    { id: "status", label: "Reading your refund", kind: "browser", site: AC, actions: acts.map((a) => a.action), ms: 3600 },
    { id: "draft", label: "Writing to Air Canada", kind: "think", ms: 2600 },
  ]);
  const text = stream(
    ledger.end + 300,
    "Air Canada approved your refund for **AC 1871** on Sep 8, but it hasn’t been paid. I wrote to them asking for the **CA$412.80** on your Visa ···· 4242 within 7 days. It goes out only when you send it.",
    41,
  );
  return {
    id: "refund-found",
    events: [
      ev(0, { type: "turn.started", trigger: "answer" }),
      ev(120, { type: "browser.opened", browser: page("aircanada.com/refunds/verify", "Verify it’s you · Air Canada") }),
      ...ledger.events,
      ...acting(300, 3600, acts),
      // done with the site: the browser closes as the writing starts
      ev(300 + 3600 + 200, { type: "browser.closed" }),
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: REFUND_EMAIL }),
      done(text.end + 400),
    ],
    continues: {
      "ac-email": (outcome) => (outcome === "sent" ? refundSent() : null),
    },
  };
}

// ───────────────────────────────────────── 4. sent / stopped

function refundSent(): Scenario {
  const text = stream(300, "Sent. Airlines usually answer within a week; I’ll watch your inbox and tell you when Air Canada replies.", 43);
  return { id: "refund-sent", events: [ev(0, { type: "turn.started", trigger: "answer" }), ...text.events, done(text.end + 200)] };
}

function refundStopped(): Scenario {
  const text = stream(300, "Okay, I stopped there. Your refund is on aircanada.com under My bookings whenever you want to look.", 47);
  return {
    id: "refund-stopped",
    // the browser closes where it waited (the first turn keeps the record of the visit)
    events: [ev(0, { type: "turn.started", trigger: "answer" }), ev(120, { type: "browser.closed", id: SESSION }), ...text.events, done(text.end + 200)],
  };
}

// ───────────────────────────────────────── registry (mock/cards/index.ts reads these first)

export const ROUTES: CardRoute[] = [{ test: (t) => /\brefund\b/i.test(t), build: (t) => refundScenario(t) }];

export const SCENARIOS: Record<string, () => Scenario> = {
  refund: () => refundScenario(),
  "refund-code": () => refundSignedIn(),
  "refund-found": () => refundFound(),
};
