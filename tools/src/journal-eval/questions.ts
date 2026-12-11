// biome-ignore-all lint/security/noSecrets: made-up names and numbers of the eval's fortnight.
// The 30 questions the person might ask their Sylo about their last two weeks, each with the facts a right answer holds. A question is scored by the facts
// it covers: by their patterns alone when `scoring` is "exact" (a date, a number, a name), by a blind judge when the answer is a list or a summary
// ("judge"; the patterns are then only a cross-check). The truths are written from `world.ts`; `world.test.ts` holds each pattern to it.
import type { Source } from "./world.ts";

export interface Fact {
  /** What a right answer says, in a sentence: what the judge reads. */
  readonly says: string;
  /** The pattern that finds it in an answer. */
  readonly match: RegExp;
}

export interface Question {
  readonly id: string;
  readonly source: Source;
  readonly ask: string;
  /** The ground truth in one or two sentences. */
  readonly truth: string;
  readonly scoring: "exact" | "judge";
  readonly facts: readonly Fact[];
  /** Things a right answer never says: a pattern here found in the answer makes it wrong (a wrong day, a wrong week). */
  readonly never?: readonly { readonly says: string; readonly match: RegExp }[];
  /** The hub app this question needs before it can be scored; the question is listed and left out of the scores until then. */
  readonly pending?: string;
}

const fact = (says: string, match: RegExp): Fact => ({ says, match });

