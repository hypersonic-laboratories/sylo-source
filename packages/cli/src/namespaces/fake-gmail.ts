// Gmail's API in memory, for tests of `sylo mail` on Node and in workerd: a mailbox per account, searched, read, drafted into and sent from as
// Gmail's own endpoints answer, with its scopes enforced. What was drafted and sent is kept as the raw message and as read back, header by header.
import { base64url, fromBase64 } from "./mime.ts";

/** A message in a fake mailbox. */
export interface FakeMessage {
  readonly id: string;
  readonly threadId: string;
  readonly from: string;
  readonly to: string;
  readonly cc?: string;
  /** A `Reply-To` header. */
  readonly replyTo?: string;
  readonly subject: string;
  /** Milliseconds since the Unix epoch. */
  readonly date: number;
  /** The text/plain part, when the message has one. */
  readonly text?: string;
  /** The text/html part, when the message has one. */
  readonly html?: string;
  readonly messageId?: string;
  readonly references?: string;
  /** A `List-Unsubscribe` header, a bulk sender's mark. */
  readonly listUnsubscribe?: string;
  /** An `Authentication-Results` header, as Gmail adds one to a mail it has checked; several when a sender wrote one too. */
  readonly authenticationResults?: string | readonly string[];
  /** Whether Gmail's own `Received` line (`by mx.google.com`) comes before the results, as it does on mail Gmail received; true when absent. */
  readonly viaGoogle?: boolean;
  /** Gmail's label ids on the message, such as `STARRED` or `UNREAD`; `INBOX` when absent. */
  readonly labels?: readonly string[];
  /** Its files; `bytes` are what Gmail hands over for one when its attachment is fetched (none: an empty file). */
  readonly attachments?: readonly { readonly name: string; readonly type: string; readonly size: number; readonly bytes?: Uint8Array }[];
}

/** A request with a good token, as the fake provider's API hands it on: the account by its subject, and the token's scopes. */
/** A fake's request body as JSON text: `{}` for none, and bytes (an upload) read as UTF-8. */
export function textOf(body: string | Uint8Array | undefined): string {
  if (body === undefined) {
    return "{}";
  }
  return typeof body === "string" ? body : new TextDecoder().decode(body);
}

export interface FakeGmailRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly subject: string;
  readonly scopes: readonly string[];
}

export interface FakeGmailAnswer {
  readonly status: number;
  readonly json: unknown;
  /** A body that is not JSON, such as a batch's multipart answer, with its content type: it is what the caller gets in place of `json`. */
  readonly raw?: { readonly text: string; readonly type: string };
}

/** A message drafted or sent: the raw text Gmail took, its headers unfolded and decoded, and its text. */
export interface FakeOutgoing {
  readonly subject: string;
  readonly id: string;
  readonly threadId: string | undefined;
  readonly raw: string;
  /** Lowercase names; RFC 2047's encoded words decoded. */
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  /** The parts after the text of a `multipart/mixed` message; none for a plain one. */
  readonly files: readonly FakeFile[];
  /** A draft's own id, which Gmail keeps apart from its message's. */
  readonly draft?: string;
}

/** What a send does: answers as Gmail does, fails with a server error, or takes the message and never answers until `release`. */
export type FakeSending = "answer" | "fail" | "hold";

interface Route {
  readonly scopes: readonly string[];
  answer(): FakeGmailAnswer | Promise<FakeGmailAnswer>;
}

const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const UPLOAD = "https://gmail.googleapis.com/upload/gmail/v1/users/me";
const BATCH = "https://gmail.googleapis.com/batch/gmail/v1";
/** The most a JSON body holds, as Gmail refuses one over a few megabytes: a message with files must go up as an upload. */
const MAX_JSON_BYTES = 1_000_000;
const SCOPE = "https://www.googleapis.com/auth/gmail.";

