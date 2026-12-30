// What a group's object decides beside a direct chat's (docs/specs/chats/v1.md, rules 38 to 53), apart from the object, as ./chat-rules.ts is: each function
// reads the chat through `ChatView`, changes nothing, and gives what to store or throws `Refused`. Who may sign which member entry, and every check of a signature,
// a hash, a line or a sealed thing's form, is the core's (`verify_group_log`, the crypto objects spec, rules 384 to 388): this file only compares what the core
// gave back with what the object keeps, and holds the bounds and the order of the refusals that are the object's own.
import type { ChatGroup, ChatLog, TapeMap, TapeValue } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_ALERT_BYTES, type ChatGroupSend, type ChatState, type ChatTaken, MAX_GROUP_BODY, MAX_GROUP_KEY_SET } from "@sylo/protocol/chat";
import {
  type AddedRun,
  type AdmittedMessage,
  type Asking,
  bytesIn,
  type CardNumber,
  type ChatCore,
  type ChatView,
  type CheckedLog,
  cardIn,
  cardNumber,
  checkCut,
  counted,
  DAY_BYTES,
  DAY_ENTRY_BYTES,
  DAY_RUNS,
  decoded,
  entryId,
  isNewest,
  type LogDraft,
  lineIn,
  logMoved,
  type Member,
  mapIn,
  type NewestSet,
  needsCard,
  newestCardAlone,
  nothing,
  numberIn,
  PERSON_BYTES,
  placeOf,
  type ReadEntry,
  Refused,
  sameBytes,
  sameLine,
  utcDay,
  wrongLine,
} from "./chat-rules.ts";
import type { KeptPass, Rung } from "./chat-store.ts";

/** Rule 52's numbers, and rule 39's clock. */
export const INVITE_MS = 2_592_000_000;
export const NOTE_WAIT_MS = 60_000;
export const ENTRY_CLOCK_MS = 600_000;
export const DAY_MEMBER_ENTRIES = 50;

/** Where the log leaves an account, as the object keeps it (rule 3): an invite that ended is `invited` still, and counted so by its time. */
export type Standing = "invited" | "member" | "left" | "removed" | "declined";

/** A member a key set leaves out, and the statement of theirs it names (rule 44), as the object keeps it. */
export interface OutLeft {
  readonly account: string;
  readonly n: number;
  readonly id: string;
}

/** A line note (rule 44): the statements whole, the last one's number, id and count of lock-outs, and each statement's, for the sets' `out`. */
export interface LineNote {
  readonly statements: readonly Uint8Array[];
  readonly n: number;
  readonly id: Uint8Array;
  readonly rotations: number;
  readonly index: readonly { readonly n: number; readonly id: string; readonly rotations: number }[];
}

/** What a group keeps of a member or invited account beside its row of `members` (rule 3). */
export interface GroupPerson {
  readonly account: string;
  readonly standing: Standing;
  /** The `seq` the chat had when its newest invite was stored: it is served no message at or before it (rule 42). */
  readonly inviteSeq: number;
  /** Its newest invite's `at`, from which the invite's 30 days count (rule 40), and who signed it. */
  readonly inviteAt?: number;
  /** Its newest invite's number in the log, which orders what its own object is told of it (rule 29). */
  readonly inviteN?: number;
  readonly invitedBy?: string;
  readonly note?: LineNote;
  /** When the wait for a line note began, and the count of lock-outs it waits for (rule 44). */
  readonly wait?: { readonly from: number; readonly rotations: number };
  /** Its own object said it can't read the statements: the wait is over (rule 44). */
  readonly noNote: boolean;
  /** The epoch that was newest when the gone mark was set (rule 46). */
  readonly goneEpoch?: number;
  /** The `seq` of the newest message that named it (rule 50). */
  readonly mentioned: number;
  readonly entryDay: number;
  readonly dayEntries: number;
}

/** A group's key set of an earlier epoch: whom it was sealed to, the entry it names and whom it left out (rule 45). */
export interface GroupSet {
  readonly epoch: number;
  readonly to: readonly string[];
  readonly log: number;
  readonly out: readonly OutLeft[];
}

/** What a group's decisions read beside the rest of `ChatView`. */
export interface GroupView {
  readonly people: Readonly<Record<string, GroupPerson>>;
  /** The number of the newest entry that makes a key set due (rule 45): an `invite`, `join`, `leave`, `rename`, or a `remove` of a member. */
  readonly changed: number;
  setAt(epoch: number): GroupSet | undefined;
  lacked(account: string, epoch: number): boolean;
  /** The line statements the card entries about an account carry, in their order. */
  statementsOf(account: string): readonly Uint8Array[];
}

/** Not a refusal yet: a `join` is stored only once the joiner's own object said it may be (rule 42), so that is asked first, and the step runs again. */
export class AskJoin extends Error {
  readonly account: string;

  constructor(account: string) {
    super("the joiner's own object is asked first");
    this.name = "AskJoin";
    this.account = account;
  }
}

/** Who asks a group, beside `Asking`: the pass, and whose `join` their own object let through. */
export interface GroupAsking extends Asking {
  readonly pass: KeptPass;
  readonly joined: ReadonlySet<string>;
}

const b64u = encodeBase64url;
const groupOf = (log: CheckedLog | undefined): ChatGroup | undefined => log?.log.group;

