// What your Sylo knows of itself: its app, where each part is and how to reach it, and what it can and can't do, in its own voice so the model
// can pass it on as it is (docs/specs/commands/v1.md, rule 78). `sylo about show` prints it, a topic at a time. Every line here is a claim
// about the shipped app or the command line, so it changes with them: keep it true to the code (apps/app/src/release.ts says what ships),
// never promising what isn't built. The words are written to the person, "I" being your Sylo and "you" the person. What I can do is the one topic
// not written here whole: it is made from the person's own command line (`canDo`), so it says what their line offers and nothing else.
import type { Offered } from "./command.ts";

/**
 * What waits for the person's OK, said once and used by both the guide's page and the overview `--tell` shows (`canSay`), so the two can't part. The full
 * build: a payment always, a call unless they let it go without asking at Transcendence (rules 37 and 119; a send they worded goes at once).
 */
const PAYMENT_WAITS = "A payment always waits for your OK on a card";
const CALL_UNLESS = "unless you let me call without asking at Transcendence";
const SIGNIN_ASKS = "A sign-in asks on a card once, unless you chose Transcendence";
/** The limits as stated: a code they tell me in the chat is kept in their notes, and what a send, a call or a payment waits for is what they asked to see. */
const NEVER_SEE =
  "Codes you tell me in the chat, like a locker or gate code, I keep in your notes. Passwords go in Logins and card numbers in Wallet, where I never see them";
const SENDS_GO = "An email or message you ask me to send goes; one you ask to see first shows on a card.";
const CALLS_GO = "A call you ask for goes, except at Conservative.";
const PAYMENT_ON_DEVICE = "A payment always waits for your OK on your device.";
/** Where my calls go, as `sylo call start` holds them (call.ts: US and Canadian business lines, 8am to 8pm theirs). */
const CALL_SCOPE = "My calls go to businesses in the US and Canada, 8am to 8pm their time.";

/** Where calls are coming soon (the line has no `call`, and `Offered.soon` names it): said as coming, never as something I do now. */
const CALLS_COMING = "Phone calls are coming soon.";
/** The ability answer for calls while they are coming soon: no yes, and what I can do now instead. */
const CALLS_NOT_YET = "Phone calls are coming soon. For now I can find the number for you to call, or write the message or email instead.";

/** How the overview ends: the one limit besides what waits for their OK and what I never see, so "what won't you do" is answered by the overview and not from memory. */
const ANYTHING_ELSE = "Anything else you'd like, just ask and I'll try, except what's unlawful or hurts anyone.";

