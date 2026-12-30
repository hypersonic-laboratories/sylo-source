// What each of the person's own acts in a group signs (the chats spec, rules 39 to 48; the crypto objects spec, rules 384 to 387): the bodies of rule 39, each
// whole, at the log's newest entry and by the object's clock. Nothing here sends: ./open-group.ts sends a step as it was signed until the object answers, and
// signs it again only where the log moved without it. A step is signed only once this device checked the log up to the entry before it. The core signs by
// promise: a step is signed from facts read once before it, so what changes meanwhile only makes the object refuse it, and it is signed anew.
import type { ChatGroup, ChatLog, GroupName, GroupNames } from "@sylo/crypto";
import type { TalkGroupSeals, TalkSecretsOpen } from "../device/phone-chats.ts";
import { nothing, sameBytes } from "./bytes.ts";
import type { GroupHead, GroupStep, KeptName, SignedStep } from "./group-kept.ts";
import {
  adminsOf,
  b64,
  type GroupCard,
  type GroupCore,
  type MemberEntry,
  MOST_IN_GROUP,
  newestCardOf,
  nextAdmin,
  peopleIn,
  readMember,
  standingIn,
} from "./group-log.ts";
import { goneFor, nextSet, type SetFacts } from "./group-sets.ts";

/** The talk record that signs and seals here, with a group's calls, and the account's newest card it signs under. */
export interface GroupSigner {
  readonly talk: Pick<TalkSecretsOpen, "makeCardEntries"> & TalkGroupSeals;
  readonly newest: Uint8Array;
}

/** A contact as this device holds them, for an invite (rule 40): the first id of their line as the pin has it, their line from statement 0, and their card. */
export interface InvitedContact {
  readonly first: Uint8Array;
  readonly line: readonly Uint8Array[];
  readonly card: Uint8Array;
}

/** What a step is signed by. */
export interface StepFacts {
  readonly core: Pick<GroupCore, "decodeObject">;
  readonly chat: string;
  readonly me: Uint8Array;
  readonly head: GroupHead;
  readonly entries: readonly Uint8Array[];
  readonly members: readonly MemberEntry[];
  readonly cards: readonly GroupCard[];
  /** The object's clock now, as this device works it out. */
  readonly at: number;
  /** The account's own line, whole, as its chain bears it out. */
  readonly ownLine: readonly Uint8Array[];
  readonly signer: GroupSigner;
  /** The card of this device's own record, and of each key set the next set may hand on. */
  readonly sets: Omit<SetFacts, "group">;
  /** A contact to invite, read afresh; undefined while it can't be read, and `none` for someone who is no contact or can't get messages yet. */
  readonly contact?: InvitedContact | "none";
}

/** A step signed, or why it can't be: `waits` for something still to come (the log, a set, a contact's card), or the word it fails with for good. */
export type Signed = { readonly signed: SignedStep } | { readonly waits: string } | { readonly failed: string } | { readonly none: true };

const ZERO_CUT = { seq: 0, run: nothing() };
/** What a join waits for when the person's newest card isn't the one the log has of them: a card step of its own, before it. */
export const CARD_FIRST = "card_first";

function idOf(core: Pick<GroupCore, "decodeObject">, entry: Uint8Array): Uint8Array {
  const member = readMember(core, entry);
  if (member !== undefined && typeof member !== "string") {
    return member.id;
  }
  const card = core.decodeObject("chat-card", entry);
  if (!card.ok) {
    throw new TypeError("the core made an entry that doesn't decode");
  }
  return card.id;
}

/** The place after `entries` signed after `log`, for the next entry of the same body. */
function nextPlace(core: Pick<GroupCore, "decodeObject">, log: { readonly n: number; readonly id: Uint8Array }, entries: readonly Uint8Array[]) {
  const last = entries.at(-1);
  return last === undefined ? log : { n: log.n + entries.length, id: idOf(core, last) };
}

