# Browser act: a few steps in one command

- **PR:** #2301
- **Rules:** 83 (a new action in its table), 85, 88, 106 and 107 (applied to each step, amended in place); no new rule number, no wire change, no client protocol minor, no capability name (nothing new is said between a device and the cloud)

`sylo browser act` is `write` and one of rule 83's actions, a browser task's alone. It takes `--step`, 2 to 8 times, each of up to 300 characters, and does the steps one after
another on the page the task last looked at, in one command, so a form (a place, dates, guests, then Search) is one model step and not four to eight.

**A step** is `<verb> [<ref>] [<rest>]`, the rest taken as one value with no inner quoting: `click e12`; `type e14 Lisbon` (`type! e14 ...` empties the field first, as
`--clear` does); `select e18 2 adults`; `press [e14] enter` (a ref first, or the key alone); `wait <seconds, 1 to 30 | words to wait for>`; `scroll down | up | e30`. Each
is the flags of the single command of its name and nothing else. `open`, `back`, `tabs`, `look`, `observe`, `drag`, a click at a point, `fill`, `pay`, `upload` and `keep` are
never steps: each is refused `invalid_flag_value`, with a hint that names the single command. Every step is read before the first runs, and one that is not a step (or a
count outside 2 to 8) refuses the whole act with nothing done. A refusal names the step's number and never a word of its value.

**Every step goes through the one function a single command goes through** (`stepAction` in `packages/cli/src/namespaces/browser.ts`; `act` never calls the box itself), so the
gates that command has run for each step: the person holding the browser (rule 86), a page only the person acts on, the call's own checks, the judge of a press (rule 85: a
payment is `not_allowed` with `sylo browser pay`'s words, a send nobody asked for is held), a field only the person fills (rules 105 and 106), a cover (rule 38), a move to
their Chrome (rule 140), a check for people that stands, and the box's refusals in our words (rule 88). A step's call key is the act's key and `:step<k>`, so a resumed run
presses none twice.

**The pin.** The refs of the steps are looked up in what the task had listed when the act started, so each call names the role and name the model saw when it chose, never a
newer listing; the box refuses a node whose role or name differ from the call's (the browser-box spec, `changed`).

**It stops when the page moved on, as a result and not an error.** Before step *k* (the second on), the act stops when the task was stopped; when the step before it ended on a
cover, in their Chrome, at a check that stands or at a page only the person acts on; when its ref was never listed; or when its ref is listed again with another role or name.
It stops too when the box refuses step *k* as `page_changed` (`changed`, `stale_ref`, `obscured`), step 1 included. The result is `Steps 1 to <k-1> done. Step <k> (<verb> <ref>)
not done: <why>. The page as it is now:` and the page, which is the page the last step answered with (one `observe` when the box refused). A step that stopped for a cover reads the
cover's own words.

**Any other error is that step's own**, with its code and its hint unchanged. When steps were done before it, the message begins `Steps 1 to <k-1> were done; step <k> was not: `;
when that would take the message past its limit (rule 29) the same words go in front of the hint instead. An error of step 1 is exactly the single command's.

**The result** when every step ran is `Step <i>: <the step's first line>` for each step but the last, with the lines of any document a step kept, then the last step's whole answer.
The egress check (`apps/edge/src/egress.ts`) reads a `browser act` as it reads a `browser type`: the page's host is always one of the places it goes to, and every step is a
string of its flags, so a Personal Info value, a sensitive note or a mail code typed in a step is refused on a page nobody chose, after outside content.
