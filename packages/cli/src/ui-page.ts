// The page `sylo ui show` prints (docs/specs/commands/v1.md, rule 79): how your Sylo lays out a comparison, choices, a place, a plan, numbers or a written piece
// as a `sylo-ui` block in a reply (the client protocol, rules 265 to 276). The model reads it the first time it wants UI in a run, so the page is
// what teaches a model that has never seen the format: the syntax in a few lines, every component's signature, the actions, the limits and
// two short examples. Its signatures, purposes, actions and limits come from the catalogue in `@sylo/protocol/client/ui`, the same one the
// parser checks blocks against, so the page can't drift from what a block may hold. Only the framing words and the examples are written
// here, and a test reads every example back through that parser.
//
// The page holds only definition text: nothing about the person, the same for everyone on a build (the commands spec's security
// considerations), and it stays near 390 of the loop's estimated tokens (1300 code points): it is read in a run when wanted, never in the prompt's prefix.

// biome-ignore-all lint/security/noSecrets: blocks and signatures written out, which only look random.
import { ONBOARDING_MINOR } from "@sylo/protocol/client/frames";
import { UI_FENCE, UI_LIMITS, type UiComponentEntry, uiActions, uiComponents } from "@sylo/protocol/client/ui";

/**
 * The components a reply's root may hold, in the catalogue's order: every one but the root's own `Stack`, the items, and the cards of 1.24
 * (`Connect`, `Import`), which the device draws in its own words and which the guided start's turns are told of, never this page, and `Brief` and `HeadsUp`, which code writes.
 */
const SHOWN: readonly UiComponentEntry[] = uiComponents.filter(
  (entry) => entry.within === undefined && entry.name !== "Stack" && entry.minor !== ONBOARDING_MINOR && entry.name !== "Brief" && entry.name !== "HeadsUp",
);

/** The components a page lists: `SHOWN` less those that need a capability the format teaches elsewhere (`Map` is taught here). */
const PAGE_COMPONENTS: readonly UiComponentEntry[] = SHOWN.filter((entry) => entry.cap === undefined || entry.cap === "ui_map");

/** `--component`'s values: each component a `Stack` may hold, in lower case. */
export const UI_COMPONENT_NAMES: readonly string[] = SHOWN.map((entry) => entry.name.toLowerCase());

/** What `sylo ui show --component` takes: those components, and the plan page, which code draws from a small input and which is no component of the catalogue. */
export const UI_SHOW_COMPONENTS: readonly string[] = [...UI_COMPONENT_NAMES, "plan"];

/** What one call may print: the whole page, with room to spare. */
export const UI_PAGE_MAX_CHARS = 1600;

const L = UI_LIMITS;

/** Each component's own limits, from the format's, for `--component`, by its name in lower case. */
const LIMITS: Readonly<Record<string, string>> = {
  table: `1 to ${L.tableColumns} columns, 1 to ${L.tableRows} rows below the header; a cell is a string or a number.`,
  options: `1 to ${L.options} options.`,
  place: "Opens in Maps on a tap, after asking.",
  map: `sylo web places draws a map for places near somewhere; write this for places you have. 1 to ${L.mapSpots} spots. Only for 2 to ${L.mapSpots} real places someone might go to, each with its full address: number, street and city ("700 Columbus Ave, San Francisco, CA"), never a neighbourhood or a street alone, or it gets no pin; one place is a Place, a comparison of facts a Table, never both for the same places. Anchor is what they are near, its name and its full address, whenever the person named a place or an address, else their city. Never write coordinates, walk times or distances: the device places and measures. Spot's note is one fact from the page; meta is a short line such as "Wine bar · $$ · till 11"; url, phone and book only from the page you read, book only when a booking page exists; action is @Draft only, ask its button's words. A tap never books, pays or sends.`,
  flight: "Read-only: it never books.",
  fares: `Up to ${L.picks} flights, best first (the first ${L.picksShown} are drawn, the rest counted). A tap sends which one they picked; it books nothing. The whole list is one statement on one line, every Fare inside its one Fares([...]). Say to tap only when the block is in your message.`,
  stays: `Up to ${L.picks} places, best first (the first ${L.picksShown} are drawn, the rest counted). A tap sends which one they picked; it books nothing. The whole list is one statement on one line, every Stay inside its one Stays([...]). Say to tap only when the block is in your message.`,
  checklist: `1 to ${L.checklistItems} items.`,
  timeline: `1 to ${L.timelineSteps} steps.`,
  stats: `1 to ${L.stats} stats.`,
  chart: `1 to ${L.chartPoints} points, as many values as labels.`,
  link: `An https URL of up to ${L.url} characters, opened after asking.`,
  buttons: `1 to ${L.buttons} buttons.`,
  quote: `Up to ${L.quoteBody} characters, \\n for a line break, and up to ${L.quoteFields} fields. The whole piece goes in one Quote, never pasted as messages. Its action opens or edits; to send, add Buttons.`,
};

