/**
 * The ideas the sample-data build shows (invented people, never anyone's real ones): a day's list for someone your Sylo knows, and the
 * getting-started set for someone it has just met. Best first, as a list would come.
 */
import type { Idea } from "./shape";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

type Seed = Omit<Idea, "id" | "at"> & { ago: number };

const KNOWN: Seed[] = [
  {
    section: "time",
    icon: "newspaper",
    title: "I can draft your reply to Kunwar",
    body: "His second follow-up came in at 2:18 AM and is still unread. I'll have a short answer ready for you to read.",
    origin: "email",
    ago: 3 * HOUR,
    why: "Kunwar wrote twice about the offsite budget, and the second message, at 2:18 AM, is still unread. You usually answer him within a day.",
    basis: ["From your email: Kunwar, “Offsite budget”, Thursday", "From what you've told me: Kunwar runs the offsite"],
    does: [
      { name: "A draft reply", line: "Short, in your voice, ready for you to read before it goes anywhere." },
      { name: "The figures he asked for", line: "Pulled from his last two messages." },
    ],
  },
  {
    section: "money",
    icon: "coin",
    title: "I can find subscriptions you forgot",
    body: "Three charges look like trials that rolled over: a language app, a cloud drive and a magazine.",
    origin: "email",
    ago: 1 * DAY,
    why: "Three receipts in the last two months come from services you never mentioned, and each one repeats.",
    basis: ["From your email: three receipts since August", "No facts of yours mention them"],
    does: [
      { name: "A list of what repeats", line: "Each charge, how often, and when it last went through." },
      { name: "A way out for each", line: "The cancel page or the address to write to. Nothing is cancelled without your OK." },
    ],
  },
  {
    section: "shopping",
    icon: "shop",
    title: "I can find a carry-on under $150",
    body: "You said the zipper on yours gave out in Lisbon. I'll compare five that people still like after a year.",
    origin: "chat",
    ago: 2 * DAY,
    why: "You told me in a chat last week that your carry-on broke, and you fly again in March.",
    basis: ["You said: “my zipper just gave out”, Oct 9", "From what you've told me: a trip to Lisbon in March"],
    does: [
      { name: "Five to compare", line: "Price, weight, and how they hold up after a year of use." },
      { name: "My pick", line: "One, with the reason." },
    ],
  },
  {
    section: "health",
    icon: "hospital",
    title: "I can book your dental check-up",
    body: "Your last visit was 14 months ago, and you wanted it done before the trip.",
    origin: "notes",
    ago: 2 * DAY,
    why: "Your facts say the last check-up was in August last year, and that you wanted a new one before you travel.",
    basis: ["From what you've told me: “Dentist, last seen Aug 2025”", "From what you've told me: a trip in March"],
    does: [
      { name: "Three times that suit you", line: "Mornings in the next two weeks, from your usual dentist." },
      { name: "The booking, once you pick", line: "Asked of you first, as every booking is." },
    ],
  },
  {
    section: "people",
    icon: "heart",
    title: "I can plan Maya's birthday",
    body: "It's in nine days. I'll suggest three things that fit what she likes and what you usually spend.",
    origin: "notes",
    ago: 3 * DAY,
    why: "Maya's birthday is on the 25th in your facts, and the last two years you looked for a gift in the final week.",
    basis: ["From what you've told me: Maya, birthday on Oct 25", "From what you've told me: she likes ceramics and long walks"],
    does: [
      { name: "Three ideas", line: "With a price and where to get each." },
      { name: "A reminder the day before", line: "So it doesn't slip." },
    ],
  },
  {
    section: "time",
    icon: "calendar",
    title: "I can renew your passport for March",
    body: "It runs out in April, and renewals are taking about eight weeks right now.",
    origin: "notes",
    ago: 4 * DAY,
    why: "Your facts give April as the passport's end, and a trip is planned for March. Eight weeks back from March is this week.",
    basis: ["From what you've told me: “Passport expires Apr 2027”", "From what you've told me: a trip in March"],
    does: [
      { name: "What to bring", line: "The forms, the photo rules and the fee, on one page." },
      { name: "A reminder to post it", line: "On Friday, with the address." },
    ],
  },
  {
    section: "money",
    icon: "phone",
    title: "I can find you a cheaper phone plan",
    body: "Your last two bills went up by $6. Plans with the same data start lower.",
    origin: "email",
    ago: 4 * DAY,
    why: "Your last two phone bills each rose by six dollars, and the data you use is well under what you pay for.",
    basis: ["From your email: two bills from your carrier, Sep and Oct"],
    does: [{ name: "Two cheaper plans", line: "With what you'd keep and what you'd lose." }],
  },
  {
    section: "projects",
    icon: "books",
    title: "I can digest your reading list weekly",
    body: "You saved eleven articles and read two. I'll sum up the rest in five minutes of reading.",
    origin: "chat",
    ago: 5 * DAY,
    why: "You asked me to save articles for later, and eleven are still waiting.",
    basis: ["You said: “save this for later”, eleven times since September"],
    does: [
      { name: "A digest", line: "One page a week, the best three first." },
      { name: "What to skip", line: "The ones that repeat each other." },
    ],
  },
  {
    section: "people",
    icon: "food",
    title: "I can book a table with the Hendersons",
    body: "You wanted to see them before the end of the month. Saturdays are the easiest for both of you.",
    origin: "tasks",
    ago: 5 * DAY,
    why: "A task of yours, “See the Hendersons”, has sat open for three weeks, and your Saturdays are free.",
    basis: ["On your list: “See the Hendersons”, open since Sep 25"],
    does: [{ name: "Three places", line: "Close to both of you, with a table free that Saturday." }],
  },
  {
    section: "projects",
    icon: "design",
    title: "I can outline your design handoff note",
    body: "You've talked it through in three chats. One page of what's decided and what's still open.",
    origin: "chat",
    ago: 6 * DAY,
    why: "The design system came up in three chats this month, and each time you said someone would need a handoff.",
    basis: ["You said: the design system, Oct 2, Oct 8 and Oct 12"],
    does: [
      { name: "A one-page outline", line: "What's decided, what's open, who owns what." },
      { name: "Questions to settle first", line: "The three that block the rest." },
    ],
  },
  {
    section: "health",
    icon: "running-shoe",
    title: "I can plan your return to running",
    body: "You mentioned wanting to start again after the trip. Short runs, three a week, no rush.",
    origin: "chat",
    ago: 6 * DAY,
    why: "You said you'd like to start running again when you're back, and that you don't want anything heavy.",
    basis: ["You said: “I should start running again”, Oct 6"],
    does: [{ name: "A four-week plan", line: "Three short runs a week, each a little longer." }],
  },
  {
    section: "shopping",
    icon: "deal",
    title: "I can watch that standing desk's price",
    body: "It was $480 when you asked. I'll tell you if it drops under $400.",
    origin: "chat",
    ago: 7 * DAY,
    why: "You asked about a standing desk and said the price put you off.",
    basis: ["You said: the standing desk, Oct 9"],
    does: [{ name: "A watch on the price", line: "I'll tell you in Chat the day it drops under $400." }],
  },
  {
    section: "time",
    icon: "work",
    title: "I can plan your three open to-dos",
    body: "The tax receipts, the landlord email and the gym form. About an hour altogether if done in order.",
    origin: "tasks",
    ago: 7 * DAY,
    why: "Three of your tasks have been open for over a week, and none of them takes long.",
    basis: ["On your list: three open for more than a week"],
    does: [
      { name: "An order to do them in", line: "With how long each takes." },
      { name: "Drafts for the two I can write", line: "The landlord email and the gym form." },
    ],
  },
];

