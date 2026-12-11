# An app entry may be a pod app, and an entry may be kept off every list

- **PR:** #4072
- **Rules:** 29 added (hub 1.9, claimed in #498); no existing rule changes

An app entry may carry `pod`, the hash of the app's `.sylo` zip, instead of rule 27's `runtime`, `bundle` and `manifest`, and any app entry may carry `listed: false`. The build checks the bundle by the bundle standard, writes the page's
abilities and reaches from its manifest, and refuses a version or id that is not the entry's; an unlisted entry's id carries ten random characters, it has no story, it is left out of the public mirror, and its `source` is the zip's address.
The edge's seed carries the zip and the app's does not. Unlisted means hidden, not secret. The core's `check_entry` ignores both members (rule 15), so the change is the build's and the readers', and a 1.8 reader shows the entry as a page about an app its build lacks.
