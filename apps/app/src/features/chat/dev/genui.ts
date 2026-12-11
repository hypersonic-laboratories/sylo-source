/**
 * Dev states for replies that lay something out (`sylo-ui` blocks, features/chat/ui), at /chat?state=<name> and ?autoplay=<name>, and their
 * lab entries.
 *
 *   ui-flights       a comparison table and two quick replies ("Cheapest way to Lisbon on Friday morning?")
 *   ui-fares         four flights as one list with hairline rows, the lowest fare and the fastest called out; a tap sends it
 *   ui-stays         four places to stay as one list
 *   ui-faresLong     long names with prices as a model writes them ("$1,313.99 total with taxes")
 *   ui-staysLong     the same for stays, with dates and cancellation terms in the note
 *   ui-faresMany     eight flights: six rows and "and 2 more"
 *   ui-stayOne       a lone result, which has no call-out
 *   ui-dinner        three options and a place, with words before and after
 *   ui-plan          a day's timeline, a checklist and quick replies
 *   ui-money         stats and a bar chart
 *   ui-events        two wide day-plan tables (Time, What, Where, Cost) that scroll sideways
 *   side-long-title  a side chat with a long name open and empty: its composer hint ("Message in ...") stays on one line, centred
 *   ui-links         a table whose cells are web addresses: each a link, shown short; a bare address in the words around it
 *   ui-quote<Kind>   a written piece whole on one card (Email with To and Subject, Message, Note, Post); ui-quotes shows all four
 *   ui-quote-split   the email draft as the loop sent it before Quote: a bubble a paragraph, for comparison
 *   ui-tagged        a list written between <sylo ui show> and </sylo> tags (owner-asks-8: it showed as words), drawn as a block; autoplay-ui-tagged streams it
 *   todo-replies     an add and an undo closing with the count, and a table under a fence named `sylo` (owner-asks-9); autoplay-todo-table streams the table
 *   ui-sources       a reply with a closing line of four links and one with a lone link: a pill that opens the list, and a lone chip
 *   ui-table-malformed  a Table the model wrote with rows in parentheses: drawn as a real table, not a run of its strings
 *   ui-table-weekdays  a four-column table of holidays with weekday names: no word breaks inside a cell at any width
 *   ui-all           every exchange, one after another
 *   chips-history    three turns, each with a row of quick replies under it: only the last row is drawn; chips-answered is the same once the last row was answered, so none is
 *   heads-up         an urgent email as the inbox watch tells it: the sender and why, the subject, and four taps (a message with no prompt)
 *   heads-up-security  the same for a security alert, whose sender's address has a hyphen in its domain and must not be a link
 *   autoplay-ui-<x>  the same reply streamed: the shell, its skeletons, each component as its line lands (&pace=0.5 slows it)
 */
import { normalizeUiText } from "@sylo/protocol/client/ui";

import { useSideChats } from "@/features/sidechats/store";
import { ev, stream } from "@/mock/build";
import type { Scenario } from "@/mock/events";

import { fenced, replyText, SAMPLE_BLOCKS, SAMPLE_REPLIES, type SampleReply } from "../ui/samples";
import type { DevStates, LabRoute } from "./types";

/** A laid-out reply as a turn: a short ledger-less answer whose words stream as the loop's would. */
function uiScenario(id: string, reply: SampleReply): Scenario {
  const text = stream(500, replyText(reply), 31, 46);
  return {
    id,
    prompt: reply.prompt,
    events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })],
  };
}

/** The words `headsUpText` (@sylo/loop) writes for an urgent email, as the chat gets them: the sender and why, the subject, and the four taps. */
function headsUp(heading: string, subject: string, who: string): string {
  return [
    heading,
    subject,
    "",
    "```sylo-ui",
    "root = Stack([c])",
    `c = Buttons([Button("Reply", @Draft("Reply to ${who} about ${subject}:")), Button("Remind me tomorrow"), Button("Open in Gmail", @OpenUrl("https://mail.google.com/mail/u/0/#inbox/m1")), Button("Ignore")])`,
    "```",
  ].join("\n");
}

const HEADS_UP = headsUp(
  "**Skyline Air** (alerts@skyline-air.example.com) · travel",
  "Your flight SK 482 has changed: new departure 6:10 AM tomorrow",
  "Skyline Air",
);

/** A security heads-up whose address has a hyphen in its domain: the address is the sender's words, shown whole and never as a link. */
const HEADS_UP_SECURITY = headsUp(
  "**PayPal** (service@paypal-secure.example.net) · security",
  "Security alert: new sign-in to your account from Lagos",
  "PayPal",
);