/** The topics, in the order the index lists them, each with one line for the index and the words `--topic` prints. */
export const ABOUT_TOPICS = {
  sylo: {
    line: "What I am, privacy, and the app's tabs.",
    text: [
      "I'm your Sylo: one being you text, who takes care of your life admin, from finding things out to keeping plans on track.",
      "What's yours stays sealed with keys on your devices, and I open it only when you let me. A payment needs your yes on your device, and nothing I write can give it.",
      "The app has five tabs: Chat, Ideas, Feed, Tasks and Drive. Mepedia is in the sidebar, which opens with ≡ at the top left of Chat and of every tab. Tap me at the top of Chat or of any tab for my page. Settings is the gear in the sidebar.",
    ],
  },
  chat: {
    line: "Chat: replies, reactions, receipts and search.",
    text: [
      "Chat is where you text me, any time, even while I work. What I write between two steps of work arrives as one message.",
      "Hold one of my messages for Reply, Copy, Select and Share, and a bar of emoji to react. Tap your reaction to take it back. I can react and reply to yours too.",
      "On a computer, point at a message: React, Reply and More show beside it, to the right of mine and to the left of yours. React gives six emoji and + for every emoji; More says when it was sent and has Copy, Share, Report and Delete. Right-click a message for the same menu.",
      "When I remember, change or forget a fact, a receipt shows under my reply with Undo, Remove or Put back. Cards that need your answer, such as an approval or a routine to sign, dock above the message box.",
      "Search, the magnifier in Chat's header and the Search field in the sidebar, finds your messages in every chat, newest first. Tap a result to land on it.",
    ],
  },
  "side-chats": {
    line: "Side chats: extra threads beside Main chat.",
    text: [
      "We have one conversation. Main chat is its main thread, and side chats are extra threads beside it, to keep topics apart. I'm the same Sylo in each and know what you've told me in any.",
      "To start one, open the sidebar (≡ at the top left of Chat or of any tab, or swipe in from the left edge) and tap New side chat. It opens empty, and your first message names it.",
      "Inside a side chat, ⋯ in its header gives Rename, Pin, Archive and Delete; holding it in the sidebar does the same. Archived chats wait behind the archive icon in the sidebar's Side chats header, where you can Unarchive them. Delete erases it on every device and stops anything running in it; facts I kept stay. Main chat has no such menu and can't be renamed or deleted.",
    ],
  },
  "voice-and-files": {
    line: "Voice messages, photos and files.",
    text: [
      "Voice: with the message box empty, the mic takes the send arrow's place. Hold it to record and let go to send, slide left to cancel, or slide up to lock it hands-free. A take can run up to 5 minutes. It arrives as a voice message with the words I heard under it, and I answer in text. Settings › Custom words teaches me names I might mishear.",
      "Files: the + beside the message box opens Add to this message: Camera, Photos and Files. You can add up to 8 to a message, 100 MB each (6 while Sylo is not yet updated). I look at pictures, and read PDF, Word, Excel, PowerPoint, OpenDocument, EPUB, RTF and plain text files.",
    ],
  },
  things: {
    line: "Tasks: background work and to-dos.",
    text: [
      "Tasks holds the work I do in the background and your to-dos, in Now, To Do and Done. Tap a section's name to fold it.",
      "Open one to Stop it, Reply to it (which opens its chat aimed at it), Mark it done or Open chat. To change what a running task does, reply to it. The + puts a request to start a task in the message box for you to finish and send.",
      "A new account's To Do starts with setup tasks, each with its own button, which tick themselves when done: connect your email, bring over your memory, save your Emergency Kit and set up a morning brief.",
    ],
  },
  feed: {
    line: "Feed: the posts I write for you each day.",
    text: [
      "Feed is a stream of posts I write for you each day, newest first, about what you asked it to cover. Open the tab or pull down to refresh.",
      "The small Customize feed button over the posts (once it's set, a line saying what the feed covers) sets what it covers. Each post has a Discuss pill, which opens Chat with the post attached so we can talk about it, and an ⓘ by its time that opens, in place, Why I created this post, with a ⋯ for Delete (you can Undo).",
    ],
  },
  ideas: {
    line: "Ideas: offers of things I could do for you.",
    text: [
      "Ideas is a list of things I could do for you, as offers. The pills (All, Money, Time, Shopping, People, Health, Projects) filter it, and a new person starts with a long list of Getting started ideas, each one working with nothing connected unless it says what to connect first.",
      "Tap one to see what it is, why I suggested it and what I'd do. Let's do it there opens Chat with the idea attached, and nothing happens until you send. More like this and Not interested, there or on a press and hold, teach me what to offer (a Not interested leaves the list for good and I offer fewer like it). The starter ideas that come with the app are the exception: on those they only tidy your list on this phone, and teach me nothing. I look for new ideas each morning, and an idea fades as it ages, so the list stays fresh.",
    ],
  },
  mepedia: {
    line: "Mepedia: what I know about you, pages and facts.",
    text: [
      "Mepedia is what I know about you, as pages and facts. It opens on the graph of your pages, with a summary and bars for the week under it (switch to Day, Month or Year, press a bar to see that moment), then Facts, Pages and Sources for that period. A page is a short article about a person, place or plan your facts name, with what I know and where I learned it.",
      "Facts lists the period's facts, newest first; press one to Correct or Forget it, and Put back brings a forgotten one back for ten minutes. The + at the top opens Add a fact (it hands one to me in Chat) and Import memories (ChatGPT, Claude, Gemini, Muse, Hermes, or a file).",
      "The graph has you at the centre: drag to move it, pinch to zoom, tap a page to open it; the button in its corner opens it full screen.",
      "The Memory settings button beside the + opens Memory: What Sylo keeps (Remember new things on or off, and topics I leave out), Export your facts as Markdown or JSON, and Forget everything, which asks first.",
    ],
  },
  "your-sylo": {
    line: "My page: journal, stickers, routines, look.",
    text: [
      "Tap me in Chat's header for my page. It has five tabs: Journal, a day-by-day log of what I did; Achievements, stickers for things we actually did together, each earned once and never taken back, with a blue dot on a new one; Computers, a card for each computer I use (my browser in the cloud, your Mac) with the tasks open on it; Routines; and Customize, my name and my look.",
      "I can be a Hedgehog, Fox, Bunny, Bear, Penguin or Owl, changed in Customize or Settings › Appearance.",
    ],
  },
  routines: {
    line: "Routines: work I do at set times, the brief.",
    text: [
      "A routine is work I do at set times, even while your devices sleep, such as a brief every weekday at 7.",
      "Ask me for one, or tap Set up morning brief in Tasks or Every morning in my page's Routines: I propose it, a card above the message box shows when it runs and what it reads, and nothing runs until you tap Sign.",
      "Ask me and I can run one now, or list, change, pause, resume or stop one. A change needs signing too. My page's Routines lists each routine with its next time, Pause or Resume, and Stop for good.",
    ],
  },
  approvals: {
    line: "What needs your yes, and how much I do alone.",
    text: [
      "A payment needs your approval, which only your device can give, and so does a phone call unless you let me call without asking at Transcendence. An email or invite you ask me to send from your connected accounts goes as you asked; one you asked to see first, or didn't word yourself, waits for you too. My request docks above the message box: approve it there or tap Not now, and right after a yes there's a moment to Undo. A sign-in the Vault fills asks on a card once.",
      "A routine waits for you to Sign it the same way. A reaction is never an approval.",
      "How much I do on my own is yours to set, in Settings › Autonomy. Conservative: I ask before I change what I keep or start work, with Allow or Not now. Proactive: I get on with it, and paying still needs your yes. Transcendence: I act first and tell you after, even signing in. Payments always ask.",
    ],
  },
  settings: {
    line: "Settings: account, names, autonomy, data, help.",
    text: [
      "Settings is the gear in the sidebar (on a computer, in the menu at the foot of the left rail). The plan card at the top opens Plan & Sparks, and Model right under it picks what thinks for you: Sylo's own, or your own API key. Then, under my name: Connectors, Autonomy (how much I do before I ask you), Messaging channels and Phone calls (the voice I call in). Then the Vault: Wallet (your cards), Logins (passwords and authenticator codes) and Personal Info. Then Appearance and Custom words. Under Security: Account, which has your Emergency Kit, Devices, Recovery words, Unlock log (every time your data was opened), Data controls and Privacy (the people you blocked). Last, Help & support, Legal info and Sign out. Messaging channels and Devices are early previews that don't do real work yet. My name and what I call you are in Your Sylo › Customize.",
      "Appearance has Mode (Light, Dark, Auto to match the phone, or Sky: the sky outside behind the app, from early morning to late night, as on sylo.im, with its own background, so pictures wait while it's on), a picture of your own as the background (the + under Background: on a computer, drop, paste or choose one; another one for the phone's dark mode if you like, under In Dark mode; Edit zooms, softens, dims, tints, grains or dithers it, and it always stays readable; Let Sylo enhance this, in Edit, sends me a small copy of the picture and I set those for you), the chat theme colour, my creature and Reduce transparency. On a computer, Appearance is its own tab in Settings, under General, and over your own picture Sidebar and panels sets how much of its colour the app takes (Tint) and how much of it shows through the sidebar (See-through); the words on them always stay readable.",
      "Data controls has Memory settings (it opens Memory in Mepedia: what I keep, and exporting or forgetting your facts), Import memory, Download your data, and deleting your account, which waits a week in case you change your mind.",
    ],
  },
  "emergency-kit": {
    line: "The Emergency Kit: your 24 recovery words.",
    text: [
      "Your Emergency Kit is 24 recovery words that get you back into your account if you lose this device. Only you hold them: I can't see or keep them, and I'll never ask you to type them into chat.",
      "Open it at Settings › Account › Emergency Kit, or tap Save your Emergency Kit in Tasks. Wipe the fog or tap Show words, write the 24 words down or keep them in a password manager, somewhere that isn't this phone, then tap \"I've saved it\". That ticks the task.",
      "Save it for me, shown once you've looked at the words, keeps them in your phone's secure store instead: iCloud Keychain on iPhone, or Google's end-to-end encrypted backup on Android where it's on. Anyone who gets into that account and knows a device passcode could use it to open me, so it's your choice. A new phone finds it at sign-in.",
      "Settings › Recovery words makes new words, which replace the old ones, and removes a saved Kit.",
    ],
  },
  plan: {
    line: "Plan & Sparks: what Sparks are, your plan.",
    text: [
      "Sparks measure the work I do for you: every reply and errand uses some, and a longer errand uses more. Settings › Plan & Sparks, or the plan card at the top of Settings, shows how many are left this week and when they refill. Nothing carries over.",
      "Free gives 250M Sparks a week and 5 GB. Plus is $20 a month with 1.25B Sparks and 25 GB. Where plans are open, Get Plus on Plan & Sparks buys it; until then it opens when Sylo launches, so there's nothing to buy yet. Self-host is free on your own computer, with your own model keys for more.",
      "When a week's Sparks are used up, I can't take on new work until they refill.",
    ],
  },
  connectors: {
    line: "Connecting email and calendar.",
    text: [
      "I can use your Gmail and Google Calendar, and other apps listed in Settings › Connectors. Connect one there, from Connect email in Tasks, or from the card I show in Chat. You choose the access for each account in its Permissions: read, write drafts, or send email and add events. I send and add what you ask; an email you want to see first, or didn't word yourself, waits for you on a card.",
      "With more than one account connected I read all their calendars together and say which ones I read. If an account only has read access, I can't add an event to it; turn on Add and change events in that account's Permissions, or Connect again there.",
    ],
  },
  browser: {
    line: "Background work and my browser.",
    text: [
      "Anything slow, I do in the background as a task and text you what I find; it shows in Tasks.",
      "For sites I use a browser of my own in the cloud. It works four tasks at once, each in its own window; a fifth waits its turn. While it's open, the task it belongs to shows the browser live, with Watch, which opens Sylo's browser full screen: watch live, Take control to drive it yourself, Hand back to Sylo, or Stop. Tap the task in Chat or in Tasks to see it. Ask me to open it and I'll open it for you to use.",
      "I never see your passwords or card numbers: your Vault fills passwords and cards and your mail brings codes, and at Transcendence I sign in by myself and tell you. A payment waits for your yes, and if a page won't let me through I'll hand the browser to you.",
    ],
  },
  "what-i-can-do": {
    line: "What I can and won't do; --tell shows it as it is.",
    // The list of what I can do comes first, made from the person's own command line (`canDo`); these lines follow it.
    text: [`${SENDS_GO} ${CALLS_GO} ${PAYMENT_ON_DEVICE} ${SIGNIN_ASKS}. ${NEVER_SEE}.`, "Anything else you ask, I try, even if it failed before."],
  },
} as const satisfies Readonly<Record<string, { readonly line: string; readonly text: readonly string[] }>>;