export class FakeGmail {
  readonly drafts: FakeOutgoing[] = [];
  readonly sent: FakeOutgoing[] = [];
  /** Every request, as `METHOD path`, for checking what was asked. */
  readonly requests: string[] = [];
  sending: FakeSending = "answer";
  /** What `threads.list` says is the estimate, in place of the real number: Gmail's estimate is often off. */
  threadEstimate: number | undefined = undefined;
  /** A label whose totals can't be read (the provider answers 500). */
  failingLabel: string | undefined = undefined;
  /**
   * Faults of the read of messages, to see what a caller does when Gmail refuses (500) or limits (429, or 403 with a quota reason): the status the batch endpoint
   * answers as a whole, the status every part of a batch answers for its message, and the status a message read on its own answers once `singlesBeforeFault` of
   * them have been answered. A fault stays until it is set back to undefined.
   */
  batchStatus: number | undefined = undefined;
  partStatus: number | undefined = undefined;
  singleStatus: number | undefined = undefined;
  /** The status a read of a whole message (its words, not its head) answers. */
  bodyStatus: number | undefined = undefined;
  singlesBeforeFault = 0;
  readonly #mailboxes = new Map<string, FakeMessage[]>();
  readonly #held: (() => void)[] = [];
  readonly #seqs = new Map<string, number>();
  #history = 1000;
  #expired = 0;
  #count = 0;

  /** Puts `messages` in the mailbox of the account whose subject is `subject`. */
  add(subject: string, ...messages: FakeMessage[]): void {
    this.#mailboxes.set(subject, [...(this.#mailboxes.get(subject) ?? []), ...messages]);
    for (const message of messages) {
      this.#history += 1;
      this.#seqs.set(message.id, this.#history);
    }
  }

  /** The history id the mailboxes stand at: what `users.getProfile` says and the next message added moves on. */
  get historyId(): number {
    return this.#history;
  }

  /** Makes the history ids before `id` unknown, as Gmail does for history older than a week: a `history.list` from one answers 404. */
  expireHistoryBefore(id: number): void {
    this.#expired = id;
  }

  /** Lets every held send answer. */
  release(): void {
    for (const answer of this.#held.splice(0)) {
      answer();
    }
  }

  /** Batch requests answered, each one request however many parts it holds. */
  batches = 0;

  readonly answer = async (request: FakeGmailRequest): Promise<FakeGmailAnswer> => {
    if (request.url === BATCH && request.method === "POST") {
      return this.#batch(request);
    }
    if (this.singleStatus !== undefined && request.method === "GET" && /\/users\/me\/messages\/[^/?]+\?format=metadata/.test(request.url)) {
      if (this.singlesBeforeFault > 0) {
        this.singlesBeforeFault -= 1;
      } else {
        this.requests.push(`GET ${request.url.slice(request.url.indexOf("/messages/"), request.url.indexOf("?"))}`);
        return fault(this.singleStatus);
      }
    }
    if (this.bodyStatus !== undefined && request.method === "GET" && /\/users\/me\/messages\/[^/?]+\?format=full/.test(request.url)) {
      this.requests.push(`GET ${request.url.slice(request.url.indexOf("/messages/"), request.url.indexOf("?"))}`);
      return fault(this.bodyStatus);
    }
    return this.#answer(request);
  };

