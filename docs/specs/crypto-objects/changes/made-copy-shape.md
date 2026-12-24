# A made login is adopted only in the shape the core makes one

- **PR:** (this PR)
- **Rules:** rule 362 amended in place (a last step, 5); no new rule number, object type, operation, error code or vector
- **Deep-gated:** yes

Rule 360 says a copy your Sylo made has `version` 1, exactly one origin and a `never` of no hosts, and `make_pod_login` makes no other. Nothing
held a copy to that when a device adopted it: one that said `made` of `"pod"` at another version, for several origins or with hosts in `never`
decodes as rule 299 says, and rule 362 wrote it into the Vault as a login "on its own" for every origin it named, its `never` dropped. The
adopting device now checks the shape last, after the account, the place and the maker, and refuses anything else `invalid_object`. Every copy
`make_pod_login` made is adopted as before, and `seal_pod_fill` reads a copy as it did.
