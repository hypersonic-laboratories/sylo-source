/**
 * Mock Mepedia: the pages Sylo would have after the same believable weeks that Things and Chat tell
 * (src/features/things/mock.ts, src/mock/scenarios.ts). Every fact Sylo used in those stories is a
 * line here, with the same words and times: "Aisle, no red-eyes." is the line in your Lisbon request,
 * "Sam doesn’t eat shellfish" is the note the dinner errand read, and the refund, the passport and
 * the kitchen tap are the same checks and errands, so a page's sources really open those things.
 *
 *   buildPages(Date.now(), 'default')   // the story; also 'empty'
 *
 * Times are computed from the clock you pass (relative minutes and days), plus the story's fixed
 * dates (2026), as in Things. One message can be the source of several lines (your Lisbon request
 * gave three): it's one source, cited by each.
 *
 * Pictures: five pages have one (Sam, Nora, Priya, Dan, Pepper), the created examples from sylo.im's
 * own Mepedia demo (CREDITS.md); everything else has none and shows none, as on Wikipedia.
 *
 * Honesty: these are samples. Nothing here was learned from your conversations, and the
 * pages' footnotes say so. Every action on the screen is real inside the app: a correction really
 * changes the line (with Undo), Forget really removes it (with Undo), Export really shares Markdown,
 * and a source really opens its thread or its thing.
 */

import { t } from "@lingui/core/macro";
import { dayAt, MINUTE, weekday } from "@/features/things/time";
import { BOOK_PROMPT, FLIGHT_PROMPT } from "@/mock/scenarios";
import { IMPORTED } from "./refs";
import { confidenceFor, relevanceOf } from "./relevance";
import type { Fact, Mention, Page, Sentence, Source } from "./types";

/** `imported`: the story, plus two lines on your page brought in from ChatGPT (Import memories). */
export type MepediaDevSet = "default" | "empty" | "imported";

