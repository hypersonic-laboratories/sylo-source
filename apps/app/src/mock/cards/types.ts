/**
 * The chat's request and artifact cards: what Sylo needs from you to go on, and
 * what it made for you. Facts only: the app owns the look, and a card is built
 * from what the pod verified, never written by the model (KyKu's best idea: the model can't forge a
 * card or change a total).
 *
 *   requests   otp · signin · card · cvc · choice · file · handoff   (answered on their own card)
 *   artifacts  email · code · diff · document · invite               (made for you; some ask a yes)
 *              weather                                               (looked up for you; never waits)
 *              text · call                                           (drafted for you to send or make
 *                                                                     from your phone; they wait on you)
 *   browser    the live pod browser of one turn (watch, take control, hand back)
 *
 * Secrets never travel in the record: an answer keeps what happened ("Code sent", "Signed in with
 * your saved login", "Visa ···· 4242"), never a code, a password or a card number.
 */
import type { SiteRef } from "../events";

// ───────────────────────────────────────── requests: something only you can give

export type RequestBase = {
  id: string;
  /** The site it's for (a letter disc; the phone never fetches it). */
  site?: SiteRef;
};

/** A one-time code a site sent you (the OTP roll of the onboarding code field). */
export type OtpRequest = RequestBase & {
  kind: "otp";
  /** Where the code went, masked: "your phone ending 42", "h···@outlook.com". */
  sentTo: string;
  channel: "sms" | "email" | "app";
  length: 4 | 6 | 8;
  /** How long the code works, from the ask (ms). */
  expiresIn: number;
};

/** A site wants you signed in. A saved login is filled from your Vault without Sylo seeing it. */
export type SignInRequest = RequestBase & {
  kind: "signin";
  /** What it's for, completing "to …": "check your refund". */
  purpose: string;
  /** Your saved login for this site: its account, never its password. */
  saved?: { account: string };
  /** More saved logins for the same site: the card offers each, and you pick one. */
  alsoSaved?: { account: string }[];
  /** A code field (a one-time code the site sent), which the card asks for alone; a password field otherwise. */
  field?: "password" | "code" | "username";
  /** The sign-in link the site emailed, which nothing is typed or filled for: the card offers opening it from the mail, and taking over. */
  link?: true;
  /** A real browser task's request: the card reads what it offers, and answers, through the vault's core (core/vault). */
  live?: true;
  /** The request that stands in this card now, when a newer request of the task replaced the one whose id the card keeps (`id`). */
  latest?: string;
};

/** A card in your Vault, as anyone but you sees it: brand and last four, never the number. */
export type VaultCard = { id: string; brand: "Visa" | "Mastercard" | "Amex"; last4: string; expires: string; nickname?: string };

/** Which card pays: chosen from your Vault (KyKu never let you choose). */
export type CardRequest = RequestBase & {
  kind: "card";
  /** Completing "to …": "pay for TAP 1331". */
  purpose: string;
  amount?: { display: string };
  cards: VaultCard[];
  /** A real browser task's payment: the card reads what it offers, and answers, through the card store's core (core/vault). */
  live?: true;
};

/** The card's security code, for this purchase only (never stored, erased once used). */
export type CvcRequest = RequestBase & {
  kind: "cvc";
  card: VaultCard;
  /** Completing "to …": "finish paying $620". */
  purpose: string;
  /** A real browser task's payment: the code goes to the card store's core (core/vault), which pays after Face ID. */
  live?: true;
};

/** A question with a few real answers (2–5; never "something else": typing stays open). */
export type ChoiceRequest = RequestBase & {
  kind: "choice";
  question: string;
  options: { id: string; label: string; detail?: string }[];
  multi?: boolean;
};

/** A file or a photo only you have (the photo page of a passport, a receipt). */
export type FileRequest = RequestBase & {
  kind: "file";
  /** What it is: "a photo of Maya's passport photo page". */
  what: string;
  /** Why Sylo needs it: "canada.ca asks for it with the renewal form". */
  why: string;
  accept: ("photo" | "pdf" | "file")[];
};

/** "Your turn": a step only a person can do in the live browser (a check that you're human, a bank's own confirm). */
export type HandoffRequest = RequestBase & {
  kind: "handoff";
  /** What's needed, in a sentence: "ticketmaster.ca wants to check you're a person." */
  reason: string;
  /** Sylo opened your browser for you to use: handing it back with a note has Sylo carry on, without one it closes, and Not now closes it. */
  opened?: true;
  /** It waits on a request only a full device's Vault answers (rule 915): a browser's web app says so and offers no Take control. */
  vault?: true;
};

