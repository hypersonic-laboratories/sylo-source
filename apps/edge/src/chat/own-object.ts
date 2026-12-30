// What a chat's object and a person's own object ask and tell each other (docs/specs/chats/v1.md, rules 5, 8, 15 to 17, 26, 31 and 37): calls between two
// objects of this Worker, and no route. `ChatApi` is the chat's side (./chat-object.ts), `ChatOwnApi` what a person's own object answers. Accounts, devices,
// chats and message ids are base64url or the chat's name, as the objects' own names are; hashes, statements' ids and sealed alerts are bytes.

/** A statement of an account's line (the crypto objects spec, rule 356), by its number and its id. */
export interface LineStatement {
  readonly n: number;
  readonly id: Uint8Array;
}

/** How old an own object's answer of its account's line may be when a chat asks about it once more (rule 13, step 3): past it, it asks the backend again first. */
export const LINE_FRESH_MS = 10_000;

/**
 * What an account's own object tells of the account's line (rule 15). The count is that of the chain it pinned. The first id and the tip are the backend's answer
 * (`get_people_self`), and never come from a card, an entry or the pinned chain: only the backend stored each true statement together with its head, so only it
 * can tell one from a statement that a phone about to be locked out signed.
 */
export interface AccountLine {
  /** The id of the line's statement 0; absent when the own object has no answer of the backend's, or the account no line. */
  readonly first?: Uint8Array;
  /** How many times the account locked a device out: the rotation heads its chain holds. */
  readonly rotations: number;
  /** The line's newest statement, of any step, from the answer that gave `first`. Without it the own object vouches for none, and no entry gets in. */
  readonly tip?: LineStatement;
}

/**
 * An own object's answer to a chat (rule 15).
 *
 * - `gone: true` only when the backend answered that it holds no such account. An error, a wait that ran out or an answer that isn't in is none of that: the call
 *   throws then, since the chat deletes the person's messages by this and takes it back by nothing.
 * - `paused` always comes with it, with the number of the newest head. From 1.6 it is always false, wherever the Sylo lives (rule 17): it stays for a pause an
 *   own object set before, which the chat takes one word for each number of, and an answer it asked for after a message refused for it whatever its number. So a
 *   chat that missed a call that lifts a pause hears of it with the next answer.
 */
export type AccountSaid = { readonly gone: true } | ({ readonly gone: false; readonly paused: boolean; readonly head: number } & AccountLine);

/**
 * A bell (rule 31): the newest message that came for this person, for all that came since the last one that was heard. A bell whose `seq` isn't above the newest
 * one heard is one of before, told again: it changes nothing and is answered as the first was.
 */
export interface ChatBell {
  readonly chat: string;
  readonly account: string;
  readonly seq: number;
  readonly sender: string;
  readonly id: string;
  /** When the chat's object took it, by its clock. */
  readonly at: number;
  /** The alert its sender sealed for this person. Absent when a newer message was removed while the bell waited: the row moves, and there is none to pass on. */
  readonly alert?: Uint8Array;
  /** A device of this person's has the chat open (rule 32): there is no alert to ask for. */
  readonly open: boolean;
  /** How many messages the other person has written here in all, this one the last of them and removed ones counted: what is unread is a difference of two. */
  readonly count: number;
  /** In a group alone (rule 50): whether a message since the last bell this person heard named them in its `mentions`. */
  readonly mentioned?: boolean;
}

/**
 * What a person's own object answers a chat. Each call names the account it is for, so an object asked for another's refuses by throwing. A call that throws, or
 * gives no answer in time, is asked again; so each may come more than once, and the second changes nothing.
 *
 * A chat may ask while a call of the own object's to it is still unanswered (its first pass above all). So the own object calls a chat with no lock held that
 * `chatAsks` needs, and never inside `blockConcurrencyWhile`: each would wait for the other until both gave up.
 */
export interface ChatOwnApi {
  /**
   * Rule 15: what the account's line is now, whether its chats are paused, or that it is gone. From any answer but `gone` on it has the chat in its list. With
   * `again` the chat is about to refuse an entry about this account: an answer of the backend's more than `LINE_FRESH_MS` old isn't enough then.
   */
  chatAsks(ask: { readonly chat: string; readonly account: string; readonly other: string; readonly again: boolean }): Promise<AccountSaid>;
  /** Rule 31: a message came for this person. It answers the same whether the chat is shown, muted, hidden or blocked. */
  chatRings(bell: ChatBell): Promise<void>;
  /** Rule 31: this person wrote a message from one of their devices, so the others move on. */
  chatSent(sent: { readonly chat: string; readonly account: string; readonly seq: number; readonly at: number }): Promise<void>;
  /** Rule 26: the other person's account is gone. */
  chatOtherGone(gone: { readonly chat: string; readonly account: string; readonly other: string }): Promise<void>;
}

/** Where a person stands in a group, as the chat's object tells their own object (rules 29, 40 and 53): `ended` is an invite whose 30 days passed (rule 40). */
export type GroupStanding = "invited" | "member" | "left" | "removed" | "declined" | "ended";

/** A line note's answer (rule 44): the statements of the account's line after the one asked from, whole, or `none` when the own object can't read them. */
export type GroupNote = { readonly statements: readonly Uint8Array[] } | { readonly none: true };

/**
 * What a person's own object answers a group's object, from 1.1 (rules 38 to 44 and 53), beside `ChatOwnApi`, whose bells and `chatSent` a group rings too. Each
 * call names the account it is for, may come more than once, and the second changes nothing. Asks of a person never let the group in their list on their own: a row
 * comes from `groupStands` alone.
 */