const START: Seed[] = [
  {
    section: "time",
    icon: "work",
    title: "Connect your email and I'll brief you each morning on what matters",
    body: "Once it's connected I read your inbox and send you the few things worth your attention, every morning.",
    origin: "start",
    ago: 0,
    why: "Most of what is waiting on someone sits in their inbox, and a morning brief is the quickest way for me to be useful.",
    basis: [],
    does: [{ name: "A morning brief", line: "Every morning, what matters in your inbox. Nothing is sent without your OK." }],
  },
  {
    section: "time",
    icon: "newspaper",
    title: "I can brief you each morning on what you're into",
    body: "Tell me the topics you follow and I'll set up a short news briefing that arrives every morning.",
    origin: "start",
    ago: 0,
    why: "A daily briefing on what you care about is something I can run by myself, once you say what.",
    basis: [],
    does: [{ name: "A daily news briefing", line: "A few lines on each topic you follow, every morning." }],
  },
  {
    section: "shopping",
    icon: "deal",
    title: "I can watch for deals on things you want",
    body: "Name what you're after and I'll keep an eye out for discounts, then tell you when one turns up.",
    origin: "start",
    ago: 0,
    why: "Watching for a deal is the kind of thing I can do for you without you checking.",
    basis: [],
    does: [{ name: "An alert for each deal", line: "When something you named goes on sale, with the price." }],
  },
  {
    section: "projects",
    icon: "ai",
    title: "I can bring over what ChatGPT knows",
    body: "Its memories come across in a minute, so I don't start from nothing.",
    origin: "start",
    ago: 0,
    why: "You may have spent months teaching another AI about yourself, and I can start from that.",
    basis: [],
    does: [{ name: "A page of you, to read and fix", line: "Everything you bring, for you to read, fix or remove." }],
  },
  {
    section: "projects",
    icon: "newspaper",
    title: "I can make you a visual deep dive",
    body: "Pick a topic. I'll read up and lay it out as a page you can open and keep.",
    origin: "start",
    ago: 0,
    why: "A page from me is the quickest way to see what I make, and it takes one topic from you.",
    basis: [],
    does: [{ name: "A visual page", line: "Laid out to read, with pictures, and kept in your Drive." }],
  },
];

/** (each idea is a minute older than it says, so a screen that read the clock just before the list was made still reads the same hour) */
const build = (seeds: Seed[], prefix: string, now: number): Idea[] =>
  seeds.map(({ ago, ...idea }, i) => ({ ...idea, id: `${prefix}-${i}`, at: now - ago - MINUTE }));

/** A day's ideas for someone your Sylo knows, best first. */
export const knownIdeas = (now: number): Idea[] => build(KNOWN, "idea", now);

/** The getting-started set for someone your Sylo has just met. */
export const startIdeas = (now: number): Idea[] => build(START, "start", now);
