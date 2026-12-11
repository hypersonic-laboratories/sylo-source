# Code that runs offline (`sylo calc run`)

Totals, counts, conversions and the picking of values out of a page are better done by code than by the model's own arithmetic, and the model
should be able to do it right after it has read a page. `sylo computer run` cannot be that: it runs in the person's browser box, with the network,
their sessions and their files, so after outside content was read it is held for the person's yes (commands spec, rule 122).

`sylo calc run` (commands spec, rule 228) is the other half. The model's JavaScript or Python runs in a Worker that the edge makes for the one call
with the Worker Loader (`apps/edge/src/sandbox.ts`):

- **No network.** `globalOutbound` is `null`, so `fetch` and `connect` throw whatever the address.
- **No binding, no storage, no file system.** The Worker is given no `env`: nothing of the edge, the Durable Object, a key or a store reaches it.
- **No data of the person's.** Its whole input is `--code` and `--input`, both written by the model in the call. Nothing from the conversation, the
  notes or the box is passed in.
- **Fresh each time.** A run is its own isolate, ended with the call; one run leaves nothing for the next.
- **Capped.** A few seconds of CPU time (`limits.cpuMs`, more for Python, which starts its interpreter in the run), no subrequests, the isolate's
  memory, a wall time the call waits, and the printed text cut before the model reads it.

What it computes can leave only in the text it returns, which the model reads, and the model's next command is checked as any other is (the gate,
egress, the check of who asked). That is why `calc run` is among the reads that do not mark a turn as having read outside content
(`OWN_READS`, `apps/edge/src/outside-met.ts`): it returns only what the model's own words made of the model's own words. A page that talks the model
into writing code gains nothing from the code that it could not gain from the model's reply.

It is offered where the deployment lists it (`offersSandbox`, `apps/edge/src/cli/catalog.ts`: staging and local) and binds `LOADER`; elsewhere the
`calc` namespace has its one action and the prompt names `sylo calc eval` alone (the prompt's `calc run` words are kept only where the index lists `calc` as `Sums and code.`; `packages/loop/src/prompt.ts`, `worded`). A browser task's catalogue and a Sylo on the person's computer have no `calc run`.

**Cost before it goes beyond staging.** Dynamic Workers are in open beta on Workers Paid. After the beta each unique Worker loaded is billed (about
$0.002 a day, 1,000 a month included), and `load()` with fresh code makes every run a unique Worker, so a run is billed. Settle this before the command is
offered outside staging. Real CPU enforcement (`limits.cpuMs`; miniflare does not enforce it) and Python's start-up cost are only measurable on staging.
