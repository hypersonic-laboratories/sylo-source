# The person's words carry authority, decided only in `remoteSessions`; stops never need it

- **PR:** #2578, on top of the change `project-folder-names.md` (bare folder names include `code_folders`)
- **Rules:** 175 and 176 amended in place; no new rule number, no wire change, no client protocol minor, no capability

Two trials on staging found a person who read a page in a chat and then said "tell it to also add a second line" got a refusal from a layer that was never meant to judge their own words: the loop's held-back bar (a step a check sent back, once outside content is in view), the command's `persons` test (false in that step), and, since #2539, the rule that a send's session folder be named. Each was right for words the model wrote. This change leaves that one decision to `remoteSessions` (`apps/edge/src/remote-commands.ts`), which already compares the text with the person's own words as it reads them again at the send.

- The held-back bar (`syloAgentTool`, now `mayRunHeldBack`) also admits a line whose action declares a boolean `their-words`, sets it and sets no `text`, read by the catalogue's own flag parser. Anything else is refused as before.
- A follow-up turn records which of the person's messages the turn it follows answered (`claimedFrom`, now for every kind of follow-up when that turn was theirs), and `Turns.followedOwn` / `followedSaid` give them back; the edge reads `--their-words` for a follow-up from them, through the one reader (`wordsOfTheirOwn`).
- In limited work a send goes to the session whose folder their words name, or to the only run that has not ended which this chat started (`RunRecord.chat`, from the work's source; the main chat is the empty thread). A device's start, a routine's and an app's belong to no chat.
- A start in the mode that asks nothing is refused in limited work before any host call (`detail` `mode`); the refusal reads as a start's.
- `interrupt`, `stop` and `answer --deny` no longer ask who is working: they only take power away.
- `send`, `start` and `resume` ask `persons` only for `--text`; with `--their-words` the question is whether the work has words of the person's own.
- The text that goes is the person's messages, then the provenance line (`(Sent on from the person's chat with their Sylo, in their own words.)`), so every title made from a first line is what they said. Runs started before this keep their titles.
- The limited refusal's hint reads `Send it again with --their-words; that gives the person's own message.`; no refusal says to open a new chat.
