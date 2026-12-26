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
 * - `paused` always comes with it, whether or not the chats are, with the number of the newest head. It is what the head of that number says of where the Sylo
 *   lives (rule 17), never the mode the object is in at that moment: the chat takes one word for each number. So a chat that missed a call that lifts a pause
 *   hears of it with the next answer.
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

/** A pass sends, or reads alone (rule 7). */
export type PassKind = "send" | "read";

/**
 * A pass as the own object places it (rule 5): the SHA-256 of its bytes, never the bytes. `until` is at most 600000 ms on.
 *
 * The device gets the bytes only once `placePass` answered `ok`. That is awaited, so the own object then looks once more whether the device is still the account's,
 * with no lock-out since it asked, and the contact still stands. If not, it ends the pass (`endPasses`): the word that ended it may have come first.
 */
export interface PlacedPass {
  readonly hash: Uint8Array;
  readonly account: string;
  readonly other: string;
  readonly device: string;
  readonly kind: PassKind;
  readonly until: number;
}

/**
 * `ok`, or why not: `not_available` where chats are closed (rule 4), `not_found` for accounts the chat's name isn't made of (rule 5), `gone` for an account that
 * is gone, whose passes ended for good (rule 26), `invalid_request` for a pass out of form.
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
  /** Rule 17: the account's chats wait for its Sylo, or no longer do, by the number of the head that says so. An older head changes nothing. */
  tellPaused(told: { readonly account: string; readonly paused: boolean; readonly head: number }): Promise<ChatHeard>;
  /** Rule 26: the account is gone. */
  tellGone(told: { readonly account: string }): Promise<ChatHeard>;
}