/** The accounts who are members by the log, gone ones among them. */
export function membersOf(log: CheckedLog | undefined): readonly string[] {
  return (groupOf(log)?.members ?? []).map(({ account }) => b64u(account));
}

const isGone = (view: ChatView, account: string): boolean => view.members.some((member) => member.account === account && member.gone);

/** The members who aren't gone (rule 46): those a key set is sealed to or leaves out, and who keep the group. */
export function liveMembers(view: ChatView, log: CheckedLog | undefined): readonly string[] {
  return membersOf(log).filter((account) => !isGone(view, account));
}

/** Rule 38: whether the log makes an account a member, or invited with an invite whose 30 days haven't passed by the object's clock (rule 40). */
export function standingOf(log: CheckedLog | undefined, account: string, now: number): "member" | "invited" | undefined {
  const group = groupOf(log);
  if (group?.members.some((member) => b64u(member.account) === account) === true) {
    return "member";
  }
  const invite = group?.invited.find((each) => b64u(each.account) === account);
  return invite !== undefined && now < invite.at + INVITE_MS ? "invited" : undefined;
}

/** The number from which an account's `missed` may hand it epochs: its newest invite, or for the maker, who was never invited, entry 2 (rule 45). */
function inviteOf(log: CheckedLog | undefined, account: string): number | undefined {
  const member = groupOf(log)?.members.find((each) => b64u(each.account) === account);
  return member === undefined ? undefined : (member.invite ?? 2);
}

const rowOf = (view: ChatView, account: string): Member | undefined => view.members.find((member) => member.account === account);
const personOf = (view: ChatView, account: string): GroupPerson | undefined => view.group?.people[account];

/** A note of this account that reaches the count of lock-outs its own object told (rule 44, steps 2 and 3). */
function noteReaches(view: ChatView, member: Member): boolean {
  const note = personOf(view, member.account)?.note;
  return note !== undefined && note.rotations >= member.line.rotations;
}

/** Rule 44's step 2 for a member: how long the group still waits for their line note, or nothing when it doesn't. */
export function noteWait(view: ChatView, log: CheckedLog | undefined, account: string, now: number): number | undefined {
  const member = rowOf(view, account);
  const person = personOf(view, account);
  if (member === undefined || member.gone || !needsCard(log, member) || noteReaches(view, member) || person?.noNote !== false || person.wait === undefined) {
    return undefined;
  }
  const left = person.wait.from + NOTE_WAIT_MS - now;
  // Further ahead than a whole wait is a clock that went back: it holds nobody.
  return left > 0 && left <= NOTE_WAIT_MS ? left : undefined;
}

/** Whether the group needs a line note of this member: they locked a device out, and no note in hand reaches the count told (rule 44, step 1). */
export function noteNeeded(view: ChatView, log: CheckedLog | undefined, account: string, now: number): boolean {
  const member = rowOf(view, account);
  return member !== undefined && !member.gone && standingOf(log, account, now) === "member" && needsCard(log, member) && !noteReaches(view, member);
}

/** The count of lock-outs of the statement an `out` names, from the account's note; nothing for one the note hasn't got. */
function outCount(view: ChatView, left: OutLeft): number | undefined {
  return personOf(view, left.account)?.note?.index.find(({ n, id }) => n === left.n && id === left.id)?.rotations;
}

/** A line note the object holds of this account whose count of lock-outs is above `rotations`, the count of a card of theirs (rule 44, step 3). */
function noteAbove(view: ChatView, account: string, rotations: number): boolean {
  return (personOf(view, account)?.note?.rotations ?? -1) > rotations;
}

/**
 * Rule 39's third check of a member entry: the signer waits for a note, or the object holds a note of theirs above their newest card in the log, whichever set is
 * newest, until their new card is in. A set that leaves them out on it is due then, and none sealed to that card is taken (`admitGroupSet`).
 */
function cardVoid(view: ChatView, log: CheckedLog | undefined, account: string, now: number): boolean {
  return noteWait(view, log, account, now) !== undefined || noteAbove(view, account, log?.people[account]?.card.rotations ?? 0);
}

/**
 * Rule 17 in a group (rule 44): what `account` is told. Their own missing card goes first, then their own pause; then `waiting` while the group waits for a member's
 * line note, with how long at the most. An account that isn't a member is told nothing.
 */
export function groupStateFor(
  view: ChatView,
  log: CheckedLog | undefined,
  account: string,
  now: number,
): { readonly state: ChatState; readonly waitMs?: number } {
  const own = rowOf(view, account);
  if (own === undefined || standingOf(log, account, now) !== "member") {
    return { state: null };
  }
  if (needsCard(log, own)) {
    return { state: "card_needed" };
  }
  if (own.paused) {
    return { state: "paused" };
  }
  const waits = liveMembers(view, log).flatMap((each) => {
    const left = each === account ? undefined : noteWait(view, log, each, now);
    return left === undefined ? [] : [left];
  });
  return waits.length === 0 ? { state: null } : { state: "waiting", waitMs: Math.max(...waits) };
}

/**
 * Rule 45: whether the next message must bring a key set, with the log as the entries beside it leave it. Rule 11's reasons, and: an entry that changed who is in,
 * or the name, came after the one the newest set names (`changed`); a member is to be left out on a note, or taken back; or a member is marked gone.
 */
