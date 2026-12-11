// Where the emailed code's look reads (connectors spec, rule 35): every connection of the person that serves `mail`, Gmail's and Outlook's alike, at the `read`
// level (only the one of the address the page said the code went to, when the task said it), in the inbox and in spam (Outlook's Junk Email), at most 25 messages
// each from the window's start, each read once in full as `sylo mail read` reads it. What it reads goes to the extractor alone; nothing of it is kept, logged or
// given to the model.
import { CommandError } from "@sylo/cli/command";
import type { ConnectedAccount, ConnectionChoice, Connectors } from "@sylo/cli/context";
import { inboxSince, readSigninMessage } from "@sylo/cli/gmail";
import { outlookInboxSince, readOutlookSigninMessage } from "@sylo/cli/outlook-mail";
import { addressMatches, type LookedMessage, MailElsewhere } from "../mail-code.ts";

type SigninMessage = Awaited<ReturnType<typeof readSigninMessage>>;

/** The most messages one ask lists from one connection (rule 35). */
export const INBOX_LIMIT = 25;

/** A message a mailbox listed: its id, and whether it was in spam when the list says so (Outlook's Junk Email; Gmail's read says it). */
interface Listed {
  readonly id: string;
  readonly junk?: boolean;
}

/** How the look lists and reads one provider's mailbox, each in its own API: the inbox and spam from a time (whole seconds), and one message with its headers. */
interface MailboxReader {
  readonly list: (account: ConnectedAccount, after: number, limit: number, signal: AbortSignal, inboxOnly: boolean) => Promise<readonly Listed[]>;
  readonly read: (account: ConnectedAccount, listed: Listed, signal: AbortSignal, withAnchors: boolean) => Promise<SigninMessage>;
}

const GMAIL_READER: MailboxReader = Object.freeze({
  list: async (account: ConnectedAccount, after: number, limit: number, signal: AbortSignal, inboxOnly: boolean) =>
    (await inboxSince(account, after, limit, signal, inboxOnly)).map((id) => ({ id })),
  read: (account: ConnectedAccount, listed: Listed, signal: AbortSignal, withAnchors: boolean) => readSigninMessage(account, listed.id, signal, withAnchors),
});

const OUTLOOK_READER: MailboxReader = Object.freeze({
  list: outlookInboxSince,
  read: (account: ConnectedAccount, listed: Listed, signal: AbortSignal, withAnchors: boolean) =>
    readOutlookSigninMessage(account, { id: listed.id, junk: listed.junk === true }, signal, withAnchors),
});

/** The reader of each provider that serves `sylo mail`, by the provider's id. */
const READERS: Readonly<Record<string, MailboxReader>> = Object.freeze({ gmail: GMAIL_READER, outlook: OUTLOOK_READER });

function readerOf(account: ConnectedAccount): MailboxReader {
  const reader = Object.hasOwn(READERS, account.provider) ? READERS[account.provider] : undefined;
  if (reader === undefined) {
    throw new CommandError({ code: "not_connected", message: "This connection's mailbox can't be read for an emailed code.", hint: "" });
  }
  return reader;
}

/**
 * The messages of the inbox and of spam received from `after` (milliseconds since the Unix epoch) that aren't in `read`, from every live connection
 * serving `mail`, each read and added to `read` (by connection and id); one with no single sender address or no time is read but given to no one. A
 * connection that can't be read is skipped; this throws only when none could be. With `wide` (the wide look, `SignInParts.wide`) a message whose read failed is
 * left out of `read` so the next ask reads it again, and the messages read before a failure are kept, not lost with it.
 */
export async function inboxMessages(
  connectors: Connectors,
  after: number,
  read: Set<string>,
  signal: AbortSignal,
  sentTo?: string,
  wide = false,
): Promise<LookedMessage[]> {
  const ready = readableFor((await connectors.accounts?.("mail", "read", signal)) ?? [], sentTo);
  if (sentTo !== undefined && ready.length === 0 && connectors.accounts !== undefined) {
    throw new MailElsewhere();
  }
  // A host that can't list the connections asks for the one it has, as before.
  const targets: (string | undefined)[] = connectors.accounts === undefined ? [undefined] : ready.map((choice) => choice.id);
  if (targets.length === 0) {
    throw new CommandError({ code: "not_connected", message: "No connected account serves the mail look.", hint: "" });
  }
  const messages: LookedMessage[] = [];
  let unreadable = 0;
  let failure: unknown;
  for (const connection of targets) {
    try {
      messages.push(...(await connectionMessages(connectors, connection, after, read, signal, wide)));
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      unreadable += 1;
      failure = error;
    }
  }
  if (unreadable === targets.length) {
    throw failure;
  }
  // The mailboxes' messages as one list, newest first, whichever connection each came from.
  return messages.toSorted((a, b) => b.received - a.received);
}

/**
 * Whether the look could read the inbox of `sentTo`, the address the page said the code went to (rule 739): a ready connection of that address, or one whose
 * label is no address. Asked when the request opens, so a card never offers a look that cannot find the code. True for a host that can't list its connections.
 */
