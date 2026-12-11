// Gmail's API as the `mail` actions use it (connectors spec, rules 28 to 30): every request goes through the connection, whichever backend makes
// it, and every answer is outside content, read into the person's data here and never passed on as Gmail wrote it. What fails is our own words.
import * as z from "zod";
import { CommandError } from "../command.ts";
import { CallNotSent, type ConnectedAccount, type ProviderRequest, type ProviderResponse } from "../context.ts";
import type { ModelError } from "../output.ts";
import { type BatchPart, batchGet, batchOutcome, isLimited } from "./gmail-batch.ts";
import type {
  AttachmentBytes,
  CountWindow,
  MailClient,
  MailCount,
  MailFilter,
  MessageList,
  MessageSearch,
  MessageSummary,
  MessageView,
  ReplyTarget,
  SavedDraft,
  SenderCount,
  Sent,
  SigninMessage,
  Tidied,
  TidyAction,
} from "./mail-client.ts";
import { gmailScoped } from "./mail-query.ts";
import { addressesIn, base64url, buildBytes, buildMessage, fromBase64, type OutgoingMessage, replyHeaders } from "./mime.ts";
import { scopeLacked, scopeLackedBy403 } from "./provider-answer.ts";
import { type Anchor, anchorsIn, charsetOf, MAX_HTML_ANCHORS, mediaType, readable } from "./readable.ts";
import { NO_REPLY_ALL, replyAllOf } from "./reply-all.ts";

/** The person's own mailbox on Gmail's one `api` origin (connectors spec, rule 28). */
export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
/** Gmail's upload endpoints, for a message too big for a JSON body; the same origin as the API. */
export const GMAIL_UPLOAD_API = "https://gmail.googleapis.com/upload/gmail/v1/users/me";

/** Gmail's ids of messages and threads, as its answers give them; anything else is no id of Gmail's. */
const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** How deep a message's MIME parts are read: a real email nests a few levels. */
const MAX_DEPTH = 12;

/** Whether `id` can be one of Gmail's ids, before it goes into a request's path. */
export function isGmailId(id: string): boolean {
  return ID.test(id);
}

/**
 * The messages `query` finds, newest first, at most `limit`, and Gmail's estimate of how many there are in all; one that went between the search
 * and its read is left out. The list gives ids alone (its thread list gives a snippet but no sender or subject), so the rows are read after it:
 * in one batch request when there are several, and one request each only when Gmail's batch can't be had (connectors spec, rule 57), so a
 * search is two requests whatever its length, where it was `limit` + 1. Only the three headers a row shows are asked for.
 */
export async function searchMessages(account: ConnectedAccount, query: string, limit: number, signal: AbortSignal): Promise<MessageSearch> {
  const listed = await listMessages(account, query, limit, signal);
  const read = await readSummaries(account, listed.ids, signal);
  return { messages: read.flatMap((message) => (message === undefined ? [] : [message])), total: listed.total };
}

/** The ids `query` finds, newest first, at most `limit`, with Gmail's estimate of all: one request, and no row read yet. */
export async function listMessages(account: ConnectedAccount, asked: string, limit: number, signal: AbortSignal): Promise<MessageList> {
  const query = gmailQuery(asked);
  const url = `${GMAIL_API}/messages?q=${encodeURIComponent(query)}&maxResults=${limit}${spamTrashParam(query)}`;
  const listed = await getJson(account, url, listSchema, signal, BAD_QUERY);
  return {
    ids: (listed.messages ?? [])
      .map((message) => message.id)
      .filter(isGmailId)
      .slice(0, limit),
    total: listed.resultSizeEstimate,
  };
}

