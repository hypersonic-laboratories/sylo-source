// Whether the person is looking at the app (the client protocol, rule 1018): one client frame, `visibility`, which a device sends as its app goes to the
// background and comes back, and again after each connection it opens. A connection that is hidden stays open, so what it carries (a live browser view) is
// not lost to a second away, but to the server nobody is looking through it: a notification, a payment or a Vault request is asked for as it would be with the
// connection closed. This file is what the frame and its limit share.
import * as z from "zod";

/** The minor that added `visibility` (rule 1018). */
export const VISIBILITY_MINOR = 189;

/**
 * How long the server lets a connection stay hidden before it closes it (rule 1018): the apps keep one for 30 seconds at the most, so what is left of the
 * minute is for a clock that ran late. A connection whose app was suspended by the system, and so never came back to close it, is let go of by this.
 */
export const HIDDEN_LIMIT_MS = 60_000;

/** The app is out of sight (`hidden` `true`) or in front (`false`), a state the connection keeps until it says otherwise or ends (rule 1018). Never answered. */
export const visibilityFrameSchema = z.strictObject({ type: z.literal("visibility"), hidden: z.boolean() });
export type VisibilityFrame = z.infer<typeof visibilityFrameSchema>;

/** The frames of the visibility, by who sends them. */
export const VISIBILITY_CLIENT_TYPES = ["visibility"] as const;