const NAMES = [
  "flights",
  "fares",
  "stays",
  "faresLong",
  "staysLong",
  "faresMany",
  "stayOne",
  "dinner",
  "plan",
  "money",
  "events",
  "links",
  "quoteEmail",
  "quoteMessage",
  "quoteNote",
  "quotePost",
  "headsUp",
] as const;

/**
 * The reply a written piece got before `Quote` (rule 983): the loop sends each paragraph as a message of its own, so the email's greeting,
 * body and sign-off land as separate bubbles with nothing to say it is an email. Kept to compare against `ui-quoteEmail`.
 */
const SPLIT_EMAIL = [
  "Here it is:",
  "Hi Marrielle,",
  "Thanks for the nudge. I'm still waiting on the three things I asked for on Wednesday before I can enable Make Payments: the final 2025 R&D credit calculation, the estimated payroll benefit, and when it would start applying to payroll.",
  "Once I have those I'll add your account to the Make Payments section the same day.",
  "Thanks,\nJack",
  'Still no date in it for switching it on, just "same day". Want one in there, or shall I leave it?',
];

function splitScenarios(): Scenario[] {
  return SPLIT_EMAIL.map((text, i) => {
    const words = stream(500, text, 31 + i, 46);
    return {
      id: `ui-quote-split-${i}`,
      ...(i === 0 ? { prompt: "Show me here" } : {}),
      events: [ev(0, { type: "turn.started", trigger: "message" }), ...words.events, ev(words.end + 300, { type: "turn.completed" })],
    };
  });
}

/** A reply as a model wrote it after reading `sylo ui show`: the block between the command's name as a tag, which every surface draws as the block. */
const TAGGED: Scenario = {
  id: "ui-tagged",
  prompt: "What's on my to-do list?",
  events: (() => {
    const text = stream(
      500,
      [
        "Two from you, plus a bunch of reminders:",
        "<sylo ui show>",
        "root = Stack([c])",
        'c = Checklist("To do", ["Buy oat milk", "Call the plumber", "Drink water, every 2 hours", "Connect your email"])',
        "</sylo>",
        "That is 12 on your To Do.",
      ].join("\n"),
      31,
      46,
    );
    return [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })];
  })(),
};

/** A plain reply as a turn, its words streamed as the loop's would be. */
function replyScenario(id: string, prompt: string, reply: string): Scenario {
  const text = stream(500, reply, 31, 46);
  return { id, prompt, events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })] };
}

/**
 * The to-do replies of owner-asks-9, as a model writes them from a tool's answer: an add and an undo that close with the count in neutral nouns (it said
 * "Their Tasks To Do now has 8 ... things they added" before), and a comparison drawn as a table under a fence named `sylo` (a code box of pipes before).
 */
const TODO_REPLIES: readonly Scenario[] = [
  replyScenario(
    "todo-add",
    "Add book a flu shot to my to-dos",
    "Added, it's on your list.\n\nTasks To Do: 8 (1 reminder, 4 added, 3 first steps from the app).",
  ),
  replyScenario(
    "todo-undo",
    "Undo that, buy oat milk is not done yet",
    "Put back, oat milk is on your list again.\n\nTasks To Do: 9 (1 reminder, 5 added, 3 first steps from the app).",
  ),
  replyScenario(
    "todo-table",
    "What is a good time of year to visit Lisbon?",
    [
      "Late spring or early autumn, hands down. May, June and September give you warm days without the summer crush.",
      "",
      "```sylo",
      "| When | What it's like |",
      "|---|---|",
      "| Apr–May | Mild, ~20°C, blossoms, fewer crowds |",
      "| Jun | Warm and lively, Festas de Lisboa all month |",
      "| Sep | Sea still warm, days calm, grape harvest |",
      "| Jul–Aug | Hot (30°C+) and packed, book everything early |",
      "```",
      "",
      "If you want beach time too, September's the sweet spot.",
    ].join("\n"),
  ),
];

/** A reply and the row of quick replies the loop writes under it (`chipsText`): its own message, nothing but a block of buttons. */
function chipsTurn(id: string, prompt: string, reply: string, chips: readonly string[]): Scenario[] {
  const row = `\`\`\`sylo-ui\nroot = Stack([b])\nb = Buttons([${chips.map((c) => `Button("${c}")`).join(", ")}])\n\`\`\``;
  return [replyScenario(id, prompt, reply), replyScenario(`${id}-chips`, "", row)];
}

