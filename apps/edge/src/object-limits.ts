// The time limits a person's Sylo object holds its own work to, in one place so the workerd tests can shorten them for a suite.

/**
 * An alarm's turns and runs must return within Cloudflare's 15-minute wall clock for an alarm: work still running at 13 minutes is saved and
 * carried on by the next alarm, which leaves a minute to write the checkpoint and set it.
 */
export const SLICE_MS = 13 * 60_000;

/**
 * The longest a whole alarm runs, every step included: well inside the runtime's 900 s, past which the runtime resets the object. A step still
 * running then is left to end on its own, and the alarm asks for another to carry on.
 */
export const ALARM_BUDGET_MS = 13.5 * 60_000;

/** How long the drive (the turns and runs of the slice, and the alarm's background work) may run past the slice's end before it is left. */
export const DRIVE_GRACE_MS = 15_000;

/** The longest one of the alarm's steps before the drive takes (a call's line time, the envelope, routines and reminders coming due). */
export const ALARM_STEP_MS = 60_000;

/**
 * Whether the alarm runs the pod apps' schedules while a connection is open. Each tick is bounded (one registry read, at most two app starts, a turn of the event loop between);
 * turn it off again if a storage reset of a large account's object appears.
 */
export const ALARM_APP_SCHEDULES: boolean = true;

/** A step before the drive that ends within its budget but takes this long is logged with its name (`alarm.step_slow`), as one past it is. */
export const ALARM_STEP_SLOW_MS = 5000;

/** How long a person's message may wait for its turn to start before the turn's end says so (`turn.waited`). */
export const TURN_WAITED_MS = 5000;

/** The longest one of the alarm's background passes takes (a sweep, the feed's run), within what is left of the alarm's budget. */
export const ALARM_PASS_MS = 4 * 60_000;

/** A pass is started only with this much of the alarm's budget left; the passes not started then wait for the next alarm. */
export const ALARM_PASS_ROOM_MS = 10_000;

/** The soonest a background desk's wake or an alarm's leftover background work asks for the next alarm: only what a person waits on arms sooner. */
export const BACKGROUND_FLOOR_MS = 5 * 60_000;
/** The floor when the last event spent its whole budget (`PassBudget`): a history larger than a budget drains at this pace, not a busy one. */
export const BACKGROUND_SPENT_FLOOR_MS = 15 * 60_000;

/** How soon an alarm that left a step running, or passes not started, asks for the next. */
export const ALARM_AGAIN_MS = 30_000;

/** A step left running by an earlier alarm is not started again beside itself until it has run this long: then it is taken for lost. */
export const ALARM_STEP_LOST_MS = 30 * 60_000;

/**
 * One frame, or one desk's write, holding the frames' queue this long lets the frames after it start: a wait upstream that never ends, or a lock
 * whose holder is queued behind the frame waiting for it, then stalls the conversation for seconds, not until the object is reset.
 */
export const QUEUE_HOLD_MS = 10_000;
/** How long a frame waits for the frame its own connection sent before it, before it runs beside it (`InOrderBySender`): a message is never held behind a slow frame. */
export const SENDER_HOLD_MS = 1_000;

/** A connection's `hello` goes ahead of a frame that has held the queue this long, so the device hears `welcome` well inside its silence limit. */
export const HELLO_AHEAD_MS = 1_000;

/** The longest `storage.sync()` is waited for before what needed it fails: a write that is never confirmed holds nothing after it. */
export const STORAGE_SYNC_MS = 10_000;

/** The longest a call to a phone call's own object is waited for. */
export const PHONE_CALL_MS = 20_000;

/** The longest a call between a person's own object and a chat's is waited for, either way. */
export const CHAT_MS = 10_000;
