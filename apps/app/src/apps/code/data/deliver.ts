/**
 * THE ONE SENDER of a Code message. Every frame a message leaves in (the first words of a new session, a send, a check, a send again) is written here and nowhere else.
 * The frame is the thread's: until the computer has taken one frame of a thread whose target is "start here", every attempt is that start (`remote_start`, answered once per key by
 * the edge and the computer); afterwards, and for every thread that already exists, it is `remote_send`. The message's place in its thread never picks the frame.
 */
import { answerOf } from "../link";
import { noteAnswer, useCode } from "../store";
import type { StartSpec } from "./outbox";
import type { SendAnswer, Transport } from "./transport";

/** `plain`: the first try. `check`: a try that was never answered, asked about before it is sent again. `again`: after the check said the computer does not have it. */
export type Attempt = "plain" | "check" | "again";

/** What the thread says about where its messages go. */
export type Target = { hostId: string; session: string; start?: StartSpec | undefined };

export type Sendable = { key: string; text: string; attached?: readonly string[] | undefined };

export async function deliver(box: { target: Target; born: boolean; transport: Transport }, entry: Sendable, attempt: Attempt): Promise<SendAnswer> {
  const { target } = box;
  // an address nobody gave (no computer, or the cache's id where the session goes) leaves nothing: the outbox waits, it never asks after a frame that went nowhere
  if (target.hostId === "" || target.session === "" || target.session.startsWith(`${target.hostId}.`)) return { state: "not_written", code: "unaddressed" };
  const answer =
    target.start !== undefined && !box.born
      ? await startOf(box.transport, { ...entry, session: target.session, ...target.start })
      : await box.transport.send(
          { hostId: target.hostId, session: target.session },
          {
            key: entry.key,
            text: entry.text,
            attached: entry.attached,
            ...(attempt === "plain" ? {} : { again: attempt === "check" ? ("check" as const) : ("send" as const) }),
          },
        );
  noteAnswer(target.hostId, answer);
  return answer;
}

/** The first words of a session made here go as `remote_start` under the id the device made: over the window's own path when this window is that computer, and any answer but a verdict through the edge under the same key. */
function startOf(transport: Transport, args: Sendable & { session: string } & StartSpec): Promise<SendAnswer> {
  const edge = () =>
    useCode
      .getState()
      .start({
        hostId: args.hostId,
        harness: "claude",
        folder: args.folder,
        text: args.text,
        key: args.key,
        session: args.session,
        ...(args.model === undefined ? {} : { model: args.model }),
        ...(args.attached?.length ? { attachments: args.attached } : {}),
      })
      .then((outcome) => answerOf(outcome, undefined));
  return (
    transport.start({
      hostId: args.hostId,
      key: args.key,
      session: args.session,
      folder: args.folder,
      text: args.text,
      model: args.model,
      attached: args.attached,
    }) ?? Promise.resolve(undefined)
  ).then((answer) => answer ?? edge());
}