/** The newest `make` or `rename` before entry `n`: the group's name the invite's box carries, and a set's names (rule 387). */
export function namedBefore(members: readonly MemberEntry[], n: number): MemberEntry | undefined {
  return members.findLast((entry) => entry.n < n && (entry.kind === "make" || entry.kind === "rename"));
}

/** The names a set carries now (rule 387): the group's, and each member's in `to` whose name this device holds for their newest `make`, `join` or `name`. */
export function namesFor(head: GroupHead, group: ChatGroup, to: readonly Uint8Array[], rename?: GroupName): GroupNames | undefined {
  const name = rename ?? head.name;
  if (name === undefined || (rename === undefined && name.n !== group.named.n)) {
    return;
  }
  const people = group.members.flatMap(({ account, name: hashed }) => {
    const kept = head.names.find((each) => sameBytes(each.account, account) && each.n === hashed.n);
    return kept !== undefined && to.some((each) => sameBytes(each, account)) ? [{ account, name: kept.name, salt: kept.salt, n: kept.n }] : [];
  });
  return { name: name.name, salt: name.salt, n: name.n, people };
}

/** The next key set, after `log` and by who is in `group` (rule 45): the admin's own in a `remove` or a `rename`, the sender's for a message. */
export async function makeSet(
  facts: StepFacts,
  log: ChatLog | { readonly n: number; readonly id: Uint8Array },
  group: ChatGroup,
  rename?: GroupName,
): Promise<Signed | { readonly set: Uint8Array; readonly epoch: number }> {
  const epoch = Math.max(0, ...facts.sets.epochs.map((each) => each.epoch)) + 1;
  const next = nextSet(facts.me, { ...facts.sets, group }, epoch);
  if (next === undefined) {
    return { waits: "card" };
  }
  const to = [facts.me, ...next.to.map(({ account }) => account)];
  const names = namesFor(facts.head, group, to, rename);
  if (names === undefined) {
    return { waits: "names" };
  }
  const made = await facts.signer.talk.makeGroupKeySet({
    newest: facts.signer.newest,
    chat: facts.chat,
    epoch,
    others: next.to.map(({ card }) => card),
    log: { n: log.n, id: log.id },
    at: facts.at,
    group: { out: next.out, missed: next.missed, names },
  });
  return made.ok ? { set: made.set, epoch } : { failed: made.code };
}

/** The account's own card entries, after `log`, for the line its entries carry: none when it already has its newest card there (rule 18). */
async function ownCard(
  facts: StepFacts,
  log: { readonly n: number; readonly id: Uint8Array },
  carried: readonly Uint8Array[],
  cut = ZERO_CUT,
): Promise<Signed | { readonly entries: readonly Uint8Array[] }> {
  const { ownLine, signer, chat, at } = facts;
  if (carried.length > 0 && ownLine[0] !== undefined && !sameBytes(carried[0] as Uint8Array, ownLine[0])) {
    // a line that started over is never begun in a group: an admin takes the person out and invites them anew (rule 39, check 4)
    return { failed: "line_started_over" };
  }
  const made = await signer.talk.makeCardEntries({ newest: signer.newest, chat, log, brings: null, line: ownLine.slice(carried.length), cut, at });
  return made.ok ? { entries: made.entries } : { failed: made.code };
}

function cardNumberOf(core: Pick<GroupCore, "decodeObject">, card: Uint8Array): { readonly rotations: number; readonly n: number } | undefined {
  const read = core.decodeObject("talk-card", card);
  return read.ok ? { rotations: Number(read.object.rotations), n: Number(read.object.n) } : undefined;
}

