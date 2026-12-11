// The receipts your Sylo left in a conversation, told again to a connection that syncs (the client protocol, rules 860 to 866): the "Remembered"
// cards for notes and the cards for pages, and any kind a later minor adds. Live, a receipt is the frame that told the change (`note`, rule 141;
// `page_receipt`, rule 201), shown once under its turn's reply. The server keeps a pointer to each, sealed in its own storage, and a sync brings
// each back as a `receipt` that says where it stood when the change was made and how the thing it is about stands now.
//
// A pointer holds a kind, a target's id, a version and the turn's name: never a word. The words a card shows are read from the target at sync
// time, so a note the person has forgotten for good leaves no copy of its words in the receipts.

/**
 * The minor that added the replay of receipts (rules 860 to 866). It is above `PROTOCOL_MINOR` and the server's: a connection is told a `receipt` only once its
 * negotiated minor reaches this, and the global raise that gets it there waits until every minor from 113 to 119 has its codec (a client must not claim a minor whose
 * frames it cannot speak, rule 10). This number and the spec are all a renumbering touches.
 */
export const RECEIPTS_MINOR = 120;

/**
 * The minor from which a to-do's or a reminder's card may hold what it showed at any standing, a reminder's `schedule` (how it repeats, whole, as Tasks reads it),
 * and the list's card is told again in a sync (rules 860 to 863 and 1011). A connection below it is told the card as it was told before: its words only while the
 * item stands as the change left it, and no `schedule` (`forMinor`).
 */
export const RECEIPT_SCHEDULE_MINOR = 195;

/** The most receipts a sync brings: the newest. A card for a reply older than the replay's messages has no reply to stand under. */
export const MAX_RECEIPTS_REPLAYED = 100;

/** How the target stands now against the receipt's version (rule 862). A standing is a closed set: a later minor that adds one raises the minor, and no older connection is sent it. */
export const receiptStandings = ["current", "changed", "gone"] as const;
export type ReceiptStanding = (typeof receiptStandings)[number];

/**
 * What your Sylo did, by kind (rule 861): the notes' `added`, `changed` and `forgot`; the pages' `made`, `written` and `forgotten`; a to-do's `added`, `done`
 * and `undone`, `listed` for the whole list and, from `RECEIPT_SCHEDULE_MINOR`, `removed` for an item taken off it (rule 1011); a reminder's `set` and `cancelled`.
 */
export const RECEIPT_CHANGES = {
  note: ["added", "changed", "forgot"],
  page: ["made", "written", "forgotten"],
  todo: ["added", "done", "undone", "listed", "removed"],
  reminder: ["set", "cancelled"],
} as const;

/** The kinds this version knows how to show (rule 861); a client skips any other. */
export const receiptKinds = ["note", "page", "todo", "reminder"] as const;
export type ReceiptKind = (typeof receiptKinds)[number];

/** A target's id as text (rule 861): a note's number, a page's 22 base64url characters, an item's or a reminder's id, or `list` for the whole list. */
export const RECEIPT_TARGET = /^[A-Za-z0-9_-]{1,64}$/;