  /** Gmail's batch endpoint: each part is a GET of a path under the mailbox, answered as the single request would be, in one `multipart/mixed` body. */
  async #batch(request: FakeGmailRequest): Promise<FakeGmailAnswer> {
    this.requests.push("POST /batch");
    this.batches += 1;
    if (this.batchStatus !== undefined) {
      return fault(this.batchStatus);
    }
    const boundary = group(/boundary=([^;\s]+)/, request.headers?.["content-type"] ?? "");
    if (boundary === undefined) {
      return failure(400, "Invalid batch");
    }
    const sections = textOf(request.body).split(`--${boundary}`).slice(1, -1);
    const answers: string[] = [];
    for (const section of sections) {
      const id = group(/Content-ID:\s*<item(\d+)>/i, section) ?? "0";
      const path = group(/GET (\/gmail\/v1\/users\/me\/\S+)/, section) ?? "";
      const inner =
        this.partStatus === undefined
          ? await this.#answer({ ...request, method: "GET", url: `https://gmail.googleapis.com${path}` }, false)
          : fault(this.partStatus);
      answers.push(
        `--batch_fake\r\nContent-Type: application/http\r\nContent-ID: <response-item${id}>\r\n\r\nHTTP/1.1 ${inner.status} X\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(inner.json)}\r\n`,
      );
    }
    return { status: 200, json: undefined, raw: { text: `${answers.join("")}--batch_fake--\r\n`, type: "multipart/mixed; boundary=batch_fake" } };
  }

  async #answer(request: FakeGmailRequest, record = true): Promise<FakeGmailAnswer> {
    const uploaded = request.url.startsWith(`${UPLOAD}/`);
    const base = uploaded ? UPLOAD : API;
    const rest = request.url.startsWith(`${base}/`) ? request.url.slice(base.length) : "";
    const path = (uploaded ? "/upload" : "") + (rest.includes("?") ? rest.slice(0, rest.indexOf("?")) : rest);
    if (record) {
      this.requests.push(`${request.method} ${path}`);
    }
    const route = this.#route(request, path, new Query(rest.includes("?") ? rest.slice(rest.indexOf("?") + 1) : ""));
    return route === undefined ? failure(404, "Not Found") : (this.#allowed(request, route.scopes) ?? (await route.answer()));
  }

  /** The endpoint a request names, and the scopes of which its token needs one. */
  #route(request: FakeGmailRequest, path: string, params: Query): Route | undefined {
    const mailbox = this.#mailboxes.get(request.subject) ?? [];
    const file = path.match(/^\/messages\/([^/]+)\/attachments\/attachment-(\d+)$/);
    if (request.method === "GET" && file !== null) {
      const held = mailbox.find((each) => each.id === file[1])?.attachments?.[Number(file[2])];
      return {
        scopes: ["readonly"],
        answer: () =>
          held === undefined
            ? failure(404, "Requested entity was not found.")
            : { status: 200, json: { size: held.size, data: base64url(held.bytes ?? new Uint8Array()) } },
      };
    }
    const saved = path.match(/^\/drafts\/([^/]+)$/)?.[1];
    if (saved !== undefined) {
      const at = this.drafts.findIndex((each) => each.draft === decodeURIComponent(saved) && each.subject === request.subject);
      if (request.method === "PUT") {
        return { scopes: ["compose"], answer: () => (at < 0 ? failure(404, "Requested entity was not found.") : this.#redraft(request, at)) };
      }
      if (request.method === "DELETE") {
        return { scopes: ["compose"], answer: () => (at < 0 ? failure(404, "Requested entity was not found.") : this.#undraft(at)) };
      }
      return undefined;
    }
    const drafted = this.drafts.filter((each) => each.subject === request.subject).map(draftMessage);
    const id = path.match(/^\/messages\/([^/]+)$/)?.[1];
    const label = path.match(/^\/labels\/([^/]+)$/)?.[1];
    const thread = path.match(/^\/threads\/([^/]+)$/)?.[1];
    let endpoint = id === undefined || id === "send" ? path : "/messages/{id}";
    if (label !== undefined) {
      endpoint = "/labels/{id}";
    }
    if (thread !== undefined) {
      endpoint = "/threads/{id}";
    }
    switch (`${request.method} ${endpoint}`) {
      case "GET /threads/{id}":
        return { scopes: ["readonly"], answer: () => this.#thread([...mailbox, ...drafted], decodeURIComponent(thread ?? ""), params) };
      case "GET /drafts":
        return {
          scopes: ["readonly", "compose"],
          answer: () => {
            // A page at a time, `pageToken` the offset of the next page, as `threads.list` is paged here.
            const all = this.drafts.filter((each) => each.subject === request.subject);
            const from = Number(params.get("pageToken") ?? "0");
            const size = Number(params.get("maxResults") ?? "100");
            const page = all.slice(from, from + size).map((each) => ({ id: each.draft, message: { id: each.id } }));
            return { status: 200, json: { drafts: page, ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}) } };
          },
        };
      case "GET /profile":
        return { scopes: ["readonly"], answer: () => ({ status: 200, json: { emailAddress: request.subject, historyId: String(this.#history) } }) };
      case "GET /history":
        return { scopes: ["readonly"], answer: () => this.#historySince(mailbox, params) };
      case "GET /threads":
        return { scopes: ["readonly"], answer: () => this.#threads(mailbox, params) };
      case "GET /labels/{id}":
        return { scopes: ["readonly"], answer: () => this.#label(mailbox, decodeURIComponent(label ?? "")) };
      case "GET /messages":
        return { scopes: ["readonly"], answer: () => this.#search(mailbox, params) };
      case "GET /messages/{id}":
        return { scopes: ["readonly"], answer: () => this.#get([...mailbox, ...drafted], decodeURIComponent(id ?? ""), params) };
      case "POST /drafts":
        return { scopes: ["compose"], answer: () => this.#fromJson(request, this.drafts, "draft") };
      case "POST /messages/send":
        return { scopes: ["send", "compose"], answer: () => this.#send(() => this.#fromJson(request, this.sent, "sent")) };
      case "POST /upload/messages/send":
        return { scopes: ["send", "compose"], answer: () => this.#send(() => this.#fromUpload(request, params)) };
      default:
        return undefined;
    }
  }

  #allowed(request: FakeGmailRequest, scopes: readonly string[]): FakeGmailAnswer | undefined {
    return scopes.some((scope) => request.scopes.includes(`${SCOPE}${scope}`)) ? undefined : scopeFailure();
  }

  #search(mailbox: readonly FakeMessage[], params: Query): FakeGmailAnswer {
    const all = this.#matching(mailbox, params);
    const found = all.slice(0, Number(params.get("maxResults") ?? "100"));
    return found.length === 0
      ? { status: 200, json: { resultSizeEstimate: 0 } }
      : { status: 200, json: { messages: found.map(({ id, threadId }) => ({ id, threadId })), resultSizeEstimate: all.length } };
  }

  /** Conversations as `threads.list` pages them: newest first, `pageToken` the offset of the next page. */
  #threads(mailbox: readonly FakeMessage[], params: Query): FakeGmailAnswer {
    const threads = [...new Set(this.#matching(mailbox, params).map((message) => message.threadId))];
    const from = Number(params.get("pageToken") ?? "0");
    const size = Number(params.get("maxResults") ?? "100");
    const page = threads.slice(from, from + size);
    return {
      status: 200,
      json: {
        ...(page.length === 0 ? {} : { threads: page.map((id) => ({ id })) }),
        ...(from + size < threads.length ? { nextPageToken: String(from + size) } : {}),
        resultSizeEstimate: this.threadEstimate ?? threads.length,
      },
    };
  }

  /** One conversation's messages, oldest first, with the headers the request names (`format=metadata`) and each one's date. */
  #thread(mailbox: readonly FakeMessage[], id: string, params: Query): FakeGmailAnswer {
    const held = mailbox.filter((message) => message.threadId === id).toSorted((a, b) => a.date - b.date);
    if (held.length === 0) {
      return failure(404, "Requested entity was not found.");
    }
    const wanted = params.getAll("metadataHeaders").map((name) => name.toLowerCase());
    return {
      status: 200,
      json: {
        messages: held.map((message) => ({
          id: message.id,
          internalDate: String(message.date),
          ...(params.get("fields")?.includes("labelIds") === true ? { labelIds: labelsOf(message) } : {}),
          payload: { headers: headersOf(message).filter(({ name }) => wanted.includes(name.toLowerCase())) },
        })),
      },
    };
  }

  /** `history.list` for `messageAdded` in the inbox: the messages added after the history id asked, oldest first; 404 for one the fake has expired. */
  #historySince(mailbox: readonly FakeMessage[], params: Query): FakeGmailAnswer {
    const from = Number(params.get("startHistoryId") ?? "0");
    if (from < this.#expired) {
      return failure(404, "Requested entity was not found.");
    }
    const added = mailbox
      .filter((message) => (this.#seqs.get(message.id) ?? 0) > from && labelsOf(message).includes("INBOX"))
      .toSorted((a, b) => (this.#seqs.get(a.id) ?? 0) - (this.#seqs.get(b.id) ?? 0));
    // pages of `maxResults` records, the token being where the next one starts
    const size = Math.max(1, Number(params.get("maxResults") ?? "100"));
    const start = Math.max(0, Number(params.get("pageToken") ?? "0"));
    const shown = added.slice(start, start + size);
    return {
      status: 200,
      json: {
        historyId: String(this.#history),
        ...(start + size < added.length ? { nextPageToken: String(start + size) } : {}),
        ...(shown.length === 0
          ? {}
          : {
              history: shown.map((message) => ({
                id: String(this.#seqs.get(message.id)),
                messagesAdded: [{ message: { id: message.id, threadId: message.threadId } }],
              })),
            }),
      },
    };
  }

  /** A label's totals in conversations, as `labels.get` keeps them. */
  #label(mailbox: readonly FakeMessage[], id: string): FakeGmailAnswer {
    if (id === this.failingLabel) {
      return failure(500, "Backend Error");
    }
    if (!LABELS.has(id)) {
      return failure(404, "Requested entity was not found.");
    }
    const held = mailbox.filter((message) => labelsOf(message).includes(id));
    const threads = (messages: readonly FakeMessage[]) => new Set(messages.map((message) => message.threadId)).size;
    return {
      status: 200,
      json: {
        id,
        threadsTotal: threads(held),
        threadsUnread: threads(held.filter((message) => labelsOf(message).includes("UNREAD"))),
        messagesTotal: held.length,
      },
    };
  }

  #matching(mailbox: readonly FakeMessage[], params: Query): FakeMessage[] {
    // Parentheses only group, which a conjunction of terms does already; braces make an OR group of the terms inside them.
    const query = (params.get("q") ?? "").toLowerCase();
    const groups = [...query.matchAll(/\{([^}]*)\}/g)].map((each) => (each[1] ?? "").split(/\s+/).filter(Boolean));
    const terms = query
      .replace(/\{[^}]*\}/g, " ")
      .replace(/[()]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    // A search leaves Spam and Trash out unless it asks for them (or the list sets `includeSpamTrash`), as Gmail does; a label's totals don't.
    const named = [...terms, ...groups.flat()];
    // biome-ignore lint/security/noSecrets: Gmail's parameter name, which the rule reads as random.
    const everything = params.get("includeSpamTrash") === "true";
    const asked = (label: string) => everything || named.includes(`in:${label}`) || named.includes("in:anywhere");
    const left = (message: FakeMessage) => (labelsOf(message).includes("SPAM") && !asked("spam")) || (labelsOf(message).includes("TRASH") && !asked("trash"));
    return mailbox
      .filter(
        (message) =>
          !left(message) &&
          terms.every((term) => matches(message, term)) &&
          groups.every((alternatives) => alternatives.some((term) => matches(message, term))),
      )
      .toSorted((a, b) => b.date - a.date);
  }

  #get(mailbox: readonly FakeMessage[], id: string, params: Query): FakeGmailAnswer {
    if (!/^[0-9a-f]+$/.test(id)) {
      return failure(400, "Invalid id value");
    }
    const message = mailbox.find((each) => each.id === id);
    if (message === undefined) {
      return failure(404, "Requested entity was not found.");
    }
    const headers = headersOf(message);
    const base = { id: message.id, threadId: message.threadId, labelIds: labelsOf(message), internalDate: String(message.date) };
    // Gmail's snippet: the text's start on one line, with HTML's references for `&` and `'`.
    const plain = message.text ?? (message.html ?? "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&");
    const snippet = plain.replace(/\s+/g, " ").trim().slice(0, 100).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
    if (params.get("format") === "metadata") {
      const wanted = params.getAll("metadataHeaders").map((name) => name.toLowerCase());
      return {
        status: 200,
        json: { ...base, snippet, payload: { mimeType: "multipart/mixed", headers: headers.filter(({ name }) => wanted.includes(name.toLowerCase())) } },
      };
    }
    return { status: 200, json: { ...base, snippet, payload: payloadOf(message, headers) } };
  }

  /** A message in a JSON body, as `raw` in base64url; Gmail refuses a body past a few megabytes. */
  #fromJson(request: FakeGmailRequest, into: FakeOutgoing[], kind: "draft" | "sent"): FakeGmailAnswer {
    const text = typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body ?? new Uint8Array());
    if (text.length > MAX_JSON_BYTES) {
      return failure(400, `Request payload size exceeds the limit: ${MAX_JSON_BYTES} bytes.`);
    }
    const body = JSON.parse(text === "" ? "{}" : text) as {
      readonly raw?: string;
      readonly threadId?: string;
      readonly message?: { raw?: string; threadId?: string };
    };
    const message = kind === "draft" ? (body.message ?? {}) : body;
    return this.#store(request, into, kind, new TextDecoder().decode(fromBase64(message.raw ?? "") ?? new Uint8Array()), message.threadId);
  }

  /** A message uploaded as `message/rfc822`, alone (`media`) or after a JSON part naming its thread (`multipart`). */
  #fromUpload(request: FakeGmailRequest, params: Query): FakeGmailAnswer {
    const type = headerOf(request, "content-type");
    const bytes = typeof request.body === "string" ? new TextEncoder().encode(request.body) : (request.body ?? new Uint8Array());
    const text = new TextDecoder().decode(bytes);
    if (params.get("uploadType") === "media") {
      return type !== undefined && type.toLowerCase() !== "message/rfc822"
        ? failure(400, "Bad Content-Type")
        : this.#store(request, this.sent, "sent", text, undefined);
    }
    const boundary = type?.match(/^multipart\/related;\s*boundary="?([^";]+)"?$/i)?.[1];
    if (params.get("uploadType") !== "multipart" || boundary === undefined) {
      return failure(400, "Bad upload request");
    }
    const [, metadata, media] = text.split(new RegExp(`--${boundary}(?:--)?\\r\\n`));
    const [metadataHead = "", metadataBody = ""] = (metadata ?? "").split("\r\n\r\n");
    const [mediaHead = "", ...mediaBody] = (media ?? "").split("\r\n\r\n");
    if (!/application\/json/i.test(metadataHead) || !/message\/rfc822/i.test(mediaHead)) {
      return failure(400, "Bad upload parts");
    }
    const thread = (JSON.parse(metadataBody.replace(/\r\n$/, "")) as { threadId?: string }).threadId;
    return this.#store(request, this.sent, "sent", mediaBody.join("\r\n\r\n").replace(/\r\n$/, ""), thread);
  }

  #store(request: FakeGmailRequest, into: FakeOutgoing[], kind: "draft" | "sent", raw: string, threadId: string | undefined): FakeGmailAnswer {
    this.#count += 1;
    const id = `${kind === "draft" ? "1a" : "2b"}${this.#count.toString(16).padStart(14, "0")}`;
    into.push({ subject: request.subject, id, threadId, raw, ...readRaw(raw), ...(kind === "draft" ? { draft: `r-${this.#count}` } : {}) });
    return kind === "draft"
      ? { status: 200, json: { id: `r-${this.#count}`, message: { id, threadId: threadId ?? id, labelIds: ["DRAFT"] } } }
      : { status: 200, json: { id, threadId: threadId ?? id, labelIds: ["SENT"] } };
  }

  /** `drafts.update`: the draft's message replaced whole by the raw one given, the same draft and message ids kept, as the fake keeps them. */
  #redraft(request: FakeGmailRequest, at: number): FakeGmailAnswer {
    const held = this.drafts[at] as FakeOutgoing;
    const text = typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body ?? new Uint8Array());
    const body = JSON.parse(text === "" ? "{}" : text) as { readonly id?: string; readonly message?: { raw?: string; threadId?: string } };
    if (body.id !== held.draft) {
      return failure(400, "Draft id mismatch");
    }
    const raw = new TextDecoder().decode(fromBase64(body.message?.raw ?? "") ?? new Uint8Array());
    this.drafts[at] = { ...held, threadId: body.message?.threadId, raw, ...readRaw(raw) };
    return { status: 200, json: { id: held.draft, message: { id: held.id, threadId: body.message?.threadId ?? held.id, labelIds: ["DRAFT"] } } };
  }

  #undraft(at: number): FakeGmailAnswer {
    this.drafts.splice(at, 1);
    return { status: 204, json: null };
  }

  async #send(keep: () => FakeGmailAnswer): Promise<FakeGmailAnswer> {
    const answer = keep();
    if (answer.status !== 200) {
      return answer;
    }
    if (this.sending === "fail") {
      return failure(500, "Backend Error");
    }
    if (this.sending === "hold") {
      await new Promise<void>((resolve) => this.#held.push(resolve));
    }
    return answer;
  }
}

/** A saved draft as Gmail lists and reads its message: in its thread (its own when it answers none), labelled `DRAFT`, dated after every fixture's mail. */
function draftMessage(draft: FakeOutgoing): FakeMessage {
  // A header the raw message did not write is absent.
  const headers: Partial<Record<string, string>> = draft.headers;
  return {
    id: draft.id,
    threadId: draft.threadId ?? draft.id,
    from: headers.from ?? "",
    to: headers.to ?? "",
    ...(headers.cc === undefined ? {} : { cc: headers.cc }),
    subject: headers.subject ?? "",
    date: Date.UTC(2026, 9, 9),
    text: draft.text,
    labels: ["DRAFT"],
  };
}

function headerOf(request: FakeGmailRequest, name: string): string | undefined {
  return Object.entries(request.headers ?? {}).find(([each]) => each.toLowerCase() === name)?.[1];
}

/** A URL's query, each name's values in order. */
class Query {
  readonly #values: readonly (readonly [string, string])[];

  constructor(query: string) {
    const decode = (text: string) => decodeURIComponent(text.replace(/\+/g, " "));
    this.#values = query
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const equals = pair.includes("=") ? pair.indexOf("=") : pair.length;
        return [decode(pair.slice(0, equals)), decode(pair.slice(equals + 1))] as const;
      });
  }

  get(name: string): string | undefined {
    return this.getAll(name)[0];
  }

  getAll(name: string): string[] {
    return this.#values.filter(([each]) => each === name).map(([, value]) => value);
  }
}

/** A file part of a raw message read back: its type, its name as the mail client would show it, and its decoded bytes. */
export interface FakeFile {
  readonly media: string;
  readonly name: string | undefined;
  readonly disposition: string;
  readonly bytes: Uint8Array;
  /** Every header of the part, unfolded, by lowercase name. */
  readonly headers: Readonly<Record<string, string>>;
  /** The part's body as written, to check its lines. */
  readonly body: string;
}

/**
 * A raw message read back: its headers unfolded, encoded words decoded, and its base64 text decoded. A `multipart/mixed` message gives its first
 * part as the text and the others as `files`.
 */
export function readRaw(raw: string): {
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly files: readonly FakeFile[];
} {
  const { headers, body } = splitEntity(raw);
  const outerType: string | undefined = headers["content-type"];
  const found: RegExpExecArray | null = /boundary="([^"]+)"/i.exec(outerType ?? "");
  const boundary = found?.[1];
  if (boundary === undefined) {
    return { headers, text: decodeText(body), files: [] };
  }
  const delimiter = `--${boundary}`;
  const closing = body.indexOf(`${delimiter}--`);
  const parts = body
    .slice(0, closing < 0 ? body.length : closing)
    .split(`\r\n${delimiter}\r\n`)
    .map((part, index) => (index === 0 ? part.replace(new RegExp(`^${delimiter}\\r\\n`), "") : part))
    .map(splitEntity);
  const [first, ...rest] = parts;
  const files = rest.map(({ headers: partHeaders, body: partBody }): FakeFile => {
    const type = partHeaders["content-type"] ?? "";
    const disposition = partHeaders["content-disposition"] ?? "";
    return {
      media: type.split(";")[0]?.trim() ?? "",
      name: parameterOf(disposition, "filename") ?? parameterOf(type, "name"),
      disposition: disposition.split(";")[0]?.trim() ?? "",
      bytes: fromBase64(partBody.replace(/\r\n/g, "")) ?? new Uint8Array(),
      headers: partHeaders,
      body: partBody,
    };
  });
  return { headers, text: first === undefined ? "" : decodeText(first.body), files };
}

function splitEntity(entity: string): { readonly headers: Record<string, string>; readonly body: string } {
  const split = entity.indexOf("\r\n\r\n");
  const head = split < 0 ? entity : entity.slice(0, split);
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]/g, " ").split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers[line.slice(0, colon).toLowerCase()] = decodeWords(line.slice(colon + 1).trim());
    }
  }
  return { headers, body: split < 0 ? "" : entity.slice(split + 4) };
}

