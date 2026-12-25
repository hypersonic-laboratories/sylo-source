// How Sylo's emails are sent: Cloudflare Email Sending's REST API. What they say and how they look is ../mail/ (its EMAILS.md has the rule for a
// new one). Nothing here logs an address or a code.

import * as z from "zod";
import type { EmailConfig } from "../config.ts";
import type { Logger } from "../log.ts";
import type { InlineImage } from "../mail/mark.ts";

export interface EmailMessage {
  /** One address, or several that the one message goes to, each seeing the others in its To line. */
  readonly to: string | readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  /** Images the HTML names by `cid:`: the mark every email carries (../mail/mark.ts). Never a file of the person's. */
  readonly attachments?: readonly InlineImage[];
  /**
   * Headers of our own, from those Cloudflare allows: only `List-Unsubscribe` and `List-Unsubscribe-Post` on an email someone can stop (the
   * nudge). Their values are made by us from fixed text and a URL we built, never from anything a person sent.
   */
  readonly headers?: Readonly<Record<"List-Unsubscribe" | "List-Unsubscribe-Post", string>>;
  /**
   * True for a message that must never reach anyone twice: a try whose end is unknown is not made again, so it stays `unknown`. An answer to a
   * report is one (rule 241). Without it, a second copy is better than none, as for a sign-in code.
   */
  readonly once?: true;
}

/**
 * How a send ended: `sent`; `refused`, when the sending service said it won't send it, so it didn't go out; or `unknown`, when no answer said
 * either way (a timeout, a dropped connection, the service's own failure or its rate limit), after one more try unless the message is `once`: it
 * may have gone out.
 */
export type SendResult = "sent" | "refused" | "unknown";

export interface EmailSender {
  send(message: EmailMessage): Promise<SendResult>;
}

/** Cloudflare Email Sending's REST endpoint for an account. */
export function sendingUrl(accountId: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${accountId}/email/sending/send`;
}

const SEND_TIMEOUT_MS = 10_000;

/**
 * Cloudflare's error codes that say nothing of whether the message will go out: its internal failure (10002), its rate limit (10004) and its
 * authentication service being down (10100). Every other code refuses the message for good (a bad request, a token that can't send, an
 * account or zone that may not); a 5xx with no code is unknown too.
 */
const UNSETTLED = new Set([10002, 10004, 10100]);

const answerSchema = z.looseObject({
  success: z.boolean(),
  errors: z.array(z.looseObject({ code: z.number() })).catch([]),
  result: z
    .looseObject({ permanent_bounces: z.array(z.string()).catch([]) })
    .nullable()
    .catch(null),
});

// The API's request: the message as its JSON takes it, the mark and our headers only when there are any.
function requestBody(from: string, message: EmailMessage): string {
  const { to, subject, text, html, attachments, headers } = message;
  return JSON.stringify({
    from,
    to,
    subject,
    text,
    html,
    ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
    ...(headers === undefined ? {} : { headers }),
  });
}

// Whether a message goes without the mark, for the log: true only for the fallback's resend (every email Sylo writes carries it).
function bareOf(message: EmailMessage): true | undefined {
  return message.attachments === undefined ? true : undefined;
}

// Why a refused message was refused: every address bounced, the request was malformed (400), or the API won't send it for this account.
function refusalOf(status: number, answer: z.infer<typeof answerSchema> | undefined): NonNullable<Attempt["refusedBy"]> {
  if (answer?.success === true) {
    return "bounce";
  }
  return status === 400 ? "request" : "denied";
}

// What an answer says of one message to `to`: sent (delivered or queued to one of its addresses at least), refused (a permanent bounce for
// every address, or an error that settles it), or unknown.
function outcomeOf(status: number, answer: z.infer<typeof answerSchema> | undefined, to: readonly string[]): SendResult {
  if (answer?.success === true && status >= 200 && status < 300) {
    const bounces = answer.result?.permanent_bounces ?? [];
    return to.every((address) => bounces.includes(address)) ? "refused" : "sent";
  }
  const codes = answer?.errors.map((error) => error.code) ?? [];
  if (codes.some((code) => UNSETTLED.has(code)) || (codes.length === 0 && (status >= 500 || status === 429))) {
    return "unknown";
  }
  return "refused";
}

/**
 * How one try ended: its outcome, and for a refusal why: the request itself was malformed (`request`, a 400), the API won't send for this
 * account or token (`denied`), or every address bounced (`bounce`).
 */
interface Attempt {
  readonly outcome: SendResult;
  readonly refusedBy?: "request" | "denied" | "bounce";
}

/**
 * Sends through Cloudflare Email Sending's REST API with no SDK: one POST per try, and a second try only when the first was unknown. The API
 * takes no idempotency key, so a second try after an answer lost on the way may send the email twice: the same code, for the same challenge. A
 * message marked `once` gets no second try.
 * A message with the inline mark that the API refuses as malformed (a 400; not a bounce, a token or a permission) is sent once more without it: an email whose header shows
 * the mark's alt text beats a sign-in code that never comes. That fallback is logged (`email.sent` with `bare`), so it is seen and fixed.
 */
export function cloudflareSender(config: EmailConfig, log: Logger, send: typeof fetch = fetch): EmailSender {
  const url = sendingUrl(config.accountId);
  async function attempt(message: EmailMessage): Promise<Attempt> {
    const started = performance.now();
    try {
      const response = await send(url, {
        method: "POST",
        headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
        body: requestBody(config.from, message),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      const parsed = answerSchema.safeParse(await response.json().catch(() => undefined));
      const answer = parsed.success ? parsed.data : undefined;
      const outcome = outcomeOf(response.status, answer, typeof message.to === "string" ? [message.to] : message.to);
      // Only the status, Cloudflare's numeric error code, the outcome and how many addresses bounced are logged: its answer can name them.
      const code = answer?.errors[0]?.code;
      const bounced = answer?.result?.permanent_bounces.length || undefined;
      log.event("email.sent", { status: response.status, code, outcome, bounced, bare: bareOf(message), ms: Math.round(performance.now() - started) });
      return outcome === "refused" ? { outcome, refusedBy: refusalOf(response.status, answer) } : { outcome };
    } catch (error) {
      log.event("email.sent", {
        status: 0,
        err_name: error instanceof Error ? error.name : "NonError",
        outcome: "unknown",
        ms: Math.round(performance.now() - started),
      });
      return { outcome: "unknown" };
    }
  }
  // One try and, if no answer said either way, one more, but for a message that may not go twice.
  async function settled(message: EmailMessage): Promise<Attempt> {
    const first = await attempt(message);
    return first.outcome === "unknown" && message.once !== true ? attempt(message) : first;
  }
  return {
    async send(message) {
      // The subject and our headers are made by us, but a line break in one would start another header: refused before anything is sent.
      if ([message.subject, ...Object.values(message.headers ?? {})].some((line) => /[\r\n]/.test(line))) {
        throw new RangeError("an email's subject and headers are one line each");
      }
      const sent = await settled(message);
      if (sent.refusedBy === "request" && message.attachments !== undefined && message.attachments.length > 0) {
        const { attachments: _dropped, ...bare } = message;
        return (await settled(bare)).outcome;
      }
      return sent.outcome;
    },
  };
}
