/** The live view's connection to the edge: the platform's WebSocket, which takes the session and token as offered subprotocols on every platform. */
import type { ViewSocket, ViewSocketFactory } from "@/core/browser/neko";

export const viewSocket: ViewSocketFactory = (url, protocols) => new WebSocket(url, protocols) as unknown as ViewSocket;