/** What every step but `make` is signed with: the log's newest place, who is in, and the person's own standing there. */
interface Signing {
  readonly facts: StepFacts;
  readonly carried: readonly Uint8Array[];
  readonly log: ChatLog;
  readonly group: ChatGroup;
  readonly place: { readonly n: number; readonly id: Uint8Array };
  readonly standing: ReturnType<typeof standingIn>;
  readonly isAdmin: boolean;
  readonly gone: ReadonlySet<string>;
  /** The newest epoch this device knows of. */
  readonly epoch: number;
  entry(
    kind: MemberKind,
    of: Uint8Array,
    more?: object,
    where?: { readonly n: number; readonly id: Uint8Array },
  ): ReturnType<GroupSigner["talk"]["makeMemberEntry"]>;
  done(entries: readonly Uint8Array[], extra?: Partial<SignedStep>): Signed;
}

type Made = Awaited<ReturnType<Signing["entry"]>>;

type MemberKind = Parameters<GroupSigner["talk"]["makeMemberEntry"]>[0]["kind"];
const isMember = (standing: Signing["standing"]): boolean => standing === "admin" || standing === "member";
const held = (facts: StepFacts, epoch: number): boolean => facts.sets.epochs.find((each) => each.epoch === epoch)?.opens === true;

async function signMake(step: Extract<GroupStep, { readonly kind: "make" }>, facts: StepFacts): Promise<Signed> {
  const { core, chat, head, signer, at } = facts;
  if (head.log !== null) {
    return { failed: "made" };
  }
  const made = await signer.talk.makeGroup({ newest: signer.newest, chat, line: facts.ownLine, name: step.name, me: step.me, at });
  if (!made.ok) {
    return { failed: made.code };
  }
  const n = made.entries.length;
  const first = idOf(core, made.entries[0] as Uint8Array);
  return {
    signed: {
      entries: made.entries,
      set: made.set,
      after: 0,
      first,
      name: { name: step.name, salt: made.salt, n },
      me: { name: step.me, salt: made.meSalt, n },
    },
  };
}

/** One entry alone, or its refusal. */
function one(signing: Signing, made: Made, extra: Partial<SignedStep> = {}): Signed {
  return made.ok ? signing.done([made.entry], extra) : { failed: made.code };
}

async function signCard(signing: Signing): Promise<Signed> {
  const { facts, place, carried, done } = signing;
  const mine = newestCardOf(facts.cards, facts.me);
  const newest = cardNumberOf(facts.core, facts.signer.newest);
  if (mine !== undefined && newest !== undefined && mine.rotations === newest.rotations && mine.n === newest.n) {
    // the log has this card already: nothing to put in
    return { none: true };
  }
  const card = await ownCard(facts, place, carried, facts.head.sent.count > 0 ? lastOwnCut(facts) : ZERO_CUT);
  return "entries" in card ? done(card.entries) : card;
}

async function signJoin(step: Extract<GroupStep, { readonly kind: "join" }>, signing: Signing): Promise<Signed> {
  const { facts, group, place, standing, carried, done, log } = signing;
  const { core, me, signer } = facts;
  if (standing !== "invited") {
    return { failed: standing === undefined ? "not_invited" : "joined" };
  }
  const invite = group.invited.find((each) => sameBytes(each.account, me));
  const mine = newestCardOf(facts.cards, me);
  const newest = cardNumberOf(core, signer.newest);
  if (invite === undefined || mine === undefined || newest === undefined) {
    return { waits: "card" };
  }
  if (newest.rotations !== mine.rotations || newest.n !== mine.n) {
    // the join is signed under the person's newest card in the log: a newer one goes in first, as a step of its own, and the join after it (rule 42)
    return { waits: CARD_FIRST };
  }
  const join = await signing.entry("join", me, { me: step.me, invite: invite.invite });
  if (!join.ok) {
    return { failed: join.code };
  }
  const named = { me: { name: step.me, salt: join.salt ?? nothing(), n: log.n + 1 } };
  // the person's own card entry follows the join where their newest card in the log came `brought` (rule 42), whichever invite brought it: after a not-now
  // the invite again brings none. It takes the brought entry's place, cut no later than it (the crypto objects spec, rule 381). Where their own entry has that
  // card already, as for someone who left and is invited again, another is `entry_broken` there, and the join goes alone (rule 39: one entry)
  if (!isBroughtNewest(core, facts.entries, me)) {
    return done([join.entry], named);
  }
  const own = await ownCard(
    facts,
    nextPlace(core, place, [join.entry]),
    carried,
    noLaterThan(facts.head.sent.count > 0 ? lastOwnCut(facts) : ZERO_CUT, mine.cut),
  );
  return "entries" in own ? done([join.entry, ...own.entries], named) : own;
}

