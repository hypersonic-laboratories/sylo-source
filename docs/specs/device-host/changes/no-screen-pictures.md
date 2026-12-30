# A program the host runs under its sandbox takes no picture of the screen on macOS 26 and later

- **PR:** this one
- **Rules:** 23, 43 (5) and its list of a boxed run's inherited grants, 104 (iii) and (vii), and 105 amended in place; no new rule number, op, frame, code or vector. With the chats spec's 1.4 (rule 54).

A program with `changes` is a child of the host and inherits the grants macOS gave Sylo, Screen Recording among them, which the person gives for
`look` with text recognition. Its profile refused Launch Services, Apple events, posting keys and the mouse, the Accessibility interface, the
Keychain's services and mounts, but not the services that hand a program a picture of the screen. So a program could take one of Sylo's own window
while it shows a chat with a person or a Vault item the person revealed. From this change the profile refuses those services too (rule 104 (vii)): a
seventh thing, measured on each macOS it is promised on (26 and later), with a test that `screencapture` fails under the profile and works for the
person's own program outside it. A program that looks already reached none of them. Measured on macOS 26.5.1 (PR 14e): the service is
`com.apple.replayd`; refused, `screencapture` writes no picture and the whole-screen `CGWindowListCreateImage` never returns (a program that calls
it stalls until its time limit, with no picture), and windows are still drawn, since WindowServer's own services stay reachable. The refusal is
promised on macOS 26 and later alone: macOS 14 and 15 are not measured, and nothing is promised there, since on them the frameworks' capture calls
may be served by WindowServer directly. A job a program escapes with (`launchctl submit`) is no child of the host and takes none of Sylo's grants,
but it can `open -a Terminal` and borrow Terminal's.

Rule 43 (5) refuses them too, but that part only covers runs an earlier host started: since change `host-run-terminal-config` a Remote code run
(Claude Code or Codex, rules 43 and 68) is the person's own session in full auto, approved once at its start, in no box, and keeps Sylo's grants,
Screen Recording and Full Disk Access among them. The chats spec's What doesn't hold says so, and names as future work starting such runs so that
they don't inherit Sylo's macOS grants. Rule 43's list of a box run's inherited grants gains Screen Recording.

It stops a program run under rule 104's profiles, and nothing else. An app the Sylo's hands use (Screenshot, QuickTime Player, Terminal, whose
commands run with Terminal's own grants) still takes pictures with its own grants; the chats spec's What doesn't hold says so, and names a stronger
fence (keeping the window out of captures while it shows a chat or a revealed Vault item, and a role for the capture apps in rules 22 and 28) as
future work.

This is a new limit on what your Sylo can do, made at the device host's boundary for pillar 4 of `AGENTS.md`, whose line for it the code owner
approved: programs your Sylo runs under the Mac host's sandbox can't take a picture of the screen on macOS 26 and later (rule 104 (vii)).

Rule 23 also names the store of the person's chats with people (the chats spec, rule 54), in Sylo's own data under `Library`, as a protected path
that the Obsidian exception never reaches and no op reads, and rule 104 (iii) names it among Sylo's own data that no program run under rule 104's
profiles reads or writes. Both were protected already, as all of `Library` and all of Sylo's data are; they are named so that a later exception
can't reach them unseen. Rule 105 says that a program inherits Screen Recording too, and that what it gets run outside the sandbox takes none of the
host's grants (not measured), unless a Remote code run, which has no box, runs it later from a place the program could write (a repository's
hooks, a project's settings, a folder on `PATH`): then it runs with every grant the host has.