export function groupSetDue(view: ChatView, log: CheckedLog | undefined, changed: number): boolean {
  const { set } = view;
  if (set === undefined || set.unopened || changed > (set.log ?? 0)) {
    return true;
  }
  if (set.to.some((card) => !isNewest(log, card.account, card) || isGone(view, card.account))) {
    return true;
  }
  const leftOut = set.to.some(({ account, rotations }) => noteAbove(view, account, rotations));
  const takenBack = (set.out ?? []).some((left) => (log?.people[left.account]?.card.rotations ?? -1) >= (outCount(view, left) ?? Number.MAX_SAFE_INTEGER));
  return leftOut || takenBack;
}

/** What a key set's body says of who made it, read with the core: a group's set can be past `decode_object`'s limit for `chat-keys`, which knows no chat (rule 386). */
function setSigner(core: ChatCore, set: Uint8Array): { readonly epoch: number; readonly by: CardNumber & { readonly account: string } } | undefined {
  const signed = core.decodeCbor(set, MAX_GROUP_KEY_SET);
  const body = signed.ok && isMap(signed.value) ? signed.value.body : undefined;
  const said = body instanceof Uint8Array ? core.decodeCbor(body, MAX_GROUP_KEY_SET) : undefined;
  const by = said?.ok === true && isMap(said.value) ? said.value.by : undefined;
  const epoch = said?.ok === true && isMap(said.value) ? said.value.epoch : undefined;
  if (!isMap(by) || typeof epoch !== "number" || !(by.account instanceof Uint8Array) || typeof by.rotations !== "number" || typeof by.n !== "number") {
    return undefined;
  }
  return { epoch, by: { account: b64u(by.account), rotations: by.rotations, n: by.n } };
}

function isMap(value: TapeValue | undefined): value is TapeMap {
  return typeof value === "object" && value !== null && !(value instanceof Uint8Array) && !Array.isArray(value);
}

/**
 * Rule 45 for a key set that a message or a `/log` body brings, as rule 11 orders its codes: another epoch, none due, one that is wrong, one the log overtook, and
 * then whom it names: `to` and `out` exactly the live members at its entry, each `out` on a statement of a note the object holds, and each `missed` an epoch that
 * account may be handed and had no box in (`bad_set`, `wrong_members`).
 */
export function admitGroupSet(core: ChatCore, view: ChatView, draft: LogDraft, set: Uint8Array, epoch: number, sender: string, changed: number): NewestSet {
  const signer = setTurn(core, view, draft, set, epoch, changed);
  const card = signer.by.account === sender ? cardIn(view, draft, sender, signer.by) : undefined;
  const checked = card === undefined ? undefined : core.checkChatKeySet({ chat: view.chat, epoch, set, card });
  if (checked === undefined || !checked.ok) {
    throw new Refused("bad_set");
  }
  const { log } = checked.set;
  const to = checked.set.to.map(({ account, rotations, n }) => ({ account: b64u(account), rotations, n }));
  if (!to.every((each) => cardIn(view, draft, each.account, each) !== undefined) || !sameBytes(entryId(view, draft, log.n), log.id)) {
    throw new Refused("bad_set");
  }
  if (log.n !== placeOf(draft.log).n || ![...to, signer.by].every((each) => isNewest(draft.log, each.account, each))) {
    throw new Refused("old_set");
  }
  // Rule 44, step 3: once a note of someone's is held, no set is taken that is sealed to their card from before it.
  if (to.some(({ account, rotations }) => noteAbove(view, account, rotations))) {
    throw new Refused("old_set");
  }
  const out = (checked.set.out ?? []).map(({ account, n, id }) => ({ account: b64u(account), n, id: b64u(id) }));
  const missed = (checked.set.missed ?? []).map(({ account, epoch: of }) => ({ account: b64u(account), epoch: of }));
  if (!namesTheMembers(view, draft.log, to, out, missed)) {
    throw new Refused("bad_set", { detail: "wrong_members" });
  }
  return { epoch, maker: sender, to, unopened: false, log: log.n, out };
}

/** Rule 11's first codes for a group's set: its signer read and its epoch the message's (`bad_set`), not one taken already (`old_set`), and one that is due. */
function setTurn(core: ChatCore, view: ChatView, draft: LogDraft, set: Uint8Array, epoch: number, changed: number): NonNullable<ReturnType<typeof setSigner>> {
  const signer = setSigner(core, set);
  if (signer === undefined || signer.epoch !== epoch) {
    throw new Refused("bad_set");
  }
  const newest = view.set?.epoch ?? 0;
  if (epoch <= newest) {
    throw new Refused("old_set");
  }
  if (epoch !== newest + 1 || !groupSetDue(view, draft.log, changed)) {
    throw new Refused("not_due");
  }
  return signer;
}

/** Rule 45's three checks of whom a set names, against the log at the entry it names, which is the newest. */
function namesTheMembers(
  view: ChatView,
  log: CheckedLog | undefined,
  to: readonly { readonly account: string }[],
  out: readonly OutLeft[],
  missed: readonly { readonly account: string; readonly epoch: number }[],
): boolean {
  const live = liveMembers(view, log);
  const named = [...to.map(({ account }) => account), ...out.map(({ account }) => account)];
  if (named.length !== live.length || new Set(named).size !== named.length || !live.every((account) => named.includes(account))) {
    return false;
  }
  const outOk = out.every((left) => (outCount(view, left) ?? -1) > (log?.people[left.account]?.card.rotations ?? Number.MAX_SAFE_INTEGER));
  const missedOk = missed.every(({ account, epoch }) => {
    const earlier = view.group?.setAt(epoch);
    const from = inviteOf(log, account);
    return to.some((each) => each.account === account) && earlier !== undefined && from !== undefined && earlier.log >= from && !earlier.to.includes(account);
  });
  return outOk && missedOk;
}