const CHIPS_THREAD: readonly Scenario[] = [
  ...chipsTurn("chips-1", "Can you find me a flight to Lisbon?", "There is a nonstop at 12:30pm on Friday for $313.", ["Hold it", "Other days"]),
  ...chipsTurn("chips-2", "What about other days?", "Thursday has a 9:05am for $289, and Saturday a 2:10pm for $341.", ["Take Thursday", "Take Saturday"]),
  ...chipsTurn("chips-3", "Thursday works, thanks", "Held it for you until 6pm today. Want a hotel near the old town too?", ["Find a hotel", "Not now"]),
];

const SOURCES_TEXT = [
  "OpenCode's plugin loading changed in the last release: plugins now resolve from the project folder first, and a failed load no longer stops the session.",
  "",
  "[The New Stack](https://thenewstack.io/opencode-plugins/), [xenospectrum](https://xenospectrum.com/opencode-update/), [SecurityBrief](https://securitybrief.com.au/story/opencode), [OpenCode issue #3281](https://github.com/sst/opencode/issues/3281)",
  "",
  "The cheapest nonstop SFO to JFK on Friday is $212, leaving 6:05 am.",
  "",
  "[SFO to JFK on Skiplagged](https://skiplagged.com/flights/SFO/JFK)",
].join("\n");
const SOURCES_STREAM = stream(500, SOURCES_TEXT, 31, 46);
const SOURCES: Scenario = {
  id: "sources",
  prompt: "What changed in OpenCode's plugins, and what is the cheapest flight SFO to JFK?",
  events: [ev(0, { type: "turn.started", trigger: "message" }), ...SOURCES_STREAM.events, ev(SOURCES_STREAM.end + 300, { type: "turn.completed" })],
};

// words, a table card and the closing Sources paragraph: the pill stands after the card
const SOURCES_CARD_TEXT = [
  "Two ways to Lisbon on Friday, side by side.",
  "",
  "```sylo-ui",
  SAMPLE_BLOCKS.table,
  "```",
  "",
  "[Ryanair](https://www.ryanair.com/), [easyJet](https://www.easyjet.com/), [Skyscanner](https://www.skyscanner.net/)",
].join("\n");
const SOURCES_CARD_STREAM = stream(500, SOURCES_CARD_TEXT, 31, 46);
const SOURCES_CARD: Scenario = {
  id: "sources-card",
  prompt: "Cheapest way to Lisbon on Friday morning?",
  events: [ev(0, { type: "turn.started", trigger: "message" }), ...SOURCES_CARD_STREAM.events, ev(SOURCES_CARD_STREAM.end + 300, { type: "turn.completed" })],
};

/** A Table written with parentheses for rows and its last bracket left open, as the loop commits it: the repair has made it a real table. */
const TABLE_MALFORMED: Scenario = {
  id: "ui-table-malformed",
  prompt: "Cheapest way to Lisbon on Friday morning?",
  events: (() => {
    const written = [
      "Two good options:",
      fenced(
        [
          "root = Stack([t])",
          't = Table(("", "Ryanair FR812", "easyJet U2 8541"), ("Departs", "06:40 STN", "09:15 LGW"), ("Bag", "+£25", "Included"), ("Price", "£48", "£61"), "Friday"',
        ].join("\n"),
      ),
    ].join("\n");
    const text = stream(500, normalizeUiText(written), 31, 46);
    return [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })];
  })(),
};

/** A holiday table whose Day column holds "Wednesday": each column holds its longest word whole, and a table too wide for the card scrolls. */
const TABLE_WEEKDAYS: Scenario = {
  id: "ui-table-weekdays",
  prompt: "Public holidays in Spain this winter?",
  events: (() => {
    const text = stream(
      500,
      [
        "Here they are:",
        "",
        "| Date | Day | Holiday | Where |",
        "|--|--|--|--|",
        "| 8 December 2026 | Tuesday | Immaculate Conception | Nationwide |",
        "| 25 December 2026 | Friday | Christmas Day | Nationwide |",
        "| 1 January 2027 | Friday | New Year's Day | Nationwide |",
        "| 6 January 2027 | Wednesday | Epiphany | Nationwide |",
      ].join("\n"),
      31,
      46,
    );
    return [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })];
  })(),
};

