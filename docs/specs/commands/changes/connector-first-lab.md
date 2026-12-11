# A connected account before a website or the Mac's own apps (lab only)

- **PR:** #pending
- **Rules:** none new; rule 45's connections and rule 242's hidden flags, read by `sylo browser` and `sylo mac`; no client protocol minor or capability
- **Superseded:** removed by `lab-browser-any-site` (2026-12-03); kept as the record of what was removed

In lab (`SyloContext.lab`), a command that would do through a browser or the Mac what one of the person's live connections does is refused before
anything reaches the box, their Chrome or the Mac:

- `sylo browser open`, and `sylo browser tabs --new` with `--url`, whose address is a connected app's own site (Gmail, Google Calendar, Outlook's mail and
  calendar, Slack, Google Drive, Notion), and `sylo mac open --url` with such an address;
- `sylo mac mail-search`, `mail-read`, `mail-draft`, `mail-send`, `calendar-list`, `calendar-add`, `calendar-change` and `calendar-delete`.

The check lists the connections serving the app's namespace at the level the work needs (`Connectors.accounts`): `read` for a page, `act` for a page that
opens a new mail or event (a compose or new-event address) and for a send or a calendar write, `draft` for a draft. With one of that app's connections
ready it is `not_allowed`, naming the accounts and the commands that do the work; with every live one below the level it is `level_too_low`, saying the
account doesn't allow it and that nothing was done another way. No connection of that app, each one lapsed, or a host that can't list them: the command
goes as it did. The hidden switch `--asked` (the person asked for the website or the Mac's app by name) lets it go; it is the command's own and never
reaches the box or the Mac. Outside lab nothing is listed or refused, and every manual, usage line and tool schema is as it was.

**A browser task is no way round it either.** A browser task has no `sylo mail`, `calendar` or `app`, so a refusal there that says "use those commands" leaves the
task one way out, `--asked`. In lab, `sylo task start` with `--browser` (or an address that makes it one) whose `--url`, an address in its brief, or its brief
naming Gmail or Google Calendar is a connected app's own site is checked the same way before the task is made, and refused with the commands to use in the
chat; `--asked` goes as it does on the other routes. A refusal inside a browser task says the task has no such commands and to end its reply, and the hint no
longer offers "the account they mean is none of these" as a reason for `--asked`, on any route; an address such as `bob@gmail.com` in a brief does not name the app.