/** One statement of each component, for `--component`, by its name in lower case; each reads cleanly under a root that holds it. */
export const UI_COMPONENT_EXAMPLES: Readonly<Record<string, string>> = {
  table: 'a = Table([["", "Ryanair", "easyJet"], ["Price", "£48", "£61"]])',
  options: 'a = Options([Option("Padella", "Pasta, £15"), Option("Dishoom", "Indian, £25")])',
  place: 'a = Place("Padella", "6 Southwark St, London", "No bookings")',
  flight: 'a = Flight("easyJet", "U2 8541", "LGW", "LIS", "09:15", "12:00", "£61")',
  map: 'a = Map([Spot("Waystone", "1609 Powell St, San Francisco, CA", "Small plates, live jazz", "Wine bar · $$ · till 11", null, null, "https://book.example/waystone", "Text her this one", @Draft("Waystone on Powell, 8?")), Spot("Bar Agricole", "355 11th St, San Francisco, CA")], "Wine bars near Chez Brando", Anchor("Chez Brando", "775 Filbert St, San Francisco, CA"))',
  fares:
    'a = Fares([Fare("TAP", "LHR", "LIS", "07:05", "09:45", "2h 40m", "Nonstop", "£89", "Cabin bag only", "Kayak"), Fare("easyJet", "LGW", "LIS", "09:15", "12:00", "2h 45m", "Nonstop", "£61", "Bag extra", "Kayak")], "Sat 31 Oct")',
  stays:
    'a = Stays([Stay("Memmo Alfama", "Alfama", "€180 a night", "4.7", "Free cancellation", "Booking.com"), Stay("Casa Bairro", "Chiado", "€145 a night", "4.5", "Room only", "Booking.com")])',
  checklist: 'a = Checklist("Packing", ["Passport", "Charger"])',
  timeline: 'a = Timeline([Step("09:00", "Standup"), Step("13:00", "Lunch", "Padella")])',
  stats: 'a = Stats([Stat("Spent", "£412", "-8%"), Stat("Steps", 9120)])',
  chart: 'a = Chart("bar", ["Mon", "Tue", "Wed"], [3, 5, 2], "Runs")',
  link: 'a = Link("https://www.gov.uk/passport-fees", "Passport fees", "Prices for 2026")',
  buttons: 'a = Buttons([Button("Book it"), Button("Other days")])',
  quote: 'a = Quote("email", "Hi Ana,\\n\\nLunch at 1?\\n\\nThanks,\\nJack", [["To", "Ana Diaz"], ["Subject", "Friday"]])',
};

/** The two blocks the page shows: a comparison with quick replies, and choices, one with a drafted message. */
export const UI_PAGE_EXAMPLES: readonly string[] = [
  ["root = Stack([t, b])", 't = Table([["", "Ryanair", "easyJet"], ["Bag", "extra", "free"]])', 'b = Buttons([Button("Hold easyJet")])'].join("\n"),
  ["root = Stack([o])", 'o = Options([Option("Padella", "Pasta"), Option("Dishoom", null, @Draft("Book Dishoom"))])'].join("\n"),
];

