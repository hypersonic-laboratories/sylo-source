# A form is what the box can fill; the provider is never the Vault's; the move can go (lab)

- **PR:** #3385
- **Rules:** none numbered (no wire change, no client protocol minor or capability, no client change; deep-gated; lab loop mode and staging only, the default mode and production behave as before)

A page the errand takes for the site's form is a form only if the box can fill it. When the flow's own Vault offer is refused on every field of a page (`wrong_kind`, or a page that kept changing under the ask) and the person's own email has no visible identifier to go into, the page's fields are marked unusable for the attempt (until its place or its fields change, so the same address showing a form after a press is a form), the record says `page kind=site_fields usable=no`, and the errand is at its entry stage again: it presses the site's own sign-in entry when the page has one, and the next page with a visible identifier takes the person's own email as before. A page with no entry to press hands the page back as before. A lone unmarked text field that is no search or filter box counts as the identifier for the own-email fall-through.

The provider is never the Vault's. The Vault is asked for a login of the errand's own site and no other: the provider-login stage and the `providerLogin` state are gone. At a provider's identifier or password page that shows no session, the errand moves to the person's Chrome once (cloud), else it stops `no_way_in:provider_no_session` with "Sign in to <provider> in your Chrome once, then ask me again."

The move to their Chrome opens the errand's bound site (the address the task opened there when it is the site's, else the site's root), never the provider's address, whatever page the cloud browser is on; it still goes only for a task their own words started and only to a Chrome of theirs that is connected. The record says `move went=yes|no why_no=outside|no_chrome|chrome_refused`. The default mode's move is the one a refused or checked page makes, as before.

A provider's name alone ("Apple", "Google") counts as the site's button for it only as a button, and only on a page that also shows a sign-in field or entry; a link needs the way-in verb ("Continue with Google"). The `way` line records `offers=<n>`.

A chooser read again within six seconds of a press that went through is waited on, not pressed again; a second pick is made only on a read after the settle, by address. A press the box refuses records `stopped why=no_way_in:pick code=<box code>`, and the stop is the chooser's own line, which names the rows by handle only.

The signed-in probe takes one more positive cue: a link or button named for the person's own name in Personal Info, or for a label the site's account control showed after their last verified sign-in there, kept by site as a fixed-length hash with the pick memory and never as text. A start verdict that decided nothing, on a page read whole with no way in, ends `unknown` with "I could not tell whether you are signed in to <site>." and asks no way.

`hold_run` lines carry the `thread=` tag, and a "Continue with email" press that submits a typed address counts as the mail sent (only a press with no address typed or filled on the page is a reveal).

Review fixes. Any end of the errand ends the run's wait on the person (a run told it needs them is told it does not, before the outcome). The site's own form buttons after a refused field are the form's submit, not an entry. A lone unmarked text box takes their own email only where the page's state says it is the identifier step. A name of theirs matches an account control only as a full name of at least seven characters. A label is learned only from an account control (the control that holds their address, or an account menu's button and the handle-like items it showed), never from page content, and its hash is kept under the account's own salt.
