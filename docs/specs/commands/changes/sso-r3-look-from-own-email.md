# The look in the mail begins from Sylo's own act, and takes a code or a link (lab, staging)

- **PR:** the one that adds this file (deep-gated by reach, sign-in)
- **Rules:** none new. The sign-in request's frames, the mail look's frames and their words are unchanged; no wire op, no client protocol minor or capability (client minors stay at 1.273).

**The cause (measured, Substack).** Sylo typed the person's own email itself with no device that holds the Vault connected, the site asked for the emailed code, and "Looking for the code in your mail" stood for 12 minutes with no look begun. The look by itself began only on a device's `signin_clear` or after a device answered an earlier request of the attempt, and in that path no device is connected by definition. The record shows it as `look_none why=no_trigger`.

**The change (lab at the level that signs in by itself).**

- A request that offers the mail, for an attempt that typed the person's own email itself (`SignIns.ask` takes `ownTyped`, passed from `attempt.own === "typed"`), begins its look at its opening, logged `look_start by=own_email`. It keeps every check of the look by itself: the frame and the page are one site, no other task is sent a code by that site, the counts (`spend`), one look for a request, and the grace in which a device may still decline. A device that connects later and says `needs_you why=never_fill` or `vault_unreadable` still ends the look before any mail is read or filled.
- The look for an emailed code also takes a sign-in link when the site emailed one in place of the code: the one authenticated message from the site after the submit that holds no code and exactly one sign-in link passing the link look's checks (https, on the site, no refused kind, no OAuth callback, and the model's word that it is the sign-in email) is opened in the task's tab as a link request's is, from the same messages the code look read. Two such messages, two links in the message, or a link off the site take nothing, and the look goes on for a code until its window ends with the plain line the task reads (`no_code`). A code in a later message is still taken.

**Residual (stated in the spec, section 4).** With no device connected Sylo cannot read the person's own never-fill list, so the own email (already, since round 2) and now the look in the mail go on at a site that list may hold. A device's veto above still applies the moment one connects.

**Default mode and production** are unchanged: the trigger and the link read need the level that signs in by itself (`SignInParts.wide`), which only lab has.
