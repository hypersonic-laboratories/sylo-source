# In lab, a page that fails in Sylo's browser goes on in their Chrome, and a refused `web read` names a browser task

- **Rules:** 140 (amended for the lab mode, `noGates`); no new rule number, flag, wire member, capability or client protocol minor

**Rule 140 in lab.** For work the person's own turn started, not `--in cloud`, not at a home, with one Chrome of theirs connected, a task goes on in that Chrome in the same command when an `open` or `tabs_new` in Sylo's browser is answered `load_failed` (any detail), or when the page it reads is a server's own 5xx error page (500 to 504, 520 to 527, 530, "Web server is returning an unknown error", "Bad gateway", "Service unavailable", "Origin is unreachable", "A timeout occurred"), and never a sign-in page. The answer says Sylo's own browser could not load the page and that this is their Chrome; the host logs the fixed words `why: load_failed` or `standing: server_error`. The default mode reads a page as it did.

**`sylo web read` in lab.** An answer of 403, 429 or a 5xx adds the hint `To act on this site, a task does it in a browser: sylo task start --url <url>.`

**Same-site start.** See `lab-same-site-start-steers`.