async function signLeave(step: Extract<GroupStep, { readonly kind: "leave" }>, signing: Signing): Promise<Signed> {
  const { facts, group, place, standing, isAdmin, gone, done } = signing;
  const { core, me } = facts;
  if (!isMember(standing)) {
    return { failed: "not_member" };
  }
  // the one the person named, while still a member who isn't gone; otherwise the one with the oldest join; and with nobody, a leave alone: a person can always go
  const named = step.next === undefined ? undefined : group.members.find((member) => sameBytes(member.account, step.next as Uint8Array));
  const isNamed = named !== undefined && !sameBytes(named.account, me) && !gone.has(b64(named.account));
  const next = isNamed ? named.account : nextAdmin(group, me, gone);
  // a closed group takes no admin entry, only a leave (rule 46): the last admin goes all the same
  if (!isAdmin || facts.head.closed || adminsOf(group, gone).length !== 1 || next === undefined) {
    return one(signing, await signing.entry("leave", me));
  }
  // the last admin names the next first, in the same request (rule 47)
  const admin = await signing.entry("admin", next);
  if (!admin.ok) {
    return { failed: admin.code };
  }
  const leave = await signing.entry("leave", me, {}, nextPlace(core, place, [admin.entry]));
  return leave.ok ? done([admin.entry, leave.entry]) : { failed: leave.code };
}

async function signRemove(step: Extract<GroupStep, { readonly account: Uint8Array }>, signing: Signing): Promise<Signed> {
  const { facts, group, place, isAdmin, done } = signing;
  const of = standingIn(group, step.account, facts.at);
  if (!isAdmin || of === undefined) {
    return { failed: isAdmin ? "not_in_group" : "not_allowed" };
  }
  const remove = await signing.entry("remove", step.account);
  if (!remove.ok || of === "invited") {
    // nobody sealed anything to an invite: its remove comes alone (rule 43)
    return one(signing, remove);
  }
  const without = { ...group, members: group.members.filter((each) => !sameBytes(each.account, step.account)) };
  const set = await makeSet(facts, nextPlace(facts.core, place, [remove.entry]), without);
  return "set" in set ? done([remove.entry], { set: set.set }) : set;
}

async function signRename(step: Extract<GroupStep, { readonly kind: "rename" }>, signing: Signing): Promise<Signed> {
  const { facts, group, place, log, isAdmin, done } = signing;
  if (!isAdmin) {
    return { failed: "not_allowed" };
  }
  const rename = await signing.entry("rename", facts.me, { group: { name: step.name, n: log.n + 1 } });
  if (!rename.ok || rename.salt === null) {
    return { failed: rename.ok ? "invalid_object" : rename.code };
  }
  const name = { name: step.name, salt: rename.salt, n: log.n + 1 };
  const set = await makeSet(facts, nextPlace(facts.core, place, [rename.entry]), group, name);
  return "set" in set ? done([rename.entry], { set: set.set, name }) : set;
}