function decodeText(body: string): string {
  return new TextDecoder().decode(fromBase64(body.replace(/\r\n/g, "")) ?? new Uint8Array());
}

/** A header parameter's value as RFC 2045 and RFC 2231 give it: quoted (with escapes), plain, or `name*` and `name*N*` in an encoded charset. */
function parameterOf(header: string, name: string): string | undefined {
  // The starred form wins, as in mail clients; the quoted one (with encoded words for a name that isn't ASCII) is its fallback.
  const encoded = [...header.matchAll(new RegExp(`(?:^|;)\\s*${name}\\*(\\d*)\\*?=([^;]*)`, "gi"))].sort((a, b) => Number(a[1]) - Number(b[1]));
  if (encoded.length > 0) {
    const joined = encoded
      .map((each) => each[2] ?? "")
      .join("")
      .replace(/^UTF-8''/i, "");
    return decodeURIComponent(joined);
  }
  const quoted: RegExpExecArray | null = new RegExp(`(?:^|;)\\s*${name}="((?:[^"\\\\]|\\\\.)*)"`, "i").exec(header);
  const escaped = quoted?.[1];
  return escaped === undefined ? undefined : escaped.replace(/\\(.)/g, "$1");
}

function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=/gi, (_whole, data: string) => new TextDecoder().decode(fromBase64(data) ?? new Uint8Array()));
}