/** One message as a search row: its sender, subject, date and snippet in one request; undefined for one that went between the list and now. */
export async function readSummary(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<MessageSummary | undefined> {
  const message = await getJson(account, `${GMAIL_API}/messages/${id}?format=metadata&${SUMMARY_HEADERS}`, messageSchema, signal, undefined);
  return message === undefined ? undefined : summaryOf(message);
}

/** Messages in one batch: each is five of Gmail's quota units, and a batch of fifty is the most its per-second share takes at once. */
const MESSAGES_PER_BATCH = 50;

const SUMMARY_HEADERS = ["From", "Subject", "Date"].map((name) => `metadataHeaders=${name}`).join("&");

function summaryOf(message: GmailMessage): MessageSummary {
  const header = headerReader(message.payload?.headers);
  return {
    id: message.id,
    thread: message.threadId,
    from: header("From"),
    subject: header("Subject"),
    date: dateOf(message),
    snippet: decodeSnippet(message.snippet ?? ""),
  };
}

/**
 * The rows of `ids`, in order and undefined for one that went since it was listed: one batch request for up to fifty, and one request each for
 * what the batch did not answer (the batch refused as a whole, or a part of it rate limited), so a failure of the batch costs what it always did.
 */
export async function readSummaries(account: ConnectedAccount, ids: readonly string[], signal: AbortSignal): Promise<(MessageSummary | undefined)[]> {
  const rows: (MessageSummary | undefined)[] = [];
  for (let at = 0; at < ids.length; at += MESSAGES_PER_BATCH) {
    const group = ids.slice(at, at + MESSAGES_PER_BATCH);
    const parts =
      group.length < 2
        ? undefined
        : await batchGet(
            account,
            group.map((id) => `messages/${id}?format=metadata&${SUMMARY_HEADERS}`),
            signal,
          );
    rows.push(
      ...(await Promise.all(
        group.map(async (id, index) => {
          const part = parts?.[index];
          if (part === undefined || part.status === 429 || part.status >= 500) {
            return readSummary(account, id, signal);
          }
          if (part.status === 400 || part.status === 404) {
            return undefined;
          }
          refuseFailure(part, NOT_FOUND);
          return summaryOf(parse(part, messageSchema));
        }),
      )),
    );
  }
  return rows;
}

/** The most conversations one page of a count lists, Gmail's own cap, and the most pages a count reads before it settles for Gmail's estimate. */
const COUNT_PAGE = 500;
const COUNT_PAGES = 3;

/**
 * How many conversations `query` finds. The inbox, its unread, drafts, spam and trash are one read of the label's totals, which Gmail keeps
 * exactly. Every other search lists conversation ids, 500 to a page and at most three pages: a list that ends is counted exactly, and one that
 * doesn't gives Gmail's estimate, said to be one. Starred, unread, sent and important are among those: a label's totals include conversations
 * in Spam and Trash, which a search leaves out, so they would not be the number a search finds.
 */
export async function countConversations(account: ConnectedAccount, asked: string, signal: AbortSignal): Promise<MailCount> {
  const query = gmailQuery(asked);
  const label = labelOf(query);
  if (label !== undefined) {
    const totals = await getJson(account, `${GMAIL_API}/labels/${label.id}`, labelSchema, signal, BAD_QUERY);
    const count = label.unread ? totals.threadsUnread : totals.threadsTotal;
    if (count !== undefined) {
      return { count, exact: true };
    }
  }
  const listed = await listThreads(account, query, signal);
  const counted = listed.ids.length;
  const { estimate } = listed;
  if (listed.ended) {
    return { count: counted, exact: true };
  }
  if (listed.partial === true) {
    return { count: counted, exact: false, floor: true, partial: true };
  }
  // More pages than were read. For unread, the mailbox's own totals are the better figure (Gmail's thread estimate runs low, even under what was
  // counted); otherwise Gmail's estimate is the answer when it is larger than what was counted, and when it isn't only a floor is known.
  const unread = await unreadEstimate(account, query, counted, signal);
  if (unread !== undefined) {
    return unread;
  }
  return countOf(false, counted, estimate);
}

/** A list's count: exact when it ended, else Gmail's estimate if it is above what was counted, and only a floor when it is not. */
function countOf(ended: boolean, counted: number, estimate: number | undefined): MailCount {
  if (ended) {
    return { count: counted, exact: true };
  }
  return estimate !== undefined && estimate > counted ? { count: estimate, exact: false } : { count: counted, exact: false, floor: true };
}

/**
 * The conversation ids `query` finds, newest first, at most three pages of 500: `ended` when the list ran out, else Gmail's estimate of all of
 * them. A page the provider does not answer in time is asked for once more; if a later page still gets no answer the pages read stand and the list
 * says `partial`, while the first page failing twice is the count's failure, told with how to go on.
 */
async function listThreads(
  account: ConnectedAccount,
  query: string,
  signal: AbortSignal,
): Promise<{ readonly ids: string[]; readonly ended: boolean; readonly estimate: number | undefined; readonly partial?: boolean }> {
  const ids: string[] = [];
  let estimate: number | undefined;
  let token: string | undefined;
  for (let page = 0; page < COUNT_PAGES; page += 1) {
    const paging = token === undefined ? "" : `&pageToken=${encodeURIComponent(token)}`;
    const url = `${GMAIL_API}/threads?q=${encodeURIComponent(query)}&maxResults=${COUNT_PAGE}${spamTrashParam(query)}&fields=${encodeURIComponent("threads(id),nextPageToken,resultSizeEstimate")}${paging}`;
    let listed: z.infer<typeof threadListSchema>;
    try {
      listed = await getJsonAgain(account, url, threadListSchema, signal);
    } catch (error) {
      if (!unanswered(error, signal)) {
        throw error;
      }
      if (page === 0) {
        throw new CommandError(
          {
            code: "unavailable",
            message: "Gmail didn't answer in time, twice, so nothing was counted.",
            hint: "Say plainly that it could not be counted right now, and offer to try again. Don't search to fill the gap.",
          },
          { cause: error },
        );
      }
      return { ids, ended: false, estimate, partial: true };
    }
    ids.push(...(listed.threads ?? []).map((thread) => thread.id).filter(isGmailId));
    estimate ??= listed.resultSizeEstimate;
    token = listed.nextPageToken;
    if (token === undefined) {
      return { ids, ended: true, estimate };
    }
  }
  return { ids, ended: false, estimate };
}

/** Whether a read failed only because the provider didn't answer in time or answered with a server error (both are `unavailable`): a call that was never sent, a lost sign-in or a stopped turn is not that. */
function unanswered(error: unknown, signal: AbortSignal): boolean {
  return !signal.aborted && error instanceof CommandError && !(error instanceof CallNotSent) && error.error.code === "unavailable";
}

/** `getJson` for a read that changes nothing, repeated once when the provider didn't answer in time: asking again can't do any harm. */
async function getJsonAgain<T>(account: ConnectedAccount, url: string, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
  try {
    return await getJson(account, url, schema, signal, BAD_QUERY);
  } catch (error) {
    if (!unanswered(error, signal)) {
      throw error;
    }
    return getJson(account, url, schema, signal, BAD_QUERY);
  }
}

/** The most conversations a count by sender opens, a few to a batch request: a count by sender is the list and this many over `THREADS_PER_BATCH`. */
export const MOST_SENDER_READS = 30;
/** Conversations in one batch: each is ten of Gmail's quota units, and fifteen keeps a batch inside its per-second share. */
const THREADS_PER_BATCH = 15;
/** The most senders a count by sender names. */
const MOST_SENDERS = 10;
/**
 * How many conversations `query` finds and who they are from, in one go: the list, then the headers of the newest `MOST_SENDER_READS`
 * conversations, fifteen to a batch request (Gmail gives no sender in a list). A conversation counts once, for the
 * sender of its newest message in `window` that the account didn't send itself. The count is the list's, exact when the list ends; `read` says
 * how many of them the senders speak for.
 */
export async function countBySender(account: ConnectedAccount, asked: string, window: CountWindow | undefined, signal: AbortSignal): Promise<SenderCount> {
  const listed = await listThreads(account, gmailQuery(asked), signal);
  const counted = listed.ids.length;
  const estimate = listed.estimate;
  const total: MailCount = listed.partial === true ? { count: counted, exact: false, floor: true, partial: true } : countOf(listed.ended, counted, estimate);
  const opened = listed.ids.slice(0, MOST_SENDER_READS);
  const fields = encodeURIComponent("messages(internalDate,labelIds,payload/headers)");
  const threadPath = (id: string): string => `threads/${id}?format=metadata&metadataHeaders=From&fields=${fields}`;
  const read: (z.infer<typeof threadSchema> | undefined)[] = [];
  let stopped = false;
  const left = (error: unknown): undefined => {
    stopped ||= error instanceof CommandError && error.error.code === "limit_reached";
    return skipped(error, signal);
  };
  const alone = async (id: string): Promise<z.infer<typeof threadSchema> | undefined> =>
    stopped ? undefined : getJson(account, `${GMAIL_API}/${threadPath(id)}`, threadSchema, signal, undefined).catch(left);
  // A batch gives a few conversations in one request; what it does not answer is read one request each, as every conversation once was.
  for (let at = 0; at < opened.length && !stopped; at += THREADS_PER_BATCH) {
    const group = opened.slice(at, at + THREADS_PER_BATCH);
    const parts = group.length < 2 ? undefined : await batchGet(account, group.map(threadPath), signal).catch(left);
    read.push(
      ...(await Promise.all(
        group.map(async (id, index) => {
          const part = parts?.[index];
          if (part === undefined || part.status === 429 || part.status >= 500) {
            return alone(id);
          }
          if (part.status < 200 || part.status >= 300) {
            return undefined;
          }
          const thread = threadSchema.safeParse(parseJson(part.text));
          return thread.success ? thread.data : undefined;
        }),
      )),
    );
  }
  // A host may hand over the label with the marks that tell accounts apart (" (gmail)", " #2"), which are not part of the address the person writes from.
  const own = account.label.replace(/(?: \([a-z0-9_-]+\))?(?: #\d+)?$/, "").toLowerCase();
  const tally = new Map<string, { name: string; count: number }>();
  for (const thread of read) {
    const sender = threadSender(thread, window, own);
    if (sender === undefined) {
      continue;
    }
    const held = tally.get(sender.key);
    if (held === undefined) {
      tally.set(sender.key, { name: sender.name, count: 1 });
    } else {
      held.count += 1;
    }
  }
  const senders = [...tally.values()].toSorted((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, MOST_SENDERS);
  return { ...total, read: read.filter((thread) => thread !== undefined).length, senders, ...(stopped ? { stopped } : {}) };
}

/**
 * A conversation that could not be opened is left out of the senders and told in `read`, so the count the list already gave still stands; a
 * lost sign-in or a stopped call is not a conversation's own failure and goes on.
 */
function skipped(error: unknown, signal: AbortSignal): undefined {
  if (signal.aborted || !(error instanceof CommandError) || error.error.code === "not_connected") {
    throw error;
  }
  return undefined;
}

/** The sender of a conversation's newest message inside the window that the account didn't send; the newest of any sender when it sent them all. */
function threadSender(
  thread: z.infer<typeof threadSchema> | undefined,
  window: CountWindow | undefined,
  own: string,
): { readonly key: string; readonly name: string } | undefined {
  const messages = (thread?.messages ?? [])
    .map((message) => ({
      at: Number(message.internalDate ?? Number.NaN),
      from: parseSender(headerReader(message.payload?.headers)("From")),
      sent: message.labelIds?.some((label) => label === "SENT" || label === "DRAFT") === true,
    }))
    .filter((message) => message.from !== undefined)
    .toSorted((a, b) => (Number.isNaN(b.at) ? 0 : b.at) - (Number.isNaN(a.at) ? 0 : a.at));
  const inside = messages.filter((message) => window === undefined || Number.isNaN(message.at) || (message.at >= window.from && message.at < window.to));
  const pool = inside.length > 0 ? inside : messages;
  // Gmail's own SENT and DRAFT labels say a message is the person's whatever address they wrote it from (an alias).
  return (pool.find((message) => !message.sent && message.from?.key !== own) ?? pool[0])?.from;
}

/** A From header as the sender's address (the key) and the name to show: the display name when there is one, else the address. */
function parseSender(from: string): { readonly key: string; readonly name: string } | undefined {
  const text = from.trim();
  const open = text.lastIndexOf("<");
  const bracketed = open >= 0 && text.endsWith(">");
  const address = (bracketed ? text.slice(open + 1, -1) : text).trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(address)) {
    return undefined;
  }
  const display = bracketed ? text.slice(0, open).replace(/^["\s]+|["\s]+$/g, "") : "";
  return { key: address, name: display === "" ? address : display };
}

/**
 * The unread conversations of a mailbox too large to list, as the unread total less the unread in Spam and Trash, which a search leaves out and
 * the total doesn't: an estimate (a conversation in both is taken off twice), far nearer than a floor of the pages read. A label that can't be
 * read leaves it to the caller's floor, not a failed count.
 */
async function unreadEstimate(account: ConnectedAccount, query: string, counted: number, signal: AbortSignal): Promise<MailCount | undefined> {
  if (!UNREAD_SEARCHES.has(query.trim().toLowerCase())) {
    return undefined;
  }
  try {
    const [all, spam, trash] = await Promise.all(
      ["UNREAD", "SPAM", "TRASH"].map((id) => getJson(account, `${GMAIL_API}/labels/${id}`, labelSchema, signal, BAD_QUERY)),
    );
    if (all?.threadsUnread === undefined) {
      return undefined;
    }
    // Gmail leaves a total of nothing out of a label's answer.
    const count = all.threadsUnread - (spam?.threadsUnread ?? 0) - (trash?.threadsUnread ?? 0);
    return count > counted ? { count, exact: false, fromTotals: true } : undefined;
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError) || error.error.code === "not_connected") {
      throw error;
    }
    return undefined;
  }
}

const UNREAD_SEARCHES: ReadonlySet<string> = new Set(["is:unread", "label:unread"]);

/**
 * The searches whose answer is one label's total: the inbox (never in Spam or Trash), drafts, spam and trash, each as `gmailQuery` writes it. Whether
 * the count is of the unread conversations among them is `unread`.
 */
const LABEL_SEARCHES: ReadonlyMap<string, { readonly id: string; readonly unread: boolean }> = new Map([
  ["in:inbox", { id: "INBOX", unread: false }],
  ["label:inbox", { id: "INBOX", unread: false }],
  ["in:inbox is:unread", { id: "INBOX", unread: true }],
  ["is:unread in:inbox", { id: "INBOX", unread: true }],
  ["in:drafts", { id: "DRAFT", unread: false }],
  ["in:draft", { id: "DRAFT", unread: false }],
  ["is:draft", { id: "DRAFT", unread: false }],
  ["label:drafts", { id: "DRAFT", unread: false }],
  ["in:spam", { id: "SPAM", unread: false }],
  ["in:spam is:unread", { id: "SPAM", unread: true }],
  ["is:unread in:spam", { id: "SPAM", unread: true }],
  ["in:trash", { id: "TRASH", unread: false }],
]);

/**
 * Spellings of Gmail's own Spam and Trash that its search doesn't take as those folders, each with the `in:` form it does. Gmail's search leaves
 * Spam and Trash out unless the query says `in:spam`, `in:trash` or `in:anywhere`, so `is:spam` (the form `is:unread` and `is:starred` suggest)
 * finds nothing at all, an empty answer that reads as no spam.
 */
const FOLDER_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ...["is:spam", "label:spam", "in:junk", "is:junk", "label:junk", "folder:spam", "folder:junk", "category:spam"].map((each) => [each, "in:spam"] as const),
  ...["is:trash", "label:trash", "folder:trash", "in:bin", "is:bin", "label:bin", "in:deleted", "is:deleted"].map((each) => [each, "in:trash"] as const),
]);
/** An operator token, whole: after the start, a space, a bracket or a minus, and before the end, a space or a closing bracket. */
const FOLDER_TOKEN = /(^|[\s({-])((?:is|in|label|folder|category):[a-z]+)(?=$|[\s)}])/gi;
/** A query that names a folder or label to look in, or to leave out with a minus. */
const NAMES_FOLDER = /(^|[\s({-])(?:in|label):[a-z0-9]/i;
/** A bare word of a query, not an operator, a quoted phrase or part of an address, that asks about Spam or Trash. */
const ABOUT_SPAM_TRASH = /^(?:spam|junk|trash)$/i;
/** A query that asks for Spam, Trash or both (not one that leaves them out with a minus). */
const ASKS_SPAM_TRASH = /(^|[\s({])in:(?:spam|trash|anywhere)(?=$|[\s)}])/i;

/**
 * A search as Gmail takes it: every spelling of Spam or Trash written as `in:spam` or `in:trash`, a quoted phrase left as the words it finds, and
 * the rest unchanged. Writing it again changes nothing.
 */
export function gmailQuery(query: string): string {
  return query
    .split(/("[^"]*")/)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part.replace(FOLDER_TOKEN, (_, before: string, token: string) => `${before}${FOLDER_SPELLINGS.get(token.toLowerCase()) ?? token}`),
    )
    .join("");
}

/** Whether a query (as `gmailQuery` writes it) asks for Spam, Trash or everything, outside its quoted phrases. */
function asksSpamTrash(query: string): boolean {
  return ASKS_SPAM_TRASH.test(query.replace(/"[^"]*"/g, " "));
}

/**
 * Gmail's own switch for Spam and Trash on a list, set when the query asks for them: the query still decides what is found, so `in:spam` stays
 * Spam alone, and no spelling Gmail reads differently can empty it.
 */
function spamTrashParam(query: string): string {
  return asksSpamTrash(query) ? `&${SPAM_TRASH_PARAM}=true` : "";
}

/** The name of that switch in a list's URL. */
// biome-ignore lint/security/noSecrets: Gmail's parameter name, which the rule reads as random.
export const SPAM_TRASH_PARAM = "includeSpamTrash";

/**
 * What to add when a search or a count over `query` found nothing: Gmail's search leaves Spam and Trash out, so a query about them that found
 * nothing (one with spam, junk or trash as a bare word, never inside a quoted phrase, an address or another operator) is to be tried again as
 * `in:spam`, and any other empty answer says where else to look. Nothing for a query that already looked there or named another folder to look in
 * or leave out.
 */
export function gmailEmptyHint(asked: string, action: "search" | "count"): string | undefined {
  const query = gmailQuery(asked);
  if (asksSpamTrash(query)) {
    return undefined;
  }
  const unquoted = query.replace(/"[^"]*"/g, " ");
  if (unquoted.split(/[\s(){}]+/).some((word) => ABOUT_SPAM_TRASH.test(word))) {
    return `Gmail's search leaves Spam and Trash out, so this did not look there: retry now with sylo mail ${action} --query in:spam (in:trash for Trash), before you reply.`;
  }
  // A search of another folder (in:sent, in:drafts, a label of theirs), or one that left Spam out with a minus, looked where it was told to.
  if (NAMES_FOLDER.test(unquoted)) {
    return undefined;
  }
  return `Gmail's search leaves Spam and Trash out: add in:anywhere to look there too, or use --query in:spam (or in:trash) for them alone.`;
}

function labelOf(query: string): { readonly id: string; readonly unread: boolean } | undefined {
  return LABEL_SEARCHES.get(query.trim().toLowerCase().replace(/\s+/g, " "));
}

/**
 * The ids of the inbox's and spam's messages (the inbox's alone with `inboxOnly`) received from `after` on (whole seconds since the Unix epoch), newest first, at most `limit`: never
 * trash (connectors spec, rule 35).
 */
export async function inboxSince(account: ConnectedAccount, after: number, limit: number, signal: AbortSignal, inboxOnly = false): Promise<string[]> {
  const query = encodeURIComponent(`${inboxOnly ? "in:inbox" : "{in:inbox in:spam}"} after:${Math.max(0, Math.floor(after))}`);
  const listed = await getJson(account, `${GMAIL_API}/messages?q=${query}&maxResults=${limit}`, listSchema, signal, BAD_QUERY);
  return (listed.messages ?? []).map((message) => message.id).filter(isGmailId);
}

/** The mailbox's newest history id and its own address (`users.getProfile`): one request, the baseline the inbox watch looks forward from. */
export async function mailboxProfile(
  account: ConnectedAccount,
  signal: AbortSignal,
): Promise<{ readonly historyId: string; readonly address: string | undefined }> {
  const profile = await getJson(account, `${GMAIL_API}/profile`, profileSchema, signal, NOT_FOUND);
  return { historyId: profile.historyId, address: profile.emailAddress?.toLowerCase() };
}

/** What the mailbox added to the inbox after a history id: the new messages' ids, newest last as Gmail lists them, and the id to look forward from next. */
export interface InboxAdded {
  readonly ids: string[];
  readonly historyId: string;
  /** How many of the messages read were past `limit` and left out, the oldest: the caller counts them, as the look does not move back to them. */
  readonly cut: number;
}

/** Pages of history one look reads at most: a mailbox busier than this between two looks is caught up by the next, never by many requests. */
const HISTORY_PAGES = 2;

function addedIds(listed: z.infer<typeof historySchema>, ids: string[]): void {
  for (const record of listed.history ?? []) {
    for (const added of record.messagesAdded ?? []) {
      if (isGmailId(added.message.id) && !ids.includes(added.message.id)) {
        ids.push(added.message.id);
      }
    }
  }
}

/**
 * The messages added to the inbox since `startHistoryId` (`users.history.list`, `messageAdded` in the `INBOX` label), at most `limit`, in one
 * request for most looks. `expired` when Gmail no longer keeps history that old (404): the caller starts again from `mailboxHistory`.
 */
export async function inboxAddedSince(account: ConnectedAccount, startHistoryId: string, limit: number, signal: AbortSignal): Promise<InboxAdded | "expired"> {
  if (!/^\d{1,20}$/.test(startHistoryId)) {
    return "expired";
  }
  const ids: string[] = [];
  let historyId = startHistoryId;
  // the id of the last history record read: where the next look starts when this one left pages unread
  let readTo = startHistoryId;
  let page: string | undefined;
  for (let at = 0; at < HISTORY_PAGES; at++) {
    const token = page === undefined ? "" : `&pageToken=${encodeURIComponent(page)}`;
    const url = `${GMAIL_API}/history?startHistoryId=${startHistoryId}&historyTypes=messageAdded&labelId=INBOX&maxResults=100${token}`;
    const answer = await account.call({ method: "GET", url }, signal);
    if (answer.status === 404) {
      return "expired";
    }
    refuseFailure(answer, NOT_FOUND);
    const listed = parse(answer, historySchema);
    historyId = listed.historyId ?? historyId;
    addedIds(listed, ids);
    readTo = listed.history?.findLast((record) => record.id !== undefined)?.id ?? readTo;
    page = listed.nextPageToken;
    if (page === undefined) {
      break;
    }
  }
  // A look that left pages unread must not move the baseline past them, and must not stand still either: the next look reads from the last record
  // this one read, so a busy gap is taken in pages over a few looks instead of read again for ever. Only the newest `limit` of what was read is kept.
  const kept = ids.slice(-limit);
  return { ids: kept, historyId: page === undefined ? historyId : readTo, cut: ids.length - kept.length };
}

/** What the inbox watch reads of one message before it decides anything: no body, only the headers it ranks by, Gmail's labels and its snippet. */
export interface MessageHead {
  readonly id: string;
  readonly thread: string;
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly subject: string;
  /** When the provider received it, in milliseconds since the Unix epoch; undefined when it didn't say. */
  readonly date: number | undefined;
  readonly snippet: string;
  readonly labels: readonly string[];
  /** Whether the message carries a `List-Unsubscribe` header, a bulk sender's mark. */
  readonly unsubscribe: boolean;
  /** Whether Gmail's own check of the sender passed: DMARC, or DKIM signed by the From address's own domain. It says who sent it, not that they are to be trusted. */
  readonly authenticated: boolean;
}

const HEAD_HEADERS = ["From", "To", "Cc", "Subject", "Date", "List-Unsubscribe", "Received", "Authentication-Results"]
  .map((name) => `metadataHeaders=${name}`)
  .join("&");

function headOf(message: HeadMessage): MessageHead {
  const header = headerReader(message.payload?.headers);
  return {
    id: message.id,
    thread: message.threadId,
    from: header("From"),
    to: header("To"),
    cc: header("Cc"),
    subject: header("Subject"),
    date: dateOf(message),
    snippet: decodeSnippet(message.snippet ?? ""),
    labels: message.labelIds ?? [],
    unsubscribe: header("List-Unsubscribe") !== "",
    authenticated: receivedChecked(message.payload?.headers, header("From")),
  };
}

/** The first group `pattern` captures in `text`, or an empty string. */
function captured(pattern: RegExp, text: string): string {
  // biome-ignore lint/suspicious/noUnnecessaryConditions: `exec` answers null when the text does not match
  const [, found = ""] = pattern.exec(text) ?? [];
  return found;
}

/** Where the quoted string that opens at `from` ends (the index after its closing quote), or -1 when it never closes. */
function endOfQuote(text: string, from: number): number {
  for (let at = from + 1; at < text.length; at += 1) {
    if (text[at] === "\\") {
      at += 1;
    } else if (text[at] === '"') {
      return at + 1;
    }
  }
  return -1;
}

/** Where the comment that opens at `from` ends (the index after its closing bracket; comments nest), or -1 when it never closes. */
function endOfComment(text: string, from: number): number {
  let depth = 0;
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === "\\") {
      at += 1;
    } else if (text[at] === "(") {
      depth += 1;
    } else if (text[at] === ")") {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    }
  }
  return -1;
}

/** The quoted string or comment that opens at `at`: where it ends, and what stands in its place (an inert `""`, or a space); undefined when it never closes. */
function spanAt(text: string, at: number): { readonly end: number; readonly kept: string } | undefined {
  const quoted = text.charAt(at) === '"';
  const end = quoted ? endOfQuote(text, at) : endOfComment(text, at);
  return end < 0 ? undefined : { end, kept: quoted ? '""' : " " };
}

/**
 * The clauses of one `Authentication-Results` value, split at the semicolons that are not inside a quoted string, comments dropped (they nest), and each
 * quoted string kept as an inert `""`: a sender's envelope address can hold `;dmarc=pass header.from=x` inside quotes, and must not make a clause of
 * its own. A value with an open quote or comment is malformed and has no clauses.
 */
function resultClauses(results: string): string[] | undefined {
  const text = results.toLowerCase();
  const clauses: string[] = [];
  let current = "";
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (char === '"' || char === "(") {
      const span = spanAt(text, at);
      if (span === undefined) {
        return undefined;
      }
      current += span.kept;
      at = span.end;
    } else if (char === ";") {
      clauses.push(current.trim());
      current = "";
      at += 1;
    } else {
      current += char;
      at += 1;
    }
  }
  clauses.push(current.trim());
  return clauses;
}