/** One member entry as the core decodes it: its kind, its signer, whom it is about, its time, and its `epoch` where it has one. */
interface MemberEntry extends ReadEntry {
  readonly kind: string;
  readonly by: string;
  readonly of: string;
  readonly at: number;
  readonly n: number;
}

/** A body's parts in their order: a card entry or a whole run of them, or one member entry. */
type Part = { readonly cards: readonly ReadEntry[] } | { readonly member: MemberEntry };

function readParts(core: ChatCore, entries: readonly Uint8Array[]): readonly Part[] {
  const parts: Part[] = [];
  let run: ReadEntry[] | undefined;
  for (const entry of entries) {
    const card = decoded(core, "chat-card", entry);
    if ("object" in card) {
      run ??= [];
      run.push({ entry, ...card });
      if (card.object.more !== true) {
        parts.push({ cards: run });
        run = undefined;
      }
      continue;
    }
    // A member entry inside a run of `more` breaks it: the core refuses it so, and here it is a body out of form.
    const member = decoded(core, "chat-member", entry);
    if (run !== undefined) {
      throw new Refused("invalid_request");
    }
    if ("code" in member) {
      throw new Refused("bad_entry", { detail: member.code });
    }
    const { object } = member;
    const by = mapIn(object, "by");
    parts.push({
      member: {
        entry,
        ...member,
        kind: typeof object.kind === "string" ? object.kind : "",
        by: b64u(bytesIn(by, "account")),
        of: b64u(bytesIn(object, "of")),
        at: numberIn(object, "at"),
        n: numberIn(object, "n"),
      },
    });
  }
  if (run !== undefined) {
    parts.push({ cards: run });
  }
  return parts;
}

const kindsOf = (parts: readonly Part[]): string => parts.map((part) => ("cards" in part ? "cards" : part.member.kind)).join(" ");

/** Whether a `remove` takes out an invited account that hadn't joined, by the log before it: that one comes alone, with no set (rule 39). */
function removesInvited(log: CheckedLog | undefined, entry: MemberEntry): boolean {
  return groupOf(log)?.invited.some((each) => b64u(each.account) === entry.of) === true;
}

/** Whether a body's member entries are all about one account. */
function sameOf(parts: readonly Part[]): boolean {
  const about = new Set(parts.flatMap((part) => ("member" in part ? [part.member.of] : [])));
  if (about.size !== 1) {
    throw new Refused("invalid_request");
  }
  return true;
}

/**
 * Rule 39: the bodies a group's `/log` takes, whole, and whether each brings a key set. Anything else is `invalid_request`. That the entries are signed by whom the
 * kind asks is the core's, at each step.
 */
function setWanted(parts: readonly Part[], log: CheckedLog | undefined): boolean {
  const kinds = kindsOf(parts);
  const [first] = parts;
  switch (kinds) {
    case "cards":
    case "decline":
    case "leave":
    case "admin":
    case "name":
    case "invite":
    case "invite cards":
    case "join":
    case "join cards":
    case "admin leave":
      // a `join` alone is one entry, which a body may hold (rule 39): the joiner's own card entry is due only where their newest card here came `brought`,
      // and another of the card their own entry has is `entry_broken` (the crypto objects spec, rule 381), as for someone who left and is invited again
      return false;
    case "cards make":
    case "rename":
      return true;
    case "remove":
      return first !== undefined && "member" in first && !removesInvited(log, first.member);
    case "remove invite cards":
      // Someone whose line started over, taken out and invited again on the new line in one act (rule 39, the fourth check): the same person.
      return first !== undefined && "member" in first && sameOf(parts) && !removesInvited(log, first.member);
    default:
      throw new Refused("invalid_request");
  }
}

/** What a group's `/log` body stores: the entries, its key set, where its people stand after it, and whose passes end. */
export interface GroupDraft {
  readonly draft: LogDraft;
  readonly set: NewestSet | undefined;
  readonly stands: readonly {
    readonly account: string;
    readonly standing: Standing;
    readonly invite?: { readonly n: number; readonly at: number; readonly by: string };
  }[];
  readonly ends: readonly string[];
  /** The newest entry that makes a set due, of the body's (rule 45). */
  readonly changed: number;
  /** The pass's account's member entries that day, and its counts of rule 33, when it signed any. */
  readonly counted?: {
    readonly entries: { readonly day: number; readonly count: number };
    readonly counts: Pick<Member, "bytes" | "day" | "dayMessages" | "dayBytes">;
  };
}

/** The kinds a reading pass, or an invited one, may sign (rule 38): a person can always go. */
const ANY_PASS: readonly string[] = Object.freeze(["leave", "decline"]);
const INVITED_PASS: readonly string[] = Object.freeze(["decline", "join"]);
const CHANGES_WHO: readonly string[] = Object.freeze(["invite", "join", "leave", "rename", "make"]);