/** The story's fixed dates (2026), as in Things. */
const fixed = (month: number, day: number, hour = 9, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

const chat = (at: number, quote: string, mark: string, reply: string): Source => ({ kind: "chat", at, quote, mark, reply });
/** The same message, keeping a different part of it (one source, several lines). */
const kept = (s: Source, mark: string): Source => (s.kind === "chat" ? { ...s, mark } : s);
/** The things in Things these errands belong to (their titles, as Things shows them). */
const THING: Record<string, string> = {
  lisbon: "Lisbon, Oct 12–15",
  dinner: "Dinner for 4, Friday",
  dentist: "Dentist, a morning next week",
  refund: "Air Canada refund",
  passport: "Maya’s passport renewal",
  tap: "Kitchen tap fixed",
  expenses: "Travel expenses sent",
  tickets: "Raptors tickets, lower bowl",
  lenses: "Contact lenses",
};
const errand = (at: number, task: string, site?: string, thingId?: string): Source => ({
  kind: "errand",
  at,
  task,
  site,
  thingId,
  thing: thingId ? THING[thingId] : undefined,
});
const calendar = (at: number, item: string): Source => ({ kind: "app", at, app: "Calendar", item });
const you = (at: number): Source => ({ kind: "you", at });
/**
 * A line, as sure as its source makes it (relevance.ts `confidenceFor`) unless it says otherwise: a
 * guess ("an idea"), an estimate ("expected around"), something that changes by the hour (a free
 * table, a price, open slots) carries its own lower `confidence`.
 */
const fact = (id: string, text: string, source: Source, extra: Partial<Fact> = {}): Fact => ({ id, text, source, confidence: confidenceFor(source), ...extra });
const box = (label: string, value: string, link: { page?: string; thing?: string } = {}): Pick<Fact, "box"> => ({ box: { label, value, ...link } });
const s = (text: string, cites: string[] = [], links: Mention[] = []): Sentence => ({ text, cites, links });

const PHOTO = {
  sam: require("@/assets/mepedia/sam.webp"),
  nora: require("@/assets/mepedia/nora.webp"),
  priya: require("@/assets/mepedia/priya.webp"),
  dan: require("@/assets/mepedia/dan.webp"),
  pepper: require("@/assets/mepedia/pepper.webp"),
};

export function buildPages(now: number, set: MepediaDevSet = "default"): Page[] {
  if (set === "empty") return [];
  const ago = (m: number) => now - m * MINUTE;
  // the errands, at the times Things shows them
  const flightAsk = ago(52) - 4_000;
  const flightNotes = flightAsk + 7_000; // "Read your travel notes", 3 s into the Lisbon errand
  const flightPick = ago(52) + 21_000;
  const dinnerNotes = ago(33);
  const dinnerReviews = ago(6);
  const dentistSlots = ago(18);
  const passportLook = now >= dayAt(now, 0, 8, 10) ? dayAt(now, 0, 8, 4) : dayAt(now, -1, 8, 4);
  const tapVisit = dayAt(now, -3, 10);
  const tapDone = dayAt(now, -3, 11, 20);
  const plumbers = dayAt(now, -6, 8, 40);
  const expensesSent = dayAt(now, -2, 16, 48);
  const ticketsAsk = dayAt(now, -9, 12, 0);
  const ticketsStopped = dayAt(now, -5, 18, 12);
  const lensOrder = fixed(8, 14, 20, 6);
  const refundFiled = fixed(9, 24, 14, 14);

  // messages that more than one line came from (one source each, cited by every line it gave)
  const FLIGHT = chat(
    flightAsk,
    FLIGHT_PROMPT,
    "Aisle",
    "I checked 3 sites and found 4 flights that skip the overnight leg, each with an aisle seat open both ways. TAP 1331 is my pick. Nothing is booked until you say so.",
  );
  const ANNEX = chat(
    fixed(8, 28, 18, 12),
    "Somewhere quiet near me. I’m in the Annex, so walking distance is best.",
    "I’m in the Annex",
    "Got it: somewhere quiet, walking distance from the Annex.",
  );
  const BIRTHDAY = chat(
    fixed(9, 12, 20, 40),
    "Maya turns 12 on Nov 3. Remind me to plan something.",
    "Maya turns 12 on Nov 3",
    "I’ll remind you on Oct 20, two weeks before.",
  );
  const AQUARIUM = chat(
    fixed(9, 12, 20, 41),
    "She keeps asking to go to Ripley’s Aquarium, maybe for her birthday.",
    "asking to go to Ripley’s Aquarium",
    "A good one for the 3rd. I’ll look at tickets closer to the date.",
  );
  const SITTER = chat(
    fixed(9, 30, 21, 10),
    "Pepper can stay with Nora while I’m in Lisbon.",
    "Pepper can stay with Nora",
    "Great. I’ll remind you to drop her off in Leslieville on the 11th.",
  );
  const RUNS = chat(
    fixed(8, 16, 9, 12),
    "Sam and I run on Sunday mornings, so nothing before noon.",
    "run on Sunday mornings",
    "I’ll keep Sunday mornings clear.",
  );
  const TICKETS = chat(
    ticketsAsk,
    "Find two tickets for the Raptors home game next Saturday, lower bowl.",
    "the Raptors home game",
    "I’ll watch prices for two in the lower bowl and tell you when there’s a good pair.",
  );
  const OFFSITE = chat(ago(53), "It’s the team offsite, so I’ll expense it.", "the team offsite", "I’ll keep the receipts together for Priya.");
  const LEAD_DESIGN = chat(
    fixed(6, 11, 9, 20),
    "I lead design at Arbour Studio.",
    "I lead design at Arbour Studio",
    "Thanks. I’ll keep that in mind for work trips and expenses.",
  );
  const TEAM_CALL = calendar(fixed(9, 1, 8, 0), "Team call · Tuesdays, 9–10 AM");
  const REFUND = errand(refundFiled, "Asked Air Canada for a refund", "aircanada.com", "refund");
  const PASSPORT_LOOK = errand(passportLook, "Checked her renewal", "canada.ca", "passport");
  const PICK = errand(flightPick, "Ranked your 4 options", "tap.pt", "lisbon");
  const REVIEWS = errand(dinnerReviews, "Read reviews of Casa Lume", undefined, "dinner");
  const TAP_DONE = errand(tapDone, "Kitchen tap fixed", "homestars.com", "tap");
  const PLUMBERS = errand(plumbers, "Compared 3 plumbers", "homestars.com", "tap");
  const EXPENSES = errand(expensesSent, "Sent your travel expenses", undefined, "expenses");

  const pages: Omit<Page, "createdAt" | "updatedAt" | "relevance">[] = [
    // ── you ──────────────────────────────────────────────────────────────────────────────────
    {
      id: "you",
      kind: "person",
      name: "You",
      role: "Your own page",
      lead: [
        s("You live in the Annex and fly out of Pearson.", ["home", "airport"]),
        s("You lead design at Arbour Studio, with the team call on Tuesday mornings.", ["work", "teamcall"]),
        // how you like things done (an aisle seat, a quiet room, no red-eyes) is Your ways' (the founder's split)
        s("It’s what I keep in mind when I do things for you; how you like them done is in Your ways, on my page."),
      ],
      ring: 1,
      facts: [
        fact("home", "Lives in the Annex, Toronto", ANNEX, {
          ...box("Home", "The Annex, Toronto", { page: "home" }),
          used: [{ label: t`Dinner for 4, Friday`, at: dinnerNotes, thingId: "dinner" }],
        }),
        fact(
          "airport",
          "Flies out of Toronto Pearson (YYZ)",
          chat(
            fixed(9, 2, 9, 30),
            "I always fly out of Pearson, never the island airport.",
            "I always fly out of Pearson",
            "Noted. I’ll search from Pearson only.",
          ),
          {
            ...box("Airport", "Toronto Pearson (YYZ)"),
            used: [
              { label: t`Lisbon, Oct 12–15`, at: flightNotes, thingId: "lisbon" },
              { label: t`Air Canada refund`, at: refundFiled, thingId: "refund" },
            ],
          },
        ),
        fact("work", "Leads design at Arbour Studio", LEAD_DESIGN, { ...box("Work", "Design lead, Arbour Studio", { page: "arbour" }) }),
        fact("teamcall", "Team call on Tuesdays, 9 to 10 AM", TEAM_CALL, {
          used: [{ label: t`Dentist, a morning next week`, at: dentistSlots, thingId: "dentist" }],
        }),
        fact(
          "lenses",
          "Wears Acuvue Oasys contacts, a new box every 3 months",
          chat(fixed(5, 14, 20, 0), "Reorder my contact lenses every 3 months.", "every 3 months", "I’ll reorder every 3 months and ask you before I buy."),
          {
            ...box("Lenses", "Acuvue Oasys, every 3 months", { thing: "lenses" }),
            used: [{ label: t`Contact lenses`, at: lensOrder, thingId: "lenses" }],
          },
        ),
        fact(
          "card",
          "Pays for travel with the Visa ending 4242",
          chat(
            fixed(9, 24, 14, 10),
            "Put it back on the Visa ending 4242, that’s my travel card.",
            "Visa ending 4242",
            "I’ll ask Air Canada to refund it to the Visa ending 4242.",
          ),
          {
            sensitive: true,
            used: [{ label: t`Air Canada refund`, at: refundFiled, thingId: "refund" }],
          },
        ),
        fact("penicillin", "Allergic to penicillin", you(fixed(6, 3, 21, 15)), { sensitive: true }),
      ],
      links: [
        { to: "maya", label: t`Your daughter` },
        { to: "sam", label: t`Your partner` },
        { to: "pepper", label: t`Your dog` },
        { to: "nora", label: t`Your sister` },
        { to: "home", label: t`Your home` },
        { to: "arbour", label: t`Where you work` },
        { to: "dentist", label: t`Your dentist` },
        { to: "raptors", label: t`Your team` },
      ],
      draft: "Remember that I ",
    },

    // ── people and pets ──────────────────────────────────────────────────────────────────────
    {
      id: "maya",
      kind: "person",
      name: "Maya",
      role: "Your daughter",
      lead: [
        s("Maya is your daughter.", ["daughter"]),
        s("She turns 12 on Nov 3 and has cello lessons on Thursdays.", ["birthday", "cello"], [{ phrase: "turns 12 on Nov 3", page: "birthday" }]),
        s("Her passport renewal is with Passport Canada, and I check on it every morning.", ["passport"], [{ phrase: "passport renewal", thing: "passport" }]),
      ],
      ring: 1,
      facts: [
        fact(
          "daughter",
          "Your daughter",
          chat(
            fixed(7, 9, 19, 2),
            "Maya, my daughter, needs new cleats before soccer starts.",
            "Maya, my daughter",
            "I’ll find cleats in her size before soccer starts.",
          ),
          {
            ...box("Relation", "Your daughter"),
          },
        ),
        fact("birthday", "Turns 12 on Nov 3", BIRTHDAY, { ...box("Birthday", "Nov 3, turning 12", { page: "birthday" }) }),
        fact("cello", "Cello lessons on Thursdays at 4:30 PM", calendar(fixed(9, 1, 8, 0), "Cello lessons · Thursdays, 4:30–5:15 PM"), {
          ...box("Lessons", "Cello, Thursdays 4:30 PM"),
        }),
        fact("passport", "Passport renewal in progress, expected around Oct 16", PASSPORT_LOOK, {
          ...box("Passport", "Renewal in progress", { thing: "passport" }),
          used: [{ label: t`Maya’s passport renewal`, at: passportLook, thingId: "passport" }],
          // "expected around": Passport Canada's estimate, not a date
          confidence: 0.7,
        }),
        fact("aquarium", "Keeps asking to go to Ripley’s Aquarium", AQUARIUM, { confidence: 0.8 }),
      ],
      links: [
        { to: "you", label: t`Her parent` },
        { to: "sam", label: t`Her other parent` },
        { to: "pepper", label: t`The family dog` },
        { to: "birthday", label: t`Her birthday` },
        { to: "passportca", label: t`Has her passport renewal` },
        { to: "aquarium", label: t`Where she keeps asking to go` },
      ],
      things: ["passport"],
      draft: "About Maya: ",
    },
    {
      id: "sam",
      kind: "person",
      name: "Sam",
      role: "Your partner",
      photo: {
        file: PHOTO.sam,
        caption: "Sam at home, in a photo you sent in Chat",
        source: chat(fixed(6, 20, 10, 6), "This is Sam, by the way.", "This is Sam", "Nice to put a face to the name. I’ll keep this with Sam’s page."),
      },
      lead: [
        s("Sam is your partner.", ["partner"]),
        s(
          "Sam doesn’t eat shellfish and runs with you on Sunday mornings.",
          ["shellfish", "running"],
          [{ phrase: "runs with you on Sunday mornings", page: "running" }],
        ),
        s("Sam is one of the four at Friday’s dinner at Casa Lume.", ["shellfish"], [{ phrase: "Friday’s dinner", thing: "dinner" }]),
      ],
      ring: 1,
      facts: [
        fact("partner", "Your partner", chat(fixed(6, 20, 10, 5), "Sam, my partner, is coming too.", "Sam, my partner", "I’ll book for two."), {
          ...box("Relation", "Your partner"),
        }),
        fact(
          "shellfish",
          "Doesn’t eat shellfish",
          chat(
            fixed(7, 30, 18, 20),
            "Sam doesn’t eat shellfish, so nowhere seafood-heavy.",
            "Sam doesn’t eat shellfish",
            "Noted. I’ll skip seafood places when I book for Sam.",
          ),
          {
            ...box("Food", "No shellfish"),
            used: [{ label: t`Dinner for 4, Friday`, at: dinnerNotes, thingId: "dinner" }],
          },
        ),
        fact("running", "Runs on Sunday mornings", RUNS, { ...box("Sundays", "Running with you", { page: "running" }) }),
        fact(
          "samday",
          "Birthday on Mar 8",
          chat(fixed(3, 1, 12, 0), "Sam’s birthday is Mar 8, find somewhere nice.", "Mar 8", "I’ll find somewhere nice for Mar 8."),
          { ...box("Birthday", "Mar 8") },
        ),
      ],
      links: [
        { to: "you", label: t`Partner` },
        { to: "maya", label: t`Daughter` },
        { to: "casalume", label: t`Friday’s dinner` },
        { to: "running", label: t`Sunday runs with you` },
      ],
      things: ["dinner"],
      draft: "About Sam: ",
    },
    {
      id: "pepper",
      kind: "pet",
      name: "Pepper",
      role: "Your dog, a corgi",
      photo: {
        file: PHOTO.pepper,
        caption: "Pepper at home, in a photo you sent in Chat",
        source: chat(fixed(4, 2, 17, 44), "For the groomer, this is Pepper.", "this is Pepper", "What a face. I’ll send this with the booking."),
      },
      lead: [
        s("Pepper is your corgi, 6 years old.", ["breed"]),
        s("She eats salmon kibble because chicken upsets her, and stays with Nora when you travel.", ["food", "sitter"]),
        s("While you’re in Lisbon, she’s with Nora.", ["sitter"]),
      ],
      ring: 1,
      facts: [
        fact(
          "breed",
          "A corgi, 6 years old",
          chat(fixed(4, 2, 17, 45), "Pepper is a 6 year old corgi, if the groomer asks.", "a 6 year old corgi", "Noted for the groomer."),
          { ...box("Breed", "Corgi, 6 years old") },
        ),
        fact(
          "food",
          "Eats salmon kibble; chicken upsets her",
          chat(
            fixed(5, 22, 19, 5),
            "Only the salmon kibble for Pepper, chicken upsets her.",
            "Only the salmon kibble",
            "Salmon only. I’ll check the label before any order.",
          ),
          { ...box("Food", "Salmon kibble, no chicken") },
        ),
        fact("sitter", "Stays with Nora when you travel", SITTER, { ...box("Sitter", "Nora", { page: "nora" }) }),
      ],
      links: [
        { to: "you", label: t`Her person` },
        { to: "nora", label: t`Her sitter when you travel` },
        { to: "maya", label: t`Family` },
        { to: "lisbon", label: t`With Nora during the trip` },
      ],
      draft: "About Pepper: ",
    },
    {
      id: "nora",
      kind: "person",
      name: "Nora",
      role: "Your sister",
      photo: {
        file: PHOTO.nora,
        caption: "Nora in Riverdale Park, in a photo you sent in Chat",
        source: chat(fixed(8, 2, 16, 30), "Nora and I walked up to Riverdale Park today.", "Nora and I", "Lovely view. I’ll keep this with Nora’s page."),
      },
      lead: [
        s("Nora is your sister.", ["sister"]),
        s("She lives in Leslieville and looks after Pepper when you’re away.", ["leslieville", "lisbonsit"]),
        s("She has Pepper during the Lisbon trip.", ["lisbonsit"]),
      ],
      ring: 2,
      facts: [
        fact("sister", "Your sister", chat(fixed(4, 2, 17, 50), "My sister Nora usually takes her.", "My sister Nora", "Noted: Nora looks after Pepper."), {
          ...box("Relation", "Your sister"),
        }),
        fact(
          "leslieville",
          "Lives in Leslieville",
          chat(fixed(4, 2, 17, 51), "She’s over in Leslieville, so drop-off is easy.", "over in Leslieville", "I’ll plan drop-offs for Leslieville."),
          { ...box("Lives in", "Leslieville") },
        ),
        fact("lisbonsit", "Has Pepper Oct 12–15", kept(SITTER, "stay with Nora while I’m in Lisbon"), { ...box("Pepper", "Oct 12–15", { page: "lisbon" }) }),
      ],
      links: [
        { to: "you", label: t`Her sibling` },
        { to: "pepper", label: t`Stays with her when you travel` },
      ],
      draft: "About Nora: ",
    },
    {
      id: "priya",
      kind: "person",
      name: "Priya",
      role: "Finance at Arbour Studio",
      photo: {
        file: PHOTO.priya,
        caption: "Priya at the team lunch, in a photo you sent in Chat",
        source: chat(fixed(9, 18, 13, 5), "Team lunch with Priya and the design crew.", "Priya", "Looks like a good one."),
      },
      lead: [
        s("Priya runs finance at Arbour Studio and approves your travel expenses.", ["finance"]),
        s("She asked for the receipts as one PDF next time.", ["pdf"]),
      ],
      ring: 2,
      facts: [
        fact("finance", "Approves travel expenses at Arbour Studio", EXPENSES, { ...box("Works at", "Arbour Studio, finance", { page: "arbour" }) }),
        fact(
          "pdf",
          "Wants receipts as one PDF",
          chat(dayAt(now, -2, 17, 30), "Priya says one PDF next time, not six photos.", "one PDF next time", "Next time I’ll send one PDF."),
          { ...box("Prefers", "Receipts as one PDF") },
        ),
      ],
      links: [
        { to: "arbour", label: t`Where she works` },
        { to: "montreal", label: t`The trip’s expenses she approved` },
      ],
      things: ["expenses"],
      draft: "About Priya: ",
    },
    {
      id: "dan",
      kind: "person",
      name: "Dan",
      role: "Plumber at Northside Plumbing",
      photo: {
        file: PHOTO.dan,
        caption: "Dan, from his profile on homestars.com",
        source: PLUMBERS,
      },
      lead: [
        s("Dan is a plumber at Northside Plumbing.", ["dantap"]),
        s(`He replaced your kitchen tap’s cartridge on ${weekday(tapVisit)}, for $180 flat.`, ["dantap", "danflat"], [{ phrase: "kitchen tap", thing: "tap" }]),
      ],
      ring: 3,
      facts: [
        fact("dantap", `Replaced the kitchen tap cartridge on ${weekday(tapVisit)}`, TAP_DONE, {
          ...box("Works at", "Northside Plumbing", { page: "northside" }),
        }),
        fact("danflat", "Charges $180 flat for a visit", PLUMBERS, { ...box("Rate", "$180 flat") }),
      ],
      links: [
        { to: "northside", label: t`Where he works` },
        { to: "home", label: t`Where he fixed the tap` },
      ],
      things: ["tap"],
      draft: "About Dan: ",
    },

    // ── places ───────────────────────────────────────────────────────────────────────────────
    {
      id: "home",
      kind: "place",
      name: "Home",
      role: "In the Annex, Toronto",
      lead: [
        s("Home is in the Annex, Toronto, within walking distance of somewhere quiet to eat.", ["annex"]),
        s("The kitchen tap was replaced this week; Dan from Northside Plumbing did it.", ["kitchentap"], [{ phrase: "kitchen tap", thing: "tap" }]),
      ],
      ring: 1,
      facts: [
        fact("annex", "In the Annex, Toronto", kept(ANNEX, "in the Annex"), { ...box("Area", "The Annex, Toronto") }),
        fact("kitchentap", `Kitchen tap cartridge replaced ${weekday(tapVisit)}`, TAP_DONE, {
          ...box("Last repair", `Kitchen tap, ${weekday(tapVisit)}`, { thing: "tap" }),
        }),
      ],
      links: [
        { to: "you", label: t`Lives here` },
        { to: "northside", label: t`Did the last repair` },
        { to: "dan", label: t`Fixed the kitchen tap` },
      ],
      things: ["tap"],
      draft: "About home: ",
    },
    {
      id: "casalume",
      kind: "place",
      name: "Casa Lume",
      role: "Restaurant near you",
      lead: [
        s("Casa Lume is a restaurant near you with a quiet back room for groups.", ["backroom"]),
        s(
          "It has a table for four free this Friday at 8 PM, and nothing on the menu is shellfish, which matters for Sam.",
          ["friday", "noshell"],
          [{ phrase: "a table for four", thing: "dinner" }],
        ),
      ],
      ring: 2,
      facts: [
        fact("backroom", "Quiet back room for groups", REVIEWS, { ...box("Room", "Quiet back room for groups") }),
        // a free table is true for now: it can go at any moment
        fact("friday", "Table for four free Friday at 8 PM", errand(ago(31), "Searched tables", "opentable.com", "dinner"), {
          ...box("Friday", "Table for four, 8 PM", { thing: "dinner" }),
          confidence: 0.7,
        }),
        fact("noshell", "No shellfish on the menu", REVIEWS, { ...box("Menu", "No shellfish") }),
      ],
      links: [
        { to: "sam", label: t`At Friday’s dinner` },
        { to: "you", label: t`Lives nearby` },
      ],
      things: ["dinner"],
      draft: "About Casa Lume: ",
    },
    {
      id: "dentist",
      kind: "place",
      name: "Bloor Dental",
      role: "Your dentist",
      lead: [
        s("Bloor Dental is your dentist.", ["cleaning"]),
        s(
          "Your cleaning is booked for Tuesday, Oct 6, and I found two mornings next week if you want to move it.",
          ["cleaning", "slots"],
          [{ phrase: "two mornings next week", thing: "dentist" }],
        ),
      ],
      ring: 3,
      facts: [
        fact("cleaning", "Cleaning booked Tue, Oct 6 at 3:30 PM", calendar(fixed(9, 1, 8, 0), "Dental cleaning · Tue, Oct 6, 3:30–4:30 PM"), {
          ...box("Cleaning", "Tue, Oct 6, 3:30 PM"),
        }),
        fact("slots", "Open Tue 9:30 AM and Thu 10 AM next week", errand(dentistSlots, "Found 2 morning slots", "bloordental.ca", "dentist"), {
          ...box("Open", "Tue 9:30 AM, Thu 10 AM", { thing: "dentist" }),
          confidence: 0.65,
        }),
      ],
      links: [{ to: "you", label: t`A patient` }],
      things: ["dentist"],
      draft: "About Bloor Dental: ",
    },
    {
      id: "montreal",
      kind: "place",
      name: "Montreal",
      role: "Your work trip in September",
      lead: [
        s("Montreal was your work trip in September.", ["receipts"]),
        s(
          "The flight home, AC 412, was cancelled, and the refund from Air Canada is still on its way.",
          ["cancelled"],
          [{ phrase: "the refund", thing: "refund" }],
        ),
        s("Your expenses went to Priya.", ["receipts"], [{ phrase: "Your expenses", thing: "expenses" }]),
      ],
      ring: 3,
      facts: [
        fact("cancelled", "Flight AC 412 home was cancelled", REFUND, { ...box("Flight home", "AC 412, cancelled", { thing: "refund" }) }),
        fact("receipts", "6 receipts, $1,284.60, sent to Priya", EXPENSES, { ...box("Expenses", "$1,284.60, 6 receipts", { thing: "expenses" }) }),
      ],
      links: [
        { to: "aircanada", label: t`Cancelled the flight home` },
        { to: "priya", label: t`Approved the expenses` },
        { to: "arbour", label: t`The trip was for work` },
        { to: "noredeyes", label: t`Decided after this trip` },
      ],
      things: ["refund", "expenses"],
      draft: "About Montreal: ",
    },

    // ── work and organizations ───────────────────────────────────────────────────────────────
    {
      id: "arbour",
      kind: "work",
      name: "Arbour Studio",
      short: "Arbour",
      role: "Where you work",
      lead: [
        s("Arbour Studio is where you work, as its design lead.", ["role"]),
        s("The team meets on Tuesday mornings, Priya handles expenses, and Lisbon is the team’s offsite.", ["arbourcall", "offsite"]),
      ],
      ring: 1,
      facts: [
        fact("role", "You’re a design lead there", LEAD_DESIGN, { ...box("Your role", "Design lead") }),
        fact("arbourcall", "Team call on Tuesdays, 9 to 10 AM", TEAM_CALL, { ...box("Team call", "Tuesdays, 9–10 AM") }),
        fact("offsite", "Team offsite in Lisbon, Oct 12–15", OFFSITE, { ...box("Offsite", "Lisbon, Oct 12–15", { page: "lisbon" }) }),
      ],
      links: [
        { to: "you", label: t`Works here` },
        { to: "priya", label: t`Finance` },
        { to: "lisbon", label: t`The team offsite` },
        { to: "montreal", label: t`A work trip` },
      ],
      draft: "About work: ",
    },
    {
      id: "aircanada",
      kind: "org",
      name: "Air Canada",
      role: "Owes you a refund",
      lead: [
        s("Air Canada owes you $386.40 for the cancelled AC 412 from Montreal.", ["owes"]),
        s("They promised it by Monday, Oct 5, and I check every 6 hours.", ["dueby"], [{ phrase: "I check every 6 hours", thing: "refund" }]),
      ],
      ring: 3,
      facts: [
        fact("owes", "Owes you $386.40 for the cancelled AC 412", REFUND, { ...box("Owes you", "$386.40", { thing: "refund" }) }),
        // their promise, not a fact yet
        fact("dueby", "Promised the refund by Mon, Oct 5", REFUND, { ...box("Due by", "Mon, Oct 5"), confidence: 0.75 }),
      ],
      links: [{ to: "montreal", label: t`The cancelled flight` }],
      things: ["refund"],
      draft: "About Air Canada: ",
    },
    {
      id: "tap",
      kind: "org",
      name: "TAP Air Portugal",
      short: "TAP",
      role: "The Lisbon flight I’d pick",
      lead: [
        s("TAP Air Portugal flies TAP 1331, my pick for the Lisbon trip: nonstop, $620 round trip, aisle seats both ways.", ["tap1331", "aisle14c"]),
        s("Nothing is booked until you say yes.", [], [{ phrase: "until you say yes", thing: "lisbon" }]),
      ],
      ring: 3,
      facts: [
        // a fare and an open seat hold for hours, not weeks
        fact("tap1331", "TAP 1331: nonstop, $620 round trip", PICK, { ...box("Flight", "TAP 1331, nonstop", { thing: "lisbon" }), confidence: 0.75 }),
        fact("aisle14c", "Aisle 14C open both ways", errand(ago(52) + 7_000, "Searched flights", "tap.pt", "lisbon"), {
          ...box("Seats", "Aisle 14C both ways"),
          confidence: 0.7,
        }),
      ],
      links: [{ to: "lisbon", label: t`The trip` }],
      things: ["lisbon"],
      draft: BOOK_PROMPT,
    },
    {
      id: "passportca",
      kind: "org",
      name: "Passport Canada",
      role: "Has Maya’s passport renewal",
      lead: [
        s("Passport Canada has Maya’s passport renewal, which should be ready around Oct 16.", ["renewal"]),
        s("I check its status on canada.ca every morning and tell you when it moves.", ["checked"], [{ phrase: "every morning", thing: "passport" }]),
      ],
      ring: 3,
      facts: [
        fact("renewal", "Has Maya’s renewal, ready around Oct 16", PASSPORT_LOOK, {
          ...box("Renewal", "Maya’s, ready around Oct 16", { page: "maya" }),
          confidence: 0.7,
        }),
        fact("checked", "Status checked every morning on canada.ca", PASSPORT_LOOK, {
          ...box("Status", "Checked every morning", { thing: "passport" }),
          used: [{ label: t`Maya’s passport renewal`, at: passportLook, thingId: "passport" }],
        }),
      ],
      links: [{ to: "maya", label: t`Her passport renewal` }],
      things: ["passport"],
      draft: "About Maya’s passport: ",
    },
    {
      id: "northside",
      kind: "org",
      name: "Northside Plumbing",
      short: "Northside",
      role: "Your plumber",
      lead: [
        s(
          `Northside Plumbing fixed your kitchen tap on ${weekday(tapVisit)} for $180, paid on the day.`,
          ["northtap"],
          [{ phrase: "kitchen tap", thing: "tap" }],
        ),
        s("Dan came; they had the earliest slot of the three plumbers I compared.", ["earliest"]),
      ],
      ring: 3,
      facts: [
        fact("northtap", `Fixed the kitchen tap ${weekday(tapVisit)}, $180`, TAP_DONE, {
          ...box("Last job", `Kitchen tap, ${weekday(tapVisit)}`, { thing: "tap" }),
        }),
        fact("earliest", "Earliest of the 3 plumbers I compared", PLUMBERS, { ...box("Plumber", "Dan", { page: "dan" }) }),
      ],
      links: [
        { to: "dan", label: t`Their plumber` },
        { to: "home", label: t`Where they fixed the tap` },
      ],
      things: ["tap"],
      draft: "About Northside Plumbing: ",
    },

    // ── plans ────────────────────────────────────────────────────────────────────────────────
    {
      id: "lisbon",
      kind: "event",
      name: "Lisbon trip",
      short: "Lisbon",
      role: "Oct 12–15, the team offsite",
      lead: [
        s("The Lisbon trip is your team’s offsite, Oct 12–15.", ["dates", "offsitewhy"]),
        s("TAP 1331 is my pick for the flight and waits on your yes.", ["flight"], [{ phrase: "waits on your yes", thing: "lisbon" }]),
        s("Pepper stays with Nora while you’re away.", ["pepperstay"]),
      ],
      ring: 2,
      facts: [
        fact("dates", "Oct 12–15", kept(FLIGHT, "Lisbon, Oct 12–15"), { ...box("Dates", "Oct 12–15") }),
        fact("offsitewhy", "Your team’s offsite", OFFSITE, { ...box("Why", "The team offsite", { page: "arbour" }) }),
        fact("flight", "Flight: TAP 1331, waiting on your yes", PICK, { ...box("Flight", "TAP 1331, not booked yet", { thing: "lisbon" }) }),
        fact("pepperstay", "Pepper stays with Nora", SITTER, { ...box("Pepper", "With Nora", { page: "nora" }) }),
      ],
      links: [
        { to: "arbour", label: t`Your team’s offsite` },
        { to: "tap", label: t`The flight` },
        { to: "pepper", label: t`Stays with Nora` },
        { to: "noredeyes", label: t`Why the flight isn’t overnight` },
      ],
      things: ["lisbon"],
      draft: "About the Lisbon trip: ",
    },
    {
      id: "birthday",
      kind: "event",
      name: "Maya’s birthday",
      short: "Maya’s 12th",
      role: "Nov 3, she turns 12",
      lead: [
        s("Maya’s birthday is Nov 3; she turns 12.", ["bday"]),
        s("You asked me to remind you to plan something, and she keeps asking about Ripley’s Aquarium.", ["bday", "idea"]),
      ],
      ring: 2,
      facts: [
        fact("bday", "Nov 3, she turns 12", BIRTHDAY, { ...box("Date", "Nov 3") }),
        // "maybe": an idea, not a plan
        fact("idea", "An idea: Ripley’s Aquarium", kept(AQUARIUM, "maybe for her birthday"), {
          ...box("Idea", "Ripley’s Aquarium", { page: "aquarium" }),
          confidence: 0.6,
        }),
      ],
      links: [
        { to: "maya", label: t`Turning 12` },
        { to: "aquarium", label: t`An idea for the day` },
      ],
      draft: "For Maya’s birthday, ",
    },
    {
      id: "noredeyes",
      kind: "decision",
      name: "No red-eyes",
      role: "Since the Montreal trip",
      lead: [
        s("No red-eyes is the rule you made after the Montreal trip: no more overnight flights.", ["why"]),
        s("I leave them out of every search, as I did for the Lisbon trip.", ["why"]),
      ],
      ring: 3,
      facts: [
        fact(
          "why",
          "Decided after the Montreal trip",
          chat(
            fixed(9, 25, 8, 30),
            "Never booking a red-eye again after Montreal.",
            "Never booking a red-eye again",
            "Understood. No overnight flights from now on.",
          ),
          {
            ...box("Since", "The Montreal trip", { page: "montreal" }),
            used: [{ label: t`Lisbon, Oct 12–15`, at: ago(52) + 18_000, thingId: "lisbon" }],
          },
        ),
      ],
      links: [
        { to: "montreal", label: t`Decided after this trip` },
        { to: "lisbon", label: t`Applied to this trip` },
      ],
      draft: "About red-eyes: ",
    },

    {
      id: "aquarium",
      kind: "place",
      name: "Ripley’s Aquarium",
      short: "Ripley’s",
      role: "Where Maya keeps asking to go",
      lead: [
        s("Ripley’s Aquarium is where Maya keeps asking to go.", ["wants"]),
        s("You thought of it for her birthday on Nov 3; I’ll look at tickets closer to the date.", ["forbday"]),
      ],
      ring: 3,
      facts: [
        fact("wants", "Maya keeps asking to go", AQUARIUM, { ...box("Who", "Maya", { page: "maya" }), confidence: 0.8 }),
        fact("forbday", "An idea for Maya’s birthday, Nov 3", kept(AQUARIUM, "maybe for her birthday"), {
          ...box("When", "Maybe Nov 3", { page: "birthday" }),
          confidence: 0.6,
        }),
      ],
      links: [
        { to: "maya", label: t`She keeps asking to go` },
        { to: "birthday", label: t`An idea for the day` },
      ],
      draft: "About Ripley’s Aquarium: ",
    },

    // ── interests ────────────────────────────────────────────────────────────────────────────
    {
      id: "raptors",
      kind: "interest",
      name: "Raptors",
      role: "Your team",
      lead: [
        s("The Raptors are your team: you go to a home game or two a season, lower bowl, two seats.", ["games", "seats"]),
        s(`You stopped me watching ticket prices on ${weekday(ticketsStopped)}.`, [], [{ phrase: "watching ticket prices", thing: "tickets" }]),
      ],
      ring: 3,
      facts: [
        // how often you go is my reading of one ask, not something you said
        fact("games", "A home game or two a season", TICKETS, { ...box("Games", "One or two a season"), confidence: 0.6 }),
        fact("seats", "Two seats, lower bowl", kept(TICKETS, "two tickets"), {
          ...box("Seats", "Two, lower bowl", { thing: "tickets" }),
          used: [{ label: t`Raptors tickets, lower bowl`, at: ticketsStopped - 3 * 60 * MINUTE, thingId: "tickets" }],
        }),
      ],
      links: [{ to: "you", label: t`A fan` }],
      things: ["tickets"],
      draft: "About the Raptors: ",
    },
    {
      id: "running",
      kind: "interest",
      name: "Running",
      role: "Sunday mornings with Sam",
      lead: [s("Running is your Sunday-morning habit with Sam, so I keep Sunday mornings clear.", ["sundays"])],
      ring: 3,
      facts: [fact("sundays", "Sunday mornings, with Sam", kept(RUNS, "nothing before noon"), { ...box("When", "Sunday mornings") })],
      links: [{ to: "sam", label: t`Runs with you` }],
      draft: "About running: ",
    },
  ];

  if (set === "imported") {
    // as Import memories adds them (store.importLines), with ids a dev route can name
    const pasted: Source = { kind: "app", at: ago(12), app: "ChatGPT", item: IMPORTED };
    const you = pages.find((p) => p.id === "you")!;
    you.facts = [
      ...you.facts,
      fact("imported-sample-0", "Is training for a half marathon in the spring", pasted),
      fact("imported-sample-1", "Loves Portuguese food, especially bifanas", pasted),
    ];
  }

  return pages.map((p) => {
    const times = [...p.facts.map((f) => f.source.at), ...(p.photo ? [p.photo.source.at] : [])];
    return { ...p, createdAt: Math.min(...times), updatedAt: Math.max(...times), relevance: relevanceOf(p.facts, now) };
  });
}
