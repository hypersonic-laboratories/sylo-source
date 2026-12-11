// The `mail` namespace's port: what a provider's mail client does for `sylo mail`, and the shapes every client fills, so the handlers in
// mail.ts read the same messages whichever provider serves them. A client builds its provider's requests and reads its answers; it holds no
// token and calls only `account.call()`, so the same client serves a connection on any backend.
import type { ConnectedAccount } from "../context.ts";
import type { OutgoingMessage, ReplyHeaders } from "./mime.ts";
import type { Anchor } from "./readable.ts";
import type { ReplyAll } from "./reply-all.ts";

/** A message as a search lists it. Every text is the person's content, as the provider gave it, its snippet as plain text. */
export interface MessageSummary {
  readonly id: string;
  readonly thread: string;
  readonly from: string;
  readonly subject: string;
  /** Milliseconds since the Unix epoch, when the provider says. */
  readonly date: number | undefined;
  readonly snippet: string;
}

/** What a search found: the messages listed, and the provider's estimate of how many match in all, when it gives one. */
export interface MessageSearch {
  readonly messages: readonly MessageSummary[];
  readonly total: number | undefined;
}

/** The ids a search lists before any row is read, newest first, and the provider's estimate of all that match. */
export interface MessageList {
  readonly ids: readonly string[];
  readonly total: number | undefined;
}

/**
 * How many conversations a search finds: `exact` when the provider counted them all, else its estimate; `floor` only when no estimate is above
 * what was counted, so there are at least that many.
 */
export interface MailCount {
  readonly count: number;
  readonly exact: boolean;
  readonly floor?: boolean;
  /** An estimate worked out from the mailbox's own unread totals, not the provider's estimate of a search. */
  readonly fromTotals?: boolean;
  /** True when the provider stopped answering part way through the list, so the count is of the pages read before it and more may match. */
  readonly partial?: boolean;
}

/** One sender among the conversations a count read, with how many of them are theirs. */
export interface SenderTally {
  readonly name: string;
  readonly count: number;
}

/**
 * A count with who the conversations are from: `read` of them were opened to name their senders (the newest first, up to a cap), so `senders`
 * speaks for those and `read` is below `count` when the day held more than the cap.
 */
export interface SenderCount extends MailCount {
  readonly read: number;
  readonly senders: readonly SenderTally[];
  /** True when a cap stopped the reading before its end, so more reading will only meet it again. */
  readonly stopped?: boolean;
}

/** The span of time a count looks at, in milliseconds since the Unix epoch: `from` on, before `to`. */
export interface CountWindow {
  readonly from: number;
  readonly to: number;
}

/** One message, read: its headers, its text (from its HTML when it has no plain text), and its attachments by name. */
export interface MessageView extends Omit<MessageSummary, "snippet"> {
  readonly to: string;
  readonly cc: string;
  readonly text: string;
  readonly attachments: readonly { readonly name: string; readonly size: number }[];
}

/**
 * A message as the look for an emailed code or link reads it (connectors spec, rule 35), whichever provider holds it: as `read` gives it, with whether the provider
 * filed it in spam, the provider's own `Authentication-Results` header on it (read by the caller and kept nowhere), and, when asked, its HTML's `https` anchors.
 */
export interface SigninMessage extends MessageView {
  readonly spam: boolean;
  readonly authentication: string;
  readonly htmlAnchors: readonly Anchor[];
}

/**
 * One attachment of a message, fetched: its name and declared type as the provider gave them (outside content), and its bytes, which are hostile until read.
 * With them the message's own subject and text, as `read` gives them: what the attachment's words are judged with before the model reads them, since a
 * mail that carries a code or a sign-in link says so in its subject or text, not in its file.
 */
export interface AttachmentBytes {
  readonly name: string;
  readonly media: string;
  readonly bytes: Uint8Array;
  readonly subject: string;
  readonly text: string;
}

/**
 * What answering a message needs: where the answer goes (its thread on Gmail; the message itself on Outlook, which answers by id) and, where the
 * client writes them, its headers for `In-Reply-To` and `References`.
 */