/**
 * Whether Gmail's own `Authentication-Results` says the mail passed DMARC for the domain of its From address, or was DKIM signed for it. `results` is
 * every such header of the message. Only the result clauses are read, each by the method it begins with (the sender's envelope address can hold
 * `dmarc=pass` and sits inside the SPF clause), comments are dropped, and quoted strings are never split. The check counts only when exactly one header
 * names Gmail (`mx.google.com`) as the one that checked: mail that did not come in through Gmail's own receipt (fetched from another account, imported)
 * can carry a header its sender wrote, and two that claim to be Gmail's cannot be told apart, so neither is believed.
 */
export function senderChecked(results: string | readonly string[], from: string): boolean {
  const values = typeof results === "string" ? [results] : results;
  const claims: string[][] = [];
  for (const value of values) {
    const clauses = resultClauses(value);
    if (clauses === undefined) {
      // Malformed, and it may be Gmail's: it is not read, and it cannot be told from the one that is.
      if (/^\s*mx\.google\.com\b/i.test(value)) {
        return false;
      }
    } else if (clauses[0]?.split(/\s+/)[0] === "mx.google.com") {
      claims.push(clauses);
    }
  }
  const [only] = claims;
  if (only === undefined || claims.length > 1 || only[0] !== "mx.google.com") {
    return false;
  }
  const domain = captured(/@([a-z0-9.-]+)>?\s*$/i, from.trim()).toLowerCase();
  if (domain === "") {
    return false;
  }
  const aligned = (name: string): boolean => name !== "" && (domain === name || domain.endsWith(`.${name}`));
  return only.slice(1).some((clause) => {
    if (clause.startsWith("dmarc=pass ") || clause === "dmarc=pass") {
      return aligned(captured(/\bheader\.from=([a-z0-9.-]+)/, clause));
    }
    // Gmail names the signing domain in `header.i=@domain`; other checkers write `header.d=domain`
    return clause.startsWith("dkim=pass") && aligned(captured(/\bheader\.(?:d=|i=@)([a-z0-9.-]+)/, clause));
  });
}

