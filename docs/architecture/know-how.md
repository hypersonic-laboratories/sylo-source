# What your Sylo learns about working with you

> **Deep-gated.** This change reads the person's own chat in a background model call, keeps what it learns sealed, and puts it in the prompt. It
> touches the sealed store, what is sent to the model provider, what leaves the Durable Object and what is logged.

Your Sylo reflects twice a day on how to work with the person better.

## What it does

- **Twice a day**, while the object is awake with the person's keys held and no turn or run working, `KnowHowDesk` (`apps/edge/src/know-how-desk.ts`)
  asks the background model once: the lines already kept and the latest 60 sendable messages of the main thread after the last mark go in (120 are read, so that up to 60 remain once the checks have left some out), and a few lines to
  add, confirm or drop come out. No day of its own: its calls are booked by the account's `mepedia` guard, and the account's day alone bounds them.
  Nothing runs while the object sleeps, and nothing about the person is kept outside the sealed record but numbers (the last run's time, the failed tries).
- **Nothing is believed on the model's word** (`packages/loop/src/know-how.ts`, pure). A line to add must cite messages of the person's that show it;
  must pass the sensitive floor, the identifier, link and order checks, and the person's left-out topics; must not repeat a kept line or a forgotten
  one; and must fit. A line to drop must cite a message of the person's newer than the line. An answer that is not exactly the asked object changes
  nothing.
- **What the model is shown**: not a message the sensitive floor flags, none with an address, number, link, command or order to a model, none under a left-out topic,
  none a sensitive fact rests on, none from a side thread, run, card or import, and not your Sylo's reply to any of them. Chat goes in a fenced JSON
  block, as data.
- **The record** is one sealed `know-how` record in the scope `core` (at most 24 lines of 140 code points; a line's text, kind, times and a count of
  confirmations; the fingerprints of up to 40 forgotten lines, no words). It is sylo-only: never in the outbox, never at the backend, and listed in
  the export's record map.
- **The prompt**: `way` lines fill the AGENTS.md slot (400 tokens) and `tool` lines the TOOLS.md slot (240 tokens), 640 in all. When they would not
  fit, the least confirmed and oldest go first; a line not confirmed in 90 days goes. Remember off turns both reflection and the prompt fill off.
- **The person sees and forgets it** in Settings, Learned (not a tab): the lines, when it last looked back, Forget on each and Forget all. The wire
  is `know_how_get`, `know_how_forget` and `know_how` (client protocol 1.76, rules 815 to 818). A forgotten line is not written again.

## Logs and errors

A line's words are the person's content. Log events (`know_how.reflect`, `.list`, `.forget`, `.unread`) hold outcomes, codes and counts only; the error
tracker is handed errors that hold none of the chat.

## Tests

`packages/loop/src/know-how.test.ts` (the cap, the drop on a correction, the sensitive exclusion), `apps/edge/src/know-how-desk.test.ts` (the schedule,
what is sent, holds), `sealed-know-how.test.ts` and `know-how-wire.test.ts` (sealed, locked, the wire), `packages/protocol/src/client/know-how.test.ts`
and the vectors, and the app's `features/settings/learned` tests. The live model run is owed: every test here uses a scripted model.
