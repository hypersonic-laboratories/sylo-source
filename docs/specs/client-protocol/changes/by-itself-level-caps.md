# A device that signs in by itself has room for a whole task, and Google, Apple and Microsoft sign-in hosts are not on its list

- **PR:** #2851
- **Rules:** 593 amended in place, and the commands spec's rule 105 (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

At Transcendence the app's device (a staging or local build) has raised caps for answers made with no tap, chosen by the holder through `BY_ITSELF_DEVICE_LIMITS` while the shared module's default stays 3, 8, 12 and 20 for the web key page, because the person's choice of the level is the approval and a task that signs in at several sites should not stop at the fourth: 10 distinct logins or seeds and 30 answers for a run (was 3 and 8), 60 in an hour (was 12) and 200 in a day (was 20). Over a cap the device shows the card as before, and your Sylo's task stops with the plain words for `caps`. An item already answered with in a window adds nothing to it.
The sign-in hosts of Google, Apple and Microsoft leave the app device's never-fill list at every level (the web key page keeps them), which the person's floor does not name; the banks, brokerages, payment providers, crypto exchanges and password managers stay on it in every mode. The shared list takes the choice as an argument (`neverFills(host, { identity })`), and a caller that says nothing keeps today's list. A provider's frame on another site (One Tap) still ends at `other_site_frame`.
The app has no production build, so both reach staging and local devices only; your Sylo's side is behind the same lab switch as the rest of the level's sign-ins.
