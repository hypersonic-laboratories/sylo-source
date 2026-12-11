# Stopping and interrupting a session in the person's words does not wait for a model

- **PR:** the trusted start
- **Rules:** 176 (one sentence added; no new rule number, no wire change, no client protocol minor, no capability)

Before, "interrupt it, then stop it" went to a turn, and a turn that was pending answered that message instead, or read "it" as a task, so a stop worked about half the time. Now the edge reads the person's own message first (`apps/edge/src/session-control.ts`) and, when the whole message is one interrupt or stop of the session or two joined by `then`, `and` or a comma, carries it out itself.

What it takes: a typed or dictated message (never a tap, a card's answer or an import), from a full device (a browser under a grant is not one), with no file and no reply quote, in a chat that started exactly one run that has not ended. For "it" or "that", also no task of that chat running (then the model decides what "it" is); "stop the session" names the run and is taken either way. Two live runs, none, a run another chat or a device started, a message with anything else in it ("stop it and start one in x", "tell it to stop", "don't stop it"), and any language but English go to a turn as before.

What it does: the steps in order, as the person's own calls (origin `turn`, not limited, a key made from the message's `seq` so the same message is the same call), through the same `code_interrupt` and `code_stop` a device's `remote_interrupt` and `sylo remote stop` use. It sends no words and starts, resumes or allows nothing. A step after a stop that went is not sent, since the run has ended. The message is kept as the person's and given to no turn, to no running turn as a steer, and to nothing that reads a turn's input.

The reply is one fixed message of their Sylo's, a line per step, built only from the host's answers: `Interrupted the Claude Code session in ~/x. It's waiting for your next message.`, `The Claude Code session in ~/x wasn't working, so there was nothing to interrupt.`, `Stopped the Claude Code session in ~/x.`, or, when the host did not do it, `Couldn't reach <computer>, so the session in ~/x wasn't interrupted.` (or `stopped`).