function matches(message: FakeMessage, term: string): boolean {
  const [operator, value] = term.includes(":") ? term.split(":", 2) : [undefined, term];
  const has = (text: string | undefined) => (text ?? "").toLowerCase().includes(value ?? "");
  switch (operator) {
    case undefined:
      return has(message.subject) || has(message.text) || has(message.html) || has(message.from);
    case "from":
      return has(message.from);
    case "to":
      return has(message.to);
    case "subject":
      return has(message.subject);
    // Epoch seconds, as Gmail takes them: a message is `after` the time it came in at or past, and `before` one it came in short of.
    case "after":
      return message.date >= Number(value) * 1000;
    case "before":
      return message.date < Number(value) * 1000;
    case "is":
    case "in":
    case "label":
      // `in:anywhere` names every folder, Spam and Trash among them.
      return (operator === "in" && value === "anywhere") || labelsOf(message).includes((value ?? "").toUpperCase());
    default:
      return true;
  }
}

const LABELS: ReadonlySet<string> = new Set(["INBOX", "STARRED", "UNREAD", "SENT", "DRAFT", "SPAM", "TRASH", "IMPORTANT"]);

function labelsOf(message: FakeMessage): readonly string[] {
  return message.labels ?? ["INBOX"];
}

function headersOf(message: FakeMessage): { readonly name: string; readonly value: string }[] {
  const headers = [
    { name: "From", value: message.from },
    { name: "To", value: message.to },
    { name: "Subject", value: message.subject },
    { name: "Date", value: new Date(message.date).toUTCString() },
  ];
  if (message.cc !== undefined) {
    headers.push({ name: "Cc", value: message.cc });
  }
  if (message.replyTo !== undefined) {
    headers.push({ name: "Reply-To", value: message.replyTo });
  }
  if (message.listUnsubscribe !== undefined) {
    headers.push({ name: "List-Unsubscribe", value: message.listUnsubscribe });
  }
  if (message.authenticationResults !== undefined) {
    if (message.viaGoogle !== false) {
      headers.push({
        name: "Received",
        value: "from mail.example.net (mail.example.net. [192.0.2.1]) by mx.google.com with ESMTPS id abc123 for <me@example.com>",
      });
    }
    for (const value of typeof message.authenticationResults === "string" ? [message.authenticationResults] : message.authenticationResults) {
      headers.push({ name: "Authentication-Results", value });
    }
  }
  if (message.messageId !== undefined) {
    headers.push({ name: "Message-ID", value: message.messageId });
  }
  if (message.references !== undefined) {
    headers.push({ name: "References", value: message.references });
  }
  return headers;
}

