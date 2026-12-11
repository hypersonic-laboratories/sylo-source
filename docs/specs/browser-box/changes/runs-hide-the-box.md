# Code your Sylo runs cannot read the box's secrets

- **Rules:** 208 and 209 (new), 161 and 195 amended in place (no new minor, op or code; no peer negotiates it; deep-gated)

Every run of code your Sylo wrote, a plain one included, starts under bubblewrap with the network and masks over the box user's sign-in files and Chrome
profile (rule 208), and neko's secrets are in no environment but neko's, which the box's user cannot read (rule 209). A box that cannot build the jail
refuses the run with `unsupported` and the detail `no_jail`, as rule 161 has it for a run that asked for a jail. A job (rule 195) is started the same way.
`computer_jobs` is routed by the broker, which it was not.