export interface GroupOwnApi {
  /** Rule 15 for a group: the account's line and whether its chats are paused, or that it is gone. It makes no row. `again` as in `chatAsks`. */
  groupAsks(ask: { readonly chat: string; readonly account: string; readonly again: boolean }): Promise<AccountSaid>;
  /**
   * Rules 29, 40 and 43: where the person stands now; `invite`, the log number of their newest invite, with every word, and absent only for a maker who was never
   * invited; and while invited, `by`, who invited them, and `at`, the invite's time. The own object makes the row at `invited`, and changes it with each other
   * standing. It answers the same whatever its person did with the one who invited them.
   *
   * A word may come twice, or late, even after a newer one: `invite` orders them, since the log numbers invites in order and no signer's clock does. One of an
   * earlier invite than the row's changes nothing; one of a later invite always does; along the same invite a person goes from invited to member to out, and never
   * back.
   *
   * A row for the group is made here alone: at `invited`, and for its maker at `member` once the group's first entries are stored. A `make` pass makes none, so a
   * group whose making came to nothing leaves nothing in the list. `member` never refuses: the join it follows had its place kept by `groupJoins`, and a maker's
   * `make` pass kept one when it was given (rule 52). Any other standing lets a kept place go.
   */
  groupStands(told: {
    readonly chat: string;
    readonly account: string;
    readonly standing: GroupStanding;
    readonly by?: string;
    readonly at?: number;
    readonly invite?: number;
  }): Promise<void>;
  /**
   * Rule 42: before a `join` is stored. `too_many_groups` past 50 groups, counting the places it kept; otherwise it keeps a place for this group, so two joins at
   * once can't pass 50 between them. The join is then stored and `groupStands` says `member`; or it isn't, and `groupStands` says where the person stands still,
   * which lets the place go. Asked again for a group it kept a place for, it answers `ok`. A place also goes by itself a few minutes after it was kept, unless
   * `member` came: that covers a chat's object that restarted before it could say, and a release that crossed a retried join. A join whose answer never came
   * back is released at once.
   *
   * A `make` pass keeps a place the same way, counted with these, so two makes at once can't pass 50 either. That place goes when `groupStands` says `member`
   * for the maker, which keeps it, or by itself once the pass ended with no `member` (the own object knows the pass's end): a make that came to nothing is wiped
   * by the chat's object and tells nobody.
   */
  groupJoins(join: {
    readonly chat: string;
    readonly account: string;
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: "too_many_groups" }>;
  /** Rule 44: the statements of the account's line after `after`, the last its entries in the group carry, as the backend serves them to the account itself. */
  groupNote(ask: { readonly chat: string; readonly account: string; readonly after: LineStatement }): Promise<GroupNote>;
}

/** A pass sends, or reads alone (rule 7). */
export type PassKind = "send" | "read";

/**
 * A pass as the own object places it (rule 5): the SHA-256 of its bytes, never the bytes. `until` is at most 600000 ms on. A direct chat's names the `other`
 * account; a group's, from 1.1, the group's name as `chat`, and `make` for a name with no log yet that the own object let its person make (rule 38).
 *
 * The device gets the bytes only once `placePass` answered `ok`. That is awaited, so the own object then looks once more whether the device is still the account's,
 * with no lock-out since it asked, and the contact still stands. If not, it ends the pass (`endPasses`): the word that ended it may have come first.
 */
export type PlacedPass = {
  readonly hash: Uint8Array;
  readonly account: string;
  readonly device: string;
  readonly kind: PassKind;
  readonly until: number;
} & (
  | { readonly other: string; readonly chat?: undefined; readonly make?: undefined }
  | { readonly chat: string; readonly other?: undefined; readonly make?: boolean }
);

/**
 * `ok`, or why not: `not_available` where chats are closed (rule 4), `not_found` for accounts the chat's name isn't made of (rule 5), or in a group for an account
 * that isn't a member or invited (rule 38), `gone` for an account that is gone, whose passes ended for good (rule 26), `invalid_request` for a pass out of form.
 */
export type ChatHeard = { readonly ok: true } | { readonly ok: false; readonly code: "not_available" | "not_found" | "gone" | "invalid_request" };

/** What a person's own object tells a chat. All but a pass may come twice, and to a chat that was wiped: both are answered `ok` and change nothing. */
export interface ChatApi {
  /** Rule 5. The chat is made with the first pass. */
  placePass(pass: PlacedPass): Promise<ChatHeard>;
  /** Rule 8: ends the passes of the account's device, or of all its devices, and closes their sockets here. */
  endPasses(ended: { readonly account: string; readonly device?: string }): Promise<ChatHeard>;
  /**
   * Rule 15: the account locked a device out. The count is told at once, and again with the line's tip once the backend answered. A lower count, or an older tip,
   * than the chat heard before changes nothing, and neither does another first id: a line started over is heard only in an answer the chat asked for.
   */
  tellLine(told: { readonly account: string } & AccountLine): Promise<ChatHeard>;
  /** Rule 17: a pause an own object set before 1.6 is lifted, by the number of the newest head; from 1.6 none is set. An older head changes nothing. */
  tellPaused(told: { readonly account: string; readonly paused: boolean; readonly head: number }): Promise<ChatHeard>;
  /** Rule 26: the account is gone. In a group it sets the gone mark (rule 46). */
  tellGone(told: { readonly account: string }): Promise<ChatHeard>;
}

/** What the edge's `edge_close` asks a group's object (rule 51; the backend API spec, rule 242): set the closed mark. A group closed already, or with no log, answers the same. */
export interface ChatCloseApi {
  closeGroup(): Promise<ChatHeard>;
}