/**
 * Whether Gmail itself checked the mail's sender (`senderChecked`) on a mail it received over the mail network: its own `Received` line (`by
 * mx.google.com with SMTP`, or ESMTPS: not the POP fetcher's) comes before the one `Authentication-Results` that names it. Mail that came in another way (fetched from another account, imported,
 * inserted) has no such line of Gmail's, and any header of that kind it carries was written by its sender, so it is not believed.
 */
export function receivedChecked(headers: readonly Header[] | undefined, from: string): boolean {
  const list = headers ?? [];
  const received = list.findIndex((header) => header.name.toLowerCase() === "received" && /\bby\s+mx\.google\.com\s+with\s+E?SMTP/i.test(header.value));
  const results = list.findIndex((header) => header.name.toLowerCase() === "authentication-results");
  return received >= 0 && results > received && senderChecked(headersNamed(list, "Authentication-Results"), from);
}

/** What `readHeads` read: the heads of the ids it got to, in order and undefined for one that went since, and the ids it left unread. */
export interface HeadsRead {
  readonly heads: (MessageHead | undefined)[];
  readonly unread: string[];
}

/**
 * The heads of `ids`, in order and undefined for one that went since: one batch request for up to fifty (connectors spec, rule 57), and a request
 * each only for what the batch did not answer, at most `singles` of them in all. The ids it does not get to are given back unread, for the caller to
 * carry to a later look: those past `singles`, and every one after Gmail answers 429 or says a quota has run out (a batch, a part of one, or a single), where
 * it stops, so one look never spends the day's requests on a mailbox that is limiting them.
 */
