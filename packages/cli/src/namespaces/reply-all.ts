// Who a mail client's Reply All fills in, from the provider's own headers on the message answered (never its text): To is where the sender asked answers to go
// (Reply-To, else From), Cc is everyone else on its To and Cc, and the person's own address is on neither. A message the person sent themselves is answered to the
// people they sent it to, as Gmail does.

import { addressesIn } from "./mime.ts";

/** The people a reply to one message goes to by default: lower-case plain addresses, none twice, none on both lines. */
export interface ReplyAll {
  readonly to: readonly string[];
  readonly cc: readonly string[];
}

/** No one: the provider did not say. */
export const NO_REPLY_ALL: ReplyAll = { to: [], cc: [] };

/** The headers of the message answered, each already read into plain addresses. */
export interface ReplyHeadersRead {
  readonly from: readonly string[];
  readonly replyTo: readonly string[];
  readonly to: readonly string[];
  readonly cc: readonly string[];
}

/** Reply All for `message` as the account labelled `self` answers it (a label may be "Name <address>"). */
export function replyAllOf(self: string, message: ReplyHeadersRead): ReplyAll {
  const me = addressesIn(self)[0] ?? self.toLowerCase();
  const sentByMe = message.from.includes(me);
  const answers = message.replyTo.length > 0 ? message.replyTo : message.from;
  const first = sentByMe ? message.to : answers;
  const to = unique(first.filter((address) => address !== me));
  const cc = unique([...message.to, ...message.cc].filter((address) => address !== me && !to.includes(address)));
  return { to, cc };
}

function unique(addresses: readonly string[]): string[] {
  return [...new Set(addresses)];
}
