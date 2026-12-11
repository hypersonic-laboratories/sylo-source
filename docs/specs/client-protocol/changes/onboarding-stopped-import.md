# Beat 9 of an import stopped before it finished anything says so

- **PR:** #pending
- **Rules:** 287 (beat 9's row) and 302, amended in place; no new rule number, no wire change, no capability, no client protocol minor

The guided start's beat 9 said `I couldn't find anything about you in that, so nothing was added to your Mepedia.` for an import the person stopped before any of it
was read: nothing was looked at, so that was untrue. A stopped import has no end message of its own, so beat 9 made its words from the marker's counts,
which held no way to tell "read and found nothing" from "never read". Beat 9 now says `I stopped before finishing that, so nothing was added. You can try it again from Mepedia.`
for a reading stopped before it finished its first part (the person's stop, or an allowance with Carry on left), in Spanish and Korean too where the person's app is set
to them (lab). The words never say none of it was read: a stop partway through the first part (a paste's first chunk, a history's first day) may have sent some of it to
the model already. A reading cut before its first part that its status tells as failed (an allowance spent with nothing to carry on) is said as a failure, after a restart
as before one. The marker keeps which it was (its run's fourth member is `"stopped"` beside `true` for failed; a marker written before reads as it did). A reading that
finished a part and found nothing, a failure, one that brought something in, and every import's own end message keep their words.
