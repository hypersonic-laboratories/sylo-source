# A shared host's own address is a site, for the link a site emailed (lab)

- **PR:** #3366
- **Rules:** 190 amended in place; no new rule number or code
- **Browser-box spec:** `hello.minor` 41 (`LINK_APEX_MINOR`)

`open_signin_link` read the link, the tab and the landing by registrable domain (the crypto objects spec's rule 180), which a shared host's own address has none of (`substack.com` is a
host whose every tenant is another owner), so every link on `substack.com`, and every link on a tenant of it, was refused `unsafe_frame`. From minor 41 the op takes `apex` (`true`):

- The link, the tab's page and the page the load ends on are each read by the site of the host (`siteOfHost` of the protocol package): a shared host's own address (one leading `www.` dropped) is its own site,
  a tenant of it is the tenant's, anything else is its registrable domain. A tenant is never the shared host's own site, so a link to someone else's page under it is refused, and a load that ends on
  another site puts the tab on `about:blank` as before.
- The answer also holds `landed` (`site`); a refusal carries one token of `detail`: `link_not_https`, `link_other`, `link_under_site` (the link is under the tab's site and another's), or `link_site_landed_other` after the load.
  Fixed words, never an address.
- The edge says `apex` only where a lab mode lets the level alone decide a sign-in, and only to a box of minor 41 or later, so the default mode, production and a box that has not updated keep rule 190 as it was.
  The extension carries the same box code and says minor 41 once it is built with this change.
