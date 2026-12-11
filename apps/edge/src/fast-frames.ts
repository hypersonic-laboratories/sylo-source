/**
 * Frames that must not wait their turn in the frames' queue (`InOrder`): a `stop`, and, after a second, a connection's `hello`. The queue
 * runs one frame to the end of its awaits before the next starts, so a stop sent while an earlier frame (from this device or another) is still
 * awaiting would be heard only once that frame ended. A stop touches no stored record in order with the frames before it: it asks the turn or
 * run running now to end, and with nothing running it does nothing (client protocol, rule 31). So it is read and acted on the moment it arrives.
 */

/** The longest text that can be a stop frame: `{"v":1,"type":"stop","runId":"<id>"}` with an id of at most 64 characters, and room to spare. */
const STOP_FRAME_MAX = 160;

/**
 * Whether `message` may be a `stop` frame, by its size and one word of it. A cheap look that decides only whether the frame is decoded ahead of the
 * queue: the decoder, not this, says whether it is a valid stop, and any frame that is not one goes through the queue as every frame does.
 */
export function mayBeStop(message: string | ArrayBuffer): message is string {
  return typeof message === "string" && message.length <= STOP_FRAME_MAX && message.includes('"stop"');
}

/** The longest text a `hello` frame is looked at for: one carries a minor, a seq, a client name and a zone, with room to spare. */
const HELLO_FRAME_MAX = 512;

/**
 * Whether `message` may be a connection's `hello`, by its size and one word of it: the decoder then says whether it is one. A hello waits its
 * turn behind the frames before it for a second at most, then starts out of turn (`InOrder`, `aheadAfterMs`): long enough for the frames ahead,
 * which a hello mostly finds ending, and well inside the silence after which a device gives up on the connection and tries again into the same
 * wait. Its place in the queue still waits for it, so the frames its connection sends after it come after it. It opens the connection from what
 * is already stored, and what a frame ahead commits afterwards reaches the connection like any other message.
 */
export function mayBeHello(message: string | ArrayBuffer): message is string {
  return typeof message === "string" && message.length <= HELLO_FRAME_MAX && message.includes('"hello"');
}

/**
 * Whether `message` may be a data-plane frame a device sends (`data_open`, `data_credit`, `data_close`), by one word of it: the decoder then says whether it is one. These frames
 * start work out of turn, as a stop does: opening a channel waits on nothing stored, and a stream's first paint must not wait behind a slow frame of another conversation.
 */
export function mayBeData(message: string | ArrayBuffer): message is string {
  return typeof message === "string" && message.includes('"data_');
}