export type ChatRequest = OtpRequest | SignInRequest | CardRequest | CvcRequest | ChoiceRequest | FileRequest | HandoffRequest;
export type RequestKind = ChatRequest["kind"];

/**
 * Your answer, as the record keeps it. `outcome` is the receipt's key; `picked` holds what a
 * choice, card or file request was answered with (ids or names, never a secret).
 */
export type RequestAnswer = {
  /**
   * done: answered on the card · yourself: you did it in the live browser, or answered a question
   * in your own words · declined: Not now · expired: it ran out · again: you asked for a new one.
   */
  outcome: "done" | "yourself" | "declined" | "expired" | "again";
  at: number;
  picked?: string[];
};

// ───────────────────────────────────────── artifacts: what Sylo made for you

/** `short`: what a button or a line calls them ("Priya", "Air Canada"); else the name's first word. */
export type Person = { name: string; address: string; short?: string };

/** An email Sylo drafted; it sends only with your yes, exactly as shown (never clipped). */
export type EmailDraft = {
  id: string;
  kind: "email";
  /** The account it sends from. */
  from: string;
  to: Person[];
  cc?: Person[];
  subject: string;
  body: string;
  /** The thread it answers. */
  inReplyTo?: { from: string; subject: string };
  attachments?: { name: string; size: string }[];
};

export type CodeLanguage = "python" | "typescript" | "javascript" | "swift" | "bash" | "sql" | "json" | "csv" | "css" | "html";

/** Code Sylo wrote: a file or a snippet, and what it printed when it ran in your pod. */
export type CodeArtifact = {
  id: string;
  kind: "code";
  title: string;
  language: CodeLanguage;
  filename?: string;
  code: string;
  /** It ran in your pod: its output, and whether it ended well. */
  ran?: { output: string[]; ok: boolean; ms: number };
};

export type DiffLine = { kind: "ctx" | "add" | "del"; text: string };
export type DiffHunk = { header: string; oldStart: number; newStart: number; lines: DiffLine[] };
export type DiffFile = { path: string; language: CodeLanguage; hunks: DiffHunk[] };

/** A fix Sylo proposes: the change, file by file, and the tests it ran on it. */
export type DiffArtifact = {
  id: string;
  kind: "diff";
  /** What it fixes, as a sentence: "Fix the off-by-one in paginate()". */
  title: string;
  repo?: string;
  branch?: string;
  files: DiffFile[];
  tests?: { passed: number; total: number; command: string };
};

/**
 * Where a document is in its life: being written, whole, or one that never finished or is no longer kept. A card for a document that is
 * `writing` shows from the first words; a `ready` one is read (its body is fetched by id in
 * a build with a backend, so `body` may be absent), and a `gone` one is told as such, never a blank page.
 */
export type DocumentState = "writing" | "ready" | "failed" | "gone";

/** A document Sylo wrote (a letter, a summary, a report), kept in your Library. */
export type DocumentArtifact = {
  id: string;
  kind: "document";
  title: string;
  /** What it is as a file: a PDF or a Doc as before, "Markdown" (a written document: a report, notes, a plan), "HTML" (a web page), or "SVG" (a drawing: shown as the picture it is). */
  format: "PDF" | "Doc" | "Markdown" | "HTML" | "SVG";
  pages: number;
  /** Its first lines, for the card: plain Markdown, about 400 characters; an HTML document's is the start of its source. */
  excerpt: string;
  /** The whole text, for the reader: Markdown (a "# " line is a heading), or an HTML document's source. A build with a backend fetches it by id and leaves this out. */
  body?: string;
  /** Absent means `ready`. */
  state?: DocumentState;
  /** Raised on every change of title, body or state: a reader holding an older body fetches the new one. */
  version?: number;
  /** The body's size, as the backend counts it. */
  bytes?: number;
  /** In your Library (held until deleted). */
  kept?: boolean;
  /** When it last changed, ms. */
  changedAt?: number;
  /** The background run that wrote it, when one did: the reader says where it came from. */
  runId?: string;
  /** The side thread it was written in. */
  thread?: string;
};

/** A picture Sylo made (one it was asked for), kept in your Library like a document. Its WebP is fetched by id when the card is drawn. */
export type PictureArtifact = {
  id: string;
  kind: "picture";
  /** The prompt it was made from: one line, the card's caption and its description for a screen reader. */
  title: string;
  /** Its size in pixels, so the card holds its proportions before the picture arrives. */
  width: number;
  height: number;
  /** The WebP in base64, when the card carries it (the samples); a build with a backend fetches it by id and leaves this out. */
  body?: string;
  /**
   * Absent means `ready`; `gone` once it is no longer kept. `making` is no picture yet: the place a turn's picture step holds while your Sylo makes it
   * (../../features/chat/cards/artifacts/picture-making.ts), in the shape the step names, with no body to fetch and nothing to share or keep.
   */
  state?: "ready" | "gone" | "making";
  /** While `making`: the maker has finished, and the picture is on its way under the turn's next message. */
  made?: true;
  version?: number;
  /** The body's size, as the backend counts it (base64 text). */
  bytes?: number;
  kept?: boolean;
  changedAt?: number;
  runId?: string;
  thread?: string;
};