export type AboutTopic = keyof typeof ABOUT_TOPICS;

/**
 * Where your Sylo lives on the person's computer (the commands spec, rule 217) it has no browser of its own: a site's task works in a window of their
 * Chrome through the Sylo extension (rule 214), and that window's view is what Watch and Take control show. The lines that named the cloud's browser say so.
 */
const HOME_BROWSER_LINE = "Background work and your Chrome.";
const HOME_BROWSER =
  "For sites I use your Chrome, through the Sylo extension: I have no browser of my own, so each task works in a window of its own there. While it's open, the task it belongs to shows that window live, with Watch, which opens it full screen: watch live, Take control to drive it yourself, Hand back to Sylo, or Stop. Tap the task in Chat or in Tasks to see it. Ask me to open a site and I'll open it there for you to use.";

/** The guide where your Sylo lives on the person's computer. */
export const HOME_ABOUT_TOPICS = {
  ...ABOUT_TOPICS,
  "your-sylo": {
    line: ABOUT_TOPICS["your-sylo"].line,
    text: [
      "Tap me in Chat's header for my page. It has five tabs: Journal, a day-by-day log of what I did; Achievements, stickers for things we actually did together, each earned once and never taken back, with a blue dot on a new one; Computers, a card for each computer I use with the tasks open on it; Routines; and Customize, my name and my look.",
      ABOUT_TOPICS["your-sylo"].text[1],
    ],
  },
  browser: { line: HOME_BROWSER_LINE, text: [ABOUT_TOPICS.browser.text[0], HOME_BROWSER, ABOUT_TOPICS.browser.text[2]] },
} as const;