export async function readsAddress(connectors: Connectors, sentTo: string, signal: AbortSignal): Promise<boolean> {
  if (connectors.accounts === undefined) {
    return true;
  }
  return readableFor(await connectors.accounts("mail", "read", signal), sentTo).length > 0;
}

// The connections the look may read: every ready one serving `mail`, and with `sentTo` only those of that address (a connection whose label is no address may be it).
function readableFor(choices: readonly ConnectionChoice[], sentTo: string | undefined): readonly ConnectionChoice[] {
  const readable = choices.filter((choice) => choice.state === "ready");
  return sentTo === undefined ? readable : readable.filter((choice) => !choice.label.includes("@") || addressMatches(sentTo, choice.label));
}

async function connectionMessages(
  connectors: Connectors,
  connection: string | undefined,
  after: number,
  read: Set<string>,
  signal: AbortSignal,
  wide: boolean,
): Promise<LookedMessage[]> {
  const account = await connectors.connection({ namespace: "mail", level: "read", ...(connection === undefined ? {} : { connection }) }, signal);
  const reader = readerOf(account);
  const listed = await reader.list(account, after / 1000, INBOX_LIMIT, signal, false);
  const messages: LookedMessage[] = [];
  const unread = listed.filter((each) => !read.has(`${connection ?? ""}:${each.id}`));
  let failure: unknown;
  let failed = 0;
  for (const each of unread) {
    const key = `${connection ?? ""}:${each.id}`;
    read.add(key);
    let message: SigninMessage | undefined;
    try {
      message = await readOne(reader, account, each, signal, wide);
    } catch (error) {
      if (!wide || signal.aborted) {
        throw error;
      }
      // One message that can't be read now is read again by the next ask, and does not cost the ones already read.
      read.delete(key);
      failure = error;
      failed += 1;
      continue;
    }
    const looked = message === undefined ? undefined : lookedOf(key, account.provider, message, wide);
    if (looked !== undefined) {
      messages.push(looked);
    }
  }
  // Every message failed: the connection could not be read, as for any other look.
  if (failed > 0 && failed === unread.length) {
    throw failure;
  }
  return messages;
}

// A message as the look reads it; undefined when it went between the list and its read (it is no message of the look's).
async function readOne(
  reader: MailboxReader,
  account: ConnectedAccount,
  listed: Listed,
  signal: AbortSignal,
  wide: boolean,
): Promise<SigninMessage | undefined> {
  // The HTML part's anchors are read only for the wide look (the lab level decides the sign-in); every other look reads the message as it always has.
  return await reader.read(account, listed, signal, wide).catch((error: unknown) => {
    if (error instanceof CommandError && error.error.code === "not_found") {
      return undefined;
    }
    throw error;
  });
}

// One with no single sender address or no time is read but given to no one. A pure copy of fields: nothing the sender wrote is scanned here, before the look has decided
// whether the mail is the site's (the HTML part's anchors are bounded where they are collected, and read only for the wide look, where the lab level decides the sign-in).
function lookedOf(id: string, provider: string, message: SigninMessage, wide: boolean): LookedMessage | undefined {
  const from = senderOf(message.from);
  if (from === undefined || message.date === undefined) {
    return undefined;
  }
  const { subject, text, spam, authentication } = message;
  const looked = { from, received: message.date, id, subject, text, spam, authentication, provider };
  return wide && message.htmlAnchors.length > 0 ? { ...looked, anchors: message.htmlAnchors } : looked;
}

const BARE = /^[^\s<>,"]+@[^\s<>,"]+$/;
const NAMED = /^[^<>]*<([^\s<>,"]+@[^\s<>,"]+)>$/;

/** The one address of a `From` header (`a@example.com` or `Name <a@example.com>`); undefined for none or several. */
export function senderOf(header: string): string | undefined {
  const value = header.trim();
  if (BARE.test(value)) {
    return value;
  }
  if (!NAMED.test(value)) {
    return undefined;
  }
  const at = value.lastIndexOf("<");
  const address = value.slice(at + 1, -1);
  // A display name may hold a comma only inside quotes; outside them it parts two addresses.
  const name = value.slice(0, at).replace(/"(?:[^"\\]|\\.)*"/g, "");
  return name.includes(",") ? undefined : address;
}

/**
 * How many messages came into the inbox from `after` (milliseconds) across every live connection serving `mail`, by listing their ids alone (the inbox's, never spam's): nothing is read, kept
 * or given to anyone. Zero when none is connected; none (`undefined`) when a connection that is could not be listed, so a probe that fails never reads as "nothing new".
 */
export async function newMailCount(connectors: Connectors, after: number, signal: AbortSignal): Promise<number | undefined> {
  if (connectors.accounts === undefined) {
    return undefined;
  }
  const ready = readableFor(await connectors.accounts("mail", "read", signal), undefined);
  let count = 0;
  for (const choice of ready) {
    const account = await connectors.connection({ namespace: "mail", level: "read", connection: choice.id }, signal);
    count += (await readerOf(account).list(account, after / 1000, INBOX_LIMIT, signal, true)).length;
  }
  return count;
}
