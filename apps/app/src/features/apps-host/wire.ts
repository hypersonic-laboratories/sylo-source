/**
 * What crosses between the outer document's relay (./document.ts) and the host (./bridge.ts), as one string with a one-letter front. Nothing but a
 * string crosses toward the host, so its size is a length and its shape is JSON the host parses itself, never an object an app built:
 *
 *   "c" + the app's message as JSON         a call (the relay writes this; a view that has the native channel in the app's own frame can write it too,
 *                                            and it is then checked exactly the same: the bridge treats every message as the app's)
 *   "o" + the id of a message past the size limit   (the relay refuses to send the message itself)
 *   "n" + a directive's name                the outer document's policy refused something the app tried
 *
 * Anything else is dropped without a reply.
 */
export const WIRE = { call: "c", oversize: "o", notice: "n" } as const;
