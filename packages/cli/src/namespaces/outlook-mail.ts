// Outlook's mail through Microsoft Graph, as the `mail` actions use it: every request goes through the connection, whichever backend makes it,
// and every answer is outside content, read into the same shapes Gmail's client fills. Graph answers a message by its id, not by a thread, so
// a reply's target here is the message itself, and Graph writes the reply's headers.
import * as z from "zod";
import { CommandError } from "../command.ts";
import type { ConnectedAccount } from "../context.ts";
import type { ModelError } from "../output.ts";
import { addressSchema, addressText, bodySchema, bodyText, GRAPH_ME, isOutlookId, OUTLOOK, PREFER, recipient } from "./graph.ts";
import type { AttachmentBytes, MailClient, MessageSearch, MessageView, ProviderQuery, ReplyTarget, SavedDraft, Sent, SigninMessage } from "./mail-client.ts";
import { outlookQuery } from "./mail-query.ts";
import { addressesIn, fromBase64, type OutgoingMessage } from "./mime.ts";
import { JSON_TYPE, refuseFailure, requestJson, writeOnce } from "./provider-answer.ts";
import { anchorsIn, MAX_HTML_ANCHORS, mediaType } from "./readable.ts";
import { NO_REPLY_ALL, replyAllOf } from "./reply-all.ts";

const MESSAGES = `${GRAPH_ME}/messages`;
const SUMMARY_FIELDS = "id,conversationId,from,subject,receivedDateTime,bodyPreview";
const VIEW_FIELDS = "id,conversationId,from,toRecipients,ccRecipients,subject,receivedDateTime,body,hasAttachments";

const NOT_FOUND: ModelError = { code: "not_found", message: "The account has no message with that id.", hint: "Take an id from sylo mail search." };
const NO_DRAFT: ModelError = {
  code: "not_found",
  message: "The account has no saved draft with that id.",
  hint: "Take a draft's id from sylo mail search --query in:drafts.",
};
const DRAFT_FIELDS = "id,conversationId,isDraft,subject,toRecipients,ccRecipients,body";
const BAD_QUERY: ModelError = { code: "invalid_flag_value", message: "Outlook refused that search.", hint: "Write it as you would in Outlook's search box." };
const REFUSED: ModelError = { code: "not_allowed", message: "Outlook refused the email as written, so nothing went out." };
const REFUSED_DRAFT: ModelError = { code: "not_allowed", message: "Outlook refused the draft as written, so the saved draft is unchanged." };
const CUT: ModelError = {
  code: "interrupted",
  message: "The send was cut off, so the email may or may not have gone out.",
  hint: "Check the account's sent mail with sylo mail search before proposing it again.",
};
/** A reply cut off: Graph sends it from a reply draft, which stays in Drafts when it did not go. */
const REPLY_CUT: ModelError = {
  ...CUT,
  hint: "Check the account's Drafts as well as its sent mail with sylo mail search before proposing it again: a reply that did not go stays in Drafts.",
};

const messageSchema = z.object({
  id: z.string().refine(isOutlookId),
  conversationId: z.string().refine(isOutlookId).optional(),
  from: addressSchema.optional(),
  toRecipients: z.array(addressSchema).optional(),
  ccRecipients: z.array(addressSchema).optional(),
  replyTo: z.array(addressSchema).optional(),
  isDraft: z.boolean().optional(),
  subject: z.string().nullable().optional(),
  receivedDateTime: z.string().optional(),
  bodyPreview: z.string().optional(),
  body: bodySchema.optional(),
  hasAttachments: z.boolean().optional(),
  internetMessageHeaders: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
});
type GraphMessage = z.infer<typeof messageSchema>;
const listSchema = z.object({ value: z.array(z.unknown()) });
const attachmentsSchema = z.object({
  value: z.array(
    z.object({ id: z.string().max(2000).optional(), name: z.string().nullable().optional(), size: z.number().optional(), isInline: z.boolean().optional() }),
  ),
});
const attachmentSchema = z.object({ contentBytes: z.string().nullable().optional(), contentType: z.string().nullable().optional() });
const draftSchema = z.object({ id: z.string().refine(isOutlookId), conversationId: z.string().refine(isOutlookId).optional() });