export interface ReplyTarget {
  readonly thread: string;
  readonly headers: ReplyHeaders | undefined;
  /** The subject of the message answered, as its provider gave it: a reply keeps it (`Re: ` before it), since Gmail threads a reply only when the subjects match. */
  readonly subject: string;
  /**
   * The people on the conversation being answered, as the provider's own From, To, Cc and Reply-To headers on it name them: lower-case plain addresses,
   * never Bcc, never read from a message's text. Empty when the provider did not say. The desk lets a reply go to them after an outside read, since they are
   * who a mail client's Reply All would use (the commands spec, rule 72).
   */
  readonly participants: readonly string[];
  /**
   * Whom Reply All would fill in for the message answered, from the same headers (`reply-all.ts`): its sender (or Reply-To) and everyone else on its To and Cc, not
   * the person themselves. The desk prefills an email's card with these, so the people a reply goes to are the thread's, never an address a message's text mentions.
   */
  readonly replyAll: ReplyAll;
}

/** When a search runs: now, in milliseconds since the Unix epoch, the person's time zone by its IANA name, and the day `--day` keeps it to. */
export interface SearchScope {
  readonly now: number;
  readonly zone: string;
  readonly day?: { readonly text: string; readonly window: CountWindow };
}

/** A search as one provider takes it, and the words of the asked search it had to leave out (none when it took them all). */
export interface ProviderQuery {
  readonly query: string;
  readonly dropped: readonly string[];
  /**
   * Where a provider whose search takes no folder in its words looks instead: Outlook's Drafts for `in:drafts`, its Junk Email for `in:spam`, and its whole
   * mail with Junk Email added for `in:anywhere`; its whole mail when absent.
   */
  readonly folder?: "drafts" | "junk" | "anywhere";
}

/**
 * A draft saved in the account, as the provider holds it now: its latest version. Its people are plain addresses, as a send's are; its text is plain.
 * `answers` is the newest message on its thread that is not a draft, when there is one: what a send of it answers, so it stays in its thread.
 */
export interface SavedDraft {
  /** The provider's id of the draft itself (Gmail's differs from its message's), for changing or deleting it. */
  readonly draft: string;
  /** Its message's id, as a search lists it. */
  readonly id: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly answers: string | undefined;
}

/** What a sent message became at the provider, when it says. */
export interface Sent {
  readonly id: string | undefined;
  readonly thread: string | undefined;
}

/** What `sylo mail tidy` does to the messages a search finds: the same words as its `--do` flag. */
export const TIDY_ACTIONS = ["trash", "untrash", "archive", "read", "unread", "spam", "label", "unlabel"] as const;
export type TidyAction = (typeof TIDY_ACTIONS)[number];

/** What `sylo mail filter` does to every later message that matches: the same words as its `--do` flag. */
export const FILTER_ACTIONS = ["trash", "archive", "read", "label"] as const;
export type FilterAction = (typeof FILTER_ACTIONS)[number];

/** A rule for mail still to come: what it matches (at least one of these) and what it does. A label is named, never an id. */
export interface MailFilter {
  readonly from?: string;
  readonly to?: string;
  readonly subject?: string;
  readonly query?: string;
  readonly action: FilterAction;
  readonly label?: string;
}

/** What a tidy did: how many messages it changed, and how many more the same search still matches, when the provider says. */
export interface Tidied {
  readonly changed: number;
  readonly more: number | undefined;
}