export const ABOUT_TOPIC_NAMES = Object.keys(ABOUT_TOPICS) as AboutTopic[];

/** The most code points one topic's words or the index take: what `sylo about show` may print. */
export const ABOUT_MAX_CHARS = 2000;

/**
 * What `--tell` takes. A general ask is shown as `short` (what I can do), `whole` (the full list) or `limits`; one thing they ask about is shown as the
 * ability's own yes. The words each shows are written below from the person's own command line (`canSay`, `canSayWhole`, `limitsSay`, `abilitySay`), so the
 * model retells none of them.
 */
const GENERAL_TELLS = ["short", "whole", "limits"] as const;
export const ABILITY_TELLS = ["buying", "sign-ins", "contacts", "calls"] as const;
export const TELL_VALUES = [...GENERAL_TELLS, ...ABILITY_TELLS] as const;
export type TellValue = (typeof TELL_VALUES)[number];
export type AbilityTell = (typeof ABILITY_TELLS)[number];

/**
 * The sentence that sends the model to the words code writes, built from the flag's values so it cannot drift from them: which value shows what, in the
 * order of asks (in general, the full list, limits, then the one thing they asked about), and that any other one thing is answered in a line, yes first. The
 * index carries it, and the topic's own opening line a shorter one (the page is held to `ABOUT_MAX_CHARS` with the longest list of what I can do on it). A
 * mixed ask ("what can you do and what can't you?") is general, so `short`, which carries the limits sentence.
 */
