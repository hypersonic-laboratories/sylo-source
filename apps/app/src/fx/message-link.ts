/**
 * A link a reply makes to an older message of the conversation, `sylo://message/41` or `sylo://message/41?thread=side-1` (what `sylo note search`
 * gives for a message it found): tapping it opens Chat at that message. Nothing else of the scheme is a link: the address is read strictly (digits,
 * and a thread id as the protocol makes them), so a reply can send a tap only to a message of this conversation and never to anywhere else.
 *
 * The opener is set by Chat (it is the part that knows how to scroll to a message); until it is, the link is not one.
 */

/** Where the link points: the message's seq, in the main thread or in the side thread `thread`. */
export type MessageLink = { readonly seq: number; readonly thread?: string };

const LINK = /^sylo:\/\/message\/([1-9][0-9]{0,8})(?:\?thread=([A-Za-z0-9_-]{1,64}))?$/;

/** The message an address names, or undefined when it is not exactly such an address. */
export function messageLinkOf(href: string): MessageLink | undefined {
  const found = LINK.exec(href);
  if (found === null) return undefined;
  const seq = Number(found[1]);
  return found[2] === undefined ? { seq } : { seq, thread: found[2] };
}

let opener: ((link: MessageLink) => void) | undefined;

/** Chat's way of opening a message in context. */
export function setMessageLinkOpener(open: ((link: MessageLink) => void) | undefined): void {
  opener = open;
}

/** Opens the message `href` names and says so; false for anything else, or while Chat has not said how. */
export function openMessageLink(href: string): boolean {
  const link = messageLinkOf(href);
  if (link === undefined || opener === undefined) return false;
  opener(link);
  return true;
}

/** An address of this app's own scheme that is not exactly a message's: it opens nothing, so it is never drawn or offered as a link. */
export function deadAppLink(href: string): boolean {
  return /^sylo(?:-[a-z]+)?:/i.test(href) && messageLinkOf(href) === undefined;
}
