# In lab the browser opens any site, a connected app's own included

- **PR:** #5437
- **Rules:** none new, none renumbered; lab only (`LoopMode.noGates`), the default mode unchanged; rule 82's once-only refusal is not made in lab; rule 242's hidden `--asked` is removed from `sylo browser open`, `sylo browser tabs`, `sylo task start` and the `sylo mac` actions that carried it; deep-gated

On the code owner's decision, nothing keeps lab's browser, a browser task or the Mac's own apps off a site because the person has, or has not,
connected the app it belongs to.

- **The connected-account check is deleted** (`connector-first-lab`, and what `browser-task-line-in-lab` and `mail-tidy-filter` say of it). `sylo browser open`
  and `sylo browser tabs --new --url` on Gmail, Google Calendar, Outlook, Slack, Google Drive or Notion, `sylo task start --browser` with such an address or
  the app's name in its brief, `sylo mac open` on such an address or app, and `sylo mac mail-search`, `mail-read`, `mail-draft`, `mail-send`, `calendar-list`,
  `calendar-add`, `calendar-change` and `calendar-delete` go to the box, the person's Chrome or the Mac as any other call does. No connection is listed
  before them, and neither `not_allowed` ("Not done, by Sylo's rule") nor `level_too_low` is answered for a site. The check only ever ran in lab, so the
  default mode is as it was.
- **`--asked` is gone** from those commands in every mode. It was hidden, read only by the deleted check, and never reached the box or the Mac; it is now
  `unknown_flag`. `sylo schedule update --asked` (rule 242) is another switch and stays.
- **Rule 82's refusal is not made in lab.** After a `sylo mail` or `sylo app` command found nothing connected, the next `sylo task start --browser` starts
  at once. The hints of those refusals no longer say to stay out of the browser ("No browser or webmail unless they ask", "Don't offer the browser or open
  it unless they ask", "don't open it unless they say yes"): in lab they state the fact and the card. The default mode keeps the refusal and the words.

A link the model read in the person's mail (the connectors spec's change `lab-mail-as-written`) is an address like any other: `sylo browser open --url`
opens it. Rule 105 (a field only the person fills), rules 163 to 165 (the Vault and the Wallet) and rule 151 (what an app's answer shows) are unchanged.
