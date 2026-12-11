# A call past its deadline is one your Sylo holds no result for

- **PR:** #pending (deep-gated)
- **Rules:** 63 (amended in place; no new rule number, op, argument, error code or flag, no wire change, no box minor bump)

Your Sylo answers a task's browser call itself `refused` with the code `deadline` once the call's end-to-end deadline passes (the commands spec, rule 86,
change `browser-call-deadline`): its op's budget and 45 seconds, in their Chrome and in the cloud box alike. The code is your Sylo's, not the box's, and
rule 63 gave no command code for it, so it read as a code this version doesn't define: `unavailable`, `The browser couldn't do that just now.` with the hint
`Try once more; if it fails again, tell them.` But the call may have gone out and reached its commit point before the deadline cut the wait (rule 21), so
a Submit or a Pay press told to try once more could be pressed twice, under a new key the box does not know. From this change a call past its deadline
reads as one your Sylo holds no result for: `interrupted` for an op of class `change` (`This may or may not have happened in the browser.`, hint `Observe
the page to see what it shows now before trying again.`), and `browser_unreachable` for one of class `see`, whose repeat is harmless (`The browser couldn't
be reached, so nothing more was done.`, hint `Try again in a moment; if it keeps failing, tell them.`). The computer's ops keep rule 166's words. What the
edge answers, logs and holds is unchanged. In lab a `type` or `select` with no result held (lost, or past its deadline) is told as a failed fill, with the field and
the page as they are now, and kept so a submit waits on it; a click or a press with no result held reads `interrupted` in every mode and is never told to retry. New vectors `command-deadline-change` and `command-deadline-see` (a draft's cases, so the version stays).
