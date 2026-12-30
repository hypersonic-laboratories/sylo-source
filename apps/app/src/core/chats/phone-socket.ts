// The chats' sockets as a phone opens them (the chats spec, rules 12 and 37): the pass or the proof goes in a header, which React Native's own socket takes as
// its third argument. A browser's takes none: the desktop app's window offers it as a subprotocol instead (rule 37, from 1.4), and a browser tab opens none.
import { CHAT_PASS_HEADER, CHAT_PASS_OFFER, CHAT_SUBPROTOCOL, CHATS_PROOF_HEADER, CHATS_PROOF_OFFER } from "@sylo/protocol/chat";
import type { SocketLike } from "../chat/connection.ts";
import type { OpenSocket } from "./live-socket.ts";

type PhoneSocket = new (url: string, protocols: readonly string[], options: { readonly headers: Readonly<Record<string, string>> }) => SocketLike;

export const openPhoneSocket: OpenSocket = ({ url, headers }) => new (WebSocket as unknown as PhoneSocket)(url, [], { headers });

/**
 * The desktop app's window: its web view sets no header on a socket, so it offers `sylo.chat` and the pass (`sylo.pass.`) or the proof (`sylo.proof.`) beside it,
 * which the edge takes from the window's two origins alone and never echoes.
 */
export const openWindowSocket: OpenSocket = ({ url, headers }) => {
  const pass = headers[CHAT_PASS_HEADER];
  const proof = headers[CHATS_PROOF_HEADER];
  const offer = [...(pass === undefined ? [] : [`${CHAT_PASS_OFFER}${pass}`]), ...(proof === undefined ? [] : [`${CHATS_PROOF_OFFER}${proof}`])];
  return new WebSocket(url, [CHAT_SUBPROTOCOL, ...offer]) as unknown as SocketLike;
};
