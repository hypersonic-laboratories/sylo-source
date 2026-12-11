/**
 * Texts and calls Sylo drafts for you to send or make from your phone (no app can do either on its
 * own on iOS, or read your messages or your calls). Each is a card that waits on you; "Text Nora"
 * opens Messages with the words filled in, "Call Bloor Dental" opens the call prompt.
 *
 *   text-nora      "Text Nora about dropping Pepper off on Sunday."  (Pepper's page: the dates, her food)
 *   call-dentist   "Call the dentist and ask if my plan covers the cleaning."  (coverage is by phone only)
 *   textForSam()   the text the dinner errand ends with, once the table is reserved (./places)
 *
 * People and numbers: the mock world's (Nora is your sister and has Pepper during Lisbon; Sam is your
 * partner; Bloor Dental is your dentist). Every number is in the 555-0100–0199 range kept for fiction.
 */
import { ev, steps, stream } from "../build";
import type { Scenario } from "../events";
import type { CardRoute } from "./route";
import type { CallDraft, PhoneContact, TextDraft } from "./types";

export const NORA: PhoneContact = { name: "Nora", number: "+16475550163", display: "(647) 555-0163", relation: "Your sister" };
export const SAM: PhoneContact = { name: "Sam", number: "+14165550187", display: "(416) 555-0187", relation: "Your partner" };
export const BLOOR_DENTAL: PhoneContact = { name: "Bloor Dental", number: "+14165550118", display: "(416) 555-0118", relation: "Your dentist" };

// ───────────────────────────────────────── a text to Nora

export const TEXT_PROMPT = "Text Nora about dropping Pepper off on Sunday.";

export const TEXT_NORA: TextDraft = {
  id: "text-nora",
  kind: "text",
  to: NORA,
  body: "Hi! Still okay to take Pepper Oct 12 to 15? I’ll drop her off Sunday the 11th, around 6. Salmon kibble only, chicken upsets her stomach.",
};

export function textScenario(prompt = TEXT_PROMPT): Scenario {
  const ledger = steps(1100, [
    { id: "pepper", label: "Reading Pepper’s page", kind: "memory", actions: ["Stays with Nora, Oct 12–15", "Salmon kibble, no chicken"], ms: 2400 },
    { id: "nora", label: "Finding Nora’s number", kind: "memory", actions: ["Mobile ending 0163"], ms: 2000 },
  ]);
  const text = stream(ledger.end + 300, "Here’s a text to Nora with the dates and Pepper’s food. It goes when you send it from Messages.", 71);
  return {
    id: "text",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: TEXT_NORA }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
  };
}

/** The text the dinner errand ends with: the plan, for Sam (your partner, who doesn't eat shellfish). */
export function textForSam(place: string, backRoom: boolean): TextDraft {
  return {
    id: `text-sam-${place.toLowerCase().replace(/[^a-z]+/g, "")}`,
    kind: "text",
    to: SAM,
    body: backRoom
      ? `Friday’s sorted: ${place} at 8, in the back room. Nothing on the menu is shellfish, I checked.`
      : `Friday’s sorted: ${place} at 8. I’ll ask them about shellfish when we sit down.`,
  };
}

// ───────────────────────────────────────── a call to the dentist

export const CALL_PROMPT = "Call the dentist and ask if my plan covers the cleaning.";

export const CALL_DENTIST: CallDraft = {
  id: "call-dentist",
  kind: "call",
  to: BLOOR_DENTAL,
  why: "ask whether your plan covers Tuesday’s cleaning, and what you’d pay if not",
  script:
    "Hi, I have a cleaning booked for Tuesday, October 6 at 3:30. Could you check whether my dental plan covers it? It’s through my work, Arbour Studio. If it isn’t covered, what would I pay?",
};

export function callScenario(prompt = CALL_PROMPT): Scenario {
  const ledger = steps(1100, [
    { id: "cal", label: "Finding your cleaning in your calendar", kind: "memory", actions: ["Bloor Dental · Tue, Oct 6, 3:30 PM"], ms: 2400 },
    {
      id: "site",
      label: "Checking bloordental.ca",
      kind: "browser",
      site: { domain: "bloordental.ca" },
      actions: ["Opened bloordental.ca", "Coverage questions: by phone"],
      ms: 3000,
    },
  ]);
  // Your ways: "Phone calls: text instead" (a dislike), so Sylo says why it's a call anyway
  const text = stream(
    ledger.end + 300,
    "Bloor Dental only answers coverage questions by phone. I know you’d rather text, so here’s everything for a two-minute call.",
    73,
  );
  return {
    id: "call",
    prompt,
    events: [
      ev(0, { type: "turn.started", trigger: "message" }),
      ...ledger.events,
      ...text.events,
      ev(text.end + 250, { type: "artifact", artifact: CALL_DENTIST }),
      ev(text.end + 400, { type: "turn.completed" }),
    ],
    continues: {
      // nothing here can hear the call: Sylo asks you to tell it what they said
      [CALL_DENTIST.id]: (outcome) => (outcome === "opened" || outcome === "copied" ? afterCall() : null),
    },
  };
}

function afterCall(): Scenario {
  const text = stream(300, "When you’ve talked to them, tell me what they said and I’ll keep it on Bloor Dental’s page.", 75);
  return { id: "call-after", events: [ev(0, { type: "turn.started", trigger: "answer" }), ...text.events, ev(text.end + 200, { type: "turn.completed" })] };
}

export const ROUTES: CardRoute[] = [
  { test: (t) => /^\s*(please\s+)?(text|message)\s+\w+/i.test(t) || /\blet (nora|sam|maya|priya|ana) know\b/i.test(t), build: (t) => textScenario(t) },
  { test: (t) => /^\s*(please\s+)?(call|phone|ring)\s+\w+/i.test(t), build: (t) => callScenario(t) },
];

export const SCENARIOS: Record<string, () => Scenario> = {
  text: () => textScenario(),
  call: () => callScenario(),
};
