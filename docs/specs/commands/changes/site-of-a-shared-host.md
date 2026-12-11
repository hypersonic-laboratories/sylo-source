# One site for a shared host, in the box and the edge (lab)

- **PR:** #3366
- **Rules:** none new; the browser-box spec's rule 190 amended in place (change `site-of-a-shared-host` of the browser-box spec); no client protocol minor or capability (client minors stay at 1.273), a browser-box minor 41; deep-gated

The box and the edge read what a shared host's site is four ways, so a sign-in mail on `substack.com` was found by the edge and the link refused `unsafe_frame` by the box. In the lab mode only:

- `siteOfHost` (protocol package): a shared host's own address is a site, a tenant of it is the tenant's, anything else its registrable domain. The edge's other readers of "the site of this host" (the sign-in typing boundary, the sign-in requests' one-site check) call it.
- The edge's emailed-link check takes a shared host's own address (and its `www.`) as on the site and no tenant's host; every other site is read as before.
- The edge says `apex` on `open_signin_link` to a box of minor 41 or later, which reads the link, the tab and the landing by `siteOfHost`; the answer adds `landed`, a refusal adds one token of detail. The record writes `landed`, `link_host` and, on `mail_ambiguous`, `why` (`judge`, `shared` or `rival`): fixed words.

- The sign-in page reading the flow and `sylo browser signin --site` share (change `signin-site-stays-on-its-page`) is closed against the should-fixes of its security review: a path is decoded until it stops
  changing (a deny word written `%256D` is read as the word, and a path still nested after three decodes is none), and the deny words are also looked for in the path read with look-alike letters folded (NFKC).
  "Is this page on the named site" is asked by the edge as the same site by `siteOfHost` (a login host of the site is the site's page, a tenant of a shared host is its own site and never the shared host's) and by the
  command as the site's own host or its `www.` (`isSiteHost`), which is stricter and opens the root instead when it is not. `notion.site` joins the shared hosts, so two tenants of it are two sites in the box.

The default mode and production are as they were: no `apex`, rule 190 as written, the link check as written.
