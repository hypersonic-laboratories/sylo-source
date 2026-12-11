# A sign-in's lines in your Sylo's record survive and read back by run (lab, staging)

- **PR:** the one that adds this file
- **Rules:** none new. The record's frame, its names and its codes are unchanged (client protocol rules 166 to 170); no wire op, no client protocol minor or capability (client minors stay at 1.273), no box minor. Content-free as before; deep-gated by reach (sign-in), though it changes no decision.

**The cause (measured).** Two sign-in rounds were judged from screenshots because the lines of each run were lost: Workers Logs get a run's lines only when the long alarm invocation ends, and the record kept one shared newest 500 for every event, while a sign-in logged the page read every 1.2 s. The decisions that failed (whether the person's words bound a site, what started the mail look, whether a device that holds the Vault was in front or woken, how the run was shown, whether the run heard the outcome) logged nothing.

**The record.** The sign-in lines (`box.signin`) are a class of their own in the same table: the newest 3,000 are kept apart from the newest 500 of every other event, for the same 7 days. No new table, frame or capability.

**One writer.** Every sign-in line is written by `logSignin` (`apps/edge/src/box/signin-record.ts`), the one call that does: it puts `run=<tag>` on the line, the first 8 characters of the base64url SHA-256 of the run's id (a run id names a run, not a person; the tag cannot be turned back into it; `none` before a run is known), and lets a value be only a fixed word, a whole number or a flag. Any other text is written `other`: an address, a host, a link, a title or a sentence cannot reach the record by this call. The page's reads are one line and a count (`read_page` then `read_page_end n=`), not a line every second.

**The new lines (fixed words, integers and flags only).**

- `step=named bound=<yes|no> why=<typed|brand|not_own_brief|follows_skill|no_entry|shown_first|brand_unnamed>`: at a provider's page, whether the person's words bound a site for the run, and why not.
- `step=provider_page open=<yes|no> why=<named|hop|closed>`: what the look at that page came to.
- `step=hold_run state=<working|waiting>`: how a run that holds a sign-in is shown.
- `step=look_start by=<tap|device_clear|approved|own_email|resumed>`, `step=look_none why=no_trigger ms=60000`: what began the look in the mail, or that a request offering the mail stood a minute with none.
- `step=holders full= vault= marked=` at a request's opening: connected full devices, those holding an open Vault, those carrying the level's mark.
- `step=push sent=<yes|no> why=<texted|acts_first|in_front|asked>` when the push window ends; `step=holder_silent ms=30000` when a device that speaks `signin_hold` is connected and has said nothing.
- `step=told outcome=<signed_in|stopped|needs_step> live=<yes|no>` where the attempt tells the run; `step=run_end result=<outcome>` for a run that held an attempt.

**The rig.** `pnpm chat lab record --since <minutes> [--run <tag>]` pages back to the time asked (up to 60 pages), prints only `box.signin` lines grouped by `run=` with a header for each run, oldest first, and flags a gap when the pages ran out before the time or when the record already held all the sign-in lines it keeps, and a stall when a run's last line stood past the attempt's clock without the sign-in ending. After the fact; no live watcher. Read-only, through the lab device, `diagnostics_list` only.

**Default mode and production** write the same lines (the record is content-free and read only by the person's own devices); no decision of any mode changes.