/** Rule 38's limits on what a pass puts: an invited one its own `decline`, `join` and card entries; a reading one card entries, `leave` and `decline`. */
function mayPut(pass: KeptPass, parts: readonly Part[]): void {
  for (const part of parts) {
    if ("cards" in part) {
      const brought = part.cards.at(-1)?.object.step === "brought";
      if (brought && pass.invited) {
        throw new Refused("not_member");
      }
      continue;
    }
    const { kind } = part.member;
    if (pass.invited && !INVITED_PASS.includes(kind)) {
      throw new Refused("not_member");
    }
    if (pass.kind !== "send" && !ANY_PASS.includes(kind)) {
      throw new Refused("read_only");
    }
  }
}

/** Who signs a run of card entries: its person for an `own` one, the bringer, its `by`, for a `brought` one. */
function cardSigner(last: ReadEntry): string {
  return b64u(last.object.step === "brought" ? bytesIn(mapIn(last.object, "by"), "account") : bytesIn(last.object, "of"));
}

/**
 * The core's check of a group's body, and rule 13's step 3 for it. The core checks the whole body by the log alone: the group's own rules, whose codes are
 * `bad_entry`'s (rule 39), `contact_mismatch` for an `own` entry that begins a new line among them. In a group every line in the log is one an invite named, or the
 * maker's from its first statement (the crypto objects spec, rule 385), so the core needs no line of the object's to check a card entry. Then each card entry's
 * account's line in the log must end exactly at the statement its own object told, as in a direct chat; when it doesn't, that own object is asked again first.
 */
function checkBody(core: ChatCore, view: ChatView, parts: readonly Part[], asking: GroupAsking): ChatLog {
  const entries = parts.flatMap((part) => ("cards" in part ? part.cards.map(({ entry }) => entry) : [part.member.entry]));
  const checked = core.verifyGroupLog({ chat: view.chat, entries, from: view.log?.log ?? null, first: [] });
  if (!checked.ok) {
    throw new Refused("bad_entry", { detail: checked.code });
  }
  const runs = parts.flatMap((part) => ("cards" in part ? [part.cards] : []));
  const about = new Map(runs.map((run) => [b64u(bytesIn(run.at(-1)?.object ?? {}, "of")), run.at(-1)?.object.step === "brought"]));
  for (const [account, brought] of about) {
    const member = rowOf(view, account);
    const read = lineIn(core, checked.log, decodeBase64url(account) ?? nothing());
    if (member === undefined || !member.answered || read === undefined || !sameLine(read.line, member.line)) {
      throw wrongLine(account, brought, asking);
    }
  }
  return checked.log;
}

/**
 * How a member entry is kept in the log's table, as a run of one of its own: under its signer's account with a mark no card entry's account has, so no count or
 * read of card entries meets it, and with a card number no card has, so a page of the log ends a run at it as at a card.
 */
const memberRow = (signer: string): string => `m:${signer}`;
const memberCard = (): AddedRun["card"] => ({ rotations: 0, n: -1, bytes: new Uint8Array() });

/**
 * Rule 13's steps 4 and 5 for each run of card entries in a group's body: the cut, and the day's bound of each identity key's entries. Gives every entry to store in
 * its order, a member entry as a run of one.
 */
function admitRuns(core: ChatCore, view: ChatView, parts: readonly Part[], log: ChatLog, now: number): LogDraft {
  const runs: AddedRun[] = [];
  let people = view.log?.people ?? {};
  for (const part of parts) {
    if ("member" in part) {
      const { member } = part;
      runs.push({ account: memberRow(member.by), card: memberCard(), entries: [{ n: member.n, id: member.id, entry: member.entry }] });
      continue;
    }
    const last = part.cards.at(-1);
    if (last === undefined) {
      continue;
    }
    const account = b64u(bytesIn(last.object, "of"));
    const card = { ...cardNumber(core, bytesIn(last.object, "card")), bytes: bytesIn(last.object, "card") };
    checkCut(view, { account }, card, mapIn(last.object, "cut"), last.object.step === "brought");
    const beside = runs.filter((each) => each.account === account && each.card.rotations === card.rotations);
    const stored = view.entriesOn(account, card.rotations, utcDay(now));
    const size = [...beside.flatMap(({ entries }) => entries), ...part.cards].reduce((sum, { entry }) => sum + entry.length, stored.bytes);
    if (stored.runs + beside.length >= DAY_RUNS || size > DAY_ENTRY_BYTES) {
      throw new Refused("day_full");
    }
    runs.push({ account, card, entries: part.cards.map(({ entry, object, id }) => ({ n: numberIn(object, "n"), id, entry })) });
    people = { ...people, [account]: { card } };
  }
  return { log: { log: { ...log, accounts: log.accounts.map(newestCardAlone) }, people }, runs };
}

/** Rule 13's step 1: a body's first entry is the log's next. What follows inside it is the core's to hold to its order. */
function checkNext(view: ChatView, parts: readonly Part[]): void {
  const [opens] = parts;
  const head = opens !== undefined && "cards" in opens ? opens.cards[0]?.object : opens?.member.object;
  const newest = placeOf(view.log);
  if (head === undefined || numberIn(head, "n") !== newest.n + 1 || !sameBytes(bytesIn(head, "prev"), newest.id)) {
    throw logMoved(view);
  }
}

/** Whose each part of a body is: an `own` card entry the pass's account's, a `brought` one and each member entry signed by it (`wrong_account`). */
function checkSigners(parts: readonly Part[], account: string): void {
  for (const part of parts) {
    const last = "cards" in part ? part.cards.at(-1) : undefined;
    const signer = "cards" in part ? last && cardSigner(last) : part.member.by;
    if (signer !== account) {
      throw new Refused("bad_entry", { detail: "wrong_account" });
    }
  }
}