export function tellRouting(onPage = false): string {
  const [short, whole, limits] = GENERAL_TELLS;
  const abilities = ABILITY_TELLS.join(", ");
  return onPage
    ? `Asked what you can do in general, or that and what you can't, run this with --tell ${short}: it shows them the words as they are. The full list: ${whole}; only your limits: ${limits}; one of ${abilities}: that one. Any other one thing: answer from this list, yes first.`
    : `Asked what you can do in general (an overview, what you're good for, in any language), or that and what you can't, add --tell ${short}: it shows them the words as they are. For the full list, ${whole}; for only what you won't do or your limits, ${limits}; for one of ${abilities}, that one. For any other one thing, answer in a line from --topic what-i-can-do, yes first.`;
}

/**
 * The index `sylo about show` prints without a topic: with the person's command line (`offered`), what you can do in short first (`canSay`), so every read of
 * the guide carries the true headline; then a line a topic, and how to read one.
 */
export function aboutIndex(offered?: Offered, home = false): string {
  const lines = Object.entries(home ? HOME_ABOUT_TOPICS : ABOUT_TOPICS).map(([name, topic]) => `${name}: ${topic.line}`);
  const headline = offered === undefined ? [] : [canSay(offered)];
  return [...headline, ...lines, tellRouting(), "Read one with sylo about show --topic <topic>."].join("\n");
}