function payloadOf(message: FakeMessage, headers: readonly { readonly name: string; readonly value: string }[]): unknown {
  const textPart = (type: string, text: string) => ({
    mimeType: type,
    filename: "",
    headers: [{ name: "Content-Type", value: `${type}; charset="UTF-8"` }],
    body: { size: text.length, data: base64url(new TextEncoder().encode(text)) },
  });
  const alternatives = [
    ...(message.text === undefined ? [] : [textPart("text/plain", message.text)]),
    ...(message.html === undefined ? [] : [textPart("text/html", message.html)]),
  ];
  const files = (message.attachments ?? []).map((file, index) => ({
    mimeType: file.type,
    filename: file.name,
    headers: [{ name: "Content-Disposition", value: `attachment; filename="${file.name}"` }],
    body: { size: file.size, attachmentId: `attachment-${index}` },
  }));
  return {
    mimeType: "multipart/mixed",
    filename: "",
    headers,
    body: { size: 0 },
    parts: [{ mimeType: "multipart/alternative", filename: "", body: { size: 0 }, parts: alternatives }, ...files],
  };
}

/** What Gmail answers when it refuses (500) or limits (429, or 403 saying a quota ran out). */
function fault(status: number): FakeGmailAnswer {
  if (status === 429) {
    return { status, json: { error: { code: 429, message: "Too many concurrent requests for user.", status: "RESOURCE_EXHAUSTED" } } };
  }
  if (status === 403) {
    return {
      status,
      json: { error: { code: 403, message: "Quota exceeded for quota metric", errors: [{ reason: "rateLimitExceeded" }], status: "PERMISSION_DENIED" } },
    };
  }
  return { status, json: { error: { code: status, message: "Backend Error", status: "INTERNAL" } } };
}

function failure(status: number, message: string): FakeGmailAnswer {
  return { status, json: { error: { code: status, message, status: status === 404 ? "NOT_FOUND" : "FAILED_PRECONDITION" } } };
}

/** Gmail's 403 for a request the token's scopes don't cover, with the reason codes it puts in the error's fields. */
function scopeFailure(): FakeGmailAnswer {
  return {
    status: 403,
    json: {
      error: {
        code: 403,
        message: "Request had insufficient authentication scopes.",
        errors: [{ message: "Insufficient Permission", domain: "global", reason: "insufficientPermissions" }],
        status: "PERMISSION_DENIED",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT", domain: "googleapis.com" }],
      },
    },
  };
}

function group(pattern: RegExp, text: string): string | undefined {
  const found: RegExpExecArray | null = pattern.exec(text);
  return found?.[1];
}
