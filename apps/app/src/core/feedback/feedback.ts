// Reports to the team (backend API spec, rules 113 and 114): a reply of your Sylo's that the person reports, with its words, an issue with the
// app, with what the app is, or from 1.50 a person (rule 179; people spec, rules 5 to 7), with the account, what about them, why, and the
// person's own note. Sent with the session's backend token alone: a report takes no proof, so a device that can't sign still sends one.
// Nothing of a report is kept or logged here.
import {
  CHAT_EVIDENCE_LIMITS,
  chatEvidenceBytes,
  EVIDENCE_LIMITS,
  feedbackLimits,
  type feedbackReasons,
  isScreenshotImage,
  type personReasons,
  type personTargets,
  responseSchemas,
} from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FetchFn } from "../device/enroll.ts";
import type { BuildFacts } from "../diagnostics/build-facts.ts";

export type ReplyReason = (typeof feedbackReasons)[number];

/** A reply the person reports: why, the reply's words as the app showed them, and what they add, if anything. */
export interface ReplyReport {
  readonly reason: ReplyReason;
  readonly reply: string;
  readonly note?: string;
}

/** A problem with the app, or feedback on it: the person's words, the part of the app it's about, and a screenshot they chose. */
export interface IssueReport {
  readonly text: string;
  /** A name the app gives the part it's about (`chat`, `settings`): lowercase words joined by hyphens. */
  readonly category?: string;
  /** A PNG or a JPEG's bytes, which `screenshotProblem` has passed. */
  readonly screenshot?: Uint8Array;
}

export type PersonReason = (typeof personReasons)[number];
export type PersonTarget = (typeof personTargets)[number];

/**
 * A person the person reports (rule 179): the account's id (b64u of 32 bytes), what the report is about (themselves, or a card of theirs), why, and what they
 * add in their own words. `evidence` is the card's signed items, b64u, the reported one first: only what the reporter said yes to on the sheet (people spec, rule 6),
 * so it goes with `okay`, and without it nothing goes that the reporter didn't write. `chat`, in its place, is a chat's messages the reporter said yes to, as the
 * sheet listed them (the backend API spec, rule 240).
 */
export interface PersonReport {
  readonly account: string;
  readonly target: PersonTarget;
  readonly reason: PersonReason;
  readonly note?: string;
  readonly evidence?: readonly string[];
  readonly chat?: ChatPart;
}

/** A chat's messages as a report carries them (rule 240): the chat's name, each signed message with its `seq`, and the talk cards they name, each once. */
export interface ChatPart {
  readonly name: string;
  readonly messages: readonly { readonly message: Uint8Array; readonly seq: number }[];
  readonly cards: readonly Uint8Array[];
}

/** What the app is, as an issue carries it (rule 114): nothing of the person. */
export interface FeedbackBuild {
  readonly platform: string;
  readonly version: string;
  readonly native?: string;
  readonly os?: string;
  readonly update?: string;
  readonly commit?: string;
}

/** How a report ended: the team has it, under its id; or no answer came (`network`); or the day's reports are used up; or it failed. */
export type FeedbackSent =
  | { readonly ok: true; readonly id: string; readonly at: number }
  | { readonly ok: false; readonly reason: "network" | "limited" | "failed" };

export interface FeedbackTarget {
  /** The backend's origin. */
  readonly origin: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  /** What the app is, read when an issue goes. */
  readonly build: () => FeedbackBuild;
  readonly fetch?: FetchFn;
}

export interface FeedbackSender {
  reportReply(report: ReplyReport): Promise<FeedbackSent>;
  reportIssue(report: IssueReport): Promise<FeedbackSent>;
  reportPerson(report: PersonReport): Promise<FeedbackSent>;
}

// A screenshot of a few MB takes its time on a slow connection.
const REQUEST_TIMEOUT_MS = 60_000;
const PRINTABLE = /^[\x20-\x7e]{1,64}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** An account id as a report names it: b64u of 32 bytes, 43 characters with nothing left over in the last. */
const ACCOUNT = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** Why a screenshot can't go with a report: larger than the backend takes, or not a PNG or a JPEG. Undefined when it can. */
export function screenshotProblem(bytes: Uint8Array): "too_big" | "not_image" | undefined {
  if (bytes.byteLength > feedbackLimits.screenshot) {
    return "too_big";
  }
  return bytes.byteLength > 0 && isScreenshotImage(bytes) ? undefined : "not_image";
}