/** The block the page adds for `Map`: a note skipped with `null`, a title and where they are near. */
export const UI_MAP_EXAMPLE: string = [
  "root = Stack([m])",
  'm = Map([Spot("Waystone", "1609 Powell St, SF", null, "Wine bar · $$"), Spot("Bar Agricole", "355 11th St, SF")], "Wine bars", Anchor("Chez Brando", "775 Filbert St, SF"))',
].join("\n");

/** The block `uiGlance` shows: a table and a place, the two a reply most often lays out, under a root that lists them. */
export const UI_GLANCE_EXAMPLE: string = ["root = Stack([t, p])", 't = Table([["", "A", "B"], ["Price", "$5", "$7"]])', 'p = Place("Name", "Address")'].join(
  "\n",
);

/** The components `uiGlance` gives the form of; the page and `--component` have every one. */
const GLANCE: readonly string[] = ["Options", "Checklist", "Timeline", "Stats", "Chart", "Buttons"];

const fenced = (body: string): string => `\`\`\`${UI_FENCE}\n${body}\n\`\`\``;

/** An action's line: `@Reply` is the one that needs its rule spelt out, since it fails on any words but its button's. */
const actionLine = (action: (typeof uiActions)[number]): string => (action.name === "Reply" ? `${action.signature} only with its own label` : action.signature);

/** The whole page, without `--component`. */
export function uiPage(): string {
  return [
    "A short line that stands alone, then one block.",
    "One statement a line, root first; strings in double quotes; arguments by position, null skips one.",
    `Components: ${PAGE_COMPONENTS.map((entry) => entry.signature).join("; ")}. Row one of a table is its header. A draft or note goes whole in one Quote.`,
    `Actions, last in an Option or Button (none sends its label): ${uiActions.map(actionLine).join("; ")}.`,
    `Limits: ${L.statements} lines; text ${L.text}, titles ${L.title}; Table ${L.tableColumns}×${L.tableRows}; Options ${L.options}, Buttons ${L.buttons}, Stats ${L.stats}, lists ${L.timelineSteps}.`,
    "Map: no coordinates; --component map has the rules.",
    "A tap never approves or pays.",
    ...UI_PAGE_EXAMPLES.map(fenced),
    fenced(UI_MAP_EXAMPLE),
  ].join("\n");
}

/**
 * The format in a glance, for a message that hands the model what a reply may lay out (a task's result): one real block and the forms of the components
 * a reply most often needs, so that a model which has not read the page still writes a block that draws. It is a reference, never an instruction to use it.
 */
export function uiGlance(): string {
  const forms = SHOWN.filter((entry) => GLANCE.includes(entry.name)).map((entry) => entry.signature);
  return [
    `If laying them out beats saying them, a UI block is written like this, after a line of words:`,
    fenced(UI_GLANCE_EXAMPLE),
    `Also ${forms.join(", ")}. sylo ui show has the rest.`,
  ].join("\n");
}

/**
 * The input of a plan page, written for the model: `sylo ui show --component plan` prints it and the routines that draw a plan point there, so the form
 * is told once. Short names, because the model writes it every day.
 */
