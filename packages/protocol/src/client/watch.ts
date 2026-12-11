// The inbox watch (client protocol, rules 894 to 899, minor 97): a built-in routine whose occurrences look at the person's new mail and tell
// them what matters, in the chat and in a push only their devices open. A device turns it on or off with `watch_set`; the routine it makes is an
// ordinary routine (rules 111 to 120) that a card marks `watch`. The words of the watch are the device's, shown where the person turns it on.

/** The minor that added the inbox watch (rules 894 to 899): `watch_set`, `watch_result` and the `watch` member of a routine card and of a listed routine. */
export const WATCH_MINOR = 97;

/**
 * The minor that made the inbox watch an ordinary routine (rules 987 to 991): a routine card and a listed routine carry `look` (its intent is signed with the
 * background key and no tap), a listed routine carries `origin`, and `hello` carries `locale`. From it `watch_set`, `watch_result` and the `watch`, `cadence` and
 * `plan` members are told to no connection; a connection below it still has them, which the server answers as a shim over the person's routines. It is the minor
 * `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const LOOK_MINOR = 143;

/**
 * The minor that let a device change a routine itself (rule 992): `routine_set`, answered by `routine_set_result`, and `instructions` on a listed routine, the words the
 * person reads and edits. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const ROUTINE_SET_MINOR = 145;

/** The minor that added the cadence of the inbox brief (rule 936): the optional `cadence` of `watch_set` and of a listed routine that carries `watch`. */
export const WATCH_CADENCE_MINOR = 107;

/** The minor that added the morning plan's own switch (rules 894 to 896): the optional `plan` of `watch_set`, and `plan: false` on the watch's listed routine while the person has the plan off. */
export const WATCH_PLAN_MINOR = 133;

/**
 * How often the brief goes (rule 936), which the person sets: `steady` is up to three a day four hours apart and the default, `morning` one a day from 08:00,
 * `urgent` none, so that only what needs them today is told. The loop's inbox watch reads the same tuple.
 */
export const WATCH_CADENCES = ["steady", "morning", "urgent"] as const;
export type WatchCadence = (typeof WATCH_CADENCES)[number];

/** The frames of the inbox watch (rule 895), by who sends them. */
export const WATCH_CLIENT_TYPES = ["watch_set"] as const;
export const WATCH_SERVER_TYPES = ["watch_result"] as const;

/** How a `watch_set` ended (rule 895): done, or refused with one of these codes. A client that doesn't know a code treats it as `unavailable`. */
export const watchRefusals = ["no_mail", "no_keys", "unavailable", "busy", "limit"] as const;
export const watchOutcomes = ["done", "refused"] as const;
