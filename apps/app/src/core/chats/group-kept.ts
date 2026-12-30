// What this device keeps of one group, beside its log's entries (the chats spec, rules 39 to 50): who was in at its latest member entries, the names it opened
// and checked, its own newest invite, what it knows of each epoch's set, the line notes it checked, the marks, how far its chain of messages got, and the
// person's own steps that haven't gone yet. All of it lies on the chats' sealed shelf (./kept-chats.ts), and none of it is a secret: those stay in the core.
import type { ChatLog, ChatRunPlace, GroupName } from "@sylo/crypto";
import type { TalkNumber } from "../people/talk-keys.ts";
import { nothing } from "./bytes.ts";
import type { LogStand } from "./chat-log.ts";
import type { GroupAge } from "./group-log.ts";
import type { CheckedNote, GoneMark, KnownEpoch } from "./group-sets.ts";
import type { MessageBody } from "./messages.ts";

/** A name a member gave themselves, as this device opened it and held it to its hash in the log (rule 48). */
export interface KeptName extends GroupName {
  readonly account: Uint8Array;
}

/** The person's own newest invite to this group, as its box opened: the group's name and who invited them (rule 41). */
export interface KeptInvite {
  readonly n: number;
  readonly by: Uint8Array;
  readonly at: number;
  readonly name?: GroupName;
}

export interface GroupHead {
  readonly log: ChatLog | null;
  readonly stand: LogStand;
  readonly ages: readonly GroupAge[];
  /** The group's name, from the newest set that opened or the invite's box, held to the `named` the log has. */
  readonly name?: GroupName;
  readonly names: readonly KeptName[];
  readonly invite?: KeptInvite;
  /** The object's clock less this device's, as it was last said: member entries are signed by the object's clock (rule 39). */
  readonly offset: number;
  readonly epochs: readonly KnownEpoch[];
  /** The epochs this device said it lacks (rule 45), each once. */
  readonly said: readonly number[];
  /**
   * The person may be out (rule 44): the newest epoch this device knew when a set it held left them out, or when the object answered `not_due` to a word it said
   * while its sets didn't show that. It says no epoch lacking until it knows a newer set that doesn't leave them out, and then says each again.
   */
  readonly outAt?: number | undefined;
  readonly notes: readonly CheckedNote[];
  readonly marks: readonly GoneMark[];
  readonly closed: boolean;
  /** No message at or before this `seq` is shown: the chain begins after it (rule 49). Undefined until the first page came. */
  readonly floor?: number;
  readonly newest: ChatRunPlace;
  /** The person's own count and the hash of their newest message: what the next names as `prev`. */
  readonly sent: { readonly count: number; readonly hash: Uint8Array };
  /** The person's own newest message held here: where what their card before a new one signed ends (rule 18). */
  readonly lastOwn?: ChatRunPlace;
  /** Somebody said they lack an epoch, or that a set didn't open for them, after the newest set came (rule 45). */
  readonly lacked?: boolean;
  /** Something here was found not to add up (a set, the chain): it stays so until the group is read anew (rule 23). */
  readonly broken?: boolean;
  /** The newest removal this device got to (rule 24): its number. */
  readonly removals?: number;
  /** The person's own invite as it was checked once, for the list's row of that `rev` (rule 41): whether it may be shown, and what is shown. */
  readonly checked?: CheckedInvite;
}

/** What rule 41 lets a device show of an invite, once its log passed, its box opened and its admin is a contact the person didn't block. */
export interface CheckedInvite {
  readonly rev: number;
  readonly invite: number;
  readonly shown: boolean;
  readonly name?: string;
  readonly by: string;
  readonly contacts: readonly string[];
  readonly others: number;
  readonly at: number;
  /** When this device checked it: a check this old is made again at the next read of the list, as the group may have moved since (rule 41). */
  readonly checked?: number;
  /** The number of the log's newest entry it was checked at: a newer one checks it again (rule 41). */
  readonly log?: number;
}

/** A message of a group as this device holds it, with its sender. */
export interface GroupMessage extends ChatRunPlace {
  readonly id: Uint8Array;
  readonly at: number;
  readonly hash: Uint8Array;
  readonly from: Uint8Array;
  readonly card: TalkNumber;
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly body: MessageBody;
  /** The accounts it mentions, by its signed `mentions` (rule 50). */
  readonly mentions?: readonly Uint8Array[];
}

/** What a step signed, sent as it is until the object answers: the entries, a set beside them, and the entry they were signed after. */
export interface SignedStep {
  readonly entries: readonly Uint8Array[];
  readonly set?: Uint8Array;
  readonly after: number;
  /** The id of its first entry, by which this device finds that the log took it. */
  readonly first: Uint8Array;
  /** The names it gave, with their salts, kept once the log took them (rule 48). */
  readonly name?: GroupName;
  readonly me?: GroupName;
}

/** One of the person's own acts in a group, kept until the object took it or refused it for good: it outlives the app, and goes once. */
export type GroupStep = {
  readonly id: string;
  readonly signed?: SignedStep;
  /** The object's word that ended it, or what this device found. */
  readonly failed?: string;
  /** A `wrong_time` was answered once already: the next one is its last word (rule 39). */
  readonly timed?: boolean;
  /** How many times it was signed anew because the log moved without it: past 3 it waits at growing gaps. */
  readonly signs?: number;
} & (
  | { readonly kind: "make"; readonly name: string; readonly me: string }
  | { readonly kind: "invite" | "remove" | "admin"; readonly account: Uint8Array }
  | { readonly kind: "join"; readonly me: string }
  | { readonly kind: "decline" }
  | { readonly kind: "leave"; readonly next?: Uint8Array }
  | { readonly kind: "rename"; readonly name: string }
  | { readonly kind: "name"; readonly me: string }
  | { readonly kind: "card" }
);

/** A step as the person asks for it, before it is kept. */
export type NewGroupStep = GroupStep extends infer Each ? (Each extends GroupStep ? Omit<Each, "id" | "signed" | "failed" | "timed"> : never) : never;

/** Where one group lies. A write that isn't taken gives false, and leaves what was there. */
export interface GroupPlace {
  head(): GroupHead | undefined;
  keepHead(head: GroupHead): Promise<boolean>;
  messages(page: number): readonly GroupMessage[] | undefined;
  keepMessages(page: number, messages: readonly GroupMessage[]): Promise<boolean>;
  steps(): readonly GroupStep[];
  keepSteps(steps: readonly GroupStep[]): Promise<boolean>;
  entries(): readonly Uint8Array[];
  addEntries(held: number, added: readonly Uint8Array[]): Promise<boolean>;
}

export const NEW_GROUP: GroupHead = {
  log: null,
  stand: "whole",
  ages: [],
  names: [],
  offset: 0,
  epochs: [],
  said: [],
  notes: [],
  marks: [],
  closed: false,
  newest: { seq: 0, run: nothing() },
  sent: { count: 0, hash: nothing() },
};