async function signName(step: Extract<GroupStep, { readonly kind: "name" }>, signing: Signing): Promise<Signed> {
  const { facts, standing, epoch, log } = signing;
  if (!isMember(standing)) {
    return { failed: "not_member" };
  }
  if (!held(facts, epoch)) {
    // a name is sealed under the newest secret: it waits for a set that takes this person in (rule 48)
    return { waits: "set" };
  }
  const named = await signing.entry("name", facts.me, { me: step.me, epoch });
  return one(signing, named, named.ok ? { me: { name: step.me, salt: named.salt ?? nothing(), n: log.n + 1 } } : {});
}

/** Signs `step` at the log's newest entry. */
export async function signStep(step: GroupStep, facts: StepFacts, carried: readonly Uint8Array[]): Promise<Signed> {
  if (step.kind === "make") {
    return await signMake(step, facts);
  }
  const { core, chat, me, head, signer, at } = facts;
  const log = head.log;
  const group = log?.group;
  if (log === null || group === undefined) {
    return { waits: "log" };
  }
  const place = { n: log.n, id: log.id };
  const gone = goneFor(head.marks, Number.POSITIVE_INFINITY);
  const standing = standingIn(group, me, at);
  const signing: Signing = {
    ...{ facts, carried, log, group, place, standing, gone, isAdmin: standing === "admin" && !gone.has(b64(me)) },
    epoch: Math.max(0, ...facts.sets.epochs.map((each) => each.epoch)),
    entry: (kind, of, more = {}, where = place) => signer.talk.makeMemberEntry({ newest: signer.newest, chat, log: where, kind, of, at, ...more }),
    done: (entries, extra = {}) => ({ signed: { entries, after: log.n, first: idOf(core, entries[0] as Uint8Array), ...extra } }),
  };
  switch (step.kind) {
    case "card":
      return await signCard(signing);
    case "join":
      return await signJoin(step, signing);
    case "decline":
      return standing === "invited" ? one(signing, await signing.entry("decline", me)) : { failed: "not_invited" };
    case "leave":
      return await signLeave(step, signing);
    case "admin":
      return signing.isAdmin ? one(signing, await signing.entry("admin", step.account)) : { failed: "not_allowed" };
    case "remove":
      return await signRemove(step, signing);
    case "rename":
      return await signRename(step, signing);
    case "name":
      return await signName(step, signing);
    case "invite":
      return await signInvite(step.account, signing);
    default:
      return { failed: "unknown_step" };
  }
}

/**
 * An invite of a contact (rule 40): the `invite`, and the `brought` card entry of their line from statement 0 when the log has no card of theirs or holds them
 * on another line; someone whose line started over is taken out first, in the same request, with the set when they were a member.
 */
async function signInvite(account: Uint8Array, signing: Signing): Promise<Signed> {
  const { facts, group, place, isAdmin, epoch } = signing;
  const { at, head, members, contact } = facts;
  const named = namedBefore(members, place.n + 1);
  const ready = inviteReady(signing, contact, named);
  if (ready !== undefined) {
    return ready;
  }
  const standing = standingIn(group, account, at);
  const inLog = newestCardOf(facts.cards, account);
  const known = contact as InvitedContact;
  const onOtherLine = inLog !== undefined && !sameBytes(inLog.line, known.first);
  const refused = inviteRefused(isAdmin, standing, onOtherLine, peopleIn(group, at));
  if (refused !== undefined) {
    return refused;
  }
  const name = head.name as GroupName;
  const removed = standing === undefined ? undefined : await signing.entry("remove", account);
  if (removed !== undefined && !removed.ok) {
    return { failed: removed.code };
  }
  const entries: Uint8Array[] = removed === undefined ? [] : [removed.entry];
  const invite = await signing.entry(
    "invite",
    account,
    { epoch, first: known.first, card: known.card, group: { name: name.name, salt: name.salt, n: name.n } },
    nextPlace(facts.core, place, entries),
  );
  if (!invite.ok) {
    return { failed: invite.code };
  }
  entries.push(invite.entry);
  const brought = inLog === undefined || onOtherLine ? await bring(facts, nextPlace(facts.core, place, entries), known) : { entries: [] };
  if (!("entries" in brought)) {
    return brought;
  }
  entries.push(...brought.entries);
  if (!isMember(standing)) {
    return signing.done(entries);
  }
  const without = { ...group, members: group.members.filter((each) => !sameBytes(each.account, account)) };
  const set = await makeSet(facts, nextPlace(facts.core, place, entries.slice(0, 1)), without);
  return "set" in set ? signing.done(entries, { set: set.set }) : set;
}

