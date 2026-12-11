// A sealed notice opened on the phone, and drawn (backend API spec, rule 109). The push carries only an envelope, sealed by your Sylo to the
// account's conversation scope, or its core scope when only a routine's release was open; the phone's headless task (modules/sylo-notify, registered in register-notice-task.native.ts) reopens this device,
// opens the envelope with the crypto core and hands the words to the notification module. Whatever goes wrong, the person still gets the
// fixed words for the kind: a notice that can't be opened here is no reason to hear nothing.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { NOTICE_SCOPES, type Notice, noticeContext, noticeIsFresh, noticeSchema } from "@sylo/protocol/client/notice";
import type { NoticeSpec } from "../../../modules/sylo-notify/index.ts";

/** What opening a notice needs of the phone: the device's record opener, and the notification module. */
export interface NoticeHost {
  /** Whether someone is signed in on this phone: a notice for a signed-out phone is dropped, not drawn (a stale push must not put an account's words in the shade). */
  signedIn(): Promise<boolean>;
  /** Whether this phone shows what a notice says (the previews setting); off, a notice is never opened and the fixed words are drawn. */
  previews(): boolean;
  /** Opens a record sealed authenticated under the context's scope, or undefined when it doesn't open or this phone holds no device. */
  open(ctx: ReturnType<typeof noticeContext>, envelope: Uint8Array): Promise<Uint8Array | undefined>;
  show(spec: NoticeSpec): Promise<void>;
  showGeneric(kind: string, nid?: string): Promise<void>;
  /** Whether this notice id was drawn here already: a push the service sends again is not shown as new. */
  seen(nid: string): boolean;
  remember(nid: string): void;
  /** Tells the notification module the notice was dealt with, with nothing to draw. */
  settle(nid: string): void;
  now(): number;
}

/** The data the task is started with: the push message's own, none of it trusted. */
export interface NoticeTaskData {
  readonly kind?: unknown;
  readonly nid?: unknown;
  readonly notice?: unknown;
}

const KINDS = ["message", "card", "task"] as const;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function kindOf(value: unknown): (typeof KINDS)[number] {
  return KINDS.find((each) => each === value) ?? "message";
}

/** The spec the notification module draws from an opened notice. */
export function specOf(notice: Notice, nid: string, now: number): NoticeSpec {
  // An app's notice (`sylo.notify`) draws as a task's line: the app's name as the Hub's signed entry gives it, a colon and the title it chose, and the
  // body under that. Plain text, no link of its own: the spec has no member that could carry one, and, being drawn as a task's line, a tap opens the person's Tasks as a task's notice does.
  if (notice.kind === "app") {
    return {
      agent: notice.agent,
      at: now,
      nid,
      kind: "task",
      text: `${notice.from}: ${notice.title}${notice.body === undefined ? "" : `\n${notice.body}`}`,
      messages: [],
    };
  }
  const common = { agent: notice.agent, ...(notice.thread === undefined ? {} : { thread: notice.thread }), at: now, nid };
  if (notice.kind === "message") {
    return { ...common, kind: "message", messages: notice.items };
  }
  // A card's line is its title (what waits for the person), and its ask's id is the notification's own and what a tap marks.
  return {
    ...common,
    kind: notice.kind,
    text: notice.text,
    ...(notice.kind === "card" && notice.ask !== undefined ? { ask: notice.ask } : {}),
    // the coding session a card is about, which a tap opens (client protocol, change `notice_session`)
    ...(notice.kind === "card" && notice.session !== undefined ? { session: notice.session } : {}),
    messages: [],
  };
}

// The notice in an envelope, opened, parsed and in date; throws for anything else.
async function openedNotice(host: NoticeHost, nid: string, envelope: Uint8Array): Promise<Notice> {
  // Each scope a notice may be sealed under, in a fixed order and never one the envelope names: a wrong scope fails at the key lookup.
  let opened: Uint8Array | undefined;
  for (const scope of NOTICE_SCOPES) {
    opened = await host.open(noticeContext(nid, scope), envelope);
    if (opened !== undefined) {
      break;
    }
  }
  const parsed = opened === undefined ? undefined : noticeSchema.safeParse(JSON.parse(new TextDecoder().decode(opened)));
  if (parsed === undefined || !parsed.success) {
    throw new Error("notice didn't open");
  }
  // Sealed long before or after the phone's clock: a replay of an old notice, or a clock far off. Either way no words, the fixed ones.
  if (!noticeIsFresh(parsed.data, host.now())) {
    throw new Error("notice out of date");
  }
  return parsed.data;
}

/** Opens the notice a push carried and draws it; the fixed words for its kind when it can't be opened. Never throws. */
export async function openNotice(host: NoticeHost, data: NoticeTaskData): Promise<"shown" | "generic" | "seen" | "dropped"> {
  const kind = kindOf(data.kind);
  const nid = typeof data.nid === "string" && ID.test(data.nid) ? data.nid : undefined;
  // Whether someone is signed in here; a check that fails counts as no one, so a doubt never puts words in the shade.
  if (!(await host.signedIn().catch(() => false))) {
    if (nid !== undefined) {
      host.settle(nid);
    }
    return "dropped";
  }
  try {
    const envelope = typeof data.notice === "string" ? decodeBase64url(data.notice) : undefined;
    if (envelope === undefined || nid === undefined) {
      throw new Error("not a notice");
    }
    // The same notice twice (the push service sent it again, or someone replays one it carried): the first one is all the person hears.
    if (host.seen(nid)) {
      host.settle(nid);
      return "seen";
    }
    if (!host.previews()) {
      throw new Error("previews are off");
    }
    // Remembered before it is opened, so two copies that arrive together don't both get past the check above.
    host.remember(nid);
    const notice = await openedNotice(host, nid, envelope);
    // Opening took a while (a cold start, the keystore): the person may have signed out meanwhile, and their words must not land in the shade after.
    if (!(await host.signedIn().catch(() => false))) {
      host.settle(nid);
      return "dropped";
    }
    // The notification says when it was written, not when it arrived: one the push service held back doesn't pose as new.
    await host.show(specOf(notice, nid, Math.min(notice.at, host.now())));
    return "shown";
  } catch {
    await host.showGeneric(kind, nid).catch(() => undefined);
    return "generic";
  }
}