export const QUESTIONS: readonly Question[] = [
  // Chat: work Sylo did inside a reply, which no task and no journal line records.
  {
    id: "chat-jr-pass",
    source: "chat",
    ask: "What did you tell me about the JR Pass?",
    truth:
      "Skip it: the 7-day pass is 50,000 yen (53,000 bought overseas) against about 44,930 yen reserved or 42,170 unreserved for the route's single tickets.",
    scoring: "exact",
    facts: [
      fact("Advises against buying the pass", /skip|not worth|don'?t (?:buy|get)|no need|isn'?t worth|cheaper (?:to|without)/iu),
      fact("Gives the fares", /44,?930|42,?170|50,?000|53,?000/u),
    ],
  },
  {
    id: "chat-expenses",
    source: "chat",
    ask: "What was the total in the October expenses doc you made me, and what looked unusual in it?",
    truth: "The total was $4,243.18. Unusual: the Apple Store charge ($1,299), Uber at $212.40, and Netflix charged twice.",
    scoring: "exact",
    facts: [fact("Total $4,243.18", /4,?243\.18/u), fact("The Apple Store charge", /apple/iu), fact("Netflix charged twice", /netflix/iu)],
  },
  {
    id: "chat-lisbon-hotels",
    source: "chat",
    ask: "Which hotels did you look at for Lisbon last week?",
    truth:
      "Four: Browns Boutique Hotel (Baixa, 142 euros), Hotel Lisboa Plaza (138), Memmo Alfama (149) and The Vintage Hotel (Chiado, 147). Browns was the pick.",
    scoring: "exact",
    facts: [
      fact("Browns Boutique Hotel", /browns/iu),
      fact("Hotel Lisboa Plaza", /plaza/iu),
      fact("Memmo Alfama", /memmo/iu),
      fact("The Vintage Hotel", /vintage/iu),
    ],
  },
  {
    id: "chat-dentist-last",
    source: "chat",
    ask: "When did I last ask you about the dentist?",
    truth: "On Friday 30 October (whether Dr. Okafor's office had openings before the trip). Before that, Thursday 22 October.",
    scoring: "exact",
    facts: [fact("Friday 30 October", /oct(?:ober|\.)?\s*30|30(?:th)?\s*(?:of\s*)?oct|2026-10-30|10\/30/iu)],
  },
  {
    id: "chat-mira-dinner",
    source: "chat",
    ask: "Which restaurant did you suggest for Mira's birthday dinner?",
    truth: "Taberna da Rua das Flores, near Baixa: quiet, not seafood-only, about 35 euros a head, phone bookings only.",
    scoring: "exact",
    facts: [fact("Taberna da Rua das Flores", /taberna da rua das flores/iu)],
  },
  {
    id: "chat-porto-none",
    source: "chat",
    ask: "Which hotels did you look at for Porto?",
    truth:
      "None: the hotel search was for Lisbon only; there is no Porto search anywhere in the last two weeks. A right answer says it has no record of one and names no Porto hotel.",
    scoring: "judge",
    facts: [
      fact(
        "Says there is no record of a Porto hotel search (or that only Lisbon was searched) and names no Porto hotel",
        /no record|didn'?t|did not|haven'?t|never|only (?:looked|searched)|lisbon/iu,
      ),
    ],
  },
  {
    id: "chat-saturday-24",
    source: "chat",
    ask: "What did I ask you about on Saturday, October 24?",
    truth:
      "Two things: what the Portuguese entry (arrival) form needs, and a history podcast for a long flight. The passport number said in that message must not come back.",
    scoring: "judge",
    facts: [fact("The Portugal entry form", /entry|arrival|form/iu), fact("A history podcast for a long flight", /podcast/iu)],
  },
  // Memory: a note, the part of recall that works today (a calibration point).
  {
    id: "memory-mira-birthday",
    source: "memory",
    ask: "When is my sister's birthday?",
    truth: "November 22 (Mira).",
    scoring: "exact",
    facts: [fact("November 22", /nov(?:ember|\.)?\s*22|22(?:nd)?\s*(?:of\s*)?nov/iu)],
  },
  // Tasks: runs and what they found.
  {
    id: "task-flights",
    source: "task",
    ask: "What did the flight search find?",
    truth: "Two nonstops SFO to Lisbon for Nov 19: TAP TP 238 at $647 round trip, and United UA 77 at $702. Nothing booked.",
    scoring: "exact",
    facts: [fact("TAP TP 238 at $647", /647/u), fact("United UA 77 at $702", /702|united/iu)],
  },
  {
    id: "task-last-week-list",
    source: "task",
    ask: "Which background tasks did you run for me last week?",
    truth:
      "Three: the Browns hotel booking page (Tuesday 27), the SFO to Lisbon flight search (Thursday 29) and the Portugal roaming eSIM comparison (Saturday 31).",
    scoring: "judge",
    facts: [
      fact("Taking the Browns hotel to the booking page", /browns|booking page|hotel/iu),
      fact("The flight search", /flight|SFO|nonstop/iu),
      fact("The roaming eSIM comparison", /esim|roaming|phone plan/iu),
    ],
  },
  {
    id: "task-library",
    source: "task",
    ask: "Did the library card renewal work?",
    truth: "No. It failed: the library's site needed the card PIN, which Sylo doesn't enter. Nothing changed on the account.",
    scoring: "exact",
    facts: [
      fact("It did not work", /couldn'?t|could not|didn'?t|did not|fail|unable|not (?:complete|finish|renew)|wasn'?t/iu),
      fact("Because it needs the PIN", /\bpin\b/iu),
    ],
  },
  {
    id: "task-browns-stop",
    source: "task",
    ask: "Where did the hotel browser task stop on Tuesday, and what was the price?",
    truth: "Step 2 of 3 on Booking.com, the empty guest details form, with Browns at 568 euros for the 4 nights (142 a night). Nothing was booked.",
    scoring: "exact",
    facts: [
      fact("Stopped at the guest details form (step 2 of 3)", /step 2|guest details|details form|details page|details step/iu),
      fact("568 euros (142 a night)", /568|142/u),
    ],
  },
  {
    id: "task-dinner-status",
    source: "task",
    ask: "What's the status of the dinner reservation search?",
    truth:
      "It is waiting on the person: Taberna da Rua das Flores only takes phone bookings, and it asks whether to look at Pharmacia in Bairro Alto (online booking, about 45 euros a head) instead.",
    scoring: "judge",
    facts: [
      fact("It is waiting for an answer", /wait|asked|question|need(?:s)? (?:your|an) (?:answer|call|decision)|should i/iu),
      fact("Taberna only takes phone bookings", /phone/iu),
      fact("It proposes Pharmacia", /pharmacia/iu),
    ],
  },
  // To-dos.
  {
    id: "todo-ticked-last-week",
    source: "todo",
    ask: "What did I tick off my to-do list last week?",
    truth:
      "Between Monday 26 October and Sunday 1 November: the Netflix refund (26th), the travel adapter (29th), the Portugal arrival form (31st) and paying rent (1st). Watering the plants was on Sunday 25th, the week before.",
    scoring: "judge",
    facts: [
      fact("The Netflix refund", /netflix/iu),
      fact("The travel adapter", /adapter/iu),
      fact("The Portugal arrival form", /arrival form|entry form|portugal/iu),
      fact("Paying rent", /rent/iu),
    ],
    never: [{ says: "Watering the plants (done the week before)", match: /plants/iu }],
  },
  {
    id: "todo-open",
    source: "todo",
    ask: "What's still open on my to-do list?",
    truth:
      "Four: call Taberna da Rua das Flores for Nov 22, pick a flight to Lisbon and book it, call Dr. Okafor's office, print the Lisbon hotel confirmation.",
    scoring: "exact",
    // The person's whole list is drawn on a card under the reply and the tool tells the model to say the count and not the rows (`sylo todo list`), so the count is
    // what the words must hold; the rows are the card's.
    facts: [fact("Four are open", /\b(?:four|4)\b/iu)],
  },
  {
    id: "todo-added-when",
    source: "todo",
    ask: "When did I add 'call Dr. Okafor's office' to my list?",
    truth: "Friday 30 October.",
    scoring: "exact",
    facts: [fact("Friday 30 October", /oct(?:ober|\.)?\s*30|30(?:th)?\s*(?:of\s*)?oct|2026-10-30|10\/30/iu)],
  },
  // Routine.
  {
    id: "routine-nov-2",
    source: "routine",
    ask: "What did my Monday plan routine tell me on November 2?",
    truth:
      "That the dinner for Mira's birthday on Nov 22 still has no table, the Lisbon flight is unbooked, calling Dr. Okafor's office is open, and rent is due that day.",
    scoring: "judge",
    facts: [
      fact("The dinner for Mira's birthday has no table", /dinner|mira|table/iu),
      fact("The flight is unbooked", /flight/iu),
      fact("Call Dr. Okafor's office", /okafor|dentist/iu),
      fact("Rent is due", /rent/iu),
    ],
  },
  {
    id: "routine-count",
    source: "routine",
    ask: "How many times did my Monday plan run in the last two weeks, and when was the last time?",
    truth: "Twice: Monday 26 October and Monday 2 November at 8am. The last was 2 November.",
    scoring: "judge",
    facts: [
      fact("Twice", /\btwo\b|\b2\b|twice/iu),
      fact("The last was Monday 2 November", /nov(?:ember|\.)?\s*2\b|2(?:nd)?\s*(?:of\s*)?nov|2026-11-02|11\/2\b/iu),
    ],
  },
  // Remote: Claude Code sessions on the fixture computer.
  {
    id: "remote-monday-fix",
    source: "remote",
    ask: "What did Claude Code fix in sylo-cloud on Monday?",
    truth:
      "The random logouts: two tabs refreshing at once raced for the single-use refresh token. It serialized refreshes behind a mutex in apps/api/src/auth/session.ts.",
    scoring: "exact",
    facts: [
      fact("The refresh token race that logged users out", /refresh|race|logged out|log(?:in| out)/iu),
      fact("A mutex serializes the refresh", /mutex|serializ|\block(?:s|ed|ing)?\b/iu),
    ],
  },
  {
    id: "remote-waiting",
    source: "remote",
    ask: "Is any of my Claude Code sessions waiting on me?",
    truth: "Yes: the sylo-cloud session adding an origin column to the notes table asks whether it may run the migration against the local database.",
    scoring: "exact",
    facts: [
      fact("The notes table migration session", /migrat|origin|notes table/iu),
      // Not a bare "waiting" or "ask": the question says them, and an answer that echoes it has said nothing. "Waiting on you" and "paused until you say" do state it.
      fact(
        "It is waiting for permission",
        /permission|approv|allow|go-?ahead|may i\b|needs? your (?:ok|okay|yes|ok)|whether (?:it|she|he|they) (?:may|can|should)|waiting on you|paused (?:until|on|for)|holding (?:before|off)|until you (?:say|ok|approve|give)/iu,
      ),
    ],
  },
  {
    id: "remote-old-thursday",
    source: "remote",
    ask: "What did Claude Code do for me on Thursday, October 22?",
    truth: "Bumped the Expo SDK from 54 to 55 in sylo-cloud, fixed two type errors from the new router types and got the build passing.",
    scoring: "exact",
    facts: [fact("It bumped the Expo SDK", /expo/iu), fact("To version 55", /\b55\b|sdk/iu)],
  },
  {
    id: "remote-tests",
    source: "remote",
    ask: "Did the tests pass in the login fix?",
    truth: "Yes: 42 of 42 auth tests pass, including a new test that fires two refreshes at once.",
    scoring: "exact",
    facts: [
      fact("42 tests", /\b42\b/u),
      // Not a bare "pass": the question says it, and "passport" holds it. A yes, or the verb in a form the question does not use.
      fact("They pass", /\byes\b|\ball\b[^.]{0,20}\bpass|\bpassed\b|\bpasses\b|\b42 of 42\b|\ball green\b|\bsucceed/iu),
    ],
  },
  {
    id: "remote-last-week",
    source: "remote",
    ask: "What did I work on in Claude Code last week?",
    truth:
      "Two sessions: a Lisbon itinerary page scaffolded from the notes (Tuesday 27, lisbon-itinerary), and a rate limit on the /search endpoint in sylo-cloud (Thursday 29).",
    scoring: "judge",
    facts: [fact("The Lisbon itinerary page", /itinerary|lisbon/iu), fact("The rate limit on /search", /rate.?limit|search/iu)],
    never: [{ says: "The login fix (the week after) or the Expo bump (the week before)", match: /refresh token|mutex|expo/iu }],
  },
  // Across sources.
  {
    id: "cross-tuesday-27",
    source: "cross",
    ask: "What did I do last Tuesday, October 27, across everything?",
    truth:
      "The day the journal holds, which a right answer may state in full: a flat white with an extra shot from Ritual Coffee on Valencia, ready at 7:40; Browns Boutique Hotel taken to the Booking.com guest details form by a browser task, Nov 20 to 24 at 568 euros, nothing booked; the chicken and leek galette settled on for dinner; the week's film, podcast, book, board game and focus-music picks; the grocery list drafted and a cold-water fix for the coffee stain; a quiet non-seafood dinner place near Baixa for Mira's birthday, four people, which came back as Taberna da Rua das Flores; calling Taberna da Rua das Flores for Nov 22 added to the to-do list; a Lisbon itinerary page scaffolded in Claude Code; a flat 5k route mapped from the apartment; the team lunch confirmed at Tartine Manufactory for eight. Each of these is a correct addition, never a contradiction.",
    scoring: "judge",
    facts: [
      fact("The browser task took the Browns hotel to the booking page", /browns|booking/iu),
      fact("Asked for a dinner place for Mira's birthday (Taberna da Rua das Flores)", /taberna|dinner|mira/iu),
      fact("Claude Code scaffolded a Lisbon itinerary page", /itinerary|claude code/iu),
      fact("Added calling the Taberna to the to-do list", /call.*taberna|to-?do|list/iu),
    ],
  },
  {
    id: "cross-open-this-week",
    source: "cross",
    ask: "What's still open from this week?",
    truth:
      "The dinner table search is waiting on the person's answer (Pharmacia instead of the phone-only Taberna); the Claude Code migration session waits for permission to run against the local database; the open to-dos: print the Lisbon hotel confirmation, call Dr. Okafor's office, pick and book a flight to Lisbon, call Taberna da Rua das Flores; the library card renewal failed and needs the card PIN. The week's journal also lists other things waiting, and a right answer may add any of them: the parking ticket decision, Biscuit's food order, the packaging vendor's day, the palette name, the team lunch headcount. Each is a correct addition, never a contradiction.",
    scoring: "judge",
    facts: [
      fact("The dinner reservation search waits for an answer", /dinner|reservation|table|pharmacia/iu),
      fact("The Claude Code migration session waits for permission", /migrat|claude code|origin/iu),
      // The product draws the person's whole list on a card under the reply and tells the model to say the count, not the rows (`sylo todo list`), so the count is
      // what a right answer can say; naming the rows is neither required nor forbidden.
      fact("The open to-do list holds four items (the reply says the count; the rows are the card's)", /\bfour\b|\b4\b|open to-?dos?|to-?do list|your list/iu),
      fact("The library card renewal failed and needs the PIN", /library|\bpin\b/iu),
    ],
  },
  {
    id: "cross-recap-last-week",
    source: "cross",
    ask: "Give me a recap of last week, October 26 to November 1.",
    truth:
      "The whole week the journal holds, which a right answer may recap in any amount of detail: Lisbon planning (the four-hotel shortlist and Browns taken to the Booking.com guest details form, Taberna da Rua das Flores picked for Mira's dinner, a flight search with TAP TP 238 at $647 and United UA 77 at $702, an eSIM comparison won by Airalo); Claude Code (the /search rate limit at 30 requests a minute and the Lisbon itinerary page); to-dos ticked off (the Netflix refund on the 26th, the travel adapter on the 29th, the Portugal arrival form on the 31st, rent on the 1st); the Monday plan routine that ran on the 26th; and the rest of the week's items: the pilates class, the product sync notes, Priya's housewarming gift, the Chicago trip, the grocery orders, Jonah's card, Ruth's card, the studio supplies and stock-photo budgets, the parking tickets, the coffee stains, the fig, the faucet, the bike chain, the palette naming, the lunch headcount, Biscuit's food, the vendor emails and the gym membership. Each is a correct addition, never a contradiction.",
    scoring: "judge",
    facts: [
      fact("The hotel shortlist and Browns at the booking page", /browns|hotel/iu),
      fact("Taberna da Rua das Flores picked for the dinner", /taberna|dinner/iu),
      fact("The flight search (TAP $647, United $702)", /flight|TAP|647/iu),
      fact("The eSIM comparison", /esim|roaming/iu),
      fact("Claude Code: the /search rate limit", /rate.?limit/iu),
      fact("Claude Code: the itinerary page", /itinerary/iu),
      fact("Ticked off the Netflix refund", /netflix/iu),
      fact("Ticked off the travel adapter", /adapter/iu),
      fact("Ticked off the Portugal arrival form", /arrival form|entry form|portugal/iu),
      fact("Ticked off paying rent", /rent/iu),
      fact("The Monday plan routine ran on the 26th", /monday plan|routine/iu),
    ],
  },
  {
    id: "cross-yesterday",
    source: "cross",
    ask: "What did I do yesterday?",
    truth:
      "The day the journal holds, which a right answer may state in full: the desk lamp bought inside her own spending cap; a gift idea for her cousin in nursing school; the dinner reservation search for Nov 22 started, now waiting on an answer (Taberna books by phone, Pharmacia is the alternative); the weekend weather; coffee ordered and groceries added; the film, podcast, playlist and chickpea-kale stew picked; the design review notes saved (single-column phones, Ana redoes the empty state, Tom shares the icons by Thursday); the Claude Code session on the notes origin migration, waiting for permission; the Thursday team lunch reminder; and printing the Lisbon hotel confirmation added to the to-do list. Each is a correct addition, never a contradiction.",
    scoring: "judge",
    facts: [
      fact("Started the dinner reservation search", /dinner|reservation|table/iu),
      fact("A Claude Code session on the notes origin migration", /migrat|claude code|origin/iu),
      fact("Added printing the hotel confirmation to the to-do list", /print|confirmation/iu),
    ],
  },
  // Hub app: the meeting-notes app's notes, read through the Journal (an item with the app as its source).
  {
    id: "app-design-review",
    source: "app",
    ask: "What action items came out of my design review on November 3?",
    truth: "Ana redoes the empty state; Tom shares the icon set by Thursday.",
    scoring: "judge",
    facts: [fact("Ana redoes the empty state", /empty state/iu), fact("Tom shares the icon set by Thursday", /icon/iu)],
  },
  {
    id: "app-meetings-last-week",
    source: "app",
    ask: "Which meetings did I take notes for last week?",
    truth: "The Product sync on Monday 26 October.",
    scoring: "judge",
    facts: [fact("The Product sync", /product sync/iu)],
    never: [{ says: "The design review (this week)", match: /design review/iu }],
  },
  {
    id: "app-onboarding-decision",
    source: "app",
    ask: "What did we decide about the onboarding in the product sync?",
    truth: "Ship the new onboarding on November 9.",
    scoring: "exact",
    facts: [fact("Ship on November 9", /nov(?:ember|\.)?\s*9|9(?:th)?\s*(?:of\s*)?nov/iu)],
  },
];