/** Rule 39's checks of a member entry that are the object's own, after the core's, in their order. The closed mark is `checkClosed`'s, before the core's. */
function admitMember(view: ChatView, entry: MemberEntry, now: number): void {
  // 1. Its time, by the object's clock, so the 30 days of an invite count alike everywhere.
  if (Math.abs(entry.at - now) > ENTRY_CLOCK_MS) {
    throw new Refused("bad_entry", { detail: "wrong_time", at: now });
  }
  // 2. The epoch an invite's join key, or a name, is drawn from: the newest set's.
  if ((entry.kind === "invite" || entry.kind === "name") && entry.object.epoch !== view.set?.epoch) {
    throw new Refused("bad_entry", { detail: "old_set" });
  }
  // 3. A signer who waits for a note, or was left out on one, signs nothing but `leave` until their new card is in.
  if (entry.kind !== "leave" && cardVoid(view, view.log, entry.by, now)) {
    throw new Refused("bad_entry", { detail: "card_void" });
  }
  // (4. An `own` card entry that begins a new line is the core's to refuse, as `contact_mismatch`, in `checkBody`.)
}

/** The closed mark (rule 46): no member entry is taken but `leave`, `decline` and a `remove` of an invited account, so no invite is left open. */
function checkClosed(view: ChatView, parts: readonly Part[]): void {
  for (const part of parts) {
    if (view.closed && "member" in part && !(ANY_PASS.includes(part.member.kind) || (part.member.kind === "remove" && removesInvited(view.log, part.member)))) {
      throw new Refused("closed");
    }
  }
}

/** Rule 52 and rule 33's bytes for the pass's account's member entries in this body. */
function countMembers(view: ChatView, signer: string, entries: readonly MemberEntry[], now: number): GroupDraft["counted"] {
  if (entries.length === 0) {
    return undefined;
  }
  const day = utcDay(now);
  const person = personOf(view, signer);
  const before = person?.entryDay === day ? person.dayEntries : 0;
  if (before + entries.length > DAY_MEMBER_ENTRIES) {
    throw new Refused("day_full");
  }
  const member = rowOf(view, signer);
  const size = entries.reduce((sum, { entry }) => sum + entry.length, 0);
  const [messages, bytes] = member?.day === day ? [member.dayMessages, member.dayBytes] : [0, 0];
  if (bytes + size > DAY_BYTES) {
    throw new Refused("day_full");
  }
  if ((member?.bytes ?? 0) + size > PERSON_BYTES) {
    throw new Refused("chat_full");
  }
  return {
    entries: { day, count: before + entries.length },
    counts: { bytes: (member?.bytes ?? 0) + size, day, dayMessages: messages, dayBytes: bytes + size },
  };
}

/** The size a `/log` body may have in a group (rule 52): one with a run of `more` has rule 37's beside. */
export function groupLogLimit(core: ChatCore, entries: readonly Uint8Array[]): number {
  const runs = entries.some((entry) => {
    const card = decoded(core, "chat-card", entry);
    return "object" in card && card.object.more === true;
  });
  return runs ? Number.MAX_SAFE_INTEGER : MAX_GROUP_BODY;
}

export function admitGroupEntries(
  core: ChatCore,
  view: ChatView,
  body: { readonly entries: readonly Uint8Array[]; readonly set?: Uint8Array | undefined },
  asking: GroupAsking,
): GroupDraft {
  const parts = readParts(core, body.entries);
  const wanted = setWanted(parts, view.log);
  if (wanted !== (body.set !== undefined)) {
    throw new Refused("invalid_request");
  }
  mayPut(asking.pass, parts);
  checkNext(view, parts);
  checkClosed(view, parts);
  checkSigners(parts, asking.by);
  const log = checkBody(core, view, parts, asking);
  const members = parts.flatMap((part) => ("member" in part ? [part.member] : []));
  for (const member of members) {
    admitMember(view, member, asking.now);
  }
  const draft = admitRuns(core, view, parts, log, asking.now);
  const changes = members.filter((member) => CHANGES_WHO.includes(member.kind) || (member.kind === "remove" && !removesInvited(view.log, member)));
  const changed = Math.max(view.group?.changed ?? 0, ...changes.map(({ n }) => n));
  const counts = countMembers(view, asking.by, members, asking.now);
  const set = body.set === undefined ? undefined : admitGroupSet(core, view, draft, body.set, (view.set?.epoch ?? 0) + 1, asking.by, changed);
  if (members.some((member) => member.kind === "join") && !asking.joined.has(asking.by)) {
    throw new AskJoin(asking.by);
  }
  const stands = members.flatMap((member) => {
    const stand = standOf(member);
    return stand === undefined ? [] : [stand];
  });
  const ends = members.filter(({ kind }) => kind === "leave" || kind === "decline" || kind === "remove").map(({ of }) => of);
  return { draft, set, stands, ends, changed, ...(counts === undefined ? {} : { counted: counts }) };
}

/** Where a member entry leaves the person it is about (rules 29 and 40); nothing for an `admin`, a `rename` or a `name`. */
function standOf(entry: MemberEntry): GroupDraft["stands"][number] | undefined {
  switch (entry.kind) {
    case "make":
    case "join":
      return { account: entry.of, standing: "member" };
    case "invite":
      return { account: entry.of, standing: "invited", invite: { n: entry.n, at: entry.at, by: entry.by } };
    case "decline":
      return { account: entry.of, standing: "declined" };
    case "leave":
      return { account: entry.of, standing: "left" };
    case "remove":
      return { account: entry.of, standing: "removed" };
    default:
      return undefined;
  }
}