/** A search that names a folder or label to look in, or to leave out with a minus. */
const NAMES_FOLDER = /(^|[\s({-])(?:(?:in|label|folder|category):[a-z0-9]|is:(?:spam|junk|drafts?)\b)/i;
/** Graph's well-known name of each folder a search may be kept to. */
const FOLDERS = { drafts: "drafts", junk: "junkemail" } as const;

/**
 * The messages a search in Outlook's own syntax finds, newest first, at most `limit`. A search left with no words (all it asked was a state Outlook's search can't
 * take, such as is:unread) lists the newest messages. `in:anywhere` searches the whole mailbox and Junk Email, as two lists joined: a message in both is one row.
 */
async function search(account: ConnectedAccount, query: string, limit: number, signal: AbortSignal, folder?: ProviderQuery["folder"]): Promise<MessageSearch> {
  const places = placesOf(folder);
  const found = await Promise.all(places.map((where) => searchIn(account, where, query, limit, signal)));
  const byId = new Map(found.flat().map((message) => [message.id, message]));
  const messages = [...byId.values()].toSorted((a, b) => (b.date ?? 0) - (a.date ?? 0)).slice(0, limit);
  return { messages, total: undefined };
}

/** The lists a search reads: one folder, the mailbox and Junk Email for `anywhere`, or the mailbox. */
function placesOf(folder: ProviderQuery["folder"]): readonly string[] {
  switch (folder) {
    case "drafts":
    case "junk":
      return [`${GRAPH_ME}/mailFolders/${FOLDERS[folder]}/messages`];
    case "anywhere":
      return [MESSAGES, `${GRAPH_ME}/mailFolders/${FOLDERS.junk}/messages`];
    default:
      return [MESSAGES];
  }
}

/** One folder's (or the whole mailbox's, at `where`) answer to a search, as rows. */
async function searchIn(account: ConnectedAccount, where: string, query: string, limit: number, signal: AbortSignal): Promise<MessageSearch["messages"]> {
  // Graph takes a search as one quoted string, a quote inside it escaped; it sorts by relevance, so the order is set by the caller.
  const quoted = encodeURIComponent(`"${query.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
  const url =
    query.trim() === ""
      ? `${where}?$orderby=receivedDateTime%20desc&$top=${limit}&$select=${SUMMARY_FIELDS}`
      : `${where}?$search=${quoted}&$top=${limit}&$select=${SUMMARY_FIELDS}`;
  const listed = await requestJson(account, OUTLOOK, { method: "GET", url, headers: PREFER }, listSchema, signal, BAD_QUERY);
  return listed.value
    .flatMap((item) => {
      const message = messageSchema.safeParse(item);
      return message.success ? [message.data] : [];
    })
    .map((message) => ({
      id: message.id,
      thread: message.conversationId ?? message.id,
      from: addressText(message.from),
      subject: message.subject ?? "",
      date: dateOf(message),
      snippet: message.bodyPreview ?? "",
    }));
}

async function read(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<MessageView> {
  const url = `${MESSAGES}/${encodeURIComponent(id)}?$select=${VIEW_FIELDS}`;
  const message = await requestJson(account, OUTLOOK, { method: "GET", url, headers: PREFER }, messageSchema, signal, NOT_FOUND);
  const files =
    message.hasAttachments === true
      ? await requestJson(
          account,
          OUTLOOK,
          { method: "GET", url: `${MESSAGES}/${encodeURIComponent(id)}/attachments?$select=name,size,isInline` },
          attachmentsSchema,
          signal,
          NOT_FOUND,
        )
      : { value: [] };
  return {
    id: message.id,
    thread: message.conversationId ?? message.id,
    from: addressText(message.from),
    to: (message.toRecipients ?? []).map(addressText).join(", "),
    cc: (message.ccRecipients ?? []).map(addressText).join(", "),
    subject: message.subject ?? "",
    date: dateOf(message),
    text: bodyText(message.body),
    attachments: files.value.filter((file) => file.isInline !== true).map((file) => ({ name: file.name ?? "", size: file.size ?? 0 })),
  };
}

/**
 * The bytes of one attachment, by its place in the list `read` gives (from 1, inline pictures left out as there): the list is read for its id, then the
 * attachment itself, with the same read access. Undefined when there is none of that number, or it is an attached item that has no bytes of its own.
 */
async function attachment(account: ConnectedAccount, id: string, number: number, signal: AbortSignal): Promise<AttachmentBytes | undefined> {
  const list = `${MESSAGES}/${encodeURIComponent(id)}/attachments`;
  const files = await requestJson(account, OUTLOOK, { method: "GET", url: `${list}?$select=id,name,size,isInline` }, attachmentsSchema, signal, NOT_FOUND);
  const file = files.value.filter((each) => each.isInline !== true)[number - 1];
  if (file?.id === undefined) {
    return undefined;
  }
  const held = await requestJson(account, OUTLOOK, { method: "GET", url: `${list}/${encodeURIComponent(file.id)}` }, attachmentSchema, signal, NOT_FOUND);
  const bytes = held.contentBytes == null ? undefined : fromBase64(held.contentBytes);
  if (bytes === undefined) {
    return undefined;
  }
  // The message itself, for its subject and text: the attachment's words are judged with them.
  const url = `${MESSAGES}/${encodeURIComponent(id)}?$select=${VIEW_FIELDS}`;
  const message = await requestJson(account, OUTLOOK, { method: "GET", url, headers: PREFER }, messageSchema, signal, NOT_FOUND);
  return { name: file.name ?? "", media: mediaType(held.contentType ?? undefined), bytes, subject: message.subject ?? "", text: bodyText(message.body) };
}

/**
 * The message itself: Graph answers a message by its id, so that is where an answer goes, and it writes `In-Reply-To` and `References`. The people on it
 * are the message's own from, reply-to, to and cc as Graph reports them (never bcc).
 */
async function replyTarget(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<ReplyTarget> {
  const url = `${MESSAGES}/${encodeURIComponent(id)}?$select=id,isDraft,subject,from,replyTo,toRecipients,ccRecipients`;
  const message = await requestJson(account, OUTLOOK, { method: "GET", url }, messageSchema, signal, NOT_FOUND);
  const named = [message.from, ...(message.replyTo ?? []), ...(message.toRecipients ?? []), ...(message.ccRecipients ?? [])];
  // A draft's people are words the model may have written, not people Graph says took part: it names no one.
  const participants = message.isDraft === true ? [] : [...new Set(named.flatMap((each) => addressesIn(each?.emailAddress?.address ?? "")))];
  const addresses = (list: readonly (typeof message.from)[] | undefined): string[] =>
    (list ?? []).flatMap((each) => addressesIn(each?.emailAddress?.address ?? ""));
  const replyAll =
    message.isDraft === true
      ? NO_REPLY_ALL
      : replyAllOf(account.label, {
          from: addresses([message.from]),
          replyTo: addresses(message.replyTo),
          to: addresses(message.toRecipients),
          cc: addresses(message.ccRecipients),
        });
  return { thread: message.id, headers: undefined, subject: message.subject ?? "", participants, replyAll };
}

/** Saves a draft, answering the message `reply` names when it does; nothing is sent. */
async function draft(account: ConnectedAccount, message: OutgoingMessage, reply: string | undefined, signal: AbortSignal): Promise<string | undefined> {
  return (await written(account, message, reply, signal)).id;
}

/**
 * Sends once. A new message goes in one `sendMail`; an answer is a reply draft Graph makes from the message, set to exactly this message, then
 * sent. Graph takes no idempotency key, so a send that may have gone out is `interrupted` and never sent again (commands spec, rule 40).
 */
async function send(account: ConnectedAccount, message: OutgoingMessage, reply: string | undefined, signal: AbortSignal): Promise<Sent> {
  if (reply === undefined) {
    const body = JSON.stringify({ message: graphMessage(message), saveToSentItems: true });
    const answer = await writeOnce(account, { method: "POST", url: `${GRAPH_ME}/sendMail`, headers: JSON_TYPE, body }, signal, CUT);
    refuseFailure(answer, OUTLOOK, REFUSED);
    return { id: undefined, thread: undefined };
  }
  // The draft holds nothing but what the approved object says: Graph's quoted history is replaced by the approved text, as Gmail's answer has none.
  const prepared = await written(account, message, reply, signal);
  const answer = await writeOnce(account, { method: "POST", url: `${MESSAGES}/${encodeURIComponent(prepared.id)}/send` }, signal, REPLY_CUT);
  try {
    refuseFailure(answer, OUTLOOK, REFUSED);
  } catch (error) {
    // Refused, so nothing went out: the reply draft would be left in Drafts, one more for each try. A cut send keeps it, since it may have gone.
    await discard(account, prepared.id, signal);
    throw error;
  }
  return { id: undefined, thread: prepared.conversationId };
}

/**
 * The saved draft `id` names: Graph's draft is a message, so its id is the one a search lists. A message that is not a draft is none. What it answers is the
 * newest message of its conversation that is not a draft, when there is one, read in one request more.
 */
async function savedDraft(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<SavedDraft> {
  const url = `${MESSAGES}/${encodeURIComponent(id)}?$select=${DRAFT_FIELDS}`;
  const message = await requestJson(account, OUTLOOK, { method: "GET", url, headers: PREFER }, messageSchema, signal, NO_DRAFT);
  if (message.isDraft !== true) {
    throw new CommandError(NO_DRAFT);
  }
  const addresses = (list: GraphMessage["toRecipients"]): string[] => (list ?? []).flatMap((each) => addressesIn(each?.emailAddress?.address ?? ""));
  return {
    draft: message.id,
    id: message.id,
    to: addresses(message.toRecipients),
    cc: addresses(message.ccRecipients),
    subject: message.subject ?? "",
    text: bodyText(message.body),
    answers: message.conversationId === undefined ? undefined : await answered(account, message.conversationId, signal),
  };
}

/** The newest message of a conversation that is not a draft: what a saved draft in it answers. Graph filters by conversation but won't sort that list, so it is sorted here. */
async function answered(account: ConnectedAccount, conversation: string, signal: AbortSignal): Promise<string | undefined> {
  const filter = encodeURIComponent(`conversationId eq '${conversation.replace(/'/g, "''")}'`);
  const url = `${MESSAGES}?$filter=${filter}&$select=id,isDraft,receivedDateTime&$top=50`;
  const listed = await requestJson(account, OUTLOOK, { method: "GET", url }, listSchema, signal, NO_DRAFT);
  const sent = listed.value.flatMap((item) => {
    const message = messageSchema.safeParse(item);
    return message.success && message.data.isDraft !== true ? [message.data] : [];
  });
  return sent.toSorted((a, b) => (dateOf(b) ?? 0) - (dateOf(a) ?? 0))[0]?.id;
}

/** The saved draft set to exactly `message` in one PATCH: Graph keeps it the same draft, in its conversation, an answer still. Nothing is sent. */
async function redraft(
  account: ConnectedAccount,
  saved: SavedDraft,
  message: OutgoingMessage,
  _thread: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  const patch = { method: "PATCH", url: `${MESSAGES}/${encodeURIComponent(saved.draft)}`, headers: JSON_TYPE, body: JSON.stringify(graphMessage(message)) };
  refuseFailure(await account.call(patch, signal), OUTLOOK, REFUSED_DRAFT);
}

/** Deletes a saved draft that went out as a send, so it is not left to be sent twice. */
async function discardSaved(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<boolean> {
  try {
    // Only a draft is deleted, whatever led here: a message that is not one is left where it is.
    const url = `${MESSAGES}/${encodeURIComponent(id)}?$select=id,isDraft`;
    const held = await requestJson(account, OUTLOOK, { method: "GET", url }, messageSchema, signal, NO_DRAFT);
    if (held.isDraft !== true) {
      return false;
    }
    const answer = await account.call({ method: "DELETE", url: `${MESSAGES}/${encodeURIComponent(id)}` }, signal);
    return answer.status >= 200 && answer.status <= 299;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return false;
  }
}

/** Deletes a reply draft that will not be sent, at best: a failure to delete it is not the person's to hear about, and the refusal that led here is. */
async function discard(account: ConnectedAccount, id: string, signal: AbortSignal): Promise<void> {
  try {
    await account.call({ method: "DELETE", url: `${MESSAGES}/${encodeURIComponent(id)}` }, signal);
  } catch {
    // Left in Drafts: the person can delete it there.
  }
}

/** A message the look for an emailed code listed (connectors spec, rule 35): its id, and whether it was in Junk Email, which Graph's message itself doesn't say. */
export interface ListedSignin {
  readonly id: string;
  readonly junk: boolean;
}

/**
 * The messages of the Inbox and of Junk Email (the Inbox's alone with `inboxOnly`) received from `after` on (whole seconds since the Unix epoch), newest first, at
 * most `limit`: one page of each folder, never Deleted Items (connectors spec, rule 35).
 */
export async function outlookInboxSince(
  account: ConnectedAccount,
  after: number,
  limit: number,
  signal: AbortSignal,
  inboxOnly = false,
): Promise<ListedSignin[]> {
  const since = new Date(Math.max(0, Math.floor(after)) * 1000).toISOString().replace(".000Z", "Z");
  const query = `$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=receivedDateTime%20desc&$top=${limit}&$select=id,receivedDateTime`;
  const folders = inboxOnly ? (["inbox"] as const) : (["inbox", "junkemail"] as const);
  const listed = await Promise.all(
    folders.map(async (folder) => {
      const url = `${GRAPH_ME}/mailFolders/${folder}/messages?${query}`;
      const page = await requestJson(account, OUTLOOK, { method: "GET", url }, listSchema, signal, BAD_QUERY);
      return page.value.flatMap((item) => {
        const message = messageSchema.safeParse(item);
        return message.success ? [{ id: message.data.id, junk: folder === "junkemail", at: dateOf(message.data) ?? 0 }] : [];
      });
    }),
  );
  return listed
    .flat()
    .toSorted((a, b) => b.at - a.at)
    .slice(0, limit)
    .map(({ id, junk }) => ({ id, junk }));
}

/**
 * A message as `read` reads it, with whether it was listed in Junk Email and Exchange's own `Authentication-Results` header on it: what the look for an emailed code
 * or link needs to trust mail found in spam (connectors spec, rule 35). The header is the message's first of that name, which Exchange writes on receipt above any a
 * sender wrote. With `withAnchors` the body is asked for as stored, so its HTML's anchors can be read beside the text made from it.
 */
export async function readOutlookSigninMessage(
  account: ConnectedAccount,
  listed: ListedSignin,
  signal: AbortSignal,
  withAnchors = false,
): Promise<SigninMessage> {
  const url = `${MESSAGES}/${encodeURIComponent(listed.id)}?$select=${VIEW_FIELDS},internetMessageHeaders`;
  const headers = withAnchors ? { prefer: 'outlook.timezone="UTC"' } : PREFER;
  const message = await requestJson(account, OUTLOOK, { method: "GET", url, headers }, messageSchema, signal, NOT_FOUND);
  const html = message.body?.contentType?.toLowerCase() === "html" ? (message.body.content ?? "") : undefined;
  const authentication = message.internetMessageHeaders?.find((header) => header.name.toLowerCase() === "authentication-results")?.value ?? "";
  return {
    id: message.id,
    thread: message.conversationId ?? message.id,
    from: addressText(message.from),
    to: (message.toRecipients ?? []).map(addressText).join(", "),
    cc: (message.ccRecipients ?? []).map(addressText).join(", "),
    subject: message.subject ?? "",
    date: dateOf(message),
    text: bodyText(message.body),
    // The attachments' names take a request more, and the look reads none of them.
    attachments: [],
    spam: listed.junk,
    authentication,
    htmlAnchors: withAnchors && html !== undefined ? anchorsIn(html, MAX_HTML_ANCHORS) : [],
  };
}

/**
 * What Outlook's search can't take, said when a search found nothing: its forms, so the model searches again in one of them, never in Gmail's operators,
 * which match nothing there; and how to look in Junk Email, unless the search named a folder of its own (Junk, Drafts, or one it left out).
 */
function emptyHint(asked: string): string {
  const forms =
    "Outlook's search takes words, from:, to:, subject:, hasAttachments:true and received>=2026-10-01 (or --day); it can't search for unread mail or a label.";
  return NAMES_FOLDER.test(asked.replace(/"[^"]*"/g, " "))
    ? forms
    : `${forms} For Junk Email, retry with --query in:spam, or add in:anywhere to search it with the rest.`;
}

/** Outlook serving `sylo mail`. */
export const OUTLOOK_MAIL: MailClient = Object.freeze({
  isId: isOutlookId,
  query: outlookQuery,
  listing: { fallback: 5, most: 15 },
  search,
  emptyHint,
  read,
  attachment,
  replyTarget,
  draft,
  savedDraft,
  redraft,
  discard: discardSaved,
  send,
});

/** A draft holding exactly `message`: a new one, or Graph's reply draft to `reply` set to it. Nothing is sent. */
async function written(
  account: ConnectedAccount,
  message: OutgoingMessage,
  reply: string | undefined,
  signal: AbortSignal,
): Promise<{ readonly id: string; readonly conversationId: string | undefined }> {
  const content = JSON.stringify(graphMessage(message));
  if (reply === undefined) {
    const made = await requestJson(account, OUTLOOK, { method: "POST", url: MESSAGES, headers: JSON_TYPE, body: content }, draftSchema, signal, REFUSED);
    return { id: made.id, conversationId: made.conversationId };
  }
  const url = `${MESSAGES}/${encodeURIComponent(reply)}/createReply`;
  const made = await requestJson(account, OUTLOOK, { method: "POST", url, headers: JSON_TYPE, body: "{}" }, draftSchema, signal, NOT_FOUND);
  const patch = { method: "PATCH", url: `${MESSAGES}/${encodeURIComponent(made.id)}`, headers: JSON_TYPE, body: content };
  try {
    refuseFailure(await account.call(patch, signal), OUTLOOK, REFUSED);
  } catch (error) {
    // Graph's reply draft was made but never set to this message, and nothing was sent: it is deleted rather than left in Drafts holding Graph's own text.
    await discard(account, made.id, signal);
    throw error;
  }
  return { id: made.id, conversationId: made.conversationId };
}

function graphMessage(message: OutgoingMessage): Record<string, unknown> {
  return {
    subject: message.subject,
    body: { contentType: "text", content: message.text },
    toRecipients: message.to.map(recipient),
    ccRecipients: message.cc.map(recipient),
  };
}

function dateOf(message: GraphMessage): number | undefined {
  const at = message.receivedDateTime === undefined ? Number.NaN : Date.parse(message.receivedDateTime);
  return Number.isFinite(at) ? at : undefined;
}