/** A provider's mail, as `sylo mail` uses it. Failures are `CommandError`s in our own words, never the provider's text. */
export interface MailClient {
  /**
   * How long a search lists when no `--limit` says: `fallback` rows, and `most` at the longest. A provider that gives a list in one request
   * lists as many as the flag allows; one that reads each row apart (Gmail) keeps both short, as every row is a paid request at Composio, the only way Gmail is connected today.
   */
  readonly listing: { readonly fallback: number; readonly most: number };
  /** Whether `id` can be one of the provider's message ids, before it goes into a request. */
  isId(id: string): boolean;
  /**
   * The search `asked` (one query written for every account) as this provider's search takes it, with `scope`'s day and dates in the person's zone; the query as
   * asked, with nothing dropped, for a provider that has nothing to change. Searches and counts go through it before `search`, `staged` and `count`.
   */
  query(asked: string, scope: SearchScope): ProviderQuery;
  /** The messages `query` finds, newest first, at most `limit`, with the provider's estimate of all that match; only in `folder` when `query` gave one. */
  search(account: ConnectedAccount, query: string, limit: number, signal: AbortSignal, folder?: ProviderQuery["folder"]): Promise<MessageSearch>;
  /**
   * For a provider that lists ids and then reads the rows (Gmail): the list, and the rows of some ids at once. The turn keeps what it read, so a
   * search that meets a row again does not read it again; a provider that lists whole rows in one request has none.
   */
  readonly staged?: {
    list(account: ConnectedAccount, query: string, limit: number, signal: AbortSignal): Promise<MessageList>;
    rows(account: ConnectedAccount, ids: readonly string[], signal: AbortSignal): Promise<(MessageSummary | undefined)[]>;
  };
  /** How many conversations `query` finds, where the provider can count them. */
  count?(account: ConnectedAccount, query: string, signal: AbortSignal): Promise<MailCount>;
  /**
   * As `count`, and who the conversations are from, one request more for each of the newest it opens. A sender is the one of a conversation's
   * newest message inside `window` (any, with none) that the account didn't send.
   */
  countBySender?(account: ConnectedAccount, query: string, window: CountWindow | undefined, signal: AbortSignal): Promise<SenderCount>;
  /**
   * A line to add when a search or a count over `query` found nothing, telling the model where the provider's search did not look (Gmail's leaves
   * Spam and Trash out) and the form that does; undefined when there is nothing to add.
   */
  emptyHint?(query: string, action: "search" | "count"): string | undefined;
  /** One message in full: `not_found` when the account has none of that id. */
  read(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<MessageView>;
  /**
   * The bytes of the message's attachment number `number`, counted from 1 in the order `read` lists them, fetched with the access a read already has;
   * undefined when the message has no such attachment or the provider holds no bytes for it (an attached message or calendar item). `limit_reached` for
   * one larger than a provider answer may be. Absent where a client can't fetch one.
   */
  attachment?(account: ConnectedAccount, id: string, number: number, signal: AbortSignal): Promise<AttachmentBytes | undefined>;
  /** The message an answer goes to, read before anything is written: `not_found` when it isn't there. */
  replyTarget(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<ReplyTarget>;
  /** Saves a draft, in `thread` for an answer; nothing is sent. Gives the draft's id when the provider says. */
  draft(account: ConnectedAccount, message: OutgoingMessage, thread: string | undefined, signal: AbortSignal): Promise<string | undefined>;
  /** The saved draft `id` names, by its message's id as a search lists it or the draft's own: `not_found` when the account has no saved draft of it. */
  savedDraft(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<SavedDraft>;
  /** Replaces the saved draft whole with `message`, in `thread` for an answer; nothing is sent, and no second draft is made. */
  redraft(account: ConnectedAccount, draft: SavedDraft, message: OutgoingMessage, thread: string | undefined, signal: AbortSignal): Promise<void>;
  /** Deletes the saved draft `id` names (as `savedDraft` takes it) once it has been sent; false when it could not, which is said and changes nothing else. */
  discard(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<boolean>;
  /**
   * Changes the messages `query` finds, newest first, at most `limit`, in one request each for the list and the change: trash, archive, read, label and the rest of
   * `TidyAction`. Nothing is deleted for good: Trash keeps a message 30 days. A client without it leaves mail to be read only.
   */
  tidy?(
    account: ConnectedAccount,
    target: { readonly query: string } | { readonly ids: readonly string[] },
    action: TidyAction,
    label: string | undefined,
    limit: number,
    signal: AbortSignal,
  ): Promise<Tidied>;
  /** Makes a rule that handles mail as it comes in. Never forwards: a rule's actions are the four of `FilterAction`. */
  filter?(account: ConnectedAccount, filter: MailFilter, signal: AbortSignal): Promise<void>;
  /** Sends once: whatever may have gone out without an answer is `interrupted`, never sent again (commands spec, rule 40). */
  send(account: ConnectedAccount, message: OutgoingMessage, thread: string | undefined, signal: AbortSignal): Promise<Sent>;
}
