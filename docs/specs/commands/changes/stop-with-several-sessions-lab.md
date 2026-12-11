# In lab, a typed stop or interrupt with several sessions going acts on the most recent one instead of asking which

- **PR:** this one
- **Rules:** 176 (amended in place; no new rule number, no wire change, no client protocol minor, no capability; not deep-gated)

Before, a message that is wholly a stop or an interrupt, written in a chat that started two or more live sessions, was answered with `Which one? This chat has 2 Claude Code sessions going: ~/a and ~/b.` and nothing was called. Now, where a loop mode is in effect (staging's lab), the edge acts on the run of that chat that was most recently active: the one the desk last heard from, and of runs heard at one moment the one that started later. The steps, the clock of each step, the keys of the calls and the reply lines are the single-run ones; the reply adds one line for the others, which keep going: `The session in ~/b keeps going.` or `The sessions in ~/b and ~/c keep going.` (each folder once; a run that has ended since is left out).

The default mode, which production runs, passes no option and is byte-identical: it asks `Which one?` and calls no host.

The floor is unchanged. The step is the person's own typed or dictated message (`controlFromChat` still reads only it); nothing read from outside picks the run; a stop and an interrupt send no words and start nothing. The runs not acted on are kept with the owed message (`PendingControl.others`), so a reply said after a restart names them too; a message kept before this field existed has none.

The mode is read where the claim is made (`Sylo.#sessionControlOf`, as the turns' own choice is made, changing nothing); `RemoteDesk.controlFromChat(..., latest)` is the only place that decides which run.

Not done: the several-Macs half (`packages/loop/src/hosts.ts` `several`). Using the last-used Mac without asking needs the command line's own words (`sylo mac status` and the `several_macs` hints in `packages/cli`) and the pick in `apps/edge/src/mac-pick.ts` to change with it, and a line saying which Mac was used cannot ride on a host's answer without corrupting ops that read it whole (`files_read_bytes`, paged results). Those files are other lanes' or outside this change.
