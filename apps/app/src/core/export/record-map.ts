// Every kind of record your Sylo writes, by scope, and what the export does with each: a fixed map, so a kind is never exported, or left
// out, by accident. The backend keeps only some of them (the backend API spec's records, sent through your Sylo's outbox); the rest are
// sealed in your Sylo's own storage alone, which no device can list. A test reads the edge's sources and fails when a kind exists there that
// this map doesn't name.

/** What the export does with a kind of record. */
export type Disposition =
  /** Listed from the backend, opened with this device's keys and written out. */
  | { readonly how: "exported"; readonly into: readonly string[] }
  /** Listed and opened only to leave out what it names: an erasure holds no words, only which thread it took and when. */
  | { readonly how: "filter" }
  /** Listed and opened, and only its label and the like written: what it also holds (tokens) never is. */
  | { readonly how: "labels"; readonly into: readonly string[] }
  /** Sealed in your Sylo's own storage, never sent to the backend: no device can list it. `shown` says what of it the export takes from what your Sylo shows this device. */
  | { readonly how: "sylo-only"; readonly shown?: string }
  /** Kept at the backend, but not yet taken by the export. */
  | { readonly how: "not-yet" };

export interface MappedKind {
  readonly scope: string;
  readonly kind: string;
  readonly what: string;
  readonly disposition: Disposition;
}

/** The kinds the backend keeps, in the order the export reads them: erasures before messages, as the messages are filtered by them. */
export const BACKEND_KINDS = [
  { scope: "conversation", kind: "erasure", what: "A side chat you erased: which one, and when", disposition: { how: "filter" } },
  {
    scope: "conversation",
    kind: "message",
    what: "A message in the conversation, yours or your Sylo's",
    disposition: { how: "exported", into: ["conversation/", "data/messages.jsonl"] },
  },
  { scope: "core", kind: "note", what: "A note your Sylo keeps about you", disposition: { how: "exported", into: ["notes.md", "data/notes.jsonl"] } },
  {
    scope: "core",
    kind: "source",
    what: "Where a note was learned: a message, a conversation, an import",
    disposition: { how: "exported", into: ["data/sources.jsonl"] },
  },
  {
    scope: "core",
    kind: "source-body",
    what: "A part of the words you pasted for your Sylo to read: the whole paste is written out while its source stands",
    disposition: { how: "exported", into: ["imports/"] },
  },
  {
    scope: "core",
    kind: "page",
    what: "A page of Mepedia: one subject's article, or yours",
    disposition: { how: "exported", into: ["pages/", "data/pages.jsonl"] },
  },
  {
    scope: "core",
    kind: "profile",
    what: "Your Sylo's name and look, what it calls you, your custom words, and your Personal Info (emails, phone numbers, addresses, ids)",
    disposition: { how: "exported", into: ["data/profile.jsonl"] },
  },
  { scope: "core", kind: "keeping", what: "Your setting for what your Sylo keeps", disposition: { how: "exported", into: ["data/keeping.jsonl"] } },
  {
    scope: "core",
    kind: "brief",
    what: "Your brief: the lines your Sylo is given in every turn",
    disposition: { how: "exported", into: ["data/brief.jsonl"] },
  },
  { scope: "core", kind: "autonomy", what: "Your Sylo's autonomy level", disposition: { how: "exported", into: ["data/autonomy.jsonl"] } },
  {
    scope: "core",
    kind: "stickers",
    what: "Your sticker book: what you and your Sylo have done together",
    disposition: { how: "exported", into: ["README.md", "data/stickers.jsonl"] },
  },
  {
    scope: "core",
    kind: "journal-entry",
    what: "One thing your Sylo did, in its journal",
    disposition: { how: "exported", into: ["data/journal.jsonl"] },
  },
  {
    scope: "core",
    kind: "journal-day",
    what: "A day's summary in your Sylo's journal",
    disposition: { how: "exported", into: ["data/journal.jsonl"] },
  },
  {
    scope: "core",
    kind: "journal-item",
    what: "One piece of work your Sylo did for you, in its journal",
    disposition: { how: "exported", into: ["data/journal.jsonl"] },
  },
  {
    scope: "core",
    kind: "journal-period",
    what: "A day's, week's, month's or year's summary in your Sylo's journal",
    disposition: { how: "exported", into: ["data/journal.jsonl"] },
  },
  {
    scope: "core",
    kind: "todos",
    what: "Your to-do list: what you have ticked, and in what order",
    disposition: { how: "exported", into: ["data/todos.jsonl"] },
  },
  {
    scope: "connectors",
    kind: "connection",
    what: "A connected account",
    disposition: { how: "labels", into: ["data/connections.jsonl"] },
  },
] as const satisfies readonly MappedKind[];

