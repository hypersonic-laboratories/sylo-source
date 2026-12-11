# An action on their Mac answers with the window

- **PR:** #pending
- **Rules:** 258 to 261 (new); 153 amended in place. No new code, no wire change, no device-host change, no client protocol minor or capability. All of it is the
  lab capability `mac-state` (`LoopMode.caps`, which lab and the modes made from it carry); in every other mode the `mac` namespace's catalogue, help pages and
  results are unchanged, and its catalogue has none of the flags or the action below.
- **Lane:** desktop (the `mac` namespace), deep-gated as all of that lane is (`docs/OWNERSHIP.md`). The loop's hold of these commands, the trim of earlier windows
  and the op-row readers are the loop lane's code, changed for it; nothing under `apps/desktop` changes.

Until this change an action in a window (rule 153) answered with the Mac's one line, which ends `Look again to see what changed.`, and the model spent a second
call on `sylo mac look` after every click, typing or key. A look was cut by the command line at 8000 characters though a Mac sends up to 20000 (the device-host
spec, rule 12), and nothing read past the cut; nothing waited for an element to show; and every step of a short sequence was a call of its own. With
`mac-state`, the command line does what the cloud browser already does (rules 83 and 255): an action answers with the window as it is once it stopped
changing.

**Rule 258. The window after an action.** After `click`, `type`, `key`, `scroll`, `menu`, and `open` with `--app`, that the Mac answered `done`, the command
looks at that app's window itself, as `sylo mac look --app <app>` does, and answers with the action's line followed by that look, the whole window. No flag is
added to these actions: each would be a flag in the typed tools' lines, which are at their limit (`sylo mac do` takes `--find`, rule 261).

- **When it looks.** The first look 300 ms after the action's answer (macOS draws a click's or a key's effect within a frame or two, and its sheets and menus
  animate in about 250 ms); then another 400 ms after each, while the time since the action's answer and that wait come to 1500 ms at most, three looks at most. Two looks that
  read the same text end it. A window that settled at once costs two looks, one still changing three; a Mac slow to answer a look may leave one. Every look is
  a call to the Mac, so three bounds the relay round trips an action adds.
- **What it answers.** The content line and the Mac's line as before, without the Mac's sentence `Look again to see what changed.`; then one line of ours,
  `The window of "<app>" ` (the app as the command named it, in JSON quotes) and only what was seen: `as it is now, once it stopped changing (its numbers are the
  ones to use next):` when two looks matched; `as it is now, changing between the last two looks (its numbers are the ones to use next):` when they never did;
  `as read once after it (its numbers are the ones to use next):` when the bound left one look; and `as read just after it; a later look failed, so its numbers
  may no longer hold: run sylo mac look before using them:` when a look after the first failed (the Mac may have numbered the window again by then); then the
  last look's text. A look that read is the Mac's latest of the app, so its numbers are the ones the next action's `--ref` names (the device-host spec, rule 14),
  and the numbers of any earlier look are not.
- **No window.** When the look after an action fails (a missing permission, the Mac gone, the app gone), the action still happened: the result is its line
  and `The window could not be read after this: <our words for why> sylo mac look reads it once it can.`, never an error. `open --url` names no app, and
  answers as before.
- **A refusal a look answers.** A call the Mac refused, with nothing done, as `stale_ref` (an earlier look's number), `look_first` (no look in the last
  two minutes) or `obscured` (the window moved, or something covers it) stays that refusal to the model and the loop (its code, message and hint as rule 153
  gives them; nothing was done, so the loop counts nothing as done), and after its error the result adds `Nothing was done.`, the content line, the window's
  line (`as it is now (its numbers are the ones to use next):`) and one look of the window. When that look fails, the refusal is the plain error. Every other
  refusal is the action's error, with no look.