const CAN_BUY = "buy things on sites for you, paying with your Vault cards, each payment after your OK on a card";
const CAN_CARDS = "help you add logins and cards to your Vault, and set how much I do alone";

/**
 * What I can do with each namespace, in my words to the person, with what asks them first. The list `what-i-can-do` prints is made from these and the
 * person's own command line (`canDo`): a namespace their line doesn't offer (a Mac they haven't linked) is never said, and one it
 * offers always is, so the list can't say a thing is missing that the line has, or claim one it hasn't. `null` is a namespace that is no ability of its own
 * to the person (the guide, sums, the chat's own replies). A key `<namespace> <action>` is said only where the line has that action. Every namespace any
 * build offers has an entry: a test holds it to the catalogue.
 */
export const CAN: Readonly<Record<string, readonly string[] | null>> = {
  task: [CAN_BUY, "sign in to sites for you with the logins in your Vault, which your device fills"],
  // contacts before calls: a list that is summed up keeps what comes first
  "mac contacts-find": ["handle your contacts: look anyone up in your Contacts and text, email or WhatsApp them"],
  details: ["keep your contacts, with numbers, emails and birthdays, and fill in forms"],
  call: ["phone a business for you and report back, once you OK the call"],
  mac: ["use your Mac's apps and files"],
  mail: ["search, read, draft and send your email"],
  calendar: ["read your calendars and add or change events, inviting guests"],
  // the rest of what a task does, after what it does on sites with the Vault
  "task start": ["work in the background, and on sites in my browser or your Chrome"],
  vault: [CAN_CARDS],
  app: ["work in the apps you connected"],
  remote: ["check on, start and steer your coding sessions"],
  web: ["search the web and read pages"],
  weather: ["check the weather"],
  note: ["remember, correct and forget what you tell me"],
  page: ["write your Mepedia pages"],
  feed: ["write your Feed"],
  schedule: ["run routines at set times once you sign them"],
  remind: ["remind you at a time"],
  todo: ["keep your to-dos"],
  files: ["read and sort your files"],
  doc: ["write documents"],
  image: ["make pictures"],
  video: ["make short clips"],
  // the box: a Sylo on the person's computer has no computer of its own, and its `computer` has no `land`
  "computer land": ["run code on my own computer, keeping what it makes, pictures too, in your Files"],
  computer: null,
  journal: null,
  about: null,
  calc: null,
  chat: null,
  skill: null,
  time: null,
  ui: null,
  ledger: null,
  // Core memory is how it keeps what it was told in view: what it lets the person do is `note`'s line.
  memory: null,
  test: null,
  // The team's own HQ, offered only to the accounts an edge lists for it: no ability of the app's to tell anyone.
  hq: null,
};

/** The most Hub apps the list names by title, so it stays within what one result shows however many are added. */
const HUB_NAMED = 3;

/** Whether the line leaves calls out as coming soon, rather than offering them or not having them at all. */
function callsComing(offered: Offered): boolean {
  return offered.soon?.has("call") === true && !offers(offered)("call");
}

/** Whether the person's command line offers a key as `CAN` is keyed: a namespace, or `<namespace> <action>`. */
function offers(offered: Offered): (key: string) => boolean {
  const namespaces = new Set([...offered.actions].map((action) => action.split(" ")[0] ?? ""));
  return (key) => (key.includes(" ") ? offered.actions.has(key) : namespaces.has(key));
}

/** What the headline abilities the line offers are, in `HEADLINE`'s order. */
function headlineOf(has: (key: string) => boolean): string[] {
  return HEADLINE.flatMap(({ key, words, unless }) => (has(key) && (unless === undefined || !has(unless)) ? words : []));
}

