// The Locked folder's password (client protocol, change `drive_locked`): a device with no biometric or passcode check opens Locked with a password, and a device with one sets,
// changes or removes it. The password and the hash made from it never travel: a device sends a request sealed to the key-release Worker's lock key, which your Sylo only relays and
// cannot open, and the Worker answers sealed to a one-time key the device made for that request (crypto objects spec, rule 307; key release spec, rules 73 to 75).
import * as z from "zod";

const b64u = (max: number, min = 1) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);
const opId = z.string().min(1).max(64);
/** The key-release generation whose lock key a request is sealed to; the lock's `pw.generation` names it. */
const generation = z.int().min(1).max(4_294_967_295);
/** A password request sealed to the Worker's lock key: 120 bytes, base64url (crypto objects spec, rule 307). */
const requestText = z
  .string()
  .length(160)
  .regex(/^[A-Za-z0-9_-]+$/);

/** The most a `lock-pw` statement takes as base64url text: a few hundred bytes of CBOR with a signature, with room. */
export const LOCK_PW_STATEMENT_MAX = 4096;
const statement = b64u(LOCK_PW_STATEMENT_MAX);

/** The password wrap kept in the lock's public record (rule 307): its salt (16 bytes), the wrap (64 bytes) and the key-release generation it was made under. */
export const lockPasswordRecordSchema = z.strictObject({
  generation,
  salt: z
    .string()
    .length(22)
    .regex(/^[A-Za-z0-9_-]+$/),
  wrap: z
    .string()
    .length(86)
    .regex(/^[A-Za-z0-9_-]+$/),
});
export type LockPasswordRecord = z.infer<typeof lockPasswordRecordSchema>;

// A device tries a password: the request is `h` and a one-time key sealed to the Worker's lock key. Answered by one `lock_pw_result` with this `requestId`.
export const lockPwOpenFrameSchema = z.strictObject({ type: z.literal("lock_pw_open"), requestId: opId, generation, request: requestText });
// A device with the lock open asks whether the lock has a password and what number its next statement carries. Answered by one `lock_pw_result`.
export const lockPwStateFrameSchema = z.strictObject({ type: z.literal("lock_pw_state"), requestId: opId });
// A device sets or changes the password: the `lock-pw` statement its presence key signed (naming the request by its hash) and the request. Answered by one `lock_pw_result`
// holding the Worker's answer, with which the device wraps the lock's secret and then sends `lock_pw_keep`.
export const lockPwSetFrameSchema = z.strictObject({ type: z.literal("lock_pw_set"), requestId: opId, generation, statement, request: requestText });
// A device keeps the wrap it made from the Worker's answer in the lock's public record. Answered by one `files_result`.
export const lockPwKeepFrameSchema = z.strictObject({ type: z.literal("lock_pw_keep"), opId, ...lockPasswordRecordSchema.shape });
// A device removes the password: the `lock-pw` statement its presence key signed. Answered by one `files_result`.
export const lockPwRemoveFrameSchema = z.strictObject({ type: z.literal("lock_pw_remove"), opId, generation, statement });

export const lockPwCodes = ["no_keys", "unavailable", "invalid", "refused", "not_here"] as const;
const outcomes = ["ok", "wrong", "wait", "off", "not_set", "stale", "set", "state", "refused"] as const;

// The answer to a request of the password's. `answer` is `t` sealed to the request's one-time key (for `ok` and `set`); `left` the wrong tries before the password is turned off;
// `seconds` how long until the next try; `stale` that the request was made more than five minutes from the Worker's clock, or was tried before, and counted for nothing; `set`, `seq`, `generation` and `off` say the lock's state.
export const lockPwResultFrameSchema = z
  .strictObject({
    type: z.literal("lock_pw_result"),
    requestId: opId,
    outcome: z.enum(outcomes),
    answer: b64u(256).exactOptional(),
    left: z.int().min(0).max(20).exactOptional(),
    seconds: z.int().min(0).max(4_294_967_295).exactOptional(),
    set: z.boolean().exactOptional(),
    seq: z.int().min(0).max(4_294_967_295).exactOptional(),
    generation: generation.exactOptional(),
    off: z.boolean().exactOptional(),
    code: z.enum(lockPwCodes).exactOptional(),
  })
  .refine((result) => (result.answer !== undefined) === (result.outcome === "ok" || result.outcome === "set"), { message: "an answer exactly for ok and set" })
  .refine((result) => (result.code !== undefined) === (result.outcome === "refused"), { message: "a code exactly for a refusal" })
  .refine((result) => (result.outcome === "state") === (result.set !== undefined && result.seq !== undefined && result.off !== undefined), {
    message: "the state exactly for state",
  });

export type LockPwOpenFrame = z.infer<typeof lockPwOpenFrameSchema>;
export type LockPwStateFrame = z.infer<typeof lockPwStateFrameSchema>;
export type LockPwSetFrame = z.infer<typeof lockPwSetFrameSchema>;
export type LockPwKeepFrame = z.infer<typeof lockPwKeepFrameSchema>;
export type LockPwRemoveFrame = z.infer<typeof lockPwRemoveFrameSchema>;
export type LockPwResultFrame = z.infer<typeof lockPwResultFrameSchema>;

/** The client frame types this capability adds. */
export const DRIVE_LOCKED_PW_CLIENT_FRAMES = ["lock_pw_open", "lock_pw_state", "lock_pw_set", "lock_pw_keep", "lock_pw_remove"] as const;

/** Every frame of the capability a device sends. */
export type LockPwFrame = LockPwOpenFrame | LockPwStateFrame | LockPwSetFrame | LockPwKeepFrame | LockPwRemoveFrame;
