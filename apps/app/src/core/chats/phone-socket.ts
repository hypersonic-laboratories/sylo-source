// The chats' sockets as a phone opens them (the chats spec, rules 12 and 37): the pass or the proof goes in a header, which React Native's own socket takes as
// its third argument. A browser's takes none, so nothing of this folder opens one there.
import type { SocketLike } from "../chat/connection.ts";
import type { OpenSocket } from "./live-socket.ts";

type PhoneSocket = new (url: string, protocols: readonly string[], options: { readonly headers: Readonly<Record<string, string>> }) => SocketLike;

export const openPhoneSocket: OpenSocket = ({ url, headers }) => new (WebSocket as unknown as PhoneSocket)(url, [], { headers });