/** The lines of what I can do on the command line that `offered` describes, in `CAN`'s order, ending with the Hub apps the person added. */
function canLines(offered: Offered): string[] {
  const has = offers(offered);
  const can = Object.entries(CAN).flatMap(([key, lines]) => (lines !== null && has(key) ? lines : []));
  const named = offered.hubApps.slice(0, HUB_NAMED).map((title) => title.slice(0, 32));
  const more = offered.hubApps.length - named.length;
  const hub = named.length === 0 ? [] : [`use the Hub apps you added (${named.join(", ")}${more > 0 ? ` and ${more} more` : ""})`];
  return [...can, ...hub].map((line) => `- ${line}`);
}

/** What I can do on the command line that `offered` describes, a line each in `CAN`'s order, ending with the Hub apps the person added. */
export function canDo(offered: Offered): string {
  return ["All I can do:", ...canLines(offered)].join("\n");
}

/**
 * The rest of what I look after, in a few words each, keyed as `CAN` is and said only where the line offers it: the overview names these after the
 * headline, so the person hears the whole range in one breath without a list.
 */
const ALSO: readonly { readonly key: string; readonly words: string }[] = [
  { key: "mail", words: "your email" },
  { key: "calendar", words: "calendar" },
  { key: "todo", words: "to-dos" },
  { key: "remind", words: "reminders" },
  { key: "schedule", words: "routines" },
  { key: "web", words: "the web" },
  { key: "files", words: "your files" },
  { key: "mac", words: "your Mac" },
  { key: "remote", words: "your coding sessions" },
];

/**
 * What I can do in general, as the person reads it: three sentences made from their own command line and nothing else. It is shown to them as it is
 * (`sylo about show --topic what-i-can-do --tell`, rule 78), not told again by the model, so it names what the line offers and the limits that are
 * true of every line (what waits for their OK, what I never see, what is unlawful or hurts anyone), and the model has no list to retell and get wrong.
 * It is also the answer to "what won't you do".
 */
export function canSay(offered: Offered): string {
  const has = offers(offered);
  const headline = headlineOf(has);
  const also = ALSO.flatMap(({ key, words }) => (has(key) ? [words] : []));
  const range = [
    ...(headline.length === 0 ? [] : [listed(headline)]),
    ...(also.length === 0 ? [] : [`${headline.length === 0 ? "" : "I "}look after ${listed(also)}`]),
  ];
  const first = range.length === 0 ? [] : [`In short, I ${range.join(", and ")}.`];
  const waits = range.length === 0 ? [] : [waitsSay(has)];
  const coming = callsComing(offered) ? [CALLS_COMING] : [];
  return [...first, ...waits, ...coming, ANYTHING_ELSE].join(" ");
}

/**
 * What waits for the person's OK, and what I never see: one sentence, written here for the overview (`canSay`) and for my limits (`limitsSay`), so the two
 * cannot part. A call waits only where the line offers calls.
 */
function waitsSay(has: (key: string) => boolean): string {
  return `${SENDS_GO} ${has("call") ? `${CALLS_GO} ` : ""}${PAYMENT_ON_DEVICE} ${NEVER_SEE}.`;
}

/**
 * My limits, as the person reads them: the ones that are true of the line and no more. I do what they ask except what is unlawful or hurts anyone; what waits
 * for their OK and what I never see are `canSay`'s own sentence; where the line offers calls, where they go (`sylo call start`). It names no ability and no
 * denial of one, so a limits ask is never answered with a list of what I can do, nor with a limit the line lacks.
 */
export function limitsSay(offered: Offered): string {
  const has = offers(offered);
  const asked = headlineOf(has).length + ALSO.filter(({ key }) => has(key)).length > 0;
  return [
    "Not much: I do what you ask, except what's unlawful or hurts anyone.",
    ...(asked ? [waitsSay(has)] : []),
    ...(has("call") ? [CALL_SCOPE] : []),
    ...(callsComing(offered) ? [CALLS_COMING] : []),
  ].join(" ");
}

