// What reaching a Sylo on the person's own computer needs of this device (client protocol, rules 946 to 956; crypto objects spec, rules 267
// to 277): where its own verified chain says the Sylo lives, the check of a home ticket against that chain, the channel's initiator, the
// channel proof its background key signs, and the mailbox item and one-turn intent it leaves while the computer is away. All of it is the
// crypto core's work through the device's own keys (core/device/app-device.ts); TypeScript holds only handles and public bytes.
import type { Result, VerifiedHomeTicket } from "@sylo/crypto";
import type { HeadsFrame, MailboxPutFrame } from "@sylo/protocol/client/home";

export type { VerifiedHomeTicket };

/** One end of an open home channel, behind the core's handle: each message sealed or opened in order; any refusal ends it. */
export interface ChannelEnd {
  seal(plaintext: Uint8Array): Result<{ readonly message: Uint8Array }>;
  open(message: Uint8Array): Result<{ readonly plaintext: Uint8Array }>;
  /** Wipes the channel's keys in the core. */
  drop(): void;
}

/** The initiator between its two handshake messages; used up by `finish`, whatever its outcome. */
export interface ChannelStart {
  finish(message: Uint8Array): Result<{ readonly channel: ChannelEnd; readonly hash: Uint8Array }>;
  drop(): void;
}

/** The newest ticket a device took for its account (crypto objects spec, rule 269): content-free, moved only forward. */
export interface LastTicket {
  readonly at: number;
  readonly id: Uint8Array;
}

/** What became of reading the account's newer heads once (client protocol, rule 258's heads route). */
export type HeadsRead = "changed" | "same" | "failed";

/** Asks the server of the open connection for the account's heads from `seq` `from` on (client protocol, rule 967): its answer, or none. */
export type HeadsServer = (from: number) => Promise<HeadsFrame | undefined>;

export interface HomeDevice {
  /**
   * A full device, or a browser's companion (client protocol, rules 967 and 968), which reads the chain from the server it is connected to
   * at each connection to a relay, proves its channel with its session key, and leaves nothing in the mailbox.
   */
  readonly kind: "device" | "companion";
  /** The account's id. */
  account(): Uint8Array;
  /** The device the last head of this device's verified chain names as the home, or null for a Sylo in the cloud (crypto objects rule 267). */
  pinnedHome(): Uint8Array | null;
  /** The id of the last head this device pinned: a channel refused under it is opened again only once it changes (client protocol, rule 949). */
  pinnedHead(): Uint8Array;
  /**
   * Calls `listener` each time this device pins other heads, however it came to read them, so a connection opened where the chain said before
   * leaves at once when it says the Sylo lives elsewhere now (rule 946); answers what stops it. A device that can't tell has none.
   */
  onPinned?(listener: () => void): () => void;
  /** Reads newer heads once, from the backend or for a companion from `server`, and pins them when they extend this device's chain. */
  readHeads(server?: HeadsServer): Promise<HeadsRead>;
  /**
   * A companion's hand-over of the open connection's way to ask the server for heads, so the chain can be read for more than the home's sake: a sealed
   * view checks the extension's grant against it. Called by the socket each time it opens; a full device has none.
   */
  serveHeads?(server: HeadsServer): void;
  /** Checks a ticket against this device's pinned chain and clock and the newest ticket it took (rule 269). */
  checkTicket(ticket: Uint8Array, last: LastTicket | undefined): Result<VerifiedHomeTicket>;
  /** Starts a channel to the activation a verified ticket vouches for: the initiator, and message 1 for `channel_open` (rule 272). */
  startChannel(ticket: VerifiedHomeTicket): Result<{ readonly start: ChannelStart; readonly message: Uint8Array }>;
  /** The channel proof over the channel's hash (rule 273), a device's signed with its background key, a companion's with its session key under its grant; undefined when the core refuses. */
  channelProof(hash: Uint8Array): Promise<Uint8Array | undefined>;
  /** A companion's grant, the web intent's bytes in base64url, which its channel's inner `hello` carries (rule 979); a full device has none. */
  readonly channelGrant?: string;
  /**
   * The `mailbox_put` for the message `frame` (the `send` frame's text, as it would go through a channel): the item sealed with no secret to
   * the current epoch of `conversation` under the mailbox context, a one-turn intent for the ticket's activation and its keys sealed to it
   * (client protocol, rule 953; crypto objects rules 276 and 277). Undefined when the core refuses or a part is over its frame's limit.
   */
  mailboxPut(clientMessageId: string, frame: string, ticket: VerifiedHomeTicket): MailboxPutFrame | undefined;
  /**
   * A request proof for `POST target` with no body, signed silently with the background key (crypto objects rule 94): a call's End sent to the
   * relay while the computer is away (the home spec, rule 63). A companion has none, and its End waits for the computer.
   */
  stopProof?(target: string): Uint8Array | undefined;
}

/** A `HomeDevice` that asks `current` for the device at each call: the one a phone moved to its own keys takes over at once. */
export function delegatedHome(current: () => HomeDevice): HomeDevice {
  return {
    kind: "device",
    account: () => current().account(),
    pinnedHome: () => current().pinnedHome(),
    pinnedHead: () => current().pinnedHead(),
    onPinned: (listener) => current().onPinned?.(listener) ?? (() => undefined),
    readHeads: (server) => current().readHeads(server),
    checkTicket: (ticket, last) => current().checkTicket(ticket, last),
    startChannel: (ticket) => current().startChannel(ticket),
    channelProof: (hash) => current().channelProof(hash),
    mailboxPut: (clientMessageId, frame, ticket) => current().mailboxPut(clientMessageId, frame, ticket),
    stopProof: (target) => current().stopProof?.(target),
  };
}