/** The kinds your Sylo seals in its own storage alone. */
export const SYLO_ONLY_KINDS = [
  {
    scope: "conversation",
    kind: "reaction",
    what: "Your reaction to a message",
    disposition: { how: "sylo-only", shown: "the conversation's newest messages" },
  },
  {
    scope: "conversation",
    kind: "sylo-reaction",
    what: "Your Sylo's reaction to a message of yours",
    disposition: { how: "sylo-only", shown: "the conversation's newest messages" },
  },
  {
    scope: "conversation",
    kind: "memory-index",
    what: "What search by meaning keeps of a message: a vector and word hashes, derived and made again from the messages",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "zone",
    what: "The time zone you told your Sylo you live in, and the one your device reported then",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "uncensored",
    what: "Your Uncensored setting, the version of the Terms you accepted for it and when, and which side chats you fixed to it: it holds no words",
    disposition: { how: "sylo-only", shown: "your setting, your acceptance and its time" },
  },
  {
    scope: "core",
    kind: "memory-index-note",
    what: "What search by meaning keeps of a note: a vector and word hashes, derived and made again from the notes",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "correspondents",
    what: "The people you have written to before (a mail, a share or an invitation that went out), kept so work that read something from outside can still send to them",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "remote-marks",
    what: "The names you gave your coding sessions, and which you archived or deleted in Code, kept so every device shows them the same",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "work-row",
    what: 'Your Sylo\'s working ledger: each ask you made, each task it started and each "when this lands, do that" it holds, kept so a long conversation is not lost',
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "memory-index-journal",
    what: "What search by meaning keeps of a journal item: a vector and word hashes, derived and made again from the items",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "place",
    what: "Where you are: your own words for it, and the city, region and country the network last put you in (a guess, never an address), kept so a routine that runs while no device is open can use it",
    disposition: { how: "sylo-only", shown: "data/routines.jsonl, on the routine that uses it" },
  },
  {
    scope: "core",
    kind: "language",
    what: "The language you set the app to, kept so what your Sylo starts on its own, with no device open, is written in it",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "signin",
    what: "The sign-ins to a site that are open for you to answer: which site and page, and which field your Sylo asked about. Never a login or a password, and gone once answered or lapsed",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "know-how",
    what: "What your Sylo learned about working with you: a few short lines, written twice a day from your recent chat",
    disposition: { how: "sylo-only", shown: "Settings, Learned" },
  },
  {
    scope: "core",
    kind: "apps",
    what: "Your apps and where they sit, the skills you saved and the soul you use",
    disposition: { how: "sylo-only", shown: "Manage apps" },
  },
  { scope: "conversation", kind: "thread", what: "A side chat's title, pin and archive", disposition: { how: "sylo-only", shown: "side chats' titles" } },
  {
    scope: "conversation",
    kind: "chat",
    what: "A chat in your list: its kind, when it began and its newest message. No words of yours",
    disposition: { how: "sylo-only" },
  },
  { scope: "conversation", kind: "chats-state", what: "That your chats list was filled from your side chats, and how far", disposition: { how: "sylo-only" } },
  {
    scope: "conversation",
    kind: "receipt",
    what: "Where a card under your Sylo's reply stood: which note or page, the change, the turn. No words of yours",
    disposition: { how: "sylo-only", shown: "the cards under your Sylo's replies" },
  },
  { scope: "conversation", kind: "run", what: "Something your Sylo worked on in the background", disposition: { how: "sylo-only", shown: "data/runs.jsonl" } },
  { scope: "conversation", kind: "mail", what: "What passed between a run and the conversation", disposition: { how: "sylo-only" } },
  { scope: "conversation", kind: "checkpoint", what: "Where a run had got to, to carry on from", disposition: { how: "sylo-only" } },
  { scope: "conversation", kind: "approval", what: "An action your Sylo asked you to approve", disposition: { how: "sylo-only" } },
  {
    scope: "core",
    kind: "approval",
    what: "An action a routine's run asked you to approve, while it held no key of your conversation",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "pay-request",
    what: "A payment request that waits for your approval, kept while it waits so a restart doesn't lose it: the shop, the amount, where it ships and your approval once given. Never your card or its code. Gone when it ends, or within a day",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "conversation",
    kind: "vault-request",
    what: "A request to add or change a login, a card or your Sylo's autonomy, kept while it waits for your device: what it names (a site, a username, a card's name, a level), never a password, a card's number or a code",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "conversation",
    kind: "purchase",
    what: "A purchase your Sylo made: your approval, how it ended and the page after, kept 120 days",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "conversation",
    kind: "call",
    what: "A phone call your Sylo placed: whom it called, about what, and what it found",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "app-kv",
    what: "What an app you added keeps for itself in your Drive: its saved items, sealed and padded, shown as the app's data in Drive",
    disposition: { how: "sylo-only", shown: "Drive, Apps" },
  },
  {
    scope: "core",
    kind: "app-key",
    what: "The key an app you added keeps its folder sealed under: never shown and never exported, and destroyed when you clear or remove the app's data",
    disposition: { how: "sylo-only" },
  },
  { scope: "conversation", kind: "call-record", what: "A phone call's record and its transcript", disposition: { how: "sylo-only" } },
  {
    scope: "conversation",
    kind: "call-ask",
    what: "A question your Sylo asked you during a call, its quick replies and your answer",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "call-settings",
    what: "Your call settings: voice, voicemail, your number to share, hold, wait, recording, how long calls are kept",
    disposition: { how: "sylo-only", shown: "Settings, Phone calls" },
  },
  {
    scope: "core",
    kind: "model-settings",
    what: "Which model your Sylo thinks with, and the API key you gave for it (never put in an export)",
    disposition: { how: "sylo-only", shown: "Settings, Model" },
  },
  {
    scope: "core",
    kind: "model-link",
    what: "Your ChatGPT sign-in, so your plan can answer for your Sylo (never put in an export)",
    disposition: { how: "sylo-only", shown: "Settings, Model" },
  },
  { scope: "core", kind: "voice-take", what: "The recording your own voice for calls is made from", disposition: { how: "sylo-only" } },
  {
    scope: "files",
    kind: "track-cover",
    what: "A song's own cover, made small and waiting to be kept beside its file: sealed in your Sylo's storage until then, never sent",
    disposition: { how: "sylo-only" },
  },
  { scope: "core", kind: "voice-consent", what: "The consent you signed to make your own voice, with no audio in it", disposition: { how: "sylo-only" } },
  {
    scope: "core",
    kind: "import-part",
    what: "A part of a paste still arriving: sealed in your Sylo's storage, never sent",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "import-read",
    what: "Which messages of an imported history were already read, as sealed fingerprints: kept in your Sylo's storage, never sent",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "activity-event",
    what: "One thing done to your things: who, what and when, never a word of content",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "client-log",
    what: "One entry of a device's own diagnostic log, kept 3 days: what the app tried and how it went; words only with Include error text on",
    disposition: { how: "sylo-only" },
  },
  { scope: "core", kind: "envelope", what: "Your Transcendence envelope: what your Sylo may do without asking", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "remote-runs", what: "Your coding sessions' folders and first lines, kept so they can be listed", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "routine", what: "A routine's title and instructions", disposition: { how: "sylo-only", shown: "data/routines.jsonl" } },
  { scope: "core", kind: "reminder", what: "A reminder's words", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "reminder-request", what: "Which contact's card a reminder was made from", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "routine-run", what: "A routine's run while your devices slept", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "checkpoint", what: "Where a routine's run had got to", disposition: { how: "sylo-only" } },
  {
    scope: "core",
    kind: "routine-raised",
    what: "What your routines already told you and whether you answered, kept so they only tell you what is new",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "routine-headsup",
    what: "What your heads-up already offered you, what you let go and what waits for the next one, kept so it only tells you what is new",
    disposition: { how: "sylo-only" },
  },
  { scope: "core", kind: "feed-post", what: "A post in your Feed", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "feed-state", what: "What your Feed has shown and learned of your taste", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "feed-media", what: "A picture in a post in your Feed", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "idea", what: "An idea your Sylo offered you", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "idea-state", what: "When your Sylo last looked for ideas, and what it learned you like", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "voice-clip", what: "The recording of a voice message you sent, kept so you can play it back", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "pod-registry", what: "The list of the apps, skills and souls installed on your Sylo", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "pod-bundle", what: "The files of an app, skill or soul installed on your Sylo", disposition: { how: "sylo-only" } },
  { scope: "core", kind: "pod-grants", what: "What you allowed each app installed on your Sylo to do", disposition: { how: "sylo-only" } },
  {
    scope: "core",
    kind: "pod-secret",
    what: "The keys you typed in for apps installed on your Sylo, which are never exported",
    disposition: { how: "sylo-only" },
  },
  {
    scope: "core",
    kind: "page-picture",
    what: "The picture you gave a page in Mepedia",
    disposition: { how: "sylo-only", shown: "pictures/" },
  },
  {
    scope: "core",
    kind: "artifact",
    what: "A document your Sylo wrote or a picture it made: its title (a picture's prompt) and excerpt (a picture's size)",
    disposition: { how: "sylo-only", shown: "data/documents.jsonl" },
  },
  {
    scope: "core",
    kind: "artifact-body",
    what: "A document your Sylo wrote: its text; a picture it made: the picture",
    disposition: { how: "sylo-only", shown: "documents/ and pictures/" },
  },
  {
    scope: "core",
    kind: "attachment",
    what: "A picture or file you attached in the conversation: its bytes, its words and its name",
    disposition: { how: "sylo-only" },
  },
] as const satisfies readonly MappedKind[];

