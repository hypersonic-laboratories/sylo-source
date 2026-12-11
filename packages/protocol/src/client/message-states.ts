// What became of the person's messages at your Sylo, told after the `ack` (the client protocol, rules 1012 to 1014): Delivered, when a message reached the
// conversation and waits for the loop, and Read, when the model started on it. Sent is the `ack` itself. The frame carries seqs and a word, never content, so
// it is safe in a log line as a count.
import * as z from "zod";

/** The minor that added `message_state` (rules 1012 to 1014). */
export const MESSAGE_STATE_MINOR = 170;

/** The most seqs one `message_state` names, and the most messages the server keeps a state for (rule 1014). */
export const MAX_MESSAGE_STATES = 64;

/** The states the server tells after `ack`, lowest first: a state never goes back down (rule 1013). */
export const messageStates = ["delivered", "read"] as const;
export type MessageState = (typeof messageStates)[number];

/** What a connection holds of one of the person's messages: `sent` is its own `ack`, the rest is told by `message_state`. */
export type MessageReceipt = "sent" | MessageState;

const RANK: Readonly<Record<MessageReceipt, number>> = { sent: 0, delivered: 1, read: 2 };

/** The higher of two receipts; a missing one is lower than any. */
export function higherReceipt(a: MessageReceipt | undefined, b: MessageReceipt | undefined): MessageReceipt | undefined {
  if (a === undefined) {
    return b;
  }
  return b === undefined || RANK[a] >= RANK[b] ? a : b;
}

const seq = z.int().min(1);

/**
 * Messages of the person's that reached `state` (rule 1012), in the order of their seqs and none twice, at the server's clock. Sent to every connection of
 * minor 170 or more, and in the sync for the latest messages it keeps a state for (rule 1014).
 */
export const messageStateFrameSchema = z
  .strictObject({
    type: z.literal("message_state"),
    state: z.enum(messageStates),
    seqs: z.array(seq).min(1).max(MAX_MESSAGE_STATES),
    at: z.int().min(0),
  })
  .refine((frame) => frame.seqs.every((each, index) => index === 0 || (frame.seqs[index - 1] ?? 0) < each), { message: "seqs ascending, none twice" });

export type MessageStateFrame = z.infer<typeof messageStateFrameSchema>;

/** The server's frame of this minor, by type, which the codec and `typeMinors` register. */
export const MESSAGE_STATE_SERVER_TYPES = ["message_state"] as const;