export async function readHeads(
  account: ConnectedAccount,
  ids: readonly string[],
  signal: AbortSignal,
  singles = Number.POSITIVE_INFINITY,
): Promise<HeadsRead> {
  const reading: HeadReading = { heads: [], unread: [], left: singles, limited: false };
  for (let at = 0; at < ids.length; at += MESSAGES_PER_BATCH) {
    const group = ids.slice(at, at + MESSAGES_PER_BATCH);
    if (reading.limited) {
      reading.unread.push(...group);
    } else {
      await readGroup(account, group, reading, signal);
    }
  }
  return { heads: reading.heads, unread: reading.unread };
}

/** What a read of heads has so far: the heads read, the ids left unread, the single reads still allowed, and whether Gmail has limited requests. */
interface HeadReading {
  readonly heads: (MessageHead | undefined)[];
  readonly unread: string[];
  left: number;
  limited: boolean;
}

/** One group of up to fifty ids: by batch, then on their own for what the batch did not answer, as far as `reading` allows. */
async function readGroup(account: ConnectedAccount, group: readonly string[], reading: HeadReading, signal: AbortSignal): Promise<void> {
  let parts: Awaited<ReturnType<typeof batchOutcome>>["parts"];
  if (group.length >= 2) {
    const outcome = await batchOutcome(
      account,
      group.map((id) => `messages/${id}?format=metadata&${HEAD_HEADERS}`),
      signal,
    );
    if (outcome.limited) {
      reading.limited = true;
      reading.unread.push(...group);
      return;
    }
    parts = outcome.parts;
  }
  for (const [index, id] of group.entries()) {
    const part = parts?.[index];
    if (part !== undefined && !isLimited(part) && part.status < 500) {
      readHead(part, reading);
    } else {
      // a group of one was never batched: its read is the normal read of that mail, not a re-read, so it does not spend the wake's single reads
      await readAlone(account, id, part, reading, signal, group.length === 1);
    }
  }
}

/** A message the batch did not answer (or answered with a server error or a limit): read on its own if Gmail has not limited requests and the wake has a single read left, else left unread. A `first` read (the mail was never in a batch) takes none of the single reads. */
async function readAlone(
  account: ConnectedAccount,
  id: string,
  part: BatchPart | undefined,
  reading: HeadReading,
  signal: AbortSignal,
  first = false,
): Promise<void> {
  reading.limited ||= part !== undefined && isLimited(part);
  if (reading.limited || (!first && reading.left < 1)) {
    reading.unread.push(id);
    return;
  }
  if (!first) {
    reading.left -= 1;
  }
  const answer = await account.call({ method: "GET", url: `${GMAIL_API}/messages/${id}?format=metadata&${HEAD_HEADERS}` }, signal);
  if (isLimited(answer)) {
    reading.limited = true;
    reading.unread.push(id);
  } else {
    readHead(answer, reading);
  }
}

/** The head an answer holds (undefined for a message that went since), or the failure it is. */
function readHead(answer: ProviderResponse, reading: HeadReading): void {
  if (answer.status === 400 || answer.status === 404) {
    reading.heads.push(undefined);
    return;
  }
  refuseFailure(answer, NOT_FOUND);
  reading.heads.push(headOf(parse(answer, headMessageSchema)));
}