/** The kinds the backend keeps that the export doesn't take yet. */
export const NOT_YET_KINDS = [
  { scope: "files", kind: "folder", what: "A folder in your Drive: its name and the folder it sits in", disposition: { how: "not-yet" } },
  { scope: "files", kind: "file", what: "A file you keep in your Drive: its name, type, size and pieces", disposition: { how: "not-yet" } },
  {
    scope: "files",
    kind: "lock-info",
    what: "The Locked folder's public record: its id, key id and public key, and the password wrap when it has one",
    disposition: { how: "not-yet" },
  },
  { scope: "core", kind: "contact", what: "A contact of yours: whose it is, your label for them and their card", disposition: { how: "not-yet" } },
  { scope: "core", kind: "peer-item", what: "What you asked or sent another person, and how it ended", disposition: { how: "not-yet" } },
  {
    scope: "files",
    kind: "track",
    what: "A song in your Music: its title, artist and the file it plays (sealed beside the file while that is in Locked)",
    disposition: { how: "not-yet" },
  },
  { scope: "files", kind: "playlist", what: "A playlist in your Music: its name and its songs in order", disposition: { how: "not-yet" } },
  {
    scope: "connectors",
    kind: "custom",
    what: "A connected account of a server you added by its address",
    disposition: { how: "not-yet" },
  },
  {
    scope: "connectors",
    kind: "custom_tools",
    what: "The tool list a server you added by its address offered",
    disposition: { how: "not-yet" },
  },
] as const satisfies readonly MappedKind[];

export const RECORD_MAP: readonly MappedKind[] = [...BACKEND_KINDS, ...SYLO_ONLY_KINDS, ...NOT_YET_KINDS];

/** The map's entry for a kind, or undefined for one it doesn't name. */
export function mapped(scope: string, kind: string): MappedKind | undefined {
  return RECORD_MAP.find((entry) => entry.scope === scope && entry.kind === kind);
}