/** An event Sylo would add to your calendar (and invite people to). */
export type InviteArtifact = {
  id: string;
  kind: "invite";
  title: string;
  /** As people say it: "Fri, Oct 9 · 8 – 10 PM". */
  when: string;
  where?: string;
  guests: Person[];
  calendar: string;
  /** What the event says to its guests (its description): shown on the card in full, as it goes out. */
  description?: string;
};

// ───────────────────────────────────────── what Sylo looked up: the weather

export type WeatherCondition = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "showers" | "storm" | "snow" | "wind";

/** One day of a forecast. Temperatures stay numbers, so the days can be drawn on one scale. */
export type WeatherDay = {
  /** As people say it: "Today", "Mon". */
  day: string;
  /** "Oct 12" */
  date: string;
  condition: WeatherCondition;
  /** The day in words: "Sunny", "Showers in the afternoon". */
  words: string;
  high: number;
  low: number;
  /** The chance of rain, 0–100. */
  rain: number;
};

/**
 * The weather for a place and a few days (today, the week, a trip's dates), and one line on what
 * it means for you. Sylo looked it up; nothing waits on you.
 */
export type WeatherArtifact = {
  id: string;
  kind: "weather";
  /** "Lisbon" */
  place: string;
  /** Which days, in words: "This week", "Your trip, Oct 12–15", "Today". */
  span: string;
  unit: "C" | "F";
  /** 1 to 7 days, in order. */
  days: WeatherDay[];
  /** What it means for you, one line: "Pack a light jacket for Thursday." */
  advice?: string;
  /** Where the forecast is from (a letter disc; the phone never fetches it), and when it was read ("9:12 AM"). */
  source: SiteRef;
  updated: string;
  /** More than a week out: the card says it can change. */
  early?: boolean;
};

// ───────────────────────────────────────── what goes through your phone: a text, a call

/**
 * Someone to text or call. `number` is E.164 ("+16475550163") for the link; `display` is how people
 * write it ("(647) 555-0163").
 */
export type PhoneContact = { name: string; number: string; display: string /** "Your sister" */; relation?: string };

/**
 * A text Sylo drafted for you to send. No app can send a text on its own on iOS, or read your
 * messages: "Text Nora" opens Messages with the words filled in, and you tap Send there.
 */
export type TextDraft = {
  id: string;
  kind: "text";
  to: PhoneContact;
  body: string;
};

/**
 * A call Sylo set up for you to make. No app can place a call on its own, or read your call
 * history: "Call Bloor Dental" opens the phone's call prompt, and you tap Call.
 */
export type CallDraft = {
  id: string;
  kind: "call";
  to: PhoneContact;
  /** Why you'd call, completing "To …": "ask whether your plan covers Tuesday’s cleaning". */
  why: string;
  /** What to say, if it helps. */
  script?: string;
};

export type ChatArtifact =
  | EmailDraft
  | CodeArtifact
  | DiffArtifact
  | DocumentArtifact
  | PictureArtifact
  | InviteArtifact
  | WeatherArtifact
  | TextDraft
  | CallDraft;
export type ArtifactKind = ChatArtifact["kind"];

/**
 * What became of an artifact: an email sent (with its Undo window), a fix applied, an event added.
 * `opened`: a text or a call handed to Messages or the phone. `copied`: its words (or number) copied
 * on a device with no Messages to open, to send from your phone. Whether you then sent it or called
 * isn't something any app can know, so the record never says so.
 */
export type ArtifactState = {
  status: "sent" | "applied" | "added" | "opened" | "copied" | "declined" | "undone";
  at: number;
  /** While a change can still be taken back (Undo send: 10 s). */
  undoUntil?: number;
};

// ───────────────────────────────────────── the live browser

/** The pod's browser for one turn: watch it work, take control, hand it back. */
export type LiveBrowser = {
  /** Its own session: the turn's browser, never "the newest one" (KyKu's flaw). */
  id: string;
  site: SiteRef;
  /** The page's title. */
  title: string;
  /** Its address, as shown in the bar (no tracking parameters). */
  url: string;
};