/** One message in full: `not_found` when the account has none of that id. */
export async function readMessage(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<MessageView> {
  const message = await getJson(account, `${GMAIL_API}/messages/${id}?format=full`, messageSchema, signal, NOT_FOUND);
  const header = headerReader(message.payload?.headers);
  const parts = message.payload === undefined ? [] : flatten(message.payload, 0);
  return {
    id: message.id,
    thread: message.threadId,
    from: header("From"),
    to: header("To"),
    cc: header("Cc"),
    subject: header("Subject"),
    date: dateOf(message),
    text: message.payload === undefined ? "" : messageText(message.payload),
    attachments: parts.filter((part) => (part.filename ?? "") !== "").map((part) => ({ name: part.filename ?? "", size: part.body?.size ?? 0 })),
  };
}

/**
 * The bytes of one attachment, by its place in the list `readMessage` gives (from 1): the message is read for its parts, and a part Gmail keeps apart is
 * fetched by the id Gmail gave it, with the same read access. Undefined when the message has no such attachment.
 */
export async function readAttachment(account: ConnectedAccount, id: string, number: number, signal: AbortSignal): Promise<AttachmentBytes | undefined> {
  const message = await getJson(account, `${GMAIL_API}/messages/${id}?format=full`, messageSchema, signal, NOT_FOUND);
  const files = (message.payload === undefined ? [] : flatten(message.payload, 0)).filter((each) => (each.filename ?? "") !== "");
  const part = files[number - 1];
  if (part === undefined) {
    return undefined;
  }
  const kept = part.body?.attachmentId;
  const data =
    part.body?.data ??
    (kept === undefined
      ? undefined
      : (await getJson(account, `${GMAIL_API}/messages/${id}/attachments/${encodeURIComponent(kept)}`, attachmentSchema, signal, NOT_FOUND)).data);
  const bytes = data === undefined ? undefined : fromBase64(data);
  if (bytes === undefined) {
    return undefined;
  }
  const subject = headerReader(message.payload?.headers)("Subject");
  const text = message.payload === undefined ? "" : messageText(message.payload);
  return { name: part.filename ?? "", media: mediaType(part.mimeType), bytes, subject, text };
}

/**
 * A message as `readMessage` reads it, with whether Gmail filed it in spam and the provider's `Authentication-Results` header on it: what the
 * look for an emailed code or link needs to trust mail found in spam (connectors spec, rule 35). The header is read by the caller and kept nowhere.
 */
export async function readSigninMessage(account: ConnectedAccount, id: string, signal: AbortSignal, withAnchors = false): Promise<SigninMessage> {
  const message = await getJson(account, `${GMAIL_API}/messages/${id}?format=full`, messageSchema, signal, NOT_FOUND);
  const header = headerReader(message.payload?.headers);
  const parts = message.payload === undefined ? [] : flatten(message.payload, 0);
  return {
    id: message.id,
    thread: message.threadId,
    from: header("From"),
    to: header("To"),
    cc: header("Cc"),
    subject: header("Subject"),
    date: dateOf(message),
    text: message.payload === undefined ? "" : messageText(message.payload),
    attachments: parts.filter((part) => (part.filename ?? "") !== "").map((part) => ({ name: part.filename ?? "", size: part.body?.size ?? 0 })),
    spam: message.labelIds?.includes("SPAM") === true,
    authentication: header("Authentication-Results"),
    htmlAnchors: withAnchors ? htmlAnchors(parts) : [],
  };
}

/** The `https` anchors of the HTML parts of a message, each target once, with the words each shows: a button's target the plain text version of the message may not hold. */
function htmlAnchors(parts: readonly Part[]): Anchor[] {
  const found = new Map<string, Anchor>();
  for (const part of parts.filter((each) => isBody(each, "text/html"))) {
    for (const anchor of anchorsIn(decodePart(part), MAX_HTML_ANCHORS)) {
      if (found.size < MAX_HTML_ANCHORS && !found.has(anchor.target)) {
        found.set(anchor.target, anchor);
      }
    }
  }
  return [...found.values()];
}

/**
 * The message an answer goes to: its thread and reply headers, read before anything is written; `not_found` when it isn't there. Also who is on
 * its thread: the From, To, Cc and Reply-To of every message in it, as Gmail's headers give them, in a second request by the thread's id. A thread that
 * can't be read names no one (the recipients of a reply after an outside read are then held to the person's words), never fails the reply.
 */
export async function replyTarget(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<ReplyTarget> {
  const headers = ["Message-ID", "References", "Subject", ...PEOPLE_HEADERS].map((name) => `metadataHeaders=${name}`).join("&");
  const message = await getJson(account, `${GMAIL_API}/messages/${id}?format=metadata&${headers}`, messageSchema, signal, NOT_FOUND);
  const header = headerReader(message.payload?.headers);
  const participants = await threadParticipants(account, message.threadId, signal);
  // Reply All is read from the message answered; a draft's headers are words the model may have written, so a draft answered names no one.
  const replyAll =
    message.labelIds?.includes("DRAFT") === true
      ? NO_REPLY_ALL
      : replyAllOf(account.label, {
          from: addressesIn(header("From")),
          replyTo: addressesIn(header("Reply-To")),
          to: addressesIn(header("To")),
          cc: addressesIn(header("Cc")),
        });
  return {
    thread: message.threadId,
    headers: replyHeaders(header("Message-ID"), header("References")),
    subject: header("Subject"),
    participants,
    replyAll,
  };
}

const PEOPLE_HEADERS = ["From", "To", "Cc", "Reply-To"] as const;

/** The plain addresses in the From, To, Cc and Reply-To headers of every message of a thread; none when the thread can't be read. */
async function threadParticipants(account: ConnectedAccount, thread: string, signal: AbortSignal): Promise<string[]> {
  const names = PEOPLE_HEADERS.map((name) => `metadataHeaders=${name}`).join("&");
  const url = `${GMAIL_API}/threads/${encodeURIComponent(thread)}?format=metadata&${names}&fields=messages(labelIds,payload/headers)`;
  try {
    const read = await getJson(account, url, threadSchema, signal, undefined);
    const wanted = new Set(PEOPLE_HEADERS.map((name) => name.toLowerCase()));
    // A draft in the thread is words the model may have written, not someone the provider says took part: its headers name no one.
    const people = (read?.messages ?? [])
      .filter((each) => each.labelIds?.includes("DRAFT") !== true)
      .flatMap((each) =>
        (each.payload?.headers ?? []).filter((header) => wanted.has(header.name.toLowerCase())).flatMap((header) => addressesIn(header.value)),
      );
    return [...new Set(people)];
  } catch (error) {
    if (signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return [];
  }
}

/** Saves `message` as a draft in the account, in `thread` for an answer; nothing is sent. Gives the draft's id when Gmail says. */
export async function saveDraft(
  account: ConnectedAccount,
  message: OutgoingMessage,
  thread: string | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  const raw = rawOf(message);
  const body = JSON.stringify({ message: thread === undefined ? { raw } : { raw, threadId: thread } });
  const answer = await account.call({ method: "POST", url: `${GMAIL_API}/drafts`, headers: JSON_TYPE, body }, signal);
  refuseFailure(answer, REFUSED);
  const draft = draftSchema.safeParse(parseJson(answer.text));
  return draft.success ? draft.data.id : undefined;
}

/**
 * The saved draft `id` names: Gmail lists a draft's message in a search and keeps the draft under an id of its own, so the account's drafts are listed (one request)
 * and either id is taken. Its message is read as `readMessage` reads one, and what it answers is the newest message of its thread that is not a draft.
 */
async function savedDraft(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<SavedDraft> {
  const found = await draftNamed(account, id, signal);
  if (found === undefined) {
    throw new CommandError(NO_DRAFT);
  }
  const view = await readMessage(account, found.message.id, signal);
  return {
    draft: found.id,
    id: found.message.id,
    to: addressesIn(view.to),
    cc: addressesIn(view.cc),
    subject: view.subject,
    text: view.text,
    answers: await answered(account, view.thread, signal),
  };
}

/** The draft `id` names, by its own id or its message's, from the account's newest drafts; none when it is not among them. */
async function draftNamed(
  account: ConnectedAccount,
  id: string,
  signal: AbortSignal,
): Promise<{ readonly id: string; readonly message: { readonly id: string } } | undefined> {
  let page: string | undefined;
  // Newest first, a page at a time, as far as `DRAFT_PAGES` pages: most accounts hold one page of drafts or fewer, and each page is a paid request.
  for (let read = 0; read < DRAFT_PAGES; read += 1) {
    const url = `${GMAIL_API}/drafts?maxResults=${MOST_DRAFTS}${page === undefined ? "" : `&pageToken=${encodeURIComponent(page)}`}`;
    const listed = await getJson(account, url, draftListSchema, signal, NO_DRAFT);
    const found = (listed.drafts ?? []).find((each) => each.id === id || each.message.id === id);
    if (found !== undefined || listed.nextPageToken === undefined) {
      return found;
    }
    page = listed.nextPageToken;
  }
  return undefined;
}

/** The newest message of a thread that is not a draft: what a saved draft in it answers. None for a thread of the draft alone, or one that can't be read. */
async function answered(account: ConnectedAccount, thread: string, signal: AbortSignal): Promise<string | undefined> {
  const url = `${GMAIL_API}/threads/${encodeURIComponent(thread)}?format=minimal&fields=messages(id,labelIds,internalDate)`;
  const read = await getJson(account, url, threadIdsSchema, signal, undefined);
  const sent = (read?.messages ?? []).filter((each) => each.labelIds?.includes("DRAFT") !== true);
  return sent.toSorted((a, b) => Number(b.internalDate ?? 0) - Number(a.internalDate ?? 0))[0]?.id;
}

/** The saved draft replaced whole with `message`, in `thread` for an answer, in one request: the same draft, no second one made. Nothing is sent. */
async function redraft(account: ConnectedAccount, draft: SavedDraft, message: OutgoingMessage, thread: string | undefined, signal: AbortSignal): Promise<void> {
  const raw = rawOf(message);
  const body = JSON.stringify({ id: draft.draft, message: thread === undefined ? { raw } : { raw, threadId: thread } });
  const answer = await account.call({ method: "PUT", url: `${GMAIL_API}/drafts/${encodeURIComponent(draft.draft)}`, headers: JSON_TYPE, body }, signal);
  refuseFailure(answer, REFUSED_DRAFT);
}

/** Deletes a saved draft that went out as a send, so it is not left to be sent twice. */
async function discardDraft(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<boolean> {
  try {
    const found = await draftNamed(account, id, signal);
    if (found === undefined) {
      return false;
    }
    const answer = await account.call({ method: "DELETE", url: `${GMAIL_API}/drafts/${encodeURIComponent(found.id)}` }, signal);
    return answer.status >= 200 && answer.status <= 299;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return false;
  }
}

/**
 * Sends `message`, in `thread` for an answer, once: Gmail takes no idempotency key, so whatever may have gone out (no answer, an answer cut
 * off, a server error) is `interrupted` and never sent again (commands spec, rule 40). Gives the sent message's id and thread when Gmail says.
 */
export async function sendMessage(account: ConnectedAccount, message: OutgoingMessage, thread: string | undefined, signal: AbortSignal): Promise<Sent> {
  const request = sendRequest(message, thread);
  let answer: ProviderResponse;
  try {
    answer = await account.call(request, signal);
  } catch (error) {
    // A lapsed account, a refused request or access that couldn't be renewed never reached Gmail; anything else may have, after the request left.
    if (signal.aborted || !(error instanceof CommandError) || error instanceof CallNotSent || error.error.code === "not_connected") {
      throw error;
    }
    throw interrupted(error);
  }
  if (answer.status >= 500) {
    throw interrupted(undefined);
  }
  refuseFailure(answer, REFUSED);
  const sent = sentSchema.safeParse(parseJson(answer.text));
  return sent.success ? { id: sent.data.id, thread: sent.data.threadId } : { id: undefined, thread: undefined };
}

/** Gmail serving `sylo mail`. */
export const GMAIL_MAIL: MailClient = Object.freeze({
  isId: isGmailId,
  query: gmailScoped,
  listing: { fallback: 3, most: 10 },
  search: searchMessages,
  staged: { list: listMessages, rows: readSummaries },
  count: countConversations,
  countBySender,
  emptyHint: gmailEmptyHint,
  read: readMessage,
  attachment: readAttachment,
  replyTarget,
  draft: saveDraft,
  savedDraft,
  redraft,
  discard: discardDraft,
  send: sendMessage,
  tidy: tidyMessages,
  filter: createFilter,
});

/** The most messages one tidy changes: Gmail lists 500 to a page and changes 1,000 in one request. */
export const MOST_TIDY = 500;

/** The labels each action adds and takes off; `label` and `unlabel` add or take off the named one's id. */
const TIDY_LABELS: Readonly<Record<Exclude<TidyAction, "label" | "unlabel">, { readonly add: readonly string[]; readonly remove: readonly string[] }>> = {
  trash: { add: ["TRASH"], remove: ["INBOX"] },
  untrash: { add: ["INBOX"], remove: ["TRASH"] },
  archive: { add: [], remove: ["INBOX"] },
  read: { add: [], remove: ["UNREAD"] },
  unread: { add: ["UNREAD"], remove: [] },
  spam: { add: ["SPAM"], remove: ["INBOX"] },
};

const labelsSchema = z.object({
  labels: z
    .array(z.object({ id: z.string().max(256), name: z.string().max(500) }))
    .max(5000)
    .optional(),
});
const createdLabelSchema = z.object({ id: z.string().max(256) });

/** The id of the label named `name` (any case), made first when `make` and there is none; `not_found` otherwise. */
async function labelId(account: ConnectedAccount, name: string, make: boolean, signal: AbortSignal): Promise<string> {
  const listed = await getJson(account, `${GMAIL_API}/labels`, labelsSchema, signal, NOT_FOUND);
  const found = (listed.labels ?? []).find((label) => label.name.toLowerCase() === name.toLowerCase());
  if (found !== undefined) {
    return found.id;
  }
  if (!make) {
    throw new CommandError({ code: "not_found", message: `The account has no label named "${name}".`, hint: "Use a label's name as it is in Gmail." });
  }
  const body = JSON.stringify({ name, labelListVisibility: "labelShow", messageListVisibility: "show" });
  const answer = await account.call({ method: "POST", url: `${GMAIL_API}/labels`, headers: JSON_TYPE, body }, signal);
  refuseFailure(answer, TIDY_REFUSED);
  return parse(answer, createdLabelSchema).id;
}

/**
 * Changes the messages a search (or a list of ids) finds in one request: Gmail's batch modify takes the labels to add and to take off, and Trash is a label. The
 * search lists ids first, newest first, at most `limit`, and says how many more it still matches, so a larger set is done again, never guessed.
 */
async function tidyMessages(
  account: ConnectedAccount,
  target: { readonly query: string } | { readonly ids: readonly string[] },
  action: TidyAction,
  label: string | undefined,
  limit: number,
  signal: AbortSignal,
): Promise<Tidied> {
  const listed =
    "ids" in target
      ? { ids: target.ids.slice(0, MOST_TIDY), total: undefined }
      : await listMessages(account, tidyQuery(target.query, action), Math.min(limit, MOST_TIDY), signal);
  if (listed.ids.length === 0) {
    return { changed: 0, more: 0 };
  }
  let add: readonly string[];
  let remove: readonly string[];
  if (action === "label" || action === "unlabel") {
    const id = await labelId(account, label ?? "", action === "label", signal);
    add = action === "label" ? [id] : [];
    remove = action === "unlabel" ? [id] : [];
  } else {
    ({ add, remove } = TIDY_LABELS[action]);
  }
  const body = JSON.stringify({ ids: listed.ids, addLabelIds: add, removeLabelIds: remove });
  const answer = await account.call({ method: "POST", url: `${GMAIL_API}/messages/batchModify`, headers: JSON_TYPE, body }, signal);
  refuseFailure(answer, TIDY_REFUSED);
  return { changed: listed.ids.length, more: listed.total === undefined ? undefined : Math.max(0, listed.total - listed.ids.length) };
}

/** Restoring looks in Trash, which a search leaves out. */
function tidyQuery(query: string, action: TidyAction): string {
  return action === "untrash" && !asksSpamTrash(gmailQuery(query)) ? `in:trash ${query}` : query;
}

/** Makes a Gmail filter: its criteria are a sender, a recipient, a subject or words, and what it does is one of the four of `FilterAction`; it never forwards. */
async function createFilter(account: ConnectedAccount, filter: MailFilter, signal: AbortSignal): Promise<void> {
  const criteria: Record<string, string> = {};
  for (const key of ["from", "to", "subject", "query"] as const) {
    const value = filter[key];
    if (value !== undefined) {
      criteria[key] = value;
    }
  }
  let action: Record<string, string[]>;
  if (filter.action === "label") {
    action = { addLabelIds: [await labelId(account, filter.label ?? "", true, signal)] };
  } else if (filter.action === "trash") {
    action = { addLabelIds: ["TRASH"] };
  } else if (filter.action === "archive") {
    action = { removeLabelIds: ["INBOX"] };
  } else {
    action = { removeLabelIds: ["UNREAD"] };
  }
  const body = JSON.stringify({ criteria, action });
  const answer = await account.call({ method: "POST", url: `${GMAIL_API}/settings/filters`, headers: JSON_TYPE, body }, signal);
  if (answer.status === 403) {
    throw new CommandError({
      code: "not_allowed",
      message: "Gmail's connection doesn't cover filters (403), so no filter was made.",
      hint: "Say so plainly. Filters need Gmail's settings permission, which the account gets by connecting it again in Settings, Connectors.",
    });
  }
  refuseFailure(answer, FILTER_REFUSED);
}

const JSON_TYPE = { "content-type": "application/json" } as const;

const NOT_FOUND: ModelError = { code: "not_found", message: "The account has no message with that id.", hint: "Take an id from sylo mail search." };
const BAD_QUERY: ModelError = { code: "invalid_flag_value", message: "Gmail refused that search.", hint: "Write it as you would in Gmail's search box." };
const TIDY_REFUSED: ModelError = { code: "not_allowed", message: "Gmail refused the change, so nothing was changed." };
const FILTER_REFUSED: ModelError = { code: "not_allowed", message: "Gmail refused that filter: one like it may already exist." };
const REFUSED: ModelError = { code: "not_allowed", message: "Gmail refused the email as written, so nothing went out." };
const REFUSED_DRAFT: ModelError = { code: "not_allowed", message: "Gmail refused the draft as written, so the saved draft is unchanged." };
const NO_DRAFT: ModelError = {
  code: "not_found",
  message: "The account has no saved draft with that id.",
  hint: "Take a draft's id from sylo mail search --query in:drafts.",
};
/** The most drafts one page of the listing reads when it looks for one by id, and the most pages: the newest 500 drafts. */
const MOST_DRAFTS = 100;
const DRAFT_PAGES = 5;

const listSchema = z.object({
  messages: z.array(z.object({ id: z.string(), threadId: z.string().optional() })).optional(),
  resultSizeEstimate: z.number().int().nonnegative().optional(),
});
const threadListSchema = z.object({
  threads: z.array(z.object({ id: z.string() })).optional(),
  nextPageToken: z.string().optional(),
  resultSizeEstimate: z.number().int().nonnegative().optional(),
});
const headerSchema = z.object({ name: z.string(), value: z.string() });
const threadSchema = z.object({
  messages: z
    .array(
      z.object({
        internalDate: z
          .string()
          .regex(/^\d{1,16}$/)
          .optional(),
        labelIds: z.array(z.string().max(256)).max(200).optional(),
        payload: z.object({ headers: z.array(headerSchema).optional() }).optional(),
      }),
    )
    .optional(),
});
const threadIdsSchema = z.object({
  messages: z
    .array(
      z.object({
        id: z.string().regex(ID),
        internalDate: z
          .string()
          .regex(/^\d{1,16}$/)
          .optional(),
        labelIds: z.array(z.string().max(256)).max(200).optional(),
      }),
    )
    .optional(),
});
const draftListSchema = z.object({
  drafts: z
    .array(z.object({ id: z.string().regex(ID), message: z.object({ id: z.string().regex(ID) }) }))
    .max(500)
    .optional(),
  nextPageToken: z.string().max(200).optional(),
});
const labelSchema = z.object({ threadsTotal: z.number().int().nonnegative().optional(), threadsUnread: z.number().int().nonnegative().optional() });

export interface Part {
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: readonly Header[] | undefined;
  readonly body?: { readonly size?: number | undefined; readonly data?: string | undefined; readonly attachmentId?: string | undefined } | undefined;
  readonly parts?: readonly Part[] | undefined;
}

interface Header {
  readonly name: string;
  readonly value: string;
}

const partSchema: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(headerSchema).optional(),
    body: z.object({ size: z.number().optional(), data: z.string().optional(), attachmentId: z.string().max(4096).optional() }).optional(),
    parts: z.array(partSchema).optional(),
  }),
);

const attachmentSchema = z.object({ data: z.string() });

const messageSchema = z.object({
  id: z.string().regex(ID),
  threadId: z.string().regex(ID),
  snippet: z.string().optional(),
  internalDate: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  labelIds: z.array(z.string().max(256)).max(200).optional(),
  payload: partSchema.optional(),
});
type GmailMessage = z.infer<typeof messageSchema>;

const profileSchema = z.object({ historyId: z.string().regex(/^\d{1,20}$/), emailAddress: z.string().max(320).optional() });
const historySchema = z.object({
  history: z
    .array(
      z.object({
        id: z
          .string()
          .regex(/^\d{1,20}$/)
          .optional(),
        messagesAdded: z.array(z.object({ message: z.object({ id: z.string(), threadId: z.string().optional() }) })).optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
  historyId: z
    .string()
    .regex(/^\d{1,20}$/)
    .optional(),
});
const headMessageSchema = z.object({
  id: z.string().regex(ID),
  threadId: z.string().regex(ID),
  snippet: z.string().optional(),
  labelIds: z.array(z.string().max(256)).max(200).optional(),
  internalDate: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  payload: partSchema.optional(),
});
type HeadMessage = z.infer<typeof headMessageSchema>;

const draftSchema = z.object({ id: z.string().regex(ID) });
const sentSchema = z.object({ id: z.string().regex(ID), threadId: z.string().regex(ID).optional() });

// Gmail writes a snippet with HTML's character references for `&`, `<`, `>` and quotes.
function decodeSnippet(snippet: string): string {
  return snippet.replace(/&(amp|lt|gt|quot|#39);/g, (_whole, entity: string) => SNIPPET_ENTITIES[entity] ?? "");
}

const SNIPPET_ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };

function rawOf(message: OutgoingMessage): string {
  return base64url(new TextEncoder().encode(buildMessage(message)));
}

/**
 * The request that sends `message`. Without files, Gmail's JSON body with the message as `raw`. With files it is an upload of the message itself
 * as `message/rfc822`, since Gmail refuses a JSON body past a few megabytes and the upload takes up to 35 MB without a base64url or JSON copy;
 * an answer in a thread uploads a `multipart/related` body, a JSON part naming the thread and then the message.
 */
function sendRequest(message: OutgoingMessage, thread: string | undefined): ProviderRequest {
  if ((message.attachments ?? []).length === 0) {
    const raw = rawOf(message);
    return {
      method: "POST",
      url: `${GMAIL_API}/messages/send`,
      headers: JSON_TYPE,
      body: JSON.stringify(thread === undefined ? { raw } : { raw, threadId: thread }),
    };
  }
  if (thread === undefined) {
    return {
      method: "POST",
      url: `${GMAIL_UPLOAD_API}/messages/send?uploadType=media`,
      headers: { "content-type": "message/rfc822" },
      body: buildBytes(message),
    };
  }
  const boundary = `sylo-upload-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const before = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ threadId: thread })}\r\n--${boundary}\r\ncontent-type: message/rfc822\r\n\r\n`;
  return {
    method: "POST",
    url: `${GMAIL_UPLOAD_API}/messages/send?uploadType=multipart`,
    headers: { "content-type": `multipart/related; boundary=${boundary}` },
    body: buildBytes(message, { before, after: `\r\n--${boundary}--` }),
  };
}

/**
 * GETs `url` and reads the answer by `schema`. Gmail answers 400 for an id that can't be one of its messages and 404 for one that isn't there:
 * both fail `missing`, or with none the answer is undefined, for a message that went between a search and its read.
 */
async function getJson<T>(account: ConnectedAccount, url: string, schema: z.ZodType<T>, signal: AbortSignal, missing: ModelError): Promise<T>;
async function getJson<T>(account: ConnectedAccount, url: string, schema: z.ZodType<T>, signal: AbortSignal, missing: undefined): Promise<T | undefined>;
async function getJson<T>(
  account: ConnectedAccount,
  url: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  missing: ModelError | undefined,
): Promise<T | undefined> {
  const answer = await account.call({ method: "GET", url }, signal);
  if (missing === undefined && (answer.status === 400 || answer.status === 404)) {
    return undefined;
  }
  refuseFailure(answer, missing ?? NOT_FOUND);
  return parse(answer, schema);
}

/** Fails with our own words for an answer that isn't a success, `missing` for a 400 or 404: never Gmail's text, which is outside content. */
function refuseFailure(answer: ProviderResponse, missing: ModelError): void {
  const { status } = answer;
  if (status >= 200 && status < 300) {
    return;
  }
  if (status === 400 || status === 404) {
    throw new CommandError(missing);
  }
  if (status === 401) {
    throw new CommandError({ code: "not_connected", message: "Gmail refused the account's access; the person can connect it again in the app." });
  }
  if (status === 403 && isLimited(answer)) {
    throw new CommandError({
      code: "limit_reached",
      message: "Gmail is limiting requests (quota).",
      hint: "Don't narrate it: carry on with what you have, and say once at the end what couldn't be reached.",
    });
  }
  if (scopeLackedBy403(answer)) {
    throw new CommandError(scopeLacked("Gmail"));
  }
  if (status === 403) {
    throw new CommandError({ code: "not_allowed", message: "Gmail doesn't allow this with the account's access (403)." });
  }
  if (status === 429) {
    throw new CommandError({
      code: "limit_reached",
      message: "Gmail is limiting requests (429).",
      hint: "Don't narrate it: carry on with what you have, and say once at the end what couldn't be reached.",
    });
  }
  throw new CommandError({ code: "unavailable", message: `Gmail answered with status ${status}.` });
}

function parse<T>(answer: ProviderResponse, schema: z.ZodType<T>): T {
  if (answer.truncated) {
    throw new CommandError({ code: "limit_reached", message: "Gmail's answer is larger than sylo mail reads." });
  }
  const parsed = schema.safeParse(parseJson(answer.text));
  if (!parsed.success) {
    throw new CommandError({ code: "unavailable", message: "Gmail's answer couldn't be read." });
  }
  return parsed.data;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function interrupted(cause: unknown): CommandError {
  return new CommandError(
    {
      code: "interrupted",
      message: "The send was cut off, so the email may or may not have gone out.",
      hint: "Check the account's sent mail with sylo mail search before proposing it again.",
    },
    { cause },
  );
}

/** Every value of a header by name, ignoring case, in the order the message has them. */
function headersNamed(headers: readonly Header[] | undefined, name: string): string[] {
  return (headers ?? []).filter((header) => header.name.toLowerCase() === name.toLowerCase()).map((header) => header.value);
}

/** A header's value by name, ignoring case; "" when the message has none. */
function headerReader(headers: readonly Header[] | undefined): (name: string) => string {
  return (name) => headers?.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

function dateOf(message: { readonly internalDate?: string | undefined }): number | undefined {
  const at = message.internalDate === undefined ? Number.NaN : Number(message.internalDate);
  return Number.isSafeInteger(at) ? at : undefined;
}

/**
 * A message's whole text (RFC 2046): every part of its text in order, a picture or a file between two of them never cutting off the second, and of
 * each `multipart/alternative` one version, its plain text when it has one; HTML, where a message has no plain text, read as text.
 */
export function messageText(payload: Part): string {
  return textParts(payload, 0)
    .map((part) => (isBody(part, "text/html") ? readable("html", decodePart(part)).text : decodePart(part)))
    .filter((text) => text.trim() !== "")
    .join("\n\n");
}

/** The parts a message's text is read from, in order: of an alternative the first version that is plain text, else the first with any text. */
function textParts(part: Part, depth: number): Part[] {
  if (part.parts === undefined || part.parts.length === 0) {
    return isBody(part, "text/plain") || isBody(part, "text/html") ? [part] : [];
  }
  if (depth >= MAX_DEPTH) {
    return [];
  }
  if (mediaType(part.mimeType) !== "multipart/alternative") {
    return part.parts.flatMap((child) => textParts(child, depth + 1));
  }
  const versions = part.parts.map((child) => textParts(child, depth + 1)).filter((version) => version.length > 0);
  return versions.find((version) => version.every((leaf) => isBody(leaf, "text/plain"))) ?? versions[0] ?? [];
}

/** Every leaf part, depth first, as the message orders them. */
function flatten(part: Part, depth: number): Part[] {
  if (part.parts === undefined || part.parts.length === 0) {
    return [part];
  }
  return depth >= MAX_DEPTH ? [] : part.parts.flatMap((child) => flatten(child, depth + 1));
}

/** A part holding the message's text of `type`, not an attachment. */
function isBody(part: Part, type: string): boolean {
  const disposition = headerReader(part.headers)("Content-Disposition").toLowerCase();
  return mediaType(part.mimeType) === type && (part.filename ?? "") === "" && !disposition.startsWith("attachment") && part.body?.data !== undefined;
}

/** A part's text, in the charset its `Content-Type` names: Gmail hands it over in base64url, its transfer encoding already undone. */
function decodePart(part: Part): string {
  const bytes = fromBase64(part.body?.data ?? "") ?? new Uint8Array();
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(charsetOf(headerReader(part.headers)("Content-Type")) ?? "utf-8");
  } catch {
    decoder = new TextDecoder();
  }
  return decoder.decode(bytes);
}