export function feedbackSender(target: FeedbackTarget): FeedbackSender {
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const post = async (body: Readonly<Record<string, unknown>>): Promise<FeedbackSent> => {
    let token: string;
    try {
      token = await target.backendToken();
    } catch {
      // a session that ended, or a renewal that didn't come: the person tries again, signed in once more if need be
      return { ok: false, reason: "failed" };
    }
    let response: Response;
    try {
      response = await send(`${target.origin}/v1/feedback`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, reason: "network" };
    }
    if (response.status === 429) {
      await response.body?.cancel();
      return { ok: false, reason: "limited" };
    }
    const answer = response.status === 200 ? responseSchemas.post_feedback.safeParse(await response.json().catch(() => undefined)) : undefined;
    if (answer?.success !== true) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: "failed" };
    }
    return { ok: true, id: answer.data.id, at: answer.data.at };
  };
  return {
    reportReply: (report) => {
      const reply = words(report.reply, feedbackLimits.reply);
      if (reply === undefined) {
        return Promise.resolve({ ok: false, reason: "failed" });
      }
      const note = report.note === undefined ? undefined : words(report.note.trim(), feedbackLimits.note);
      return post({ kind: "reply", reason: report.reason, reply, ...(note === undefined ? {} : { note }) });
    },
    reportIssue: (report) => {
      const text = words(report.text, feedbackLimits.text);
      if (text === undefined) {
        return Promise.resolve({ ok: false, reason: "failed" });
      }
      const category = report.category !== undefined && report.category.length <= 32 && NAME.test(report.category) ? report.category : undefined;
      const screenshot = report.screenshot === undefined ? undefined : encodeBase64url(report.screenshot);
      return post({
        kind: "issue",
        text,
        build: issueBuild(target.build()),
        ...(category === undefined ? {} : { category }),
        ...(screenshot === undefined ? {} : { screenshot }),
      });
    },
    reportPerson: (report) => {
      if (!ACCOUNT.test(report.account)) {
        return Promise.resolve({ ok: false, reason: "failed" });
      }
      const note = report.note === undefined ? undefined : words(report.note.trim(), feedbackLimits.note);
      const shown = shownPart(report);
      if (shown === undefined) {
        return Promise.resolve({ ok: false, reason: "failed" });
      }
      return post({ kind: "person", target: report.target, reason: report.reason, account: report.account, ...(note === undefined ? {} : { note }), ...shown });
    },
  };
}

/**
 * What goes with a person report beside its words: a card's items or a chat's messages with the okay, or nothing. Undefined where the person was shown more than
 * goes, or both kinds at once: none of it is cut down here.
 */
function shownPart(report: PersonReport): object | undefined {
  const evidence = report.evidence ?? [];
  const chat = report.chat === undefined ? undefined : chatOf(report.chat);
  if (evidenceThatFits(evidence).length < evidence.length || chat === null || (chat !== undefined && evidence.length > 0)) {
    return undefined;
  }
  if (chat !== undefined) {
    return { chat, okay: true };
  }
  return evidence.length === 0 ? {} : { evidence, okay: true };
}

/** A chat's part as the backend takes it (rule 240), b64u; null where it holds more than a report may, which the sheet never lists. */
function chatOf(
  chat: ChatPart,
): { readonly name: string; readonly messages: readonly { message: string; seq: number }[]; readonly cards: readonly string[] } | null {
  const isWithin =
    chat.messages.length >= 1 &&
    chat.messages.length <= CHAT_EVIDENCE_LIMITS.messages &&
    chat.cards.length >= 1 &&
    chat.messages.every(({ message }) => message.length <= CHAT_EVIDENCE_LIMITS.messageBytes) &&
    chat.cards.every((card) => card.length <= CHAT_EVIDENCE_LIMITS.cardBytes) &&
    chatEvidenceBytes(chat) <= EVIDENCE_LIMITS.bytes;
  if (!isWithin) {
    return null;
  }
  return {
    name: chat.name,
    messages: chat.messages.map(({ message, seq }) => ({ message: encodeBase64url(message), seq })),
    cards: chat.cards.map((card) => encodeBase64url(card)),
  };
}

/** The reported item and those after it up to the most a report holds (rule 208): it stops at the first that would pass that, so none is left out between two. */
export function evidenceThatFits(items: readonly string[]): readonly string[] {
  let bytes = 0;
  const kept: string[] = [];
  for (const item of items.slice(0, EVIDENCE_LIMITS.items)) {
    // unpadded base64url: 4 characters for 3 bytes
    bytes += Math.floor((item.length * 3) / 4);
    if (bytes > EVIDENCE_LIMITS.bytes) {
      break;
    }
    kept.push(item);
  }
  return kept;
}

/** Words the backend takes (rule 114): no U+0000, at most `max` code points; undefined when nothing is left. */
function words(text: string, max: number): string | undefined {
  const kept = [...text.replaceAll("\0", "")].slice(0, max).join("");
  return kept.length === 0 ? undefined : kept;
}

/** What the app is, each member kept only when it's what the backend takes, so a reading it doesn't take leaves that member out. */
export function issueBuild(build: FeedbackBuild): FeedbackBuild {
  const fits = (value: string | undefined) => (value !== undefined && PRINTABLE.test(value) ? value : undefined);
  const native = fits(build.native);
  const os = fits(build.os);
  const update = fits(build.update);
  const commit = build.commit !== undefined && COMMIT.test(build.commit) ? build.commit : undefined;
  return {
    platform: build.platform.length <= 32 && NAME.test(build.platform) ? build.platform : "web",
    version: fits(build.version) ?? "unknown",
    ...(native === undefined ? {} : { native }),
    ...(os === undefined ? {} : { os }),
    ...(update === undefined ? {} : { update }),
    ...(commit === undefined ? {} : { commit }),
  };
}

/** What the app is, from the developer screen's own reading of it (core/diagnostics/build-facts.ts). */
export function buildOf(facts: Pick<BuildFacts, "platform" | "appVersion" | "nativeBuild" | "osVersion" | "update" | "commit">): FeedbackBuild {
  return issueBuild({
    platform: facts.platform,
    version: facts.appVersion,
    ...(facts.nativeBuild === undefined ? {} : { native: facts.nativeBuild }),
    ...(facts.osVersion === undefined ? {} : { os: facts.osVersion }),
    ...(facts.update?.id === undefined ? {} : { update: facts.update.id }),
    ...(facts.commit === undefined ? {} : { commit: facts.commit }),
  });
}
