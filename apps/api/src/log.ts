// Content-free events, one JSON line each on stdout: a name and primitive fields (counts, codes and durations), never request or response
// bodies, headers, rows, ids that name a person, or an error's message. The one address in them is a reviewer's own, a member of the team, on the
// lines that say who read, handled or answered a report to it (`feedback.read`, `feedback.handled`, `feedback.answered`: rule 241).

export type LogEvent =
  | "auth.request"
  | "auth.review_login"
  | "auth.send_limited"
  | "auth.signed_in"
  | "auth.unlisted"
  | "auth.unlisted_ended"
  | "billing.alert"
  | "billing.apple_begin"
  | "billing.apple_error"
  | "billing.apple_lapse"
  | "billing.apple_notification"
  | "billing.apple_reconcile"
  | "billing.apple_sync"
  | "billing.apple_transaction"
  | "billing.apple_unknown_product"
  | "billing.apple_verify"
  | "billing.checkout"
  | "billing.count_failed"
  | "billing.duplicate_subscription"
  | "billing.event"
  | "billing.plan"
  | "billing.portal"
  | "billing.reconcile"
  | "billing.renewal_left"
  | "billing.request"
  | "billing.stripe_error"
  | "billing.unknown_price"
  | "config.invalid"
  | "db.pool_error"
  | "deletion.cancelled"
  | "deletion.failed"
  | "deletion.notice"
  | "deletion.purged"
  | "deletion.renewal_ended"
  | "deletion.renewal_failed"
  | "deletion.requested"
  | "deletion.started"
  | "deletion.sweep_failed"
  | "deletion.swept"
  | "deletion.wipe_failed"
  | "deletion.wipe_waiting"
  | "deletion.wiped"
  | "email.sent"
  | "feedback.answered"
  | "feedback.handled"
  | "feedback.notice"
  | "feedback.read"
  | "feedback.received"
  | "health.failed"
  | "mail.notice"
  | "mail.nudge"
  | "mail.stop"
  | "migrate.applied"
  | "migrate.done"
  | "migrate.failed"
  | "notify"
  | "phone.keys"
  | "phone.refused"
  | "process.fatal"
  | "push.sent"
  | "request"
  | "request.failed"
  | "review.action"
  | "review.close"
  | "server.listening"
  | "server.stopped"
  | "sweep.ended"
  | "counts.rolled"
  | "sweep.failed";

export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;

export interface Logger {
  event(event: LogEvent, fields?: LogFields): void;
}

export function createLogger(write: (line: string) => void): Logger {
  return {
    event(event, fields = {}) {
      write(`${JSON.stringify({ event, ...fields })}\n`);
    },
  };
}
