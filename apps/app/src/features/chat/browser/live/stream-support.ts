/**
 * Whether this window can show the live view at all: the view is a WebRTC stream, and the web view of the Linux app (WebKitGTK as the distributions build it)
 * has no `RTCPeerConnection`, so a connection there can never start: the view asks the box for pictures instead (`pictures` in core/browser/views.ts). A page outside a window (a test) is taken to support it.
 */
export const canStream: boolean = typeof window === "undefined" || typeof RTCPeerConnection !== "undefined";
