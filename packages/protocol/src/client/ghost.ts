// Ghost chat (client protocol rules 1127 to 1134, capability `ghost`): a side chat the person chose, before its first message, to leave nothing behind. The app holds the
// transcript; your Sylo's object holds a working copy in memory only and answers `ghost_lost` when it does not hold the ghost a message names (it was evicted, hibernated or
// restarted), whereupon the app sends the same message again with the transcript it holds. No frame here is kept, listed, searched, counted into a thread or told to any
// connection but the one that opened the ghost.
import * as z from "zod";

export const GHOST_CLIENT_TYPES = ["ghost_send", "ghost_sync", "ghost_close"] as const;
export const GHOST_SERVER_TYPES = ["ghost_reply", "ghost_lost"] as const;

/** The most messages a re-sent transcript may carry: the newest, newest last; the app drops older ones before sending. */
export const GHOST_CONTEXT_MESSAGES = 80;
/** The most code points of one message's words, in a send or in the context. */
export const GHOST_WORDS_MAX = 8000;
/** The most code points of a whole re-sent transcript, so a frame is refused rather than cut. */
export const GHOST_CONTEXT_CHARS = 120_000;
/** The most ghosts one object holds at once: the oldest is let go past it, and its owner is told on its next message (`ghost_lost`). */
export const GHOST_HELD_MAX = 8;

const ID = /^[A-Za-z0-9_-]{8,40}$/;
const length = (text: string): number => [...text].length;
const words = z
  .string()
  .min(1)
  .refine((text) => text.isWellFormed() && length(text) <= GHOST_WORDS_MAX, `1 to ${GHOST_WORDS_MAX} code points`);

/** What a failed answer says: no model, the account's day is spent, or the model could not be reached. */
export const ghostCodes = ["unavailable", "out_of_sparks", "failed"] as const;
export type GhostCode = (typeof ghostCodes)[number];

export const ghostLineSchema = z.strictObject({ from: z.enum(["person", "sylo"]), text: words });
export type GhostLine = z.infer<typeof ghostLineSchema>;

/**
 * A message in a ghost (rule 1127). `before` is how many messages the app holds ahead of this one: 0 opens the ghost, and a ghost an object does not hold when `before` is
 * more than 0 is answered `ghost_lost` unless `context` carries them (rule 1129).
 */
export const ghostSendFrameSchema = z
  .strictObject({
    type: z.literal("ghost_send"),
    ghost: z.string().regex(ID),
    id: z.string().regex(ID),
    text: words,
    before: z.int().min(0).max(10_000),
    /** The person chose "Read my memory" when they opened the ghost: this ghost may read their memory (never write it). Fixed for the ghost; absent is off. */
    memory: z.boolean().exactOptional(),
    /** The person turned Uncensored on for this ghost before its first message (sent only on a connection that speaks `uncensored`): its turns are answered by that model, and never by the turn model. Fixed for the ghost; absent is off. */
    uncensored: z.boolean().exactOptional(),
    context: z.array(ghostLineSchema).max(GHOST_CONTEXT_MESSAGES).exactOptional(),
  })
  .refine((frame) => (frame.context ?? []).reduce((sum, line) => sum + length(line.text), 0) <= GHOST_CONTEXT_CHARS, { message: "the context is too large" });

/** The app asks for the reply to its last message after a connection was lost (rule 1130): answered `ghost_reply` as it stands, or `ghost_lost`. */
export const ghostSyncFrameSchema = z.strictObject({ type: z.literal("ghost_sync"), ghost: z.string().regex(ID), id: z.string().regex(ID) });

/** The person closed the ghost, or the app is quitting (rule 1133): the object lets go of its copy. Answered with nothing. */
export const ghostCloseFrameSchema = z.strictObject({ type: z.literal("ghost_close"), ghost: z.string().regex(ID) });

/** The reply to the message `id`, whole as it stands (rule 1128); `final` once it is finished, and `code` instead of words when it could not be made. */
export const ghostReplyFrameSchema = z
  .strictObject({
    type: z.literal("ghost_reply"),
    ghost: z.string().regex(ID),
    id: z.string().regex(ID),
    text: z.string().max(GHOST_WORDS_MAX * 4),
    final: z.boolean(),
    code: z.enum(ghostCodes).exactOptional(),
  })
  .refine((frame) => frame.code === undefined || frame.final, { message: "a code ends the reply" });

/** This object does not hold the ghost (rule 1129): the app sends the message `id` again with its transcript, or, for a `ghost_sync`, says the reply is gone. */
export const ghostLostFrameSchema = z.strictObject({ type: z.literal("ghost_lost"), ghost: z.string().regex(ID), id: z.string().regex(ID) });

export type GhostSendFrame = z.infer<typeof ghostSendFrameSchema>;
export type GhostSyncFrame = z.infer<typeof ghostSyncFrameSchema>;
export type GhostCloseFrame = z.infer<typeof ghostCloseFrameSchema>;
export type GhostReplyFrame = z.infer<typeof ghostReplyFrameSchema>;
export type GhostLostFrame = z.infer<typeof ghostLostFrameSchema>;