export const DEV: DevStates = {
  "ui-table-weekdays": (ctx) => void ctx.seed(TABLE_WEEKDAYS),
  "ui-table-malformed": (ctx) => void ctx.seed(TABLE_MALFORMED),
  // three turns, each with its row of quick replies under it: only the last turn's row is drawn (chips-row.ts withoutStaleChips)
  "chips-history": (ctx) => {
    for (const scenario of CHIPS_THREAD) ctx.seed(scenario);
  },
  // the same thread once the person has answered the last row: no row is left
  "chips-answered": (ctx) => {
    for (const scenario of CHIPS_THREAD) ctx.seed(scenario);
    ctx.user("Yes please, near the old town");
  },
  "todo-replies": (ctx) => {
    for (const scenario of TODO_REPLIES) ctx.seed(scenario);
  },
  "todo-add": (ctx) => void ctx.seed(TODO_REPLIES[0] as Scenario),
  "todo-undo": (ctx) => void ctx.seed(TODO_REPLIES[1] as Scenario),
  "todo-table": (ctx) => void ctx.seed(TODO_REPLIES[2] as Scenario),
  "autoplay-todo-table": (ctx) => void ctx.play(TODO_REPLIES[2] as Scenario),
  "ui-sources": (ctx) => void ctx.seed(SOURCES),
  "ui-sources-card": (ctx) => void ctx.seed(SOURCES_CARD),
  "ui-tagged": (ctx) => void ctx.seed(TAGGED),
  "autoplay-ui-tagged": (ctx) => void ctx.play(TAGGED),
  ...Object.fromEntries(NAMES.map((name) => [`ui-${name}`, (ctx) => void ctx.seed(uiScenario(`ui-${name}`, SAMPLE_REPLIES[name]))])),
  ...Object.fromEntries(NAMES.map((name) => [`autoplay-ui-${name}`, (ctx) => void ctx.play(uiScenario(`ui-${name}`, SAMPLE_REPLIES[name]))])),
  "heads-up": (ctx) => {
    const text = stream(500, HEADS_UP, 31, 46);
    ctx.seed({ id: "heads-up", events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })] });
  },
  "heads-up-security": (ctx) => {
    const text = stream(500, HEADS_UP_SECURITY, 31, 46);
    ctx.seed({
      id: "heads-up-security",
      events: [ev(0, { type: "turn.started", trigger: "message" }), ...text.events, ev(text.end + 300, { type: "turn.completed" })],
    });
  },
  "ui-quote-split": (ctx) => {
    for (const scenario of splitScenarios()) ctx.seed(scenario);
  },
  "ui-quotes": (ctx) => {
    for (const name of ["quoteEmail", "quoteMessage", "quoteNote", "quotePost"] as const) ctx.seed(uiScenario(`ui-${name}`, SAMPLE_REPLIES[name]));
  },
  "side-long-title": () => {
    const now = Date.now();
    const id = "dev-long-side";
    useSideChats.setState((s) => ({
      threads: [
        {
          id,
          title: "Bison MacBook Pro dev setup and the long list of things to try",
          named: true,
          createdAt: now,
          updatedAt: now,
          pinned: false,
          archived: false,
          unread: false,
          parked: { items: [], conversationId: null, draft: "" },
        },
        ...s.threads.filter((t) => t.id !== id),
      ],
    }));
    useSideChats.getState().open(id);
  },
  "ui-all": (ctx) => {
    for (const name of NAMES) ctx.seed(uiScenario(`ui-${name}`, SAMPLE_REPLIES[name]));
  },
} satisfies DevStates;

export const LAB: LabRoute[] = [
  { href: "/lab?section=genui", label: "generative UI · every component, complete, streaming and failed" },
  { href: "/chat?state=ui-flights", label: "generative UI · a comparison table and quick replies" },
  { href: "/chat?state=ui-fares", label: "generative UI · flights to pick, one list" },
  { href: "/chat?state=ui-stays", label: "generative UI · places to stay to pick, one list" },
  { href: "/chat?autoplay=ui-fares", label: "generative UI · flights streaming in" },
  { href: "/chat?state=ui-dinner", label: "generative UI · options and a place, words around them" },
  { href: "/chat?state=ui-plan", label: "generative UI · a day's plan, a checklist" },
  { href: "/chat?state=ui-money", label: "generative UI · stats and a chart" },
  { href: "/chat?state=ui-events", label: "generative UI · wide day-plan tables that scroll sideways" },
  { href: "/chat?state=ui-all", label: "generative UI · every reply" },
  { href: "/chat?state=ui-quotes", label: "generative UI · written pieces whole on one card (email, message, note, post)" },
  { href: "/chat?state=ui-quote-split", label: "generative UI · an email draft split into bubbles, as before Quote" },
  { href: "/chat?state=chips-history", label: "quick replies · three turns, only the last turn's row is offered" },
  { href: "/chat?autoplay=ui-plan", label: "generative UI · a plan streaming in (shell, skeletons, components)" },
];
