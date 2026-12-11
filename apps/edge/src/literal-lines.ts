// Which messages of your Sylo's are drawn as literal lines (the client protocol, rule 982): only the edge's own, such as a held call's line (the
// commands spec, rule 149). Every message of your Sylo's is kept through the store's commit, which strips a leading separator from any other, so
// no reply, task note or routine line can look like the edge's line: a model that writes one gets its words drawn as words.

import { isCodeAuthored } from "@sylo/loop/code-reply";
import type { SyloMessage } from "@sylo/loop/store";
import { LITERAL_LINE } from "@sylo/protocol/client/frames";
import { plainDashes } from "@sylo/protocol/client/plain-dashes";

/**
 * The mark the edge puts on a literal line it wrote: a member that is not enumerable, so no frame, record or copy keeps it, and that no text
 * the model writes can make.
 */
const EDGE_LITERAL = "edgeLiteralLine" as const;

/** `message`, which the edge wrote, marked as a literal line to keep as it is. */
export function edgeLiteral<M extends SyloMessage>(message: M): M {
  return Object.freeze(Object.defineProperty({ ...message }, EDGE_LITERAL, { value: true, enumerable: false }));
}

/**
 * `message` as it is kept: the edge's own literal line as it is, and any other with every leading separator stripped and each em dash in its
 * words made a plain hyphen (`plainDashes`: code, inline code, addresses and the quote a reply opens with stay as written). This is the one place every message of
 * your Sylo's passes through on its way to the transcript and to the person (a reply, a task's note or answer folded into a reply, a side chat, a
 * line said outside any turn), so the copy rule that Sylo's words carry no em dash holds whichever path wrote them and whatever the model did.
 */
export function keptSylo<M extends SyloMessage>(message: M): M {
  if (Object.hasOwn(message, EDGE_LITERAL)) {
    return message;
  }
  let text = message.text;
  while (text.startsWith(LITERAL_LINE)) {
    text = text.slice(LITERAL_LINE.length);
  }
  // A message code wrote whole holds the person's own dashes and none of its own: they stay as they typed them.
  text = isCodeAuthored(message) ? text : plainDashes(text);
  return text === message.text ? message : { ...message, text };
}
