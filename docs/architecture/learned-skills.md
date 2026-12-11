# Learned skills: the loop around the skills your Sylo makes

> **Deep-gated.** This change writes into the bundle registry with no turn behind it, reads the person's messages in a background model call, and keeps
> a sealed record.

The loop follows Hermes Agent's: its agent saves how it did a class of task as a skill, a background review creates and patches skills on its own, and
a curator retires the ones nobody uses (NousResearch/hermes-agent, MIT: `agent/background_review.py`, `tools/skill_manager_tool.py`,
`tools/skill_usage.py`, `agent/curator.py`). What was adapted from it is listed in [`packages/loop/NOTICE`](../../packages/loop/NOTICE).

## What was already here

Your Sylo writes a skill for one person when they ask it to learn something: a made bundle of kind `skill` (`sylo bundle draft`, `put`,
`check`, `install`; the guide `create-a-skill`), in the bundle standard's fixed layout, found by `sylo skill search` and by the line after a message that
names a skill whose words match. What was missing is the loop: nothing proposed a skill on its own, nothing fixed one that turned out wrong, nothing
recorded which skills are used, and nothing retired one.

## What this adds

- **A review** (`packages/loop/src/learned-skills.ts`, `apps/edge/src/learned-skills-desk.ts`). It comes due once the person's own work has run 10
  commands since the last one (Hermes's `skills.creation_nudge_interval`), and a skill a turn wrote itself sets the count back. One background-model call
  is shown the skills your Sylo made, the recent pieces of work, and the person's own messages; it answers with at most one new skill and two rewrites, as
  JSON. Code writes the files in the fixed layout and installs them through the registry's own check.
- **The record of use**: for each made skill, who made it (the review, or a turn at the person's word), how often work read it, when last, and how much of
  that work ended done. A read is counted where an installed skill is read (`modeSkills`).
- **The upkeep**, with no model: a skill the review made that has gone 14 days unread is stale, and after 30 it is taken out of the registry and kept
  whole in an archive, to be put back as it was (`restore`). It runs at most weekly, and only when nothing has worked for two hours. Its first sight of an
  account starts the clock, so nothing is retired before one whole interval.

## What a review is shown

| | Hermes | Here |
|---|---|---|
| The work | The whole conversation, tool results included, replayed to a copy of the agent | For each piece of work: the commands it ran, in order, how it ended, and the skills it read. A command is its name and the names of the flags it was given; a flag's value is shown only where the person wrote that very value in a message the review reads anyway, and `…` stands for any other (`shownCommand`). Only commands of the catalogue's own (an app the person installed names its own, which are words from outside); a command that failed or was refused is not shown. Never a result |
| The person | Everything they wrote | Their own messages, through the reflection's window with secrets, links and left-out topics taken out |
| Your Sylo's replies | Shown | Not shown: a reply can restate a page or a mail the turn read |
| How it writes | Calls `skill_manage` itself, up to 16 steps | Answers once; code checks each proposal and writes the files |

A skill is read later as advice by a turn that may act on it, so what reaches one matters. A page or a mail the work read is not among what the review is
shown, and a skill that holds outside words is not shown to it at all, which is why a skill the review writes is never marked as holding them.

**Flags and their values.** The first version showed command names alone, so a skill could say which commands ran and not how. Now the review sees which
flags each command was given: the ones the call typed, never one the command line filled in with its default and never one only the host's own commands
pass (`givenFlags`). A command is held when it ran and answered, by the command itself, so a failed or refused call adds nothing and no flags are paired
with a name after the fact. A value is the hard part: it may be the person's own words ("Lisbon bakeries") or what a page put there. The rule is that a
value is shown only when it is found as whole words, whatever its case, in a message of the person's that this very work answers (the messages its turn
took, or the one that started its task), as the review is shown them: at least 3 and at most 80 characters, with no quote in it and no secret's shape.
"cat" is not said by "categorise", nor "100" by "1000", and what they wrote for other work says nothing of this one. So the review learns nothing it was
not already shown; it learns which flag carried it. Everything else is `…`, and the instruction tells the model to say in words what goes there and never
to guess. The flags are held in memory while the work runs and are never kept as they were given: when the work ends each command is kept as the line the
review may be shown, and the record's reader takes back only lines of that exact shape (`SHOWN_COMMAND`). At review time each kept value is read against
the messages again (`recheckedCommand`): one whose message the person has since put under a topic they leave out, or deleted, is shown as `…`. Work that
ended just before everything was forgotten keeps nothing. They go with the keys.

## What a proposal must pass

Grounded in work the call was shown, and a new one in a message of the person's too; a rewrite only of a skill the call was shown whole, which is one the
work read and the person did not pin; an id of lower-case words that nothing else has; only commands the command line offers; no order to a
model, no injection shape, no secret (`readsAsInstruction`, the core memory scan, `carriesSecret`); headings of one line. Then the bundle check
(`checkBundle`), as for any install. At most 24 of the review's own skills are alive at once.

## The person's own skills: offered, never written

A skill a turn wrote at the person's word is theirs, and once a turn rewrites one of the review's it is theirs too. Hermes's review patches any skill that
was in play. Here the review may propose a rewrite of the person's skill when the work read it, and that rewrite passes every check a written one does,
but it is only kept: at most 3 wait, one for a skill, each for 30 days. The list after a message says how many wait, by a count alone, and
`sylo skill made` lists them.

Nothing is applied unseen. `sylo skill made --name <id>` prints the rewrite whole beside the skill as it stands, and `sylo skill accept` applies only a
rewrite that was read that way since it was proposed (`unread` otherwise): the model has to have fetched the text it is asking the person about. A rewrite
is kept with the version of the skill it was proposed against and applies to that version alone: one whose skill was rewritten, pinned, archived or
removed since is dropped, never written over the newer text, and a turn's own write of the skill drops what waited at once. `accept` writes through the
registry's check (the skill stays theirs) with the version before kept first, so a failure after the install leaves neither a rewrite that would apply
twice nor a skill with nothing to go back to; when the registry cannot take it now, everything is as it was. `sylo skill dismiss` drops one.

Every rewrite that waits, and every version kept to go back to, is dropped when the person has everything forgotten or turns Remember off; one whose call
was out across either is never kept. Forgetting clears the sealed record whether or not the account has learned skills at that moment, and deletes bytes
that are no record. The skills themselves and the archive stay: they are theirs to remove.

## Pin, the archive, and going back

- **Pin** (`sylo skill pin`, `--off` to undo). A pinned skill is never archived by the upkeep, never rewritten by the review, and no rewrite of it is
  offered: its body is not shown to the review at all, and the write re-reads the pin in its own step, so one pinned while the review's call was out is
  left alone. Pinning drops a rewrite that waited for it.
- **The archive** is listed by `sylo skill made` with each skill's title and day, and `sylo skill restore` puts one back as it was. It says so, in fixed
  words, when the id is in use now or the registry refuses; a registry that can't be opened is said as that (`unavailable`), never as a limit.
- **Going back** (`sylo skill back`). `sylo bundle back` returns only a Hub app to its last version, so a made skill had no undo. Now the files of a skill
  as they stood before each rewrite (the review's, one the person accepted, or a going back) are kept in the record, newest first: five for a skill and
  48 across all of them, the oldest of every skill's going first past that (Hermes keeps a ledger of every change with a rollback per entry; this is the
  same reach for a hosted record). `back --version n` installs version `n` (1, the default, the newest) as the next version and keeps what it replaced
  as the newest kept: run twice with 1, it returns to where it was. The skill is theirs from then on. A version that held words from outside comes back
  marked so. A turn's own rewrite of the skill drops the versions kept: `back` never jumps over it to an older one.
- **Nothing outlives its skill.** When the person takes a made skill out (their device, or `sylo bundle remove`) the registry tells the desk in the same
  step, and its line, the rewrite that waited, the versions kept and any archived copy go. The archive keeps an archived skill whole and nothing else
  of it. The weekly upkeep sweeps whatever is still kept for a skill that is not installed, and a rewrite past its days, so a new skill under an old id
  starts with nothing to go back to.

Every one of these changes is made only in a turn the person's own message started (`#learnedPart` in `sylo.ts`, as `sylo memory write` is gated): a task
and a routine's run are refused. A thumbs-up on an offer counts as the person's turn, as it does for `sylo memory write`. A turn with outside
content in view may still pin and dismiss, which write no skill, and may not accept, restore, go back or take a pin off: a skill is changed, and opened
to the review again, on the person's word, never a page's. `sylo skill made` only reads, and any work may run it; when it names a skill that holds words
from outside it marks the work as having read some, as `sylo bundle list` does.

## A skill that holds words from outside

A made skill is marked as holding outside words when the work that drafted, wrote or installed it had content from outside in view. The work's stance is `own` whatever it read, so the mark is read from what the work
has in view (`PodWork.outside`, `#workOutside`), for skills alone. A marked skill is not shown to the review, is
not named after a message, opens with a line saying its words are someone else's when read, and marks the work that reads it.

## Finding a made skill

A made skill was found by the hint after a message whose words matched it, and by `sylo skill search`. Hermes lists every skill in its system prompt. The
commands spec's rule 186 keeps skill names out of the cached prefix, so here the list rides after the message instead (`madeSkillsBlock`): where the
account has learned skills, every message of the person's and every task's brief is followed by the skills your Sylo made, each with its title and its one
line, the one work read last first, under the instruction to read one before work it covers. At most 12 skills and 320 tokens for one message, held by
`madeSkillsBlock` and pinned at every size by `prompt-measure.test.ts` (`pnpm prompt:measure` prints it); past that it says how many more there are. A
skill that holds outside words is not named there (its title is words from outside), nor one whose title or line reads as an order.

What it is, exactly: the list is attached to a turn whose input is one text message and to a task's first launch that is not a browser's, not to every
message. It is kept with the turn like anything else added after a message, so later turns replay it as it was: the cap is for each message, not for the
request, and a skill removed since, or an old count of rewrites waiting, is still in the history until the window moves past it.

## How it differs from Hermes

Here code writes the layout, so it cannot be broken; a skill of the review's holds no outside words; the person's Remember setting and left-out topics
hold (nothing done or said with Remember off is ever read, and a review whose call is out when everything is forgotten writes nothing); an archived
skill is kept whole and sealed; the skills a turn made at the person's word
are never retired; the review's own skills are capped.

Also different, by choice or not built here: the review cannot patch a span, only rewrite a skill whole; it writes no `references/` files; a rewrite of
the person's own skill waits for their word, where Hermes applies it (a choice); there is no model pass that merges overlapping skills (Hermes ships its
curator's consolidation off by default, and it is not built here); and the archive, the pin and the waiting rewrites have commands and no screen.

## Open

- **A screen.** The app shows none of this: the commands are the only way to see the archive, pin a skill or accept a rewrite.
- **Consolidation.** Nothing merges two skills that overlap. Hermes's does, when switched on; it is skipped here on purpose.
- **Whose words a value is.** A flag's value is shown when the person wrote the same words in the stretch, which does not prove the command took it from
  them: a page may hold the same words. Nothing new reaches the review either way, since it reads those messages anyhow.
- **The list in history.** A list attached to an earlier message is replayed as it was; nothing rewrites it when a skill is removed.
- **Parallel calls of one command** in one piece of work are each held with their own flags, in the order they answered, which may not be the order they
  were called in.
- **Going back to code before this.** A record whose kept work holds a flag is not read by the code before flags were shown (its lines were names
  alone), and that code never repairs a record it cannot read: rolling back past this change needs the record cleared.
- **A live run.** Every test uses a scripted model; whether flags make the skills better has not been measured.

## The switch, the cost, the logs

`LEARNED_SKILLS` is `"1"` in staging, staging-keyrelease and production and not set elsewhere. Off, nothing is kept or
read. The review keeps no day of its own: its calls are booked by the account's `mepedia` guard, and the account's day alone bounds them. Logs:
`learned_skills.review` (outcome, counts with how many rewrites were kept waiting, spend, duration), `learned_skills.upkeep` (counts) and
`learned_skills.unread`; never an id, a flag or a word of a skill.

## Tests

`packages/loop/src/learned-skills.test.ts` (the files pass the bundle's own check; the request, the answer, which proposals are written; the record; the
upkeep; a command as it is shown, pins, rewrites that wait, going back, the list after a message), `apps/edge/src/learned-skills-desk.test.ts` in workerd
(the cadence, a skill written from the work and the person's words, flags and which values are shown, rewrites, refusals, holds, the day's cap, Remember
off and on, the switch, use counts, stale, archive and restore with its refusals, a rewrite read then accepted, dismissed or forgotten, a rewrite never
applied over a newer version, what forgetting and a removal leave, pin, going back with its mark, and that the review writes over nothing changed
while its call was out), `apps/edge/src/pod-bundles/desk.test.ts` (the mark on a skill written with outside content in view, the removal told
to the host) and `packages/cli/src/namespaces/skill-made.test.ts` (the commands' words, each action with the ways the host can end it, and that a
refusal never holds the id typed). Every test uses a scripted model: the review's
instruction has not been run against a live one, and the wiring in `sylo.ts` has no test of its own.