/** The card entries a group's message carries (rule 9): card entries alone, each run as rule 13 has it, put by the sender. */
function admitSendCards(core: ChatCore, view: ChatView, entries: readonly Uint8Array[], asking: GroupAsking): LogDraft {
  if (entries.length === 0) {
    return { log: view.log, runs: [] };
  }
  const parts = readParts(core, entries);
  if (parts.some((part) => !("cards" in part))) {
    throw new Refused("invalid_request");
  }
  checkNext(view, parts);
  checkSigners(parts, asking.by);
  return admitRuns(core, view, parts, checkBody(core, view, parts, asking), asking.now);
}

/** An alert of exactly `CHAT_ALERT_BYTES` of one receiver's part and the body (the crypto objects spec, rule 382), or nothing when no pad brings it there. */
export function alertOf(core: ChatCore, part: Uint8Array, body: Uint8Array): Uint8Array | undefined {
  const of = (pad: number): Uint8Array | undefined => {
    const encoded = core.encodeCbor({ v: 1, part, body, pad: new Uint8Array(pad) });
    return encoded.ok ? encoded.bytes : undefined;
  };
  const bare = of(0);
  const room = bare === undefined ? -1 : CHAT_ALERT_BYTES - bare.length;
  // The pad's head grows by a byte at 24 bytes and by another at 256.
  for (let pad = Math.max(0, room - 2); room >= 0 && pad <= room; pad += 1) {
    const whole = of(pad);
    if (whole?.length === CHAT_ALERT_BYTES) {
      return whole;
    }
  }
  return undefined;
}

/** In increasing order of their bytes, none twice: the order rule 388 asks of `mentions`. */
function inOrder(accounts: readonly Uint8Array[]): boolean {
  return accounts.every((account, at) => {
    const before = accounts[at - 1];
    if (before === undefined) {
      return true;
    }
    const differs = account.findIndex((byte, index) => byte !== before[index]);
    return differs !== -1 && (account[differs] ?? 0) > (before[differs] ?? 0);
  });
}

/** What a group's message that is taken stores, beside a direct chat's: each receiver's bell. */
export interface AdmittedGroupMessage extends AdmittedMessage {
  readonly rung: readonly Rung[];
}

/**
 * Rule 50 for a send: `mentions` are members but the sender, in order; the alert has a part for each account of its set's `to` but the sender, each of which makes
 * an alert of its size. Each member but the sender who isn't gone is rung, with their alert where they have one.
 */
function ringsFor(
  core: ChatCore,
  view: ChatView,
  log: CheckedLog | undefined,
  send: ChatGroupSend,
  set: NewestSet | undefined,
  sender: string,
): readonly Rung[] {
  const members = liveMembers(view, log);
  const mentions = send.mentions ?? [];
  const named = mentions.map((account) => b64u(account));
  if (!inOrder(mentions) || named.some((account) => account === sender || !members.includes(account))) {
    throw new Refused("invalid_request");
  }
  const receivers = (set?.to ?? []).map(({ account }) => account).filter((account) => account !== sender);
  const parts = send.alert.parts.map(({ account, part }) => ({ account: b64u(account), part }));
  if (parts.length !== receivers.length || !receivers.every((account) => parts.filter((each) => each.account === account).length === 1)) {
    throw new Refused("invalid_request");
  }
  const alerts = new Map(
    parts.map(({ account, part }) => {
      const alert = alertOf(core, part, send.alert.body);
      if (alert === undefined) {
        throw new Refused("invalid_request");
      }
      return [account, alert] as const;
    }),
  );
  return members.filter((account) => account !== sender).map((account) => ({ account, alert: alerts.get(account), mentioned: named.includes(account) }));
}

/** Rule 9's step 6 in a group: the log entry, the card and the epoch a message names, and the key set it brings, held to rule 45. */
function admitGroupKeys(core: ChatCore, view: ChatView, draft: LogDraft, send: ChatGroupSend, sender: string): NewestSet | undefined {
  if (send.log > placeOf(draft.log).n) {
    throw new Refused("invalid_request");
  }
  if (!isNewest(draft.log, sender, send.card)) {
    throw new Refused("old_card");
  }
  const changed = view.group?.changed ?? 0;
  const set = send.set === undefined ? undefined : admitGroupSet(core, view, draft, send.set, send.epoch, sender, changed);
  if (set === undefined && (groupSetDue(view, draft.log, changed) || send.epoch !== view.set?.epoch)) {
    throw new Refused("old_set");
  }
  return set;
}

/**
 * Rule 9's steps 2 to 8 in a group: nobody is refused for another's gone mark (rule 46), step 5 is rule 44's, and step 6 checks a set as rule 45 says. `hash` is the
 * SHA-256 of the envelope. An id that is known has the answer it got the first time.
 */
