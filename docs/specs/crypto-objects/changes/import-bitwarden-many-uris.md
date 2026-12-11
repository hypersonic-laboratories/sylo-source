# A Bitwarden row with several URIs is imported

- **PR:** (this PR)
- **Rules:** rule 192, step 3, amended in place; no new rule number, operation or error code
- **Deep-gated:** yes

Bitwarden's CSV export writes a login's URIs as one `login_uri` cell joined by `,` (its exporter hands the list to its CSV writer, which joins an
array so; its own importer reads the cell back as one CSV row and takes each part as a URI). Before, the core cut the address's authority at the
first `/` and read `a.com,https:` as the host of `https://a.com,https://b.com`, so every such row was counted `not_website` and its login was lost.
Now, for Bitwarden's format alone, the cell is split at each `,` and the row's origin is the first part that is a website's address (rule 192,
step 3 as before: `http` taken as `https`, the port 80 of an `http` address and 443 dropped); a row is `not_website` only when no part is one.
No other format's address is split, since a comma can stand in a URL's path or query. The login keeps one origin, the first; the other URIs are
not kept (a login of several origins from an import is a later change). New vectors: `import-bitwarden-many-uris` (comma-joined, trailing
slashes, mixed `http` and `https`, a first part that is no website, a comma inside a query, and a row whose parts are none of them websites).
A verifier before this change counts each such row `not_website`.