export const PLAN_INPUT_HELP = [
  "Write the input as one JSON object on a single line, and no other words. Leave out what you don't have; never invent an event, a time or a number.",
  '{"for":"day","date":"YYYY-MM-DD","top":[{"key":"a-slug","text":"up to 3 priorities","src":["id"]}],"events":[{"at":"09:30","to":"10:00","title":"Standup","note":"with Sam"}],"tasks":[..],"heads":[..up to 3 things to watch],"ideas":[..up to 3 things Sylo can do about an entry above, citing its src],"weather":"14° and rain after 4"}',
  'For a week: {"for":"week","date":"today, YYYY-MM-DD","top":[..],"days":[{"day":"YYYY-MM-DD","events":[..],"note":"a day in a few words","heads":"what to watch that day"}],"heads":[..]}',
  '"at" and "to" are the times as the calendar gives them, in their zone; an event with no "at" is all day.',
  'List every event in "events"; code sorts them and shows overlaps and free time. "top" is what matters most that is not already an event; "tasks" never repeats it. "ideas" is for a day only.',
  'Every "top", "tasks", "heads" and "ideas" entry is {"key","text","src"}; a string is dropped. "key" is a slug, the same each time; "text" states the facts (amount, date, time) in at most 140 characters (weather 60). "src" is the id of the one mail, note, to-do or event it is about, as printed (a note: the # number, not its check); one with none is not shown, an idea included.',
].join("\n");

/**
 * The input of a brief (the Morning plan, Weekly brief and Monthly brief), written for the model. Code draws the card, its weather and its hours from a
 * forecast, so none of that is written: the model chooses a place, a theme and the items, each citing the one mail, event or tracked thing it is about.
 */
export const BRIEF_INPUT_HELP = [
  "Write the input as one JSON object on a single line, and no other words. Leave out what you don't have; never invent an item, a time or a number.",
  '{"for":"day","date":"YYYY-MM-DD","place":"a city by its name alone","theme":{"title":"2 to 4 words naming this day","motif":"slow|busy|travel|deadline|social"},"items":[{"key":"a-slug","kind":"package|calendar|booking|waiting|travel|bill|other","title":"short title","detail":"one fact","time":"7:00 pm","src":["id"]}]}',
  'For a week: {"for":"week","date":"today","place":..,"theme":..,"days":[{"day":"YYYY-MM-DD","items":[..]}]}. For a month: {"for":"month","date":"today","place":..,"theme":..,"items":[{"key","kind","title","date":"YYYY-MM-DD","src"}]}.',
  "At most 6 items a day, 12 for a month: what needs them from their mail, calendar and the things they track (a package, a booking, a bill, a reply they wait on). Never one of their own notes, to-dos or reminders, and never the weather: code draws the sky, the temperatures and the hours from a forecast.",
  '"place" is where they are, a city by its name alone; leave it out when you are not sure. "theme" is what the day is about, from what is in it. "title" and "detail" state the facts (what, the amount, the date); "time" is as the mail or calendar says it. Every item cites in "src" the id of the one mail, event or tracked thing it is about, as printed; one with none is not shown.',
].join("\n");

/** What `sylo ui show --component plan` prints: a plan page is not written as a block, but as the input of one, in a fence code draws the page from. */
function planPage(): string {
  return [
    "A plan page for a day or a week: you write its input and code draws the page.",
    "Reply with a fenced block named sylo-plan that holds the input, and code draws the page in its place. Write no table, list or timeline of your own.",
    "The page has no button or link.",
    PLAN_INPUT_HELP,
  ].join("\n");
}

/** One component's signature, purpose, items, limits and an example, for `--component` with one of `UI_COMPONENT_NAMES`, or the plan page's input for `plan`. */
export function uiComponentPage(name: string): string {
  if (name === "plan") {
    return planPage();
  }
  const entry = PAGE_COMPONENTS.find((candidate) => candidate.name.toLowerCase() === name);
  if (entry === undefined) {
    throw new Error(`no component ${name}`);
  }
  const items = uiComponents.filter((candidate) => candidate.within === entry.name);
  return [
    `${entry.signature}: ${entry.purpose}.`,
    ...items.map((item) => `${item.signature}: ${item.purpose}.`),
    LIMITS[name] ?? "",
    fenced(`root = Stack([a])\n${UI_COMPONENT_EXAMPLES[name] ?? ""}`),
  ]
    .filter((line) => line !== "")
    .join("\n");
}