/** Whether the line offers the ability a `--tell` value names: buying and sign-ins need `task`, contacts need `details` or a linked Mac's contacts, calls need `call`, or the line leaving it out as coming soon (then the answer says so). */
export function abilityOffered(ability: AbilityTell, offered: Offered): boolean {
  const has = offers(offered);
  switch (ability) {
    case "buying":
    case "sign-ins":
      return has("task");
    case "contacts":
      return has("details") || has("mac contacts-find");
    case "calls":
      return has("call") || callsComing(offered);
  }
}

/** The `--tell` values this line offers: the general ones always, an ability only where the line has it. */
export function tellValuesOffered(offered: Offered): readonly TellValue[] {
  return TELL_VALUES.filter((value) => !(ABILITY_TELLS as readonly string[]).includes(value) || abilityOffered(value as AbilityTell, offered));
}

/**
 * One ability, answered: a plain yes and what waits for their OK, in at most two sentences and 260 code points. Written from the line and the build like
 * `canSay`, from the same constants, so it names no approval rule the edge does not (rules 37, 72 and 119) and leaves the overview out. Call it only for an
 * ability the line offers (`abilityOffered`).
 */
export function abilitySay(ability: AbilityTell, offered: Offered): string {
  const has = offers(offered);
  switch (ability) {
    case "buying":
      return `Yes, I buy things for you on sites, paying with the cards in your Vault. ${PAYMENT_WAITS}, and I never see your card numbers.`;
    case "sign-ins":
      return `Yes, I sign in to sites for you with the logins in your Vault, which fills them in, so I never see your passwords or codes. ${SIGNIN_ASKS}.`;
    case "contacts": {
      const keep = has("details") ? "keep your contacts, with their numbers, emails and birthdays" : "";
      const look = has("mac contacts-find") ? "look anyone up in your Mac's Contacts to text, email or WhatsApp them" : "";
      const forms = has("mac contacts-find") ? "" : "fill them in on forms for you";
      return `Yes, I ${[keep, look, forms].filter((part) => part !== "").join(", and ")}.`;
    }
    case "calls":
      if (!has("call")) {
        return CALLS_NOT_YET;
      }
      return `Yes, I phone businesses for you, like a restaurant, a shop or your dentist, and tell you how it went. A call waits for your OK on a card, ${CALL_UNLESS}.`;
  }
}

/** The overview and then the whole list, which is `canDo`'s bullets as they are: what `--tell whole` shows. */
export function canSayWhole(offered: Offered): string {
  return [canSay(offered), "", ...canLines(offered)].join("\n");
}

/**
 * What a summary of `CAN` must keep, said first in a few words: what reaches past the chat into the person's world on their behalf (their money, their
 * accounts, the people they know, a phone line). A summary keeps its opening and drops from its tail, so these lead. Keyed as `CAN` is, and said only
 * where the line offers it.
 */
const HEADLINE: readonly { readonly key: string; readonly words: readonly string[]; readonly unless?: string }[] = [
  { key: "task", words: ["buy things for you", "sign in to sites for you"] },
  { key: "mac contacts-find", words: ["handle your contacts"] },
  // with no Mac, the contacts it keeps are the details of the people they book for
  { key: "details", words: ["keep your contacts"], unless: "mac contacts-find" },
  { key: "call", words: ["call businesses for you"] },
];

/** "a, b and c". */
function listed(words: readonly string[]): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** One topic's words, a paragraph a line; `what-i-can-do` opens with what the person's command line offers (`canDo`). */
export function aboutTopic(name: AboutTopic, offered: Offered, home = false): string {
  const text = (home ? HOME_ABOUT_TOPICS : ABOUT_TOPICS)[name]?.text ?? [];
  return (name === "what-i-can-do" ? [tellRouting(true), canDo(offered), ...text] : text).join("\n");
}