- **Each look is `sylo mac look`'s.** It is made through the same handler code, with each of its checks, by the same op, the device-host spec's own check of
  its arguments, the edge's routing and hold of every Mac call (and its op row in the chat), and the Mac's own rules, under its own idempotency key (the
  command's, then `:look1` to `:look3`, or `:look`), so a resumed run makes each once. A look is a read: no day's count counts it (rule 153's counts are a
  send's and a delete's), and the command line's gate, which an action already passed as `consequential`, is not asked again.
- **Outside content.** The window is outside content, as `sylo mac look`'s answer is (rule 37): before the result is handed back, the command marks the work as
  having read it the way `sylo mac look`'s answer marks it, the record of what the work read kept whole, since that record holds the action's answer with the
  window (`outsideHeard`; a host without that mark marks it as any outside read, `outsideRead`), and in a mode that fences outside content it fences the window
  as it fences `sylo mac look` (`[outside content <id> from mac look: ...]`). Where the host keeps no such marks, no window is shown and the action answers as
  rule 153 says.
- **How long a turn holds it.** The loop holds a `sylo mac` command a turn the person waits on for 3 s, and past that tells the model it is still running on
  their Mac and may be waiting for them there (rule 31). These commands are held for their own run instead, each bounded: an action for 3 s, then the settle
  loop's 1.5 s and 2 s for its last look's round trip (6.5 s; `open --url` 3 s); a look that waits for its `--seconds` and 2 s (at most 32 s); a plain look 3 s;
  `sylo mac do` for 3 s a step (its pause for a wait), then the settle loop's 3.5 s, and a batch whose sum passes 30 s is refused before any step
  (`These steps could take longer than 30 seconds, so no step was done.`). In a turn the person waits on the hold is never past the turn's own ceiling for a call
  (10 s): a command whose bound passes it (a long wait, a `do` of several steps) goes on by itself from there, as any long command does, and is told as still at
  work, `This is still working in their Mac's window (acting, then looking at it, or waiting for what was asked), and hasn't finished yet. It may also be waiting for them to answer on their Mac.`, since its own bound has
  not run out. Past its own bound a command is told as before, still running and maybe waiting for the person (the Mac asking them is what makes a step outlast
  3 s). A task, which nobody waits on, keeps the whole bounds; the default mode's 3 s is unchanged. A message of theirs still lets the turn go on.
- **Earlier windows.** The Mac numbers an app's elements again at each look, so in what a run reads, every window of an app but the latest is read as what came
  before it in its result (our lines and the Mac's line of what was done, kept by the command) and `The window of "<app>" that was here is left out: its numbers no
  longer hold. The latest window of it is further on; use that, or run sylo mac look again.` A window is known by the form the command that showed it set on its
  result for the loop alone (the app, and what came before the window), never by any line of a result's text, which can hold anything a page, a mail or a note
  says; a result cut by a trim or a save drops its form, as it drops a page's. Only a run whose command line is lab's with `mac-state` reads windows this way: the
  default mode's results and the browser's are trimmed as before. A window is cut once a later one of its app is in view, so each new window cuts only the one
  before it; the call that does it is not counted as one that rebuilt its messages (the cache watch counts the trims' cuts before the windows are read so).
- **The op rows.** Every look writes its op row, as any look does. The digest a turn reads (`Your Mac actions`) and the rows the reply check reads leave out a
  `done` look of the same app right after a `done` click, type, key, scroll, menu or open (or after such a look), so the looks after an action never crowd the
  acts out of their bounds; a look after anything else, and any refused or failed one, stays. That reading is by the rows alone, as the rows say nothing of who
  made a look, so it also leaves out a look the model made right after its own action, whose row says only what was listed. A turn reads the op rows only in a
  mode that checks its claims against them (lab's); the default mode reads none, so this changes nothing there.
- The result is at most 20000 characters (the most any action's output is, rule 35's); the window is fitted into it as rule 260 says.

**Rule 259. A look that waits.** `sylo mac look` also takes `--wait-for` (up to 100, on one line), not with `--find` or `--ocr`, and `--seconds` (1 to 30, 5
unless set) only with `--wait-for`; anything else is `invalid_flag_value`, `sylo mac look takes --wait-for without --find or --ocr, and --seconds only with
--wait-for.`, before any call. It looks with `--find <the words>` at once and then each second, while the next look would start within `--seconds`, until the look
lists an element (a line of the Mac's that starts with an element's number). Either way it answers with that look, after the content line and one line of ours:
`An element holds that text now (after about <n> s); those that hold it:`, or `No element held that text within <s> s. The last look for it:`. Every poll is a
look of rule 258's kind, keyed `:wait1`, `:wait2`, ... None of our lines repeats the words given. A look's refusal (a permission, a locked screen) is its error,
as it always was. There is no `--gone`: a wait for an element to go is a second flag in the typed tools' lines, which have no room for it; `--wait-for` on what
shows after it went does the same.

**Rule 260. A look never cut short of what the Mac sent.** `sylo mac look`'s result, and the window any command above answers with, is at most 20000 characters,
the most a Mac's look sends (the device-host spec, rule 12) with our lines above it; the command line's own cut (rule 35) is no longer reached. A Mac's text
that would not fit beside our lines is cut by the command at the end of a line, so no element's line is read half, and followed by
`[<n> more lines of the window not shown here: sylo mac look --find "<words>" shows only the elements that hold them]`. A look whose Mac listed its most
elements (its last line `[more not shown]`) is followed by `The window has more elements than one look lists: sylo mac look --find "<words>" shows only those
whose title, description or value holds the words.` There is no `--from`: a look is the Mac's whole answer, and reading on in a second look would number the
window again under the first one's numbers; a Mac that pages its own look past its 400 elements is a device-host change for later.

**Rule 261. `sylo mac do`.** `consequential`. Flags: `--app` (required, up to 64), `--steps` (required, up to 3200), `--find` (up to 100), which every look after the steps takes.
`--steps` is a JSON array (or one object) of 1 to 8 steps, in the shape of `sylo browser act`'s: `{"verb","ref","text"}`, with `x`, `y`, `double`, `right`,
`times` and `amount` where the verb's command has them:

| Verb | Its command | Takes |
|---|---|---|
| `click` | `sylo mac click` | `ref`, or `x` and `y`; `double`, `right` |
| `type` | `sylo mac type` | `text` (its `--text`); `ref` |
| `key` | `sylo mac key` | `text` (its `--keys`); `times` |
| `scroll` | `sylo mac scroll` | `text` (its `--direction`); `ref`, `amount` |
| `menu` | `sylo mac menu` | `text` (its `--path`) |
| `wait` | none: a pause | `text`, the seconds, 1 to 10 |

`open` and `look` are not steps (`sylo mac open` first; the window comes after the last step), nor is a wait for words: a look between steps would number
the window again under the numbers the steps were written with. **No element or point after a step that can change the window.** A ref is pressed by
accessibility with no check that the element still shows what it showed, an app reuses a table's rows, and a sheet that opens moves what a point lands on: so
once a `click`, `key`, `menu`, `scroll` or `type` step comes (typing into a search field filters its list, and the row a ref named may then be another), no later
step may name a `ref` or a point (`x`, `y`); later steps may be `key`, `type` without a `ref` (into what holds focus) and `wait`. Refs and points are fine before
the first such step, and one exception holds: a run of `type` steps with a `ref` at the start is a form being filled, and each may name its field; once any other
step comes, nothing more is named. A batch that breaks
this is refused before any step, as `Step <k> is not one that sylo mac do takes, so no step was done.` with the hint `It names an element or a point after step
<j>, which can change the window, so its number may land on something else. Split it: end this do at step <k-1>, then use the window it answers with.` Every step is read into its command's own flags, with `--app`, by that command's own parser and
the device-host spec's check of its call, before any step runs; a count outside 1 to 8, JSON that does not parse, or any one step that fails refuses them all
with `invalid_flag_value` (`sylo mac do takes 1 to 8 steps.`, `--steps is not valid JSON, so no step was done.`, or `Step <k> is not one that sylo mac do
takes, so no step was done.` with a hint giving that verb's shape, never a typed value).

The steps then run one after another, each as its single command's call (rule 153's checks, the Mac's own rules and asking, the edge's routing and hold),
keyed `:step1` to `:step8` after the command's key. A step's yes on the Mac is asked as its single command's is, and the step waits for it. The first step
not done stops them: a refusal, a call held for the person's yes, a failure, the person taking over, the work stopped, or an error in our own code (said
as `something went wrong on Sylo's side while sending it, so whether it happened on their Mac is not known. Look at the window before trying it again.`, never as
`internal_error`, so the steps done stay said; the host's error tracker is told of it as an internal error of `mac do`, the error alone). A refusal of the first step is that step's own error, as its single command's, with the window after it when a
look answers it (rule 258); an error of ours in the first step is the command's `internal_error`, as nothing was done before it. The result is the content line, `Step <k>: <the Mac's line>` for each
step done (`Step <k>: waited.` for a pause), then on a stop `<Step 1 done. | Steps 1 to <k> done.> Step <k+1> (<verb>[ <ref>]) not done: <that error's
message and hint>`, and then the window, as rule 258 says, either way. Where the host keeps no marks, each step's line keeps the Mac's sentence about looking
again and no window follows. A gate that asks (rule 73) asks once, for the whole command, with its steps shown.

**One window command at a time, on each Mac.** Each of these commands (an action and its looks, a look that waits, a `do`) holds the Mac's window for its whole
run: every call it makes carries its own token, the first takes that Mac's window, and the window is given back when the command ends, however it ends, a
command a turn went on without included. While one holds a Mac's window, a window op (look, click, type, key, scroll, menu, open) of any other command, from any
work of the person's (a turn, a task, a routine), is refused before it reaches that Mac: `unavailable`, `Another sylo mac command is still working in a window on
that Mac, so this was NOT run: it would act or look between its steps.`, hint `If you ran that command, its result comes back here when it ends: wait for it. Otherwise try again in a few seconds. Then look at the window and go on.`
(the work that holds the window may be another of the person's, whose result never comes to this one). Another Mac's window is its own, and a program or any other op is not held. A hold that outlives five minutes lapses. The loop also runs
a reply's calls in the order the model asked for them, each after the one before it ended or was let go of; while a `sylo mac do` a turn went on without still
runs, any other `sylo mac` command of that conversation answers `still_running` (`A sylo mac do is still running on their Mac, so this was NOT run: it would act
between that do's steps.`), checked when it is asked for and again when its turn comes. `sylo mac do` is also an act a job repeats as it goes on, as a click is: a second `do` in the same app is never taken for a repeat of the first.

**Rule 153, amended in place.** Where the loop mode carries `mac-state`, a refusal for a missing Accessibility permission is `Their Mac hasn't given Sylo the
Accessibility permission, which reading and working in a window needs.`, hint `Only the person can switch it on: System Settings, Privacy and Security,
Accessibility, then Sylo. Sylo's setup screen on the Mac has a one-tap link. Tell them.`; one for Screen Recording is `Their Mac hasn't given Sylo the Screen
Recording permission, which reading the text in a picture of a window (--ocr) needs.`, hint `Only the person can switch it on: System Settings, Privacy and
Security, Screen Recording, then Sylo. Sylo's setup screen on the Mac has a one-tap link. Look without --ocr meanwhile.`, as Full Disk Access's words name its
place. A computer that isn't a Mac keeps the plain words. `obscured` keeps one message for a window that moved, is covered, has gone or whose app is not
running: the Mac answers all of them with the one code and no detail, so the command line can't tell them apart.

**Help pages.** With `mac-state`, the manuals of `look`, `click`, `type`, `key`, `scroll`, `open` and `menu` say what is above, and `sylo mac do` has its own.
The loop's prompts say nothing of a look after an action, as none of them speaks of working in a Mac's window.

**Security considerations.** Nothing here sends, asks or approves anything a single command does not: every call is a single command's call, through its
checks and the Mac's own rules, and the Mac still decides what runs. The window an action now answers with is outside content: the work is marked before the
model reads it, so a send or a press after it is held as after `sylo mac look` (rule 37), and it is fenced where the mode fences. No typed value of a step is
said back. Nothing of a window is logged or kept by the command line; each look's op row is the edge's, as for any look. A `do` never presses a ref or a point
after a step that can change the window, and no other `sylo mac` command runs while one is under way. The rows left out of the digest and the reply check are
reads that say only what was listed; every act's row is still read.