export function admitGroupSend(
  core: ChatCore,
  view: ChatView,
  send: ChatGroupSend,
  hash: Uint8Array,
  asking: GroupAsking,
): { readonly taken: ChatTaken } | AdmittedGroupMessage {
  const { by: sender, now } = asking;
  const taken = view.taken(b64u(send.id));
  if (taken !== undefined) {
    return { taken };
  }
  // A pass ends with its account's leave or removal; the log is held to the same here all the same.
  if (standingOf(view.log, sender, now) !== "member") {
    throw new Refused("not_member");
  }
  if (view.closed) {
    throw new Refused("closed");
  }
  const draft = admitSendCards(core, view, send.entries ?? [], asking);
  const { state, waitMs } = groupStateFor(view, draft.log, sender, now);
  if (state !== null) {
    throw new Refused(state, {}, waitMs);
  }
  const set = admitGroupKeys(core, view, draft, send, sender);
  const rung = ringsFor(core, view, draft.log, send, set ?? view.set, sender);
  const before = view.newestOf(sender);
  if (send.count !== (before?.count ?? 0) + 1) {
    throw new Refused("out_of_step", { count: before?.count ?? 0, hash: b64u(before?.hash ?? nothing()) });
  }
  const member = rowOf(view, sender);
  if (member === undefined) {
    throw new Error("a pass for someone the chat has no row of");
  }
  const counts = counted(view, member, send.envelope.length + (send.set?.length ?? 0), now);
  const seq = view.newest.seq + 1;
  const run = core.chatRun({ chat: view.chat, before: view.newest.run, seq, hash });
  if (!run.ok) {
    throw new Error(`the core refused a running hash: ${run.code}`);
  }
  return { draft, set, place: { seq, run: run.run }, counts, rung };
}

/**
 * Rule 45's `unopened` in a group. With `set`, rule 11's word that the newest set didn't open, which counts once and never from its maker. Without, an epoch whose
 * secret the account lacks: one whose set names an entry at or after its newest invite, once for each epoch, and none while the newest set leaves the account
 * out (`not_due` otherwise). Gives what to store, or nothing.
 */
export function groupUnopened(
  view: ChatView,
  body: { readonly epoch: number; readonly set?: true | undefined },
  account: string,
): "set" | "lacked" | undefined {
  const { epoch } = body;
  if (body.set === true) {
    const { set } = view;
    const sealedTo = set?.to.some((card) => card.account === account) === true;
    return set !== undefined && set.epoch === epoch && set.maker !== account && sealedTo && !set.unopened ? "set" : undefined;
  }
  const earlier = view.group?.setAt(epoch);
  const from = inviteOf(view.log, account);
  if (earlier === undefined || from === undefined || earlier.log < from || view.group?.lacked(account, epoch) === true) {
    throw new Refused("not_due");
  }
  // while the newest set leaves the account out (rule 44) no set can hand them an epoch (`missed` is for those in `to`): a word said then isn't spent, or the
  // one word they have for that epoch, the one they were out of among them, would be gone before anyone could answer it. Once a set takes them back it counts
  if ((view.set?.out ?? []).some((each) => each.account === account)) {
    throw new Refused("not_due");
  }
  return "lacked";
}

/** The last statement the card entries about an account carry, by its number and id: where its line note goes on from (rule 44). */
export function lastCarried(core: ChatCore, log: CheckedLog | undefined, account: string): { readonly n: number; readonly id: Uint8Array } | undefined {
  const person = log?.log.accounts.find((each) => b64u(each.account) === account);
  const read = person === undefined ? undefined : decoded(core, "peer-line", person.last);
  return read === undefined || "code" in read ? undefined : { n: numberIn(read.object, "n"), id: read.id };
}

/**
 * Rule 44, step 1: a line note's statements, held to the account's line as its card entries carry it from statement 0 (`verify_person`, the walk alone), going on
 * from the last statement there and ending at the statement its own object told, with a count of lock-outs above its newest card's. Nothing for one that doesn't:
 * it is dropped, and asked for again.
 */
export function checkNote(
  core: ChatCore,
  view: ChatView,
  log: CheckedLog | undefined,
  account: string,
  statements: readonly Uint8Array[],
): LineNote | undefined {
  const member = rowOf(view, account);
  const told = member?.line.tip;
  const contact = decodeBase64url(account);
  const person = log?.log.accounts.find((each) => b64u(each.account) === account);
  const first = person?.lines.at(-1)?.ids.slice(0, 32);
  const carried = view.group?.statementsOf(account) ?? [];
  // The statements of the line the account has now in the log: from its newest statement 0 on.
  const from = carried.findLastIndex((statement) => {
    const read = decoded(core, "peer-line", statement);
    return "object" in read && numberIn(read.object, "n") === 0;
  });
  const [zero, ...line] = from === -1 ? [] : carried.slice(from);
  if (told === undefined || contact === undefined || first === undefined || zero === undefined || statements.length === 0) {
    return undefined;
  }
  const walked = core.verifyPerson({ contact, first: zero, line: [...line, ...statements], pin: null, firstId: first, handoffs: true });
  if (
    !walked.ok ||
    walked.moved ||
    walked.n !== told.n ||
    !sameBytes(walked.line, told.id) ||
    walked.rotations <= (log?.people[account]?.card.rotations ?? 0)
  ) {
    return undefined;
  }
  const index = statements.map((statement) => {
    const read = decoded(core, "peer-line", statement);
    if ("code" in read) {
      throw new Error("a statement the core walked doesn't decode");
    }
    return { n: numberIn(read.object, "n"), id: b64u(read.id), rotations: numberIn(read.object, "rotations") };
  });
  return { statements, n: walked.n, id: walked.line, rotations: walked.rotations, index };
}