/** Why an admin may not invite this person: no admin, someone in the group already on the line the pin has, or a full group (rule 52). */
function inviteRefused(isAdmin: boolean, standing: Signing["standing"], onOtherLine: boolean, people: number): Signed | undefined {
  if (!isAdmin) {
    return { failed: "not_allowed" };
  }
  if (standing !== undefined && !onOtherLine) {
    return { failed: "in_group" };
  }
  return standing === undefined && people >= MOST_IN_GROUP ? { failed: "group_full" } : undefined;
}

/** Why an invite can't be signed yet, or for good; undefined when it can. */
function inviteReady(signing: Signing, contact: StepFacts["contact"], named: MemberEntry | undefined): Signed | undefined {
  const { facts, epoch } = signing;
  if (contact === undefined) {
    return { waits: "contact" };
  }
  if (contact === "none") {
    return { failed: "not_contact" };
  }
  if (named === undefined || facts.head.name?.n !== named.n) {
    return { waits: "names" };
  }
  // the join key is drawn from the newest secret, which this admin's device must hold (rule 387)
  return held(facts, epoch) ? undefined : { waits: "set" };
}

/** The `brought` card entries of an invited contact's line from statement 0 and their card. */
async function bring(
  facts: StepFacts,
  where: { readonly n: number; readonly id: Uint8Array },
  contact: InvitedContact,
): Promise<{ readonly entries: readonly Uint8Array[] } | Signed> {
  const { signer, chat, at, head } = facts;
  // a brought card is cut at the chat's newest message this device holds (the chats spec, rule 13, step 4): the object answers `behind` to any other cut
  const cut = { seq: head.newest.seq, run: head.newest.run };
  const brought = await signer.talk.makeCardEntries({ newest: signer.newest, chat, log: where, brings: contact.card, line: contact.line, cut, at });
  return brought.ok ? { entries: brought.entries } : { failed: brought.code };
}

/** Whether the newest card entry the log has of `account` is a `brought` one, an admin's, which their own may take the place of. */
function isBroughtNewest(core: Pick<GroupCore, "decodeObject">, entries: readonly Uint8Array[], account: Uint8Array): boolean {
  for (const entry of entries.toReversed()) {
    const read = core.decodeObject("chat-card", entry);
    if (read.ok && read.object.more !== true && read.object.of instanceof Uint8Array && sameBytes(read.object.of, account)) {
      return read.object.step === "brought";
    }
  }
  return false;
}

/** The earlier of two places in the chat. */
function noLaterThan(cut: { readonly seq: number; readonly run: Uint8Array }, than: { readonly seq: number; readonly run: Uint8Array }) {
  return cut.seq <= than.seq ? cut : than;
}

/** Where what the person's card before signed ends: their newest message this device holds, or none. */
function lastOwnCut(facts: StepFacts): { readonly seq: number; readonly run: Uint8Array } {
  return facts.head.lastOwn ?? ZERO_CUT;
}

/** The names a step gave, kept once the log took it. */
export function keptNames(head: GroupHead, me: Uint8Array, signed: SignedStep): Pick<GroupHead, "name" | "names"> {
  const names: KeptName[] = [...head.names.filter((each) => !(signed.me !== undefined && sameBytes(each.account, me)))];
  if (signed.me !== undefined) {
    names.push({ ...signed.me, account: me });
  }
  const name = signed.name ?? head.name;
  return { ...(name === undefined ? {} : { name }), names };
}
